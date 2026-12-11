// CO-102 : compte Spotify relié directement au navigateur (autorisation PKCE, aucun secret côté serveur).
// Sert au blind test : recherche de playlists, lecture de leurs titres et pilotage de la lecture sur un appareil Spotify Connect.
// Il faut une appli Spotify « personnelle » (developer.spotify.com) dont l'identifiant client est saisi une fois ici.

const AUTH = 'https://accounts.spotify.com', API = 'https://api.spotify.com/v1';
const SCOPES = 'playlist-read-private playlist-read-collaborative user-read-playback-state user-modify-playback-state';
const CLIENT_KEY = 'mb.spotify.clientId', TOKEN_KEY = 'mb.spotify.token', PENDING_KEY = 'mb.spotify.pkce';
import { REOPEN_KEY } from './trigger.js';

const store = globalThis.localStorage, session = globalThis.sessionStorage;
const read = (s, k) => { try { return JSON.parse(s.getItem(k)); } catch { return null; } };
const write = (s, k, v) => { try { v == null ? s.removeItem(k) : s.setItem(k, JSON.stringify(v)); } catch {} };

export const redirectUri = (origin = location.origin) => origin + '/spotify-callback.html';
export const clientId = () => read(store, CLIENT_KEY) || '';
export const connected = () => !!read(store, TOKEN_KEY)?.refresh;
export const validClientId = id => /^[0-9a-f]{32}$/i.test(String(id || '').trim());
export function disconnect() { write(store, TOKEN_KEY, null); }

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Part vers Spotify ; on revient sur spotify-callback.html, qui rouvre le blind test (`reopen` = lecteur HA éventuel).
export async function login(id, reopen = '') {
  id = String(id || '').trim();
  if (!validClientId(id)) throw new Error('Identifiant client Spotify invalide (32 caractères hexadécimaux).');
  if (!crypto?.subtle) throw new Error('La connexion Spotify demande une adresse HTTPS.');
  write(store, CLIENT_KEY, id);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64))), state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  write(session, PENDING_KEY, { verifier, state, back: location.pathname + location.search + location.hash });
  write(session, REOPEN_KEY, { entity: reopen || '' });
  location.assign(AUTH + '/authorize?' + new URLSearchParams({ response_type: 'code', client_id: id, scope: SCOPES, redirect_uri: redirectUri(), code_challenge_method: 'S256', code_challenge: challenge, state }));
}

async function tokenRequest(body) {
  const r = await fetch(AUTH + '/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Spotify : ' + (j.error_description || j.error || 'autorisation refusée (' + r.status + ')'));
  const old = read(store, TOKEN_KEY) || {};
  const token = { access: j.access_token, refresh: j.refresh_token || old.refresh, expires: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60000 };
  write(store, TOKEN_KEY, token);
  return token;
}

// Appelé par spotify-callback.html : échange le code contre les jetons puis renvoie vers la page d'origine.
export async function finishLogin(params = new URLSearchParams(location.search)) {
  const pending = read(session, PENDING_KEY); write(session, PENDING_KEY, null);
  if (params.get('error')) throw new Error(params.get('error') === 'access_denied' ? 'Connexion Spotify annulée.' : 'Spotify : ' + params.get('error'));
  if (!pending || params.get('state') !== pending.state) throw new Error('Réponse Spotify inattendue : relancez la connexion depuis le blind test.');
  await tokenRequest({ grant_type: 'authorization_code', code: params.get('code') || '', redirect_uri: redirectUri(), code_verifier: pending.verifier });
  return pending.back || '/';
}

let refreshing = null;
async function accessToken(force = false) {
  const t = read(store, TOKEN_KEY);
  if (!t?.refresh) throw Object.assign(new Error('Spotify n’est pas relié.'), { code: 'NOT_CONNECTED' });
  if (!force && t.access && Date.now() < t.expires) return t.access;
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }).finally(() => { refreshing = null; });
  try { return (await refreshing).access; }
  catch (e) { disconnect(); throw Object.assign(e, { code: 'NOT_CONNECTED' }); }
}

