'use strict';
// CO-115/116 : « Steam Cockpit » — bibliothèque de jeux, toutes sources confondues (Steam, Epic, GOG, Ubisoft, Riot,
// dossiers de jeux, émulateurs, exécutables, jeux web…). Le serveur garde la bibliothèque (titres, visuels, lancement,
// temps de jeu, état d'installation, note, statut) dans $COCKPIT_STATE_DIR/games.json ; les visuels envoyés sont rangés
// dans $COCKPIT_STATE_DIR/games/. Les fiches (visuels, description, avis, bandes-annonces) sont recoupées en arrière-plan
// avec Steam et Backloggd (games-meta.cjs). Lancer un jeu installé est le rôle de l'application Windows
// (desktop-games.cjs) : la page lui transmet la fiche, et l'application décide seule de ce qu'elle exécute sur le PC.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGamesMeta, bestMatch } = require('./games-meta.cjs');

const PREFIX = '/api/games';
const handles = pathname => pathname === PREFIX || pathname.startsWith(PREFIX + '/');
const SOURCES = ['steam', 'epic', 'gog', 'ubisoft', 'ea', 'battlenet', 'riot', 'xbox', 'amazon', 'itch', 'local', 'emulator', 'web', 'other'];
const LAUNCH_TYPES = ['uri', 'exe', 'web'];
const IMAGE_KINDS = ['cover', 'hero', 'logo'];
const IMAGE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const STATUSES = ['', 'backlog', 'playing', 'finished', 'completed', 'abandoned'];
// Qui a trouvé le jeu sur le PC : sert à savoir qu'un jeu a disparu (désinstallé) quand ce même scan réussit.
const DETECTORS = ['steam', 'epic', 'gog', 'ubisoft', 'riot', 'folder', 'gamebar', 'uninstall'];
const MAX_GAMES = 5000, MAX_IMAGE = 8 * 1024 * 1024, MAX_JSON = 4 * 1024 * 1024;
const MAX_SESSION = 7 * 24 * 3600 * 1000, DAY = 86400000;

