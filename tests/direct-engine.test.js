const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const claude = require('../claude-direct.cjs');
const harness = require('../direct-harness.cjs');
const { setup, git, arg } = require('./helpers/direct-setup.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('creating a project prepares the folder: short CLAUDE.md, never committed, engine Claude Code by default', async t => {
  const { project, root, ui } = await setup(t, { repos: { alpha: { 'tests/a.test.js': '', 'src/x.js': '' } } });
  const p = await project('alpha', { description: 'Mon projet', context: { repository: 'https://github.com/ggzdev/alpha', objective: 'Objectif alpha', instructions: 'Répondre en français.' } });
  assert.equal(p.engine, 'claude', 'new projects use Claude Code');
  assert.equal(p.claudeMd.status, 'generated');
  const file = path.join(root, 'alpha', 'CLAUDE.md'), body = fs.readFileSync(file, 'utf8');
  assert.ok(body.length < 2600, 'short and stable: ' + body.length);
  assert.match(body, /Généré par Cockpit/); assert.match(body, /# alpha/); assert.match(body, /Objectif : Objectif alpha/);
  assert.match(body, /Tests : `npm test`/); assert.doesNotMatch(body, /Pile|Dossiers|src\//, 'CO-129 : ni pile ni arborescence, Claude les lit dans le code'); assert.match(body, /Répondre en français/);
  assert.doesNotMatch(body, /Plafonner toute sortie|suite complète|Un seul commit/); assert.doesNotMatch(body, /STATUT: BLOQUÉ/);
  assert.equal(git(path.join(root, 'alpha'), 'status', '--porcelain'), '', 'ignored locally: never committed by accident');
  assert.match(fs.readFileSync(path.join(root, 'alpha', '.git', 'info', 'exclude'), 'utf8'), /^\/CLAUDE\.md$/m);
  // Régénération : permise tant que le fichier n'a pas été retouché, refusée ensuite.
  const again = await ui('projects/' + p.id + '/claude-md', 'POST', {});
  assert.equal(again.status, 200); assert.equal(again.body.claudeMd.status, 'generated');
  fs.appendFileSync(file, '\n- règle ajoutée à la main\n');
  const refused = await ui('projects/' + p.id + '/claude-md', 'POST', {});
  assert.equal(refused.status, 409); assert.match(refused.body.error, /Cockpit ne l’écrase pas/);
  assert.match(fs.readFileSync(file, 'utf8'), /règle ajoutée à la main/);
});

test('an existing CLAUDE.md of the repository is never touched', async t => {
  const { project, root } = await setup(t, { repos: { alpha: { 'CLAUDE.md': '# Mes règles\n' } } });
  const p = await project('alpha');
  assert.equal(p.claudeMd.status, 'existing');
  assert.equal(fs.readFileSync(path.join(root, 'alpha', 'CLAUDE.md'), 'utf8'), '# Mes règles\n');
  assert.equal(git(path.join(root, 'alpha'), 'status', '--porcelain'), '');
});

test('a task goes straight to Claude Code: one call, lean arguments, task folder, no OpenClaw', async t => {
  const { project, create, launch, lastDone, calls, root, dir, feed } = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { expected: 'feature.txt existe', criteria: 'Tests verts' });
  const started = await launch(task.id);
  assert.equal(started.status, 202); assert.equal(started.body.run.engine, 'claude');
  const done = await lastDone(task.id), [call] = calls(), run = done.runs[0];
  assert.equal(calls().length, 1, 'a single call: no analysis, plan, approval or receipt chain');
  assert.equal(feed.sends.length, 0, 'OpenClaw is not involved');
  const a = call.args;
  assert.equal(a[0], '-p'); assert.equal(arg(a, '--output-format'), 'stream-json'); assert.ok(a.includes('--verbose'));
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--exclude-dynamic-system-prompt-sections', '--settings']) assert.ok(!a.includes(flag), flag);
  assert.equal(arg(a, '--tools'), 'default', 'same tools as Claude Code on the desktop'); assert.equal(arg(a, '--permission-mode'), 'bypassPermissions', 'Claude allows everything by default');
  assert.equal(arg(a, '--model'), 'claude-sonnet-5-6', 'Sonnet 5.6 by default');
  assert.ok(!a.includes('--append-system-prompt'), 'no mandatory reply style');
  assert.ok(!a.includes('--system-prompt'), 'default system prompt kept');
  assert.ok(!a.includes('--bare') && !a.includes('--dangerously-skip-permissions'), 'OAuth kept, denials kept');
  assert.ok(!a.includes('--settings'), 'native environment settings inherited');
  assert.match(arg(a, '--session-id'), UUID); assert.equal(arg(a, '--session-id'), a.at(-1), 'session is the last argument');
  const allowed = a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--disallowedTools')), denied = a.slice(a.indexOf('--disallowedTools') + 1, a.indexOf('--add-dir'));
  assert.ok(allowed.includes('Bash') && allowed.includes('WebFetch'), 'any command (node, python…) like Claude Code; denials below still win');
  assert.ok(a.slice(a.indexOf('--add-dir') + 1).includes(require('node:os').tmpdir()), 'temporary folder usable for throwaway scripts');
  for (const d of ['Bash(git push:*)', 'Bash(gh:*)', 'Bash(curl:*)', 'Bash(ssh:*)', 'Bash(npm publish:*)']) assert.ok(denied.includes(d), d);
  assert.ok(!a.includes('--max-budget-usd'), 'no cost cap');
  assert.ok(!a.some(x => x.includes('Ajoute feature.txt')), 'the request goes through stdin, never in argv');
  // Demande courte : la tâche, puis l'environnement préparé et la vérification ; ni contexte de projet ni cadre.
  assert.equal(call.input, `Tâche AL-1 — « ${task.title} »\n\nAjoute feature.txt\n\n## Résultat attendu\nfeature.txt existe\n\n## Critères de réussite\nTests verts`);
  assert.ok(call.input.length < 1400 && !/Objectif alpha|Cadre|publi/i.test(call.input));
  // Dossier de travail : worktree de la tâche, avec le CLAUDE.md du projet ; la copie principale reste intacte.
  assert.ok(call.cwd.startsWith(path.join(dir, 'worktrees')) && call.cwd.endsWith('AL-1'));
  assert.match(call.claudeMd, /Généré par Cockpit/);
  assert.equal(git(path.join(root, 'alpha'), 'status', '--porcelain'), ''); assert.ok(!fs.existsSync(path.join(root, 'alpha', 'feature.txt')));
  assert.deepEqual(call.env, { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-keep', PATH: true }, 'no GitHub token or API key reaches the engine; the subscription login is kept');
  // Résultat, relevé Git et compteurs.
  assert.equal(run.status, 'succeeded'); assert.equal(run.outcome, 'result'); assert.equal(done.status, 'review');
  assert.equal(run.result, 'Fait : feature.txt ajouté et commité.');
  assert.equal(run.summary.branch, done.direct.branch); assert.match(done.direct.branch, /^cockpit\/al-1-/);
  assert.deepEqual(run.summary.files, ['A\tfeature.txt']); assert.deepEqual(run.summary.commits.map(c => c.replace(/^\w+ /, '')), ['Fonction ajoutée']); assert.deepEqual(run.summary.uncommitted, []);
  const m = run.metrics;
  // Totaux du résultat final (tous les modèles, auxiliaire compris) : le flux ne donne pas les sorties complètes. Appels et premier contexte : vus dans le flux.
  assert.deepEqual([m.engine, m.model, m.input, m.cacheWrite, m.cacheRead, m.output, m.calls, m.firstCallContext], ['claude', 'claude-sonnet-5-6', 321, 1300, 2000, 202, 3, 1010]);
  assert.equal(m.totalTokens, 321 + 1300 + 2000 + 202); assert.equal(m.source, 'modelUsage'); assert.equal(m.byModel.length, 2);
  assert.ok(run.events.some(e => e.text === 'Bash · git commit -m x --token=***'), 'secrets masked in the activity log');
});

test('the same session is resumed on every message: same folder, short follow-up, cumulative cost not counted twice', async t => {
  const { project, create, launch, lastDone, calls } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); await lastDone(task.id);
  await launch(task.id, { kind: 'reprise', note: 'Ajoute aussi un test' }); const done = await lastDone(task.id);
  const [first, second] = calls();
  assert.equal(arg(second.args, '--resume'), arg(first.args, '--session-id'), 'same session'); assert.ok(!second.args.includes('--session-id'));
  assert.equal(second.cwd, first.cwd);
  assert.equal(second.input, 'Suite (AL-1) :\nAjoute aussi un test', 'follow-up only: the instructions are not resent');
  const [r1, r2] = done.runs;
  assert.ok(Math.abs(r1.metrics.costUsd - 0.0123) < 1e-9 && Math.abs(r2.metrics.costUsd - 0.0123) < 1e-9, 'the cumulative cost announced by a resumed session is reduced to this run');
  assert.ok(Math.abs(done.direct.costTotal - 0.0246) < 1e-9);
  for (const run of [r1, r2]) assert.deepEqual([run.metrics.input, run.metrics.cacheRead, run.metrics.output, run.metrics.totalTokens], [321, 2000, 202, 3823], 'tokens too are reduced to this run (the session reports cumulative totals)');
  assert.deepEqual(done.direct.usage, { input: 642, cacheWrite: 2600, cacheRead: 4000, output: 404 });
  assert.equal(done.runs.length, 2); assert.equal(done.direct.sessionId, arg(first.args, '--session-id'));
});

test('model: Sonnet 5.6 by default, adjustable per project and per task, never an option in disguise', async t => {
  const { project, create, launch, lastDone, calls, ui } = await setup(t);
  const p = await project('alpha', { direct: { model: 'claude-opus-5-6', effort: 'medium' } });
  assert.equal(p.direct.model, 'claude-opus-5-6');
  const t1 = await create(p.id); await launch(t1.id); await lastDone(t1.id);
  assert.equal(arg(calls()[0].args, '--model'), 'claude-opus-5-6'); assert.equal(arg(calls()[0].args, '--effort'), 'medium');
  const t2 = await create(p.id, { model: 'claude-sonnet-5-6' }); await launch(t2.id); await lastDone(t2.id);
  assert.equal(arg(calls()[1].args, '--model'), 'claude-sonnet-5-6', 'the task wins');
  assert.equal(arg(calls()[1].args, '--effort'), 'medium', 'no task effort: the project one');
  const t4 = await create(p.id, { effort: 'max' }); await launch(t4.id); const d4 = await lastDone(t4.id);
  assert.equal(arg(calls()[2].args, '--effort'), 'max', 'the task effort wins over the project one');
  assert.equal(d4.runs[0].effort, 'max');
  assert.equal((await ui('tasks/' + t4.id, 'PATCH', { effort: '--x' })).body.effort, '', 'an unknown effort is dropped');
  assert.equal((await ui('tasks/' + t4.id, 'PATCH', { effort: 'minimal' })).body.effort, 'minimal');
  assert.equal(harness.engineEffort('claude', 'minimal'), 'low'); assert.equal(harness.engineEffort('codex', 'max'), 'xhigh'); assert.equal(harness.engineEffort('codex', 'bad'), '');
  assert.equal((await ui('tasks/' + t2.id, 'PATCH', { model: '--dangerously-skip-permissions' })).body.model, '', 'a model name can never be an option');
  const q = await project('beta'); assert.equal(q.direct, undefined);
  const t3 = await create(q.id); await launch(t3.id); await lastDone(t3.id);
  assert.equal(arg(calls()[3].args, '--model'), 'claude-sonnet-5-6');
});

test('permission prompts are a task option (off by default): checked, Claude runs in acceptEdits; denials stay in both modes', async t => {
  const { project, create, launch, lastDone, calls, ui } = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { askPermissions: true });
  assert.equal(task.askPermissions, true);
  await launch(task.id); await lastDone(task.id);
  const a = calls()[0].args;
  assert.equal(arg(a, '--permission-mode'), 'acceptEdits');
  assert.ok(a.includes('Bash(git push:*)'), 'denials kept');
  assert.equal((await ui('tasks/' + task.id, 'PATCH', { askPermissions: false })).body.askPermissions, false);
  await launch(task.id, { kind: 'reprise', note: 'Encore' }); await lastDone(task.id);
  assert.equal(arg(calls()[1].args, '--permission-mode'), 'bypassPermissions');
  assert.ok(calls()[1].args.includes('Bash(git push:*)'), 'denials kept without prompts');
});

