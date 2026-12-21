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
    if (String(url).endsWith('/api/v1/settings/sonarr')) return reply([{ id: 1, name: 'Sonarr', hostname: 'localhost', port: 8989, apiKey: KEY2, useSsl: false, baseUrl: '' }, { id: 2, name: 'Sonarr 4K', hostname: 'sonarr4k', port: 8990, apiKey: KEY2, is4k: true }]);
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
  assert.equal(r.body.message, 'Seerr joignable, clé acceptée (compte Ggz). 2 Sonarr détectés : Sonarr, Sonarr 4K.');
  assert.deepEqual(r.body.detected, [{ name: 'Sonarr', url: 'http://seerr.lan:8989', is4k: false }, { name: 'Sonarr 4K', url: 'http://seerr.lan:8990', is4k: true }]);
  r = await call(media, 'GET', '/api/media-settings');
  assert.deepEqual(r.body.services.sonarr.detected.map(d => d.name), ['Sonarr', 'Sonarr 4K']);
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(KEY2), 'clés des Sonarr détectés jamais renvoyées');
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

test('Formulaire des Paramètres : Seerr seul nécessaire, Sonarr détectés affichés, Sonarr manuel facultatif, jamais de clé', async () => {
  const { mediaSettingsForm, mediaSettingsCard, detectedHTML } = await import('../public/media-settings.js');
  const html = mediaSettingsForm({
    sonarr: { label: 'Sonarr', url: '', webUrl: '', suggested: 'http://192.168.1.235:8989', keyHelp: 'Sonarr › Settings › General › API Key', keySet: false, keySource: '', configured: false,
      detected: [{ name: 'Sonarr', url: 'http://192.168.1.235:8989', is4k: false }, { name: 'Sonarr 4K', url: 'http://192.168.1.235:8990', is4k: true }], notes: [] },
    seerr: { label: 'Seerr', url: '', webUrl: '', suggested: 'http://192.168.1.235:5055', keyHelp: 'Seerr › Paramètres', keySet: true, keySource: 'Paramètres', configured: false },
  });
  assert.ok(html.indexOf('data-media="seerr"') < html.indexOf('data-media="sonarr"'), 'Seerr en premier');
  assert.match(html, /name="seerr\.url" type="url" value="http:\/\/192\.168\.1\.235:5055"/);
  assert.match(html, /name="sonarr\.url" type="url" value=""/, 'Sonarr manuel non pré-rempli');
  assert.match(html, /<details class="settings-card media-extra" data-media="sonarr">/, 'Sonarr manuel replié');
  assert.match(html, /<b>Sonarr 4K<\/b><span>http:\/\/192\.168\.1\.235:8990<\/span><small>4K<\/small>/);
  assert.match(html, /name="seerr\.key" type="password"[^>]*placeholder="Clé enregistrée ici · coller pour remplacer"/);
  assert.match(html, /name="seerr\.clear"/); assert.doesNotMatch(html, /name="sonarr\.clear"/);
  assert.match(html, /data-media-test="seerr"/); assert.match(html, /Facultatif/);
  assert.match(detectedHTML({ detected: [], notes: ['Sonarr introuvables dans Seerr (la clé Seerr n’a pas les droits d’administration)'] }), /droits d’administration/);
  assert.match(detectedHTML({}), /Enregistrez Seerr/);
  assert.match(mediaSettingsCard(), /data-action="media-settings"/);
});

test('Sonarr détectés dans Seerr : adresse vue depuis Cockpit, chemin de base, adresse publique, entrées invalides écartées', () => {
  const { sonarrFromSeerr } = require('../media-settings.cjs');
  const list = sonarrFromSeerr([
    { id: 1, name: 'Sonarr', hostname: '127.0.0.1', port: 8989, apiKey: 'k1', externalUrl: 'https://sonarr.example/' },
    { id: 2, name: 'Sonarr 4K', hostname: 'sonarr-4k', port: 8990, apiKey: 'k2', baseUrl: 'sonarr4k', is4k: true },
    { id: 3, name: 'Distant', hostname: '192.168.1.50', port: 443, useSsl: true, apiKey: 'k3', baseUrl: '/tv/' },
    { id: 4, name: 'Sans clé', hostname: '192.168.1.51', port: 8989 },
    { id: 5, name: 'Chemin douteux', hostname: '192.168.1.52', port: 8989, apiKey: 'k5', baseUrl: '/a?b=1' },
    { id: 6, name: 'Port faux', hostname: '192.168.1.53', port: 'x', apiKey: 'k6' },
  ], 'http://192.168.1.235:5055');
  assert.deepEqual(list.map(s => [s.name, s.url, s.web, s.key, s.from]), [
    ['Sonarr', 'http://192.168.1.235:8989', 'https://sonarr.example', 'k1', 'Seerr'],
    ['Sonarr 4K', 'http://192.168.1.235:8990/sonarr4k', 'http://192.168.1.235:8990/sonarr4k', 'k2', 'Seerr'],
    ['Distant', 'https://192.168.1.50/tv', 'https://192.168.1.50/tv', 'k3', 'Seerr'],
  ]);
});

