const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { setup, arg } = require('./helpers/direct-setup.js');

// CO-129 : scripts/check.sh du dépôt décide de la sortie de « À valider » (code de Cockpit, aucun jeton).
const PASS = '#!/usr/bin/env bash\necho "lint ok"\necho "check vert"\n';
const FAIL = '#!/usr/bin/env bash\nif [ -f feature.txt ]; then echo "tests/feature: feature.txt ne doit pas exister" >&2; exit 1; fi\necho "check vert"\n';
const repos = { alpha: { 'scripts/check.sh': PASS }, beta: { 'scripts/check.sh': FAIL, '.claude/hooks/on-stop.sh': '' } };

test('green check: the task passes, then deploys on its own (or waits for the click on a sensitive project)', async t => {
  const { project, create, launch, until, ui, calls } = await setup(t, { repos });
  const p = await project('alpha', { direct: { sensitive: true } }), task = await create(p.id);
  assert.equal((await launch(task.id)).status, 202);
  const done = await until(task.id, x => x.checks?.length && !x.checking);
  assert.equal(done.status, 'review'); assert.equal(done.checks[0].ok, true); assert.ok(done.checks[0].lines.includes('check vert'));
  const events = done.runs.at(-1).events.map(e => e.text).join('\n');
  assert.match(events, /Check vert/); assert.match(events, /Projet sensible : le déploiement attend votre clic/);
  const args = calls().at(-1).args;
  assert.equal(arg(args, '--permission-mode'), 'auto', 'projet sensible : mode auto');
  // Projet normal : déploiement automatique tenté dès le check vert.
  const q = await project('alpha'), t2 = await create(q.id);
  await launch(t2.id);
  const d2 = await until(t2.id, x => x.runs.at(-1)?.events.some(e => /Déploiement automatique/.test(e.text)));
  assert.equal(d2.checks.at(-1).ok, true);
  assert.equal(arg(calls().at(-1).args, '--permission-mode'), 'bypassPermissions', 'projet normal : aucun classifieur, aucun jeton de plus');
  assert.equal((await ui('state')).body.capabilities.checkGate, true);
});

test('red check: the task ends Blocked with the reason and the output; nothing can be published until the check is green', async t => {
  const { project, create, launch, until, ui, calls } = await setup(t, { repos });
  const p = await project('beta'), task = await create(p.id);
  await launch(task.id);
  const blocked = await until(task.id, x => x.status === 'blocked');
  assert.equal(blocked.blocked.kind, 'check'); assert.match(blocked.blocked.message, /scripts\/check\.sh a échoué \(code 1\) \(après 2 essais/);
  assert.equal(blocked.checks.length, 1); assert.equal(blocked.checks[0].ok, false);
  assert.ok(blocked.checks[0].lines.some(l => /feature\.txt ne doit pas exister/.test(l)));
  const refused = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'check-required');
  assert.equal((await ui('tasks/' + task.id + '/accept', 'POST', {})).status, 409);
  // Relancer en Opus : même session, modèle forcé pour cette exécution seulement.
  await launch(task.id, { kind: 'reprise', note: 'Corrige le check', model: 'opus' });
  await until(task.id, x => x.status === 'blocked' && x.checks.length === 2);
  assert.equal(arg(calls().at(-1).args, '--model'), 'opus');
  // Correction à la main, puis « Relancer le check » (sans agent) : vert, la tâche repart.
  const cwd = blocked.direct.cwd;
  fs.writeFileSync(path.join(cwd, 'scripts', 'check.sh'), PASS);
  assert.equal((await ui('tasks/' + task.id + '/check', 'POST', {})).status, 202);
  const green = await until(task.id, x => x.checks.length === 3 && !x.checking);
  assert.equal(green.checks.at(-1).ok, true); assert.ok(!green.blocked);
  // Abandonner : close sans rien publier.
  const gone = (await ui('tasks/' + task.id + '/abandon', 'POST', {})).body;
  assert.equal(gone.status, 'done'); assert.ok(gone.abandonedAt);
});

test('one task at a time per project: the second waits, then starts on its own; it can leave the queue', async t => {
  const { project, create, launch, until, ui, mode, lastDone } = await setup(t, { repos });
  const p = await project('alpha', { direct: { check: false } });
  const a = await create(p.id), b = await create(p.id), c = await create(p.id);
  mode('hang');
  assert.equal((await launch(a.id)).status, 202);
  const queued = await launch(b.id);
  assert.equal(queued.body.queued, true); assert.ok((await until(b.id, x => !!x.queued)).queued.at);
  await launch(c.id); await ui('tasks/' + c.id + '/stop', 'POST', {});
  assert.ok(!(await until(c.id, x => !x.queued)).runs.length, 'retirée de la file sans être lancée');
  mode('ok');
  await ui('tasks/' + a.id + '/stop', 'POST', {});
  const started = await until(b.id, x => x.runs.length > 0);
  assert.ok(!started.queued);
  await lastDone(b.id);
  assert.equal((await until(c.id, x => true)).runs.length, 0);
});