test('plan first is an option of the task (off by default): read-only plan, remarks revise it, then "execute" resumes the same session', async t => {
  const { project, create, launch, lastDone, calls, ui } = await setup(t);
  const p = await project('alpha');
  const plain = await create(p.id); await launch(plain.id); await lastDone(plain.id);
  assert.equal(arg(calls()[0].args, '--permission-mode'), 'bypassPermissions', 'no plan unless asked');
  assert.equal((await launch(plain.id, { kind: 'execute' })).status, 409, 'nothing to execute');

  const task = await create(p.id, { planFirst: true });
  await launch(task.id); let done = await lastDone(task.id);
  const planCall = calls()[1];
  assert.equal(arg(planCall.args, '--permission-mode'), 'plan'); assert.equal(arg(planCall.args, '--tools'), 'Read,Glob,Grep'); assert.ok(!planCall.args.includes('--allowedTools'));
  assert.match(planCall.input, /## Phase : plan\nNe modifie rien/);
  assert.equal(done.runs[0].outcome, 'plan'); assert.equal(done.status, 'review'); assert.match(done.runs[0].result, /Ajouter feature\.txt/); assert.equal(done.direct.planPending, true);
  assert.deepEqual(done.runs[0].summary.files, [], 'nothing modified by the plan');
  // Remarque pendant que le plan est en attente : le plan est révisé, rien n'est exécuté.
  await launch(task.id, { kind: 'reprise', note: 'Sans toucher au README' }); done = await lastDone(task.id);
  assert.equal(arg(calls()[2].args, '--permission-mode'), 'plan'); assert.equal(arg(calls()[2].args, '--resume'), arg(planCall.args, '--session-id'));
  // Exécution : même session, mode normal, sans réécrire les consignes.
  await launch(task.id, { kind: 'execute', note: 'Vas-y' }); done = await lastDone(task.id);
  const exec = calls()[3];
  assert.equal(arg(exec.args, '--resume'), arg(planCall.args, '--session-id')); assert.equal(arg(exec.args, '--permission-mode'), 'bypassPermissions'); assert.equal(arg(exec.args, '--tools'), 'default');
  assert.equal(exec.input, 'Suite (AL-2) :\nVas-y\n\nLe plan est accepté : exécute-le (ma remarque éventuelle ci-dessus prévaut).');
  assert.equal(done.runs[2].outcome, 'result'); assert.equal(done.direct.planPending, false); assert.equal(done.direct.workStarted, true);
  assert.ok(!('plan' in done) && !('claude' in done), 'no plan record, approval or receipt chain');
});

test('native questions are answered inside the running session, without another launch', async t => {
  const { project, create, launch, until, lastDone, calls, dir, ui } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  fs.writeFileSync(path.join(dir, 'fake', 'mode'), 'native-question');
  await launch(task.id);
  const waiting = await until(task.id, x => x.runs.at(-1)?.interactions?.length);
  const requestId = waiting.runs[0].interactions[0].requestId;
  assert.equal((await ui('tasks/' + task.id + '/respond', 'POST', {requestId, behavior:'allow', answers:{}})).status, 400);
  assert.equal((await ui('tasks/' + task.id + '/respond', 'POST', {requestId:'stale', behavior:'allow'})).status, 409);
  const response = await ui('tasks/' + task.id + '/respond', 'POST', {requestId, behavior:'allow', answers:{'Quelle branche ?':'main'}});
  assert.equal(response.status, 200);
  const done = await lastDone(task.id);
  assert.equal(calls().length, 1); assert.equal(done.runs.length, 1);
  assert.equal(done.runs[0].result, 'Réponse native reçue');
  const wire = JSON.parse(fs.readFileSync(path.join(dir, 'fake', 'responses.log'), 'utf8').trim());
  assert.equal(wire.response.response.updatedInput.answers['Quelle branche ?'], 'main');
  assert.equal(wire.response.response.updatedInput.questions[0].question, 'Quelle branche ?');
  assert.equal((await ui('tasks/' + task.id + '/respond', 'POST', {requestId, behavior:'allow'})).status, 409);
});

test('auto mode (default): a Claude Code safety check still asked under bypassPermissions is allowed by Cockpit, never left waiting', async t => {
  const {project, create, launch, lastDone, dir} = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  fs.writeFileSync(path.join(dir, 'fake', 'mode'), 'native-permission'); await launch(task.id);
  const done = await lastDone(task.id);
  const wire = JSON.parse(fs.readFileSync(path.join(dir, 'fake', 'responses.log'), 'utf8').trim());
  assert.equal(wire.response.response.behavior, 'allow'); assert.equal(wire.response.response.updatedInput.command, 'echo allowed');
  assert.equal(done.runs[0].interactions, undefined);
  assert.equal(done.runs[0].interactionHistory[0].auto, true);
  assert.ok(done.runs[0].events.some(e => /Autorisé automatiquement · Dangerous rm operation/.test(e.text)));
});

test('native permission can be refused without granting a persistent permission', async t => {
  const {project, create, launch, until, lastDone, dir, ui} = await setup(t);
  const p = await project('alpha'), task = await create(p.id, { askPermissions: true });
  fs.writeFileSync(path.join(dir, 'fake', 'mode'), 'native-permission'); await launch(task.id);
  await until(task.id, x => x.runs.at(-1)?.interactions?.length);
  assert.equal((await ui('tasks/'+task.id+'/respond','POST',{requestId:'native-1',behavior:'deny'})).status,200);
  await lastDone(task.id);
  const wire=JSON.parse(fs.readFileSync(path.join(dir,'fake','responses.log'),'utf8').trim());
  assert.equal(wire.response.response.behavior,'deny');
  assert.equal(wire.response.response.updatedPermissions,undefined);
});

test('errors and crashes are reported without leaking secrets; a lost session restarts cleanly with full instructions', async t => {
  const { project, create, launch, lastDone, calls, mode, dir } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  mode('crash'); await launch(task.id); let done = await lastDone(task.id);
  assert.equal(done.runs[0].status, 'failed'); assert.doesNotMatch(JSON.stringify(done), /abcdef123456789/); assert.match(done.runs[0].error, /token=\*\*\*/);
  mode('budget'); await launch(task.id, { kind: 'retry' }); done = await lastDone(task.id);
  assert.equal(done.runs.at(-1).status, 'failed');
  // Session perdue : la reprise échoue proprement, la suivante ouvre une nouvelle session avec les consignes complètes.
  mode('ok'); await launch(task.id, { kind: 'retry' }); await lastDone(task.id);
  fs.writeFileSync(path.join(dir, 'fake', 'sessions.json'), '{}');
  await launch(task.id, { kind: 'reprise', note: 'suite' }); done = await lastDone(task.id);
  assert.match(done.runs.at(-1).error, /session Claude Code de cette tâche est introuvable/); assert.equal(done.direct.sessionId, undefined);
  const n = calls().length;
  await launch(task.id, { kind: 'retry' }); done = await lastDone(task.id);
  const call = calls().at(n);
  assert.match(arg(call.args, '--session-id'), UUID); assert.match(call.input, /## Reprise[\s\S]*session précédente introuvable[\s\S]*git status/);
  assert.equal(done.runs.at(-1).status, 'succeeded');
});

test('no cap per project: old saved limits are ignored; only the parallel runs of the machine are limited', async t => {
  const { project, create, launch, lastDone, mode, ui, calls } = await setup(t);
  const p = await project('alpha', { direct: { maxRuns: 1, maxBudgetUsd: 0.1, taskBudgetUsd: 0.1, timeoutMin: 1 } }), task = await create(p.id);
  for (const key of ['maxRuns', 'maxBudgetUsd', 'taskBudgetUsd', 'timeoutMin']) assert.ok(!(key in harness.directSettings({ [key]: 1 })), key);
  mode('budget'); await launch(task.id); await lastDone(task.id); // coûte 0,5 $ : au-delà de l'ancien plafond
  mode('ok'); assert.equal((await launch(task.id, { kind: 'retry' })).status, 202); const done = await lastDone(task.id);
  assert.equal(done.runs.at(-1).status, 'succeeded'); assert.ok(!calls().some(c => c.args.includes('--max-budget-usd')));
  // Deux exécutions en parallèle au plus.
  // Projets distincts : dans un même projet, la deuxième tâche attendrait son tour (CO-129).
  mode('hang'); const t3 = await create((await project('alpha')).id), t4 = await create((await project('beta')).id), t5 = await create((await project('alpha')).id);
  assert.equal((await launch(t3.id)).status, 202); assert.equal((await launch(t4.id)).status, 202);
  const third = await launch(t5.id); assert.equal(third.status, 409); assert.match(third.body.error, /Déjà 2 exécutions/);
  for (const x of [t3, t4]) await ui('tasks/' + x.id + '/stop', 'POST', {});
  await lastDone(t3.id); await lastDone(t4.id);
});

test('stopping a run kills the process, keeps the session and the folder; a restart marks open runs interrupted', async t => {
  const { project, create, launch, until, ui, mode, calls, make, services, engine } = await setup(t);
  const p = await project('alpha'), task = await create(p.id);
  mode('hang'); await launch(task.id); await until(task.id, x => x.runs[0]?.status === 'started');
  assert.equal((await ui('tasks/' + task.id + '/stop', 'POST', {})).status, 200);
  let done = await until(task.id, x => x.runs[0].status === 'interrupted');
  assert.match(done.runs[0].error, /Arrêtée à votre demande/); assert.equal(done.status, 'blocked'); assert.ok(done.direct.sessionId);
  assert.equal((await ui('tasks/' + task.id + '/stop', 'POST', {})).status, 409);
  mode('ok'); await launch(task.id, { kind: 'retry' }); done = await until(task.id, x => x.runs[1]?.status === 'succeeded');
  assert.equal(arg(calls()[1].args, '--resume'), done.direct.sessionId, 'the stopped session is resumed');
  // Redémarrage pendant une exécution : interrompue, jamais renvoyée.
  mode('hang'); await launch(task.id, { kind: 'reprise', note: 'encore' }); await until(task.id, x => x.runs[2]?.status === 'started');
  const n = calls().length; services[0].close();
  while (engine.active.size) await new Promise(r => setTimeout(r, 20));
  services.push(make());
  done = (services[1].snapshot()).tasks.find(x => x.id === task.id);
  assert.equal(done.runs[2].status, 'interrupted'); assert.equal(calls().length, n, 'nothing is resent');
});

test('automatic fallback is off by default; when on, only after an unavailable engine that did nothing', async t => {
  const { project, create, launch, lastDone, mode, calls, codexCalls, codexMode } = await setup(t, { codexEnabled: true });
  const plain = await project('alpha'), t0 = await create(plain.id);
  mode('quota'); await launch(t0.id); let done = await lastDone(t0.id);
  assert.equal(done.runs.length, 1); assert.equal(done.status, 'blocked'); assert.equal(codexCalls().length, 0, 'no fallback unless the project asks');

  const p = await project('beta', { direct: { fallback: 'codex' } }), task = await create(p.id);
  mode('quota'); await launch(task.id); done = await lastDone(task.id);
  assert.equal(done.runs.length, 2); assert.equal(done.runs[0].status, 'failed'); assert.equal(done.runs[0].fallbackTo, 'codex');
  assert.equal(done.runs[1].engine, 'codex'); assert.equal(done.runs[1].status, 'succeeded'); assert.ok(done.runs[1].fallback);
  assert.equal(codexCalls()[0].cwd, calls()[1].cwd, 'same worktree'); assert.match(codexCalls()[0].input, /## Reprise[\s\S]*quota ou limite d’usage atteint/);
  assert.equal(done.direct.engine, 'codex');

  const t2 = await create(p.id); mode('tool-quota'); await launch(t2.id); done = await lastDone(t2.id);
  assert.equal(done.runs.length, 1, 'the engine had started working: no fallback'); assert.match(done.runs[0].error, /Secours Codex non lancé : le moteur avait commencé/);
  const t3 = await create(p.id); mode('ok'); await launch(t3.id); done = await lastDone(t3.id); assert.equal(done.runs.length, 1, 'no fallback on success');
});

test('old Claude Code versions: optional flags unknown to the installed binary are left out', async t => {
  const { project, create, launch, lastDone, calls, mode } = await setup(t);
  const p = await project('alpha', { direct: { effort: 'high' } }), task = await create(p.id);
  mode('old-cli'); await launch(task.id); await lastDone(task.id);
  const a = calls()[0].args;
  for (const f of ['--settings', '--exclude-dynamic-system-prompt-sections', '--effort']) assert.ok(!a.includes(f), f);
  assert.ok(!a.includes('--strict-mcp-config') && a.includes('--tools') && a.includes('--model'));
});

test('buildArgs: lists are always followed by an option, session id last, web tools in work mode only', () => {
  const a = claude.buildArgs({ mode: 'work', sessionId: 'S', fresh: false, settings: { allowedBash: ['git status', 'npm test'] }, addDirs: ['/tmp/att'] });
  assert.equal(a.at(-2), '--resume'); assert.equal(a.at(-1), 'S');
  assert.equal(arg(a, '--tools'), 'default');
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--allowedTools') + 3), ['Bash(git status:*)', 'Bash(npm test:*)']);
  assert.ok(a.includes('Bash(node ' + claude.VISUAL_CHECK + ':*)') && path.isAbsolute(claude.VISUAL_CHECK), 'visual check allowed even with a restricted list');
  assert.ok(a[a.indexOf('--add-dir') + 3].startsWith('--'));
  assert.ok(!claude.buildArgs({ mode: 'plan', sessionId: 'S', fresh: true, settings: {} }).includes('WebSearch'));
  assert.ok(!a.includes('--append-system-prompt'));
  assert.ok(!claude.buildArgs({ mode: 'plan', sessionId: 'S', fresh: true, settings: {}, flags: new Set() }).includes('--append-system-prompt'));
  // Un projet qui a encore l'ancienne liste restreinte passe au nouveau défaut (toutes les commandes).
  const legacy = ['git status', 'git diff', 'git log', 'git show', 'git add', 'git commit', 'git rev-parse', 'git branch', 'git ls-files', 'npm test', 'npm run test', 'npm run lint', 'npm run build', 'node --test', 'node --check'];
  const b = claude.buildArgs({ mode: 'work', sessionId: 'S', fresh: true, settings: { allowedBash: legacy } });
  assert.deepEqual(b.slice(b.indexOf('--allowedTools') + 1, b.indexOf('--disallowedTools')), ['Bash', 'WebFetch', 'WebSearch']);
});

test('repository and worktree safety: ready copy under the projects folder, no symlink, one worktree per task, foreign folders refused', async t => {
  const { engine, root, dir } = await setup(t);
  const base = { id: 'abcdef12-0000', workspace: { status: 'ready', path: path.join(root, 'alpha') } };
  assert.equal(await engine.repository(base), fs.realpathSync(path.join(root, 'alpha')));
  await assert.rejects(engine.repository({ ...base, workspace: { status: 'cloning', path: base.workspace.path } }), /pas prête/);
  await assert.rejects(engine.repository({ ...base, workspace: { status: 'ready', path: root + '/alpha/../alpha' } }), /refusé/);
  fs.mkdirSync(path.join(dir, 'ailleurs')); await assert.rejects(engine.repository({ ...base, workspace: { status: 'ready', path: path.join(dir, 'ailleurs') } }), /dossier des projets/);
  fs.symlinkSync(path.join(root, 'alpha'), path.join(root, 'lien')); await assert.rejects(engine.repository({ ...base, workspace: { status: 'ready', path: path.join(root, 'lien') } }), /lien symbolique/);
  const repo = await engine.repository(base), task = { id: '123456-uuid', code: 'AL-7' };
  const wt = await engine.worktree(base, task, repo);
  assert.ok(wt.created && wt.baseSha && wt.branch === 'cockpit/al-7-123456'); assert.ok(wt.path.startsWith(path.join(dir, 'worktrees')));
  assert.deepEqual({ ...(await engine.worktree(base, task, repo)), created: undefined }, { path: wt.path, branch: wt.branch, created: undefined }, 'idempotent');
  fs.mkdirSync(path.join(dir, 'worktrees', 'beta-abcdef12', 'AL-8'), { recursive: true });
  const beta = { ...base, workspace: { status: 'ready', path: path.join(root, 'beta') } };
  await assert.rejects(engine.worktree(beta, { id: 'zzzzzz-uuid', code: 'AL-8' }, await engine.repository(beta)), /n’est pas le worktree de cette tâche/);
});

test('directSettings, redact, verdict and fallback decision', () => {
  const s = harness.directSettings({ model: '--bad', effort: 'nope', fallback: 'openclaw', allowedBash: 'git status\n\nnpm test' });
  assert.equal(s.model, 'claude-sonnet-5-6'); assert.equal(s.effort, ''); assert.equal(s.fallback, ''); assert.deepEqual(s.allowedBash, ['git status', 'npm test']);
  const legacy = m => harness.directSettings({ model: m }).model;
  assert.deepEqual(['claude-opus-5-5', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-6', 'opus', 'gpt-5.6-sol'].map(legacy),
    ['claude-opus-5-6', 'claude-fable-5-2', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6', 'opus', 'gpt-5.6-sol'], 'old Anthropic IDs move to their current successor');
  assert.equal(harness.redact('Authorization: Bearer abcdefghijklmnop and sk-ant-abcdefghijk'), 'Authorization: Bearer *** and sk-ant-***');
  assert.deepEqual(harness.verdict('Voilà\nSTATUT: TERMINÉ'), { status: 'done', body: 'Voilà' });
  assert.deepEqual(harness.verdict('Pas de marqueur'), { status: '', body: 'Pas de marqueur' });
  assert.equal(harness.verdict('Q ?\n**STATUT: BLOQUÉE**').status, 'blocked');
  const clean = { head: 'a', status: '' };
  assert.equal(harness.fallbackDecision({ result: {}, activity: 0, errorText: '429 rate limit', before: clean, after: clean }).ok, true);
  assert.equal(harness.fallbackDecision({ result: {}, activity: 1, errorText: '429', before: clean, after: clean }).ok, false);
  assert.equal(harness.fallbackDecision({ result: {}, activity: 0, errorText: '429', before: clean, after: { head: 'a', status: '?? x' } }).ok, false);
  assert.equal(harness.fallbackDecision({ result: { timedOut: true }, errorText: '429', before: clean, after: clean }).ok, false);
});


test('engine children do not inherit Cockpit server settings', () => {
  const env = harness.childEnv({ PATH: '/bin', COCKPIT_SERVER_MODE: '1', COCKPIT_DIRECT: '1', COCKPIT_WEB_PASSWORD_FILE: '/private/password', CLAUDE_CODE_OAUTH_TOKEN: 'login' }, { keep: ['CLAUDE_CODE_OAUTH_TOKEN'] });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'login');
  assert.equal(Object.keys(env).some(k => k.startsWith('COCKPIT_')), false);
});

test('closing a task publishes its branch: merged into main and pushed to GitHub by Cockpit, no agent', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); const done = await lastDone(task.id);
  assert.ok(done.direct.branch);
  fs.appendFileSync(path.join(done.direct.cwd, 'README.md'), 'réécrit par les tests\n'); // non committé : laissé de côté, sans bloquer
  const closed = await ui('tasks/' + task.id + '/accept', 'POST', {});
  assert.equal(closed.status, 200, JSON.stringify(closed.body)); assert.equal(closed.body.status, 'done');
  assert.equal(closed.body.published.branch, 'main'); assert.deepEqual(closed.body.published.leftOut, ['README.md']);
  assert.doesNotMatch(git(origin, 'show', 'main:README.md'), /réécrit/);
  assert.equal(git(origin, 'rev-parse', 'main'), closed.body.published.commit, 'pushed to the remote');
  assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^AL-1 · /);
  assert.equal(git(origin, 'show', 'main:feature.txt').length > 0, true);
  // Rouverte puis close à nouveau sans nouveau travail : rien n'est refait.
  await ui('tasks/' + task.id, 'PATCH', { status: 'todo' });
  const again = await ui('tasks/' + task.id + '/accept', 'POST', {});
  assert.equal(again.status, 200); assert.equal(again.body.published.commit, closed.body.published.commit);
});

test('« Clore » without deploying: the task is done, its branch is neither merged nor pushed', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), task = await create(p.id), head = git(origin, 'rev-parse', 'main');
  await launch(task.id); const done = await lastDone(task.id);
  assert.ok(done.direct.branch);
  const closed = await ui('tasks/' + task.id + '/accept', 'POST', { publish: false });
  assert.equal(closed.status, 200, JSON.stringify(closed.body)); assert.equal(closed.body.status, 'done');
  assert.equal(closed.body.published, undefined);
  assert.equal(git(origin, 'rev-parse', 'main'), head, 'nothing pushed');
  assert.equal(git(local, 'rev-parse', 'main'), head, 'nothing merged');
});

