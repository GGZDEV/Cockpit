const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createProjects } = require('../projects.cjs');
const { docsTask } = require('../project-docs.cjs');

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

// Passerelle OpenClaw simulée : l'agent répond aussitôt avec la réponse configurée.
function fakeFeedMe() {
  const state = { sends: [], reply: 'README, docs/ et CHANGELOG mis à jour.\nSTATUT: TERMINÉ' };
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    let body = ''; for await (const c of req) body += c; body = body ? JSON.parse(body) : {};
    if (req.url === '/api/agents/') return send(200, { connections: [{ id: 'c1', name: 'OpenClaw', kind: 'openclaw', gateway: { state: 'connected' }, catalog: { agents: [{ id: 'homelab', name: 'homelab' }] } }] });
    if (req.url === '/api/agents/conversations' && req.method === 'POST') return send(200, { id: 'conv' + (state.sends.length + 1) });
    if (/^\/api\/agents\/conversations\/[^/]+\/messages$/.test(req.url)) {
      state.sends.push(body.text);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: start\ndata: {}\n\n');
      res.write('event: replace\ndata: ' + JSON.stringify({ text: state.reply }) + '\n\n'); res.write('event: done\ndata: {"status":"complete"}\n\n'); return res.end();
    }
    send(200, { messages: [], active: false });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, state, origin: 'http://127.0.0.1:' + server.address().port })));
}

async function setup(t) {
  const feed = await fakeFeedMe();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-docs-'));
  const workspaces = { target: repo => path.join(dir, repo.split('/').pop()), clone: async repo => ({ path: path.join(dir, repo.split('/').pop()), reused: false }),
    git: async args => args.includes('rev-parse') ? SHA + '\n' : '' };
  const projects = createProjects({ dataDir: dir, discover: async () => feed.origin, reconcileEvery: 3600000, workspaces, directEnabled: false });
  t.after(() => { projects.close(); feed.server.closeAllConnections(); feed.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const ui = async (route, method = 'GET', body) => {
    const res = { status: 0, headers: {}, chunks: [], writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(v) { if (v) this.chunks.push(Buffer.from(v)); this.done?.(); } };
    const finished = new Promise(r => { res.done = r; });
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = { method, headers: {}, async *[Symbol.asyncIterator]() { if (data) yield data; } };
    projects.handle(req, res, new URL('http://localhost/api/projects/' + route), (r, s, v) => { r.writeHead(s, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(v)); });
    await finished;
    return { status: res.status, body: JSON.parse(Buffer.concat(res.chunks)) };
  };
  return { ui, projects, feed };
}
const settle = () => new Promise(r => setTimeout(r, 200));
const agent = { connectionId: 'c1', agentId: 'homelab', name: 'homelab' };

test('the documentation brief covers README, technical docs, screenshots and the date, and never pushes by itself', () => {
  const first = docsTask({ name: 'Site' });
  assert.match(first.title, /Documentation/);
  assert.match(docsTask({ name: 'Site' }, {}, { today: '2026-12-08' }).instructions, /Documentation à jour au 2026-12-08/);
  for (const word of ['README.md', 'docs/', 'docs/screenshots/', 'CHANGELOG.md', 'visual-check.cjs', 'Ne pousse rien', 'jamais de valeur secrète', 'ne pose pas de question']) assert.ok(first.instructions.includes(word), word);
  assert.match(first.instructions, /Première passe/);
  const next = docsTask({ name: 'Site' }, { commit: SHA, at: '2026-12-01T10:00:00.000Z' });
  assert.match(next.instructions, /git log a1b2c3d4e5f6\.\.HEAD/); assert.match(next.instructions, /2026-12-01/);
  assert.match(docsTask({ name: 'Site' }, { commit: '$(rm -rf /)' }).instructions, /Première passe/, 'an invalid commit is ignored');
});

test('« Documenter sur GitHub » runs at once without a visible task, publishes by itself and dates the documentation', async t => {
  const { ui, projects, feed } = await setup(t);
  const bare = (await ui('projects', 'POST', { name: 'Sans dépôt' })).body;
  const refused = await ui('projects/' + bare.id + '/docs', 'POST', {});
  assert.equal(refused.status, 400); assert.match(refused.body.error, /dépôt GitHub/);
  assert.equal(projects.allowedRoute('POST', '/api/projects/projects/' + bare.id + '/docs'), true);

  const p = (await ui('projects', 'POST', { name: 'Site vitrine', agent, context: { repository: 'https://github.com/ggzdev/site-vitrine' } })).body;
  await settle(); // clonage simulé
  const started = await ui('projects/' + p.id + '/docs', 'POST', {});
  assert.equal(started.status, 202);
  await settle();
  assert.equal(feed.state.sends.length, 1, 'sent straight to the agent'); assert.match(feed.state.sends[0], /README\.md/);
  let state = (await ui('state')).body;
  assert.equal(state.tasks.length, 0, 'no task appears on the board');
  let docs = state.projects.find(x => x.id === p.id).docs;
  assert.equal(docs.running, false); assert.equal(docs.error, undefined);
  assert.match(docs.last.at, /^\d{4}-\d{2}-\d{2}T/, 'the publication date is recorded');

  // Mise à jour suivante : repart du commit documenté ; un échec de l'agent est signalé sur le projet.
  feed.state.reply = 'Impossible de lancer le projet.\nSTATUT: ÉCHEC';
  assert.equal((await ui('projects/' + p.id + '/docs', 'POST', {})).status, 202);
  await settle();
  assert.match(feed.state.sends[1], /git log a1b2c3d4e5f6\.\.HEAD/);
  state = (await ui('state')).body; docs = state.projects.find(x => x.id === p.id).docs;
  assert.match(docs.error, /Impossible de lancer/); assert.equal(docs.last.at.length > 0, true, 'the previous date stays');
  assert.equal(state.tasks.length, 0);
});