test('without scripts/check.sh, or with the check disabled, the task behaves as before', async t => {
  const { project, create, launch, lastDone } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id);
  const done = await lastDone(task.id);
  assert.equal(done.status, 'review'); assert.ok(!done.checks);
  assert.match(done.runs.at(-1).events.map(e => e.text).join('\n'), /Pas de scripts\/check\.sh/);
});

// ----- Boutons manuels (CO-129) : Review, Verify, Découper, Préparer le repo -----------------------------------------
const reply = (s, text) => fs.writeFileSync(path.join(path.dirname(s.dir + '/fake/calls.log'), 'reply'), text);
const noReply = s => fs.rmSync(path.join(s.dir, 'fake', 'reply'), { force: true });

test('Review: a fresh read-only Sonnet session reviews the diff with REVIEW.md; on an important problem the task agent fixes it', async t => {
  const s = await setup(t, { repos: { alpha: { 'scripts/check.sh': PASS, 'REVIEW.md': 'Une perte de données est toujours Important.' } } });
  const p = await s.project('alpha', { direct: { sensitive: true } }), task = await s.create(p.id);
  await s.launch(task.id); await s.until(task.id, x => x.checks?.length && !x.checking);
  const sessions = s.calls().length;
  reply(s, '- [Important] feature.txt:1 — écrase le fichier — relancer deux fois perd la première ligne\nVERDICT: À CORRIGER');
  assert.equal((await s.ui('tasks/' + task.id + '/review', 'POST', {})).status, 202);
  const fixed = await s.until(task.id, x => x.runs.filter(r => !r.aux).length === 2 && !x.runs.some(r => ['pending', 'started'].includes(r.status)));
  const calls = s.calls(), reviewer = calls[sessions], fixer = calls[sessions + 1];
  assert.equal(arg(reviewer.args, '--permission-mode'), 'plan'); assert.equal(arg(reviewer.args, '--model'), 'sonnet');
  assert.ok(reviewer.args.includes('--session-id'), 'nouvelle session'); assert.notEqual(arg(reviewer.args, '--session-id'), fixed.direct.sessionId);
  assert.match(reviewer.input, /Une perte de données est toujours Important/); assert.match(reviewer.input, /feature\.txt/);
  assert.ok(fixer.args.includes('--resume'), 'la correction reprend la session de la tâche'); assert.match(fixer.input, /écrase le fichier/);
  assert.equal(fixed.runs.find(r => r.aux === 'review').review.important, 1);
  // Sans problème important : aucune correction lancée.
  reply(s, 'Rien à signaler.\nVERDICT: OK');
  await s.until(task.id, x => x.checks.length === 2 && !x.checking);
  const before = s.calls().length;
  await s.ui('tasks/' + task.id + '/review', 'POST', {});
  const ok = await s.until(task.id, x => x.runs.filter(r => r.aux === 'review').length === 2 && x.runs.at(-1).status === 'succeeded');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(s.calls().length, before + 1); assert.equal(ok.runs.at(-1).review.ok, true);
});

test('Verify runs the repository skill in the task folder; Découper proposes sub-tasks created only on validation', async t => {
  const s = await setup(t, { repos: { alpha: { 'scripts/check.sh': PASS, '.claude/skills/verify/SKILL.md': '---\nname: verify\n---\nnpm start' } } });
  const p = await s.project('alpha', { direct: { sensitive: true } }), task = await s.create(p.id);
  // Découper : brouillon seulement, lecture seule, rien n'est créé avant validation.
  reply(s, 'Voici :\n[{"title":"Modèle","instructions":"Ajouter le champ"},{"title":"Écran","instructions":"Afficher le champ"}]');
  await s.ui('tasks/' + task.id + '/split', 'POST', {});
  const proposed = await s.until(task.id, x => x.split);
  assert.deepEqual(proposed.split.items.map(i => i.title), ['Modèle', 'Écran']);
  assert.equal(arg(s.calls().at(-1).args, '--permission-mode'), 'plan');
  assert.equal(proposed.status, 'todo'); assert.equal((await s.ui('state')).body.tasks.filter(x => x.projectId === p.id).length, 1);
  const accepted = (await s.ui('tasks/' + task.id + '/split-accept', 'POST', { items: [proposed.split.items[1]] })).body;
  assert.equal(accepted.created.length, 1); assert.equal(accepted.created[0].status, 'todo'); assert.equal(accepted.task.status, 'done');
  assert.ok(!accepted.created[0].runs.length, 'rien n’est lancé');
  // Verify : skill du dépôt, dans le dossier de la tâche, verdict lu.
  noReply(s);
  const work = await s.create(p.id); await s.launch(work.id); await s.until(work.id, x => x.checks?.length && !x.checking);
  reply(s, 'Lancé npm start, observé 200.\nVÉRIFIÉ: OUI'); s.mode('quiet');
  await s.ui('tasks/' + work.id + '/verify', 'POST', {});
  const v = await s.until(work.id, x => x.runs.at(-1).aux === 'verify' && x.runs.at(-1).verified);
  const call = s.calls().at(-1);
  assert.match(call.input, /^\/verify/); assert.equal(call.cwd, v.direct.cwd); assert.equal(v.runs.at(-1).verified, 'OUI');
  assert.equal(v.status, 'review', 'Verify ne change pas la colonne'); assert.ok(!v.checkStale);
  const none = await s.create(p.id);
  assert.equal((await s.ui('tasks/' + none.id + '/verify', 'POST', {})).status, 409);
});

