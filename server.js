'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');
const { createProjects } = require('./projects.cjs');
const { createRss } = require('./rss.cjs');
const webSession = require('./web-session.cjs');
const SERVER_MODE = process.env.COCKPIT_SERVER_MODE === '1';
const ROOT = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.excalidraw': 'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.woff2':'font/woff2' };
const READS = new Set(['/api/articles', '/api/feeds', '/api/categories', '/api/boards', '/api/todos', '/api/calendar', '/api/system/metrics', '/api/spotify/now-playing', '/api/spotify/status', '/api/agents/', '/api/ai-usage']);
const ROUTES = {
 GET:[/^\/api\/articles\/[a-f0-9]{20}\/content$/,/^\/api\/(feed-suggestions|feedly\/status|spotify\/(status|now-playing|devices|saved|history|lyrics)|weather(?:\/search)?|ai\/(status|clusters)|ai-usage(?:\/config)?|agents\/(?:events|inbox|connections\/[^/]+\/(?:agents|contacts\/[^/]+)|conversations\/[^/]+(?:\/models)?))$/],
 POST:[/^\/api\/(?:feeds(?:\/opml)?|feedly\/(?:connect|sync)|articles\/refresh|categories|boards(?:\/[^/]+\/items)?|todos|calendar\/(?:events|subscriptions)|spotify\/(?:authorize|seek|volume|transfer|saved|command\/(?:play|pause|next|previous))|ai\/(?:config|compat\/probe|cache\/clear|summaries)|ai-usage\/(?:config|discover)|agents\/(?:connections|connections\/[^/]+\/(?:test|contacts\/[^/]+\/(?:profile|read))|conversations|conversations\/[^/]+\/(?:messages|read)|threads\/open|inbox\/(?:sync|read-all|[^/]+\/read)))$/],
 PATCH:[/^\/api\/(?:feeds|categories\/[^/]+|todos\/[^/]+|boards\/[^/]+\/items\/[^/]+)$/],
 DELETE:[/^\/api\/(?:feeds|feedly|spotify|ai|categories\/[^/]+|boards\/[^/]+(?:\/items\/[^/]+)?|todos(?:\/[^/]+)?|calendar\/(?:events|subscriptions)\/[^/]+|agents\/(?:connections|conversations)\/[^/]+)$/]
};
function allowed(method, pathname) {
  return method === 'GET' && READS.has(pathname) || !!ROUTES[method]?.some(pattern=>pattern.test(pathname));
}