test('« À venir » avec seulement Seerr : les deux Sonarr détectés sont lus, doublons HD/4K fusionnés, panne partielle signalée', async t => {
  const NOW = Date.parse('2026-12-21T10:00:00Z'), at = h => new Date(NOW + h * 3600000).toISOString();
  const show = { id: 7, title: 'The Show', titleSlug: 'the-show', tvdbId: 42, monitored: true, statistics: { episodeFileCount: 2 } };
  const other = { id: 3, title: 'Autre', titleSlug: 'autre', tvdbId: 43, monitored: true, statistics: { episodeFileCount: 0 } };
  const ep = (id, s, n, h, extra = {}) => ({ id, seriesId: s.id, seasonNumber: 1, episodeNumber: n, title: 'É' + n, airDateUtc: at(h), hasFile: false, monitored: true, series: s, ...extra });
  let failK4 = false; const calls = [];
  const fetchImpl = async url => {
    url = String(url); calls.push(url);
    if (url.endsWith('/api/v1/settings/sonarr')) return reply([{ id: 1, name: 'Sonarr', hostname: 'localhost', port: 8989, apiKey: 'hd-key-0123456789abcdef' }, { id: 2, name: 'Sonarr 4K', hostname: 'localhost', port: 8990, apiKey: '4k-key-0123456789abcdef', externalUrl: 'https://4k.example' }]);
    if (url.startsWith('http://seerr.lan:8989/api/v3/calendar')) return reply([ep(1, show, 3, 5), ep(2, show, 2, -30, { hasFile: false })]);
    if (url.startsWith('http://seerr.lan:8990/api/v3/calendar')) return failK4 ? reply({}, 500) : reply([{ ...ep(9, { ...show, id: 99 }, 3, 5) }, ep(10, { ...show, id: 99 }, 2, -30, { hasFile: true }), ep(11, other, 1, 48)]);
    if (url.includes('/api/v1/request')) return reply({ results: [] });
    if (url.includes('/api/v1/discover/watchlist')) return reply({ results: [] });
    return reply({}, 404);
  };
  const media = createMediaSettings({ stateDir: dir(t), env: {}, fetchImpl });
  media.update({ seerr: { url: 'http://seerr.lan:5055', key: KEY } });
  const upcoming = createUpcoming({ media, env: {}, fetchImpl, now: () => NOW });
  let data = await upcoming.snapshot();
  const sonarr = data.items.filter(i => i.source === 'sonarr');
  // S01E02 : manquant en HD mais présent en 4K → pas en retard ; S01E03 suivi des deux côtés → une seule ligne.
  assert.deepEqual(sonarr.map(i => [i.title, i.code, i.late]), [['The Show', 'S01E03', false], ['Autre', 'S01E01', false]]);
  assert.deepEqual(sonarr[0].links.map(l => [l.label, l.target.url || l.target.query]), [['Sonarr', 'http://seerr.lan:8989/series/the-show'], ['Sonarr 4K', 'https://4k.example/series/the-show'], ['Jellyfin', 'The Show']]);
  assert.deepEqual(sonarr[1].links.map(l => l.label), ['Sonarr 4K']);
  const src = data.sources.find(s => s.id === 'sonarr');
  assert.equal(src.ok, true); assert.equal(src.note, '2 serveurs : Sonarr (via Seerr), Sonarr 4K (via Seerr)');
  failK4 = true; upcoming.invalidate(); data = await upcoming.snapshot();
  const after = data.sources.find(s => s.id === 'sonarr');
  assert.equal(after.ok, true); assert.match(after.note, /Sonarr 4K en panne \(erreur 500\)/);
  assert.deepEqual(data.items.filter(i => i.source === 'sonarr').map(i => [i.code, i.late]), [['S01E02', true], ['S01E03', false]]);
  assert.equal(calls.filter(u => u.endsWith('/api/v1/settings/sonarr')).length, 1, 'liste des Sonarr gardée 5 minutes');
});