test('« Déployer » publishes without closing; « Clore » then keeps it; « Annuler » reverts everything the task brought, and a redeploy restores it', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); const done = await lastDone(task.id);
  assert.equal((await ui('tasks/' + task.id + '/rollback', 'POST', {})).status, 409, 'nothing deployed: nothing to roll back');
  const deployed = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(deployed.status, 200, JSON.stringify(deployed.body));
  assert.equal(deployed.body.status, done.status, 'the task stays open'); assert.notEqual(deployed.body.status, 'done');
  assert.equal(git(origin, 'rev-parse', 'main'), deployed.body.published.commit);
  assert.ok(git(origin, 'show', 'main:feature.txt').length > 0);
  // Clore après vérification : rien de plus n'est publié.
  const closed = await ui('tasks/' + task.id + '/accept', 'POST', { publish: false });
  assert.equal(closed.body.status, 'done'); assert.equal(closed.body.published.commit, deployed.body.published.commit);
  assert.equal(git(origin, 'rev-parse', 'main'), deployed.body.published.commit);
  // Annuler : un commit d'annulation retire le travail de main, la tâche repasse « À faire », sa branche est conservée.
  const undone = await ui('tasks/' + task.id + '/rollback', 'POST', {});
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.status, 'todo'); assert.equal(undone.body.published, undefined);
  assert.equal(git(origin, 'rev-parse', 'main'), undone.body.rolledBack.commit);
  assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^Annulation de AL-1 · /);
  assert.throws(() => git(origin, 'show', 'main:feature.txt'), 'feature.txt removed from main');
  assert.ok(git(local, 'rev-parse', done.direct.branch), 'work branch kept');
  // Redéployer la même tâche rétablit son travail.
  const again = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(again.status, 200, JSON.stringify(again.body)); assert.equal(again.body.rolledBack, undefined);
  assert.ok(git(origin, 'show', 'main:feature.txt').length > 0, 'feature.txt is back');
});

