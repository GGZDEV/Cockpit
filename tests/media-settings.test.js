const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMediaSettings, fromEnv } = require('../media-settings.cjs');
const { createUpcoming } = require('../upcoming.cjs');

const KEY = 'a'.repeat(32), KEY2 = 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6';
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
function dir(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'media-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }
const call = async (media, method, pathname, body) => {
  let sent;
  const req = { method, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); } };
  await media.handle(req, {}, new URL('http://x' + pathname), (res, status, data) => { sent = { status, body: data }; });
  return sent;
};

test('Réglages enregistrés dans Cockpit : prioritaires sur web.env, fichier 0600, clé jamais renvoyée', async t => {
  const state = dir(t), keyFile = path.join(state, 'env-key'); fs.writeFileSync(keyFile, KEY2 + '\n');
  let changed = 0;
  const media = createMediaSettings({ stateDir: state, env: { COCKPIT_SEERR_URL: 'http://192.168.1.235:5055/', COCKPIT_SEERR_API_KEY_FILE: keyFile }, onChange: () => changed++ });
  // Sans réglage : web.env (adresse réduite à son origine, clé du fichier).
  assert.deepEqual(media.resolve('seerr'), { url: 'http://192.168.1.235:5055', web: 'http://192.168.1.235:5055', key: KEY2, keySource: 'web.env (fichier)' });
  let st = media.status();
  assert.equal(st.seerr.configured, true); assert.equal(st.seerr.keySource, 'web.env (fichier)');
  assert.equal(st.sonarr.configured, false); assert.equal(st.sonarr.suggested, 'http://192.168.1.235:8989');
  // Enregistrement depuis les Paramètres.
  st = media.update({ sonarr: { url: 'http://192.168.1.235:8989/sonarr', webUrl: 'https://sonarr.example', key: '  ' + KEY + ' ' } });
  assert.equal(changed, 1);
  assert.deepEqual(media.resolve('sonarr'), { url: 'http://192.168.1.235:8989', web: 'https://sonarr.example', key: KEY, keySource: 'Paramètres' });
  assert.equal(st.sonarr.configured, true); assert.equal(st.sonarr.keySource, 'Paramètres');
  assert.equal(fs.statSync(media.file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(media.status()), new RegExp(KEY + '|' + KEY2));
  // Clé vide = garder ; null = effacer (retour à web.env pour Seerr, rien pour Sonarr).
  media.update({ sonarr: { url: 'http://192.168.1.235:8989', key: '' } });
  assert.equal(media.resolve('sonarr').key, KEY);
  media.update({ sonarr: { key: null }, seerr: { key: KEY } });
  assert.equal(media.resolve('sonarr').key, ''); assert.equal(media.status().sonarr.configured, false);
  assert.equal(media.resolve('seerr').keySource, 'Paramètres');
  media.update({ seerr: { key: null, url: '' } });
  assert.deepEqual(media.resolve('seerr'), { url: 'http://192.168.1.235:5055', web: 'http://192.168.1.235:5055', key: KEY2, keySource: 'web.env (fichier)' });
  // Entrées refusées.
  assert.throws(() => media.update({ sonarr: { url: 'ftp://x' } }), /adresse invalide/);
  assert.throws(() => media.update({ sonarr: { url: 'http://user:pass@host' } }), /adresse invalide/);
  assert.throws(() => media.update({ sonarr: { key: 'court' } }), /clé API invalide/);
  assert.throws(() => media.update({ sonarr: { key: 'a'.repeat(20) + ' ' + 'b'.repeat(20) } }), /clé API invalide/);
  assert.throws(() => media.update([]), /Réglages invalides/);
});

test('Routes /api/media-settings : lecture sans clé, enregistrement, essai de connexion', async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), key: options.headers['X-Api-Key'] });
    if (options.headers['X-Api-Key'] !== KEY) return reply({}, 401);
    if (String(url).endsWith('/api/v3/system/status')) return reply({ version: '4.0.11' });
    if (String(url).endsWith('/api/v1/auth/me')) return reply({ displayName: 'Ggz' });
    return reply({}, 404);
  };
  const media = createMediaSettings({ stateDir: dir(t), env: {}, fetchImpl });
  let r = await call(media, 'GET', '/api/media-settings');
  assert.equal(r.status, 200); assert.equal(r.body.services.sonarr.keySet, false);
  r = await call(media, 'POST', '/api/media-settings/test', { service: 'sonarr' });
  assert.equal(r.status, 400); assert.match(r.body.error, /adresse de l’API manquante/);
  r = await call(media, 'PUT', '/api/media-settings', { sonarr: { url: 'http://sonarr.lan:8989', key: KEY }, seerr: { url: 'http://seerr.lan:5055', key: KEY2 } });
  assert.equal(r.status, 200); assert.equal(r.body.services.sonarr.configured, true);
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(KEY));
  r = await call(media, 'POST', '/api/media-settings/test', { service: 'sonarr' });
  assert.deepEqual(r, { status: 200, body: { ok: true, message: 'Sonarr 4.0.11 joignable, clé acceptée.' } });
  assert.deepEqual(calls.at(-1), { url: 'http://sonarr.lan:8989/api/v3/system/status', key: KEY });
  r = await call(media, 'POST', '/api/media-settings/test', { service: 'seerr' });
  assert.equal(r.status, 502); assert.match(r.body.error, /Seerr refuse la clé API/);
  await call(media, 'PUT', '/api/media-settings', { seerr: { key: KEY } });
  r = await call(media, 'POST', '/api/media-settings/test', { service: 'seerr' });
  assert.equal(r.body.message, 'Seerr joignable, clé acceptée (compte Ggz).');
  assert.equal((await call(media, 'PUT', '/api/media-settings', '{pas du json')).status, 400);
  assert.equal((await call(media, 'POST', '/api/media-settings/test', { service: 'radarr' })).status, 400);
  assert.equal((await call(media, 'DELETE', '/api/media-settings')).status, 405);
});

