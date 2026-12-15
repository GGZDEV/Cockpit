'use strict';
// CO-115 : « Steam Cockpit » — bibliothèque de jeux, toutes sources confondues (Steam, Epic, GOG, Ubisoft, émulateurs,
// exécutables, jeux web…). Le serveur garde la bibliothèque (titres, visuels, lancement, temps de jeu) dans
// $COCKPIT_STATE_DIR/games.json ; les visuels envoyés sont rangés dans $COCKPIT_STATE_DIR/games/.
// Lancer un jeu installé est le rôle de l'application Windows (desktop-games.cjs) : la page lui transmet la fiche,
// et l'application décide seule de ce qu'elle accepte d'exécuter sur le PC.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PREFIX = '/api/games';
const handles = pathname => pathname === PREFIX || pathname.startsWith(PREFIX + '/');
const SOURCES = ['steam', 'epic', 'gog', 'ubisoft', 'ea', 'battlenet', 'xbox', 'itch', 'emulator', 'web', 'other'];
const LAUNCH_TYPES = ['uri', 'exe', 'web'];
const IMAGE_KINDS = ['cover', 'hero', 'logo'];
const IMAGE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const MAX_GAMES = 2000, MAX_IMAGE = 8 * 1024 * 1024, MAX_JSON = 2 * 1024 * 1024;
const MAX_SESSION = 7 * 24 * 3600 * 1000;

const text = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
// Les URI de lancement gardent leurs caractères (%3A…) ; seuls les contrôles et espaces de bord sont retirés.
const raw = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
const httpUrl = v => { const s = raw(v, 2000); if (!s) return ''; try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; } };
// Une URI de lanceur : un schéma (steam:, com.epicgames.launcher:…), jamais javascript:, data:, file: ni vbscript:.
const BLOCKED_SCHEMES = ['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ms-msdt', 'search-ms', 'search', 'ms-officecmd', 'ms-cxh', 'ms-cxh-full'];
function launchUri(v) {
  const s = raw(v, 2000), m = /^([a-z][a-z0-9+.-]{1,40}):/i.exec(s);
  if (!m || BLOCKED_SCHEMES.includes(m[1].toLowerCase()) || /^https?$/i.test(m[1])) return '';
  return s;
}
const isoDate = v => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
const steamImages = appid => /^\d{1,10}$/.test(appid) ? {
  cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900_2x.jpg`,
  hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero.jpg`,
  logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/logo.png`,
  header: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`,
} : null;

// Fiche de jeu nettoyée : tout ce qui vient du navigateur (ou d'un scan du PC) passe par ici.
function cleanLaunch(l) {
  if (!l || typeof l !== 'object') return { type: 'uri', target: '' };
  const type = LAUNCH_TYPES.includes(l.type) ? l.type : 'uri';
  if (type === 'web') return { type, target: httpUrl(l.target) };
  if (type === 'uri') return { type, target: launchUri(l.target) };
  // Chemin Windows absolu (C:\… ou \\serveur\…) : le PC vérifiera à nouveau avant d'exécuter.
  const target = raw(l.target, 1000), absolute = /^(?:[a-z]:[\\/]|\\\\[^\\])/i.test(target);
  return { type, target: absolute ? target : '', args: raw(l.args, 1000), cwd: /^(?:[a-z]:[\\/]|\\\\[^\\])/i.test(raw(l.cwd, 1000)) ? raw(l.cwd, 1000) : '' };
}
function cleanGame(input, previous = {}) {
  const g = { ...previous };
  const has = k => Object.prototype.hasOwnProperty.call(input, k);
  if (has('title')) g.title = text(input.title, 120);
  if (has('source')) g.source = SOURCES.includes(input.source) ? input.source : 'other';
  if (has('externalId')) g.externalId = text(input.externalId, 200);
  if (has('launch')) g.launch = cleanLaunch(input.launch);
  if (has('installDir')) g.installDir = /^(?:[a-z]:[\\/]|\\\\[^\\])/i.test(raw(input.installDir, 1000)) ? raw(input.installDir, 1000) : '';
  for (const k of IMAGE_KINDS) if (has(k)) {
    const v = raw(input[k], 2000);
    // « upload:… » ne se pose que par l'envoi d'un fichier (route images) ; vide = visuel par défaut.
    if (v.startsWith('upload:')) { if (previous[k] === v) g[k] = v; } else g[k] = httpUrl(v);
  }
  if (has('tags')) g.tags = [...new Set((Array.isArray(input.tags) ? input.tags : String(input.tags || '').split(',')).map(t => text(t, 40)).filter(Boolean))].slice(0, 20);
  if (has('notes')) g.notes = text(String(input.notes || '').replace(/\r?\n/g, '\u2028'), 4000).replace(/\u2028/g, '\n');
  if (has('favorite')) g.favorite = input.favorite === true;
  if (has('hidden')) g.hidden = input.hidden === true;
  if (has('developer')) g.developer = text(input.developer, 120);
  if (has('released')) g.released = text(input.released, 40);
  g.title ||= 'Jeu sans titre';
  g.source ||= 'other';
  g.launch ||= { type: 'uri', target: '' };
  g.tags ||= [];
  return g;
}
const keyOf = g => g.externalId ? g.source + ':' + g.externalId.toLowerCase() : '';

