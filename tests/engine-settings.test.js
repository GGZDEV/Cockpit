const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEngineSettings, fromEnv } = require('../engine-settings.cjs');
const { setup } = require('./helpers/direct-setup.js');

const TOKEN = 'sk-ant-oat01-' + 'x'.repeat(40);
function dir(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'engines-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }
const call = async (service, method, pathname, body) => {
  let sent;
  const req = { method, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); } };
  await service.handle(req, {}, new URL('http://x' + pathname), (res, status, data) => { sent = { status, body: data }; });
  return sent;
};

test('CO-142 : moteur par défaut et chemins enregistrés, relus par une nouvelle instance, jeton jamais renvoyé', t => {
  const state = dir(t), env = { COCKPIT_CODEX_BIN: '/opt/codex/codex.js', CLAUDE_CODE_OAUTH_TOKEN: 'env-token-' + 'y'.repeat(30) };
  let changed = 0;
  const settings = createEngineSettings({ stateDir: state, env, onChange: () => changed++ });
  // Sans réglage : Claude Code et l'environnement, comme avant.
  assert.equal(settings.defaultEngine(), 'claude');
  assert.deepEqual(settings.resolve(), fromEnv(env));
  assert.equal(settings.status().claude.tokenSource, 'environnement');
  assert.deepEqual(settings.engineOptions(), { claude: {}, codex: { command: '/opt/codex/codex.js' } });
  // Enregistrement.
  const st = settings.update({ defaultEngine: 'codex', claude: { bin: '/usr/local/bin/claude', token: ' ' + TOKEN + ' ' }, codex: { home: '/srv/codex-home' } });
  assert.equal(changed, 1);
  assert.equal(st.defaultEngine, 'codex'); assert.equal(st.claude.tokenSet, true); assert.equal(st.claude.tokenSource, 'Paramètres');
  assert.equal(fs.statSync(settings.file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(settings.status()), /oat01|env-token/);
  // Persistance : une autre instance (redémarrage de Cockpit) relit le même fichier.
  const again = createEngineSettings({ stateDir: state, env });
  assert.equal(again.defaultEngine(), 'codex');
  assert.deepEqual(again.resolve(), { defaultEngine: 'codex', claude: { bin: '/usr/local/bin/claude', token: TOKEN, tokenSource: 'Paramètres' }, codex: { bin: '/opt/codex/codex.js', home: '/srv/codex-home' } });
  const options = again.engineOptions();
  assert.equal(options.claude.command, '/usr/local/bin/claude'); assert.equal(options.claude.baseEnv.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  assert.deepEqual(options.codex, { command: '/opt/codex/codex.js', codexHome: '/srv/codex-home' });
  // Jeton vide = garder ; null = effacer (retour à l'environnement). Chemin vide = effacer.
  again.update({ claude: { token: '' } }); assert.equal(again.resolve().claude.token, TOKEN);
  again.update({ claude: { token: null, bin: '' } });
  assert.deepEqual(again.resolve().claude, fromEnv(env).claude);
  assert.equal(again.resolve().defaultEngine, 'codex', 'les autres réglages restent');
  // Entrées refusées, sans rien écrire.
  const before = fs.readFileSync(settings.file, 'utf8');
  assert.throws(() => again.update({ defaultEngine: 'openclaw' }), /Moteur inconnu/);
  assert.throws(() => again.update({ codex: { bin: 'codex' } }), /chemin absolu/);
  assert.throws(() => again.update({ codex: { home: '/tmp/a\nb' } }), /chemin absolu/);
  assert.throws(() => again.update({ claude: { token: 'court' } }), /jeton invalide/);
  assert.throws(() => again.update({ defaultEngine: 'claude', claude: { token: 'court' } }), /jeton invalide/);
  assert.throws(() => again.update([]), /Réglages invalides/);
  assert.equal(fs.readFileSync(settings.file, 'utf8'), before);
});

test('CO-142 : routes /api/engine-settings (lecture, enregistrement, erreurs)', async t => {
  const settings = createEngineSettings({ stateDir: dir(t), env: {} });
  let r = await call(settings, 'GET', '/api/engine-settings');
  assert.equal(r.status, 200); assert.equal(r.body.defaultEngine, 'claude'); assert.deepEqual(r.body.engines.map(e => e.id), ['claude', 'codex']);
  r = await call(settings, 'PUT', '/api/engine-settings', { defaultEngine: 'codex', claude: { token: TOKEN } });
  assert.equal(r.status, 200); assert.equal(r.body.defaultEngine, 'codex'); assert.equal(r.body.claude.tokenSet, true);
  assert.doesNotMatch(JSON.stringify(r.body), /oat01/);
  r = await call(settings, 'GET', '/api/engine-settings'); assert.equal(r.body.defaultEngine, 'codex');
  assert.equal((await call(settings, 'PUT', '/api/engine-settings', '{pas du json')).status, 400);
  assert.equal((await call(settings, 'PUT', '/api/engine-settings', { defaultEngine: 'bidon' })).status, 400);
  assert.equal((await call(settings, 'DELETE', '/api/engine-settings')).status, 405);
});

test('CO-142 : un nouveau projet prend le moteur par défaut des Paramètres ; un choix explicite reste prioritaire', async t => {
  const settings = createEngineSettings({ stateDir: dir(t), env: {} });
  const { ui } = await setup(t, { codexEnabled: true, projectsOptions: { engineSettings: settings } });
  const create = async (name, extra = {}) => (await ui('projects', 'POST', { name, ...extra })).body;
  assert.equal((await create('alpha')).engine, 'claude');
  settings.update({ defaultEngine: 'codex' });
  assert.equal((await create('beta')).engine, 'codex');
  assert.equal((await create('gamma', { engine: 'openclaw' })).engine, 'openclaw', 'un choix explicite reste prioritaire');
  assert.equal((await create('delta', { engine: 'claude' })).engine, 'claude');
});
