const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { setup } = require('./helpers/direct-setup.js');
const { create, plainLauncher, lineReader } = require('../agent-runner.cjs');

// CO-147 : agents hors du service. « Redémarrer » = fermer le service de projets, puis en recréer un sur les mêmes données.
async function bench(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co147-runs-'));
  t.after(() => new Promise(r => setTimeout(() => { fs.rmSync(root, { recursive: true, force: true }); r(); }, 300)));
  const s = await setup(t, { ...options, engine: { detached: create({ root, launcher: plainLauncher }) } });
  const restart = () => { s.services.at(-1).close(); s.services.push(s.make()); };
  const wait = async check => { const end = Date.now() + 10000; while (!check()) { if (Date.now() > end) throw new Error('Délai dépassé'); await new Promise(r => setTimeout(r, 25)); } };
  return { ...s, root, restart, wait, folder: run => path.join(root, run.id) };
}

test('a detached agent works like before, leaves no folder and never leaves its token on the disk', async t => {
  const s = await bench(t), p = await s.project('alpha'), task = await s.create(p.id);
  await s.launch(task.id); const done = await s.lastDone(task.id), run = done.runs.at(-1);
  assert.equal(run.status, 'succeeded'); assert.match(run.result, /feature\.txt ajouté/); assert.equal(run.summary.commits.length, 1); assert.ok(run.metrics.totalTokens > 0);
  await s.wait(() => !fs.readdirSync(s.root).length);
});

test('a question asked before a restart is still answerable after it, and the run ends normally', async t => {
  const s = await bench(t), p = await s.project('alpha'), task = await s.create(p.id);
  s.mode('native-question'); await s.launch(task.id);
  const asked = await s.until(task.id, x => x.runs.at(-1)?.interactions?.length), run = asked.runs.at(-1);
  assert.ok(!fs.existsSync(path.join(s.folder(run), 'job.json')), 'consigne (avec le jeton) effacée');
  s.restart();
  const back = await s.until(task.id, x => x.runs.at(-1).interactions?.length);
  assert.equal(back.runs.length, 1); assert.equal(back.runs[0].status, 'started'); assert.equal(back.runs[0].interactions.length, 1);
  assert.match(back.runs[0].events.map(e => e.text).join('\n'), /l’exécution continue/);
  const item = back.runs[0].interactions[0], answers = Object.fromEntries(item.request.input.questions.map(q => [q.question, q.options?.[0]?.label || 'main']));
  assert.equal((await s.ui('tasks/' + task.id + '/respond', 'POST', { requestId: item.requestId, behavior: 'allow', answers })).status, 200);
  const done = await s.lastDone(task.id);
  assert.equal(done.runs[0].status, 'succeeded'); assert.equal(done.runs[0].result, 'Réponse native reçue');
});

test('an agent that finishes while Cockpit is down is recorded at the next start, once', async t => {
  const s = await bench(t), p = await s.project('alpha'), task = await s.create(p.id);
  await s.launch(task.id); await s.until(task.id, x => s.engine.active.size > 0);
  const run = (await s.task(task.id)).runs.at(-1); s.services.at(-1).close();
  await s.wait(() => fs.existsSync(path.join(s.folder(run), 'out.jsonl')) && /"type":"result"/.test(fs.readFileSync(path.join(s.folder(run), 'out.jsonl'), 'utf8')));
  s.services.push(s.make());
  const done = await s.lastDone(task.id);
  assert.equal(done.runs.length, 1); assert.equal(done.runs[0].status, 'succeeded'); assert.equal(done.runs[0].summary.commits.length, 1); assert.equal(done.status, 'review');
});

test('after a restart, « Arrêter » still stops the agent; a killed runner is reported as interrupted', async t => {
  const s = await bench(t), p = await s.project('alpha'), a = await s.create(p.id);
  s.mode('hang'); await s.launch(a.id); await s.until(a.id, x => x.runs.at(-1)?.status === 'started');
  const pidOf = run => JSON.parse(fs.readFileSync(path.join(s.folder(run), 'state.json')));
  const first = pidOf((await s.task(a.id)).runs[0]); s.restart();
  assert.doesNotThrow(() => process.kill(first.pid, 0), 'toujours en marche après le redémarrage');
  await new Promise(r => setTimeout(r, 300)); await s.ui('tasks/' + a.id + '/stop', 'POST', {});
  const stopped = await s.lastDone(a.id); assert.equal(stopped.runs[0].status, 'interrupted'); assert.match(stopped.runs[0].error, /Arrêtée à votre demande/);
  assert.throws(() => process.kill(first.pid, 0));
  await s.launch(a.id, { kind: 'reprise', note: 'Encore' }); await s.until(a.id, x => x.runs.at(-1).status === 'started' && s.engine.active.size);
  const second = pidOf((await s.task(a.id)).runs.at(-1)); process.kill(second.runner, 'SIGKILL'); process.kill(-second.pid, 'SIGKILL');
  const lost = await s.lastDone(a.id); assert.equal(lost.runs.at(-1).status, 'interrupted'); assert.match(lost.runs.at(-1).error, /a été coupée/);
});

