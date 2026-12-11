'use strict';
// CO-102 : blind test — recherche Spotify globale et fiches des titres, côté serveur.
// Jeton « application » de Spotify (Client Credentials) : il ne touche à aucune donnée du compte, il sert à chercher des
// playlists dans tout le catalogue et à connaître l'artiste d'un titre dès son lancement (sans attendre l'état de HA,
// rafraîchi toutes les 30 s). La lecture et la bibliothèque restent dans l'intégration Spotify de Home Assistant.
// Identifiant et secret : ceux de l'appli Spotify déjà utilisée par HA, saisis une fois (fichier 0600 du dossier
// d'état) ou fournis par SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET(_FILE). Le secret ne repart jamais vers le navigateur.
const fs = require('node:fs');
const path = require('node:path');

const PREFIX = '/api/blindtest/';
const ID = /^[A-Za-z0-9]{22}$/, CLIENT = /^[0-9a-f]{32}$/i;
const handles = pathname => pathname.startsWith(PREFIX);

function createBlindtest({ stateDir, env = process.env, fetch: fetchImpl = fetch } = {}) {
  const file = stateDir ? path.join(stateDir, 'spotify-app.json') : '';
  let token = null, tokenFor = '';
  const tracks = new Map();

  function fromEnv() {
    let secret = env.SPOTIFY_CLIENT_SECRET || '';
    if (!secret && env.SPOTIFY_CLIENT_SECRET_FILE) { try { secret = fs.readFileSync(env.SPOTIFY_CLIENT_SECRET_FILE, 'utf8').trim(); } catch {} }
    return env.SPOTIFY_CLIENT_ID && secret ? { clientId: env.SPOTIFY_CLIENT_ID, clientSecret: secret, source: 'env' } : null;
  }
  async function credentials() {
    const e = fromEnv(); if (e) return e;
    if (!file) return null;
    try { const j = JSON.parse(await fs.promises.readFile(file, 'utf8')); return j.clientId && j.clientSecret ? { ...j, source: 'file' } : null; } catch { return null; }
  }
  async function requestToken(c) {
    const r = await fetchImpl('https://accounts.spotify.com/api/token', {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(c.clientId + ':' + c.clientSecret).toString('base64') },
      body: 'grant_type=client_credentials',
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error === 'invalid_client' ? 'Identifiant ou secret Spotify refusé.' : 'Spotify : ' + (j.error_description || j.error || r.status)), { status: 502 });
    return { access: j.access_token, expires: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60000 };
  }
  async function accessToken(force = false) {
    const c = await credentials();
    if (!c) throw Object.assign(new Error('Recherche Spotify non configurée.'), { status: 409 });
    if (force || !token || tokenFor !== c.clientId || Date.now() > token.expires) { token = await requestToken(c); tokenFor = c.clientId; }
    return token.access;
  }
  async function api(pathname, query, retry = true) {
    const r = await fetchImpl('https://api.spotify.com/v1' + pathname + (query ? '?' + new URLSearchParams(query) : ''), { headers: { Authorization: 'Bearer ' + await accessToken() }, signal: AbortSignal.timeout(10000) });
    if (r.status === 401 && retry) { await accessToken(true); return api(pathname, query, false); }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(r.status === 429 ? 'Spotify demande de patienter un peu.' : 'Spotify : ' + (j?.error?.message || r.status)), { status: r.status === 404 ? 404 : 502 });
    return j;
  }
  const image = images => (images || []).slice().sort((a, b) => (a.width || 300) - (b.width || 300)).find(i => (i.width || 300) >= 64)?.url || images?.[0]?.url || '';

  // Playlists du catalogue (10 par page côté Spotify : deux pages). Celles de Spotify (éditoriales) sont signalées,
  // Home Assistant ne pouvant pas en lire les titres.
  async function search(q) {
    const pages = await Promise.all([0, 10].map(offset => api('/search', { q, type: 'playlist', limit: 10, offset }).catch(e => { if (offset) return null; throw e; })));
    const seen = new Set();
    return pages.flatMap(p => p?.playlists?.items || []).filter(p => p && ID.test(p.id) && !seen.has(p.id) && seen.add(p.id)).map(p => ({
      id: p.id, uri: 'spotify:playlist:' + p.id, title: String(p.name || 'Playlist').slice(0, 200), owner: String(p.owner?.display_name || p.owner?.id || '').slice(0, 100),
      spotifyOwned: p.owner?.id === 'spotify', total: p.items?.total ?? p.tracks?.total ?? null, art: image(p.images),
    }));
  }
  // Fiche d'un titre (mise en cache) : de quoi corriger la manche sans attendre le lecteur.
  async function track(id) {
    if (tracks.has(id)) return tracks.get(id);
    const t = await api('/tracks/' + id);
    const out = { id, title: String(t?.name || '').slice(0, 300), artist: (t?.artists || []).map(a => a.name).filter(Boolean).join(', ').slice(0, 300), album: String(t?.album?.name || '').slice(0, 300), art: image(t?.album?.images), durationMs: Number(t?.duration_ms) || 0 };
    if (tracks.size > 2000) tracks.clear();
    tracks.set(id, out);
    return out;
  }

  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 4096) throw Object.assign(new Error('Requête trop grande.'), { status: 413 }); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('JSON invalide.'), { status: 400 }); }
  }

  async function handle(req, res, url, json) {
    const route = url.pathname.slice(PREFIX.length);
    try {
      if (route === 'status' && req.method === 'GET') { const c = await credentials(); return json(res, 200, { search: !!c, source: c?.source || '', clientId: c ? c.clientId.slice(0, 6) + '…' : '' }); }
      if (route === 'credentials' && req.method === 'PUT') {
        if (!file) return json(res, 503, { error: 'Dossier d’état indisponible.' });
        const b = await readBody(req), c = { clientId: String(b.clientId || '').trim(), clientSecret: String(b.clientSecret || '').trim() };
        if (!CLIENT.test(c.clientId) || !CLIENT.test(c.clientSecret)) return json(res, 400, { error: 'Identifiant et secret : 32 caractères hexadécimaux chacun.' });
        await requestToken(c); // vérifié avant d'être enregistré
        await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(file, JSON.stringify(c), { mode: 0o600 });
        token = null;
        return json(res, 200, { search: true });
      }
      if (route === 'credentials' && req.method === 'DELETE') { if (file) await fs.promises.rm(file, { force: true }); token = null; return json(res, 200, { search: !!fromEnv() }); }
      if (route === 'search' && req.method === 'GET') {
        const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
        if (!q) return json(res, 400, { error: 'Recherche vide.' });
        return json(res, 200, { playlists: await search(q) });
      }
      if (route.startsWith('track/') && req.method === 'GET') {
        const id = route.slice(6);
        if (!ID.test(id)) return json(res, 400, { error: 'Identifiant de titre invalide.' });
        return json(res, 200, await track(id));
      }
      return json(res, 404, { error: 'Route inconnue.' });
    } catch (e) { return json(res, e.status || 500, { error: e.message }); }
  }
  return { handle };
}

module.exports = { handles, createBlindtest };
