// CO-72 : page « TV » de Cockpit — catégories | chaînes | lecteur (carte) + guide en grille (carte), d'après la maquette
// « App IPTV – UI nettoyée ». Sources gérées par le serveur (/api/iptv/*) ; favoris, récents, tri et dernière chaîne restent
// dans ce navigateur. Lecture MPEG-TS (mpegts.js) ou HLS (hls.js), chargés au besoin. #tv-root porte data-morph-keep :
// les rafraîchissements de Cockpit ne recréent jamais la vidéo.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem('cockpit.tv.' + key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('cockpit.tv.' + key, JSON.stringify(value)); } catch {} },
};
// CO-111 : sans caractère nul ; dans une valeur d'<option> lue comme HTML, il devient « \uFFFD » : le choix « Programme »
// du menu des catégories (téléphone) ne valait plus FOOT et ouvrait une catégorie vide « �foot ».
const FOOT = 'cockpit:foot', FAV = '★ Favoris', RECENT = 'Récents', ALL = 'Toutes les chaînes';
const groupName = g => g === FAV ? 'Favoris' : g;
const PAGE = 200, HOUR = 3600000, WINDOW = 4 * HOUR, GRID_ROWS = 12;
const svg = (d, size = 20, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const ICONS = {
  left: svg('<path d="m15 6-6 6 6 6"/>', 16), right: svg('<path d="m9 6 6 6-6 6"/>', 16), up: svg('<path d="m6 15 6-6 6 6"/>'), down: svg('<path d="m6 9 6 6 6-6"/>'),
  play: svg('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>'), pause: svg('<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>'),
  sound: svg('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>'), mute: svg('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="m16 9.5 5 5m0-5-5 5"/>'),
  star: svg('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>', 19), starSmall: svg('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>', 16),
  pip: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="12" width="6" height="4" rx="1" fill="currentColor"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  ball: svg('<circle cx="12" cy="12" r="9"/><path d="m12 7.5 4.3 3.1-1.6 5h-5.4l-1.6-5z"/><path d="M12 3v4.5M16.3 10.6l4.2-1.4M14.7 15.6l2.6 3.6M9.3 15.6l-2.6 3.6M7.7 10.6 3.5 9.2"/>', 18),
  live: svg('<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/>', 18),
};
import { createSmoother } from './tv-smooth.js';
import { icon } from './core.js';
import { openLayer, closeLayer, closeOutside, mayLeave } from './layers.js';
// CO-93 : chaîne du programme foot (« beIN SPORTS MAX 4 », « Canal+ Foot »…) → clés comparables aux noms des chaînes IPTV.
const footNorm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\+/g, 'plus').replace(/&/g, 'and').replace(/sports/g, 'sport').replace(/[^a-z0-9]/g, '');
const channelKey = name => footNorm(String(name || '').replace(/^\s*[A-Z]{2,3}\s*[:|]\s*/, '').replace(/\(.*?\)|\[.*?\]/g, ' ')
  .replace(/[\s._-]*\b(?:fhd|qhd|uhd|hd|sd|lq|hq|4k|8k|hevc|h26[45]|\d{3,4}p|backup|multi|vip|raw|50fps|60fps)\b/gi, ' ').replace(/[\s._-]+(?:fr|france)\s*$/i, ''));
// Les fournisseurs nomment parfois autrement : « BeIN.MAX4 », « Canal+360 », « Equipe21 »…
function broadcasterKeys(name) {
  const k = footNorm(name), keys = [k];
  if (/^france3/.test(k)) keys.push('france3');
  let m = k.match(/^ligue1plusadd(\d+)$/); if (m) keys.push('ligue1plus' + m[1]);
  m = k.match(/^beinsportmax(\d+)$/); if (m) keys.push('beinmax' + m[1]);
  if (k === 'canalplussport360') keys.push('canalplus360');
  if (k === 'dazn') keys.push('dazn1');
  m = k.match(/^lequipe(.*)$/); if (m) keys.push('lequipe21' + m[1], 'equipe21' + m[1], 'lequipetv' + m[1]);
  return keys;
}
// À nom égal : chaîne marquée France d'abord, puis HD, FHD, QHD, SD (4K et HEVC en dernier, moins souvent lisibles).
const QUALITY = ['hd', 'fhd', 'qhd', '', 'sd', 'qsd', 'hevc', 'h265', 'uhd', '4k'];
const quality = name => { const q = (String(name).match(/[\s._-](fhd|qhd|qsd|uhd|hd|sd|4k|hevc|h265)\s*$/i) || [])[1]?.toLowerCase() || ''; return QUALITY.indexOf(q); };
const logoHtml = (c, cls) => c?.logo ? `<span class="${cls}"><img src="${esc(c.logo)}" alt="" loading="lazy"></span>` : `<span class="${cls} none" aria-hidden="true">${esc((c?.name || 'TV').replace(/^[A-Z]{2,3}\s*[:|]\s*/, '').slice(0, 7))}</span>`;

