'use strict';
// CO-134 · Agent Cockpit : proposition de découpage sans création, accord explicite, puis création → lancement.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const kit = require('../task-kit.cjs');
const voice = require('../voice.cjs');
const { createCockpitAgent, isApproval, instructions } = require('../cockpit-agent.cjs');
const { createAgentRouter } = require('../agents/service.cjs');

const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-agent-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const KEY = 'test-key-not-a-secret-0000';
const settings = (key = KEY) => ({ get: () => ({ text: { engine: 'gemini', model: 'gemini-test' }, chat: { baseUrl: '', model: '' } }), key: slot => ({ value: slot === 'gemini' ? key : '' }) });
const PROPOSALS = [
  { title: 'Bouton Exporter', instructions: 'Ajouter un bouton Exporter dans Projets. Vérifier avec npm test.', expected: 'Un bouton Exporter en haut de Projets', priority: 'haute' },
  { title: 'Export CSV', instructions: 'Écrire l’export CSV côté serveur.', expected: 'Un fichier CSV téléchargé' },
  { title: 'Documentation', instructions: 'Documenter l’export.' },
];

// Faux Projets : enregistre l'ordre des appels (création, lancement), sans rien exécuter.
function fakeProjects({ queues = true } = {}) {
  const calls = []; let seq = 40;
  const voice = {
    proposalContext: async ref => { calls.push(['context', ref]); return { project: { key: 'CO', name: 'Cockpit', engine: 'claude', queues, sensitive: false, deployUrl: 'https://cockpit.example' }, context: '## CLAUDE.md\nRègles du projet' }; },
    call: async (method, parts, query, body, client) => {
      calls.push([method, parts.join('/'), body?.title || '', client]);
      if (method === 'POST' && parts[0] === 'tasks') return { code: 'CO-' + (++seq), title: body.title, project: 'CO · Cockpit' };
      return { projects: [{ key: 'CO', name: 'Cockpit', status: 'active', tasks: { todo: 1 } }], tasks: [] };
    },
    taskId: ref => ref,
    launch: async (id, body) => { calls.push(['launch', id, body.launchKey]); return calls.filter(c => c[0] === 'launch').length > 1 ? { queued: true } : { run: {} }; },
  };
  return { voice, calls };
}
// Faux fournisseur compatible OpenAI : chaque appel consomme la réponse suivante du scénario.
function fakeLlm(script) {
  const bodies = [];
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body); bodies.push({ url, body, auth: options.headers.Authorization });
    const next = script.shift(); const message = typeof next === 'function' ? next(body) : next;
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ choices: [{ message }] }) };
  };
  return { fetch, bodies };
}
const call = (name, args, id = name) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
function turn(conversation, text) {
  conversation.messages.push({ role: 'user', content: text, status: 'complete' }, { role: 'assistant', content: '', status: 'streaming' });
  return conversation.messages.at(-1);
}

