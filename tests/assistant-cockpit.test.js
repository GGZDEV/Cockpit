'use strict';
// CO-134 · L'assistant (CO-56) devient l'assistant complet de Cockpit : connaissance de l'application, To-do et Courses,
// Spotify, données des modules, et tâches de projet (propositions, puis création → lancement après confirmation).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const kit = require('../task-kit.cjs');
const voice = require('../voice.cjs');
const { createKnowledge, allowed } = require('../cockpit-knowledge.cjs');

const KEY = 'test-key-not-a-secret-0000';
const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-assistant-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const PROPOSALS = [
  { title: 'Bouton Exporter', instructions: 'Ajouter un bouton Exporter dans Projets. Vérifier avec npm test.', expected: 'Un bouton Exporter en haut de Projets', priority: 'haute' },
  { title: 'Export CSV', instructions: 'Écrire l’export CSV côté serveur.', expected: 'Un fichier CSV téléchargé' },
  { title: 'Documentation', instructions: 'Documenter l’export.' },
];
const TASKS = PROPOSALS.map(p => ({ titre: p.title, consignes: p.instructions, attendu: p.expected || '', priorite: p.priority || '' }));

// Faux Projets : enregistre l'ordre des appels (contexte, création, lancement), sans rien exécuter.
function fakeProjects({ queues = true, launch } = {}) {
  const calls = []; let seq = 40;
  const v = {
    proposalContext: async ref => { calls.push(['context', ref]); return { project: { key: 'CO', name: 'Cockpit', engine: 'claude', queues, sensitive: false, deployUrl: 'https://cockpit.example' }, context: '## CLAUDE.md\nRègles du projet' }; },
    call: async (method, parts, query, body, client) => {
      calls.push([method, parts.join('/'), body?.title || '', client]);
      if (method === 'POST' && parts[0] === 'tasks') return { code: 'CO-' + (++seq), title: body.title };
      return { projects: [{ key: 'CO', name: 'Cockpit', status: 'active' }], tasks: [] };
    },
    taskId: ref => ref,
    launch: launch || (async (id, body) => { calls.push(['launch', id, body.launchKey]); return calls.filter(c => c[0] === 'launch').length > 1 ? { queued: true } : { run: {} }; }),
  };
  return { voice: v, calls };
}
const llm = replies => {
  const bodies = [];
  return { bodies, fetch: async (url, options) => { bodies.push(JSON.parse(options.body)); return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ choices: [{ message: replies.shift() }] }) }; } };
};
function call(method, pathname, { body, projects = {}, env = {}, fetch, stateDir, services } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method;
  return new Promise((resolve, reject) => voice.handle(req, {}, new URL('http://x' + pathname), (res, status, value) => resolve({ status, value }), { projects, env, fetch, stateDir, services }).catch(reject));
}

test('instructions: a complete assistant that answers questions about Cockpit itself, and never makes a task out of a question', () => {
  const text = voice.instructions(new Date(), { mode: 'text', docs: 'docs/ASSISTANT-VOCAL.md — Assistant', defaultProject: 'CO' });
  assert.match(text, /tu connais toute l’application et ses données/);
  assert.match(text, /cockpit_chercher/); assert.match(text, /Ne crée jamais une tâche pour répondre à une question ni pour rédiger une explication/);
  assert.match(text, /ce qui est possible aujourd’hui et comment/); assert.match(text, /sinon ce qui manque et comment on pourrait le faire/);
  assert.match(text, /projets_proposer_taches/); assert.match(text, /n’ajoute jamais un besoin/);
  assert.match(text, /Projet par défaut .*: CO/); assert.match(text, /docs\/ASSISTANT-VOCAL\.md/);
  assert.match(text, /créer et lancer des tâches/, 'la création passe par la confirmation des actions sensibles');
  const names = voice.TOOLS.map(t => t.name);
  for (const n of ['cockpit_chercher', 'cockpit_lire', 'todo_ajouter', 'courses_ajouter', 'musique_jouer', 'cockpit_a_traiter', 'serveur_etat', 'projets_proposer_taches', 'projets_creer_et_lancer']) assert.ok(names.includes(n), n);
  assert.equal(voice.TOOLS.find(t => t.name === 'projets_creer_et_lancer').sensitive, true);
  assert.ok(!voice.TOOLS.find(t => t.name === 'projets_proposer_taches').sensitive);
});