function template() {
  return `<section class="tv-card tv-cats" aria-label="Catégories">
    <header class="tv-head"><h2>Catégories</h2>
      <button class="tv-ic sm" type="button" data-ui="search" aria-label="Rechercher une chaîne" title="Rechercher">${icon('search')}</button>
      <button class="tv-ic sm" type="button" data-ui="sources" aria-label="Gérer les sources TV" title="Sources">${icon('settings')}</button>
      <button class="tv-ic sm" type="button" data-ui="hide-cats" aria-label="Replier les catégories" title="Replier">${ICONS.left}</button></header>
    <label class="tv-sr" for="tv-source">Source</label><select id="tv-source" class="tv-select" hidden></select>
    <button type="button" class="tv-foot-cat" data-ui="foot" id="tv-foot-cat" aria-pressed="false" title="Programme des matchs de foot">${ICONS.ball}<span class="tv-ell">Programme</span><span class="tv-foot-live" id="tv-foot-live" hidden></span></button>
    <div class="tv-scroll" id="tv-groups"></div>
  </section>
  <section class="tv-card tv-chans" aria-label="Chaînes">
    <header class="tv-head">
      <button class="tv-ic sm tv-reopen" type="button" data-ui="show-cats" aria-label="Afficher les catégories" title="Catégories">${ICONS.right}</button>
      <h2><span id="tv-group-title">Chaînes</span><small id="tv-count"></small></h2>
      <label class="tv-sr" for="tv-group">Catégorie</label><select id="tv-group" class="tv-select tv-group-select"></select>
      <button class="tv-ic sm tv-narrow" type="button" data-ui="search" aria-label="Rechercher une chaîne" title="Rechercher">${icon('search')}</button>
      <button class="tv-ic sm tv-narrow" type="button" data-ui="sources" aria-label="Gérer les sources TV" title="Sources">${icon('settings')}</button>
      <button class="tv-ic tv-az" type="button" data-ui="sort" id="tv-sort" aria-pressed="false" aria-label="Trier de A à Z">A–Z</button></header>
    <label class="tv-search" id="tv-search-box" hidden>${icon('search')}<span class="tv-sr">Rechercher une chaîne</span><input id="tv-search" type="search" placeholder="Rechercher une chaîne…" autocomplete="off" maxlength="80"></label>
    <ul id="tv-channels" class="tv-scroll tv-channels" role="listbox" aria-label="Chaînes" tabindex="0"></ul>
    <p class="tv-empty" id="tv-empty" hidden></p>
    <div class="tv-foot" id="tv-foot">
      <header class="tv-foot-head">
        <button class="tv-ic sm" type="button" data-ui="foot-prev" aria-label="Jour précédent">${ICONS.left}</button>
        <h2 class="tv-ell"><span id="tv-foot-title">Aujourd’hui</span> <small id="tv-foot-sub"></small></h2>
        <button class="tv-ic sm" type="button" data-ui="foot-next" aria-label="Jour suivant">${ICONS.right}</button></header>
      <div class="tv-scroll tv-foot-list" id="tv-foot-list" tabindex="0" aria-label="Matchs"></div>
      <footer class="tv-foot-meta" id="tv-foot-meta"></footer>
    </div>
  </section>
  <div class="tv-main">
    <section class="tv-card tv-player" id="tv-player" aria-label="Lecteur" tabindex="-1">
      <header class="tv-now">
        <span id="tv-now-logo"></span>
        <div class="tv-now-text"><div class="tv-ell tv-now-name" id="tv-now-name">Aucune chaîne</div><div class="tv-ell tv-now-prog" id="tv-now-prog">Choisissez une chaîne dans la liste.</div></div>
        <span class="tv-live" id="tv-live" hidden><i></i>EN DIRECT</span>
      </header>
      <div class="tv-screen" id="tv-screen">
        <video id="tv-video" playsinline autoplay></video>
        <div class="tv-status" id="tv-status" aria-live="polite"></div>
        <div class="tv-zap" id="tv-zap" hidden></div>
      </div>
      <div class="tv-bottom">
        <div class="tv-seek" aria-hidden="true"><i id="tv-seek"></i><b id="tv-knob"></b></div>
        <div class="tv-controls" id="tv-controls">
          <button type="button" class="tv-ic" data-act="toggle" id="tv-toggle" aria-label="Pause">${ICONS.pause}</button>
          <button type="button" class="tv-ic" data-act="prev" aria-label="Chaîne précédente" title="Chaîne précédente">${ICONS.up}</button>
          <button type="button" class="tv-ic" data-act="next" aria-label="Chaîne suivante" title="Chaîne suivante">${ICONS.down}</button>
          <span class="tv-mono tv-time" id="tv-time"></span><span class="tv-spacer"></span>
          <button type="button" class="tv-ic" data-act="mute" id="tv-mute" aria-label="Couper le son">${ICONS.sound}</button>
          <input type="range" min="0" max="100" id="tv-volume" class="tv-volume" aria-label="Volume">
          <button type="button" class="tv-ic" data-act="fav" id="tv-fav" aria-label="Ajouter aux favoris" aria-pressed="false">${ICONS.star}</button>
          <button type="button" class="tv-ic" data-act="pip" id="tv-pip" aria-label="Image dans l’image" title="Image dans l’image">${ICONS.pip}</button>
          <button type="button" class="tv-ic" data-act="full" aria-label="Plein écran" title="Plein écran (F)">${ICONS.full}</button>
        </div>
      </div>
    </section>
    <section class="tv-card tv-guide" id="tv-guide" aria-label="Guide des programmes">
      <header class="tv-guide-head">
        <div class="tv-guide-info" id="tv-guide-info"></div>
        <div class="tv-guide-tools">
          <button class="tv-ic md" type="button" data-ui="now" aria-label="Revenir au direct" title="Revenir au direct">${ICONS.live}</button>
          <div class="tv-day"><button class="tv-ic sm" type="button" data-ui="day-prev" aria-label="Jour précédent">${ICONS.left}</button><div id="tv-day"></div><button class="tv-ic sm" type="button" data-ui="day-next" aria-label="Jour suivant">${ICONS.right}</button></div>
        </div>
      </header>
      <div class="tv-ruler"><span class="tv-ruler-gap"></span><div class="tv-ruler-track" id="tv-ruler"></div></div>
      <div class="tv-grid" id="tv-grid" tabindex="0" aria-label="Grille des programmes (flèches gauche et droite pour avancer d’une heure)"></div>
    </section>
  </div>
  <dialog id="tv-sources" class="tv-dialog" aria-labelledby="tv-sources-title">
    <div class="dialog-heading"><div><h2 id="tv-sources-title">Sources TV</h2></div><button type="button" class="icon-button" data-ui="sources-close" aria-label="Fermer">${icon('close')}</button></div>
    <ul id="tv-source-list" class="tv-source-list"></ul>
    <form id="tv-add" class="tv-add">
      <h3 id="tv-add-title">Ajouter une source</h3>
      <div class="tv-kind" role="radiogroup" aria-labelledby="tv-add-title">
        <label><input type="radio" name="type" value="m3u" checked> Liste M3U</label>
        <label><input type="radio" name="type" value="xtream"> Xtream Codes</label>
      </div>
      <label>Nom <input name="name" maxlength="60" placeholder="Ma TV"></label>
      <div data-kind="m3u"><label>Adresse de la liste <input name="url" type="url" placeholder="https://…/playlist.m3u"></label></div>
      <div data-kind="xtream" hidden>
        <label>Serveur <input name="server" type="url" placeholder="http://fournisseur:8080"></label>
        <label>Identifiant <input name="username" autocomplete="off"></label>
        <label>Mot de passe <input name="password" type="password" autocomplete="new-password"></label>
      </div>
      <label><span>Guide des programmes XMLTV (facultatif)</span><input name="epg" type="url" placeholder="https://…/guide.xml.gz"></label>
      <p class="tv-note">Une adresse « get.php » est reconnue comme un compte Xtream. Les identifiants restent sur le serveur.</p>
      <p class="tv-error" id="tv-add-error" role="alert"></p>
      <button class="button primary" type="submit">Ajouter</button>
    </form>
  </dialog>`;
}