test('split proposal: reuses the « Découper » prompt with the project context and keeps expected/priority', () => {
  const prompt = kit.proposalPrompt({ request: 'Je veux exporter mes tâches en CSV', project: { name: 'Cockpit' }, context: '## CLAUDE.md\nRègles' });
  assert.match(prompt, /^Découpe cette tâche en sous-tâches indépendantes, chacune livrable et vérifiable seule \(2 à 6\)/);
  assert.match(prompt, /Je veux exporter mes tâches en CSV/); assert.match(prompt, /## CLAUDE\.md\nRègles/);
  assert.match(prompt, /"expected"/); assert.match(prompt, /N’ajoute aucun besoin/);
  // Le bouton « Découper » garde sa consigne d'origine.
  assert.doesNotMatch(kit.splitPrompt({ title: 'T', instructions: 'I' }), /expected/);
  assert.deepEqual(kit.parseSplit('Voici :\n[{"title":"A","instructions":"x","expected":"bouton","priority":"Haute"},{"title":"B","priority":"jamais"}]'),
    [{ title: 'A', instructions: 'x', expected: 'bouton', priority: 'haute' }, { title: 'B', instructions: '' }]);
});

test('split proposal route: proposals only, nothing created nor launched', async t => {
  const { voice: v, calls } = fakeProjects();
  const llm = fakeLlm([{ content: JSON.stringify([...PROPOSALS, ...PROPOSALS, PROPOSALS[0]]) }]);
  const out = await voice.proposeSplit({ projects: { voice: v }, request: 'Exporter mes tâches', projet: 'CO', engine: { baseUrl: 'https://llm.example/v1', model: 'm', key: KEY }, fetch: llm.fetch });
  assert.equal(out.items.length, 6, '6 propositions au plus');
  assert.deepEqual(calls.map(c => c[0]), ['context'], 'aucune création, aucun lancement');
  assert.match(llm.bodies[0].body.messages.at(-1).content, /Règles du projet/);
  assert.deepEqual(llm.bodies[0].body.tools, undefined);
  // Même chose par la route HTTP /api/voice/split-proposal, avec le fournisseur de Paramètres › Assistant.
  const dir = tmp(t);
  const llm2 = fakeLlm([{ content: JSON.stringify(PROPOSALS) }]);
  const req = Readable.from([Buffer.from(JSON.stringify({ projet: 'CO', demande: 'Exporter mes tâches' }))]); req.method = 'POST';
  const r = await new Promise((resolve, reject) => voice.handle(req, {}, new URL('http://x/api/voice/split-proposal'), (res, status, value) => resolve({ status, value }), { projects: { voice: v }, env: { GEMINI_API_KEY: KEY }, stateDir: dir, fetch: llm2.fetch }).catch(reject));
  assert.equal(r.status, 200); assert.equal(r.value.propositions.length, 3); assert.equal(r.value.projet.code, 'CO');
  assert.deepEqual(calls.filter(c => c[0] !== 'context'), []);
});

test('approval: only an explicit yes counts', () => {
  for (const yes of ['ok', 'OK !', 'oui', 'Ok sauf la 2', 'vas-y', 'c’est bon', 'd’accord, lance', 'parfait']) assert.ok(isApproval(yes), yes);
  for (const no of ['non', 'pas ok', 'attends', 'non merci, ok plus tard', 'change le titre de la 2', '', 'Je veux un export']) assert.ok(!isApproval(no), no);
});

test('agent: a free request gives proposals without creating anything; « ok » creates every task, then launches them in order', async t => {
  const dir = tmp(t), { voice: v, calls } = fakeProjects();
  // Le premier appel du modèle demande une proposition ; l'outil appelle à son tour le fournisseur (JSON) ; puis le modèle répond.
  const script = [
    { content: '', tool_calls: [call('proposer_taches', { projet: 'CO', demande: 'Exporter mes tâches en CSV' })] },
    { content: JSON.stringify(PROPOSALS) },
    // Même tour : le modèle tente de créer sans accord, le serveur refuse.
    { content: '', tool_calls: [call('creer_et_lancer', {})] },
    body => { assert.match(body.messages.at(-1).content, /Accord manquant/); return { content: 'Vous voulez exporter vos tâches. Je propose :\n1. Bouton Exporter — …\nRépondez « ok ».' }; },
  ];
  const run = fakeLlm(script);
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: run.fetch });
  const conversation = { id: 'conv-1', messages: [] };
  const first = turn(conversation, 'Je voudrais pouvoir exporter mes tâches en CSV');
  const said = await agent.reply(conversation, { onDelta: d => { first.content += d; } });
  first.status = 'complete';
  assert.match(said, /Je propose/);
  assert.equal(calls.filter(c => c[0] === 'POST' || c[0] === 'launch').length, 0, 'rien n’est créé ni lancé avant l’accord');
  assert.equal(conversation.cockpit.pending.items.length, 3);
  assert.match(run.bodies[0].body.messages[0].content, /reformule/i);
  assert.equal(run.bodies[0].auth, 'Bearer ' + KEY);

  // Réponse « ok » : création des trois tâches dans À faire, puis lancement, dans cet ordre.
  script.push(
    { content: '', tool_calls: [call('creer_et_lancer', {})] },
    body => { const result = JSON.parse(body.messages.at(-1).content); assert.deepEqual(result.creees.map(c => c.code), ['CO-41', 'CO-42', 'CO-43']); return { content: 'C’est fait : CO-41, CO-42 et CO-43.' }; },
  );
  const second = turn(conversation, 'ok');
  await agent.reply(conversation, { onDelta: d => { second.content += d; } });
  const order = calls.filter(c => c[0] === 'POST' || c[0] === 'launch').map(c => c[0] === 'POST' ? 'créer ' + c[2] : 'lancer ' + c[1]);
  assert.deepEqual(order, ['créer Bouton Exporter', 'créer Export CSV', 'créer Documentation', 'lancer CO-41', 'lancer CO-42', 'lancer CO-43']);
  assert.ok(calls.filter(c => c[0] === 'POST').every(c => c[3] === 'Agent Cockpit'));
  assert.equal(conversation.cockpit.pending, undefined, 'la proposition est consommée : un second « ok » ne recrée rien');
  assert.deepEqual(conversation.cockpit.created, ['CO-41', 'CO-42', 'CO-43']);
  assert.match(second.content, /CO-41/);
});

