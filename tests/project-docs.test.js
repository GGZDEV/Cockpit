const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createProjects } = require('../projects.cjs');
const { docsTask } = require('../project-docs.cjs');

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-docs-'));
  const workspaces = { target: repo => path.join(dir, repo.split('/').pop()), clone: async repo => ({ path: path.join(dir, repo.split('/').pop()), reused: false }),
    git: async args => args.includes('rev-parse') ? SHA + '\n' : '' };
  const projects = createProjects({ dataDir: dir, discover: async () => 'http://127.0.0.1:9', reconcileEvery: 3600000, workspaces, directEnabled: false });
  t.after(() => { projects.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const ui = async (route, method = 'GET', body) => {
    const res = { status: 0, headers: {}, chunks: [], writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(v) { if (v) this.chunks.push(Buffer.from(v)); this.done?.(); } };
    const finished = new Promise(r => { res.done = r; });
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = { method, headers: {}, async *[Symbol.asyncIterator]() { if (data) yield data; } };
    projects.handle(req, res, new URL('http://localhost/api/projects/' + route), (r, s, v) => { r.writeHead(s, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(v)); });
    await finished;
    return { status: res.status, body: JSON.parse(Buffer.concat(res.chunks)) };
  };
  return { ui, projects };
}

test('the documentation task covers README, technical docs, screenshots and never pushes by itself', () => {
  const first = docsTask({ name: 'Site' });
  assert.match(first.title, /Documentation/);
  for (const word of ['README.md', 'docs/', 'docs/screenshots/', 'CHANGELOG.md', 'visual-check.cjs', 'Ne pousse rien', 'jamais de valeur secrète']) assert.ok(first.instructions.includes(word), word);
  assert.match(first.instructions, /Première passe/);
  const next = docsTask({ name: 'Site' }, { commit: SHA, at: '2026-12-01T10:00:00.000Z' });
  assert.match(next.instructions, /git log a1b2c3d4e5f6\.\.HEAD/); assert.match(next.instructions, /2026-12-01/);
  assert.match(docsTask({ name: 'Site' }, { commit: '$(rm -rf /)' }).instructions, /Première passe/, 'an invalid commit is ignored');
});

test('« Documenter sur GitHub » prepares one documentation task per project and remembers the documented commit', async t => {
  const { ui, projects } = await setup(t);
  const bare = (await ui('projects', 'POST', { name: 'Sans dépôt' })).body;
  const refused = await ui('projects/' + bare.id + '/docs', 'POST', {});
  assert.equal(refused.status, 400); assert.match(refused.body.error, /dépôt GitHub/);
  assert.equal(projects.allowedRoute('POST', '/api/projects/projects/' + bare.id + '/docs'), true);

  const p = (await ui('projects', 'POST', { name: 'Site vitrine', context: { repository: 'https://github.com/ggzdev/site-vitrine' } })).body;
  await new Promise(r => setTimeout(r, 30)); // clonage simulé
  const first = await ui('projects/' + p.id + '/docs', 'POST', {});
  assert.equal(first.status, 200); assert.equal(first.body.created, true);
  const task = first.body.task;
  assert.equal(task.status, 'todo'); assert.equal(task.runs.length, 0, 'preparing never launches by itself');
  assert.match(task.instructions, /README\.md/);

  const again = await ui('projects/' + p.id + '/docs', 'POST', {});
  assert.equal(again.body.created, false); assert.equal(again.body.task.id, task.id, 'a second click reopens the open task');

  assert.equal((await ui('tasks/' + task.id + '/accept', 'POST', { publish: false })).status, 200);
  const saved = (await ui('state')).body.projects.find(x => x.id === p.id);
  assert.equal(saved.docs.last.commit, SHA); assert.equal(saved.docs.last.code, task.code);

  const next = (await ui('projects/' + p.id + '/docs', 'POST', {})).body;
  assert.equal(next.created, true); assert.notEqual(next.task.id, task.id);
  assert.match(next.task.instructions, /git log a1b2c3d4e5f6\.\.HEAD/, 'the update starts from what was already documented');
});