test('« Déployer » commits what the agent left uncommitted in the task folder, then publishes it', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); const done = await lastDone(task.id);
  git(done.direct.cwd, 'reset', '-q', 'HEAD~1'); // comme CO-57 : le travail est là, sans commit
  fs.writeFileSync(path.join(done.direct.cwd, 'nouveau.txt'), 'nouveau\n');
  const r = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.published.committed, 2);
  assert.equal(git(done.direct.cwd, 'status', '--porcelain'), '', 'nothing left behind');
  assert.ok(git(origin, 'show', 'main:feature.txt').length > 0); assert.equal(git(origin, 'show', 'main:nouveau.txt').trim(), 'nouveau');
  assert.match(git(done.direct.cwd, 'log', '-1', '--format=%s'), /^AL-1 · /);
  assert.throws(() => git(origin, 'show', 'main:CLAUDE.md'), 'Cockpit CLAUDE.md never committed');
});

test('each deploy is a marker of the conversation; « Revenir ici » brings conversation, task branch and production back to it', async t => {
  const { project, create, launch, lastDone, until, ui, root, dir, calls } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); const done = await lastDone(task.id);
  const first = (await ui('tasks/' + task.id + '/deploy', 'POST', {})).body;
  assert.equal(first.deploys.length, 1); assert.equal(first.deploys[0].status, 'sent'); assert.equal(first.deploys[0].runId, first.runs[0].id);
  assert.equal(first.deploys[0].head, git(done.direct.cwd, 'rev-parse', 'HEAD'));
  // On continue d'itérer, puis on redéploie : feature.txt a deux lignes en production.
  await launch(task.id, { note: 'Encore', kind: 'reprise' }); await until(task.id, v => v.runs[1]?.status === 'succeeded');
  const second = (await ui('tasks/' + task.id + '/deploy', 'POST', {})).body;
  assert.equal(second.deploys.length, 2); assert.equal(git(origin, 'show', 'main:feature.txt').trim().split('\n').length, 2);
  assert.equal((await ui('tasks/' + task.id + '/rewind', 'POST', { deployId: second.deploys[1].id })).status, 409, 'nothing changed since the last deploy');
  const back = await ui('tasks/' + task.id + '/rewind', 'POST', { deployId: first.deploys[0].id });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  const v = back.body;
  assert.equal(git(origin, 'show', 'main:feature.txt').trim().split('\n').length, 1, 'production back to the first deploy');
  assert.match(git(origin, 'log', '-1', '--format=%s', 'main'), /^Retour de AL-1 au déploiement du /);
  assert.equal(git(done.direct.cwd, 'rev-parse', 'HEAD'), first.deploys[0].head, 'task branch back to the deployed commit');
  assert.ok(git(local, 'rev-parse', v.rewinds[0].backup), 'abandoned state kept in Git');
  assert.equal(v.runs[1].rewound, first.deploys[0].id); assert.equal(v.runs[0].rewound, undefined); assert.equal(v.deploys[1].rewound, true);
  assert.equal(v.deploys[0].status, 'sent', 'production changed: waits for the redeploy'); assert.equal(v.published.commit, v.deploys[0].commit);
  assert.equal(v.direct.sessionId, undefined);
  // L'agent repart d'une nouvelle session, prévenue du retour.
  await launch(task.id, { note: 'Autre piste', kind: 'reprise' }); await until(task.id, x => x.runs[2]?.status === 'succeeded');
  const call = calls().at(-1);
  assert.ok(call.args.includes('--session-id')); assert.match(call.input, /Reprise après un retour arrière/); assert.match(call.input, /Autre piste/);
  // Redéployer ensuite envoie le nouveau travail ; « Annuler » retire tout ce qui reste.
  fs.writeFileSync(path.join(done.direct.cwd, 'autre.txt'), 'autre piste\n'); git(done.direct.cwd, 'add', 'autre.txt'); git(done.direct.cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'autre piste');
  const third = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(third.status, 200, JSON.stringify(third.body)); assert.equal(git(origin, 'show', 'main:autre.txt').trim(), 'autre piste');
  assert.equal(third.body.deploys.filter(x => !x.rewound).length, 2);
  const undone = await ui('tasks/' + task.id + '/rollback', 'POST', {});
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.throws(() => git(origin, 'show', 'main:feature.txt'), 'everything removed');
});

