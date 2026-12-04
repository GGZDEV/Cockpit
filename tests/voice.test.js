'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const voice = require('../voice.cjs');

const KEY = 'AIza-test-secret-key-0000';
function call(method, pathname, { body, env = {}, projects = {}, fetch } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method;
  return new Promise((resolve, reject) => {
    const json = (res, status, value) => resolve({ status, value });
    voice.handle(req, {}, new URL('http://x' + pathname), json, { projects, env, fetch }).catch(reject);
  });
}

test('without GEMINI_API_KEY the session says the key is missing instead of failing', async () => {
  const r = await call('POST', '/api/voice/session', { env: {} });
  assert.equal(r.status, 503); assert.equal(r.value.code, 'missing_key'); assert.match(r.value.error, /Clé Gemini manquante/);
  assert.deepEqual((await call('GET', '/api/voice/status', { env: {} })).value, { provider: 'gemini', configured: false });
});

test('the browser receives an ephemeral token, never the key', async () => {
  const seen = [];
  const fetch = async (url, options) => { seen.push({ url, options, body: JSON.parse(options.body) }); return { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/abc123' }) }; };
  const r = await call('POST', '/api/voice/session', { env: { GEMINI_API_KEY: KEY }, fetch });
  assert.equal(r.status, 200);
  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/auth_tokens');
  assert.equal(seen[0].options.headers['x-goog-api-key'], KEY);
  assert.equal(seen[0].body.uses, 1);
  const setup = seen[0].body.bidiGenerateContentSetup;
  assert.equal(setup.model, 'models/gemini-4-live');
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(setup.generationConfig.speechConfig.languageCode, 'fr-FR');
  assert.match(setup.systemInstruction.parts[0].text, /français/);
  assert.ok(setup.tools[0].functionDeclarations.some(f => f.name === 'projets_point' && f.parameters.type === 'OBJECT'));
  assert.ok(!JSON.stringify(r.value).includes(KEY), 'la clé ne part jamais vers le navigateur');
  assert.match(r.value.url, /^wss:\/\/generativelanguage\.googleapis\.com\/ws\/.+\?access_token=auth_tokens%2Fabc123$/);
  assert.ok(r.value.tools.find(t => t.name === 'maison_commande').sensitive);
});

test('a refused full lock falls back to a model-only token', async () => {
  const bodies = [];
  const fetch = async (url, options) => { const b = JSON.parse(options.body); bodies.push(b); return bodies.length === 1 ? { ok: false, status: 400, json: async () => ({ error: { message: 'bad field' } }) } : { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/x' }) }; };
  const r = await call('POST', '/api/voice/session', { env: { GEMINI_API_KEY: KEY, GEMINI_LIVE_MODEL: 'gemini-2.5-flash-native-audio-preview-12-2025' }, fetch });
  assert.equal(r.status, 200); assert.deepEqual(bodies[1].bidiGenerateContentSetup, { model: 'models/gemini-2.5-flash-native-audio-preview-12-2025' });
  assert.equal(r.value.setup.generationConfig.speechConfig, undefined, 'languageCode réservé aux modèles qui l’acceptent');
});

test('sensitive server tools require a confirmation; read tools reuse Projets', async () => {
  const calls = [];
  const projects = { voice: {
    call: async (method, parts, query) => { calls.push([method, parts, query]); return { projects: [{ key: 'CO', name: 'Cockpit', status: 'active' }], tasks: [{ code: 'CO-1', title: 'A', status: 'review', project: 'CO · Cockpit' }, { code: 'CO-2', title: 'B', status: 'todo', project: 'CO · Cockpit' }] }; },
    taskId: ref => { calls.push(['id', ref]); return 't1'; }, launch: async (id, body) => { calls.push(['launch', id, body.launchKey.startsWith('voice-')]); }, accept: async () => {}, deleteTask: () => {}, deployTask: async () => {},
  } };
  assert.equal((await call('POST', '/api/voice/tool', { body: { name: 'projets_lancer_tache', args: { tache: 'CO 56' } }, projects })).status, 403);
  assert.equal((await call('POST', '/api/voice/tool', { body: { name: 'maison_commande', args: {} }, projects })).status, 404, 'les outils du navigateur ne passent pas par le serveur');
  const point = await call('POST', '/api/voice/tool', { body: { name: 'projets_point', args: {} }, projects });
  assert.equal(point.status, 200); assert.equal(point.value.result.a_valider[0].code, 'CO-1'); assert.equal(point.value.result.nombre_a_faire, 1);
  const launched = await call('POST', '/api/voice/tool', { body: { name: 'projets_lancer_tache', args: { tache: 'CO tiret 56' }, confirmed: true }, projects });
  assert.equal(launched.status, 200); assert.deepEqual(calls.slice(-2), [['id', 'CO-56'], ['launch', 't1', true]]);
});

test('task codes dictated aloud are normalised', () => {
  assert.equal(voice.taskRef('CO 56'), 'CO-56'); assert.equal(voice.taskRef('co-56'), 'co-56'); assert.equal(voice.taskRef(' CO tiret 7 '), 'CO-7');
});

test('every sensitive action is flagged and the instructions demand an oral confirmation', () => {
  const sensitive = voice.TOOLS.filter(t => t.sensitive).map(t => t.name).sort();
  assert.deepEqual(sensitive, ['courses_retirer', 'maison_commande', 'projets_deployer_tache', 'projets_lancer_tache', 'projets_supprimer_tache', 'projets_valider_tache']);
  assert.match(voice.instructions(), /confirmer_action seulement si l’utilisateur répond explicitement oui/);
});

test('the server routes /api/voice/ and the page loads the assistant', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('server.js'), /require\('\.\/voice\.cjs'\)\.handles\(url\.pathname\)/);
  assert.match(read('public/app.js'), /attachVoice\(\{ sources/);
  assert.match(read('public/index.html'), /href="voice\.css"/);
  assert.doesNotMatch(read('public/voice/providers.js') + read('public/voice/voice.js'), /GEMINI_API_KEY|x-goog-api-key/);
});

test('client tools: an action waits for an explicit yes heard after the question', async () => {
  const { createToolRunner, serviceFor, confirmedBy } = await import('../public/voice/tools.js');
  const done = [];
  const sources = { status: { ha: 'connected' }, ha: {}, data: { states: [{ entity_id: 'light.salon', state: 'off', attributes: { friendly_name: 'Salon' } }], rooms: [] },
    states: d => sources.data.states.filter(s => s.entity_id.startsWith(d + '.')), action: async (...a) => done.push(a) };
  const runner = createToolRunner({ sources, radio: {}, tools: [{ name: 'maison_commande', where: 'client', sensitive: true }, { name: 'maison_rechercher', where: 'client' }] });
  assert.equal((await runner.run('maison_rechercher', { texte: 'salon' })).resultat.resultats[0].id, 'light.salon');
  const asked = await runner.run('maison_commande', { entites: ['light.salon'], action: 'allumer' });
  assert.equal(asked.statut, 'confirmation_requise'); assert.equal(asked.action, 'allumer Salon'); assert.equal(done.length, 0);
  runner.heard('oui allume');                    // phrase d’origine, avant la question : ne compte pas
  assert.ok((await runner.run('confirmer_action')).refuse);
  runner.turnEnded(); runner.heard('oui');      // fin de tour sans question posée : toujours rien
  assert.ok((await runner.run('confirmer_action')).refuse);
  runner.assistantSpoke(); runner.turnEnded(); runner.heard('non attends');
  assert.ok((await runner.run('confirmer_action')).refuse); assert.equal(done.length, 0);
  runner.heard(''); runner.turnEnded();
  const fresh = await runner.run('maison_commande', { entites: ['light.salon'], action: 'regler', valeur: 40 });
  assert.equal(fresh.statut, 'confirmation_requise'); runner.assistantSpoke(); runner.turnEnded(); runner.heard('Oui, vas-y.');
  assert.equal((await runner.run('confirmer_action')).execute, 'régler Salon à 40');
  assert.deepEqual(done, [['light', 'turn_on', ['light.salon'], { brightness_pct: 40 }]]);
  assert.ok((await runner.run('confirmer_action')).erreur, 'une confirmation ne sert qu’une fois');
  assert.deepEqual(serviceFor('cover', 'fermer'), { service: 'close_cover', data: {} });
  assert.equal(serviceFor('sensor', 'regler', 3), null);
  assert.ok(confirmedBy('D’accord') && confirmedBy('ok') && !confirmedBy('non') && !confirmedBy('peut-être'));
});

test('client tools: Home Assistant missing gives a clear message', async () => {
  const { createToolRunner } = await import('../public/voice/tools.js');
  const runner = createToolRunner({ sources: { status: { ha: 'offline' } }, radio: {}, tools: [{ name: 'meteo', where: 'client' }] });
  assert.match((await runner.run('meteo')).erreur, /Home Assistant n’est pas connecté/);
});

test('the microphone keeps streaming after its first packet (transferred buffers are detached)', () => {
  const worklet = fs.readFileSync(path.join(__dirname, '..', 'public', 'voice', 'mic-worklet.js'), 'utf8');
  assert.match(worklet, /this\.size = Math\.round\(this\.rate \* 0\.04\)/);
  assert.match(worklet, /this\.n === this\.size/);
  assert.match(worklet, /this\.out = new Int16Array\(this\.size\)/);
  assert.doesNotMatch(worklet, /new Int16Array\(this\.out\.length\)/, 'après transfert, this.out.length vaut 0');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'voice', 'voice.js'), 'utf8'), /Number\.isFinite\(level\)/, 'la bulle ne disparaît pas sur un niveau invalide');
});