test('« À venir » lit les réglages des Paramètres ; clé absente signalée sans appel', async t => {
  const media = createMediaSettings({ stateDir: dir(t), env: {} });
  const calls = [];
  const fetchImpl = async (url, options) => { calls.push({ url: String(url), key: options.headers['X-Api-Key'] }); return reply([]); };
  const upcoming = createUpcoming({ media, env: {}, fetchImpl });
  let data = await upcoming.snapshot();
  assert.deepEqual(data.sources.map(s => s.configured), [false, false]); assert.equal(calls.length, 0);
  media.update({ sonarr: { url: 'http://sonarr.lan:8989' } });
  upcoming.invalidate(); data = await upcoming.snapshot();
  assert.deepEqual(data.sources[0], { id: 'sonarr', label: 'Sonarr', configured: true, ok: false, error: 'clé manquante (Paramètres › Médias)', count: 0 });
  media.update({ sonarr: { key: KEY } });
  upcoming.invalidate(); data = await upcoming.snapshot();
  assert.equal(data.sources[0].ok, true);
  assert.match(calls[0].url, /^http:\/\/sonarr\.lan:8989\/api\/v3\/calendar\?/); assert.equal(calls[0].key, KEY);
  assert.equal(fromEnv({}, 'inconnu').url, '');
});

test('Formulaire des Paramètres : adresses proposées, état de la clé, jamais de valeur de clé', async () => {
  const { mediaSettingsForm, mediaSettingsCard } = await import('../public/media-settings.js');
  const html = mediaSettingsForm({
    sonarr: { label: 'Sonarr', url: '', webUrl: '', suggested: 'http://192.168.1.235:8989', keyHelp: 'Sonarr › Settings › General › API Key', keySet: false, keySource: '', configured: false },
    seerr: { label: 'Seerr', url: 'http://192.168.1.235:5055', webUrl: 'https://seerr.example', suggested: 'http://192.168.1.235:5055', keyHelp: 'Seerr › Paramètres', keySet: true, keySource: 'Paramètres', configured: true },
  });
  assert.match(html, /name="sonarr\.url" type="url" value="http:\/\/192\.168\.1\.235:8989"/);
  assert.match(html, /name="sonarr\.key" type="password"[^>]*placeholder="Aucune clé · coller pour remplacer"/);
  assert.match(html, /name="seerr\.key" type="password"[^>]*placeholder="Clé enregistrée ici · coller pour remplacer"/);
  assert.match(html, /name="seerr\.clear"/); assert.doesNotMatch(html, /name="sonarr\.clear"/);
  assert.match(html, /data-media-test="sonarr"/); assert.match(html, /À configurer/); assert.match(html, /Configuré/);
  assert.match(mediaSettingsCard(), /data-action="media-settings"/);
});