test('knowledge: finds how preferences follow the user from one PC to another, and never reads secrets or data', () => {
  const k = createKnowledge();
  const hits = k.search('préférences synchronisées compte Home Assistant');
  assert.ok(hits.some(h => h.fichier === 'README.md' && h.extraits.some(e => /synchronis/i.test(e.texte))), JSON.stringify(hits.slice(0, 3)));
  assert.match(k.read('account-sync').texte, /metaboard_dashboard_v1/);
  assert.match(k.docIndex(), /docs\/ASSISTANT-VOCAL\.md — /);
  for (const bad of ['web.env', 'data/projects.json', '.git/config', 'node_modules/x/index.js', '../etc/passwd', 'agents/storage.key', 'public/runtime.json']) assert.equal(allowed(bad), false, bad);
  assert.throws(() => k.read('../../etc/passwd'), /introuvable ou non lisible/); assert.equal(k.read('web.env').fichier, 'deploy/cockpit-web.env.example', 'seul le modèle sans secret est lisible');
  assert.ok(k.files().every(allowed));
});

test('split proposal: reuses the « Découper » prompt with the project context, keeps expected/priority, creates nothing', async t => {
  const prompt = kit.proposalPrompt({ request: 'Je veux exporter mes tâches en CSV', project: { name: 'Cockpit' }, context: '## CLAUDE.md\nRègles' });
  assert.match(prompt, /^Découpe cette tâche en sous-tâches indépendantes, chacune livrable et vérifiable seule \(2 à 6\)/);
  assert.match(prompt, /## CLAUDE\.md\nRègles/); assert.match(prompt, /"expected"/); assert.match(prompt, /N’ajoute aucun besoin/);
  assert.doesNotMatch(kit.splitPrompt({ title: 'T', instructions: 'I' }), /expected/, 'le bouton « Découper » garde sa consigne');
  assert.deepEqual(kit.parseSplit('[{"title":"A","instructions":"x","expected":"bouton","priority":"Haute"},{"title":"B","priority":"jamais"}]'),
    [{ title: 'A', instructions: 'x', expected: 'bouton', priority: 'haute' }, { title: 'B', instructions: '' }]);

  const { voice: v, calls } = fakeProjects(), model = llm([{ content: JSON.stringify([...PROPOSALS, ...PROPOSALS, PROPOSALS[0]]) }]);
  const out = await voice.proposeSplit({ projects: { voice: v }, request: 'Exporter mes tâches', projet: 'CO', engine: { baseUrl: 'https://llm.example/v1', model: 'm', key: KEY }, fetch: model.fetch });
  assert.equal(out.items.length, 6, '6 propositions au plus');
  assert.match(model.bodies[0].messages.at(-1).content, /Règles du projet/);
  // Par l'outil de l'assistant, avec le projet par défaut de Paramètres › Assistant.
  const dir = tmp(t), model2 = llm([{ content: JSON.stringify(PROPOSALS) }]);
  fs.writeFileSync(path.join(dir, 'voice-settings.json'), JSON.stringify({ defaultProject: 'CO' }));
  const r = await call('POST', '/api/voice/tool', { body: { name: 'projets_proposer_taches', args: { demande: 'Exporter mes tâches' } }, projects: { voice: v }, env: { GEMINI_API_KEY: KEY }, stateDir: dir, fetch: model2.fetch });
  assert.equal(r.status, 200); assert.equal(r.value.result.propositions.length, 3); assert.equal(r.value.result.propositions[0].attendu, 'Un bouton Exporter en haut de Projets');
  // Route directe /api/voice/split-proposal.
  const r2 = await call('POST', '/api/voice/split-proposal', { body: { projet: 'CO', demande: 'Exporter' }, projects: { voice: v }, env: { GEMINI_API_KEY: KEY }, stateDir: dir, fetch: llm([{ content: JSON.stringify(PROPOSALS) }]).fetch });
  assert.equal(r2.status, 200); assert.equal(r2.value.projet.code, 'CO');
  assert.deepEqual(calls.filter(c => c[0] !== 'context' && c[0] !== 'GET'), [], 'rien n’est créé ni lancé par une proposition');
});

test('create then launch: refused without confirmation; once confirmed every task is created in « À faire », then launched in order', async () => {
  const { voice: v, calls } = fakeProjects();
  const refused = await call('POST', '/api/voice/tool', { body: { name: 'projets_creer_et_lancer', args: { projet: 'CO', taches: TASKS } }, projects: { voice: v } });
  assert.equal(refused.status, 403); assert.equal(calls.length, 0);
  const r = await call('POST', '/api/voice/tool', { body: { name: 'projets_creer_et_lancer', args: { projet: 'CO', taches: TASKS }, confirmed: true }, projects: { voice: v } });
  assert.equal(r.status, 200);
  const order = calls.filter(c => c[0] === 'POST' || c[0] === 'launch').map(c => c[0] === 'POST' ? 'créer ' + c[2] : 'lancer ' + c[1]);
  assert.deepEqual(order, ['créer Bouton Exporter', 'créer Export CSV', 'créer Documentation', 'lancer CO-41', 'lancer CO-42', 'lancer CO-43']);
  assert.ok(calls.filter(c => c[0] === 'POST').every(c => c[3] === 'Assistant'));
  assert.deepEqual(r.value.result.creees.map(c => c.etat), ['lancée', 'en attente de son tour (une tâche à la fois par projet)', 'en attente de son tour (une tâche à la fois par projet)']);
  assert.equal(r.value.result.adresse_a_tester, 'https://cockpit.example');
});

test('create then launch without a project queue: one at a time, a failed launch lets the next one start', async () => {
  const calls = [];
  const { voice: v } = fakeProjects({ queues: false, launch: async id => { calls.push(id); if (id === 'CO-41') throw new Error('Avant de lancer, ajoutez un agent assigné.'); return { run: {} }; } });
  const out = await voice.createAndLaunch(v, { projet: 'CO', taches: TASKS });
  assert.deepEqual(calls, ['CO-41', 'CO-42']);
  assert.deepEqual(out.creees.map(c => c.etat.split(' :')[0]), ['dans À faire, pas lancée', 'lancée', 'dans À faire']);
});

test('Spotify: plays the best match on the active (or first) device; data modules are summarised without action links', async () => {
  const commands = [];
  const spotify = { assistant: {
    devices: async () => [{ id: 'pc', name: 'PC', active: false }, { id: 'salon', name: 'Salon', active: true }],
    find: async () => ({ tracks: [], artists: [{ uri: 'spotify:artist:4tZwfgrHOc3mvqYlEYSvVi', title: 'Daft Punk' }], albums: [], playlists: [] }),
    command: async (cmd, body) => { commands.push([cmd, body]); },
    player: async () => ({ playing: true, track: { title: 'One More Time', artist: 'Daft Punk', album: 'Discovery' }, device: { name: 'Salon' } }),
  } };
  const services = { spotify: () => spotify, inbox: () => ({ snapshot: async () => ({ items: [{ id: 'x', title: 'CO-5 à valider', severity: 'action', actions: [{ url: '/api/…' }] }] }) }) };
  const played = await voice.runServerTool({}, 'musique_jouer', { recherche: 'Daft Punk' }, { services });
  assert.deepEqual(played, { joue: 'Daft Punk', type: 'artiste', appareil: 'Salon' });
  assert.deepEqual(commands[0], ['play', { deviceId: 'salon', contextUri: 'spotify:artist:4tZwfgrHOc3mvqYlEYSvVi' }]);
  await voice.runServerTool({}, 'musique_commande', { action: 'volume', valeur: 30 }, { services });
  assert.deepEqual(commands[1], ['volume', { percent: 30 }]);
  assert.equal((await voice.runServerTool({}, 'musique_etat', {}, { services })).titre, 'One More Time');
  assert.deepEqual(await voice.runServerTool({}, 'cockpit_a_traiter', {}, { services }), { items: [{ title: 'CO-5 à valider', severity: 'action' }] });
  await assert.rejects(voice.runServerTool({}, 'serveur_etat', {}, { services }), /n’est pas disponible/);
});

test('the dashboard lists: To-do and Courses written by the assistant like the interface does', async () => {
  const { createToolRunner } = await import('../public/voice/tools.js');
  let tasks = [{ id: 'a', title: 'Payer la cantine', done: false, important: false, due: '', created: 1 }], todos = [{ id: 'b', title: 'Pain', done: false }];
  const sources = { status: { ha: 'offline' }, lists: { tasks: () => tasks, setTasks: next => { tasks = next; }, todos: () => todos, setTodos: next => { todos = next; } } };
  const runner = createToolRunner({ sources, radio: {}, tools: voice.TOOLS.map(({ name, where, sensitive }) => ({ name, where, sensitive: !!sensitive })) });
  assert.deepEqual((await runner.run('todo_ajouter', { titre: 'Appeler le garage', echeance: '2026-12-24', important: true })).resultat, { ajoutee: 'Appeler le garage', echeance: '2026-12-24' });
  assert.deepEqual((await runner.run('todo_lire', {})).resultat.taches.map(t => t.titre), ['Appeler le garage', 'Payer la cantine']);
  await runner.run('todo_terminer', { titre: 'cantine' });
  assert.equal(tasks.find(t => t.id === 'a').done, true);
  // Sans Home Assistant : le module Courses de Cockpit, plusieurs articles d'un coup.
  assert.deepEqual((await runner.run('courses_ajouter', { article: 'lait, œufs ; beurre' })).resultat, { ajoute: ['lait', 'œufs', 'beurre'], liste: 'Courses (Cockpit)' });
  assert.deepEqual((await runner.run('courses_lire', {})).resultat.listes, [{ liste: 'Courses (Cockpit)', a_acheter: ['Pain', 'lait', 'œufs', 'beurre'] }]);
  // Retirer reste une action confirmée.
  assert.equal((await runner.run('courses_retirer', { article: 'pain' })).statut, 'confirmation_requise');
  runner.turnEnded(); runner.assistantSpoke(); runner.turnEnded(); runner.heard('oui');
  await runner.run('confirmer_action');
  assert.deepEqual(todos.map(t => t.title), ['lait', 'œufs', 'beurre']);
});

test('settings: the default project is chosen in Paramètres › Assistant, among the Projets list', async t => {
  const dir = tmp(t), { voice: v } = fakeProjects();
  const saved = await call('PUT', '/api/voice/settings', { body: { defaultProject: 'CO' }, stateDir: dir, projects: { voice: v } });
  assert.equal(saved.value.settings.defaultProject, 'CO');
  const got = await call('GET', '/api/voice/settings', { stateDir: dir, projects: { voice: v } });
  assert.deepEqual(got.value.projects, [{ key: 'CO', name: 'Cockpit' }]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public/voice/settings.js'), 'utf8'), /Projet par défaut des tâches/);
});

test('Projets: the proposal context reads CLAUDE.md and the open tasks; tasks created by the assistant land in « À faire »', async t => {
  const { createProjects } = require('../projects.cjs');
  const dir = tmp(t), root = path.join(dir, 'dev');
  const workspaces = { root, target: repo => path.join(root, repo.split('/').pop()), clone: async repo => { const p = path.join(root, repo.split('/').pop()); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'CLAUDE.md'), '# Règles\nTests : npm test'); return { path: p, reused: false }; } };
  const projects = createProjects({ dataDir: path.join(dir, 'data'), discover: async () => null, reconcileEvery: 3600000, workspaces, directEnabled: false });
  t.after(() => projects.close());
  await projects.voice.call('POST', ['projects'], {}, { name: 'Démo', key: 'DM', repository: 'https://github.com/exemple/demo' }, 'Assistant');
  for (let i = 0; i < 50 && (await projects.voice.call('GET', ['state'], { project: 'DM' })).projects[0].localFolder?.status !== 'ready'; i++) await new Promise(r => setTimeout(r, 10));
  await projects.voice.call('POST', ['tasks'], {}, { project: 'DM', title: 'Tâche existante' });
  const { project: info, context } = await projects.voice.proposalContext('DM');
  assert.equal(info.name, 'Démo');
  assert.match(context, /## CLAUDE\.md\n# Règles/); assert.match(context, /DM-1 · Tâche existante/);
  const created = await projects.voice.call('POST', ['tasks'], {}, { project: 'DM', title: 'Bouton', instructions: 'Ajouter', expected: 'Un bouton', priority: 'haute', status: 'todo' }, 'Assistant');
  assert.deepEqual([created.code, created.status, created.priority, created.expected, created.createdBy], ['DM-2', 'todo', 3, 'Un bouton', 'Assistant']);
  await assert.rejects(projects.voice.proposalContext('Inconnu'), /Projet introuvable/);
});