export async function api(path, { method = 'GET', body, query } = {}, retry = true) {
  const url = (path.startsWith('http') ? path : API + path) + (query ? '?' + new URLSearchParams(query) : '');
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await accessToken(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401 && retry) { await accessToken(true); return api(path, { method, body, query }, false); }
  if (r.status === 204 || r.status === 202) return null;
  const j = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(explain(r.status, j?.error?.reason, j?.error?.message)), { status: r.status, reason: j?.error?.reason });
  return j;
}
function explain(status, reason, message) {
  if (reason === 'NO_ACTIVE_DEVICE') return 'Aucun appareil Spotify actif : ouvrez Spotify sur un appareil puis choisissez-le.';
  if (reason === 'PREMIUM_REQUIRED') return 'La lecture à distance demande Spotify Premium.';
  if (status === 429) return 'Spotify demande de patienter un peu (trop de requêtes).';
  return 'Spotify : ' + (message || 'erreur ' + status);
}

// ——— Ce dont le blind test a besoin ———
const image = images => (images || []).slice().sort((a, b) => (a.width || 300) - (b.width || 300)).find(i => (i.width || 300) >= 64)?.url || images?.[0]?.url || '';
export const playlistSummary = p => p && ({ id: p.id, title: p.name || 'Playlist', owner: p.owner?.display_name || p.owner?.id || '', spotifyOwned: p.owner?.id === 'spotify', total: p.items?.total ?? p.tracks?.total ?? null, art: image(p.images) });

export async function myPlaylists() {
  const j = await api('/me/playlists', { query: { limit: 50 } });
  return (j?.items || []).filter(Boolean).map(playlistSummary);
}
export async function searchPlaylists(q) {
  const j = await api('/search', { query: { q, type: 'playlist', limit: 10 } });
  return (j?.playlists?.items || []).filter(Boolean).map(playlistSummary);
}
export async function playlist(id) { return playlistSummary(await api('/playlists/' + encodeURIComponent(id), { query: { fields: 'id,name,owner(id,display_name),images,items(total),tracks(total)' } })); }

// Titres jouables d'une playlist (200 au plus) : nom, artistes, pochette, durée — de quoi corriger sans attendre le lecteur.
export function toTrack(entry) {
  const t = entry?.item || entry?.track;
  if (!t || t.is_local || (t.type && t.type !== 'track') || !t.uri || !t.name) return null;
  return { uri: t.uri, id: t.id, durationMs: Number(t.duration_ms) || 0, answer: { title: t.name, artist: (t.artists || []).map(a => a.name).filter(Boolean).join(', '), album: t.album?.name || '', art: image(t.album?.images) } };
}
export async function playlistTracks(id, max = 200) {
  const out = [];
  let url = '/playlists/' + encodeURIComponent(id) + '/items', query = { limit: 50, offset: 0, additional_types: 'track' };
  while (url && out.length < max) {
    let j;
    try { j = await api(url, { query }); }
    catch (e) { if (e.status === 404 || e.status === 403) throw new Error('Spotify ne donne pas accès aux titres de cette playlist (les playlists éditées par Spotify ne sont pas lisibles par une appli personnelle). Choisissez une playlist créée par un utilisateur.'); throw e; }
    out.push(...(j?.items || []).map(toTrack).filter(Boolean));
    url = j?.next || null; query = undefined;
  }
  return out;
}
export async function devices() { return ((await api('/me/player/devices'))?.devices || []).filter(d => !d.is_restricted); }
export const play = (deviceId, uri, positionMs = 0) => api('/me/player/play', { method: 'PUT', query: deviceId ? { device_id: deviceId } : undefined, body: { uris: [uri], position_ms: Math.max(0, Math.round(positionMs)) } });
export const pause = deviceId => api('/me/player/pause', { method: 'PUT', query: deviceId ? { device_id: deviceId } : undefined }).catch(() => {});