test('agent: unchecked proposals are not created; without a project queue only the first task is launched', async t => {
  const dir = tmp(t), { voice: v, calls } = fakeProjects({ queues: false });
  const script = [{ content: JSON.stringify(PROPOSALS) }, { content: '', tool_calls: [call('creer_et_lancer', { numeros: [1, 3] })] }, { content: '' }];
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: fakeLlm(script).fetch });
  const conversation = { id: 'c', messages: [] };
  turn(conversation, 'Exporter'); conversation.messages.at(-1).status = 'complete';
  await agent.runTool(conversation, 'proposer_taches', { projet: 'CO', demande: 'Exporter' }, { engine: { baseUrl: 'https://llm.example/v1', model: 'm' }, answerIndex: 1 });
  const answer = turn(conversation, 'Ok sauf la 2');
  const text = await agent.reply(conversation, { onDelta: d => { answer.content += d; } });
  assert.deepEqual(calls.filter(c => c[0] === 'POST').map(c => c[2]), ['Bouton Exporter', 'Documentation']);
  assert.deepEqual(calls.filter(c => c[0] === 'launch').map(c => c[1]), ['CO-41'], 'une seule à la fois par projet');
  // Le modèle s'est tu : réponse de secours simple, sans jargon.
  assert.match(text, /^Voici ce que j’ai fait dans Cockpit/); assert.match(text, /CO-41 · Bouton Exporter — lancée/); assert.match(text, /CO-42 · Documentation — créée dans À faire/);
  assert.match(text, /Un bouton Exporter en haut de Projets/); assert.match(text, /https:\/\/cockpit\.example/); assert.match(text, /page Projets/);
  assert.doesNotMatch(text, /git|npm|log|branche/i);
});