test('closing several tasks at once publishes them one after the other: nothing lost, even if GitHub moved meanwhile', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git'), other = path.join(dir, 'autre-poste');
  const cp = require('node:child_process'), who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
  cp.execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const p = await project('alpha'), tasks = [];
  for (const i of [1, 2, 3]) {
    const task = await create(p.id); await launch(task.id); const done = await lastDone(task.id);
    // Chaque tâche livre son propre fichier (le faux Claude produit toujours le même commit feature.txt).
    git(done.direct.cwd, 'reset', '-q', '--hard', 'HEAD~1'); fs.writeFileSync(path.join(done.direct.cwd, `tache-${i}.txt`), `tâche ${i}\n`);
    git(done.direct.cwd, 'add', '.'); git(done.direct.cwd, ...who, 'commit', '-qm', 'tâche ' + i);
    tasks.push(task);
  }
  // Un autre poste pousse sur GitHub pendant ce temps.
  cp.execFileSync('git', ['clone', '-q', origin, other]);
  fs.writeFileSync(path.join(other, 'ailleurs.txt'), 'autre poste\n'); git(other, 'add', '.'); git(other, ...who, 'commit', '-qm', 'ailleurs'); git(other, 'push', '-q', 'origin', 'main');
  const closed = await Promise.all(tasks.map(x => ui('tasks/' + x.id + '/accept', 'POST', {})));
  for (const r of closed) { assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'done'); }
  const files = git(origin, 'ls-tree', '--name-only', 'main').split('\n');
  for (const f of ['tache-1.txt', 'tache-2.txt', 'tache-3.txt', 'ailleurs.txt']) assert.ok(files.includes(f), f + ' publié');
  assert.equal(git(origin, 'rev-parse', 'main'), git(local, 'rev-parse', 'main'));
  const subjects = git(origin, 'log', '--format=%s', 'main');
  for (const x of tasks) assert.match(subjects, new RegExp('^' + x.code + ' · ', 'm'));
});

