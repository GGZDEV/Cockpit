'use strict';
// CO-102 : Spotify intégré à Cockpit (sans Home Assistant).
// L'appli Spotify (identifiant + secret, saisis dans Paramètres) et le compte relié (jeton de renouvellement) restent
// sur le serveur, dans un fichier 0600 du dossier d'état ; le navigateur ne voit jamais ni secret ni jeton.
// Le serveur fait l'intermédiaire avec l'API Web de Spotify : état de lecture (mis en cache un court instant, partagé
// par tous les écrans), commandes, appareils Spotify Connect, favoris, playlists, recherche et titres (blind test).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PREFIX = '/api/spotify/';
const CALLBACK = '/spotify-callback'; // hors /api : la redirection de Spotify arrive depuis un autre site
const AUTH = 'https://accounts.spotify.com', API = 'https://api.spotify.com/v1';
const SCOPES = ['user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing', 'playlist-read-private', 'playlist-read-collaborative', 'user-library-read', 'user-library-modify'];
const ID = /^[A-Za-z0-9]{22}$/, HEX32 = /^[0-9a-f]{32}$/i, DEVICE = /^[A-Za-z0-9_-]{1,100}$/;
const PLAYER_TTL = 1500;
const handles = pathname => pathname.startsWith(PREFIX) || pathname === CALLBACK;
const err = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });

// Ce que l'interface affiche d'un titre.
const image = images => (images || []).slice().sort((a, b) => (a.width || 300) - (b.width || 300)).find(i => (i.width || 300) >= 160)?.url || images?.[0]?.url || '';
const text = (v, max = 300) => String(v ?? '').slice(0, max);
function slimTrack(t) {
  if (!t || !t.uri || t.is_local && !t.name) return null;
  return { id: ID.test(t.id || '') ? t.id : '', uri: text(t.uri, 100), title: text(t.name), artist: (t.artists || t.show && [t.show] || []).map(a => a.name).filter(Boolean).join(', ').slice(0, 300), album: text(t.album?.name || t.show?.name), art: image(t.album?.images || t.images || t.show?.images), durationMs: Number(t.duration_ms) || 0, year: text(t.album?.release_date, 4), local: !!t.is_local, type: t.type === 'episode' ? 'episode' : 'track' };
}
const slimDevice = d => d && ({ id: text(d.id, 100), name: text(d.name, 100) || 'Appareil', type: text(d.type, 30), active: !!d.is_active, volume: d.volume_percent == null ? null : Number(d.volume_percent), restricted: !!d.is_restricted, supportsVolume: d.supports_volume !== false });
function slimPlayer(p, now = Date.now()) {
  if (!p) return { active: false, playing: false, device: null, track: null, progressMs: 0, at: now, shuffle: false, repeat: 'off' };
  return { active: true, playing: !!p.is_playing, device: slimDevice(p.device), track: slimTrack(p.item), progressMs: Number(p.progress_ms) || 0, at: now, shuffle: !!p.shuffle_state, repeat: ['off', 'context', 'track'].includes(p.repeat_state) ? p.repeat_state : 'off' };
}
const slimPlaylist = p => p && ID.test(p.id || '') && ({ id: p.id, uri: 'spotify:playlist:' + p.id, title: text(p.name, 200) || 'Playlist', owner: text(p.owner?.display_name || p.owner?.id, 100), spotifyOwned: p.owner?.id === 'spotify', total: p.items?.total ?? p.tracks?.total ?? null, art: image(p.images) });