export function createTvUI({ toast = () => {} } = {}) {
  const state = { sources: [], source: null, channels: [], byId: new Map(), groups: [], group: ALL, query: '', list: [], shown: 0, hasEpg: false,
    selected: null, playing: null, epg: new Map(), epgAsked: new Set(), grid: new Map(), favs: [], recents: [], engine: null, attempt: 0, smooth: null, held: false,
    reply: null, seen: false, recalls: 0, down: false, from: null, mark: '', alive: 0, // reprise d'un direct coupé (CO-163)
    zap: '', sortAZ: store.get('sort', false), win: 0, pick: null, startedAt: 0,
    foot: store.get('foot', false), footDay: '', footJump: '', footDays: new Map(), footError: '', footKeys: null, footScrolled: false };
  let root = null, $ = () => null, video = null, timers = [], epgTimer, searchTimer, gridTimer, recallTimer;
  const scripts = {};

  async function api(path, options = {}) {
    const r = await fetch('/api/iptv/' + path, { credentials: 'same-origin', headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) }, ...options })
      .catch(() => { throw new Error('Cockpit est injoignable. Vérifiez la connexion, puis réessayez.'); });
    if (r.status === 401) { location.reload(); throw new Error('Connexion requise.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Erreur ' + r.status);
    return data;
  }
  const hm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const progress = p => p ? Math.max(0, Math.min(100, (Date.now() - p.start) / (p.stop - p.start) * 100)) : 0;
  const current = id => (state.epg.get(id) || []).find(p => p.start <= Date.now() && p.stop > Date.now());
  // Fenêtre « direct » de la grille : 4 h depuis l'heure pleine précédant maintenant − 45 min (le passé proche reste visible).
  const liveWindow = () => { const d = new Date(Date.now() - 45 * 60000); d.setMinutes(0, 0, 0); return d.getTime(); };

  // ---------- sources ----------
  async function loadSources() {
    state.sources = (await api('sources')).sources;
    const select = $('tv-source');
    select.innerHTML = state.sources.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    select.hidden = state.sources.length < 2;
    renderSourceList();
    if (!state.sources.length) { showEmpty('Aucune source TV. Ajoutez une liste M3U ou un compte Xtream Codes avec le bouton réglages.'); openSources(); return; }
    const saved = store.get('source', null);
    await selectSource(state.sources.some(s => s.id === saved) ? saved : state.sources[0].id);
  }
  async function selectSource(id) {
    state.source = id; store.set('source', id); $('tv-source').value = id;
    state.favs = store.get('fav.' + id, []); state.recents = store.get('recent.' + id, []);
    state.epg.clear(); state.epgAsked.clear(); state.grid.clear(); state.footKeys = null;
    showEmpty('Chargement des chaînes…');
    try {
      const data = await api('sources/' + id + '/channels');
      state.channels = data.channels; state.byId = new Map(data.channels.map(c => [c.id, c])); state.groups = data.groups; state.hasEpg = data.epg;
    } catch (e) { state.channels = []; state.byId = new Map(); state.groups = []; renderGroups(); showEmpty(e.message); return; }
    state.group = store.get('group.' + id, state.groups[0] || ALL);
    if (!groupItems().some(([g]) => g === state.group)) state.group = state.groups[0] || ALL;
    renderGroups(); applyFilter(); renderGuide(); if (state.foot) renderFoot();
    const last = store.get('last.' + id, null);
    if (last && state.byId.has(last)) { select(last, true); play(last); }
  }
  // Fenêtre des sources : mêmes règles que les autres (geste « retour », toucher à côté, saisie jamais jetée sans demander).
  function openSources() {
    const d = $('tv-sources'); if (d.open) return;
    d.showModal(); openLayer('sources-tv', () => mayLeave(d) ? d.close() : false);
  }
  function renderSourceList() {
    $('tv-source-list').innerHTML = state.sources.length ? state.sources.map(s => `<li><span>${esc(s.name)} <small>${esc(s.type === 'xtream' ? 'Xtream' : 'M3U')} · ${esc(s.host)}${s.epg ? ' · guide' : ''}</small></span>
      <button type="button" class="tv-ic sm" data-refresh="${esc(s.id)}" aria-label="Recharger ${esc(s.name)}" title="Recharger">${icon('refresh')}</button>
      <button type="button" class="tv-ic sm" data-remove="${esc(s.id)}" aria-label="Supprimer ${esc(s.name)}" title="Supprimer">${icon('trash')}</button></li>`).join('') : '<li><span><small>Aucune source pour l’instant.</small></span></li>';
  }

  // ---------- catégories et chaînes ----------
  function groupItems() {
    const counts = new Map(); for (const c of state.channels) counts.set(c.group, (counts.get(c.group) || 0) + 1);
    return [[FAV, state.favs.filter(id => state.byId.has(id)).length], [RECENT, state.recents.filter(id => state.byId.has(id)).length], ...state.groups.map(g => [g, counts.get(g) || 0]), [ALL, state.channels.length]];
  }
  function renderGroups() {
    const items = groupItems();
    $('tv-groups').innerHTML = items.map(([g, n]) => `<button type="button" class="tv-cat" data-group="${esc(g)}" aria-current="${g === state.group && !state.query && !state.foot}"><span class="tv-ell">${esc(groupName(g))}</span><span class="tv-badge">${n}</span></button>`).join('');
    $('tv-group').innerHTML = `<option value="${FOOT}">Programme foot</option>` + items.map(([g, n]) => `<option value="${esc(g)}"${g === state.group ? ' selected' : ''}>${esc(groupName(g))} (${n})</option>`).join('');
    $('tv-group').value = state.group;
  }
  function setGroup(g) {
    if (state.foot) setFoot(false);
    state.group = g; store.set('group.' + state.source, g);
    state.query = ''; $('tv-search').value = '';
    renderGroups(); applyFilter(); $('tv-channels').scrollTop = 0; renderGuide();
  }
  function applyFilter() {
    const q = state.query.trim().toLowerCase();
    let list;
    if (q) list = state.channels.filter(c => c.name.toLowerCase().includes(q));
    else if (state.group === FAV) list = state.favs.map(id => state.byId.get(id)).filter(Boolean);
    else if (state.group === RECENT) list = state.recents.map(id => state.byId.get(id)).filter(Boolean);
    else if (state.group === ALL) list = state.channels;
    else list = state.channels.filter(c => c.group === state.group);
    if (state.sortAZ) list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' }));
    state.list = list; state.shown = 0;
    $('tv-group-title').textContent = q ? 'Recherche' : groupName(state.group);
    root.querySelector('.tv-chans').classList.toggle('searching', !!q);
    $('tv-count').textContent = list.length + (list.length > 1 ? ' chaînes' : ' chaîne');
    $('tv-sort').setAttribute('aria-pressed', String(state.sortAZ));
    $('tv-channels').innerHTML = '';
    $('tv-empty').hidden = !!list.length;
    if (!list.length) $('tv-empty').textContent = q ? 'Aucune chaîne ne correspond.' : state.group === FAV ? 'Pas encore de favoris : l’étoile d’une chaîne l’ajoute ici.' : 'Aucune chaîne.';
    more();
  }
  function showEmpty(text) { $('tv-channels').innerHTML = ''; $('tv-empty').hidden = false; $('tv-empty').textContent = text; $('tv-count').textContent = ''; }
  function rowHtml(c) {
    const p = current(c.id), fav = state.favs.includes(c.id), asked = state.epg.has(c.id) || !state.hasEpg;
    return `<li class="tv-ch${state.playing === c.id ? ' playing' : ''}" role="option" id="tvch-${c.id}" data-id="${c.id}" aria-selected="${state.selected === c.id}">
      ${logoHtml(c, 'tv-logo')}
      <span class="tv-ch-text"><span class="tv-ell tv-ch-name">${esc(c.name)}</span>
        <span class="tv-ell tv-ch-prog">${p ? esc(p.title) : asked ? 'Pas d’information de programme' : '&nbsp;'}</span>
        <span class="tv-ch-times tv-mono"><span>${p ? hm(p.start) : ''}</span><span class="tv-track"><i style="width:${p ? progress(p) : 0}%"></i></span><span>${p ? hm(p.stop) : ''}</span></span></span>
      <button type="button" class="tv-ic sm tv-star${fav ? ' on' : ''}" data-row="fav" aria-pressed="${fav}" aria-label="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'} : ${esc(c.name)}">${ICONS.starSmall}</button></li>`;
  }
  function more() {
    const start = state.shown, end = Math.min(state.list.length, start + PAGE);
    if (start >= end) return;
    $('tv-channels').insertAdjacentHTML('beforeend', state.list.slice(start, end).map(rowHtml).join(''));
    state.shown = end;
    loadEpg(state.list.slice(start, end).map(c => c.id));
  }
  function updateRow(id) { const el = root?.querySelector('#tvch-' + id); if (el) el.outerHTML = rowHtml(state.byId.get(id)); }
  function refreshProgress() {
    if (!root) return;
    for (let i = 0; i < state.shown; i++) if (state.epg.get(state.list[i].id)?.length) updateRow(state.list[i].id);
    if (state.win === liveWindow() - HOUR) state.win = liveWindow(); // la fenêtre du direct a avancé : la grille suit
    renderNow(); renderGuide();
    loadFoot(''); if (state.foot) renderFoot(); // minute de jeu et scores du programme foot
  }

  // ---------- guide : programme en cours des listes ----------
  function loadEpg(ids) {
    if (!state.hasEpg) return;
    ids.forEach(id => state.epgAsked.add(id));
    clearTimeout(epgTimer);
    epgTimer = setTimeout(async () => {
      const wanted = [...state.epgAsked].filter(id => !state.epg.has(id)), source = state.source;
      for (let i = 0; i < wanted.length; i += 150) {
        const batch = wanted.slice(i, i + 150);
        try {
          const { programmes } = await api('sources/' + source + '/epg?ids=' + batch.join(','));
          if (source !== state.source) return;
          for (const id of batch) { state.epg.set(id, programmes[id] || []); updateRow(id); }
          if (batch.includes(state.playing)) renderNow();
        } catch { for (const id of batch) state.epg.set(id, []); }
      }
    }, 150);
  }

  // ---------- guide : grille de 4 heures (chaîne en cours puis suivantes de la liste) ----------
  function gridRows() {
    const list = state.list.length ? state.list : state.channels, first = state.byId.get(state.playing || state.selected);
    if (!first) return list.slice(0, GRID_ROWS);
    const i = list.indexOf(first), rest = i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i)];
    return [first, ...rest.filter(c => c !== first)].slice(0, GRID_ROWS);
  }
  function loadGrid(rows) {
    if (!state.hasEpg) return;
    const from = state.win, to = from + WINDOW, missing = rows.filter(c => !state.grid.has(c.id + '@' + from));
    if (!missing.length) return;
    missing.forEach(c => state.grid.set(c.id + '@' + from, null));
    clearTimeout(gridTimer);
    gridTimer = setTimeout(async () => {
      const source = state.source;
      try {
        const { programmes } = await api(`sources/${source}/epg?from=${from}&to=${to}&ids=${missing.map(c => c.id).join(',')}`);
        if (source !== state.source) return;
        for (const c of missing) state.grid.set(c.id + '@' + from, programmes[c.id] || []);
      } catch { for (const c of missing) state.grid.set(c.id + '@' + from, []); }
      renderGuide();
    }, 120);
  }
  function renderGuide() {
    if (!root) return;
    state.win ||= liveWindow();
    const from = state.win, to = from + WINDOW, pct = t => (Math.max(from, Math.min(to, t)) - from) / WINDOW * 100;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const dayDiff = Math.round((new Date(from).setHours(0, 0, 0, 0) - today.getTime()) / 86400000);
    $('tv-day').innerHTML = `<strong>${dayDiff === 0 ? 'Aujourd’hui' : dayDiff === 1 ? 'Demain' : dayDiff === -1 ? 'Hier' : new Date(from).toLocaleDateString('fr-FR', { weekday: 'long' })}</strong><small>${new Date(from).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}</small>`;
    const now = Date.now(), nowIn = now >= from && now < to;
    const wide = $('tv-ruler').clientWidth / 100, under = h => nowIn && Math.abs((pct(now) - h * 25) * wide - 24) < 46; // l'heure à moitié cachée par « maintenant »
    $('tv-ruler').innerHTML = Array.from({ length: 4 }, (_, h) => `<span class="tv-tick" style="left:${h * 25}%">${under(h) ? '' : hm(from + h * HOUR)}</span>`).join('') + (nowIn ? `<span class="tv-now-pill" style="left:${pct(now)}%">${hm(now)}</span>` : '');
    const rows = gridRows();
    loadGrid(rows);
    const focus = state.byId.get(state.playing || state.selected);
    let pick = null;
    $('tv-grid').innerHTML = !rows.length ? '<p class="tv-empty">Aucune chaîne.</p>' : rows.map(c => {
      const progs = state.grid.get(c.id + '@' + from);
      const blocks = progs === null || progs === undefined ? '<div class="tv-prog muted" style="left:0;width:100%"><div class="tv-prog-title">Chargement…</div></div>'
        : !progs.length ? '<div class="tv-prog muted" style="left:0;width:100%"><div class="tv-prog-title">Pas d’information de programme</div></div>'
        : progs.map(p => {
          const isNow = p.start <= now && p.stop > now, picked = state.pick ? state.pick.id === c.id && state.pick.start === p.start : c === focus && isNow;
          if (picked) pick = { c, p };
          return `<button type="button" class="tv-prog${isNow ? ' now' : ''}${p.stop <= now ? ' past' : ''}${picked ? ' picked' : ''}" data-ch="${c.id}" data-start="${p.start}" style="left:calc(${pct(p.start)}% + 2px);width:calc(${pct(p.stop) - pct(p.start)}% - 4px)" title="${esc(hm(p.start) + ' – ' + hm(p.stop) + ' · ' + p.title)}"><div class="tv-ell tv-mono tv-prog-time">${hm(p.start)}</div><div class="tv-ell tv-prog-title">${esc(p.title)}</div></button>`;
        }).join('');
      return `<div class="tv-row${c.id === state.playing ? ' playing' : ''}"><button type="button" class="tv-row-ch" data-play="${c.id}" title="Regarder ${esc(c.name)}">${logoHtml(c, 'tv-logo xs')}<span class="tv-ell">${esc(c.name.replace(/^[A-Z]{2,3}\s*[:|]\s*/, ''))}</span></button>
        <div class="tv-row-progs">${blocks}${nowIn ? `<span class="tv-now-line" style="left:${pct(now)}%"></span>` : ''}</div></div>`;
    }).join('');
    const info = $('tv-guide-info');
    if (pick) info.innerHTML = `<div class="tv-guide-title"><h2 class="tv-ell">${esc(pick.p.title)}</h2><span>${hm(pick.p.start)} – ${hm(pick.p.stop)}</span></div>${pick.p.desc ? `<p class="tv-clamp2">${esc(pick.p.desc)}</p>` : `<p class="tv-clamp2">${esc(pick.c.name)}</p>`}`;
    else info.innerHTML = `<div class="tv-guide-title"><h2 class="tv-ell">${focus ? esc(focus.name) : 'Guide des programmes'}</h2></div><p class="tv-clamp2">${!state.hasEpg ? 'Cette source ne fournit pas de guide.' : focus ? 'Pas d’information de programme pour cette chaîne à cette heure.' : 'Choisissez une chaîne.'}</p>`;
  }
  // ---------- CO-93 : programme foot (footao.tv) dans la carte du guide ----------
  // Chaînes IPTV par clé de nom ; à nom égal, celles marquées France (« FR: », groupe France) d'abord.
  function footIndex() {
    if (state.footKeys) return state.footKeys;
    const index = new Map(), french = c => /^\s*FR\s*[:|]/i.test(c.name) || /\b(fr|france|french)\b/i.test(c.group);
    for (const c of state.channels) { const k = channelKey(c.name); if (k) (index.get(k) || index.set(k, []).get(k)).push(c); }
    for (const list of index.values()) list.sort((a, b) => french(b) - french(a) || quality(a.name) - quality(b.name));
    return state.footKeys = index;
  }
  const footChannel = name => { const index = footIndex(); for (const k of broadcasterKeys(name)) { const c = index.get(k)?.[0]; if (c) return c; } return null; };
  // Le panneau « Programme » (foot) remplace la liste des chaînes ; le lecteur et le guide restent en place.
  function setFoot(on) {
    state.foot = on; store.set('foot', on); state.footScrolled = false; state.footJump = '';
    root.querySelector('.tv-chans').classList.toggle('foot', on);
    $('tv-foot-cat').setAttribute('aria-pressed', String(on));
    if (!on) $('tv-group').value = state.group;
    renderGroups(); if (on) { $('tv-group').value = FOOT; renderFoot(); }
  }
  // Matchs d'un jour ('' = aujourd'hui, ou premier jour à venir) : le serveur les renvoie avec logos, scores et minute de jeu.
  // Aujourd'hui est rafraîchi chaque minute ; les jours suivants sont chargés une fois, au fil du défilement.
  async function loadFoot(day = '') {
    const hit = state.footDays.get(day);
    if (hit?.busy || (hit && (day || Date.now() - hit.at < 60000))) return;
    state.footDays.set(day, { ...hit, busy: true });
    try { state.footDays.set(day, { at: Date.now(), data: await api('foot' + (day ? '?day=' + day : '')) }); state.footError = ''; }
    catch (e) { state.footError = e.message; state.footDays.set(day, { ...hit, busy: false, at: Date.now() }); }
    if (!root) return;
    renderFootBadge();
    if (state.foot) renderFoot();
  }
  const matchState = m => {
    const now = Date.now();
    if (m.state) return m.state;
    return m.finished || now > m.start + 2 * HOUR ? 'post' : now >= m.start ? 'in' : 'pre';
  };
  function renderFootBadge() {
    const data = state.footDays.get('')?.data, live = data ? data.matches.filter(m => matchState(m) === 'in').length : 0;
    $('tv-foot-live').hidden = !live; $('tv-foot-live').textContent = live + ' en cours';
  }
  function footDayLabel(day, today) {
    const [y, mo, d] = day.split('-').map(Number), [ty, tmo, td] = today.split('-').map(Number);
    const diff = Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(ty, tmo - 1, td)) / 86400000), t = new Date(y, mo - 1, d);
    // « Aujourd'hui mer. 9 déc. », « Demain jeu. 10 déc. », puis « Samedi 12 déc. ».
    const near = diff === 0 || diff === 1, year = y !== ty ? { year: 'numeric' } : {};
    const short = t.toLocaleDateString('fr-FR', { ...(near ? { weekday: 'short' } : {}), day: 'numeric', month: 'short', ...year });
    const title = diff === 0 ? 'Aujourd’hui' : diff === 1 ? 'Demain' : t.toLocaleDateString('fr-FR', { weekday: 'long' });
    return { title: title[0].toUpperCase() + title.slice(1), short };
  }
  // Jours du programme dans l'ordre, avec la clé de leur entrée dans footDays.
  const footOrder = () => { const first = state.footDays.get('')?.data; return first ? first.days.filter(d => d >= first.day).map(d => ({ day: d, key: d === first.day ? '' : d })) : []; };
  // Flèches du haut : défilement jusqu'au jour précédent ou suivant de la liste continue (chargé au besoin).
  function footDayStep(step) {
    const order = footOrder(), i = order.findIndex(x => x.day === state.footDay), next = order[i + step];
    if (!next) return;
    state.footJump = next.day;
    if (!state.footDays.get(next.key)?.data) { for (const x of order.slice(0, i + step + 1)) loadFoot(x.key); return renderFoot(); }
    footScrollTo(next.day);
  }
  function footScrollTo(day) {
    const list = $('tv-foot-list'), block = list.querySelector(`[data-day="${day}"]`);
    if (!block) return;
    state.footJump = '';
    list.scrollTop += block.getBoundingClientRect().top - list.getBoundingClientRect().top - (block.previousElementSibling ? 0 : 4);
    footVisibleDay();
  }
  // Titre du haut = jour en tête de la liste ; en bas de liste, le jour suivant se charge.
  function footVisibleDay() {
    const list = $('tv-foot-list'), top = list.getBoundingClientRect().top + 24;
    let day = '';
    for (const b of list.querySelectorAll('[data-day]')) { if (b.getBoundingClientRect().top <= top || !day) day = b.dataset.day; else break; }
    if (day && day !== state.footDay) { state.footDay = day; footHeader(); }
    if (list.scrollTop + list.clientHeight > list.scrollHeight - 400) footMore();
  }
  function footMore() {
    const next = footOrder().find(x => !state.footDays.get(x.key)?.data);
    if (next && !state.footDays.get(next.key)?.busy) loadFoot(next.key);
  }
  function footHeader() {
    const first = state.footDays.get('')?.data, order = footOrder(), i = order.findIndex(x => x.day === state.footDay);
    if (!first) return;
    const label = footDayLabel(state.footDay || first.day, first.today);
    $('tv-foot-title').textContent = label.title; $('tv-foot-sub').textContent = label.short;
    root.querySelector('[data-ui=foot-prev]').disabled = i <= 0; root.querySelector('[data-ui=foot-next]').disabled = i < 0 || i >= order.length - 1;
  }
  const teamLogo = t => t?.logo ? `<span class="tv-crest"><img src="${esc(t.logo)}" alt="" loading="lazy"></span>` : `<span class="tv-crest none" aria-hidden="true">${esc((t?.name || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2))}</span>`;
  // Liste continue : aujourd'hui (« En cours », « À venir » ; les matchs terminés n'apparaissent pas), puis demain et les jours
  // suivants, ajoutés quand on arrive en bas. Carte = statut | deux équipes (logo, nom, score) | compétition · chaînes ;
  // le meneur est en clair, l'autre équipe estompée ; la carte de la chaîne en lecture est mise en avant.
  function renderFoot() {
    const list = $('tv-foot-list'), first = state.footDays.get(''), data = first?.data;
    loadFoot('');
    if (!data) { $('tv-foot-sub').textContent = ''; $('tv-foot-meta').textContent = 'footao.tv'; list.innerHTML = `<p class="tv-empty">${esc(state.footError || 'Chargement du programme foot…')}</p>`; return; }
    state.footDay ||= data.day;
    $('tv-foot-meta').textContent = 'Mis à jour à ' + hm(first.at) + ' · footao.tv' + (data.stale ? ' (hors ligne)' : '');
    const team = (t, other) => {
      const lose = t.score != null && other.score != null && +t.score < +other.score;
      return `<div class="tv-team${lose ? ' lose' : ''}">${teamLogo(t)}<span class="tv-ell">${esc(t.name)}</span>${t.score != null ? `<b class="tv-mono">${esc(t.score)}</b>` : ''}</div>`;
    };
    const chan = ({ name, c }) => c ? `<button type="button" class="tv-mchan on" data-play="${c.id}" title="Regarder ${esc(c.name)}">${esc(name)}</button>` : `<span class="tv-mchan" title="Chaîne absente de votre liste">${esc(name)}</span>`;
    const card = ({ m, st, chans }) => {
      const first = chans.find(x => x.c)?.c, playing = chans.some(x => x.c && x.c.id === state.playing);
      return `<div class="tv-match ${st}${first ? ' playable' : ''}${playing ? ' playing' : ''}"${first ? ` data-play="${first.id}"` : ''}>
        <div class="tv-match-when tv-mono">${st === 'in' ? esc(m.clock || 'Direct') : esc(m.time)}</div>
        <div class="tv-match-body">${m.home ? team(m.home, m.away) + team(m.away, m.home) : `<div class="tv-team solo"><span class="tv-ell">${esc(m.title)}</span></div>`}
          <div class="tv-match-meta"><span class="tv-match-info">${m.competition ? `<span>${esc(m.competition)}${m.tag && !m.competition.includes(m.tag) ? ' ' + esc(m.tag) : ''}</span> · ` : ''}${chans.map(chan).join('<i>, </i>')}${m.free ? `<i>, </i><a class="tv-mchan on" href="${esc(m.free)}" target="_blank" rel="noopener noreferrer">voir gratuitement</a>` : ''}</span>
            ${playing ? `<span class="tv-match-playing">${ICONS.play}En lecture</span>` : ''}</div></div></div>`;
    };
    const blocks = [];
    for (const { day, key } of footOrder()) {
      const d = state.footDays.get(key)?.data;
      if (!d) break; // jours suivants : chargés au défilement
      const rows = d.matches.map((m, n) => ({ m, n, st: matchState(m), chans: m.channels.map(name => ({ name, c: footChannel(name) })) }))
        .filter(r => r.st !== 'post').sort((a, b) => (a.st === 'in' ? 0 : 1) - (b.st === 'in' ? 0 : 1) || a.m.start - b.m.start || a.n - b.n);
      const live = rows.filter(r => r.st === 'in'), next = rows.filter(r => r.st !== 'in');
      let html;
      if (!key) html = (live.length ? `<h3 class="tv-foot-section in">En cours · ${live.length}</h3>` + live.map(card).join('') : '')
        + (next.length ? `<h3 class="tv-foot-section">À venir · ${next.length}</h3>` + next.map(card).join('') : '')
        + (rows.length ? '' : '<p class="tv-empty">Plus de match aujourd’hui.</p>');
      else { const label = footDayLabel(day, data.today); html = `<h3 class="tv-foot-section day">${esc(label.title)} · ${esc(label.short)} <span>· ${rows.length}</span></h3>` + rows.map(card).join(''); }
      blocks.push(`<section class="tv-foot-block" data-day="${esc(day)}">${html}</section>`);
    }
    const more = footOrder().some(x => !state.footDays.get(x.key)?.data);
    const top = list.scrollTop;
    list.innerHTML = blocks.join('') + (more ? `<p class="tv-empty tv-foot-more">${state.footError ? esc(state.footError) : 'Chargement des jours suivants…'}</p>` : '<p class="tv-empty">Fin du programme connu.</p>');
    if (!state.footScrolled) { state.footScrolled = true; list.scrollTop = 0; state.footDay = data.day; } else list.scrollTop = top;
    if (state.footJump) footScrollTo(state.footJump);
    footHeader();
    if (list.clientHeight && list.scrollHeight <= list.clientHeight + 400) footMore(); // liste trop courte pour défiler : on enchaîne
  }
  function moveWindow(ms) { state.win = (state.win || liveWindow()) + ms; state.pick = null; renderGuide(); }

  // ---------- lecture ----------
  const loadScript = src => scripts[src] ||= new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => { delete scripts[src]; reject(new Error('Lecteur indisponible.')); }; document.head.append(s); });
  const status = text => { const el = $('tv-status'); if (el) el.textContent = text || ''; };
  function stop() {
    const e = state.engine; state.engine = null; state.smooth = null; state.held = false; clearTimeout(recallTimer);
    try { if (e?.unload) { e.pause(); e.unload(); e.detachMediaElement(); } e?.destroy(); } catch {}
    if (video) { video.playbackRate = 1; video.removeAttribute('src'); video.load(); }
  }
  // CO-163 : un direct coupé revient tout seul. Chaîne jamais vue : on passe à l'adresse ou au lecteur suivant. Chaîne qui
  // jouait : on rappelle celle qui marchait, de plus en plus espacé ; 10 s de lecture remettent le compte à zéro.
  const WAITS = [0, 2000, 4000, 8000, 15000], SILENCE = 12000;
  const DOWN = 'Cette chaîne ne répond pas (hors ligne, ou fournisseur limité à une connexion déjà utilisée ailleurs).';
  function lost(message) {
    if (!root || !state.playing) return;
    const id = state.playing, live = !!state.smooth || state.recalls > 0;
    if (!state.seen) { state.attempt++; status('Nouvel essai…'); start(state.reply, id); return; }
    const wait = live ? WAITS[state.recalls] : undefined;
    stop();
    if (wait === undefined) { state.down = true; status(message || DOWN); renderNow(); return; }
    state.recalls++; status('Reconnexion…');
    recallTimer = setTimeout(async () => {
      try { const r = await api('sources/' + state.source + '/play/' + id); if (root && state.playing === id) await start(r, id); }
      catch (e) { if (root && state.playing === id) lost(e.message); }
    }, wait);
  }
  // Ni image ni donnée depuis 12 s, ou flux terminé : la liaison est perdue, même sans erreur du lecteur.
  function alive(now) {
    if (video.ended) return false;
    const t = video.currentTime, end = video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0, mark = t.toFixed(2) + '/' + end.toFixed(2);
    if (mark !== state.mark || (video.paused && !state.held)) { state.mark = mark; state.alive = now; } // avance, ou pause choisie
    if (!video.paused) {
      state.from ??= t;
      if (t - state.from > 1) state.seen = true;
      if (t - state.from > 10) state.recalls = 0;
    }
    return now - state.alive < SILENCE;
  }
  // CO-95 : tampon de gigue (voir tv-smooth.js) appliqué à la vidéo toutes les 250 ms.
  function smoothTick() {
    const sm = state.smooth;
    if (!sm || !video || !state.playing) return;
    if (!alive(performance.now())) return lost();
    const ranges = []; for (let i = 0; i < video.buffered.length; i++) ranges.push([video.buffered.start(i), video.buffered.end(i)]);
    const a = sm.tick({ t: video.currentTime, ranges, paused: video.paused, held: state.held }, performance.now());
    if (a.type === 'hold') {
      if (!state.held) { state.held = true; video.pause(); }
      status((ranges.length ? 'Mise en mémoire tampon… ' : 'Chargement… ') + Math.round(a.progress * 100) + ' %');
      if (a.grow) store.set('buffer.' + state.source, a.grow);
    } else if (a.type === 'resume') {
      if (state.held) { state.held = false; video.playbackRate = 1; video.play().catch(e => { if (e.name === 'NotAllowedError' && state.smooth === sm) status('Appuyez sur lecture pour démarrer.'); }); return; }
      status('');
    } else if (a.type === 'seek') { try { video.currentTime = a.to; } catch {} }
    else if (a.type === 'rate') video.playbackRate = a.value;
    else if (a.type === 'shrink') store.set('buffer.' + state.source, a.target);
  }
  // Essais successifs pour une chaîne : flux principal, puis adresse HLS du fournisseur, puis l'autre lecteur.
  function attempts(r) {
    const list = [[r.url, r.kind]];
    if (r.alt) list.push([r.alt, r.altKind || 'hls']);
    if (r.kind !== 'file') list.push([r.url, r.kind === 'hls' ? 'ts' : 'hls']);
    return list;
  }
  async function start(r, id) {
    stop(); state.reply = r; state.from = null; state.mark = ''; state.alive = performance.now();
    const [rel, kind] = attempts(r)[state.attempt] || [];
    if (!rel) { state.down = true; status(DOWN); renderNow(); return; }
    // Adresse absolue : mpegts.js lit le flux depuis un worker, où une adresse relative ne se résout pas.
    const url = new URL(rel, location.href).href;
    const retry = () => { if (state.playing === id) lost(); };
    const native = kind === 'file' || (kind === 'hls' && video.canPlayType('application/vnd.apple.mpegurl'));
    state.smooth = kind === 'file' ? null : createSmoother({ target: store.get('buffer.' + state.source), engine: native ? 'native' : kind, now: performance.now() });
    try {
      if (kind === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
        await loadScript('/vendor/hls.min.js');
        if (state.playing !== id) return;
        // CO-95 : marge de 4 segments sous le direct, rattrapage par légère accélération plutôt que par saut, fragments réessayés
        // avant d'abandonner le flux, petits trous enjambés.
        const retryFrag = { default: { maxTimeToFirstByteMs: 10000, maxLoadTimeMs: 20000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 6, retryDelayMs: 500, maxRetryDelayMs: 4000 } } };
        const hls = new window.Hls({ maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, liveSyncDurationCount: 4, maxLiveSyncPlaybackRate: 1.04,
          maxBufferHole: 1, nudgeMaxRetry: 6, fragLoadPolicy: retryFrag, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 4 });
        state.engine = hls;
        let recovered = false;
        hls.on(window.Hls.Events.ERROR, (_e, d) => {
          if (!d.fatal || state.engine !== hls) return;
          if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; return hls.recoverMediaError(); }
          retry();
        });
        hls.loadSource(url); hls.attachMedia(video);
      } else if (kind === 'ts') {
        await loadScript('/vendor/mpegts.min.js');
        if (state.playing !== id) return;
        const m = window.mpegts;
        if (!m.getFeatureList().mseLivePlayback) return retry();
        const p = m.createPlayer({ type: 'mpegts', isLive: true, url }, { enableWorker: true, enableStashBuffer: true, liveBufferLatencyChasing: false, liveSync: false, fixAudioTimestampGap: true, autoCleanupSourceBuffer: true });
        state.engine = p;
        p.on(m.Events.ERROR, () => { if (state.engine === p) retry(); });
        p.attachMediaElement(video); p.load();
      } else video.src = url;
      video.play().catch(e => { if (e.name === 'NotAllowedError' && state.playing === id) status('Appuyez sur lecture pour démarrer.'); });
    } catch (e) { if (state.playing === id) status(e.message); }
  }
  async function play(id) {
    const c = state.byId.get(id); if (!c || !root) return;
    const previous = state.playing;
    state.playing = id; state.pick = null; state.win = liveWindow(); state.attempt = 0; state.startedAt = Date.now(); state.seen = state.down = false; state.recalls = 0;
    if (previous) updateRow(previous); updateRow(id);
    store.set('last.' + state.source, id);
    state.recents = [id, ...state.recents.filter(x => x !== id)].slice(0, 30); store.set('recent.' + state.source, state.recents); renderGroups();
    stop(); status('Chargement de ' + c.name + '…'); renderNow(); renderGuide(); if (state.foot) renderFoot();
    loadEpg([id]);
    try {
      const r = await api('sources/' + state.source + '/play/' + id);
      if (state.playing === id) await start(r, id);
    } catch (e) { if (state.playing === id) status(e.message); }
  }
  // En-tête du lecteur, barre d'avancement du programme et commandes.
  function renderNow() {
    if (!root) return;
    const c = state.byId.get(state.playing);
    $('tv-live').hidden = !c || state.down;
    if (!c) { $('tv-knob').hidden = true; $('tv-seek').style.width = '0'; }
    if (c) {
      const p = current(c.id);
      $('tv-now-logo').innerHTML = logoHtml(c, 'tv-logo');
      $('tv-now-name').textContent = (c.num ? c.num + ' · ' : '') + c.name;
      $('tv-now-prog').textContent = p ? hm(p.start) + ' – ' + hm(p.stop) + ' · ' + p.title : state.hasEpg ? 'Pas d’information de programme' : c.group;
      $('tv-seek').style.width = progress(p) + '%'; $('tv-knob').style.left = progress(p) + '%'; $('tv-knob').hidden = !p;
      const fav = state.favs.includes(c.id);
      $('tv-fav').setAttribute('aria-pressed', String(fav)); $('tv-fav').setAttribute('aria-label', fav ? 'Retirer des favoris' : 'Ajouter aux favoris'); $('tv-fav').title = fav ? 'Retirer des favoris' : 'Ajouter aux favoris';
    }
    $('tv-mute').innerHTML = video.muted ? ICONS.mute : ICONS.sound; $('tv-mute').setAttribute('aria-label', video.muted ? 'Rétablir le son' : 'Couper le son');
    $('tv-volume').value = Math.round(video.volume * 100);
    $('tv-volume').style.setProperty('--v', (video.muted ? 0 : Math.round(video.volume * 100)) + '%');
    const paused = video.paused && !state.held;
    $('tv-toggle').innerHTML = paused ? ICONS.play : ICONS.pause; $('tv-toggle').setAttribute('aria-label', paused ? 'Lecture' : 'Pause');
  }
  function tickTime() {
    if (!root || !state.playing) return;
    const s = Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000));
    $('tv-time').textContent = (s >= 3600 ? Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') : Math.floor(s / 60)) + ':' + String(s % 60).padStart(2, '0');
  }
  function zap(step) {
    const list = state.list.length ? state.list : state.channels; if (!list.length) return;
    const i = list.findIndex(c => c.id === state.playing);
    const next = list[(i + step + list.length) % list.length];
    select(next.id, true); play(next.id);
  }
  function select(id, scroll) {
    const old = state.selected; state.selected = id;
    if (old) root.querySelector('#tvch-' + old)?.setAttribute('aria-selected', 'false');
    let el = root.querySelector('#tvch-' + id);
    const index = state.list.findIndex(c => c.id === id);
    while (!el && index >= state.shown && state.shown < state.list.length) { more(); el = root.querySelector('#tvch-' + id); }
    el?.setAttribute('aria-selected', 'true');
    $('tv-channels').setAttribute('aria-activedescendant', el ? el.id : '');
    if (scroll) el?.scrollIntoView({ block: 'nearest' });
  }
  function toggleFav(id) {
    if (!id) return;
    state.favs = state.favs.includes(id) ? state.favs.filter(x => x !== id) : [...state.favs, id];
    store.set('fav.' + state.source, state.favs); renderNow(); updateRow(id); renderGroups();
    if (state.group === FAV) applyFilter();
  }
  function setMuted(m) { video.muted = m; store.set('muted', m); renderNow(); }
  function fullscreen() {
    const el = $('tv-player');
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(() => {}); else video.webkitEnterFullscreen?.();
  }
  // Plein écran : barres en surimpression, masquées après un instant sans mouvement de souris (sauf survolées).
  let idleTimer = 0;
  function wake() {
    const p = root && $('tv-player'); if (!p) return;
    p.classList.remove('idle'); clearTimeout(idleTimer);
    if (document.fullscreenElement !== p) return;
    idleTimer = setTimeout(() => {
      if (!root || document.fullscreenElement !== p) return;
      if (p.querySelector('.tv-now:hover,.tv-bottom:hover')) return wake();
      p.classList.add('idle');
    }, 2500);
  }
  function sleepNow() {
    const p = root && $('tv-player');
    if (p && document.fullscreenElement === p) { clearTimeout(idleTimer); p.classList.add('idle'); }
  }
  function togglePlay() {
    if (!state.playing) return;
    if (state.held) { state.held = false; status(''); return renderNow(); } // pause pendant la mise en tampon : on la garde
    if (video.paused) { if (state.engine?.unload || !state.engine && !video.getAttribute('src')) play(state.playing); else video.play().catch(() => {}); } // direct : on reprend au présent
    else video.pause();
  }
  // Télécommande : flèches/Page sur le lecteur pour zapper, chiffres pour un numéro, F plein écran, M muet, espace pause.
  function onKey(e) {
    if (!root || e.defaultPrevented || e.target.closest?.('input,select,textarea,dialog,[contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!document.fullscreenElement && !root.contains(e.target) && e.target !== document.body) return;
    const onPlayer = document.fullscreenElement || e.target.closest?.('#tv-player'), onGrid = e.target.closest?.('#tv-grid');
    if (onPlayer && ['ArrowUp', 'PageUp', 'ChannelUp'].includes(e.key)) zap(-1);
    else if (onPlayer && ['ArrowDown', 'PageDown', 'ChannelDown'].includes(e.key)) zap(1);
    else if (onPlayer && e.key === ' ') togglePlay();
    else if (onGrid && e.key === 'ArrowRight') moveWindow(HOUR);
    else if (onGrid && e.key === 'ArrowLeft') moveWindow(-HOUR);
    else if (e.key === 'f' || e.key === 'F') fullscreen();
    else if (e.key === 'm' || e.key === 'M') setMuted(!video.muted);
    else if (/^\d$/.test(e.key) && state.channels.length) {
      state.zap = (state.zap + e.key).slice(-4); $('tv-zap').hidden = false; $('tv-zap').textContent = state.zap;
      clearTimeout(state.zapTimer);
      state.zapTimer = setTimeout(() => {
        const n = state.zap; state.zap = ''; if (!root) return; $('tv-zap').hidden = true;
        const c = state.channels.find(x => x.num === n) || state.channels[Number(n) - 1];
        if (c) { if (!state.list.includes(c)) setGroup(ALL); select(c.id, true); play(c.id); }
      }, 1200);
    } else return;
    e.preventDefault();
    if (document.fullscreenElement) wake();
  }
  function layout(cls, on) { root.classList.toggle(cls, on); store.set('layout.' + cls, on); }

  function bind() {
    root.addEventListener('click', e => {
      const ui = e.target.closest('[data-ui]')?.dataset.ui;
      if (!ui) return;
      if (ui === 'hide-cats') layout('no-cats', true);
      else if (ui === 'show-cats') layout('no-cats', false);
      else if (ui === 'sources') openSources();
      else if (ui === 'sources-close') { if (mayLeave($('tv-sources'))) $('tv-sources').close(); }
      else if (ui === 'search') { const box = $('tv-search-box'); box.hidden = !box.hidden; if (!box.hidden) $('tv-search').focus(); else if (state.query) { state.query = ''; $('tv-search').value = ''; renderGroups(); applyFilter(); } }
      else if (ui === 'sort') { state.sortAZ = !state.sortAZ; store.set('sort', state.sortAZ); applyFilter(); renderGuide(); }
      else if (ui === 'foot') setFoot(!state.foot);
      else if (ui === 'foot-prev') footDayStep(-1);
      else if (ui === 'foot-next') footDayStep(1);
      else if (ui === 'now') { state.win = liveWindow(); state.pick = null; renderGuide(); }
      else if (ui === 'day-prev') moveWindow(-24 * HOUR);
      else if (ui === 'day-next') moveWindow(24 * HOUR);
    });
    $('tv-sources').addEventListener('close', () => closeLayer('sources-tv')); closeOutside($('tv-sources'));
    $('tv-groups').addEventListener('click', e => { const b = e.target.closest('[data-group]'); if (b) setGroup(b.dataset.group); });
    $('tv-group').addEventListener('change', e => e.target.value === FOOT ? setFoot(true) : setGroup(e.target.value));
    $('tv-channels').addEventListener('click', e => {
      const li = e.target.closest('[data-id]'); if (!li) return;
      if (e.target.closest('[data-row=fav]')) return toggleFav(li.dataset.id);
      select(li.dataset.id); play(li.dataset.id);
    });
    $('tv-channels').addEventListener('scroll', e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) more(); });
    root.addEventListener('error', e => { if (e.target.matches?.('.tv-logo img')) { const box = e.target.parentElement; box.classList.add('none'); e.target.remove(); } }, true);
    $('tv-channels').addEventListener('keydown', e => {
      const i = state.list.findIndex(c => c.id === state.selected);
      const go = n => { const c = state.list[Math.max(0, Math.min(state.list.length - 1, n))]; if (c) select(c.id, true); };
      if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1);
      else if (e.key === 'PageDown') go(i + 10); else if (e.key === 'PageUp') go(i - 10);
      else if (e.key === 'Enter' && state.selected) play(state.selected); else return;
      e.preventDefault();
    });
    $('tv-grid').addEventListener('click', e => {
      const ch = e.target.closest('[data-play]')?.dataset.play;
      if (ch) { select(ch, true); return play(ch); }
      const b = e.target.closest('[data-start]');
      if (b) { state.pick = { id: b.dataset.ch, start: Number(b.dataset.start) }; renderGuide(); }
    });
    let footRaf = 0;
    $('tv-foot-list').addEventListener('scroll', () => { if (!footRaf) footRaf = requestAnimationFrame(() => { footRaf = 0; if (root) footVisibleDay(); }); });
    $('tv-foot').addEventListener('click', e => {
      const ch = e.target.closest('[data-play]')?.dataset.play;
      if (ch) { if (!e.target.closest('a')) play(ch); }
    });
    $('tv-search').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = e.target.value; renderGroups(); applyFilter(); renderGuide(); }, 120); });
    $('tv-source').addEventListener('change', e => selectSource(e.target.value));
    $('tv-screen').addEventListener('dblclick', fullscreen);
    video.addEventListener('click', () => $('tv-player').focus());
    for (const ev of ['mousemove', 'pointerdown', 'fullscreenchange']) $('tv-player').addEventListener(ev, wake);
    $('tv-player').addEventListener('mouseleave', sleepNow);
    for (const ev of ['play', 'pause', 'volumechange']) video.addEventListener(ev, renderNow);
    video.addEventListener('playing', () => status(''));
    video.addEventListener('waiting', () => { if (state.playing && !state.smooth) status('Chargement…'); });
    video.addEventListener('error', () => { if (!state.engine && video.getAttribute('src')) lost(); });
    $('tv-controls').addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'prev') zap(-1); else if (act === 'next') zap(1); else if (act === 'fav') toggleFav(state.playing); else if (act === 'full') fullscreen();
      else if (act === 'mute') setMuted(!video.muted); else if (act === 'toggle') togglePlay();
      else if (act === 'pip') (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture?.())?.catch?.(() => {});
    });
    if (!document.pictureInPictureEnabled) $('tv-pip').hidden = true;
    $('tv-volume').addEventListener('input', e => { video.volume = e.target.value / 100; video.muted = false; store.set('volume', video.volume); store.set('muted', false); renderNow(); });
    $('tv-add').addEventListener('change', e => {
      if (e.target.name !== 'type') return;
      for (const el of root.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== e.target.value;
    });
    $('tv-add').addEventListener('submit', async e => {
      e.preventDefault();
      const form = new FormData(e.target), button = e.target.querySelector('button[type=submit]');
      button.disabled = true; button.textContent = 'Vérification de la source…'; $('tv-add-error').textContent = '';
      try {
        const { source } = await api('sources', { method: 'POST', body: JSON.stringify(Object.fromEntries(form)) });
        e.target.reset(); for (const el of root.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== 'm3u';
        store.set('source', source.id); $('tv-sources').close(); await loadSources();
      } catch (err) { $('tv-add-error').textContent = err.message; }
      finally { button.disabled = false; button.textContent = 'Ajouter'; }
    });
    $('tv-source-list').addEventListener('click', async e => {
      const remove = e.target.closest('[data-remove]')?.dataset.remove, refresh = e.target.closest('[data-refresh]')?.dataset.refresh;
      try {
        if (remove && confirm('Supprimer cette source TV ?')) {
          await api('sources/' + remove, { method: 'DELETE' });
          if (state.source === remove) { stop(); state.playing = null; state.source = null; }
          await loadSources();
        } else if (refresh) {
          const b = e.target.closest('button'); b.disabled = true;
          try { await api('sources/' + refresh + '/refresh', { method: 'POST' }); } finally { b.disabled = false; }
          if (state.source === refresh) await selectSource(refresh);
          toast('Source TV rechargée.');
        }
      } catch (err) { toast(err.message); }
    });
  }

  function enter() {
    const el = document.getElementById('tv-root');
    if (!el || el === root) return;
    root = el;
    root.innerHTML = template();
    root.classList.toggle('no-cats', !!store.get('layout.no-cats', false));
    $ = id => root.querySelector('#' + id);
    video = $('tv-video');
    video.volume = store.get('volume', 0.8); video.muted = store.get('muted', false);
    bind();
    document.addEventListener('keydown', onKey);
    timers.push(setInterval(refreshProgress, 30000), setInterval(tickTime, 1000), setInterval(smoothTick, 250));
    state.playing = null; state.selected = null; state.win = liveWindow();
    renderNow();
    if (state.foot) setFoot(true); else loadFoot('');
    loadSources().catch(e => showEmpty(e.message));
  }
  function leave() {
    if (!root) return;
    stop();
    document.removeEventListener('keydown', onKey);
    timers.forEach(clearInterval); timers = [];
    clearTimeout(epgTimer); clearTimeout(gridTimer); clearTimeout(idleTimer);
    root = null; video = null; state.playing = null; closeLayer('sources-tv');
  }
  return { enter, leave };
}