test('closing refuses to publish over uncommitted changes in the local copy, and leaves the task open', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin);
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); await lastDone(task.id);
  fs.appendFileSync(path.join(local, 'README.md'), 'modif locale\n');
  const r = await ui('tasks/' + task.id + '/accept', 'POST', {});
  assert.equal(r.status, 409); assert.match(r.body.error, /non committées/);
  assert.notEqual((await ui('state')).body.tasks.find(x => x.id === task.id).status, 'done');
  assert.equal(git(origin, 'log', '--format=%s', 'main'), 'init');
});

test('a branch in conflict with main is noted on the task (shown in its conversation) and cleared once published', async t => {
  const { project, create, launch, lastDone, ui, root, dir } = await setup(t);
  const local = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  require('node:child_process').execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin);
  const p = await project('alpha'), task = await create(p.id);
  await launch(task.id); const done = await lastDone(task.id);
  fs.writeFileSync(path.join(local, 'feature.txt'), 'autre version\n');
  git(local, '-c', 'user.name=T', '-c', 'user.email=t@t', 'add', 'feature.txt');
  git(local, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'concurrent');
  const r = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.code, 'merge-conflict', r.body.error); assert.match(r.body.error, /entre en conflit avec main/);
  const saved = (await ui('state')).body.tasks.find(x => x.id === task.id);
  assert.equal(saved.mergeConflict.branch, 'main'); assert.deepEqual(saved.mergeConflict.files, ['feature.txt']);
  assert.equal(git(local, 'status', '--porcelain'), '', 'merge aborted');
  // L'agent récupère main et résout : la publication suivante passe et efface le conflit.
  git(done.direct.cwd, '-c', 'user.name=T', '-c', 'user.email=t@t', 'merge', '-q', 'main', '-X', 'theirs', '-m', 'récupère main');
  const ok = await ui('tasks/' + task.id + '/deploy', 'POST', {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.mergeConflict, undefined);
});

