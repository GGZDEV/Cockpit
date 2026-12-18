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