function createSpotify({ stateDir, env = process.env, fetch: fetchImpl = fetch, now = Date.now } = {}) {
  const file = stateDir ? path.join(stateDir, 'spotify.json') : '';
  let saved, access = null, player = null, playerAt = 0, playerLoad = null, backoffUntil = 0;
  const pending = new Map(); // state anti-falsification de l'autorisation → échéance

  async function load() {
    if (saved !== undefined) return saved;
    try { saved = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { saved = null; }
    if (!saved?.clientId && env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET) saved = { clientId: env.SPOTIFY_CLIENT_ID, clientSecret: env.SPOTIFY_CLIENT_SECRET, ...saved };
    return saved;
  }
  async function store(next) {
    if (!file) throw err(503, 'Dossier d’état indisponible.');
    // Autre appli ou autre compte : le jeton d'accès et l'état de lecture en mémoire ne valent plus.
    if (!next || next.clientId !== saved?.clientId || next.refreshToken !== saved?.refreshToken) { access = null; player = null; playerAt = 0; }
    saved = next;
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    if (!next) return fs.promises.rm(file, { force: true });
    await fs.promises.writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    await fs.promises.rename(file + '.tmp', file);
  }

  // ——— Jetons ———
  const fresh = j => ({ value: j.access_token, expires: now() + (Number(j.expires_in) || 3600) * 1000 - 60000 });
  async function token(body, c) {
    const r = await fetchImpl(AUTH + '/api/token', {
      method: 'POST', signal: AbortSignal.timeout(10000), body: new URLSearchParams(body),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(c.clientId + ':' + c.clientSecret).toString('base64') },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw err(j.error === 'invalid_client' ? 400 : j.error === 'invalid_grant' ? 401 : 502, j.error === 'invalid_client' ? 'Identifiant ou secret Spotify refusé.' : j.error === 'invalid_grant' ? 'Autorisation Spotify expirée : reliez de nouveau votre compte.' : 'Spotify : ' + (j.error_description || j.error || r.status), { code: j.error });
    return j;
  }
  async function accessToken(force = false) {
    const c = await load();
    if (!c?.refreshToken) throw err(409, 'Compte Spotify non relié : Paramètres › Spotify.', { code: 'NOT_LINKED' });
    if (!force && access && now() < access.expires) return access.value;
    try {
      const j = await token({ grant_type: 'refresh_token', refresh_token: c.refreshToken }, c);
      if (j.refresh_token && j.refresh_token !== c.refreshToken) await store({ ...c, refreshToken: j.refresh_token });
      access = fresh(j);
      return access.value;
    } catch (e) {
      if (e.code === 'invalid_grant') await store({ ...c, refreshToken: '', user: null, linkError: e.message });
      throw e;
    }
  }
  async function api(method, pathname, { query, body } = {}, retry = true) {
    if (now() < backoffUntil) throw err(429, 'Spotify demande de patienter ' + Math.ceil((backoffUntil - now()) / 1000) + ' s.');
    const url = API + pathname + (query ? '?' + new URLSearchParams(query) : '');
    const r = await fetchImpl(url, { method, signal: AbortSignal.timeout(10000), headers: { Authorization: 'Bearer ' + await accessToken(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 && retry) { await accessToken(true); return api(method, pathname, { query, body }, false); }
    if (r.status === 204 || r.status === 202) return null;
    const j = await r.json().catch(() => null);
    if (r.status === 429) {
      const wait = Math.min(600, Number(r.headers?.get?.('retry-after')) || 5);
      backoffUntil = now() + wait * 1000;
      throw err(429, j?.error?.reason === 'QUOTA_EXCEEDED' ? 'Quota Spotify atteint pour aujourd’hui : réessayez plus tard.' : 'Spotify demande de patienter ' + wait + ' s.');
    }
    if (!r.ok) {
      const reason = j?.error?.reason;
      if (reason === 'NO_ACTIVE_DEVICE') throw err(409, 'Aucun appareil Spotify actif : choisissez un appareil (Spotify ouvert, enceinte allumée).', { code: reason });
      if (reason === 'PREMIUM_REQUIRED') throw err(403, 'Cette commande demande Spotify Premium.', { code: reason });
      if (r.status === 403 && /scope/i.test(j?.error?.message || '')) throw err(403, 'Autorisation Spotify incomplète : reliez de nouveau votre compte.', { code: 'SCOPE' });
      throw err(r.status === 404 ? 404 : 502, 'Spotify : ' + (j?.error?.message || 'erreur ' + r.status), { code: reason });
    }
    return j;
  }

  // ——— Lecture ———
  async function getPlayer(force = false) {
    if (!force && player && now() - playerAt < PLAYER_TTL) return player;
    playerLoad ||= api('GET', '/me/player', { query: { additional_types: 'episode' } })
      .then(p => { player = slimPlayer(p, now()); playerAt = now(); return player; })
      .finally(() => { playerLoad = null; });
    return playerLoad;
  }
  const expire = () => { playerAt = 0; };
  const deviceQuery = id => id && DEVICE.test(id) ? { device_id: id } : undefined;
  async function command(cmd, b = {}) {
    const device = deviceQuery(b.deviceId);
    switch (cmd) {
      case 'play': {
        const body = {};
        if (Array.isArray(b.uris)) body.uris = b.uris.filter(u => /^spotify:(track|episode):[A-Za-z0-9]{22}$/.test(u)).slice(0, 100);
        if (/^spotify:(playlist|album|artist|show):[A-Za-z0-9]{22}$/.test(b.contextUri || '')) body.context_uri = b.contextUri;
        if (Number.isInteger(b.offset) && b.offset >= 0) body.offset = { position: b.offset };
        if (Number.isFinite(b.positionMs) && b.positionMs > 0) body.position_ms = Math.round(b.positionMs);
        await api('PUT', '/me/player/play', { query: device, body: Object.keys(body).length ? body : undefined });
        break;
      }
      case 'pause': await api('PUT', '/me/player/pause', { query: device }); break;
      case 'next': await api('POST', '/me/player/next', { query: device }); break;
      case 'previous': await api('POST', '/me/player/previous', { query: device }); break;
      case 'seek': await api('PUT', '/me/player/seek', { query: { position_ms: String(Math.max(0, Math.round(Number(b.positionMs) || 0))), ...device } }); break;
      case 'volume': await api('PUT', '/me/player/volume', { query: { volume_percent: String(Math.max(0, Math.min(100, Math.round(Number(b.percent) || 0)))), ...device } }); break;
      case 'shuffle': await api('PUT', '/me/player/shuffle', { query: { state: String(!!b.state), ...device } }); break;
      case 'repeat': await api('PUT', '/me/player/repeat', { query: { state: ['off', 'context', 'track'].includes(b.state) ? b.state : 'off', ...device } }); break;
      case 'transfer':
        if (!device) throw err(400, 'Appareil manquant.');
        await api('PUT', '/me/player', { body: { device_ids: [device.device_id], play: !!b.play } });
        break;
      default: throw err(404, 'Commande inconnue.');
    }
    expire();
  }
  async function devices() { return ((await api('GET', '/me/player/devices'))?.devices || []).map(slimDevice).filter(Boolean); }

  // ——— Bibliothèque ———
  async function savedState(ids) {
    const list = ids.filter(id => ID.test(id)).slice(0, 40);
    if (!list.length) return {};
    const j = await api('GET', '/me/library/contains', { query: { uris: list.map(id => 'spotify:track:' + id).join(',') } });
    return Object.fromEntries(list.map((id, i) => [id, !!(Array.isArray(j) && j[i])]));
  }
  async function setSaved(id, on) {
    if (!ID.test(id)) throw err(400, 'Titre invalide.');
    await api(on ? 'PUT' : 'DELETE', '/me/library', { query: { uris: 'spotify:track:' + id } });
  }
  async function playlists() {
    const out = [];
    for (let offset = 0; offset < 200; offset += 50) {
      const j = await api('GET', '/me/playlists', { query: { limit: 50, offset } });
      out.push(...(j?.items || []).map(slimPlaylist).filter(Boolean));
      if (!j?.next) break;
    }
    return out;
  }
  async function playlistTracks(id) {
    if (!ID.test(id)) throw err(400, 'Playlist invalide.');
    const out = [];
    for (let offset = 0; offset < 400; offset += 50) {
      let j;
      try { j = await api('GET', '/playlists/' + id + '/items', { query: { limit: 50, offset, additional_types: 'track' } }); }
      catch (e) { if (e.status === 404 || e.status === 403) throw err(404, 'Spotify ne donne pas accès aux titres de cette playlist (playlists éditées par Spotify). Choisissez une playlist créée par un utilisateur.'); throw e; }
      out.push(...(j?.items || []).map(e => slimTrack(e?.item || e?.track)).filter(t => t && t.type === 'track' && !t.local && t.id));
      if (!j?.next) break;
    }
    return out;
  }
  async function search(q) {
    const pages = await Promise.all([0, 10].map(offset => api('GET', '/search', { query: { q, type: 'playlist', limit: 10, offset } }).catch(e => { if (offset) return null; throw e; })));
    const seen = new Set();
    return pages.flatMap(p => p?.playlists?.items || []).map(slimPlaylist).filter(p => p && !seen.has(p.id) && seen.add(p.id));
  }

  // ——— Autorisation ———
  const origin = req => (req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http') + '://' + req.headers.host;
  const redirectUri = req => origin(req) + CALLBACK;
  async function status(req) {
    const c = await load();
    const scopes = String(c?.scopes || '').split(' ').filter(Boolean);
    return { configured: !!c?.clientId, linked: !!c?.refreshToken, clientId: c?.clientId ? c.clientId.slice(0, 6) + '…' : '', user: c?.refreshToken ? c.user || null : null, redirectUri: redirectUri(req), missingScopes: c?.refreshToken ? SCOPES.filter(s => !scopes.includes(s)) : [], error: c?.linkError || '' };
  }

  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const ch of req) { size += ch.length; if (size > 8192) throw err(413, 'Requête trop grande.'); chunks.push(ch); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw err(400, 'JSON invalide.'); }
  }
  const redirect = (res, location) => { res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); };

  async function handle(req, res, url, json) {
    try {
      if (url.pathname === CALLBACK) {
        if (req.method !== 'GET') return json(res, 405, { error: 'Méthode indisponible.' });
        const st = url.searchParams.get('state') || '', expires = pending.get(st);
        pending.delete(st);
        if (!expires || expires < now()) return redirect(res, '/?spotify=error&reason=state');
        if (url.searchParams.get('error')) return redirect(res, '/?spotify=error&reason=' + encodeURIComponent(url.searchParams.get('error').slice(0, 40)));
        const c = await load();
        if (!c?.clientId) return redirect(res, '/?spotify=error&reason=config');
        try {
          const j = await token({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirectUri(req) }, c);
          if (!j.refresh_token) throw err(502, 'Spotify n’a pas fourni de jeton de renouvellement.');
          await store({ clientId: c.clientId, clientSecret: c.clientSecret, refreshToken: j.refresh_token, scopes: j.scope || '', user: null });
          access = fresh(j);
          const me = await api('GET', '/me').catch(() => null);
          if (me) await store({ ...saved, user: { name: text(me.display_name || me.id, 100), id: text(me.id, 100) } });
          return redirect(res, '/?spotify=linked');
        } catch { return redirect(res, '/?spotify=error&reason=token'); }
      }
      const route = url.pathname.slice(PREFIX.length), m = req.method;
      if (route === 'status' && m === 'GET') return json(res, 200, await status(req));
      if (route === 'config' && m === 'PUT') {
        const b = await readBody(req), current = await load();
        const clientId = text(b.clientId, 64).trim() || current?.clientId || '', clientSecret = text(b.clientSecret, 64).trim();
        if (!HEX32.test(clientId) || !HEX32.test(clientSecret)) return json(res, 400, { error: 'Identifiant et secret : 32 caractères hexadécimaux chacun.' });
        await token({ grant_type: 'client_credentials' }, { clientId, clientSecret }); // vérifiés avant d'être gardés
        const c = current;
        // Même appli : le compte reste relié ; autre appli : il faudra le relier de nouveau.
        await store(c?.clientId === clientId ? { ...c, clientSecret } : { clientId, clientSecret, refreshToken: '', user: null });
        return json(res, 200, await status(req));
      }
      if (route === 'config' && m === 'DELETE') { await store(null); return json(res, 200, await status(req)); }
      if (route === 'link' && m === 'DELETE') { const c = await load(); if (c) await store({ clientId: c.clientId, clientSecret: c.clientSecret, refreshToken: '', user: null }); return json(res, 200, await status(req)); }
      if (route === 'authorize' && m === 'GET') {
        const c = await load();
        if (!c?.clientId) return redirect(res, '/?spotify=error&reason=config');
        const st = crypto.randomBytes(18).toString('base64url');
        for (const [k, t] of pending) if (t < now()) pending.delete(k);
        pending.set(st, now() + 10 * 60000);
        return redirect(res, AUTH + '/authorize?' + new URLSearchParams({ response_type: 'code', client_id: c.clientId, scope: SCOPES.join(' '), redirect_uri: redirectUri(req), state: st, show_dialog: 'true' }));
      }
      if (route === 'player' && m === 'GET') return json(res, 200, await getPlayer(url.searchParams.get('fresh') === '1'));
      if (route.startsWith('player/') && m === 'POST') { await command(route.slice(7), await readBody(req)); return json(res, 200, { ok: true }); }
      if (route === 'devices' && m === 'GET') return json(res, 200, { devices: await devices() });
      if (route === 'saved' && m === 'GET') return json(res, 200, { saved: await savedState(String(url.searchParams.get('ids') || '').split(',')) });
      if (route === 'saved' && m === 'POST') { const b = await readBody(req); await setSaved(String(b.id || ''), !!b.saved); return json(res, 200, { ok: true }); }
      if (route === 'playlists' && m === 'GET') return json(res, 200, { playlists: await playlists() });
      const tracks = route.match(/^playlists\/([A-Za-z0-9]{22})\/tracks$/);
      if (tracks && m === 'GET') return json(res, 200, { tracks: await playlistTracks(tracks[1]) });
      if (route === 'search' && m === 'GET') {
        const q = text(url.searchParams.get('q'), 100).trim();
        if (!q) return json(res, 400, { error: 'Recherche vide.' });
        return json(res, 200, { playlists: await search(q) });
      }
      return json(res, 404, { error: 'Route Spotify inconnue.' });
    } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code || '' }); }
  }
  // CO-134 · Pour l'assistant (serveur) : état, commandes et lecture d'une recherche libre (titre, artiste, album, playlist).
  async function find(q) {
    const j = await api('GET', '/search', { query: { q: String(q).slice(0, 200), type: 'track,artist,album,playlist', limit: 3, market: 'from_token' } });
    return {
      tracks: (j?.tracks?.items || []).map(slimTrack).filter(Boolean),
      artists: (j?.artists?.items || []).filter(a => ID.test(a?.id || '')).map(a => ({ uri: 'spotify:artist:' + a.id, title: text(a.name, 200) })),
      albums: (j?.albums?.items || []).filter(a => ID.test(a?.id || '')).map(a => ({ uri: 'spotify:album:' + a.id, title: text(a.name, 200), artist: (a.artists || []).map(x => x.name).join(', ').slice(0, 200) })),
      playlists: (j?.playlists?.items || []).map(slimPlaylist).filter(Boolean),
    };
  }
  async function linked() { const c = await load(); if (!c?.refreshToken) throw err(409, 'Spotify n’est pas relié à Cockpit : reliez votre compte dans Paramètres › Spotify.'); }
  const assistant = {
    async player() { await linked(); return getPlayer(true); },
    async devices() { await linked(); return devices(); },
    async find(q) { await linked(); return find(q); },
    async command(cmd, body = {}) { await linked(); return command(cmd, body); },
  };
  return { handle, assistant };
}

module.exports = { handles, createSpotify, slimPlayer, slimTrack, SCOPES, CALLBACK };
