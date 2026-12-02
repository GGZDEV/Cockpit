const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createProjects } = require('../projects.cjs');
const { githubRepoLoose } = require('../workspace.cjs');

const README = `# Cockpit

[![CI](https://img.shields.io/badge/ci-ok-green)](https://example.com)

<p align="center"><img src="logo.png"></p>

Un **tableau de bord** pour la maison, la veille et les [agents](https://example.com/agents) OpenClaw.

## Installation
npm start`;

// Faux GitHub : un dépôt public documenté, tout le reste est introuvable.
function fakeGithub(calls) {
  return async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization || '' });
    const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://api.github.com/repos/ggzdev/cockpit-maison') return json(200, { name: 'cockpit-maison', html_url: 'https://github.com/GGZDEV/cockpit-maison', description: 'Cockpit personnel', homepage: 'https://cockpit.example.com', archived: false });
    if (url === 'https://api.github.com/repos/ggzdev/cockpit-maison/readme') return new Response(README, { status: 200 });
    return json(404, { message: 'Not Found' });
  };
}
function setup(t, token = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-gh-')), calls = [];
  const workspaces = { target: repo => path.join(dir, repo.split('/').pop()), clone: async repo => ({ path: path.join(dir, repo.split('/').pop()), reused: false }) };
  const projects = createProjects({ dataDir: dir, discover: async () => null, reconcileEvery: 3600000, workspaces, githubFetch: fakeGithub(calls), githubToken: async () => token });
  t.after(() => { projects.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { projects, calls };
}

test('loose GitHub addresses are normalised, other hosts are refused', () => {
  for (const value of ['ggzdev/Cockpit', 'github.com/ggzdev/Cockpit.git', 'https://github.com/ggzdev/Cockpit/tree/main/src', 'git@github.com:ggzdev/Cockpit.git'])
    assert.equal(githubRepoLoose(value)?.web, 'https://github.com/ggzdev/Cockpit', value);
  assert.equal(githubRepoLoose('https://gitlab.com/ggzdev/Cockpit'), null);
  assert.equal(githubRepoLoose('cockpit'), null);
});

test('a pasted repository becomes a ready-to-create project draft', async t => {
  const { projects, calls } = setup(t, 'secret');
  const draft = await projects.githubDraft('ggzdev/cockpit-maison');
  assert.equal(draft.name, 'Cockpit maison');
  assert.equal(draft.description, 'Cockpit personnel');
  assert.equal(draft.context.repository, 'https://github.com/GGZDEV/cockpit-maison');
  assert.match(draft.context.objective, /^Cockpit personnel\n\nUn tableau de bord pour la maison, la veille et les agents OpenClaw\.$/);
  assert.match(draft.context.instructions, /README/);
  assert.deepEqual(draft.context.links, [{ label: 'Site', url: 'https://cockpit.example.com' }]);
  assert.equal(draft.warning, '');
  assert.ok(calls.every(c => c.auth === 'Bearer secret'), 'the token reaches GitHub only');
  assert.ok(projects.allowedRoute('GET', '/api/projects/github'));
});

test('an unknown or already used repository is reported, nothing is created', async t => {
  const { projects } = setup(t);
  const unknown = await projects.githubDraft('https://github.com/ggzdev/prive');
  assert.equal(unknown.name, 'Prive'); assert.match(unknown.warning, /privé/);
  await assert.rejects(projects.githubDraft('pas une adresse'), /dépôt GitHub/);
  assert.equal(projects.snapshot().projects.length, 0);
});