test('agent: a modified proposal needs a new agreement', async t => {
  const dir = tmp(t), { voice: v, calls } = fakeProjects();
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: fakeLlm([{ content: JSON.stringify(PROPOSALS) }]).fetch });
  const conversation = { id: 'c', messages: [{ role: 'user', content: 'x', status: 'complete' }, { role: 'assistant', content: 'liste', status: 'complete' }] };
  await agent.runTool(conversation, 'proposer_taches', { projet: 'CO', demande: 'x' }, { engine: { baseUrl: 'https://llm.example/v1', model: 'm' }, answerIndex: 1 });
  await agent.runTool(conversation, 'modifier_proposition', { numero: 2, titre: 'Export Excel' }, { answerIndex: 3 });
  await assert.rejects(agent.runTool(conversation, 'creer_et_lancer', {}, { userIndex: 2, userText: 'ok', answerIndex: 3 }), /Accord manquant/);
  assert.equal(calls.filter(c => c[0] === 'POST').length, 0);
  await agent.runTool(conversation, 'creer_et_lancer', {}, { userIndex: 4, userText: 'oui', answerIndex: 5 });
  assert.deepEqual(calls.filter(c => c[0] === 'POST').map(c => c[2]), ['Bouton Exporter', 'Export Excel', 'Documentation']);
});

test('agent without a key: a pointer to Paramètres › Assistant, never a technical error', async t => {
  const dir = tmp(t), { voice: v } = fakeProjects();
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(''), fetch: async () => { throw new Error('aucun appel attendu'); } });
  const conversation = { id: 'c', messages: [] }; turn(conversation, 'Bonjour');
  const text = await agent.reply(conversation, {});
  assert.match(text, /Paramètres › Assistant/); assert.doesNotMatch(text, /503|missing_key|Error/);
  const status = await agent.status();
  assert.equal(status.provider.configured, false); assert.equal(status.enabled, true);
});

test('settings: enabled by default, default project and model saved in Cockpit; the model overrides the assistant one', async t => {
  const dir = tmp(t), { voice: v } = fakeProjects();
  const llm = fakeLlm([{ content: 'Bonjour !' }]);
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: llm.fetch });
  assert.deepEqual(agent.settings(), { enabled: true, project: '', model: '' });
  agent.updateSettings({ project: 'CO', model: 'gemini-pro-test' });
  assert.throws(() => agent.updateSettings({ model: 'rm -rf /' }), /invalide/);
  const conversation = { id: 'c', messages: [] }; turn(conversation, 'Salut');
  await agent.reply(conversation, {});
  assert.equal(llm.bodies[0].body.model, 'gemini-pro-test');
  assert.match(llm.bodies[0].body.messages[0].content, /Projet par défaut .*: CO/);
  assert.match(instructions(), /N’ajoute jamais un besoin/);
  assert.match(instructions(), /2 à 6 propositions/);
});

test('agents service: the Cockpit agent is a local connection, without gateway or secret, and keeps its thread on the server', async t => {
  const dir = tmp(t), { voice: v } = fakeProjects();
  const llm = fakeLlm([{ content: 'Bonjour, que voulez-vous faire ?' }]);
  const cockpit = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: llm.fetch });
  const router = createAgentRouter({ dataDir: dir, cockpit, fetchImpl: () => { throw new Error('aucune passerelle'); } });
  t.after(() => router.close());
  const request = (method, pathname, body) => new Promise(resolve => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []); req.method = method; req.url = pathname;
    const chunks = [];
    const res = { headersSent: false, statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, flushHeaders() { this.headersSent = true; }, write(c) { chunks.push(String(c)); return true; },
      end(c) { if (c) chunks.push(String(c)); const raw = chunks.join(''); let value; try { value = JSON.parse(raw); } catch { value = raw; } resolve({ status: this.statusCode, value }); }, on() {}, off() {}, destroyed: false };
    router(req, res, pathname);
  });
  const list = (await request('GET', '/')).value;
  const local = list.connections.find(c => c.kind === 'cockpit');
  assert.deepEqual([local.id, local.endpoint, local.hasToken, local.local], ['cockpit', '', false, true]);
  assert.equal((await request('DELETE', '/connections/cockpit')).status, 400);
  const conversation = (await request('POST', '/conversations', { connectionId: 'cockpit' })).value;
  const sent = await request('POST', '/conversations/' + conversation.id + '/messages', { text: 'Bonjour' });
  assert.match(sent.value, /event: delta/); assert.match(sent.value, /event: done/);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'agents-store.json'), 'utf8')).conversations.find(c => c.id === conversation.id);
  assert.deepEqual(stored.messages.map(m => [m.role, m.content, m.status]), [['user', 'Bonjour', 'complete'], ['assistant', 'Bonjour, que voulez-vous faire ?', 'complete']]);
  // Désactivé dans Paramètres › Agents : il disparaît de la page Agents.
  assert.equal((await request('POST', '/cockpit', { enabled: false })).value.enabled, false);
  assert.ok(!(await request('GET', '/')).value.connections.some(c => c.kind === 'cockpit'));
});