test('Claude owns preparation and verification; project instructions refresh across the same session', async t => {
  let preparations = 0;
  const taskEnv = { plan: () => { preparations++; return null; }, testScript: () => true, baseline: async () => { preparations++; }, install: async () => { preparations++; } };
  const s = await setup(t, { taskEnv });
  const p = await s.project('alpha'), x = await s.create(p.id);
  await s.launch(x.id); let done = await s.lastDone(x.id);
  const session = done.direct.sessionId;
  await s.ui('projects/' + p.id, 'PATCH', { context: { ...p.context, instructions: 'Updated project instruction 123' } });
  await s.launch(x.id, { note: 'Continue only', kind: 'reprise' });
  done = await s.until(x.id, v => v.runs[1]?.status === 'succeeded');
  assert.equal(preparations, 0);
  assert.equal(done.direct.sessionId, session);
  assert.equal(s.calls()[1].input, 'Suite (AL-1) :\nContinue only');
  assert.match(fs.readFileSync(path.join(done.direct.cwd, 'CLAUDE.md'), 'utf8'), /Updated project instruction 123/);
});

test('waiting on a native permission pauses Cockpit execution time; approval is one-shot', async t => {
  const {engine,root,mode}=await setup(t); mode('native-permission');
  const args=engine.buildArgs({fresh:true,sessionId:require('node:crypto').randomUUID(),settings:{}});
  const result=await engine.run({runId:'timer-probe',args,cwd:path.join(root,'alpha'),prompt:'Probe',timeoutMs:1000,onEvent:ev=>{
    if(ev.kind==='interaction') setTimeout(()=>engine.respond('timer-probe',ev.requestId,{behavior:'allow',updatedInput:{}}),1200);
  }});
  assert.equal(result.timedOut,false); assert.equal(result.code,0); assert.ok(result.durationMs>=1200);
  assert.equal(engine.respond('timer-probe','native-1',{behavior:'allow'}),false);
});

