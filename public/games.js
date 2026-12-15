// CO-115 : page « Jeux » de Cockpit — un lanceur façon Steam pour tous les jeux, quelle que soit leur source.
// Bibliothèque sur le serveur (/api/games) ; lancement, détection des jeux installés et temps de jeu par l'application
// Windows (window.metaDesktop.games, desktop-games.cjs). Dans un navigateur, les jeux web et les liens de lanceurs
// (steam://…) restent jouables ; un exécutable demande l'application Windows.
// #games-root porte data-morph-keep : les rafraîchissements de Cockpit ne recréent pas la page.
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
  back: svg('<path d="m15 6-6 6 6 6"/>'), clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 16),
  cal: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>', 16),
  pad: svg('<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 10.5v4m-2-2h4m6-.5h.01m3 1.5h.01"/>', 16),
  folder: svg('<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>', 16),
  grid: svg('<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>', 16),
  windows: svg('<path d="M3 5.5 10.5 4.5v7H3zM12 4.3 21 3v8.5h-9zM3 12.5h7.5v7L3 18.5zM12 12.5h9V21l-9-1.3z" fill="currentColor" stroke="none"/>', 16),
};
export const SOURCES = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG', ubisoft: 'Ubisoft Connect', ea: 'EA App', battlenet: 'Battle.net', xbox: 'Xbox / Game Pass', itch: 'itch.io', emulator: 'Émulateur', web: 'Jeu web', other: 'Autre' };
const LAUNCH = { uri: 'Lien de lanceur (steam://…)', exe: 'Exécutable ou raccourci', web: 'Page web' };
const SORTS = { recent: 'Joué récemment', name: 'Nom', playtime: 'Temps de jeu', added: 'Ajout récent' };
const FILTERS = { all: 'Tous', favorites: 'Favoris', played: 'Joués', installed: 'Sur ce PC' };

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
export function filterGames(games, { query = '', filter = 'all', source = '', sort = 'recent' } = {}) {
  const q = fold(query).trim();
  const out = games.filter(g => !g.hidden || filter === 'hidden')
    .filter(g => !q || fold(g.title).includes(q) || (g.tags || []).some(t => fold(t).includes(q)))
    .filter(g => !source || g.source === source)
    .filter(g => filter === 'favorites' ? g.favorite : filter === 'played' ? g.playtime > 0 || g.lastPlayed : filter === 'installed' ? g.launch?.type === 'exe' || !!g.installDir : true);
  const byName = (a, b) => a.title.localeCompare(b.title, 'fr', { sensitivity: 'base', numeric: true });
  const time = v => Date.parse(v) || 0;
  const cmp = { name: byName, playtime: (a, b) => (b.playtime || 0) - (a.playtime || 0) || byName(a, b), added: (a, b) => time(b.addedAt) - time(a.addedAt) || byName(a, b),
    recent: (a, b) => time(b.lastPlayed) - time(a.lastPlayed) || byName(a, b) }[sort] || byName;
  return out.sort(cmp);
}
// Lien du magasin Steam, « steam://rungameid/… » ou simple numéro → identifiant de l'application Steam.
export function steamAppId(value) {
  const s = String(value || '').trim();
  return (/^\d{1,10}$/.exec(s) || /store\.steampowered\.com\/app\/(\d+)/.exec(s) || /steam:\/\/(?:rungameid|run|launch)\/(\d+)/.exec(s) || /steamcommunity\.com\/app\/(\d+)/.exec(s) || [])[1] || (/^\d+$/.test(s) ? s : '');
}
// Ce qu'il faut pour jouer ici : l'application Windows pour un exécutable, sinon le navigateur suffit.
export function playability(game, desktop) {
  const l = game?.launch || {};
  if (!l.target) return { ok: false, reason: 'Lancement à configurer' };
  if (desktop) return { ok: true };
  if (l.type === 'exe') return { ok: false, reason: 'Via l’app Windows' };
  return { ok: true };
}
const initials = t => String(t || '?').split(/\s+/).filter(Boolean).slice(0, 3).map(w => w[0]).join('').toUpperCase();

