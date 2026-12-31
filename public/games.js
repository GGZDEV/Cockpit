// CO-115/116 : page « Jeux » de Cockpit — une collection façon Steam/Playnite pour tous les jeux, quelle que soit leur
// source : détection automatique du PC, catalogue Steam, jeux désinstallés gardés, fiches recoupées (Steam, Backloggd).
// Bibliothèque sur le serveur (/api/games) ; lancement, détection des jeux installés et temps de jeu par l'application
// Windows (window.metaDesktop.games, desktop-games.cjs). Dans un navigateur, les jeux web et les liens de lanceurs
// (steam://…) restent jouables ; un exécutable demande l'application Windows.
// #games-root porte data-morph-keep : les rafraîchissements de Cockpit ne recréent pas la page.
import { openLayer, closeLayer, closeOutside, mayLeave } from './layers.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem('cockpit.games.' + key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('cockpit.games.' + key, JSON.stringify(value)); } catch {} },
};
const svg = (d, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  play: svg('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>', 20),
  plus: svg('<path d="M12 5v14M5 12h14"/>'), search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 16),
  scan: svg('<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"/>'),
  star: svg('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'), trash: svg('<path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13"/>'),
  back: svg('<path d="m15 6-6 6 6 6"/>'), filter: svg('<path d="M4 6h16M7 12h10M10 18h4"/>'), x: svg('<path d="M6 6l12 12M18 6 6 18"/>', 12), down: svg('<path d="M8 4v16m0 0-4-4m4 4 4-4M14 6h7M14 11h5M14 16h3"/>', 16), up: svg('<path d="M8 20V4m0 0L4 8m4-4 4 4M14 6h3M14 11h5M14 16h7"/>', 16), clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 16),
  cal: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>', 16),
  pad: svg('<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 10.5v4m-2-2h4m6-.5h.01m3 1.5h.01"/>', 16),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  refresh: svg('<path d="M20 11a8 8 0 0 0-14.9-3.9M4 5v4h4M4 13a8 8 0 0 0 14.9 3.9M20 19v-4h-4"/>'),
  download: svg('<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>', 20), ext: svg('<path d="M14 4h6v6m0-6-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', 14),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', 16),
  windows: svg('<path d="M3 5.5 10.5 4.5v7H3zM12 4.3 21 3v8.5h-9zM3 12.5h7.5v7L3 18.5zM12 12.5h9V21l-9-1.3z" fill="currentColor" stroke="none"/>', 16),
};
export const SOURCES = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG', ubisoft: 'Ubisoft Connect', ea: 'EA App', battlenet: 'Battle.net', riot: 'Riot Games', xbox: 'Xbox / Game Pass', amazon: 'Amazon Games', itch: 'itch.io', local: 'Dossier du PC', emulator: 'Émulateur', web: 'Jeu web', other: 'Autre' };
const LAUNCH = { uri: 'Lien de lanceur (steam://…)', exe: 'Exécutable ou raccourci', web: 'Page web' };
const SORTS = { recent: 'Dernière partie', name: 'Nom', playtime: 'Temps de jeu', rating: 'Ma note', community: 'Note des joueurs', released: 'Date de sortie', added: 'Ajout récent', status: 'Statut' };
const FILTERS = { all: 'Tous', installed: 'Installés', favorites: 'Favoris' };
export const STATUSES = { '': 'Sans statut', backlog: 'À faire', playing: 'En cours', finished: 'Terminé', completed: 'Complété 100 %', abandoned: 'Abandonné' };
const DETECTED = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG', ubisoft: 'Ubisoft Connect', riot: 'Riot Client', folder: 'Dossier de jeux', gamebar: 'Game Bar de Windows', uninstall: 'Programmes installés' };
const AUTO_SCAN_EVERY = 6 * 3600000;

// --- Fonctions pures (testées) -------------------------------------------------------------------------------------
export function formatPlaytime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return s ? '< 1 min' : 'Jamais joué';
  if (s < 3600) return Math.round(s / 60) + ' min';
  const h = s / 3600;
  return (h < 10 ? h.toFixed(1).replace('.', ',') : Math.round(h).toLocaleString('fr-FR')) + ' h';
}
export function formatLastPlayed(iso, now = Date.now()) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return 'Jamais';
  const day = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const diff = Math.round((day(now) - day(t)) / 86400000);
  if (diff <= 0) return 'Aujourd’hui';
  if (diff === 1) return 'Hier';
  if (diff < 7) return 'Il y a ' + diff + ' jours';
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(new Date(t).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}
const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Installé : dit par le scan du PC (installed), sinon déduit d'un dossier ou d'un exécutable (anciennes fiches).
export const installed = g => g.installed === true || (g.installed !== false && (g.installedNow ?? !!(g.installDir || (g.launch?.type === 'exe' && g.launch?.target))));
// Note des joueurs sur 100 : avis Steam, sinon Backloggd (sur 5).
export const communityScore = g => g.meta?.reviews?.percent ?? (g.meta?.backloggd?.rating != null ? Math.round(g.meta.backloggd.rating * 20) : null);
// CO-121 : filtres combinables (statut, note) et sens du tri. « min:N » = au moins N/10 ; « none » = non noté ;
// statut « none » = sans statut. Les valeurs absentes (jamais joué, non noté…) restent en fin de liste dans les deux sens.
export const STATUS_FILTERS = { '': 'Tous les statuts', backlog: 'À faire', playing: 'En cours', finished: 'Terminé', completed: 'Complété 100 %', abandoned: 'Abandonné', never: 'Jamais lancé', none: 'Sans statut' };
export const RATING_FILTERS = { '': 'Toutes les notes', 'min:10': '★★★★★', 'min:8': '★★★★ et plus', 'min:6': '★★★ et plus', 'min:4': '★★ et plus', 'min:2': '★ et plus', rated: 'Notés', none: 'Non notés' };
const STATUS_ORDER = ['playing', 'backlog', 'finished', 'completed', 'abandoned'];
const played = g => g.playtime > 0 || !!g.lastPlayed;
const matchStatus = (g, status) => !status || (status === 'none' ? !g.status : status === 'never' ? !played(g) : g.status === status);
const matchRating = (g, rating) => { const r = Number(g.rating) || 0; return !rating || (rating === 'none' ? !r : rating === 'rated' ? r > 0 : rating.startsWith('min:') ? r >= Number(rating.slice(4)) : true); };
export function filterGames(games, { query = '', filter = 'all', source = '', status = '', rating = '', sort = 'recent', reverse = false } = {}) {
  const q = fold(query).trim();
  const out = games.filter(g => !g.hidden || filter === 'hidden')
    .filter(g => !q || fold(g.title).includes(q) || (g.tags || []).some(t => fold(t).includes(q)) || (g.meta?.tags || []).some(t => fold(t).includes(q)) || (g.meta?.developers || []).some(t => fold(t).includes(q)))
    .filter(g => !source || g.source === source)
    .filter(g => matchStatus(g, status) && matchRating(g, rating))
    .filter(g => filter === 'favorites' ? g.favorite : filter === 'played' ? played(g) : filter === 'installed' ? installed(g) : filter === 'missing' ? g.installed === false
      : filter === 'finished' ? ['finished', 'completed'].includes(g.status) : true);
  const byName = (a, b) => a.title.localeCompare(b.title, 'fr', { sensitivity: 'base', numeric: true });
  const time = v => Date.parse(v) || null, pos = v => (Number(v) > 0 ? Number(v) : null);
  // Clé de tri (null = absente) et sens naturel : décroissant (plus récent, plus long, mieux noté…) sauf nom et statut.
  const key = { playtime: g => pos(g.playtime), added: g => time(g.addedAt), recent: g => time(g.lastPlayed), rating: g => pos(g.rating),
    community: g => communityScore(g), released: g => time(g.meta?.released), status: g => (STATUS_ORDER.includes(g.status) ? -STATUS_ORDER.indexOf(g.status) : null) }[sort];
  if (!key) return out.sort((a, b) => (reverse ? -1 : 1) * byName(a, b));
  const dir = reverse ? -1 : 1;
  return out.map(g => [g, key(g)]).sort(([a, ka], [b, kb]) => ka == null || kb == null ? (ka == null) - (kb == null) || byName(a, b) : dir * (kb - ka) || byName(a, b)).map(([g]) => g);
}
// Note sur 10 → étoiles (demi-étoiles comprises) ; 0 = pas de note.
export const stars = r => { const n = Math.max(0, Math.min(10, Math.round(Number(r) || 0))); return '★'.repeat(n >> 1) + (n & 1 ? '½' : ''); };
// Lien du magasin Steam, « steam://rungameid/… » ou simple numéro → identifiant de l'application Steam.
export function steamAppId(value) {
  const s = String(value || '').trim();
  return (/^\d{1,10}$/.exec(s) || /store\.steampowered\.com\/app\/(\d+)/.exec(s) || /steam:\/\/(?:rungameid|run|launch)\/(\d+)/.exec(s) || /steamcommunity\.com\/app\/(\d+)/.exec(s) || [])[1] || (/^\d+$/.test(s) ? s : '');
}
// Ce qu'il faut pour jouer ici : l'application Windows pour un exécutable, sinon le navigateur suffit.
export function playability(game, desktop) {
  const l = game?.launch || {}, sid = game?.source === 'steam' ? steamAppId(game.externalId) : '';
  // Pas (ou plus) sur ce PC : Steam sait l'installer ; un jeu web reste jouable ; sinon on garde la trace.
  if (game?.installed === false && l.type !== 'web') return sid ? { ok: true, install: 'steam://install/' + sid } : { ok: false, reason: game.uninstalledAt ? 'Désinstallé' : 'Non installé' };
  if (!l.target) return { ok: false, reason: 'Lancement à configurer' };
  if (desktop) return { ok: true };
  if (l.type === 'exe') return { ok: false, reason: 'Via l’app Windows' };
  return { ok: true };
}
const initials = t => String(t || '?').split(/\s+/).filter(Boolean).slice(0, 3).map(w => w[0]).join('').toUpperCase();

