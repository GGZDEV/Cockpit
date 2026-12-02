'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const claude = require('../claude-direct.cjs');
const { recipe } = require('../scripts/applicationctl.cjs');
const deploy = require('../project-deploy.cjs');
test('Applications opt-in gives real network rights and server policy to resumed sessions; default unchanged', () => {
  const before = process.env.COCKPIT_APPLICATIONS;
  try {
    delete process.env.COCKPIT_APPLICATIONS;
    let args = claude.buildArgs({ sessionId: 'session', fresh: false });
    assert.ok(args.includes('Bash(ssh:*)'));
    process.env.COCKPIT_APPLICATIONS = '1';
    args = claude.buildArgs({ sessionId: 'session', fresh: false });
    assert.ok(!args.includes('Bash(ssh:*)'));
    assert.ok(args.includes('Bash(git push:*)'));
    assert.ok(args.includes('--resume'));
    assert.match(args[args.indexOf('--append-system-prompt') + 1], /CT113.*application/);
    assert.match(args[args.indexOf('--append-system-prompt') + 1], /conserve les modes automatique\/manuel/);
  } finally { if (before === undefined) delete process.env.COCKPIT_APPLICATIONS; else process.env.COCKPIT_APPLICATIONS = before; }
});
test('Compose recipe preserves established branch and auto mode and has a rollback command', () => {
  const value = recipe('example', { compose: 'compose.yaml', healthUrl: 'http://192.168.1.236:3100/' }, { repo: 'ggz/example', branch: 'production', auto: true, public_url: 'https://example.ggz.ovh' });
  assert.equal(value.auto, true); assert.equal(value.branch, 'production');
  assert.equal(value.deploy.deploy_cmd, value.deploy.rollback_cmd);
  assert.throws(() => recipe('bad;id', {}));
  assert.throws(() => recipe('example', { recipe: '../bad.json' }));
});
test('health settings support internal authenticated-host checks without accepting credentials', () => {
  assert.equal(deploy.cleanSettings({ health: null }).health, null);
  const h = deploy.cleanSettings({ health: { url: 'http://192.168.1.236:3100/', expect_status: 200 } }).health;
  assert.equal(h.expect_status, 200);
  assert.throws(() => deploy.cleanSettings({ health: { url: 'http://user:password@host/', expect_status: 200 } }));
});
test('a new project adopts its accepted Compose recipe, never on Clore-only, preserving auto and branch', async t => {
  const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
  const { setup, git } = require('./helpers/direct-setup.js');
  const before = process.env.COCKPIT_APPLICATIONS;
  process.env.COCKPIT_APPLICATIONS = '1';
  t.after(() => { if (before === undefined) delete process.env.COCKPIT_APPLICATIONS; else process.env.COCKPIT_APPLICATIONS = before; });
  const deployer = { configured: true, describe: () => ({ configured: true }), getProject: async () => null, putProject: async () => { throw new Error('test enregistrement indisponible'); } };
  const s = await setup(t, { deployer }), local = path.join(s.root, 'alpha'), origin = path.join(s.dir, 'origin.git');
  cp.execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const project = await s.project('alpha', { deployment: { url: 'https://alpha.ggz.ovh', auto: true, branch: 'main' } });
  const task = await s.create(project.id); await s.launch(task.id); const done = await s.lastDone(task.id);
  fs.mkdirSync(path.join(done.direct.cwd, 'deploy'));
  fs.writeFileSync(path.join(done.direct.cwd, 'deploy/application.json'), JSON.stringify({ compose: 'compose.yaml', healthUrl: 'http://192.168.1.236:3200/' }));
  git(done.direct.cwd, 'add', 'deploy/application.json');
  git(done.direct.cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'recipe');
  assert.equal((await s.ui('tasks/' + task.id + '/accept', 'POST', { publish: false })).status, 200);
  let state = (await s.ui('state')).body.projects.find(p => p.id === project.id);
  assert.equal(state.deployment.type, '');
  await s.ui('tasks/' + task.id, 'PATCH', { status: 'todo' });
  const accepted = await s.ui('tasks/' + task.id + '/accept', 'POST', {});
  assert.equal(accepted.status, 200);
  state = (await s.ui('state')).body.projects.find(p => p.id === project.id);
  assert.equal(state.deployment.type, 'custom'); assert.equal(state.deployment.auto, true); assert.equal(state.deployment.branch, 'main');
  assert.match(state.deployment.config.deploy_cmd, /application-deploy/);
  assert.match(accepted.body.deployError, /enregistrement|configur/i, 'missing infrastructure remains visible instead of claiming deployment');
});
test('entering the URL is enough: Cockpit prepares the recipe with Claude, closes it, publishes the URL name and deploys', async t => {
  const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
  const { setup, git } = require('./helpers/direct-setup.js');
  const before = process.env.COCKPIT_APPLICATIONS;
  process.env.COCKPIT_APPLICATIONS = '1';
  t.after(() => { if (before === undefined) delete process.env.COCKPIT_APPLICATIONS; else process.env.COCKPIT_APPLICATIONS = before; });
  const calls = [], known = new Map();
  const deployer = { configured: true, describe: () => ({ configured: true }), health: async () => ({}),
    getProject: async id => known.get(id) || null,
    putProject: async (id, body) => { calls.push(['put', id, body]); known.set(id, { id, repo: body.repo, latest: null }); return { created: true, subdomainStatus: 'awaiting_validation' }; },
    getSubdomain: async id => ({ name: 'alpha.ggz.ovh', status: calls.some(c => c[0] === 'approve') ? 'active' : 'awaiting_validation', detail: '' }),
    approveSubdomain: async id => { calls.push(['approve', id]); return true; },
    deploy: async id => { calls.push(['deploy', id]); return { deploymentId: 'd1', status: 'pending' }; } };
  const s = await setup(t, { deployer }), local = path.join(s.root, 'alpha'), origin = path.join(s.dir, 'origin.git');
  cp.execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  s.mode('recipe');
  const project = await s.project('alpha');
  // Un projet manuel n'est jamais pris en charge automatiquement.
  await s.ui('projects/' + project.id, 'PATCH', { deployment: { url: 'https://alpha.ggz.ovh', auto: false } });
  await new Promise(r => setTimeout(r, 100));
  assert.equal((await s.ui('state')).body.tasks.length, 0);
  await s.ui('projects/' + project.id, 'PATCH', { deployment: { auto: true } });
  const setupTask = await (async () => { for (let i = 0; i < 200; i++) { const x = (await s.ui('state')).body.tasks.find(t => t.setup); if (x) return x; await new Promise(r => setTimeout(r, 25)); } throw new Error('aucune tâche de mise en ligne'); })();
  assert.match(setupTask.title, /alpha\.ggz\.ovh/); assert.match(setupTask.instructions, /deploy\/application\.json/);
  const done = await s.until(setupTask.id, x => x.status === 'done', 15000);
  assert.ok(done.published?.commit, 'recipe published on the production branch');
  assert.equal(git(origin, 'cat-file', '-t', 'main:deploy/application.json'), 'blob');
  const state = (await s.ui('state')).body, p = state.projects.find(x => x.id === project.id);
  assert.equal(p.deployment.type, 'custom'); assert.equal(p.deployment.publicDomain, 'alpha.ggz.ovh'); assert.equal(p.deployment.publicUpstream, 'http://192.168.1.236:3210');
  assert.deepEqual(calls.map(c => c[0]), ['put', 'approve', 'deploy']);
  assert.deepEqual(calls[0][2].subdomain, { name: 'alpha.ggz.ovh', upstream: 'http://192.168.1.236:3210' });
  // Une seule tâche par URL : un nouveau passage ne recrée rien.
  await s.ui('projects/' + project.id, 'PATCH', { description: 'x' }); await new Promise(r => setTimeout(r, 100));
  assert.equal((await s.ui('state')).body.tasks.filter(t => t.setup).length, 1);
});
test('without a committed recipe the setup task is not closed: Claude’s explanation stays to read', async t => {
  const { setup } = require('./helpers/direct-setup.js');
  const before = process.env.COCKPIT_APPLICATIONS;
  process.env.COCKPIT_APPLICATIONS = '1';
  t.after(() => { if (before === undefined) delete process.env.COCKPIT_APPLICATIONS; else process.env.COCKPIT_APPLICATIONS = before; });
  const calls = [];
  const deployer = { configured: true, describe: () => ({ configured: true }), getProject: async () => null, putProject: async () => { calls.push('put'); return {}; } };
  const s = await setup(t, { deployer });
  s.mode('ok');
  const project = await s.project('alpha', { deployment: { url: 'https://alpha.ggz.ovh', auto: true } });
  await s.ui('projects/' + project.id, 'PATCH', { description: 'relance' });
  const task = await (async () => { for (let i = 0; i < 200; i++) { const x = (await s.ui('state')).body.tasks.find(t => t.setup); if (x) return x; await new Promise(r => setTimeout(r, 25)); } throw new Error('aucune tâche'); })();
  const done = await s.lastDone(task.id); await new Promise(r => setTimeout(r, 100));
  assert.equal((await s.task(done.id)).status, 'review'); assert.equal(calls.length, 0);
  assert.match((await s.ui('state')).body.deployInfo[project.id].missing, /Mise en ligne automatique en préparation.*tâche/);
});