const text = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
// Les URI de lancement gardent leurs caractères (%3A…) ; seuls les contrôles et espaces de bord sont retirés.
const raw = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
const httpUrl = v => { const s = raw(v, 2000); if (!s) return ''; try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; } };
const winPath = v => { const s = raw(v, 1000); return /^(?:[a-z]:[\\/]|\\\\[^\\])/i.test(s) ? s : ''; };
// Une URI de lanceur : un schéma (steam:, com.epicgames.launcher:…), jamais javascript:, data:, file: ni vbscript:.
const BLOCKED_SCHEMES = ['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ms-msdt', 'search-ms', 'search', 'ms-officecmd', 'ms-cxh', 'ms-cxh-full'];
function launchUri(v) {
  const s = raw(v, 2000), m = /^([a-z][a-z0-9+.-]{1,40}):/i.exec(s);
  if (!m || BLOCKED_SCHEMES.includes(m[1].toLowerCase()) || /^https?$/i.test(m[1])) return '';
  return s;
}
const cleanName = s => String(s || '').replace(/[™®©]/g, '').replace(/\s{2,}/g, ' ').trim();
const appId = v => /^\d{1,10}$/.test(String(v ?? '')) ? String(v) : '';
const steamImages = appid => /^\d{1,10}$/.test(appid) ? {
  cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900_2x.jpg`,
  hero: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_hero.jpg`,
  logo: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/logo.png`,
  header: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`,
} : null;
// Dossier comparable (casse et séparateurs Windows) ; « contient » seulement à partir de C:\Dossier\Jeu.
const normDir = d => String(d || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const CONTAINERS = new Set(['common', 'steamapps', 'program files', 'program files (x86)', 'games', 'jeux', 'epic games', 'gog games', 'riot games', 'ubisoft game launcher', 'apps', 'ea games', 'xboxgames']);
function sameDir(a, b) {
  const x = normDir(a), y = normDir(b); if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  const parts = short.split('\\');
  return parts.length >= 3 && !CONTAINERS.has(parts[parts.length - 1]) && long.startsWith(short + '\\');
}

// Fiche de jeu nettoyée : tout ce qui vient du navigateur (ou d'un scan du PC) passe par ici.
function cleanLaunch(l) {
  if (!l || typeof l !== 'object') return { type: 'uri', target: '' };
  const type = LAUNCH_TYPES.includes(l.type) ? l.type : 'uri';
  if (type === 'web') return { type, target: httpUrl(l.target) };
  if (type === 'uri') return { type, target: launchUri(l.target) };
  // Chemin Windows absolu (C:\… ou \\serveur\…) : le PC vérifiera à nouveau avant d'exécuter.
  return { type, target: winPath(l.target), args: raw(l.args, 1000), cwd: winPath(l.cwd) };
}
function cleanGame(input, previous = {}) {
  const g = { ...previous };
  const has = k => Object.prototype.hasOwnProperty.call(input, k);
  if (has('title')) { g.title = text(input.title, 120); if (previous.title !== undefined && g.title !== previous.title) delete g.autoTitle; }
  if (has('source')) g.source = SOURCES.includes(input.source) ? input.source : 'other';
  if (has('externalId')) g.externalId = text(input.externalId, 400);
  if (has('launch')) g.launch = cleanLaunch(input.launch);
  if (has('installDir')) g.installDir = winPath(input.installDir);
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
  // CO-116 : note personnelle (0 à 10, affichée en demi-étoiles), statut, état d'installation, fiche Steam associée.
  if (has('rating')) { const r = Math.round(Number(input.rating)); g.rating = Number.isFinite(r) ? Math.min(10, Math.max(0, r)) : 0; }
  if (has('status')) g.status = STATUSES.includes(input.status) ? input.status : '';
  if (has('installed')) {
    const was = previous.installed;
    if (input.installed === false) { g.installed = false; if (was !== false && was !== undefined) g.uninstalledAt ||= new Date().toISOString(); }
    else if (input.installed === true) { g.installed = true; delete g.uninstalledAt; }
  }
  if (has('steamAppId')) {
    const id = appId(input.steamAppId);
    g.steamAppId = id; g.metaMatch = id ? 'manual' : 'none'; delete g.matchedAt;
  }
  g.title ||= 'Jeu sans titre';
  g.source ||= 'other';
  g.launch ||= { type: 'uri', target: '' };
  g.tags ||= [];
  return g;
}
const keyOf = g => g.externalId ? g.source + ':' + String(g.externalId).toLowerCase() : '';
// Steam : l'identifiant du jeu ; autres sources : la fiche Steam associée par le nom (ou à la main).
const steamIdOf = g => g.steamAppId || (g.source === 'steam' ? appId(g.externalId) : '');
const legacyDetector = g => g.detectedBy || (['steam', 'epic', 'gog', 'ubisoft'].includes(g.source) ? g.source : '');
// Nom cherché sur Backloggd : celui de la fiche Steam quand elle existe (titre « propre »), sinon le titre.
const isInstalled = g => g.installed === true || (g.installed === undefined && !!(g.installDir || (g.launch?.type === 'exe' && g.launch.target)));

function createGames({ stateDir, now = () => Date.now(), fetch: fetchImpl, meta: metaService, env = process.env, auto = true, spacing } = {}) {
  const file = path.join(stateDir, 'games.json'), imageDir = path.join(stateDir, 'games');
  const meta = metaService || createGamesMeta({ stateDir, fetch: fetchImpl || globalThis.fetch, now, ...(spacing ? { spacing } : {}) });
  const httpFetch = fetchImpl || globalThis.fetch;
  let cache = null;
  function load() {
    if (cache) return cache;
    let d = {}; try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    cache = { games: Array.isArray(d.games) ? d.games.filter(g => g && typeof g.id === 'string') : [], settings: d.settings && typeof d.settings === 'object' ? d.settings : {}, ignored: Array.isArray(d.ignored) ? d.ignored.filter(k => typeof k === 'string') : [] };
    return cache;
  }
  function save() {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 }); fs.renameSync(tmp, file);
  }
  const find = id => load().games.find(g => g.id === id);
  const stamp = () => new Date(now()).toISOString();
  const newId = () => crypto.randomBytes(8).toString('hex');
  const blName = g => (steamIdOf(g) && meta.cached(steamIdOf(g))?.name) || g.title;
  const latest = (a, b) => (Date.parse(a) || 0) >= (Date.parse(b) || 0) ? a || '' : b || '';

  // Vue envoyée au navigateur. Visuels : choisis à la main > fiche Steam (adresses à jour) > Steam par défaut >
  // jaquette IGDB (Backloggd). Temps de jeu : le plus grand entre Cockpit et Steam (ils comptent les mêmes parties).
  function view(g, full = false) {
    const sid = steamIdOf(g), s = sid ? meta.cached(sid) : null, def = sid ? steamImages(sid) : null, bl = meta.backloggdCached(blName(g));
    const out = { ...g, images: {}, installedNow: isInstalled(g) };
    for (const k of IMAGE_KINDS) {
      const v = g[k] || '';
      out.images[k] = v.startsWith('upload:') ? `${PREFIX}/${encodeURIComponent(g.id)}/image/${k}?v=${encodeURIComponent(v.slice(7, 19))}`
        : v || (k === 'logo' ? (s?.logo ?? def?.logo) : s?.images?.[k] || def?.[k]) || (k === 'cover' && !sid ? bl?.cover : '') || '';
    }
    if (sid) out.images.header = s?.images?.header || def.header;
    out.playtime = Math.max(Number(g.playtime) || 0, Number(g.steamPlaytime) || 0);
    out.lastPlayed = latest(g.lastPlayed, g.steamLastPlayed);
    out.meta = s || bl ? {
      appid: sid || '', name: s?.name || bl?.name || '', short: s?.short || bl?.summary || '', developers: s?.developers || [], publishers: s?.publishers || [],
      released: s?.released || '', tags: s?.tags || [], genres: s?.details?.genres || [], reviews: s?.reviews || null, metacritic: s?.details?.metacritic || null,
      backloggd: bl ? { rating: bl.rating, count: bl.count, url: bl.url } : null, earlyAccess: !!s?.earlyAccess,
      ...(full ? { about: s?.details?.about || '', screenshots: s?.screenshots || [], trailers: s?.trailers || [], website: s?.details?.website || '', controller: s?.details?.controller || '', storeUrl: sid ? `https://store.steampowered.com/app/${sid}/` : '' } : {}),
    } : null;
    return out;
  }
  function create(input, extra = {}) {
    const games = load().games;
    if (games.length >= MAX_GAMES) throw Object.assign(Error('Bibliothèque pleine (' + MAX_GAMES + ' jeux).'), { status: 400 });
    if (!text(input?.title, 120)) throw Object.assign(Error('Titre requis.'), { status: 400 });
    const g = cleanGame(input), key = keyOf(g);
    if (key && games.some(x => keyOf(x) === key)) throw Object.assign(Error('Ce jeu est déjà dans la bibliothèque.'), { status: 409 });
    const sid = steamIdOf(g);
    if (sid && games.some(x => steamIdOf(x) === sid)) throw Object.assign(Error('Ce jeu est déjà dans la bibliothèque.'), { status: 409 });
    Object.assign(g, { id: newId(), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '' }, extra);
    // Ajouté à la main : il n'est plus « ignoré » par les scans.
    const d = load(); d.ignored = d.ignored.filter(k => k !== key && k !== 'dir:' + normDir(g.installDir));
    games.push(g); save(); kick(); return g;
  }
  function update(id, input) {
    const g = find(id); if (!g) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const next = cleanGame(input, g), key = keyOf(next);
    if (key && load().games.some(x => x !== g && keyOf(x) === key)) throw Object.assign(Error('Un autre jeu porte déjà cet identifiant.'), { status: 409 });
    for (const k of Object.keys(g)) if (!(k in next)) delete g[k];
    Object.assign(g, next); save(); kick(); return g;
  }
  // Retirer un jeu trouvé par le scan : il ne revient pas au scan suivant (liste « ignorés », réversible).
  function remove(id) {
    const d = load(), i = d.games.findIndex(g => g.id === id);
    if (i < 0) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const [g] = d.games.splice(i, 1);
    if (g.detectedBy || g.source === 'steam') { for (const k of [keyOf(g), g.installDir ? 'dir:' + normDir(g.installDir) : '']) if (k && !d.ignored.includes(k)) d.ignored.push(k); d.ignored = d.ignored.slice(-2000); }
    save();
    for (const k of IMAGE_KINDS) if (String(g[k] || '').startsWith('upload:')) fs.rmSync(path.join(imageDir, String(g[k]).slice(7)), { force: true });
  }
  const ignoredSet = () => new Set(load().ignored);
  const isIgnored = (g, ign = ignoredSet()) => (keyOf(g) && ign.has(keyOf(g))) || (g.installDir && ign.has('dir:' + normDir(g.installDir)));
  // Même jeu : même identifiant, ou même dossier — sauf deux jeux distincts d'un même lanceur dans un dossier commun
  // (League of Legends et Teamfight Tactics).
  const findSame = (games, g) => { const key = keyOf(g); return (key && games.find(x => keyOf(x) === key)) || (g.installDir && games.find(x => x.installDir && sameDir(x.installDir, g.installDir) && !(key && keyOf(x) && x.source === g.source && g.source !== 'local'))) || null; };

  // Import d'un scan du PC (CO-116) :
  // - un jeu déjà présent (même source et identifiant, ou même dossier) garde ses réglages ; lancement et dossier sont
  //   rafraîchis et il redevient « installé » ;
  // - un jeu absent d'un scan réussi de son détecteur passe « désinstallé » (sa fiche et son temps de jeu restent) ;
  // - les programmes douteux (liste de désinstallation de Windows) ne sont ajoutés que s'ils sont reconnus comme des jeux
  //   sur Steam ; les autres sont rendus comme suggestions ;
  // - le temps de jeu Steam (localconfig.vdf) est repris ; les jeux Steam joués mais absents du PC sont ajoutés.
  function importMany(payload) {
    const list = Array.isArray(payload) ? payload : payload?.games;
    if (!Array.isArray(list)) throw Object.assign(Error('Liste attendue.'), { status: 400 });
    const d = load(), games = d.games, ign = ignoredSet(), manual = payload?.manual === true;
    const scanned = new Set((Array.isArray(payload?.scanned) ? payload.scanned : []).filter(s => DETECTORS.includes(s)));
    const roots = (Array.isArray(payload?.roots) ? payload.roots : []).map(winPath).filter(Boolean).map(normDir);
    let added = 0, updated = 0, uninstalled = 0;
    const seen = new Set();
    for (const input of list.slice(0, 3000)) {
      if (!input || typeof input !== 'object' || !text(input.title, 120)) continue;
      const g = cleanGame(input), by = DETECTORS.includes(input.detectedBy) ? input.detectedBy : '';
      const existing = findSame(games, g);
      if (existing) {
        if (g.launch.target) existing.launch = g.launch;
        if (g.installDir) existing.installDir = g.installDir;
        if (existing.installed === false) delete existing.uninstalledAt;
        existing.installed = true;
        if (by && !existing.detectedBy) existing.detectedBy = by;
        seen.add(existing.id); updated++; continue;
      }
      if (!manual && isIgnored(g, ign)) continue;
      if (games.length >= MAX_GAMES) break;
      const fresh = { ...g, id: newId(), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '', installed: true, ...(by ? { detectedBy: by } : {}), ...(input.autoTitle === true ? { autoTitle: true } : {}) };
      games.push(fresh); seen.add(fresh.id); added++;
    }
    for (const g of games) {
      if (seen.has(g.id) || g.installed === false) continue;
      const by = legacyDetector(g); if (!by || !scanned.has(by)) continue;
      // Dossiers de jeux : seulement si le dossier racine a bien été parcouru (disque externe débranché…).
      if (by === 'folder' && !roots.some(r => normDir(g.installDir).startsWith(r + '\\'))) continue;
      g.installed = false; g.uninstalledAt = stamp(); uninstalled++;
    }
    // Temps de jeu Steam relevé sur le PC.
    const steam = payload?.steam;
    if (steam && typeof steam === 'object') {
      if (/^\d{17}$/.test(String(steam.steamId || ''))) d.settings.steamId = String(steam.steamId);
      for (const a of (Array.isArray(steam.apps) ? steam.apps : []).slice(0, 5000)) {
        const id = appId(a?.appid); if (!id) continue;
        const minutes = Math.max(0, Math.round(Number(a.minutes) || 0)), last = Number(a.lastPlayed) > 0 ? new Date(Number(a.lastPlayed) * 1000).toISOString() : '';
        const g = games.find(x => x.source === 'steam' && x.externalId === id);
        if (g) { if (minutes) g.steamPlaytime = minutes * 60; if (last) g.steamLastPlayed = last; }
        else if ((minutes || last) && !ign.has('steam:' + id)) pendingSteam.set(id, { minutes, last });
      }
    }
    const suggestions = [];
    for (const c of (Array.isArray(payload?.candidates) ? payload.candidates : []).slice(0, 500)) {
      if (!c || typeof c !== 'object' || !text(c.title, 120)) continue;
      const g = cleanGame(c); if (findSame(games, g) || isIgnored(g, ign)) continue;
      const cand = { ...g, detectedBy: DETECTORS.includes(c.detectedBy) ? c.detectedBy : 'uninstall', publisher: text(c.publisher, 120) };
      suggestions.push(cand); pendingCandidates.set(keyOf(cand) || 'dir:' + normDir(cand.installDir), cand);
    }
    save(); kick();
    return { added, updated, uninstalled, suggestions };
  }

  // Session de jeu mesurée par l'application Windows (début/fin) ; une session sans durée connue compte comme lancement.
  function session(id, input) {
    const g = find(id); if (!g) throw Object.assign(Error('Jeu introuvable.'), { status: 404 });
    const start = Date.parse(input?.startedAt), end = Date.parse(input?.endedAt || input?.startedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > MAX_SESSION || end > now() + 60000) throw Object.assign(Error('Session invalide.'), { status: 400 });
    g.playtime = Math.max(0, Number(g.playtime) || 0) + Math.round((end - start) / 1000);
    g.sessions = (Number(g.sessions) || 0) + 1;
    if (!g.lastPlayed || Date.parse(g.lastPlayed) < end) g.lastPlayed = new Date(end).toISOString();
    if (g.status === 'backlog' || !g.status) g.status = 'playing';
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

  // --- Réglages : dossiers de jeux du PC, compte Steam (clé Web API facultative, jamais renvoyée au navigateur) ------
  const steamKey = () => load().settings.steamApiKey || env.STEAM_API_KEY || '';
  function settingsView() {
    const s = load().settings;
    return { folders: Array.isArray(s.folders) ? s.folders : [], steamId: s.steamId || '', steamKey: !!steamKey(), steamKeyFromEnv: !s.steamApiKey && !!env.STEAM_API_KEY, autoScan: s.autoScan !== false, autoTrack: s.autoTrack !== false, steamSyncedAt: s.steamSyncedAt || '', ignored: load().ignored.length };
  }
  function updateSettings(input) {
    const d = load(), s = d.settings;
    if (Array.isArray(input.folders)) s.folders = [...new Set(input.folders.map(winPath).filter(Boolean).map(f => f.replace(/[\\/]+$/, '')))].slice(0, 20);
    if (typeof input.steamApiKey === 'string') { const k = input.steamApiKey.trim(); if (k && !/^[A-F0-9]{32}$/i.test(k)) throw Object.assign(Error('Clé Steam Web API invalide (32 caractères hexadécimaux).'), { status: 400 }); if (k) s.steamApiKey = k; else delete s.steamApiKey; }
    if (typeof input.steamId === 'string') { const id = input.steamId.trim(); if (id && !/^\d{17}$/.test(id)) throw Object.assign(Error('SteamID64 attendu (17 chiffres).'), { status: 400 }); s.steamId = id; }
    if (typeof input.autoScan === 'boolean') s.autoScan = input.autoScan;
    if (typeof input.autoTrack === 'boolean') s.autoTrack = input.autoTrack;
    if (input.clearIgnored === true) d.ignored = [];
    save(); return settingsView();
  }
  // Catalogue Steam complet (jeux possédés, même jamais installés) et temps de jeu : IPlayerService/GetOwnedGames.
  async function steamSync() {
    const key = steamKey(), sid = load().settings.steamId;
    if (!key) throw Object.assign(Error('Clé Steam Web API non configurée.'), { status: 400 });
    if (!/^\d{17}$/.test(sid || '')) throw Object.assign(Error('Compte Steam inconnu : lancez une détection depuis l’application Windows, ou indiquez votre SteamID64.'), { status: 400 });
    const res = await httpFetch(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${sid}&include_appinfo=1&include_played_free_games=1&format=json`, { signal: AbortSignal.timeout(20000) });
    if (res.status === 401 || res.status === 403) throw Object.assign(Error('Steam refuse la clé Web API.'), { status: 502 });
    if (!res.ok) throw Object.assign(Error('Steam ne répond pas (' + res.status + ').'), { status: 502 });
    const owned = (await res.json())?.response?.games;
    if (!Array.isArray(owned)) throw Object.assign(Error('Profil Steam privé : rendez « Détails du jeu » public dans la confidentialité du profil.'), { status: 502 });
    const d = load(), ign = ignoredSet(); let added = 0, updated = 0;
    for (const o of owned) {
      const id = appId(o?.appid); if (!id) continue;
      const minutes = Math.max(0, Number(o.playtime_forever) || 0), last = Number(o.rtime_last_played) > 0 ? new Date(o.rtime_last_played * 1000).toISOString() : '';
      const g = d.games.find(x => x.source === 'steam' && x.externalId === id);
      if (g) { g.steamPlaytime = minutes * 60; if (last) g.steamLastPlayed = last; g.owned = true; updated++; continue; }
      if (ign.has('steam:' + id) || d.games.length >= MAX_GAMES || !text(o.name, 120)) continue;
      d.games.push({ ...cleanGame({ title: o.name, source: 'steam', externalId: id, launch: { type: 'uri', target: 'steam://rungameid/' + id } }), id: newId(), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '', installed: false, owned: true, detectedBy: 'steam', steamPlaytime: minutes * 60, ...(last ? { steamLastPlayed: last } : {}) });
      added++;
    }
    d.settings.steamSyncedAt = stamp(); save(); kick();
    return { added, updated, owned: owned.length };
  }

  // --- Recoupement en arrière-plan ------------------------------------------------------------------------------
  // Une seule boucle : fiches Steam par lots, association par le nom des jeux hors Steam, jeux Steam joués à ajouter,
  // programmes douteux à confirmer, puis Backloggd. `pending` sert à la page pour se rafraîchir.
  const pendingSteam = new Map(), pendingCandidates = new Map();
  let pumping = null, again = false, pendingCount = 0;
  const kick = (force = false) => { if (!auto && !force) return Promise.resolve(); if (pumping) { again = true; return pumping; } pumping = pump().catch(() => {}).finally(() => { pumping = null; if (again) { again = false; kick(); } }); return pumping; };
  const changed = { yes: false };
  async function pump() {
    const d = load();
    // 1. Associer les jeux hors Steam par leur nom (nouvel essai au bout d'une semaine).
    const toMatch = d.games.filter(g => !steamIdOf(g) && g.metaMatch !== 'none' && g.metaMatch !== 'manual' && (!g.matchedAt || now() - Date.parse(g.matchedAt) > 7 * DAY) && !['web', 'emulator'].includes(g.source));
    // 2. Fiches Steam manquantes ou anciennes.
    const ids = [...new Set(d.games.map(steamIdOf).filter(Boolean))];
    pendingCount = toMatch.length + pendingSteam.size + pendingCandidates.size + ids.filter(id => !meta.cached(id)).length;
    await meta.items([...ids, ...pendingSteam.keys()]);
    for (const [id, p] of [...pendingSteam]) {
      pendingSteam.delete(id); const s = meta.cached(id);
      if (!s || s.type !== 0 || d.games.some(x => x.source === 'steam' && x.externalId === id) || d.games.length >= MAX_GAMES) continue;
      d.games.push({ ...cleanGame({ title: s.name, source: 'steam', externalId: id, launch: { type: 'uri', target: 'steam://rungameid/' + id } }), id: newId(), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '', installed: false, detectedBy: 'steam', ...(p.minutes ? { steamPlaytime: p.minutes * 60 } : {}), ...(p.last ? { steamLastPlayed: p.last } : {}) });
      changed.yes = true;
    }
    if (changed.yes) { save(); changed.yes = false; }
    for (const g of toMatch) {
      if (!find(g.id)) continue;
      try { const m = await matchSteam(g.title); g.matchedAt = stamp(); if (m) { g.steamAppId = m.appid; g.metaMatch = 'auto'; if (g.autoTitle && m.name) g.title = m.name; } }
      catch { continue; }
      pendingCount = Math.max(0, pendingCount - 1); save();
    }
    // 3. Programmes de la liste de désinstallation : ajoutés seulement si Steam les connaît comme jeux (nom identique).
    for (const [k, c] of [...pendingCandidates]) {
      pendingCandidates.delete(k); pendingCount = Math.max(0, pendingCount - 1);
      if (findSame(d.games, c) || isIgnored(c)) continue;
      let m = null; try { m = await matchSteam(c.title, { strict: true }); } catch {}
      if (!m || d.games.length >= MAX_GAMES) continue;
      const { publisher, ...g } = c;
      d.games.push({ ...g, id: newId(), addedAt: stamp(), playtime: 0, sessions: 0, lastPlayed: '', installed: true, steamAppId: m.appid, metaMatch: 'auto', matchedAt: stamp() });
      save();
    }
    pendingCount = 0;
    // 4. Note des joueurs sur Backloggd (et jaquette des jeux absents de Steam), lentement : la page n'attend pas.
    const needsBl = g => !g.blTriedAt || (now() - Date.parse(g.blTriedAt) > 7 * DAY && !meta.backloggdCached(blName(g)));
    for (const g of d.games.filter(needsBl).slice(0, 400)) {
      if (!find(g.id) || again) break;
      await meta.backloggd(blName(g)).catch(() => null);
      g.blTriedAt = stamp(); save();
    }
  }
  // Recherche Steam du titre : on ne garde qu'un jeu (pas un DLC, une bande-son ni un logiciel).
  async function matchSteam(title, { strict = false } = {}) {
    const results = await meta.search(title); if (!results.length) return null;
    const top = results.slice(0, 6), info = await meta.items(top.map(r => r.appid));
    const gamesOnly = top.filter(r => info[r.appid]?.type === 0).map(r => ({ ...r, name: info[r.appid].name || r.name }));
    const m = bestMatch(title, gamesOnly, { strict });
    if (m || strict) return m ? { ...m, name: cleanName(m.name) } : null;
    // Une extension (DLC) porte le nom cherché : on prend son jeu (« Dead Cells Return to Castlevania » → « Dead Cells »).
    const dlc = bestMatch(title, top.filter(r => info[r.appid]?.parent).map(r => ({ ...r, name: info[r.appid].name || r.name })));
    const parent = dlc && info[dlc.appid].parent, p = parent && (await meta.items([parent]))[parent];
    return p?.type === 0 ? { appid: parent, name: cleanName(p.name) } : null;
  }
  async function details(g) {
    const sid = steamIdOf(g), name = blName(g);
    const timeout = new Promise(r => { const t = setTimeout(r, 12000); t.unref?.(); });
    await Promise.race([Promise.all([sid ? meta.details(sid).catch(() => null) : null, meta.backloggd(name).catch(() => null)]), timeout]);
    return view(g, true);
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
  const listView = () => ({ games: load().games.map(g => view(g)), sources: SOURCES, settings: settingsView(), pending: pumping ? Math.max(pendingCount, again ? 1 : 0) : 0 });
  let started = false;

  async function handle(req, res, url, json) {
    try {
      if (!started) { started = true; kick(); }
      const parts = url.pathname.slice(PREFIX.length).split('/').filter(Boolean).map(decodeURIComponent), m = req.method;
      if (!parts.length) {
        if (m === 'GET') return json(res, 200, listView());
        if (m === 'POST') {
          const input = await jsonBody(req);
          return json(res, 201, { game: view(create(input, appId(input.steamAppId) ? { metaMatch: 'manual' } : {}), true) });
        }
      } else if (parts[0] === 'import' && parts.length === 1 && m === 'POST') {
        const r = importMany(await jsonBody(req));
        return json(res, 200, { ...r, ...listView() });
      } else if (parts[0] === 'search' && parts.length === 1 && m === 'GET') {
        const q = text(url.searchParams.get('q') || '', 80); if (q.length < 2) return json(res, 200, { results: [] });
        let results = [];
        try { results = await meta.search(q); } catch { return json(res, 502, { error: 'Le magasin Steam ne répond pas.' }); }
        const info = await meta.items(results.slice(0, 10).map(r => r.appid)).catch(() => ({}));
        const owned = new Map(load().games.map(g => [steamIdOf(g), g.id]).filter(([k]) => k));
        return json(res, 200, { results: results.slice(0, 10).filter(r => !info[r.appid] || info[r.appid].type === 0).map(r => {
          const s = info[r.appid]; return { appid: r.appid, name: s?.name || r.name, image: s?.images?.capsule || s?.images?.header || r.image, cover: s?.images?.cover || '', released: s?.released || '', developers: s?.developers || [], reviews: s?.reviews || null, type: s?.type ?? 0, inLibrary: owned.get(r.appid) || '' };
        }) });
      } else if (parts[0] === 'settings' && parts.length === 1) {
        if (m === 'GET') return json(res, 200, { settings: settingsView() });
        if (m === 'PUT') return json(res, 200, { settings: updateSettings(await jsonBody(req)) });
      } else if (parts[0] === 'steam' && parts[1] === 'sync' && parts.length === 2 && m === 'POST') {
        const r = await steamSync(); return json(res, 200, { ...r, ...listView() });
      } else if (parts[0] === 'refresh' && parts.length === 1 && m === 'POST') {
        for (const g of load().games) { if (g.metaMatch === 'auto' || !g.metaMatch) delete g.matchedAt; delete g.blTriedAt; }
        save(); kick(); return json(res, 200, listView());
      } else if (/^[a-f0-9]{16}$/.test(parts[0])) {
        const id = parts[0];
        if (parts.length === 1) {
          if (m === 'GET') { const g = find(id); return g ? json(res, 200, { game: view(g, true) }) : json(res, 404, { error: 'Jeu introuvable.' }); }
          if (m === 'PATCH') return json(res, 200, { game: view(update(id, await jsonBody(req)), true) });
          if (m === 'DELETE') { remove(id); return json(res, 200, { ok: true }); }
        } else if (parts[1] === 'session' && parts.length === 2 && m === 'POST') return json(res, 200, { game: view(session(id, await jsonBody(req))) });
        else if (parts[1] === 'details' && parts.length === 2 && m === 'GET') { const g = find(id); return g ? json(res, 200, { game: await details(g) }) : json(res, 404, { error: 'Jeu introuvable.' }); }
        else if (parts[1] === 'refresh' && parts.length === 2 && m === 'POST') {
          const g = find(id); if (!g) return json(res, 404, { error: 'Jeu introuvable.' });
          if (g.metaMatch !== 'manual' && g.source !== 'steam') { delete g.steamAppId; delete g.matchedAt; delete g.metaMatch; try { const mm = await matchSteam(g.title); g.matchedAt = stamp(); if (mm) { g.steamAppId = mm.appid; g.metaMatch = 'auto'; } } catch {} save(); }
          const sid = steamIdOf(g), before = sid && meta.seenAt?.(sid); if (sid) await meta.items([sid], { maxAge: 0 }).catch(() => {});
          // CO-163 : `stale`, le magasin n'a pas répondu et la fiche n'a pas bougé (elle s'annonçait « mise à jour »).
          return json(res, 200, { game: await details(g), ...(sid && meta.seenAt?.(sid) === before ? { stale: true } : {}) });
        }
        else if (parts[1] === 'image' && parts.length === 3) {
          if (m === 'PUT') {
            const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            return json(res, 200, { game: view(saveImage(id, parts[2], type, await body(req, MAX_IMAGE)), true) });
          }
          if (m === 'DELETE') { const g = find(id); if (g && IMAGE_KINDS.includes(parts[2])) { const f = imageFile(id, parts[2]); if (f) fs.rmSync(f, { force: true }); g[parts[2]] = ''; save(); } return g ? json(res, 200, { game: view(g, true) }) : json(res, 404, { error: 'Jeu introuvable.' }); }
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
  return { handle, list: () => load().games.map(g => view(g)), create, update, remove, importMany, session, saveImage, steamSync, updateSettings, idle: async () => { while (pumping) await pumping; }, kick };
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
module.exports = { createGames, handles, cleanGame, cleanLaunch, launchUri, steamImages, sameDir, SOURCES, STATUSES };