test('Préparer le repo: the agent writes the repo-specific files, Cockpit adds settings, hook and CI, checks, then opens a PR — never a merge', async t => {
  const prs = [];
  const github = { status: async () => ({ available: true }), createRepo: async () => { throw new Error('non'); }, mergedPrs: async () => [],
    branchProtected: async () => false, createPr: async x => { prs.push(x); return { url: 'https://github.com/ggzdev/alpha/pull/7' }; } };
  const s = await setup(t, { projectsOptions: { github } });
  // Le faux Claude « écrit le kit » : un check.sh qui passe.
  const bare = path.join(s.dir, 'alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', path.join(s.root, 'alpha'), bare]);
  require('node:child_process').execFileSync('git', ['-C', path.join(s.root, 'alpha'), 'remote', 'add', 'origin', bare]);
  const p = await s.project('alpha');
  s.mode('kit');
  const kitTask = (await s.ui('projects/' + p.id + '/kit', 'POST', {})).body;
  assert.equal(kitTask.kind, 'kit');
  const done = await s.until(kitTask.id, x => x.pr || x.prError || x.status === 'blocked', 15000);
  assert.ok(!done.prError, JSON.stringify(done.prError)); assert.equal(done.pr.url, 'https://github.com/ggzdev/alpha/pull/7'); assert.equal(done.pr.unprotected, true);
  for (const f of ['.claude/settings.json', '.claude/hooks/on-stop.sh', '.github/workflows/check.yml']) assert.ok(fs.existsSync(path.join(done.direct.cwd, f)), f);
  assert.match(fs.readFileSync(path.join(done.direct.cwd, '.github/workflows/check.yml'), 'utf8'), /setup-node[\s\S]*bash scripts\/check\.sh/);
  assert.equal(prs[0].base, 'main'); assert.equal(prs[0].head, done.direct.branch); assert.match(prs[0].body, /n’est pas protégée/);
  assert.match(s.calls()[0].input, /scripts\/check\.sh/);
  assert.equal((await s.ui('tasks/' + kitTask.id + '/deploy', 'POST', {})).status, 409, 'jamais fusionnée par Cockpit');
  const main = require('node:child_process').execFileSync('git', ['--git-dir', bare, 'log', '-1', '--format=%s', 'main']).toString().trim();
  assert.equal(main, 'init');
  assert.equal((await s.ui('projects/' + p.id + '/kit', 'POST', {})).status, 409, 'une seule préparation ouverte à la fois');
  // Rétro : Cockpit rassemble PR, fusions et échecs (aucun jeton), puis une tâche livrée par PR.
  github.mergedPrs = async () => [{ number: 3, title: 'Corrige le cache', files: [{ path: 'src/cache.js' }] }];
  const retro = (await s.ui('projects/' + p.id + '/retro', 'POST', {})).body;
  assert.equal(retro.kind, 'retro'); assert.match(retro.instructions, /#3 Corrige le cache \(src\/cache\.js\)/);
});

test('Stop hook: skips the check when nothing changed, runs it for an uncommitted, committed or unknown state', t => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-hook-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const hook = () => spawnSync('bash', [path.join(__dirname, '..', '.claude', 'hooks', 'on-stop.sh')], { cwd: dir, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir, COCKPIT_TASK: '1', COCKPIT_STOP_RETRIES: '2' } }).status;
  // Ce check échoue toujours : 2 = il a tourné, 0 = il a été sauté.
  fs.mkdirSync(path.join(dir, 'scripts')); fs.writeFileSync(path.join(dir, 'scripts', 'check.sh'), 'exit 1\n');
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'init'); git('checkout', '-q', '-b', 'tache');
  assert.equal(hook(), 0, 'nothing changed');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a'); assert.equal(hook(), 2, 'new uncommitted file');
  git('add', '-A'); git('commit', '-qm', 'travail'); assert.equal(hook(), 2, 'commit of the task');
  git('checkout', '-q', 'main'); git('branch', '-m', 'autre'); fs.rmSync(path.join(dir, '.git', 'cockpit-check.tries'), { force: true });
  assert.equal(hook(), 2, 'main branch unknown: the check runs');
});