test('Projets: the proposal context reads CLAUDE.md and the project, and tasks created by the agent land in « À faire »', async t => {
  const { createProjects } = require('../projects.cjs');
  const dir = tmp(t), root = path.join(dir, 'dev');
  const workspaces = { root, target: repo => path.join(root, repo.split('/').pop()), clone: async repo => { const p = path.join(root, repo.split('/').pop()); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'CLAUDE.md'), '# Règles\nTests : npm test'); return { path: p, reused: false }; } };
  const projects = createProjects({ dataDir: path.join(dir, 'data'), discover: async () => null, reconcileEvery: 3600000, workspaces, directEnabled: false });
  t.after(() => projects.close());
  const project = await projects.voice.call('POST', ['projects'], {}, { name: 'Démo', key: 'DM', repository: 'https://github.com/exemple/demo' }, 'Agent Cockpit');
  for (let i = 0; i < 50 && (await projects.voice.call('GET', ['state'], { project: 'DM' })).projects[0].localFolder?.status !== 'ready'; i++) await new Promise(r => setTimeout(r, 10));
  await projects.voice.call('POST', ['tasks'], {}, { project: 'DM', title: 'Tâche existante' });
  const { project: info, context } = await projects.voice.proposalContext('DM');
  assert.equal(info.key, project.key); assert.equal(info.name, 'Démo');
  assert.match(context, /## CLAUDE\.md\n# Règles/); assert.match(context, /DM-1 · Tâche existante/);
  const created = await projects.voice.call('POST', ['tasks'], {}, { project: 'DM', title: 'Bouton', instructions: 'Ajouter', expected: 'Un bouton', priority: 'haute', status: 'todo' }, 'Agent Cockpit');
  assert.deepEqual([created.code, created.status, created.priority, created.expected, created.createdBy], ['DM-2', 'todo', 3, 'Un bouton', 'Agent Cockpit']);
  await assert.rejects(projects.voice.proposalContext('Inconnu'), /Projet introuvable/);
});

test('agent: without a project queue, a launch that fails lets the next task start (still one at a time)', async t => {
  const dir = tmp(t), { voice: v, calls } = fakeProjects({ queues: false });
  v.launch = async id => { calls.push(['launch', id]); if (id === 'CO-41') throw new Error('Avant de lancer, ajoutez un agent assigné.'); return { run: {} }; };
  const agent = createCockpitAgent({ dataDir: dir, projects: { voice: v }, voiceSettings: settings(), fetch: fakeLlm([{ content: JSON.stringify(PROPOSALS) }]).fetch });
  const conversation = { id: 'c', messages: [] };
  await agent.runTool(conversation, 'proposer_taches', { projet: 'CO', demande: 'x' }, { engine: { baseUrl: 'https://llm.example/v1', model: 'm' }, answerIndex: 1 });
  const out = await agent.runTool(conversation, 'creer_et_lancer', {}, { userIndex: 2, userText: 'ok', answerIndex: 3 });
  assert.deepEqual(calls.filter(c => c[0] === 'launch').map(c => c[1]), ['CO-41', 'CO-42']);
  assert.deepEqual(out.creees.map(c => c.etat.split(' :')[0]), ['créée dans À faire, pas lancée', 'lancée', 'créée dans À faire']);
});
