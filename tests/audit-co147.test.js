const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), vm = require('node:vm');
const { setup } = require('./helpers/direct-setup.js');
const { createServer } = require('../server.js');

const PASS = { 'scripts/check.sh': '#!/usr/bin/env bash\necho "check vert"\n' };

test('light state: exchanges are sent only for the open tasks; the others are read one by one', async t => {
  const { ui, project, create, launch, lastDone } = await setup(t);
  const p = await project('alpha'), a = await create(p.id), b = await create(p.id);
  await launch(a.id); await lastDone(a.id); await launch(b.id); await lastDone(b.id);
  const { body } = await ui('state?slim=1&full=' + a.id), get = id => body.tasks.find(x => x.id === id);
  assert.ok(!get(a.id).slim); assert.ok(get(a.id).runs[0].result);
  assert.equal(get(b.id).slim, true); assert.equal(get(b.id).runs[0].result, undefined); assert.equal(get(b.id).runs[0].status, 'succeeded');
  assert.ok(get(b.id).runs[0].events.length <= 1);
  const full = await ui('tasks/' + b.id);
  assert.equal(full.status, 200); assert.ok(full.body.runs[0].result); assert.ok(!full.body.slim);
  assert.equal((await ui('tasks/absente')).status, 404);
  assert.ok((await ui('state')).body.tasks.every(x => !x.slim), 'sans « slim », l’état reste complet');
});

test('publishing Cockpit itself is refused while another task runs, unless forced; other repositories are not concerned', async t => {
  const { ui, project, create, launch, lastDone, until, mode } = await setup(t, { projectsOptions: { selfRepository: 'https://github.com/ggzdev/alpha.git' } });
  const p = await project('alpha'), q = await project('beta');
  const mine = await create(p.id), other = await create(q.id), elsewhere = await create(q.id);
  await launch(mine.id); await lastDone(mine.id); await launch(elsewhere.id); await lastDone(elsewhere.id);
  mode('hang'); await launch(other.id); await until(other.id, x => x.runs.at(-1)?.status === 'started');
  const refused = await ui('tasks/' + mine.id + '/deploy', 'POST', {});
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'would-interrupt'); assert.match(refused.body.error, new RegExp(other.code));
  assert.equal((await ui('tasks/' + mine.id + '/accept', 'POST', {})).body.code, 'would-interrupt');
  assert.notEqual((await ui('tasks/' + mine.id + '/deploy', 'POST', { force: true })).body.code, 'would-interrupt');
  assert.notEqual((await ui('tasks/' + elsewhere.id + '/deploy', 'POST', {})).body.code, 'would-interrupt');
  await ui('tasks/' + other.id + '/stop', 'POST', {});
});

test('an automatic deployment of Cockpit waits for the running tasks, then leaves on its own', async t => {
  const s = await setup(t, { repos: { alpha: PASS }, projectsOptions: { selfRepository: 'https://github.com/ggzdev/alpha.git' } });
  const { ui, project, create, launch, until, mode, services } = s;
  const p = await project('alpha'), q = await project('beta'), mine = await create(p.id), other = await create(q.id);
  mode('hang'); await launch(other.id); await until(other.id, x => x.runs.at(-1)?.status === 'started');
  mode('ok'); await launch(mine.id);
  const held = await until(mine.id, x => x.deployAfter);
  assert.match(held.runs.at(-1).events.map(e => e.text).join('\n'), /Déploiement automatique en attente/); assert.ok(!held.deployError);
  await services.at(-1).waitingDeployTick(); assert.ok((await s.task(mine.id)).deployAfter, 'toujours retenu');
  await ui('tasks/' + other.id + '/stop', 'POST', {}); await until(other.id, x => !['pending', 'started'].includes(x.runs.at(-1).status));
  await services.at(-1).waitingDeployTick();
  const sent = await until(mine.id, x => !x.deployAfter && !x.publishing);
  assert.ok(sent.published || sent.deployError || sent.deploys?.length, 'le déploiement a été tenté');
});

test('files and large answers are compressed; an unchanged file is not downloaded again', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co147-'));
  const tasks = Array.from({ length: 300 }, (_, i) => ({ id: 't' + i, title: 'Tâche de démonstration ' + i }));
  const projects = { handle: (req, res, url, json) => json(res, 200, { tasks }), allowedRoute: () => true, close() {} };
  const server = createServer({ projects, stateDir, serverMode: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  const get = (url, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: server.address().port, path: url, headers }, res => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c) })); }).on('error', reject));
  const raw = await get('/app.js'), packed = await get('/app.js', { 'Accept-Encoding': 'gzip' });
  assert.equal(raw.headers['content-encoding'], undefined); assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.ok(packed.body.length < raw.body.length / 2); assert.deepEqual(require('node:zlib').gunzipSync(packed.body), raw.body);
  const again = await get('/app.js', { 'If-None-Match': raw.headers.etag });
  assert.equal(again.status, 304); assert.equal(again.body.length, 0); assert.equal(raw.headers['cache-control'], 'no-cache');
  const state = await get('/api/projects/state', { 'Accept-Encoding': 'gzip' });
  assert.equal(state.headers['content-encoding'], 'gzip'); assert.equal(JSON.parse(require('node:zlib').gunzipSync(state.body)).tasks.length, 300);
  assert.equal((await get('/api/projects/state')).headers['content-encoding'], undefined);
});

const source = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/\bexport (?=async|function|const|class|let)/g, '');

test('an empty address never becomes the page itself; Markdown tables are drawn', () => {
  const c = { location: { href: 'http://localhost/' }, URL }; vm.createContext(c);
  vm.runInContext(source('core.js') + '\n' + source('task-chat.js') + '\nthis.api = { safeUrl, richText };', c);
  assert.equal(c.api.safeUrl(''), '#'); assert.equal(c.api.safeUrl(undefined), '#'); assert.equal(c.api.safeUrl('/a.png'), 'http://localhost/a.png');
  const html = c.api.richText('Avant\n| Nom | État |\n|---|:-:|\n| **A** | <b> |\nAprès');
  assert.match(html, /<th>Nom<\/th><th align="center">État<\/th>/); assert.match(html, /<td align="center">&lt;b&gt;<\/td>/); assert.match(html, /<p>Avant<\/p>/); assert.match(html, /<p>Après<\/p>/);
  assert.doesNotMatch(c.api.richText('a | b\nc | d'), /<table>/);
});

test('radio: an unavailable station list is not requested again at each render', async () => {
  const text = source('radio.js'), body = text.match(/let popularRetry[\s\S]*?\n}\n/)[0];
  let calls = 0; const c = { state: { popular: null }, api: async () => { calls++; throw new Error('indisponible'); }, update() { c.loadPopular(); }, setTimeout() {}, Date };
  vm.createContext(c); vm.runInContext(body + 'this.loadPopular = loadPopular;', c);
  await c.loadPopular(); await c.loadPopular(); await new Promise(r => setImmediate(r));
  assert.equal(calls, 1); assert.equal(c.state.unavailable, 'indisponible');
});