const splitHosts = value => String(value || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
function trusted(req, publicFile = false, { serverMode = SERVER_MODE, allowedHosts = splitHosts(process.env.COCKPIT_ALLOWED_HOSTS) } = {}) {
  try {
    const host = new URL('http://' + req.headers.host);
    const hostname = host.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const hostAllowed = ['localhost', '127.0.0.1', '::1'].includes(hostname) || (serverMode && (allowedHosts.includes('*') || allowedHosts.includes(hostname)));
    // TLS terminates at the reverse proxy; retain the exact Host/Origin match.
    const protocol = serverMode && req.headers['x-forwarded-proto'] === 'https' ? 'https:' : 'http:';
    const expectedOrigin = new URL(protocol + '//' + req.headers.host).origin;
    return hostAllowed &&
      (publicFile || (!req.headers.origin || req.headers.origin === expectedOrigin) && req.headers['sec-fetch-site'] !== 'cross-site');
  } catch { return false; }
}
let cachedOrigin = null, discoveredAt = 0, discovery;
async function discoverFeedMe() {
  if (Date.now() - discoveredAt < (cachedOrigin ? 10000 : 1000)) return cachedOrigin;
  if (discovery) return discovery;
  discovery = (async () => {
    const origins = Array.from({ length: 6 }, (_, i) => `http://127.0.0.1:${3777 + i}`);
    const matches = await Promise.all(origins.map(async origin => {
      try {
        const r = await fetch(origin + '/api/browser/status', { signal: AbortSignal.timeout(1500), redirect: 'error' });
        const j = await r.json(); return r.ok && j.app === 'feedme' && j.browserPanel === 1;
      } catch { return false; }
    }));
    cachedOrigin = origins.find((_, i) => matches[i]) || null; discoveredAt = Date.now(); return cachedOrigin;
  })();
  try { return await discovery; } finally { discovery = null; }
}
const acceptsGzip = req => /\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(req?.headers?.['accept-encoding'] || '');
// CO-147 : les grosses réponses JSON (état des Projets, veille, jeux) partent compressées, hors du fil principal.
function json(res, status, value) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body = JSON.stringify(value);
  if (body === undefined || body.length < 4096 || !acceptsGzip(res.req)) { res.writeHead(status, headers); res.end(body); return; }
  zlib.gzip(body, { level: 4 }, (error, packed) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, error ? headers : { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }); res.end(error ? body : packed);
  });
}
// CO-147 : fichiers de public/ gardés en mémoire (empreinte et version compressée) tant qu'ils ne changent pas sur le disque.
// « no-cache » + ETag : le navigateur redemande, mais ne retélécharge (304) que ce qui a changé ; une mise à jour reste immédiate.
const staticCache = new Map(), COMPRESSIBLE = new Set(['.html', '.css', '.js', '.svg', '.json', '.excalidraw']);
async function staticFile(file) {
  const stat = await fs.promises.stat(file); if (!stat.isFile()) throw new Error('Fichier introuvable.');
  const stamp = stat.mtimeMs + ':' + stat.size, known = staticCache.get(file);
  if (known?.stamp === stamp) return known;
  const data = await fs.promises.readFile(file), entry = { stamp, data, gzip: null, etag: 'W/"' + crypto.createHash('sha1').update(data).digest('base64url') + '"' };
  if (COMPRESSIBLE.has(path.extname(file)) && data.length > 1024) entry.gzip = await new Promise(resolve => zlib.gzip(data, { level: 9 }, (error, out) => resolve(error ? null : out)));
  staticCache.set(file, entry); return entry;
}
let sharedProjects;
let sharedRss;
const rssService = () => sharedRss ||= createRss({ log: message => console.error(message) });
// CO-147 : agents hors du service quand Cockpit est géré par systemd (INVOCATION_ID) ; COCKPIT_DETACHED_AGENTS=0 revient à l'ancien mode.
const DETACH_AGENTS = SERVER_MODE && process.platform === 'linux' && !!process.env.INVOCATION_ID && process.env.COCKPIT_DETACHED_AGENTS !== '0';
const projectsService = () => sharedProjects ||= createProjects({ detachAgents: DETACH_AGENTS, engineSettings: require('./engine-settings.cjs').createEngineSettings({ stateDir: webSession.defaultStateDir() }), discover: SERVER_MODE ? async () => null : discoverFeedMe, log: message => console.error(message) });
const secretFile = name => {
  const file = process.env[name];
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (error) { throw new Error(name + ' est illisible : ' + error.message); }
};
// Ancien emplacement (data/ du clone) : copié une fois dans le dossier d'état, sans être supprimé ni lu ailleurs.
async function migrateHaSession(file, legacy) {
  if (!legacy) return;
  try { await fs.promises.access(file); return; } catch {}
  let saved; try { saved = await fs.promises.readFile(legacy); } catch { return; }
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(file, saved, { flag: 'wx', mode: 0o600 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
}
// Connexion Home Assistant mémorisée par ce serveur : un seul jeton pour tous les appareils et toutes les republications
// (en mode serveur, le site entier est protégé par le mot de passe ; sinon il n'écoute que sur ce PC).
async function haSession(req, res, file, legacy) {
  if (req.method !== 'DELETE') await migrateHaSession(file, legacy);
  if (req.method === 'GET') {
    try { const saved = JSON.parse(await fs.promises.readFile(file, 'utf8')); return json(res, 200, { url: String(saved.url || ''), token: String(saved.token || '') }); }
    catch { return json(res, 200, { url: '', token: '' }); }
  }
  // Déconnecter efface aussi l'ancien emplacement, sinon la migration le ferait revenir.
  if (req.method === 'DELETE') { await Promise.all([file, legacy].filter(Boolean).map(f => fs.promises.rm(f, { force: true }))); return json(res, 200, { ok: true }); }
  if (req.method !== 'PUT') return json(res, 405, { error: 'Méthode indisponible.' });
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 16384) return json(res, 413, { error: 'Requête trop longue.' }); chunks.push(chunk); }
  let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'Requête invalide.' }); }
  let url; try { url = new URL(String(body?.url || '')); } catch { return json(res, 400, { error: 'Adresse Home Assistant invalide.' }); }
  const token = String(body?.token || '');
  if (!/^https?:$/.test(url.protocol) || !/^[\w.-]{20,4000}$/.test(token)) return json(res, 400, { error: 'Adresse ou jeton Home Assistant invalide.' });
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(file + '.tmp', JSON.stringify({ url: url.origin, token }), { mode: 0o600 });
  await fs.promises.chmod(file + '.tmp', 0o600); await fs.promises.rename(file + '.tmp', file);
  return json(res, 200, { ok: true });
}
const PWA_PUBLIC = new Set(['/manifest.json', '/brand/apple-touch-icon.png', '/brand/icon-192.png', '/brand/icon-512.png']);
// Navigation de page (Sec-Fetch-Mode, ou Accept HTML des navigateurs qui n'envoient pas Sec-Fetch-*).
const isNavigation = req => (req.method === 'GET' || req.method === 'HEAD') && (req.headers['sec-fetch-mode'] ? req.headers['sec-fetch-mode'] === 'navigate' : /text\/html/.test(req.headers.accept || ''));
const fromBrowser = req => Object.keys(req.headers).some(name => name.startsWith('sec-fetch-'));
const redirect = (res, location, cookie) => { res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(); };
// Mot de passe web : cookie de session pour les navigateurs, Basic toujours accepté (curl, scripts, appareils déjà configurés).
function authorize(req, res, session, secure) {
  const ip = webSession.clientAddress(req);
  if (req.headers.authorization) {
    if (session.checkBasic(req.headers.authorization) && !session.basicLimiter.blocked(ip)) {
      session.basicLimiter.succeed(ip);
      if (isNavigation(req)) res.setHeader('Set-Cookie', session.issue(secure)); // migration transparente vers le cookie
      return true;
    }
    session.basicLimiter.fail(ip);
  }
  if (/(?:^|;)\s*cockpit_session=/.test(req.headers.cookie || '')) {
    const state = session.verify(req.headers.cookie);
    if (state.ok) { if (state.renew) res.setHeader('Set-Cookie', session.issue(secure)); return true; }
  }
  // Pas de WWW-Authenticate pour un navigateur : la fenêtre native ne se mémorise pas sur téléphone.
  if (isNavigation(req)) { res.writeHead(401, webSession.PAGE_HEADERS); res.end(req.method === 'HEAD' ? undefined : webSession.loginPage({ next: req.url })); }
  else if (fromBrowser(req)) { res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Cockpit-Login': '1' }); res.end(JSON.stringify({ error: 'Connexion requise.' })); }
  else { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Cockpit", charset="UTF-8"', 'Cache-Control': 'no-store' }); res.end('Authentification requise.'); }
  return false;
}
async function account(req, res, url, session, secure, origin) {
  if (req.method !== 'POST') return redirect(res, '/');
  if (!trusted(req, false, origin)) return json(res, 403, { error: 'Hôte ou origine refusé.' });
  if (url.pathname === '/logout') return redirect(res, '/', session.clear(secure));
  const page = (status, error, next) => { res.writeHead(status, webSession.PAGE_HEADERS); res.end(webSession.loginPage({ next, error })); };
  if (!/^application\/x-www-form-urlencoded\b/.test(req.headers['content-type'] || '')) return page(415, 'Formulaire invalide.');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 8192) return page(413, 'Formulaire trop long.'); chunks.push(chunk); }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8')), next = webSession.safeNext(form.get('next')), ip = webSession.clientAddress(req);
  if (session.limiter.blocked(ip)) return page(429, 'Trop de tentatives. Réessayez dans quelques minutes.', next);
  if (!session.checkPassword(form.get('password') || '')) { session.limiter.fail(ip); return page(401, 'Mot de passe incorrect.', next); }
  session.limiter.succeed(ip);
  return redirect(res, next, session.issue(secure));
}
function createServer({ projects, rss, agents, serverMode = SERVER_MODE, allowedHosts = splitHosts(process.env.COCKPIT_ALLOWED_HOSTS), webPassword = process.env.COCKPIT_WEB_PASSWORD || secretFile('COCKPIT_WEB_PASSWORD_FILE'), stateDir = webSession.defaultStateDir(), haSessionFile, legacyHaSessionFile, gamesOptions } = {}) {
  if (serverMode && !webPassword) throw new Error('COCKPIT_WEB_PASSWORD_FILE est obligatoire en mode serveur.');
  // Jeton HA et secret de session dans le dossier d'état (hors du clone, qui est remplacé à chaque déploiement).
  if (!haSessionFile) { haSessionFile = path.join(stateDir, 'ha-session.json'); legacyHaSessionFile ??= path.join(__dirname, 'data', 'ha-session.json'); }
  const session = serverMode && webPassword ? webSession.createWebSession({ stateDir, password: webPassword }) : null;
  const iptv = require('./iptv.cjs').createIptv({ stateDir }); // CO-72 : TV en direct
  const spotify = require('./spotify.cjs').createSpotify({ stateDir }); // CO-102 : Spotify intégré à Cockpit
  const windowsApp = require('./windows-app.cjs').createWindowsApp({ stateDir }); // CO-114 : exe Windows
  const games = require('./games.cjs').createGames({ stateDir, ...gamesOptions }); // CO-115/116 : bibliothèque de jeux
  let upcoming = null; // CO-127 : module « À venir » (Sonarr + Seerr), créé au premier besoin
  let proxmox = null; // CO-128 : tuile « Serveur Proxmox » (API Proxmox en lecture seule), créée au premier besoin
  let sitePreview = null; // CO-156 : aperçu des sites du module Marque-page
  let uiOverrides = null; // CO-141 : réglages d’interface de la Règle
  // CO-127 : Paramètres › Médias (adresses et clés Sonarr / Seerr, dans le dossier d'état), partagés par « À venir » et « À traiter ».
  const engineSettings = require('./engine-settings.cjs').createEngineSettings({ stateDir });
  const media = require('./media-settings.cjs').createMediaSettings({ stateDir, onChange: () => { upcoming?.invalidate(); inbox?.invalidate(); } });
  let inbox = null; // CO-126 : file « À traiter » (module du tableau de bord), créée au premier besoin
  const inboxService = () => inbox ||= require('./inbox.cjs').createInbox({ projects: projects || projectsService(), media, stateDir, haSessionFile, onCollect: data => notifications?.observeInbox(data) });
  // CO-147 : une seule façon de créer ces modules, quel que soit le premier à les demander (tuile ou assistant).
  const upcomingService = () => upcoming ||= require('./upcoming.cjs').createUpcoming({ media });
  const proxmoxService = () => proxmox ||= require('./proxmox.cjs').createProxmox({ stateDir, onChange: () => inbox?.invalidate?.() });
  // CO-135 : centre de notifications (journal persistant, sans IA) ; observation continue lancée par startNotifications().
  let notifications = null;
  const notificationsService = () => notifications ||= require('./notifications.cjs').createNotifications({ stateDir, projects: () => projects || sharedProjects || null, inbox: inboxService, log: message => console.error(message) });
  // CO-120 : agents OpenClaw servis par Cockpit lui-même (mode serveur, ou COCKPIT_AGENTS=native en local),
  // au lieu de la passerelle FeedMe du PC. Créé au premier besoin, données dans <stateDir>/agents.
  const nativeAgents = agents !== undefined ? !!agents : serverMode || process.env.COCKPIT_AGENTS === 'native';
  let agentsInstance = agents || null;
  const agentsService = () => nativeAgents ? agentsInstance ||= require('./agents/index.cjs').createAgentsService({ dataDir: path.join(stateDir, 'agents') }) : null;
  // CO-134 : modules que l'assistant consulte ou commande côté serveur (créés au premier besoin, comme pour leurs routes).
  const assistantServices = {
    spotify: () => spotify,
    inbox: () => inboxService(), upcoming: () => upcomingService(), proxmox: () => proxmoxService(),
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const secure = serverMode && req.headers['x-forwarded-proto'] === 'https';
      // iOS fetches the manifest and home screen icons without credentials.
      // Cadre d’une application hébergée : session ouverte par un jeton à usage unique émis par Cockpit.
      if (session && url.pathname === require('./hosted-apps.cjs').HANDOFF_PATH && require('./hosted-apps.cjs').matches(req) && trusted(req, true, { serverMode, allowedHosts })) {
        if (req.method === 'GET' && require('./hosted-apps.cjs').redeemHandoff(url.searchParams.get('t'), new URL('http://' + req.headers.host).hostname)) return redirect(res, '/', session.issue(secure));
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('Lien expiré : recharger la page dans Cockpit.');
      }
      if (session && !PWA_PUBLIC.has(url.pathname)) {
        if (url.pathname === '/login' || url.pathname === '/logout') return await account(req, res, url, session, secure, { serverMode, allowedHosts });
        if (!authorize(req, res, session, secure)) return;
      }
      // The extension may frame public assets; API requests must originate inside our app.
      if (!trusted(req, !url.pathname.startsWith('/api/'), { serverMode, allowedHosts })) return json(res, 403, { error: 'Hôte ou origine refusé.' });
      const hostedApp = serverMode && require('./hosted-apps.cjs').matches(req);
      if (hostedApp && !url.pathname.startsWith('/brand/') && url.pathname !== '/hosted-auth.js') return require('./hosted-apps.cjs').proxy(req, res, url, hostedApp);
      // OpenRadio et Excalidraw s’affichent dans Cockpit (cadre vers leur hôte auto-hébergé). Tant qu’il n’est pas configuré : site public pour OpenRadio, message pour Excalidraw.
      const framed = require('./hosted-apps.cjs').framedPage(url.pathname);
      if (framed) {
        const appHost = serverMode && process.env[framed.host];
        if (!appHost && !framed.fallback) { res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('<!doctype html><meta charset="utf-8"><title>Excalidraw</title><p style="font:14px system-ui;padding:16px">Excalidraw auto-hébergé n’est pas encore configuré sur ce Cockpit.</p>'); }
        if (framed.page && !appHost) { res.writeHead(302, { Location: framed.fallback, 'Cache-Control': 'no-store' }); return res.end(); }
        if (framed.frame) { res.writeHead(302, { Location: appHost ? require('./hosted-apps.cjs').issueHandoff(appHost) : framed.fallback, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); return res.end(); }
      }
      // CO-50 : lecteur radio du tableau de bord, adossé à l’OpenRadio auto-hébergé (avant le proxy God's Eye qui prend /api/*).
      if (require('./openradio.cjs').handles(url.pathname)) return await require('./openradio.cjs').handle(req, res, url, json);
      if (require('./youtube.cjs').handles(url.pathname)) return await require('./youtube.cjs').handle(req, res, url, json); // CO-157
      if (require('./iptv.cjs').handles(url.pathname)) return await iptv.handle(req, res, url, json);
      if (require('./spotify.cjs').handles(url.pathname)) return await spotify.handle(req, res, url, json);
      if (require('./windows-app.cjs').handles(url.pathname)) return await windowsApp.handle(req, res, url, json);
      if (require('./games.cjs').handles(url.pathname)) return await games.handle(req, res, url, json);
      if (url.pathname === '/server-config.js') { res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end('globalThis.COCKPIT_SERVER_MODE=' + JSON.stringify(serverMode) + ';'); }
      if (url.pathname === '/api/status') return json(res, 200, { app: 'metaboard', serverMode, rss: true, agents: nativeAgents, feedme: serverMode ? false : !!await discoverFeedMe(), haSuggestedUrl: serverMode ? '' : 'http://192.168.1.251:8123' });
      // CO-125 : images du module Image, stockées hors dépôt et servies par Cockpit.
      if (url.pathname === '/api/module-image' && req.method === 'POST') {
        const types = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
        const ext = types[String(req.headers['content-type'] || '').split(';')[0].trim()];
        if (!ext) return json(res, 415, { error: 'Format d’image non pris en charge (PNG, JPEG, WebP ou GIF).' });
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 8 * 1024 * 1024) return json(res, 413, { error: 'Image trop lourde : 8 Mo au maximum.' }); chunks.push(chunk); }
        const data = Buffer.concat(chunks);
        if (!data.length) return json(res, 400, { error: 'Le fichier est vide.' });
        const id = crypto.randomUUID() + '.' + ext;
        const folder = path.join(stateDir, 'module-images');
        await fs.promises.mkdir(folder, { recursive: true });
        await fs.promises.writeFile(path.join(folder, id.replace(/[^\w.-]/g, '')), data);
        return json(res, 201, { url: '/api/module-image/' + id });
      }
      if (url.pathname.startsWith('/api/module-image/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const id = url.pathname.slice('/api/module-image/'.length);
        if (!/^[a-f0-9-]{36}\.(png|jpg|webp|gif)$/i.test(id)) return json(res, 404, { error: 'Image introuvable.' });
        try {
          const data = await fs.promises.readFile(path.join(stateDir, 'module-images', id));
          res.writeHead(200, { 'Content-Type': TYPES[path.extname(id)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
          return res.end(req.method === 'HEAD' ? undefined : data);
        } catch { return json(res, 404, { error: 'Image introuvable.' }); }
      }
      if (url.pathname === '/api/ha-session') return await haSession(req, res, haSessionFile, legacyHaSessionFile);
      if (require('./media-settings.cjs').handles(url.pathname)) return await media.handle(req, res, url, json);
      // CO-142 : Paramètres › Moteurs (moteur par défaut des projets, exécutables, jeton Claude, CODEX_HOME).
      if (require('./engine-settings.cjs').handles(url.pathname)) return await engineSettings.handle(req, res, url, json);
      // CO-141 : réglages d'interface de la Règle (marges, tailles, décalages), communs à tous les appareils.
      if (require('./ui-overrides.cjs').handles(url.pathname)) return await (uiOverrides ||= require('./ui-overrides.cjs').createUiOverrides({ stateDir })).handle(req, res, url, json);
      if (require('./site-preview.cjs').handles(url.pathname)) return await (sitePreview ||= require('./site-preview.cjs').createSitePreview()).handle(req, res, url, json, { secure });
      if (require('./upcoming.cjs').handles(url.pathname)) return await upcomingService().handle(req, res, url, json);
      if (require('./proxmox.cjs').handles(url.pathname)) return await proxmoxService().handle(req, res, url, json);
      if (require('./inbox.cjs').handles(url.pathname)) return await inboxService().handle(req, res, url, json);
      if (require('./notifications.cjs').handles(url.pathname)) return await notificationsService().handle(req, res, url, json);
      // CO-56 : assistant écrit et vocal (jeton éphémère Gemini, outils Projets).
      if (require('./voice.cjs').handles(url.pathname)) return await require('./voice.cjs').handle(req, res, url, json, { projects: projects || projectsService(), stateDir, services: assistantServices });
      if (url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/')) {
        const service = projects || projectsService();
        if (!service.allowedRoute(req.method, url.pathname)) return json(res, 405, { error: 'Opération indisponible.' });
        return service.handle(req, res, url, json);
      }
      if (url.pathname.startsWith('/api/feedme/')) {
        const targetPath = '/api/' + url.pathname.slice('/api/feedme/'.length);
        if (!allowed(req.method, targetPath)) return json(res, 405, { error: 'Cette opération n’est pas proposée par Cockpit.' });
        // La veille est servie par Cockpit lui-même : elle ne dépend plus de l'application PC.
        const feeds = rss || rssService();
        if (feeds.handles(req.method, targetPath)) return feeds.handle(req, res, targetPath, json);
        const native = agentsService();
        if (native?.handles(req.method, targetPath)) return await native.handle(req, res, targetPath);
        if (native && /^\/api\/(agents|ai-usage)(\/|$)/.test(targetPath)) return json(res, 404, { error: 'Route agents inconnue.' });
        const origin = await discoverFeedMe();
        if (!origin) return json(res, 503, { error: 'Ouvrez Cockpit sur ce PC pour accéder à ses données.' });
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), targetPath.endsWith('/messages') || targetPath === '/api/agents/events' ? 900000 : 60000);
        res.on('close', () => { clearTimeout(timer); abort.abort(); });
        let body;
        if (['POST','PATCH','DELETE'].includes(req.method)) {
          const chunks = []; let size = 0;
          for await (const chunk of req) { size += chunk.length; if (size > (targetPath.endsWith('/messages') ? 36 * 1024 * 1024 : targetPath === '/api/feeds/opml' ? 5 * 1024 * 1024 : 1024 * 1024)) return json(res, 413, { error: 'Message trop long.' }); chunks.push(chunk); }
          body = Buffer.concat(chunks);
        }
        try {
          const upstream = await fetch(origin + targetPath + url.search, { method: req.method, body, headers: body ? { 'Content-Type': req.headers['content-type'] || 'application/json' } : {}, signal: abort.signal, redirect: 'error' });
          res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          if (!upstream.body) return res.end();
          res.flushHeaders();
          const stream = Readable.fromWeb(upstream.body);
          stream.on('error', () => res.destroy()); stream.pipe(res);
        } catch (e) { if (!res.headersSent) json(res, 502, { error: e.name === 'AbortError' ? 'Cockpit ne répond pas à temps.' : 'Connexion à Cockpit interrompue.' }); else res.end(); }
        return;
      }
      if (serverMode && process.env.COCKPIT_GODSEYE_PORT && require('./godseye.cjs').handles(url.pathname)) {
        if (!trusted(req, !url.pathname.startsWith('/api/') && ['GET', 'HEAD'].includes(req.method), { serverMode, allowedHosts })) return json(res, 403, { error: 'Hôte ou origine refusé.' });
        return require('./godseye.cjs').proxy(req, res, url);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Méthode indisponible.' });
      let name;
      try { name = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'Adresse invalide.' }); }
      const file = path.resolve(ROOT, '.' + (name === '/' ? '/index.html' : name));
      const relative = path.relative(ROOT, file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) return json(res, 403, { error: 'Accès refusé.' });
      if (!TYPES[path.extname(file)]) return json(res, 404, { error: 'Fichier introuvable.' });
      try {
        const entry = await staticFile(file), packed = entry.gzip && acceptsGzip(req);
        const headers = { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': path.extname(file) === '.woff2' ? 'private, max-age=2592000' : 'no-cache', ETag: entry.etag, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(entry.gzip ? { Vary: 'Accept-Encoding' } : {}) };
        if (String(req.headers['if-none-match'] || '').split(',').some(tag => tag.trim() === entry.etag)) { res.writeHead(304, headers); return res.end(); }
        res.writeHead(200, { ...headers, ...(packed ? { 'Content-Encoding': 'gzip' } : {}) });
        res.end(req.method === 'HEAD' ? undefined : packed ? entry.gzip : entry.data);
      } catch { json(res, 404, { error: 'Fichier introuvable.' }); }
    } catch (error) {
      // CO-147 : une panne inattendue laisse une trace dans le journal (chemin sans paramètres, secrets masqués).
      console.error(require('./direct-harness.cjs').redact(`${req.method} ${String(req.url).split('?')[0]} : ${error?.stack || error}`));
      if (!res.headersSent) json(res, 500, { error: 'Une erreur est survenue.' }); else res.end(); }
  });
  server.startAgents = agentsService;
  server.startNotifications = () => { const service = notificationsService(); service.start(); return service; };
  server.on('close', () => { agentsInstance?.close(); notifications?.close(); });
  return server;
}
if (require.main === module) {
  const server = createServer();
  projectsService(); // relit l'état des exécutions dès le démarrage
  try { server.startNotifications(); } catch (error) { console.error('Notifications : ' + error.message); }
  // Reconnexion des passerelles OpenClaw déjà approuvées et synchronisation de la boîte de réception.
  try { server.startAgents(); } catch (error) { console.error('Agents : ' + error.message); }
  const port = Number(process.env.PORT || 3888), host = process.env.HOST || (SERVER_MODE ? '0.0.0.0' : '127.0.0.1');
  server.on('error', err => { console.error(err.code === 'EADDRINUSE' ? `Le port ${port} est occupé. Utilisez PORT pour en choisir un autre.` : err.message); process.exitCode = 1; });
  server.listen(port, host, () => console.log(`Cockpit prêt : http://${host}:${port}`));
  // Arrêt propre : dernières écritures faites, agents détachés laissés en marche.
  if (DETACH_AGENTS) process.once('SIGTERM', () => { try { sharedProjects?.close(); } catch (error) { console.error('Arrêt : ' + error.message); } setTimeout(() => process.exit(0), 300); });
  if (SERVER_MODE) return;
  const config=require('./scripts/relay-runtime').writeRuntime();
  if (config.pcOrigin) { const relay=require('./relay.cjs').createRelay({haOrigin:config.haOrigin,localOrigin:'http://127.0.0.1:'+port,allowed,projectsAllowed:(method,pathname)=>projectsService().allowedRoute(method,pathname)}); relay.on('error',error=>console.error('Relais tablette : '+error.message));relay.listen(3889,new URL(config.pcOrigin).hostname,()=>console.log('Relais tablette authentifié : '+config.pcOrigin)); }
  // Accès des agents à Projets : ce PC et Tailscale uniquement, une clé par agent.
  const access = require('./agent-access.cjs');
  for (const host of ['127.0.0.1', access.tailscaleAddress()].filter(Boolean)) {
    const agentServer = access.createAgentAccess({ projects: projectsService() });
    agentServer.on('error', error => console.error('Accès agents (' + host + ') : ' + error.message));
    agentServer.listen(access.PORT, host, () => console.log('Accès agents à Projets : http://' + host + ':' + access.PORT + '/agent/v1/'));
  }
}
module.exports = { createServer, allowed, trusted, discoverFeedMe };