export function createGamesUI({ toast = () => {} } = {}) {
  const desktop = typeof window !== 'undefined' ? window.metaDesktop?.games : null;
  let root = null, games = [], loaded = false, loading = null, running = new Set(), syncing = false;
  const view = { query: '', filter: store.get('filter', 'all'), source: store.get('source', ''), sort: store.get('sort', 'recent'), selected: store.get('selected', '') };
  if (!FILTERS[view.filter]) view.filter = 'all';
  if (!SORTS[view.sort]) view.sort = 'recent';

  async function api(path, options = {}) {
    const res = await fetch('/api/games' + path, { cache: 'no-store', ...options, headers: { ...(options.body && !(options.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(data.error || 'Erreur ' + res.status);
    return data;
  }
  async function load() {
    loading ||= api('').then(d => { games = d.games || []; loaded = true; }).finally(() => { loading = null; });
    return loading;
  }
  const byId = id => games.find(g => g.id === id);
  const replace = g => { const i = games.findIndex(x => x.id === g.id); if (i < 0) games.push(g); else games[i] = g; };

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
  if (desktop) {
    desktop.onChange(state => { running = new Set(state.running || []); if (state.pending) syncSessions(); if (root) paint(); });
    desktop.state().then(s => { running = new Set((s.running || []).map(r => r.id)); if (s.pending) syncSessions(); }).catch(() => {});
  }

  // --- Rendu ------------------------------------------------------------------------------------------------------
  // Visuel avec repli : jaquette → bannière horizontale (Steam) → initiales sur dégradé.
  function art(g, kind, cls) {
    const src = g.images?.[kind] || '', fb = kind === 'cover' ? g.images?.header || '' : kind === 'hero' ? g.images?.header || g.images?.cover || '' : '';
    const hue = [...String(g.title)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    return `<span class="gm-art ${cls}${src || fb ? '' : ' no-img'}" style="--gm-hue:${hue}"><span class="gm-art-fallback" aria-hidden="true"><b>${esc(initials(g.title))}</b><small>${esc(g.title)}</small></span>${src || fb ? `<img src="${esc(src || fb)}"${src && fb ? ` data-fallback="${esc(fb)}"` : ''} alt="" loading="lazy" decoding="async">` : ''}</span>`;
  }
  const badge = g => `<span class="gm-badge gm-src-${esc(g.source)}">${esc(SOURCES[g.source] || 'Autre')}</span>`;
  const isRunning = g => running.has(g.id);
  function playButton(g, big = false) {
    const p = playability(g, !!desktop);
    if (isRunning(g)) return `<button type="button" class="gm-play is-running${big ? ' big' : ''}" disabled>${ICONS.pad}<span>En cours</span></button>`;
    return `<button type="button" class="gm-play${big ? ' big' : ''}" data-gm="play" data-id="${esc(g.id)}" ${p.ok ? '' : `disabled title="${esc(p.reason)}"`}>${ICONS.play}<span>${p.ok ? 'Jouer' : esc(p.reason)}</span></button>`;
  }

  function sidebar(list) {
    const favs = list.filter(g => g.favorite), item = g => `<li><button type="button" class="gm-item${view.selected === g.id ? ' is-on' : ''}" data-gm="open" data-id="${esc(g.id)}">${art(g, 'cover', 'gm-thumb')}<span class="gm-item-title">${esc(g.title)}</span>${isRunning(g) ? '<span class="gm-live" title="En cours"></span>' : ''}</button></li>`;
    const sources = [...new Set(games.map(g => g.source))].sort((a, b) => (SOURCES[a] || a).localeCompare(SOURCES[b] || b, 'fr'));
    return `<aside class="gm-side" aria-label="Bibliothèque">
      <header class="gm-side-head"><button type="button" class="gm-home${view.selected ? '' : ' is-on'}" data-gm="home">${ICONS.grid}<span>Bibliothèque</span><small>${games.filter(g => !g.hidden).length}</small></button>
        ${desktop ? `<button type="button" class="gm-ic" data-gm="scan" title="Détecter les jeux installés sur ce PC" aria-label="Détecter les jeux installés">${ICONS.scan}</button>` : ''}
        <button type="button" class="gm-ic" data-gm="add" title="Ajouter un jeu" aria-label="Ajouter un jeu">${ICONS.plus}</button></header>
      <label class="gm-search">${ICONS.search}<span class="gm-sr">Rechercher un jeu</span><input id="gm-query" type="search" placeholder="Rechercher" value="${esc(view.query)}" autocomplete="off" maxlength="80"></label>
      <div class="gm-filters" role="group" aria-label="Filtre">${Object.entries(FILTERS).filter(([k]) => k !== 'installed' || desktop).map(([k, v]) => `<button type="button" class="gm-chip${view.filter === k ? ' is-on' : ''}" data-gm="filter" data-id="${k}" aria-pressed="${view.filter === k}">${v}</button>`).join('')}</div>
      ${sources.length > 1 ? `<label class="gm-sr" for="gm-source">Source</label><select id="gm-source" class="gm-select"><option value="">Toutes les sources</option>${sources.map(s => `<option value="${esc(s)}"${view.source === s ? ' selected' : ''}>${esc(SOURCES[s] || s)}</option>`).join('')}</select>` : ''}
      <div class="gm-list">${favs.length && view.filter !== 'favorites' ? `<h3>Favoris <small>${favs.length}</small></h3><ul>${favs.map(item).join('')}</ul>` : ''}
        <h3>${esc(FILTERS[view.filter])} <small>${list.length}</small></h3><ul>${list.map(item).join('') || '<li class="gm-none">Aucun jeu</li>'}</ul></div>
    </aside>`;
  }

  function library(list) {
    if (!games.length) return `<div class="gm-empty"><div class="gm-empty-art">${svg('<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 10.5v4m-2-2h4m6-.5h.01m3 1.5h.01"/>', 54)}</div>
      <h2>Votre bibliothèque est vide</h2><p>Rassemblez ici tous vos jeux : Steam, Epic, GOG, Ubisoft, émulateurs, exécutables ou jeux web.</p>
      <div class="gm-empty-actions">${desktop ? `<button type="button" class="gm-btn primary" data-gm="scan">${ICONS.scan} Détecter les jeux de ce PC</button>` : ''}<button type="button" class="gm-btn${desktop ? '' : ' primary'}" data-gm="add">${ICONS.plus} Ajouter un jeu</button></div>
      ${desktop ? '' : '<p class="gm-hint">Dans l’application Windows de Cockpit, les jeux installés sont détectés et lancés directement.</p>'}</div>`;
    const recent = filterGames(games, { sort: 'recent' }).filter(g => g.lastPlayed).slice(0, 6);
    return `<div class="gm-scroll">
      ${recent.length && !view.query && view.filter === 'all' && !view.source ? `<section class="gm-shelf" aria-label="Récemment joués"><h2>Récemment joués</h2><div class="gm-recent">${recent.map((g, i) => `<button type="button" class="gm-capsule${i === 0 ? ' first' : ''}" data-gm="open" data-id="${esc(g.id)}">${art(g, i === 0 ? 'hero' : 'cover', 'gm-capsule-art')}<span class="gm-capsule-meta"><b>${esc(g.title)}</b><small>${esc(formatLastPlayed(g.lastPlayed))}</small></span></button>`).join('')}</div></section>` : ''}
      <section aria-label="Tous les jeux"><header class="gm-grid-head"><h2>${view.query ? 'Résultats' : FILTERS[view.filter] === 'Tous' ? 'Tous les jeux' : esc(FILTERS[view.filter])} <small>${list.length}</small></h2>
        <label class="gm-sort">Trier par <select id="gm-sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${view.sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label></header>
      <div class="gm-grid">${list.map(g => `<div class="gm-card${isRunning(g) ? ' is-running' : ''}"><button type="button" class="gm-card-open" data-gm="open" data-id="${esc(g.id)}" aria-label="${esc(g.title)}">${art(g, 'cover', 'gm-cover')}</button>
        ${playability(g, !!desktop).ok && !isRunning(g) ? `<button type="button" class="gm-card-play" data-gm="play" data-id="${esc(g.id)}" aria-label="Jouer à ${esc(g.title)}" title="Jouer">${ICONS.play}</button>` : ''}
        ${g.favorite ? `<span class="gm-card-fav" aria-label="Favori">${ICONS.star}</span>` : ''}${isRunning(g) ? '<span class="gm-card-live">En cours</span>' : ''}
        <span class="gm-card-title">${esc(g.title)}</span></div>`).join('') || '<p class="gm-none">Aucun jeu ne correspond.</p>'}</div></section></div>`;
  }

  function detail(g) {
    const l = g.launch || {};
    return `<div class="gm-scroll gm-detail">
      <section class="gm-hero">${art(g, 'hero', 'gm-hero-art')}<span class="gm-hero-shade"></span>
        <button type="button" class="gm-back" data-gm="home">${ICONS.back}<span>Bibliothèque</span></button>
        <div class="gm-hero-title">${g.images?.logo ? `<img class="gm-logo" src="${esc(g.images.logo)}" alt="${esc(g.title)}" data-logo-fallback>` : ''}<h1${g.images?.logo ? ' hidden' : ''}>${esc(g.title)}</h1></div></section>
      <div class="gm-bar">${playButton(g, true)}
        <div class="gm-stat">${ICONS.cal}<span><small>Dernière partie</small><b>${esc(formatLastPlayed(g.lastPlayed))}</b></span></div>
        <div class="gm-stat">${ICONS.clock}<span><small>Temps de jeu</small><b>${esc(formatPlaytime(g.playtime))}</b></span></div>
        <div class="gm-stat">${ICONS.pad}<span><small>Source</small><b>${esc(SOURCES[g.source] || 'Autre')}</b></span></div>
        <span class="gm-bar-push"></span>
        <button type="button" class="gm-ic${g.favorite ? ' is-on' : ''}" data-gm="fav" data-id="${esc(g.id)}" aria-pressed="${!!g.favorite}" title="${g.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-label="Favori">${ICONS.star}</button>
        <button type="button" class="gm-ic" data-gm="edit" data-id="${esc(g.id)}" title="Modifier" aria-label="Modifier">${ICONS.edit}</button>
        <button type="button" class="gm-ic" data-gm="delete" data-id="${esc(g.id)}" title="Retirer de la bibliothèque" aria-label="Retirer">${ICONS.trash}</button></div>
      <div class="gm-info">
        <section class="gm-panel"><h3>Notes</h3>${g.notes ? `<p class="gm-notes">${esc(g.notes)}</p>` : '<p class="gm-muted">Aucune note. « Modifier » pour en ajouter (codes, sauvegardes, configuration…).</p>'}
          ${(g.tags || []).length ? `<div class="gm-tags">${g.tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</section>
        <section class="gm-panel"><h3>Lancement</h3><dl>
          <dt>Type</dt><dd>${esc(LAUNCH[l.type] || '—')}</dd>
          <dt>Cible</dt><dd class="gm-mono">${esc(l.target || 'À configurer')}</dd>
          ${l.args ? `<dt>Arguments</dt><dd class="gm-mono">${esc(l.args)}</dd>` : ''}
          ${g.installDir ? `<dt>Dossier</dt><dd class="gm-mono">${esc(g.installDir)}</dd>` : ''}
          <dt>Sessions</dt><dd>${Number(g.sessions) || 0}</dd>
          <dt>Ajouté</dt><dd>${esc(formatLastPlayed(g.addedAt))}</dd></dl>
          ${!desktop && l.type === 'exe' ? `<p class="gm-hint">${ICONS.windows} Ouvrez Cockpit dans l’application Windows pour lancer cet exécutable.</p>` : ''}
          ${desktop && l.type !== 'web' && !g.installDir ? '<p class="gm-hint">Indiquez le dossier d’installation pour mesurer le temps de jeu.</p>' : ''}</section>
      </div></div>`;
  }

  function paint() {
    if (!root) return;
    const list = filterGames(games, view), sel = view.selected && byId(view.selected);
    if (view.selected && !sel && loaded) { view.selected = ''; store.set('selected', ''); }
    const focus = document.activeElement?.id, caret = document.activeElement?.selectionStart;
    root.classList.toggle('has-selection', !!sel);
    root.innerHTML = loaded ? sidebar(list) + `<main class="gm-main">${sel ? detail(sel) : library(list)}</main>` : '<p class="gm-loading">Chargement de la bibliothèque…</p>';
    if (focus) { const el = root.querySelector('#' + focus); if (el) { el.focus({ preventScroll: true }); if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret); } }
  }

  // --- Actions ----------------------------------------------------------------------------------------------------
  async function play(id) {
    const g = byId(id); if (!g) return;
    const p = playability(g, !!desktop); if (!p.ok) return toast(p.reason);
    try {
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
    const g = byId(id); if (!g || !confirm('Retirer « ' + g.title + ' » de la bibliothèque ? (Le jeu n’est pas désinstallé.)')) return;
    await api('/' + id, { method: 'DELETE' }); games = games.filter(x => x.id !== id); view.selected = ''; store.set('selected', ''); paint();
  }
  function open(id) { view.selected = id; store.set('selected', id); paint(); root?.querySelector('.gm-main .gm-scroll')?.scrollTo(0, 0); }

  // --- Fenêtres : ajout/modification, détection -------------------------------------------------------------------
  function dialog(html, cls = '') {
    const d = document.createElement('dialog'); d.className = 'gm-dialog ' + cls; d.innerHTML = html;
    document.body.appendChild(d); d.addEventListener('close', () => d.remove()); d.showModal(); return d;
  }
  function editor(g = null) {
    const l = g?.launch || { type: 'uri', target: '' };
    const field = (name, label, value, attrs = '') => `<label class="gm-field"><span>${label}</span><input name="${name}" value="${esc(value || '')}" ${attrs}></label>`;
    const image = (kind, label, hint) => `<div class="gm-field gm-image"><span>${label} <small>${hint}</small></span><div class="gm-image-row"><input name="${kind}" type="url" placeholder="https://… (vide : visuel par défaut)" value="${esc(String(g?.[kind] || '').startsWith('upload:') ? '' : g?.[kind] || '')}"><label class="gm-btn sm">Fichier<input type="file" name="${kind}-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label></div>${String(g?.[kind] || '').startsWith('upload:') ? `<label class="gm-check"><input type="checkbox" name="${kind}-keep" checked> Garder le fichier envoyé</label>` : ''}</div>`;
    const d = dialog(`<form method="dialog" class="gm-form">
      <header><h2>${g ? 'Modifier le jeu' : 'Ajouter un jeu'}</h2><button type="button" class="gm-ic" value="cancel" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body">
        ${field('title', 'Titre', g?.title, 'required maxlength="120" autofocus')}
        <div class="gm-row"><label class="gm-field"><span>Source</span><select name="source">${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}"${(g?.source || 'other') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="gm-field" data-steam><span>App ID Steam <small>ou lien du magasin</small></span><input name="externalId" value="${esc(g?.externalId || '')}" maxlength="200" placeholder="ex. 1145360"></label></div>
        <fieldset><legend>Lancement</legend>
          <label class="gm-field"><span>Type</span><select name="launchType">${Object.entries(LAUNCH).map(([k, v]) => `<option value="${k}"${l.type === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="gm-field"><span data-target-label>Cible</span><div class="gm-image-row"><input name="target" value="${esc(l.target || '')}" maxlength="2000" spellcheck="false">${desktop ? '<button type="button" class="gm-btn sm" data-pick>Parcourir…</button>' : ''}</div></div>
          <div class="gm-row" data-exe>${field('args', 'Arguments', l.args, 'maxlength="1000" spellcheck="false" placeholder="ex. -fullscreen"')}${field('cwd', 'Dossier de lancement', l.cwd, 'maxlength="1000" spellcheck="false"')}</div>
          ${field('installDir', 'Dossier d’installation <small>(mesure du temps de jeu)</small>', g?.installDir, 'maxlength="1000" spellcheck="false" placeholder="C:\\Jeux\\MonJeu"')}
          <p class="gm-hint" data-launch-hint></p></fieldset>
        <fieldset><legend>Visuels</legend>
          ${image('cover', 'Jaquette', 'portrait 600 × 900')}${image('hero', 'Bannière', 'paysage 1920 × 620')}${image('logo', 'Logo', 'PNG transparent')}</fieldset>
        ${field('tags', 'Étiquettes <small>(séparées par des virgules)</small>', (g?.tags || []).join(', '), 'maxlength="400"')}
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
      if (e.target.closest('[data-close]')) { d.close(); return; }
      if (e.target.closest('[data-pick]')) {
        try {
          const r = await desktop.pick(); if (!r) return;
          $('launchType').value = 'exe'; $('target').value = r.launch.target; $('cwd').value = r.launch.cwd; if (!$('installDir').value) $('installDir').value = r.installDir; if (!$('title').value) $('title').value = r.title; sync();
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
          installDir: $('installDir').value, tags: $('tags').value, notes: $('notes').value };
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

  async function scan() {
    const d = dialog(`<div class="gm-form"><header><h2>Jeux installés sur ce PC</h2><button type="button" class="gm-ic" data-close aria-label="Fermer">✕</button></header>
      <div class="gm-form-body"><p class="gm-loading">Recherche dans Steam, Epic Games, GOG et Ubisoft Connect…</p></div>
      <footer><button type="button" class="gm-btn" data-close>Fermer</button><button type="button" class="gm-btn primary" data-import disabled>Importer</button></footer></div>`, 'gm-scan');
    d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); });
    let found = [];
    try { const r = await desktop.scan(); found = r.games || []; if (r.note) d.querySelector('.gm-form-body').innerHTML = `<p class="gm-muted">${esc(r.note)}</p>`; }
    catch (e) { d.querySelector('.gm-form-body').innerHTML = `<p class="gm-error">${esc(e.message)}</p>`; return; }
    if (!d.open) return;
    const key = g => g.source + ':' + String(g.externalId || '').toLowerCase(), known = new Set(games.map(key));
    found.sort((a, b) => a.title.localeCompare(b.title, 'fr', { sensitivity: 'base' }));
    const fresh = found.filter(g => !known.has(key(g)));
    if (!found.length) { d.querySelector('.gm-form-body').innerHTML = '<p class="gm-muted">Aucun jeu détecté. Ajoutez-les à la main avec « + » (exécutable, émulateur, lien de lanceur…).</p>'; return; }
    d.querySelector('.gm-form-body').innerHTML = `<p class="gm-muted">${found.length} jeu${found.length > 1 ? 'x' : ''} trouvé${found.length > 1 ? 's' : ''}, dont ${fresh.length} nouveau${fresh.length > 1 ? 'x' : ''}. Les jeux déjà présents gardent leurs réglages ; leur chemin est mis à jour.</p>
      <label class="gm-check gm-all"><input type="checkbox" data-all checked> Tout sélectionner</label>
      <ul class="gm-found">${found.map((g, i) => `<li><label class="gm-check"><input type="checkbox" data-i="${i}" checked><span class="gm-found-title">${esc(g.title)}</span>${badge(g)}${known.has(key(g)) ? '<small>déjà ajouté</small>' : ''}</label></li>`).join('')}</ul>`;
    const btn = d.querySelector('[data-import]'), count = () => { const n = d.querySelectorAll('[data-i]:checked').length; btn.disabled = !n; btn.textContent = 'Importer ' + n + ' jeu' + (n > 1 ? 'x' : ''); };
    count();
    d.addEventListener('change', e => { if (e.target.matches('[data-all]')) d.querySelectorAll('[data-i]').forEach(c => { c.checked = e.target.checked; }); count(); });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await api('/import', { method: 'POST', body: JSON.stringify({ games: [...d.querySelectorAll('[data-i]:checked')].map(c => found[Number(c.dataset.i)]) }) });
        games = r.games; d.close(); paint(); toast(r.added + ' jeu' + (r.added > 1 ? 'x' : '') + ' ajouté' + (r.added > 1 ? 's' : '') + (r.updated ? ', ' + r.updated + ' mis à jour' : '') + '.');
      } catch (e) { toast(e.message); btn.disabled = false; }
    });
  }

  // --- Événements -------------------------------------------------------------------------------------------------
  function onClick(e) {
    const b = e.target.closest('[data-gm]'); if (!b || b.disabled) return;
    const id = b.dataset.id, act = b.dataset.gm;
    if (act === 'open') open(id);
    else if (act === 'home') { view.selected = ''; store.set('selected', ''); paint(); }
    else if (act === 'play') play(id);
    else if (act === 'add') editor();
    else if (act === 'edit') editor(byId(id));
    else if (act === 'scan') scan();
    else if (act === 'fav') patch(id, { favorite: !byId(id)?.favorite }).catch(err => toast(err.message));
    else if (act === 'delete') remove(id).catch(err => toast(err.message));
    else if (act === 'filter') { view.filter = id; store.set('filter', id); paint(); }
  }
  function onInput(e) {
    if (e.target.id === 'gm-query') { view.query = e.target.value; if (view.selected) { view.selected = ''; store.set('selected', ''); } paint(); }
  }
  function onChange(e) {
    if (e.target.id === 'gm-sort') { view.sort = e.target.value; store.set('sort', view.sort); paint(); }
    if (e.target.id === 'gm-source') { view.source = e.target.value; store.set('source', view.source); paint(); }
  }
  // Visuel absent (vieux jeu Steam sans jaquette…) : repli sur la bannière, puis sur les initiales.
  function onError(e) {
    const img = e.target; if (img.tagName !== 'IMG') return;
    if (img.hasAttribute('data-logo-fallback')) { img.nextElementSibling?.removeAttribute('hidden'); img.remove(); return; }
    if (img.dataset.fallback) { const fb = img.dataset.fallback; delete img.dataset.fallback; img.src = fb; img.closest('.gm-art')?.classList.add('is-fallback'); return; }
    img.closest('.gm-art')?.classList.add('no-img'); img.remove();
  }
  function onKey(e) {
    if (e.key === 'Escape' && view.selected && !document.querySelector('dialog[open]') && !e.target.matches('input,textarea,select')) { e.preventDefault(); view.selected = ''; store.set('selected', ''); paint(); }
    if (e.key === '/' && !e.target.matches('input,textarea,select') && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopPropagation(); root.querySelector('#gm-query')?.focus(); }
  }

  function enter() {
    const el = document.getElementById('games-root');
    if (!el || el === root) return;
    root = el;
    if (!el.dataset.gmBound) { el.dataset.gmBound = '1'; el.addEventListener('click', onClick); el.addEventListener('input', onInput); el.addEventListener('change', onChange); el.addEventListener('error', onError, true); }
    document.addEventListener('keydown', onKey, true);
    paint();
    load().then(() => { paint(); syncSessions(); }).catch(e => { if (root) root.innerHTML = `<div class="gm-empty"><h2>Bibliothèque indisponible</h2><p>${esc(e.message)}</p></div>`; });
  }
  function leave() {
    if (!root) return;
    document.removeEventListener('keydown', onKey, true);
    root = null;
  }
  return { enter, leave, html: () => '<div id="games-root" class="gm-root" data-morph-keep></div>' };
}