test('stop during a native question invalidates its pending answer',async t=>{
 const {project,create,launch,until,lastDone,mode,ui}=await setup(t);
 const p=await project('alpha'), task=await create(p.id); mode('native-question'); await launch(task.id);
 await until(task.id,x=>x.runs.at(-1)?.interactions?.length);
 await ui('tasks/'+task.id+'/stop','POST',{}); const done=await lastDone(task.id);
 assert.equal(done.runs[0].interactions,undefined);
 assert.equal((await ui('tasks/'+task.id+'/respond','POST',{requestId:'native-1',behavior:'allow',answers:{'Quelle branche ?':'main'}})).status,409);
});

test('CO-161 · the run summary only counts the work of the task, even after production was merged into its branch', async t => {
  const { engine, root, dir } = await setup(t), base = { id: 'abcdef12-0000', workspace: { status: 'ready', path: path.join(root, 'alpha') } };
  const cp = require('node:child_process'), repo = path.join(root, 'alpha'), origin = path.join(dir, 'origin-alpha.git');
  const at = (cwd, ...args) => cp.execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8' }).trim();
  const write = (cwd, name, text, message) => { fs.writeFileSync(path.join(cwd, name), text); at(cwd, 'add', '-A'); at(cwd, 'commit', '-q', '-m', message); };
  cp.execFileSync('git', ['clone', '-q', '--bare', repo, origin]); at(repo, 'remote', 'add', 'origin', origin); at(repo, 'fetch', '-q', 'origin');
  const prod = at(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), wt = await engine.worktree(base, { id: '161161-uuid', code: 'AL-9' }, repo);
  const publish = (branch, subject) => { at(repo, 'merge', '-q', '--no-ff', '-m', subject, branch); at(repo, 'push', '-q', 'origin', prod); };
  const other = (name, code) => { at(repo, 'checkout', '-q', '-b', 'autre-' + code); write(repo, name, name, code + ' · autre travail'); at(repo, 'checkout', '-q', prod); publish('autre-' + code, code + ' · Autre'); };
  const read = async () => { const s = await engine.summary({ cwd: wt.path, baseSha: wt.baseSha, prod, code: 'AL-9' }); return { files: s.files, commits: s.commits.map(c => c.replace(/^\w+ /, '')) }; };

  write(wt.path, 'mien.txt', '1', 'Mon ajout'); other('autre.txt', 'AL-10');
  at(wt.path, 'merge', '-q', '--no-ff', '-m', 'Fusion de main', 'origin/' + prod);
  assert.deepEqual(await read(), { files: ['A\tmien.txt'], commits: ['Fusion de main', 'Mon ajout'] }, 'before any publication');

  // Publiée, puis la production (avec une autre tâche) revient dans la branche en avance rapide : le travail publié compte toujours.
  publish(wt.branch, 'AL-9 · Ma tâche'); other('autre2.txt', 'AL-11'); at(wt.path, 'merge', '-q', '--ff-only', 'origin/' + prod);
  write(wt.path, 'mien.txt', '2', 'Ma retouche');
  assert.deepEqual(await read(), { files: ['A\tmien.txt'], commits: ['Ma retouche', 'Fusion de main', 'Mon ajout'] });
});