test('a missing program is reported; a detached agent does not hold back the publication of Cockpit', async t => {
  const seen = []; let size = 0; const read = lineReader(l => seen.push(l)), bytes = Buffer.from('{"a":"é"}\n{"b":1}\n');
  for (; size < bytes.length; size++) read(bytes.subarray(size, size + 1)); assert.deepEqual(seen, ['{"a":"é"}', '{"b":1}']);
  const s = await bench(t, { projectsOptions: { selfRepository: 'https://github.com/ggzdev/alpha' } }), p = await s.project('alpha'), q = await s.project('beta');
  const mine = await s.create(p.id), other = await s.create(q.id);
  await s.launch(mine.id); await s.lastDone(mine.id);
  s.mode('hang'); await s.launch(other.id); await s.until(other.id, x => x.runs.at(-1)?.status === 'started');
  assert.notEqual((await s.ui('tasks/' + mine.id + '/deploy', 'POST', {})).body.code, 'would-interrupt');
  await s.ui('tasks/' + other.id + '/stop', 'POST', {}); await s.lastDone(other.id);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co147-x-')), child = create({ root, launcher: plainLauncher }).spawn('x', '/introuvable/claude', [], { cwd: root, env: {} });
  assert.equal(await new Promise(r => child.on('error', e => r(e.code))), 'ENOENT'); fs.rmSync(root, { recursive: true, force: true });
});

test('a runner whose folder disappears stops its agent instead of staying orphaned', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co147-orphan-')), file = name => path.join(dir, name);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file('job.json'), JSON.stringify({ file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: os.tmpdir(), env: process.env }));
  await plainLauncher(dir);
  const wait = async check => { const end = Date.now() + 10000; while (!check()) { if (Date.now() > end) throw new Error('Délai dépassé'); await new Promise(r => setTimeout(r, 25)); } };
  await wait(() => fs.existsSync(file('state.json')));
  const state = JSON.parse(fs.readFileSync(file('state.json'), 'utf8')), alive = pid => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
  assert.ok(alive(state.runner) && alive(state.pid));
  fs.rmSync(dir, { recursive: true, force: true });
  await wait(() => !alive(state.runner) && !alive(state.pid));
});

// CO-148 : relecture, vérification et découpage tournent aussi hors du service.
test('a review survives a restart of Cockpit: its verdict is recorded and nothing is reported as interrupted', async t => {
  const s = await bench(t), p = await s.project('alpha'), task = await s.create(p.id);
  await s.launch(task.id); await s.lastDone(task.id);
  s.mode('native-permission'); // la relecture attend une réponse : elle est donc en cours au moment du redémarrage
  const respond = s.engine.respond; s.engine.respond = () => false;
  await s.ui('tasks/' + task.id + '/review', 'POST', {});
  const run = (await s.until(task.id, x => x.runs.at(-1).aux === 'review' && x.runs.at(-1).status === 'started')).runs.at(-1);
  await s.wait(() => /can_use_tool/.test(fs.readFileSync(path.join(s.folder(run), 'out.jsonl'), 'utf8')));
  s.engine.respond = respond; s.restart();
  const done = await s.until(task.id, x => x.runs.at(-1).review);
  assert.equal(done.runs.length, 2); assert.equal(done.runs[1].status, 'succeeded'); assert.equal(done.status, 'review');
  assert.match(done.runs[1].events.map(e => e.text).join('\n'), /l’exécution continue/);
  assert.equal(done.runs[1].events.filter(e => /a démarré/.test(e.text)).length, 1, 'un seul démarrage au journal');
  await s.wait(() => !fs.readdirSync(s.root).length);
});

test('a verification that ends while Cockpit is down still compares the folder with its state at the start', async t => {
  const s = await bench(t, { repos: { alpha: { '.claude/skills/verify/SKILL.md': '---\nname: verify\n---\nnpm start' } } }), p = await s.project('alpha'), task = await s.create(p.id);
  await s.launch(task.id); await s.lastDone(task.id);
  fs.writeFileSync(path.join(s.dir, 'fake', 'reply'), 'Observé 200.\nVÉRIFIÉ: OUI'); // le faux Claude commite en plus : le check est à refaire
  await s.ui('tasks/' + task.id + '/verify', 'POST', { capture: true });
  const run = (await s.until(task.id, x => x.runs.at(-1).aux === 'verify' && s.engine.active.size)).runs.at(-1); s.services.at(-1).close();
  const output = path.join(s.folder(run), 'out.jsonl');
  await s.wait(() => fs.existsSync(output) && /"type":"result"/.test(fs.readFileSync(output, 'utf8')));
  s.services.push(s.make());
  const done = await s.until(task.id, x => x.runs.at(-1).verified), last = done.runs.at(-1);
  assert.equal(last.verified, 'OUI'); assert.equal(done.checkStale, true); assert.ok(!('before' in last) && !('visualDir' in last));
});