export function createGamesUI({ toast = () => {} } = {}) {
  const desktop = typeof window !== 'undefined' ? window.metaDesktop?.games : null;
  // Un téléphone ou une tablette ne lance ni Steam ni un exécutable : seuls les jeux web gardent leur bouton.
  const remote = !desktop && typeof matchMedia === 'function' && matchMedia('(hover:none) and (pointer:coarse)').matches;
  const startable = g => !remote || g.launch?.type === 'web';
  const fault = e => /^(Failed to fetch|Load failed|NetworkError\b)/.test(e.message) ? 'Cockpit est injoignable. Vérifiez la connexion, puis réessayez.' : e.message;
  let root = null, games = [], settings = {}, loaded = false, loading = null, running = new Set(), syncing = false, pending = 0, pollTimer = null, scanning = null;
  const full = new Map(); // fiches complètes (captures, bandes-annonces) des jeux ouverts
  const view = { query: '', filter: store.get('filter', 'all'), source: store.get('source', ''), sort: store.get('sort', 'recent'), reverse: !!store.get('reverse', false),
    status: store.get('status', ''), rating: store.get('rating', ''), selected: store.get('selected', '') };
  // Anciens filtres rapides (avant la refonte CO-121) : « Terminés » devient le statut, les autres reviennent à « Tous ».
  if (view.filter === 'finished' && !view.status) view.status = 'finished';
  if (!FILTERS[view.filter]) view.filter = 'all';
  view.panel = false;
  if (!SORTS[view.sort]) view.sort = 'recent';
  if (!(view.status in STATUS_FILTERS)) view.status = '';
  if (!(view.rating in RATING_FILTERS)) view.rating = '';
  const narrowed = () => !!(view.query || view.filter !== 'all' || view.source || view.status || view.rating);

  async function api(path, options = {}) {
    const res = await fetch('/api/games' + path, { cache: 'no-store', ...options, headers: { ...(options.body && !(options.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(data.error || 'Erreur ' + res.status);
    return data;
  }
  function take(d) {
    if (Array.isArray(d.games)) games = d.games;
    if (d.settings) settings = d.settings;
    pending = Number(d.pending) || 0; loaded = true;
    sendWatch();
    // Le serveur recoupe encore des fiches (visuels, avis…) : on repasse un peu plus tard.
    clearTimeout(pollTimer);
    if (pending && root) pollTimer = setTimeout(refresh, 5000);
  }
  async function load() {
    loading ||= api('').then(take).finally(() => { loading = null; });
    return loading;
  }
  // Rafraîchissement discret : on ne redessine que si quelque chose a changé (la vidéo de la fiche continue).
  async function refresh() {
    const now = () => JSON.stringify([games, !!pending]), before = now();
    try { await load(); } catch { return; }
    if (now() !== before) paint();
  }
  const byId = id => games.find(g => g.id === id);
  const replace = g => { if (g.meta?.screenshots) full.set(g.id, g.meta); const i = games.findIndex(x => x.id === g.id); if (i < 0) games.push(g); else games[i] = g; sendWatch(); };
  const metaOf = g => full.get(g.id) || g.meta || null;

  // CO-121 : jeux installés que l'application Windows surveille pour compter aussi les parties lancées hors de Cockpit.
  let watched = '';
  function sendWatch() {
    if (!desktop?.watch) return;
    const list = { enabled: settings.autoTrack !== false, games: games.filter(g => !g.hidden && g.installed !== false && g.installDir).map(g => ({ id: g.id, dir: g.installDir, title: g.title })) };
    const key = JSON.stringify(list); if (key === watched) return;
    watched = key; desktop.watch(list).catch(() => { watched = ''; });
  }

  // Sessions terminées mesurées par l'application : envoyées au serveur, puis confirmées à l'application.
  async function syncSessions() {
    if (!desktop || syncing) return; syncing = true;
    try {
      const list = await desktop.sessions(), done = [];
      for (const s of list) {
        try { const d = await api('/' + s.id + '/session', { method: 'POST', body: JSON.stringify(s) }); replace(d.game); done.push(s); }
        catch (e) { if (/introuvable|invalide/i.test(e.message)) done.push(s); }
      }
      if (done.length) { await desktop.ack(done); if (root) paint(); }
    } catch {} finally { syncing = false; }
  }

  // --- Détection automatique (application Windows) : au démarrage puis toutes les 6 h, sans fenêtre ---------------
  async function runScan({ silent = true } = {}) {
    if (!desktop) return null;
    if (scanning) return scanning;
    scanning = (async () => {
      if (!loaded) await load();
      const r = await desktop.scan({ folders: settings.folders || [] });
      if (r.note) return { note: r.note };
      const d = await api('/import', { method: 'POST', body: JSON.stringify({ games: r.games || [], candidates: r.candidates || [], scanned: r.scanned || [], roots: r.roots || [], steam: r.steam || null }) });
      take(d); store.set('lastScan', Date.now());
      if (settings.steamKey && Date.now() - (Date.parse(settings.steamSyncedAt) || 0) > 24 * 3600000) api('/steam/sync', { method: 'POST' }).then(take).then(() => root && paint()).catch(() => {});
      if (root) paint();
      if (silent && (d.added || d.uninstalled)) toast('Jeux : ' + [d.added ? d.added + ' ajouté' + (d.added > 1 ? 's' : '') : '', d.uninstalled ? d.uninstalled + ' désinstallé' + (d.uninstalled > 1 ? 's' : '') : ''].filter(Boolean).join(', ') + '.');
      return { ...d, errors: r.errors || [], found: (r.games || []).length };
    })().finally(() => { scanning = null; });
    return scanning;
  }
  if (desktop) {
    desktop.onChange(state => { running = new Set(state.running || []); if (state.pending) syncSessions(); if (root) paint(); });
    desktop.state().then(s => { running = new Set((s.running || []).map(r => r.id)); if (s.pending) syncSessions(); }).catch(() => {});
    const auto = () => { if (settings.autoScan !== false && Date.now() - store.get('lastScan', 0) > 30 * 60000) runScan().catch(() => {}); };
    setTimeout(() => load().then(auto).catch(() => {}), 15000);
    setInterval(() => { if (Date.now() - store.get('lastScan', 0) >= AUTO_SCAN_EVERY - 60000) auto(); }, 15 * 60000);
  }

  // --- Rendu ------------------------------------------------------------------------------------------------------
  // Visuel avec repli : jaquette → bannière horizontale (Steam) → initiales sur dégradé.
  const broken = new Set(); // CO-163 : adresses déjà en échec, plus redemandées à chaque mise à jour
  const usable = url => url && !broken.has(url) ? url : '';
  function art(g, kind, cls) {
    const src = usable(g.images?.[kind]), fb = kind === 'cover' ? usable(g.images?.header) : kind === 'hero' ? usable(g.images?.header) || usable(g.images?.cover) : '';
    const hue = [...String(g.title)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    return `<span class="gm-art ${cls}${src || fb ? '' : ' no-img'}${!src && fb ? ' is-fallback' : ''}" style="--gm-hue:${hue}"><span class="gm-art-fallback" aria-hidden="true"><b>${esc(initials(g.title))}</b><small>${esc(g.title)}</small></span>${src || fb ? `<img src="${esc(src || fb)}"${src && fb ? ` data-fallback="${esc(fb)}"` : ''} alt="" loading="lazy" decoding="async">` : ''}</span>`;
  }
  const isRunning = g => running.has(g.id);
  function playButton(g, big = false) {
    if (!startable(g)) return '';
    const p = playability(g, !!desktop);
    if (isRunning(g)) return `<button type="button" class="gm-play is-running${big ? ' big' : ''}" disabled>${ICONS.pad}<span>En cours</span></button>`;
    if (p.install) return `<button type="button" class="gm-play is-install${big ? ' big' : ''}" data-gm="play" data-id="${esc(g.id)}" title="Installer avec Steam">${ICONS.download}<span>Installer</span></button>`;
    return `<button type="button" class="gm-play${big ? ' big' : ''}" data-gm="play" data-id="${esc(g.id)}" ${p.ok ? '' : `disabled title="${esc(p.reason)}"`}>${p.ok ? ICONS.play : ''}<span>${p.ok ? 'Jouer' : esc(p.reason)}</span></button>`;
  }

  // Panneau « Filtres » (CO-121) : source, statut, note minimale, tri ; les filtres actifs restent visibles en pastilles.
  const PANEL_STATUSES = ['backlog', 'playing', 'finished', 'completed', 'abandoned', 'never'];
  const count = fn => games.filter(g => !g.hidden && fn(g)).length;
  const minStars = () => (view.rating.startsWith('min:') ? Math.ceil(Number(view.rating.slice(4)) / 2) : 0);
  const active = () => [view.source && ['source', SOURCES[view.source] || view.source], view.status && ['status', STATUS_FILTERS[view.status]], view.rating && ['rating', RATING_FILTERS[view.rating]]].filter(Boolean);
  const choice = (kind, value, label, on) => `<button type="button" class="gm-opt${on ? ' is-on' : ''}" data-gm="pick" data-kind="${kind}" data-id="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
  const shortTime = g => (g.playtime > 0 ? formatPlaytime(g.playtime) : '');

  function panel(sources) {
    const n = minStars();
    return `<div class="gm-fpanel" role="dialog" aria-label="Filtres">
      ${sources.length > 1 ? `<div class="gm-fpanel-sec"><span class="gm-fpanel-h">Source</span><div class="gm-opts">${sources.map(s => choice('source', s, SOURCES[s] || s, view.source === s)).join('')}</div></div>` : ''}
      <div class="gm-fpanel-sec"><span class="gm-fpanel-h">Statut</span><div class="gm-opts">${PANEL_STATUSES.map(k => choice('status', k, STATUS_FILTERS[k], view.status === k)).join('')}</div></div>
      <div class="gm-fpanel-row"><span class="gm-fpanel-h">Ma note min.</span><div class="gm-minstars" role="group" aria-label="${n ? n + ' étoile' + (n > 1 ? 's' : '') + ' au moins' : 'Aucune note minimale'}">${[1, 2, 3, 4, 5].map(i => `<button type="button" class="${i <= n ? 'is-on' : ''}" data-gm="stars" data-id="${i}" aria-label="${i} étoile${i > 1 ? 's' : ''} et plus" aria-pressed="${i === n}">★</button>`).join('')}</div></div>
      <div class="gm-fpanel-row"><label class="gm-fpanel-h" for="gm-sort-panel">Trier par</label><span class="gm-fpanel-sort"><select id="gm-sort-panel">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${view.sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></span></div>
      <footer class="gm-fpanel-foot"><button type="button" class="gm-fpanel-reset" data-gm="reset">Réinitialiser</button><button type="button" class="gm-fpanel-go" data-gm="see">Voir ${listCount} jeu${listCount > 1 ? 'x' : ''}</button></footer>
    </div>`;
  }

  let listCount = 0;
  function sidebar(list) {
    listCount = list.length;
    const item = g => `<li data-morph-key="${esc(g.id)}"><button type="button" class="gm-item${view.selected === g.id ? ' is-on' : ''}${g.installed === false ? ' is-missing' : ''}" data-gm="open" data-id="${esc(g.id)}">${art(g, 'cover', 'gm-thumb')}<span class="gm-item-title">${esc(g.title)}</span>${isRunning(g) ? '<span class="gm-live" title="En cours"></span>' : `<span class="gm-item-meta">${esc(shortTime(g))}</span>`}</button></li>`;
    // Sources les plus fournies d'abord (Steam en tête en général).
    const bySource = games.reduce((m, g) => m.set(g.source, (m.get(g.source) || 0) + 1), new Map());
    const sources = [...bySource.keys()].sort((a, b) => bySource.get(b) - bySource.get(a) || (SOURCES[a] || a).localeCompare(SOURCES[b] || b, 'fr'));
    const tabs = { all: count(() => true), installed: count(installed), favorites: count(g => g.favorite) }, on = active();
    return `<aside class="gm-side" aria-label="Bibliothèque">
      <header class="gm-side-head"><button type="button" class="gm-home" data-gm="home" title="Toute la bibliothèque"><h2>Bibliothèque</h2><small>${tabs.all}</small></button>
        ${desktop ? `<button type="button" class="gm-ic${scanning ? ' is-busy' : ''}" data-gm="scan" title="Détecter les jeux de ce PC" aria-label="Détecter les jeux installés">${ICONS.scan}</button>` : ''}
        <button type="button" class="gm-ic" data-gm="settings" title="Réglages de la bibliothèque" aria-label="Réglages">${ICONS.gear}</button>
        <button type="button" class="gm-ic" data-gm="add" title="Ajouter un jeu" aria-label="Ajouter un jeu">${ICONS.plus}</button></header>
      <div class="gm-searchbar"><label class="gm-search">${ICONS.search}<span class="gm-sr">Rechercher un jeu</span><input id="gm-query" type="search" placeholder="Rechercher un jeu" value="${esc(view.query)}" autocomplete="off" maxlength="80"></label>
        <button type="button" class="gm-filter-btn${view.panel ? ' is-open' : ''}" data-gm="panel" aria-expanded="${view.panel}" aria-label="Filtres${on.length ? ', ' + on.length + ' actif' + (on.length > 1 ? 's' : '') : ''}" title="Filtres">${ICONS.filter}${on.length ? `<span class="gm-fbadge">${on.length}</span>` : ''}</button>
        ${view.panel ? panel(sources) : ''}</div>
      <div class="gm-tabs" role="tablist" aria-label="Affichage">${Object.entries(FILTERS).map(([k, v]) => `<button type="button" role="tab" class="gm-tab" data-gm="filter" data-id="${k}" aria-selected="${view.filter === k}">${v} <span>${tabs[k]}</span></button>`).join('')}</div>
      ${on.length ? `<div class="gm-actives">${on.map(([k, v]) => `<button type="button" class="gm-active" data-gm="clear" data-id="${k}" aria-label="Retirer le filtre ${esc(v)}">${esc(v)}${ICONS.x}</button>`).join('')}<button type="button" class="gm-clear-all" data-gm="reset">Tout effacer</button></div>` : ''}
      <div class="gm-list"><ul>${list.map(item).join('') || '<li class="gm-none">Aucun jeu</li>'}</ul></div>
      ${pending ? `<p class="gm-side-note"><span class="gm-spin"></span>Mise à jour des fiches…</p>` : ''}
    </aside>`;
  }

  function card(g) {
    const p = playability(g, !!desktop), score = communityScore(g);
    return `<div data-morph-key="${esc(g.id)}" class="gm-card${isRunning(g) ? ' is-running' : ''}${g.installed === false ? ' is-missing' : ''}"><button type="button" class="gm-card-open" data-gm="open" data-id="${esc(g.id)}" aria-label="${esc(g.title)}">${art(g, 'cover', 'gm-cover')}</button>
      ${p.ok && startable(g) && !isRunning(g) ? `<button type="button" class="gm-card-play" data-gm="play" data-id="${esc(g.id)}" aria-label="${p.install ? 'Installer' : 'Jouer à'} ${esc(g.title)}" title="${p.install ? 'Installer' : 'Jouer'}">${p.install ? ICONS.download : ICONS.play}</button>` : ''}
      ${g.favorite ? `<span class="gm-card-fav" aria-label="Favori">${ICONS.star}</span>` : ''}${isRunning(g) ? '<span class="gm-card-live">En cours</span>' : g.installed === false ? `<span class="gm-card-state">${g.uninstalledAt ? 'Désinstallé' : 'Non installé'}</span>` : ''}
      <span class="gm-card-title">${esc(g.title)}</span>
      <span class="gm-card-sub">${g.rating ? `<span class="gm-stars" title="Ma note">${stars(g.rating)}</span>` : g.status ? `<span>${esc(STATUSES[g.status])}</span>` : ''}${score != null ? `<span class="gm-score" title="Note des joueurs">${score} %</span>` : ''}</span></div>`;
  }

  // Sens affiché du tri : naturel (plus récent, plus long, mieux noté ; A → Z ; en cours d'abord) ou inversé.
  function orderLabel() {
    const [a, b] = { name: ['A → Z', 'Z → A'], status: ['En cours d’abord', 'Abandonnés d’abord'], playtime: ['Plus joués d’abord', 'Moins joués d’abord'], rating: ['Mieux notés d’abord', 'Moins bien notés d’abord'], community: ['Mieux notés d’abord', 'Moins bien notés d’abord'] }[view.sort] || ['Plus récents d’abord', 'Plus anciens d’abord'];
    return view.reverse ? b : a;
  }

  function library(list) {
    if (!games.length) return `<div class="gm-empty"><div class="gm-empty-art">${svg('<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 10.5v4m-2-2h4m6-.5h.01m3 1.5h.01"/>', 54)}</div>
      <h2>Votre bibliothèque est vide</h2><p>Rassemblez ici tous vos jeux : Steam, Epic, GOG, Ubisoft, Riot, dossiers de jeux, émulateurs ou jeux web — même ceux que vous avez désinstallés.</p>
      <div class="gm-empty-actions">${desktop ? `<button type="button" class="gm-btn primary" data-gm="scan">${ICONS.scan} Détecter les jeux de ce PC</button>` : ''}<button type="button" class="gm-btn${desktop ? '' : ' primary'}" data-gm="add">${ICONS.plus} Ajouter un jeu</button></div>
      ${desktop ? '' : '<p class="gm-hint">Dans l’application Windows de Cockpit, les jeux installés sont détectés automatiquement et lancés directement.</p>'}</div>`;
    const recent = filterGames(games, { sort: 'recent' }).filter(g => g.lastPlayed).slice(0, 6);
    return `<div class="gm-scroll" data-morph-key="bibliotheque">
      ${recent.length && !narrowed() ? `<section class="gm-shelf" aria-label="Récemment joués"><h2>Récemment joués</h2><div class="gm-recent">${recent.map((g, i) => `<button type="button" class="gm-capsule${i === 0 ? ' first' : ''}" data-gm="open" data-id="${esc(g.id)}">${art(g, i === 0 ? 'hero' : 'cover', 'gm-capsule-art')}<span class="gm-capsule-meta"><b>${esc(g.title)}</b><small>${esc(formatLastPlayed(g.lastPlayed))}</small></span></button>`).join('')}</div></section>` : ''}
      <section aria-label="Tous les jeux"><header class="gm-grid-head"><h2>${view.query ? 'Résultats' : esc([view.filter === 'all' ? '' : FILTERS[view.filter], ...active().map(([, v]) => v)].filter(Boolean).join(' · ') || 'Tous les jeux')} <small>${list.length}</small></h2>
        <label class="gm-sort">Trier par <select id="gm-sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${view.sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
        <button type="button" class="gm-ic gm-order" data-gm="order" title="${esc(orderLabel())}" aria-label="Inverser le tri (${esc(orderLabel())})">${view.reverse ? ICONS.up : ICONS.down}</button></header>
      <div class="gm-grid">${list.map(card).join('') || '<p class="gm-none">Aucun jeu ne correspond.</p>'}</div></section></div>`;
  }

  // Lecteur de bande-annonce : MP4 complet si Steam le fournit, sinon HLS (Safari, Chrome récent), sinon courte boucle.
  function trailer(t, appid) {
    const canHls = typeof document !== 'undefined' && !!document.createElement('video').canPlayType?.('application/vnd.apple.mpegurl');
    const src = t.mp4 || (canHls && t.hls) || t.micro;
    return `<figure class="gm-trailer"><video src="${esc(src)}" poster="${esc(t.poster || '')}" controls preload="none" playsinline${src === t.micro ? ' loop' : ''}></video>
      <figcaption>${esc(t.name)}${src === t.micro && appid ? ` · <a href="https://store.steampowered.com/app/${esc(appid)}/" target="_blank" rel="noopener noreferrer">bande-annonce complète sur Steam ${ICONS.ext}</a>` : ''}</figcaption></figure>`;
  }
  function ratingPanel(g, m) {
    const r = Number(g.rating) || 0;
    const starBtns = [1, 2, 3, 4, 5].map(i => `<button type="button" class="gm-star${r >= i * 2 ? ' on' : r === i * 2 - 1 ? ' half' : ''}" data-gm="rate" data-id="${esc(g.id)}" data-v="${i}" aria-label="${i} étoile${i > 1 ? 's' : ''}" title="${i}/5 · moitié gauche : demi-étoile">★</button>`).join('');
    const rows = [];
    if (m?.reviews) rows.push(`<div class="gm-rev"><b class="gm-rev-score ${m.reviews.percent >= 80 ? 'good' : m.reviews.percent >= 60 ? 'mid' : 'bad'}">${m.reviews.percent} %</b><span><small>Avis Steam</small>${esc(m.reviews.label ? m.reviews.label[0].toUpperCase() + m.reviews.label.slice(1) : '')} · ${Number(m.reviews.count).toLocaleString('fr-FR')} avis</span></div>`);
    if (m?.metacritic) rows.push(`<div class="gm-rev"><b class="gm-rev-score mc">${m.metacritic.score}</b><span><small>Metacritic</small>${m.metacritic.url ? `<a href="${esc(m.metacritic.url)}" target="_blank" rel="noopener noreferrer">Voir les critiques ${ICONS.ext}</a>` : 'Presse'}</span></div>`);
    if (m?.backloggd?.rating != null) rows.push(`<div class="gm-rev"><b class="gm-rev-score bl">${String(m.backloggd.rating.toFixed(1)).replace('.', ',')}</b><span><small>Backloggd · sur 5</small><span>${Number(m.backloggd.count || 0).toLocaleString('fr-FR')} notes · <a href="${esc(m.backloggd.url)}" target="_blank" rel="noopener noreferrer">fiche ${ICONS.ext}</a></span></span></div>`);
    return `<section class="gm-panel"><h3>Ma note</h3><div class="gm-rate">${starBtns}${r ? `<button type="button" class="gm-link" data-gm="rate" data-id="${esc(g.id)}" data-v="0">effacer</button>` : ''}</div>
      <label class="gm-field gm-status"><span>Statut</span><select data-gm-status="${esc(g.id)}">${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}"${(g.status || '') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      ${rows.length ? `<h3 class="gm-sub-h">Note des joueurs</h3>${rows.join('')}` : ''}</section>`;
  }

  function detail(g) {
    const l = g.launch || {}, m = metaOf(g), sid = m?.appid || '';
    const micro = usable(m?.trailers?.find(t => t.micro)?.micro), logo = usable(g.images?.logo);
    const facts = [['Développeur', (m?.developers || []).join(', ') || g.developer], ['Éditeur', (m?.publishers || []).join(', ')], ['Sortie', m?.released ? new Date(m.released).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) + (m.earlyAccess ? ' · accès anticipé' : '') : g.released]].filter(([, v]) => v);
    const tags = [...new Set([...(m?.genres || []), ...(m?.tags || [])])].slice(0, 10);
    const steamPart = Number(g.steamPlaytime) > 0 && Number(g.steamPlaytime) >= (Number(g.playtime) || 0) ? ' (Steam)' : '';
    return `<div class="gm-scroll gm-detail" data-morph-key="jeu-${esc(g.id)}">
      <section class="gm-hero">${art(g, 'hero', 'gm-hero-art')}${micro ? `<video class="gm-hero-video" src="${esc(micro)}" muted loop playsinline autoplay aria-hidden="true"></video>` : ''}<span class="gm-hero-shade"></span>
        <button type="button" class="gm-back" data-gm="home">${ICONS.back}<span>Bibliothèque</span></button>
        <div class="gm-hero-title">${logo ? `<img class="gm-logo" src="${esc(logo)}" alt="${esc(g.title)}">` : ''}<h1${logo ? ' hidden' : ''}>${esc(g.title)}</h1></div></section>
      <div class="gm-bar">${playButton(g, true)}
        <div class="gm-stat">${ICONS.cal}<span><small>Dernière partie</small><b>${esc(formatLastPlayed(g.lastPlayed))}</b></span></div>
        <div class="gm-stat">${ICONS.clock}<span><small>Temps de jeu${esc(steamPart)}</small><b>${esc(formatPlaytime(g.playtime))}</b></span></div>
        <div class="gm-stat">${ICONS.pad}<span><small>${g.installed === false ? 'État' : 'Source'}</small><b>${g.installed === false ? (g.uninstalledAt ? 'Désinstallé le ' + esc(new Date(g.uninstalledAt).toLocaleDateString('fr-FR')) : 'Non installé') : esc(SOURCES[g.source] || 'Autre')}</b></span></div>
        <span class="gm-bar-push"></span>
        <button type="button" class="gm-ic${g.favorite ? ' is-on' : ''}" data-gm="fav" data-id="${esc(g.id)}" aria-pressed="${!!g.favorite}" title="${g.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-label="Favori">${ICONS.star}</button>
        <button type="button" class="gm-ic" data-gm="edit" data-id="${esc(g.id)}" title="Modifier" aria-label="Modifier">${ICONS.edit}</button>
        <button type="button" class="gm-ic" data-gm="delete" data-id="${esc(g.id)}" title="Retirer de la bibliothèque" aria-label="Retirer">${ICONS.trash}</button></div>
      <div class="gm-info">
        <div class="gm-col">
          ${m?.short || m?.about ? `<section class="gm-panel"><h3>À propos</h3><p class="gm-about">${esc(m.short || '')}</p>${m.about && m.about.length > (m.short || '').length + 40 ? `<details class="gm-more"><summary>Lire la suite</summary><p class="gm-notes">${esc(m.about)}</p></details>` : ''}
            ${tags.length ? `<div class="gm-tags">${tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</section>` : ''}
          ${m?.trailers?.length ? `<section class="gm-panel gm-media"><h3>Bandes-annonces</h3>${m.trailers.slice(0, 2).map(t => trailer(t, sid)).join('')}</section>` : ''}
          ${m?.screenshots?.length ? `<section class="gm-panel gm-media"><h3>Captures</h3><div class="gm-shots">${m.screenshots.map((s, i) => `<button type="button" data-gm="shot" data-id="${esc(g.id)}" data-v="${i}"><img src="${esc(s.thumb)}" data-fallback="${esc(s.full)}" alt="Capture ${i + 1}" loading="lazy"></button>`).join('')}</div></section>` : ''}
          <section class="gm-panel"><h3>Mes notes</h3>${g.notes ? `<p class="gm-notes">${esc(g.notes)}</p>` : '<p class="gm-muted">Aucune note. « Modifier » pour en ajouter (codes, sauvegardes, configuration…).</p>'}
            ${(g.tags || []).length ? `<div class="gm-tags mine">${g.tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</section>
        </div>
        <div class="gm-col">
          ${ratingPanel(g, m)}
          ${facts.length ? `<section class="gm-panel"><h3>Infos</h3><dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>` : ''}
          <section class="gm-panel"><h3>Installation et lancement</h3><dl>
            <dt>État</dt><dd>${g.installed === false ? (g.uninstalledAt ? 'Désinstallé le ' + esc(new Date(g.uninstalledAt).toLocaleDateString('fr-FR')) : 'Pas sur ce PC') : installed(g) ? 'Installé' : 'Inconnu'}</dd>
            ${g.detectedBy ? `<dt>Détecté par</dt><dd>${esc(DETECTED[g.detectedBy] || g.detectedBy)}</dd>` : ''}
            <dt>Lancement</dt><dd>${esc(LAUNCH[l.type] || '—')}</dd>
            <dt>Cible</dt><dd class="gm-mono">${esc(l.target || 'À configurer')}${l.args ? ' ' + esc(l.args) : ''}</dd>
            ${g.installDir ? `<dt>Dossier</dt><dd class="gm-mono">${esc(g.installDir)}</dd>` : ''}
            <dt>Sessions</dt><dd>${Number(g.sessions) || 0}</dd>
            <dt>Ajouté</dt><dd>${esc(formatLastPlayed(g.addedAt))}</dd></dl>
            ${!desktop && l.type === 'exe' && g.installed !== false ? `<p class="gm-hint">${ICONS.windows} Ouvrez Cockpit dans l’application Windows pour lancer cet exécutable.</p>` : ''}</section>
          <section class="gm-panel"><h3>Fiche</h3><p class="gm-muted">${sid ? `Associée à <a href="https://store.steampowered.com/app/${esc(sid)}/" target="_blank" rel="noopener noreferrer">${esc(m?.name || 'Steam ' + sid)} ${ICONS.ext}</a>${g.metaMatch === 'auto' ? ' (trouvée par le nom)' : ''}.` : m?.backloggd ? 'Pas de fiche Steam ; infos de Backloggd.' : 'Aucune fiche associée.'}</p>
            <div class="gm-actions">${g.source === 'steam' ? '' : `<button type="button" class="gm-btn sm" data-gm="match" data-id="${esc(g.id)}">${ICONS.link} ${sid ? 'Ce n’est pas le bon jeu' : 'Associer une fiche'}</button>`}<button type="button" class="gm-btn sm" data-gm="refresh" data-id="${esc(g.id)}">${ICONS.refresh} Mettre à jour</button></div></section>
        </div>
      </div></div>`;
  }

  function paint() {
    if (!root) return;
    const list = filterGames(games, view), sel = view.selected && byId(view.selected);
    if (view.selected && !sel && loaded) { view.selected = ''; store.set('selected', ''); closeLayer('jeu'); }
    root.classList.toggle('has-selection', !!sel);
    // CO-163 : mise à jour sur place, une bande-annonce, un texte déplié ou une position de lecture ne sont plus perdus.
    window.HD.morph(root, loaded ? sidebar(list) + `<main class="gm-main">${sel ? detail(sel) : library(list)}</main>` : '<p class="gm-loading">Chargement de la bibliothèque…</p>');
  }
  // Ce qui défile : la partie droite sur grand écran, toute la page sur téléphone.
  const scrollers = () => [root?.querySelector('.gm-main .gm-scroll'), document.scrollingElement];
  let place = [0, 0]; // position dans la bibliothèque, retrouvée au retour d'une fiche

  // --- Actions ----------------------------------------------------------------------------------------------------
  async function play(id) {
    const g = byId(id); if (!g) return;
    const p = playability(g, !!desktop); if (!p.ok) return toast(p.reason);
    try {
      if (p.install) {
        // Installer par Steam : pas de partie comptée.
        if (desktop) await desktop.launch({ id: g.id, title: g.title, launch: { type: 'uri', target: p.install }, installDir: '', install: true });
        else { const a = document.createElement('a'); a.href = p.install; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
        return toast('Steam ouvre l’installation de ' + g.title + '. Il apparaîtra comme installé au prochain scan.');
      }
      if (desktop) {
        const r = await desktop.launch({ id: g.id, title: g.title, launch: g.launch, installDir: g.installDir || '' });
        if (r?.cancelled) return;
        if (r?.already) return toast(g.title + ' est déjà lancé.');
        toast('Lancement de ' + g.title + '…');
        syncSessions();
      } else {
        if (g.launch.type === 'web') window.open(g.launch.target, '_blank', 'noopener');
        else { const a = document.createElement('a'); a.href = g.launch.target; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
        // Sans l'application, on ne mesure pas la durée : la partie compte comme lancement.
        const now = new Date().toISOString();
        api('/' + g.id + '/session', { method: 'POST', body: JSON.stringify({ startedAt: now, endedAt: now }) }).then(d => { replace(d.game); paint(); }).catch(() => {});
      }
    } catch (e) { toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  }
  async function patch(id, body) { const d = await api('/' + id, { method: 'PATCH', body: JSON.stringify(body) }); replace(d.game); paint(); return d.game; }
  async function remove(id) {
    const g = byId(id); if (!g || !confirm('Retirer « ' + g.title + ' » de la bibliothèque ?\n\nLe jeu n’est pas désinstallé du PC' + (g.detectedBy || g.source === 'steam' ? ' et ne sera plus ajouté par la détection automatique (réversible dans les réglages).' : '.') + '\nPour garder sa trace après une désinstallation, inutile de le retirer : il passe tout seul en « Désinstallé ».')) return;
    await api('/' + id, { method: 'DELETE' }); games = games.filter(x => x.id !== id); full.delete(id); view.selected = ''; store.set('selected', ''); paint();
  }
  // Fiche complète (captures, bandes-annonces, Metacritic, Backloggd) chargée à l'ouverture.
  async function details(id, path = '/details', method = 'GET') {
    try { const d = await api('/' + id + path, { method }); replace(d.game); if (view.selected === id) paint(); return d; }
    catch (e) { if (method !== 'GET') toast(e.message); return null; }
  }
  function open(id) {
    if (!view.selected) place = scrollers().map(el => el?.scrollTop || 0);
    view.selected = id; store.set('selected', id); openLayer('jeu', home); paint();
    for (const el of scrollers()) if (el) el.scrollTop = 0;
    if (!full.has(id)) details(id);
  }
  function home() {
    view.selected = ''; store.set('selected', ''); closeLayer('jeu'); paint();
    scrollers().forEach((el, i) => { if (el) el.scrollTop = place[i]; });
  }

  // --- Fenêtres ---------------------------------------------------------------------------------------------------
  function dialog(html, cls = '') {
    const d = document.createElement('dialog'); d.className = 'gm-dialog ' + cls; d.innerHTML = html;
    document.body.appendChild(d); d.showModal(); openLayer('jeu-fenetre', () => mayLeave(d) ? d.close() : false);
    d.addEventListener('close', () => { closeLayer('jeu-fenetre'); d.remove(); });
    d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); }); closeOutside(d);
    return d;
  }
  // Recherche dans le magasin Steam (ajout d'un jeu ou association d'une fiche).
  function steamPicker({ title, intro = '', initial = '', footer = '', onPick, extra = '' }) {
    const d = dialog(`<div class="gm-form"><header><h2>${title}</h2><button type="button" class="gm-ic" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body">${intro}<label class="gm-search gm-search-big">${ICONS.search}<input type="search" data-q placeholder="Nom du jeu" value="${esc(initial)}" autocomplete="off" maxlength="80" autofocus></label>${extra}
        <ul class="gm-results" aria-live="polite"></ul><p class="gm-error" role="alert"></p></div>
      <footer>${footer}<span class="gm-bar-push"></span><button type="button" class="gm-btn" data-close>Fermer</button></footer></div>`, 'gm-picker');
    const list = d.querySelector('.gm-results'), input = d.querySelector('[data-q]'); let timer = null, seq = 0, results = [];
    const run = async () => {
      const q = input.value.trim(), n = ++seq;
      if (q.length < 2) { list.innerHTML = ''; return; }
      list.innerHTML = '<li class="gm-loading">Recherche…</li>';
      try {
        const r = await api('/search?q=' + encodeURIComponent(q)); if (n !== seq) return; results = r.results || [];
        list.innerHTML = results.map((x, i) => `<li><button type="button" class="gm-result" data-pick="${i}"><img src="${esc(x.image)}" alt="" loading="lazy"><span><b>${esc(x.name)}</b><small>${esc([x.released?.slice(0, 4), (x.developers || []).join(', '), x.reviews ? x.reviews.percent + ' % d’avis positifs' : ''].filter(Boolean).join(' · '))}</small></span>${x.inLibrary ? '<em>Dans la bibliothèque</em>' : ''}</button></li>`).join('') || '<li class="gm-muted">Aucun jeu trouvé sur Steam.</li>';
      } catch (e) { if (n === seq) list.innerHTML = `<li class="gm-error">${esc(e.message)}</li>`; }
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
    d.addEventListener('click', async e => {
      const b = e.target.closest('[data-pick]'); if (!b) return;
      const x = results[Number(b.dataset.pick)]; if (!x) return;
      b.disabled = true; d.querySelector('.gm-error').textContent = '';
      try { await onPick(x, d); } catch (err) { d.querySelector('.gm-error').textContent = err.message; b.disabled = false; }
    });
    if (initial) run();
    return d;
  }
  function addGame() {
    steamPicker({ title: 'Ajouter un jeu',
      intro: '<p class="gm-muted">Cherchez le jeu : visuels, description, avis et bandes-annonces sont récupérés tout seuls. Les jeux installés sur ce PC sont ajoutés automatiquement par la détection.</p>',
      extra: `<div class="gm-row gm-add-opts"><label class="gm-check"><input type="checkbox" data-steam checked> Je l’ai sur Steam</label><label class="gm-check"><input type="checkbox" data-installed> Installé sur ce PC</label></div>`,
      footer: `<button type="button" class="gm-btn" data-manual>${ICONS.edit} Ajout manuel…</button>`,
      onPick: async (x, d) => {
        if (x.inLibrary) { d.close(); return open(x.inLibrary); }
        const onSteam = d.querySelector('[data-steam]').checked, inst = d.querySelector('[data-installed]').checked;
        const body = onSteam ? { title: x.name, source: 'steam', externalId: x.appid, launch: { type: 'uri', target: 'steam://rungameid/' + x.appid }, installed: inst }
          : { title: x.name, source: 'other', steamAppId: x.appid, installed: false };
        const { game } = await api('', { method: 'POST', body: JSON.stringify(body) });
        replace(game); d.close(); open(game.id);
        if (!onSteam) toast('« ' + game.title + ' » est gardé dans la bibliothèque. « Modifier » pour indiquer comment le lancer.');
      } }).addEventListener('click', e => { if (e.target.closest('[data-manual]')) { e.target.closest('dialog').close(); editor(); } });
  }
  function matchGame(g) {
    steamPicker({ title: 'Associer une fiche Steam', initial: g.title,
      intro: `<p class="gm-muted">Choisissez le bon jeu pour « ${esc(g.title)} » : visuels, avis et bandes-annonces viendront de cette fiche. Le lancement ne change pas.</p>`,
      footer: g.steamAppId || g.metaMatch === 'auto' ? `<button type="button" class="gm-btn" data-none>Aucune fiche</button>` : '',
      onPick: async (x, d) => {
        if (g.source === 'steam') throw Error('Un jeu Steam garde sa propre fiche.');
        full.delete(g.id); await patch(g.id, { steamAppId: x.appid }); d.close(); details(g.id);
      } }).addEventListener('click', async e => { if (e.target.closest('[data-none]')) { e.target.closest('dialog').close(); full.delete(g.id); await patch(g.id, { steamAppId: '' }).catch(err => toast(err.message)); } });
  }
  function lightbox(g, i) {
    const shots = metaOf(g)?.screenshots || []; if (!shots.length) return;
    let n = i;
    const d = dialog(`<div class="gm-lightbox"><img alt=""><button type="button" class="gm-lb prev" aria-label="Précédente">‹</button><button type="button" class="gm-lb next" aria-label="Suivante">›</button><button type="button" class="gm-ic gm-lb-close" data-close aria-label="Fermer">✕</button><small></small></div>`, 'gm-lightbox-dialog');
    const show = () => { d.querySelector('img').src = shots[n].full; d.querySelector('small').textContent = (n + 1) + ' / ' + shots.length; };
    d.addEventListener('click', e => { if (e.target.closest('.prev')) { n = (n + shots.length - 1) % shots.length; show(); } if (e.target.closest('.next')) { n = (n + 1) % shots.length; show(); } });
    d.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') { n = (n + shots.length - 1) % shots.length; show(); } if (e.key === 'ArrowRight') { n = (n + 1) % shots.length; show(); } });
    show();
  }

  function editor(g = null) {
    const l = g?.launch || { type: 'uri', target: '' };
    const field = (name, label, value, attrs = '') => `<label class="gm-field"><span>${label}</span><input name="${name}" value="${esc(value || '')}" ${attrs}></label>`;
    const image = (kind, label, hint) => `<div class="gm-field gm-image"><span>${label} <small>${hint}</small></span><div class="gm-image-row"><input name="${kind}" type="url" placeholder="https://… (vide : visuel de la fiche)" value="${esc(String(g?.[kind] || '').startsWith('upload:') ? '' : g?.[kind] || '')}"><label class="gm-btn sm">Fichier<input type="file" name="${kind}-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label></div>${String(g?.[kind] || '').startsWith('upload:') ? `<label class="gm-check"><input type="checkbox" name="${kind}-keep" checked> Garder le fichier envoyé</label>` : ''}</div>`;
    const d = dialog(`<form method="dialog" class="gm-form">
      <header><h2>${g ? 'Modifier le jeu' : 'Ajouter un jeu à la main'}</h2><button type="button" class="gm-ic" value="cancel" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body">
        ${field('title', 'Titre', g?.title, 'required maxlength="120" autofocus')}
        <div class="gm-row"><label class="gm-field"><span>Source</span><select name="source">${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}"${(g?.source || 'other') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="gm-field" data-steam><span>App ID Steam <small>ou lien du magasin</small></span><input name="externalId" value="${esc(g?.externalId || '')}" maxlength="400" placeholder="ex. 1145360"></label></div>
        <label class="gm-field"><span>État</span><select name="installed"><option value="yes"${g?.installed === false ? '' : ' selected'}>Installé sur ce PC</option><option value="no"${g?.installed === false ? ' selected' : ''}>Pas installé — garder sa trace</option></select></label>
        <fieldset><legend>Lancement</legend>
          <label class="gm-field"><span>Type</span><select name="launchType">${Object.entries(LAUNCH).map(([k, v]) => `<option value="${k}"${l.type === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="gm-field"><span data-target-label>Cible</span><div class="gm-image-row"><input name="target" value="${esc(l.target || '')}" maxlength="2000" spellcheck="false">${desktop ? '<button type="button" class="gm-btn sm" data-pick>Parcourir…</button>' : ''}</div></div>
          <div class="gm-row" data-exe>${field('args', 'Arguments', l.args, 'maxlength="1000" spellcheck="false" placeholder="ex. -fullscreen"')}${field('cwd', 'Dossier de lancement', l.cwd, 'maxlength="1000" spellcheck="false"')}</div>
          ${field('installDir', 'Dossier d’installation <small>(mesure du temps de jeu)</small>', g?.installDir, 'maxlength="1000" spellcheck="false" placeholder="C:\\Jeux\\MonJeu"')}
          <p class="gm-hint" data-launch-hint></p></fieldset>
        <fieldset><legend>Visuels <small>(vides : ceux de la fiche Steam)</small></legend>
          ${image('cover', 'Jaquette', 'portrait 600 × 900')}${image('hero', 'Bannière', 'paysage 1920 × 620')}${image('logo', 'Logo', 'PNG transparent')}</fieldset>
        ${field('tags', 'Mes étiquettes <small>(séparées par des virgules)</small>', (g?.tags || []).join(', '), 'maxlength="400"')}
        <label class="gm-field"><span>Notes</span><textarea name="notes" rows="3" maxlength="4000">${esc(g?.notes || '')}</textarea></label>
        <p class="gm-error" role="alert"></p>
      </div>
      <footer><button type="button" class="gm-btn" data-close>Annuler</button><button type="submit" class="gm-btn primary">${g ? 'Enregistrer' : 'Ajouter'}</button></footer></form>`, 'gm-editor');
    const f = d.querySelector('form'), $ = n => f.elements[n];
    const hints = { uri: 'Lien du lanceur : steam://rungameid/…, com.epicgames.launcher://apps/…?action=launch, uplay://launch/…, goggalaxy://…', exe: 'Chemin complet de l’exécutable (.exe), d’un raccourci (.lnk/.url) ou d’un script. Émulateur : l’exécutable de l’émulateur, la ROM en argument.', web: 'Adresse du jeu dans le navigateur (jeu web, GeForce NOW, Xbox Cloud…).' };
    const sync = () => {
      const t = $('launchType').value;
      f.querySelector('[data-exe]').hidden = t !== 'exe';
      f.querySelector('[data-launch-hint]').textContent = hints[t];
      f.querySelector('[data-target-label]').textContent = t === 'exe' ? 'Exécutable' : t === 'web' ? 'Adresse' : 'Lien';
      $('target').placeholder = t === 'exe' ? 'C:\\Jeux\\MonJeu\\jeu.exe' : t === 'web' ? 'https://…' : 'steam://rungameid/…';
      if (f.querySelector('[data-pick]')) f.querySelector('[data-pick]').hidden = t !== 'exe';
      const steam = $('source').value === 'steam';
      f.querySelector('[data-steam] span').innerHTML = steam ? 'App ID Steam <small>ou lien du magasin</small>' : 'Identifiant <small>(facultatif)</small>';
      $('externalId').placeholder = steam ? 'ex. 1145360' : '';
    };
    sync();
    f.addEventListener('change', e => {
      if (e.target.name === 'launchType' || e.target.name === 'source') sync();
      if (e.target.name === 'externalId' && $('source').value === 'steam') {
        const id = steamAppId(e.target.value); if (id) { e.target.value = id; if (!$('target').value) { $('launchType').value = 'uri'; $('target').value = 'steam://rungameid/' + id; sync(); } }
      }
      if (e.target.name === 'target' && $('launchType').value === 'uri' && !$('externalId').value) {
        const id = steamAppId(e.target.value); if (id && /^steam:/.test(e.target.value)) { $('source').value = 'steam'; $('externalId').value = id; sync(); }
      }
    });
    f.addEventListener('click', async e => {
      if (e.target.closest('[data-pick]')) {
        try {
          const r = await desktop.pick(); if (!r) return;
          $('launchType').value = 'exe'; $('target').value = r.launch.target; $('cwd').value = r.launch.cwd; if (!$('installDir').value) $('installDir').value = r.installDir; if (!$('title').value) $('title').value = r.title; $('installed').value = 'yes'; sync();
        } catch (err) { f.querySelector('.gm-error').textContent = err.message; }
      }
    });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = f.querySelector('[type=submit]'), error = f.querySelector('.gm-error'); btn.disabled = true; error.textContent = '';
      try {
        const type = $('launchType').value, source = $('source').value;
        const body = { title: $('title').value, source, externalId: source === 'steam' ? steamAppId($('externalId').value) || $('externalId').value : $('externalId').value,
          launch: { type, target: $('target').value, ...(type === 'exe' ? { args: $('args').value, cwd: $('cwd').value } : {}) },
          installDir: $('installDir').value, tags: $('tags').value, notes: $('notes').value, installed: $('installed').value === 'yes' };
        for (const k of ['cover', 'hero', 'logo']) body[k] = f.elements[k + '-keep']?.checked && !$(k).value ? g[k] : $(k).value;
        if (body.launch.target && type !== 'exe' && !/^[a-z][a-z0-9+.-]*:/i.test(body.launch.target)) throw Error(type === 'web' ? 'Adresse web invalide (https://…).' : 'Lien de lanceur invalide (ex. steam://rungameid/…).');
        let saved = g ? (await api('/' + g.id, { method: 'PATCH', body: JSON.stringify(body) })).game : (await api('', { method: 'POST', body: JSON.stringify(body) })).game;
        for (const k of ['cover', 'hero', 'logo']) {
          const file = f.elements[k + '-file'].files[0]; if (!file) continue;
          if (file.size > 8 * 1024 * 1024) throw Error('Image trop lourde (8 Mo au plus).');
          saved = (await api('/' + saved.id + '/image/' + k, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })).game;
        }
        replace(saved); d.close(); open(saved.id);
      } catch (err) { error.textContent = err.message; btn.disabled = false; }
    });
  }

  // Détection manuelle : même scan que l'automatique, avec le détail et les programmes à confirmer.
  async function scan() {
    const d = dialog(`<div class="gm-form"><header><h2>Jeux de ce PC</h2><button type="button" class="gm-ic" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body"><p class="gm-loading">Recherche : Steam, Epic Games, GOG, Ubisoft Connect, Riot, dossiers de jeux, Game Bar de Windows et programmes installés…</p></div>
      <footer><span class="gm-bar-push"></span><button type="button" class="gm-btn" data-close>Fermer</button><button type="button" class="gm-btn primary" data-import hidden>Ajouter la sélection</button></footer></div>`, 'gm-scan');
    const bodyEl = d.querySelector('.gm-form-body');
    let r;
    try { r = await runScan({ silent: false }); } catch (e) { bodyEl.innerHTML = `<p class="gm-error">${esc(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))}</p>`; return; }
    if (!d.open) return;
    if (r?.note) { bodyEl.innerHTML = `<p class="gm-muted">${esc(r.note)}</p>`; return; }
    const sug = r.suggestions || [];
    bodyEl.innerHTML = `<div class="gm-scan-sum"><div><b>${r.found}</b><small>jeux détectés</small></div><div><b>${r.added}</b><small>ajoutés</small></div><div><b>${r.uninstalled}</b><small>désinstallés</small></div></div>
      <p class="gm-muted">Les jeux déjà présents gardent leurs réglages ; un jeu qui n’est plus sur le PC passe en « Désinstallé » et garde son historique. Les fiches (visuels, avis, bandes-annonces) se complètent en arrière-plan.${(settings.folders || []).length ? '' : ' Dossiers parcourus : C:\\Jeux, C:\\Games (et D:, E:, F:) — modifiables dans les réglages.'}</p>
      ${(r.errors || []).length ? `<p class="gm-error">${r.errors.map(esc).join('<br>')}</p>` : ''}
      ${sug.length ? `<h3 class="gm-sub-h">Autres programmes installés <small>— cochez ceux qui sont des jeux</small></h3><ul class="gm-found">${sug.map((g, i) => `<li><label class="gm-check"><input type="checkbox" data-i="${i}"><span class="gm-found-title">${esc(g.title)}</span>${g.publisher ? `<small>${esc(g.publisher)}</small>` : ''}</label></li>`).join('')}</ul>
        <p class="gm-hint">Ceux que Steam reconnaît comme jeux sont ajoutés tout seuls dans quelques instants.</p>` : ''}`;
    const btn = d.querySelector('[data-import]'); btn.hidden = !sug.length; btn.disabled = true;
    d.addEventListener('change', () => { const n = d.querySelectorAll('[data-i]:checked').length; btn.disabled = !n; btn.textContent = n ? 'Ajouter ' + n + ' jeu' + (n > 1 ? 'x' : '') : 'Ajouter la sélection'; });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const pick = [...d.querySelectorAll('[data-i]:checked')].map(c => ({ ...sug[Number(c.dataset.i)], autoTitle: true }));
        const res = await api('/import', { method: 'POST', body: JSON.stringify({ games: pick, manual: true }) });
        take(res); d.close(); paint(); toast(res.added + ' jeu' + (res.added > 1 ? 'x' : '') + ' ajouté' + (res.added > 1 ? 's' : '') + '.');
      } catch (e) { toast(e.message); btn.disabled = false; }
    });
  }

  function settingsDialog() {
    const s = settings;
    const d = dialog(`<form method="dialog" class="gm-form"><header><h2>Réglages de la bibliothèque</h2><button type="button" class="gm-ic" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body">
        <fieldset><legend>Détection sur ce PC</legend>
          <label class="gm-check"><input type="checkbox" name="autoScan"${s.autoScan !== false ? ' checked' : ''}> Détecter automatiquement (au démarrage de l’application Windows, puis toutes les 6 h)</label>
          <label class="gm-check"><input type="checkbox" name="autoTrack"${s.autoTrack !== false ? ' checked' : ''}> Compter le temps de jeu des jeux lancés hors de Cockpit (Epic, GOG, Riot, raccourcis…) tant que l’application Windows est ouverte</label>
          <label class="gm-field"><span>Dossiers de jeux <small>(un par ligne ; chaque sous-dossier avec un .exe est un jeu)</small></span><textarea name="folders" rows="3" spellcheck="false" placeholder="C:\\Jeux&#10;D:\\Games">${esc((s.folders || []).join('\n'))}</textarea></label>
          <p class="gm-hint">Vide : C:\\Jeux, C:\\Games (et sur D:, E:, F:) et les jeux itch.io. Toujours détectés : Steam, Epic Games, GOG, Ubisoft Connect, Riot (LoL, TFT, VALORANT), Game Bar de Windows, programmes installés (EA app, Battle.net, lanceurs propres).</p></fieldset>
        <fieldset><legend>Steam</legend>
          <p class="gm-muted">Sans rien configurer : jeux installés, temps de jeu et jeux déjà joués avec ce compte (lus sur le PC). Pour <b>tout le catalogue</b>, même jamais lancé, ajoutez une clé Steam Web API (<a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a>) ; elle reste sur le serveur.</p>
          <div class="gm-row"><label class="gm-field"><span>SteamID64 <small>(trouvé par la détection)</small></span><input name="steamId" value="${esc(s.steamId || '')}" inputmode="numeric" maxlength="17" placeholder="7656119…"></label>
            <label class="gm-field"><span>Clé Web API ${s.steamKeyFromEnv ? '<small>(fournie par le serveur)</small>' : ''}</span><input name="steamApiKey" type="password" autocomplete="off" placeholder="${s.steamKey ? '•••••••• configurée — vide pour garder' : '32 caractères'}" maxlength="64"></label></div>
          <div class="gm-actions">${s.steamKey && !s.steamKeyFromEnv ? '<label class="gm-check"><input type="checkbox" name="dropKey"> Supprimer la clé</label>' : ''}<button type="button" class="gm-btn sm" data-sync${s.steamKey ? '' : ' disabled'}>${ICONS.download} Importer ma bibliothèque Steam</button>${s.steamSyncedAt ? `<small class="gm-muted">Dernier import : ${esc(formatLastPlayed(s.steamSyncedAt))}</small>` : ''}</div></fieldset>
        <fieldset><legend>Fiches</legend>
          <div class="gm-actions"><button type="button" class="gm-btn sm" data-refresh>${ICONS.refresh} Recouper toutes les fiches</button>${s.ignored ? `<button type="button" class="gm-btn sm" data-unignore>Réafficher ${s.ignored} jeu${s.ignored > 1 ? 'x' : ''} retiré${s.ignored > 1 ? 's' : ''}</button>` : ''}</div>
          <p class="gm-hint">Visuels, descriptions, avis et bandes-annonces : magasin Steam (y compris pour les jeux d’autres sources, associés par leur nom) ; note des joueurs et jaquettes des jeux absents de Steam : Backloggd.</p></fieldset>
        <p class="gm-error" role="alert"></p>
      </div>
      <footer><button type="button" class="gm-btn" data-close>Annuler</button><button type="submit" class="gm-btn primary">Enregistrer</button></footer></form>`, 'gm-settings');
    const f = d.querySelector('form'), err = f.querySelector('.gm-error');
    const save = async () => {
      const body = { autoScan: f.elements.autoScan.checked, autoTrack: f.elements.autoTrack.checked, folders: f.elements.folders.value.split(/\r?\n/).map(x => x.trim()).filter(Boolean), steamId: f.elements.steamId.value.trim() };
      if (f.elements.steamApiKey.value.trim()) body.steamApiKey = f.elements.steamApiKey.value.trim();
      else if (f.elements.dropKey?.checked) body.steamApiKey = '';
      const r = await api('/settings', { method: 'PUT', body: JSON.stringify(body) }); settings = r.settings; sendWatch(); return r;
    };
    f.addEventListener('click', async e => {
      const b = e.target.closest('[data-sync],[data-refresh],[data-unignore]'); if (!b) return;
      b.disabled = true; err.textContent = '';
      try {
        if (b.matches('[data-sync]')) { await save(); const r = await api('/steam/sync', { method: 'POST' }); take(r); paint(); toast('Steam : ' + r.owned + ' jeux possédés, ' + r.added + ' ajouté' + (r.added > 1 ? 's' : '') + '.'); }
        if (b.matches('[data-refresh]')) { take(await api('/refresh', { method: 'POST' })); full.clear(); paint(); toast('Les fiches se mettent à jour en arrière-plan.'); }
        if (b.matches('[data-unignore]')) { settings = (await api('/settings', { method: 'PUT', body: JSON.stringify({ clearIgnored: true }) })).settings; b.remove(); toast('Les jeux retirés reviendront à la prochaine détection.'); }
      } catch (x) { err.textContent = x.message; }
      b.disabled = false;
    });
    f.addEventListener('submit', async e => {
      e.preventDefault(); err.textContent = '';
      try { await save(); d.close(); paint(); toast('Réglages enregistrés.'); } catch (x) { err.textContent = x.message; }
    });
  }

  // --- Événements -------------------------------------------------------------------------------------------------
  function onClick(e) {
    // Clic hors du panneau Filtres : il se referme (le bouton Filtres le bascule lui-même).
    if (view.panel && !e.target.closest('.gm-fpanel, [data-gm="panel"]')) { view.panel = false; queueMicrotask(paint); }
    const b = e.target.closest('[data-gm]'); if (!b || b.disabled) return;
    const id = b.dataset.id, act = b.dataset.gm;
    if (act === 'open') open(id);
    else if (act === 'home') home();
    else if (act === 'retry') enter(true);
    else if (act === 'play') play(id);
    else if (act === 'add') addGame();
    else if (act === 'edit') editor(byId(id));
    else if (act === 'scan') scan();
    else if (act === 'settings') settingsDialog();
    else if (act === 'fav') patch(id, { favorite: !byId(id)?.favorite }).catch(err => toast(err.message));
    else if (act === 'delete') remove(id).catch(err => toast(err.message));
    else if (act === 'filter') { view.filter = id; store.set('filter', id); paint(); }
    else if (act === 'order') { view.reverse = !view.reverse; store.set('reverse', view.reverse); paint(); }
    else if (act === 'reset') { Object.assign(view, { source: '', status: '', rating: '' }); for (const k of ['source', 'status', 'rating']) store.set(k, view[k]); paint(); }
    else if (act === 'panel') { view.panel = !view.panel; paint(); }
    else if (act === 'see') { view.panel = false; if (view.selected) home(); else paint(); }
    else if (act === 'clear') { view[id] = ''; store.set(id, ''); paint(); }
    else if (act === 'pick') { const k = b.dataset.kind; view[k] = view[k] === id ? '' : id; store.set(k, view[k]); paint(); }
    else if (act === 'stars') { const v = 'min:' + Number(id) * 2; view.rating = view.rating === v ? '' : v; store.set('rating', view.rating); paint(); }
    else if (act === 'match') matchGame(byId(id));
    else if (act === 'refresh') { b.disabled = true; details(id, '/refresh', 'POST').then(d => { b.disabled = false; if (d) toast(d.stale ? 'Le magasin Steam ne répond pas. La fiche reste inchangée.' : 'Fiche mise à jour.'); }); }
    else if (act === 'shot') lightbox(byId(id), Number(b.dataset.v));
    else if (act === 'rate') {
      // À la souris, la moitié gauche d'une étoile donne une demi-étoile. Au doigt et au clavier, l'étoile est entière ;
      // un second appui sur la même étoile donne la demie (« effacer » retire la note).
      const v = Number(b.dataset.v), r = b.getBoundingClientRect(), now = Number(byId(id)?.rating) || 0;
      const mouse = e.detail > 0 && matchMedia('(hover:hover)').matches, half = v && (mouse ? e.clientX < r.left + r.width / 2 : now === v * 2);
      const next = v ? v * 2 - (half ? 1 : 0) : 0;
      patch(id, { rating: mouse && next === now ? 0 : next }).catch(err => toast(err.message));
    }
  }
  function onInput(e) {
    if (e.target.id === 'gm-query') { view.query = e.target.value; if (view.selected) { view.selected = ''; store.set('selected', ''); closeLayer('jeu'); } paint(); }
  }
  function onChange(e) {
    if (e.target.id === 'gm-sort' || e.target.id === 'gm-sort-panel') { view.sort = e.target.value; store.set('sort', view.sort); paint(); }
    if (e.target.dataset.gmStatus) patch(e.target.dataset.gmStatus, { status: e.target.value }).catch(err => toast(err.message));
  }
  // Visuel absent (vieux jeu Steam sans jaquette…) : repli sur la bannière, puis sur les initiales.
  let repaint = 0;
  function onError(e) {
    const media = e.target; if (!media.matches('.gm-hero-video,.gm-art img,.gm-logo,.gm-shots img')) return;
    if (media.closest('.gm-shots')) { if (media.dataset.fallback) { media.src = media.dataset.fallback; media.removeAttribute('data-fallback'); } return; }
    broken.add(media.getAttribute('src')); repaint ||= setTimeout(() => { repaint = 0; paint(); }, 60); // plusieurs échecs, un seul rendu
  }
  function onKey(e) {
    if (e.key === 'Escape' && view.panel && !document.querySelector('dialog[open]')) { e.preventDefault(); view.panel = false; paint(); root.querySelector('[data-gm="panel"]')?.focus(); return; }
    if (e.key === 'Escape' && view.selected && !document.querySelector('dialog[open]') && !e.target.matches('input,textarea,select')) { e.preventDefault(); home(); }
    if (e.key === '/' && !e.target.matches('input,textarea,select') && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopPropagation(); root.querySelector('#gm-query')?.focus(); }
  }

  function enter(again = false) {
    const el = document.getElementById('games-root');
    if (!el || el === root && !again) return;
    root = el;
    if (!el.dataset.gmBound) { el.dataset.gmBound = '1'; el.addEventListener('click', onClick); el.addEventListener('input', onInput); el.addEventListener('change', onChange); el.addEventListener('error', onError, true); }
    if (!again) document.addEventListener('keydown', onKey, true);
    if (view.selected) openLayer('jeu', home);
    paint();
    // CO-163 : une coupure n'efface plus la bibliothèque déjà affichée.
    load().then(() => { paint(); syncSessions(); if (view.selected && !full.has(view.selected)) details(view.selected); })
      .catch(e => { if (!root) return; if (loaded) toast(fault(e)); else window.HD.morph(root, `<div class="gm-empty"><h2>Bibliothèque indisponible</h2><p>${esc(fault(e))}</p><div class="gm-empty-actions"><button type="button" class="gm-btn" data-gm="retry">Réessayer</button></div></div>`); });
  }
  function leave() {
    if (!root) return;
    document.removeEventListener('keydown', onKey, true);
    clearTimeout(pollTimer); closeLayer('jeu');
    root = null;
  }
  return { enter, leave, html: () => '<div id="games-root" class="gm-root" data-morph-keep></div>' };
}