function createGames({ stateDir, now = () => Date.now() }) {
  const file = path.join(stateDir, 'games.json'), imageDir = path.join(stateDir, 'games');
  let cache = null;
  function load() {
    if (cache) return cache;
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); cache = { games: Array.isArray(d.games) ? d.games.filter(g => g && typeof g.id === 'string') : [] }; }
    catch { cache = { games: [] }; }
    return cache;
  }
  function save() {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 }); fs.renameSync(tmp, file);
  }
  const find = id => load().games.find(g => g.id === id);
  const stamp = () => new Date(now()).toISOString();
  // Vue envoyée au navigateur : visuels par défaut de Steam quand rien n'est choisi, URL des visuels envoyés.
  function view(g) {
    const steam = g.source === 'steam' ? steamImages(g.externalId) : null, out = { ...g, images: {} };
    for (const k of IMAGE_KINDS) {
      const v = g[k] || '';
      out.images[k] = v.startsWith('upload:') ? `${PREFIX}/${encodeURIComponent(g.id)}/image/${k}?v=${encodeURIComponent(v.slice(7, 19))}` : v || steam?.[k] || '';
    }
    if (steam) out.images.header = steam.header;
    return out;
  }
  function create(input) {
    const games = load().games;
    if (games.length >= MAX_GAMES) throw Object.assign(Error('Bibliothèque pleine (' + MAX_GAMES + ' jeux).'), { status: 400 });
    if (!text(input?.title, 120)) throw Object.assign(Error('Titre requis.'), { status: 400 });
    const g = cleanGame(input), key = keyOf(g);
    if (key && games.some(x => keyOf(x) === key)) throw Object.assign(Error('Ce jeu est déjà dans la bibliothèque.'), { status: 409 });
    Object.assign(g, { id: crypto.randomBytes(8).toString('hex'), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '' });
    games.push(g); save(); return g;
  }
  // Import d'un scan du PC : un jeu déjà présent (même source et identifiant) garde ses réglages ;
  // seuls le lancement et le dossier d'installation sont rafraîchis (le jeu a pu changer de disque).
  function importMany(list) {
    if (!Array.isArray(list)) throw Object.assign(Error('Liste attendue.'), { status: 400 });
    const games = load().games; let added = 0, updated = 0;
    for (const input of list.slice(0, 500)) {
      if (!input || typeof input !== 'object') continue;
      const g = cleanGame(input), key = keyOf(g);
      if (!text(input.title, 120)) continue;
      const existing = key && games.find(x => keyOf(x) === key);
      if (existing) {
        if (g.launch.target) existing.launch = g.launch;
        if (g.installDir) existing.installDir = g.installDir;
        updated++; continue;
      }
      if (games.length >= MAX_GAMES) break;
      games.push({ ...g, id: crypto.randomBytes(8).toString('hex'), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '' }); added++;
    }
    save(); return { added, updated };
  }
  function update(id, input) {
    const g = find(id); if (!g) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const next = cleanGame(input, g), key = keyOf(next);
    if (key && load().games.some(x => x !== g && keyOf(x) === key)) throw Object.assign(Error('Un autre jeu porte déjà cet identifiant.'), { status: 409 });
    Object.assign(g, next); save(); return g;
  }
  function remove(id) {
    const games = load().games, i = games.findIndex(g => g.id === id);
    if (i < 0) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const [g] = games.splice(i, 1); save();
    for (const k of IMAGE_KINDS) if (String(g[k] || '').startsWith('upload:')) fs.rmSync(path.join(imageDir, String(g[k]).slice(7)), { force: true });
  }
  // Session de jeu mesurée par l'application Windows (début/fin) ; une session sans durée connue compte comme lancement.
  function session(id, input) {
    const g = find(id); if (!g) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const start = Date.parse(input?.startedAt), end = Date.parse(input?.endedAt || input?.startedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > MAX_SESSION || end > now() + 60000) throw Object.assign(Error('Session invalide.'), { status: 400 });
    g.playtime = Math.max(0, Number(g.playtime) || 0) + Math.round((end - start) / 1000);
    g.sessions = (Number(g.sessions) || 0) + 1;
    if (!g.lastPlayed || Date.parse(g.lastPlayed) < end) g.lastPlayed = new Date(end).toISOString();
    save(); return g;
  }
  function saveImage(id, kind, type, data) {
    const g = find(id); if (!g) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    if (!IMAGE_KINDS.includes(kind)) throw Object.assign(Error('Visuel inconnu.'), { status: 400 });
    const ext = IMAGE_TYPES[type]; if (!ext) throw Object.assign(Error('Image PNG, JPEG, WebP ou GIF attendue.'), { status: 415 });
    if (!sniff(data, ext)) throw Object.assign(Error('Le fichier ne ressemble pas à une image ' + ext.slice(1).toUpperCase() + '.'), { status: 415 });
    fs.mkdirSync(imageDir, { recursive: true });
    const name = g.id + '-' + kind + '-' + crypto.randomBytes(6).toString('hex') + ext;
    fs.writeFileSync(path.join(imageDir, name), data, { mode: 0o600 });
    if (String(g[kind] || '').startsWith('upload:')) fs.rmSync(path.join(imageDir, String(g[kind]).slice(7)), { force: true });
    g[kind] = 'upload:' + name; save(); return g;
  }
  function imageFile(id, kind) {
    const g = find(id), v = String(g?.[kind] || '');
    if (!IMAGE_KINDS.includes(kind) || !v.startsWith('upload:') || !/^[\w-]+\.(png|jpg|webp|gif)$/.test(v.slice(7))) return null;
    return path.join(imageDir, v.slice(7));
  }

  async function body(req, max) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > max) throw Object.assign(Error('Contenu trop volumineux.'), { status: 413 }); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function jsonBody(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw Object.assign(Error('JSON attendu.'), { status: 415 });
    try { return JSON.parse((await body(req, MAX_JSON)).toString('utf8') || '{}'); } catch (e) { if (e.status) throw e; throw Object.assign(Error('JSON invalide.'), { status: 400 }); }
  }

  async function handle(req, res, url, json) {
    try {
      const parts = url.pathname.slice(PREFIX.length).split('/').filter(Boolean).map(decodeURIComponent), m = req.method;
      if (!parts.length) {
        if (m === 'GET') return json(res, 200, { games: load().games.map(view), sources: SOURCES });
        if (m === 'POST') return json(res, 201, { game: view(create(await jsonBody(req))) });
      } else if (parts[0] === 'import' && parts.length === 1 && m === 'POST') {
        const r = importMany((await jsonBody(req)).games);
        return json(res, 200, { ...r, games: load().games.map(view) });
      } else if (/^[a-f0-9]{16}$/.test(parts[0])) {
        const id = parts[0];
        if (parts.length === 1) {
          if (m === 'GET') { const g = find(id); return g ? json(res, 200, { game: view(g) }) : json(res, 404, { error: 'Jeu introuvable.' }); }
          if (m === 'PATCH') return json(res, 200, { game: view(update(id, await jsonBody(req))) });
          if (m === 'DELETE') { remove(id); return json(res, 200, { ok: true }); }
        } else if (parts[1] === 'session' && parts.length === 2 && m === 'POST') return json(res, 200, { game: view(session(id, await jsonBody(req))) });
        else if (parts[1] === 'image' && parts.length === 3) {
          if (m === 'PUT') {
            const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            return json(res, 200, { game: view(saveImage(id, parts[2], type, await body(req, MAX_IMAGE))) });
          }
          if (m === 'DELETE') { const g = find(id); if (g && IMAGE_KINDS.includes(parts[2])) { const f = imageFile(id, parts[2]); if (f) fs.rmSync(f, { force: true }); g[parts[2]] = ''; save(); } return g ? json(res, 200, { game: view(g) }) : json(res, 404, { error: 'Jeu introuvable.' }); }
          if (m === 'GET' || m === 'HEAD') {
            const f = imageFile(id, parts[2]); let data;
            try { data = f && await fs.promises.readFile(f); } catch {}
            if (!data) return json(res, 404, { error: 'Visuel introuvable.' });
            const type = Object.entries(IMAGE_TYPES).find(([, e]) => f.endsWith(e))[0];
            res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
            return res.end(m === 'HEAD' ? undefined : data);
          }
        }
      }
      return json(res, 405, { error: 'Opération indisponible.' });
    } catch (e) { return json(res, e.status || 500, { error: e.status ? e.message : 'Une erreur est survenue.' }); }
  }
  return { handle, list: () => load().games.map(view), create, update, remove, importMany, session, saveImage };
}
// Signatures des formats acceptés (on ne range pas un fichier quelconque sous une extension d'image).
function sniff(b, ext) {
  if (!b || b.length < 12) return false;
  if (ext === '.png') return b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG';
  if (ext === '.jpg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ext === '.gif') return b.toString('latin1', 0, 4) === 'GIF8';
  if (ext === '.webp') return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
  return false;
}
module.exports = { createGames, handles, cleanGame, cleanLaunch, launchUri, steamImages, SOURCES };
