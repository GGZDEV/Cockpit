'use strict';
// CO-127 : Paramètres › Médias — adresses et clés de Sonarr et Seerr, réglées depuis Cockpit sans toucher au serveur.
// Rangés dans le dossier d'état (media-settings.json, 0600), hors du clone. Les clés sont en écriture seule :
// le navigateur sait seulement si une clé existe et d'où elle vient. Lues par les modules « À venir » et « À traiter ».
// Priorité : réglage enregistré ici, puis web.env (COCKPIT_<SERVICE>_URL, _WEB_URL, _API_KEY ou _API_KEY_FILE).
// Sonarr : détectés automatiquement dans Seerr (/api/v1/settings/sonarr, réservé à l'administrateur, donc à la clé API) —
// autant de serveurs que Seerr en connaît (HD, 4K…). Un Sonarr renseigné à la main s'y ajoute (serveur absent de Seerr).
const fs = require('node:fs');
const path = require('node:path');

const SERVICES = {
  sonarr: { label: 'Sonarr', env: 'COCKPIT_SONARR', suggested: 'http://192.168.1.235:8989', keyHelp: 'Sonarr › Settings › General › API Key' },
  seerr: { label: 'Seerr', env: 'COCKPIT_SEERR', suggested: 'http://192.168.1.235:5055', keyHelp: 'Seerr › Paramètres › Général › Clé API' },
};
const TIMEOUT = 8000;
const bad = message => Object.assign(new Error(message), { status: 400 });
const text = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
// Adresse http(s) sans identifiants ; '' = vide, null = invalide. On ne garde que l'origine (schéma, hôte, port).
const origin = value => { const v = text(value); if (!v) return ''; try { const u = new URL(v); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : null; } catch { return null; } };
// Adresse de liens (externalUrl de Seerr) : origine + chemin, sans barre finale.
const webBase = value => { const v = text(value); if (!v) return ''; try { const u = new URL(v); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? (u.origin + u.pathname).replace(/\/+$/, '') : ''; } catch { return ''; } };
// Sonarr déclarés dans Seerr. L'adresse est celle que voit Seerr : un nom local (localhost, nom de conteneur sans point)
// n'a pas de sens depuis Cockpit et devient l'hôte de Seerr (cas courant : Sonarr et Seerr sur la même machine).
function sonarrFromSeerr(list, seerrUrl) {
  let seerrHost = ''; try { seerrHost = new URL(seerrUrl).hostname; } catch {}
  return (Array.isArray(list) ? list : []).map(s => {
    if (!s || typeof s !== 'object' || !s.apiKey || !s.hostname) return null;
    let host = String(s.hostname).trim().replace(/^https?:\/\//i, '').replace(/[/:].*$/, '');
    if (!host || /^(localhost|127\.|0\.0\.0\.0$)/i.test(host) || (!host.includes('.') && seerrHost)) host = seerrHost;
    const base = String(s.baseUrl || '').trim().replace(/\/+$/, ''), basePath = !base ? '' : /^\/?[\w.~-]+(\/[\w.~-]+)*$/.test(base) ? (base.startsWith('/') ? base : '/' + base) : null;
    const port = Number(s.port); if (basePath === null || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    let url; try { url = new URL(`${s.useSsl ? 'https' : 'http'}://${host}:${port}`).origin + basePath; } catch { return null; }
    return { id: 'seerr:' + (Number(s.id) || 0), name: text(String(s.name || ''), 60) || 'Sonarr', url, web: webBase(s.externalUrl) || url, key: String(s.apiKey).trim(), is4k: !!s.is4k, from: 'Seerr' };
  }).filter(Boolean);
}
const readFile = file => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };

// Réglages lus seulement dans l'environnement (web.env) : comportement d'avant CO-127, et celui des tests.
function fromEnv(env, service) {
  const p = SERVICES[service]?.env; if (!p) return { url: '', web: '', key: '', keySource: '' };
  let key = text(env[p + '_API_KEY']), keySource = key ? 'web.env' : '';
  if (!key && env[p + '_API_KEY_FILE']) { const v = readFile(env[p + '_API_KEY_FILE']); key = v || ''; keySource = v ? 'web.env (fichier)' : 'fichier illisible'; }
  return { url: origin(env[p + '_URL']) || '', web: origin(env[p + '_WEB_URL']) || '', key, keySource };
}

function createMediaSettings({ stateDir = '', env = process.env, fetchImpl = fetch, onChange = () => {} } = {}) {
  const file = stateDir ? path.join(stateDir, 'media-settings.json') : '';
  const read = () => { if (!file) return {}; try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } };
  function write(data) {
    if (!file) throw Object.assign(new Error('Aucun dossier d’état pour enregistrer les réglages.'), { status: 500 });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.chmodSync(file + '.tmp', 0o600); fs.renameSync(file + '.tmp', file);
  }
  // Réglages effectifs d'un service (avec la clé) : usage serveur uniquement.
  function resolve(service) {
    const saved = read()[service] || {}, base = fromEnv(env, service);
    return {
      url: saved.url || base.url, web: saved.webUrl || base.web || saved.url || base.url,
      key: saved.key || base.key, keySource: saved.key ? 'Paramètres' : base.keySource,
    };
  }
  // Tous les Sonarr à interroger : celui des Paramètres (ou de web.env) et ceux que Seerr connaît, sans doublon.
  // La liste de Seerr est gardée 5 minutes ; notes : ce qui manque ou échoue, pour l'afficher.
  let discovery = null;
  async function sonarrServers({ fresh = false } = {}) {
    const servers = [], notes = [], manual = resolve('sonarr'), seerr = resolve('seerr');
    if (manual.url && manual.key) servers.push({ id: 'manual', name: 'Sonarr', url: manual.url, web: manual.web, key: manual.key, from: manual.keySource === 'Paramètres' ? 'Paramètres' : 'web.env' });
    else if (manual.url) notes.push('clé manquante (Paramètres › Médias)');
    if (seerr.url && seerr.key) {
      const sig = seerr.url + '|' + seerr.key;
      if (fresh || !discovery || discovery.sig !== sig || Date.now() - discovery.at > 300000) {
        try {
          const r = await fetchImpl(seerr.url + '/api/v1/settings/sonarr', { headers: { Accept: 'application/json', 'X-Api-Key': seerr.key }, signal: AbortSignal.timeout(TIMEOUT), redirect: 'error' });
          if (r.status === 401 || r.status === 403) throw new Error('la clé Seerr n’a pas les droits d’administration');
          if (!r.ok) throw new Error('erreur ' + r.status);
          discovery = { sig, at: Date.now(), list: sonarrFromSeerr(await r.json(), seerr.url), error: '' };
        } catch (error) { discovery = { sig, at: Date.now(), list: [], error: 'Sonarr introuvables dans Seerr (' + (error.name === 'TimeoutError' ? 'ne répond pas à temps' : error.message || 'injoignable') + ')' }; }
      }
      if (discovery.error) notes.push(discovery.error);
      for (const s of discovery.list) if (!servers.some(x => x.url === s.url)) servers.push(s);
    }
    return { servers, notes };
  }
  // Vue pour le navigateur, avec les Sonarr détectés (noms et adresses, jamais les clés).
  async function overview() {
    const services = status(), { servers, notes } = await sonarrServers();
    services.sonarr.detected = servers.filter(s => s.from === 'Seerr').map(s => ({ name: s.name, url: s.url, is4k: s.is4k }));
    services.sonarr.notes = notes;
    return services;
  }
  // Vue pour le navigateur : jamais la clé.
  function status() {
    const saved = read();
    return Object.fromEntries(Object.entries(SERVICES).map(([id, def]) => {
      const r = resolve(id), s = saved[id] || {};
      return [id, { label: def.label, url: r.url, webUrl: s.webUrl || fromEnv(env, id).web || '', suggested: def.suggested, keyHelp: def.keyHelp, keySet: !!r.key, keySource: r.keySource, configured: !!(r.url && r.key) }];
    }));
  }
  // Corps : { sonarr: { url, webUrl, key }, … } ; clé : chaîne = remplacer, null = effacer, absente ou '' = garder.
  function update(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Réglages invalides.');
    const saved = read(), next = { ...saved };
    for (const [id, def] of Object.entries(SERVICES)) {
      const b = body[id]; if (!b || typeof b !== 'object') continue;
      const cur = { ...(saved[id] || {}) };
      for (const field of ['url', 'webUrl']) if (field in b) {
        const v = origin(b[field]); if (v === null) throw bad(`${def.label} : adresse invalide (${field === 'url' ? 'API' : 'liens'}), http(s)://hôte:port attendu.`);
        if (v) cur[field] = v; else delete cur[field];
      }
      if (b.key === null) delete cur.key;
      else if (typeof b.key === 'string' && b.key.trim()) {
        const k = b.key.trim(); if (!/^[\x21-\x7e]{16,200}$/.test(k)) throw bad(`${def.label} : clé API invalide.`);
        cur.key = k;
      }
      next[id] = cur;
    }
    write(next); discovery = null; onChange();
    return status();
  }
  // Essai de connexion avec les réglages effectifs : version de Sonarr, compte Seerr de la clé.
  async function test(service) {
    const def = SERVICES[service]; if (!def) throw bad('Service inconnu.');
    const r = resolve(service);
    if (!r.url) throw bad(`${def.label} : adresse de l’API manquante.`);
    if (!r.key) throw bad(`${def.label} : clé API manquante.`);
    const route = service === 'sonarr' ? '/api/v3/system/status' : '/api/v1/auth/me';
    let response;
    try { response = await fetchImpl(r.url + route, { headers: { Accept: 'application/json', 'X-Api-Key': r.key }, signal: AbortSignal.timeout(TIMEOUT), redirect: 'error' }); }
    catch (error) { throw Object.assign(new Error(`${def.label} ${error.name === 'TimeoutError' ? 'ne répond pas à temps' : 'injoignable'} à ${r.url}.`), { status: 502 }); }
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`${def.label} refuse la clé API.`), { status: 502 });
    if (!response.ok) throw Object.assign(new Error(`${def.label} : erreur ${response.status} à ${r.url}.`), { status: 502 });
    const data = await response.json().catch(() => ({}));
    if (service === 'sonarr') return { ok: true, message: `Sonarr ${text(data.version, 40) || ''} joignable, clé acceptée.`.replace('  ', ' ') };
    const { servers, notes } = await sonarrServers({ fresh: true }), found = servers.filter(s => s.from === 'Seerr');
    const detail = found.length ? ` ${found.length} Sonarr détecté${found.length > 1 ? 's' : ''} : ${found.map(s => s.name).join(', ')}.` : notes.length ? ' ' + notes.at(-1) + '.' : ' Aucun Sonarr déclaré dans Seerr.';
    return { ok: true, message: `Seerr joignable, clé acceptée${data.displayName ? ' (compte ' + text(data.displayName, 60) + ')' : ''}.` + detail, detected: found.map(s => ({ name: s.name, url: s.url, is4k: s.is4k })) };
  }

  async function readJson(req) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw bad('Requête trop volumineuse.'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw bad('JSON invalide.'); }
  }
  async function handle(req, res, url, json) {
    try {
      if (url.pathname === '/api/media-settings' && req.method === 'GET') return json(res, 200, { services: await overview() });
      if (url.pathname === '/api/media-settings' && req.method === 'PUT') { update(await readJson(req)); return json(res, 200, { services: await overview() }); }
      if (url.pathname === '/api/media-settings/test' && req.method === 'POST') return json(res, 200, await test(text((await readJson(req)).service, 20)));
      return json(res, 405, { error: 'Opération indisponible.' });
    } catch (error) { return json(res, error.status || 500, { error: error.status ? error.message : 'Réglages médias indisponibles.' }); }
  }
  return { resolve, status, overview, sonarrServers, update, test, handle, file };
}

const handles = pathname => pathname === '/api/media-settings' || pathname === '/api/media-settings/test';
module.exports = { createMediaSettings, fromEnv, sonarrFromSeerr, handles, SERVICES };
