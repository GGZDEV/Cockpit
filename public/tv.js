// CO-72 : page « TV » de Cockpit — dock à gauche (shell), puis catégories | chaînes | lecteur et frise du guide.
// Sources gérées par le serveur (/api/iptv/*) ; favoris, récents, tri et dernière chaîne restent dans ce navigateur.
// Lecture MPEG-TS (mpegts.js) ou HLS (hls.js), chargés seulement au besoin. Le conteneur #tv-root est exclu
// du rendu par morph (data-morph-keep) : la vidéo n'est jamais recréée par un rafraîchissement de Cockpit.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem('cockpit.tv.' + key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('cockpit.tv.' + key, JSON.stringify(value)); } catch {} },
};
const FAV = '★ Favoris', RECENT = 'Récents', ALL = 'Toutes les chaînes';
const PAGE = 200, ZOOMS = [2, 4, 7]; // pixels par minute dans la frise du guide
const svg = d => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  left: svg('<path d="m15 6-6 6 6 6"/>'), right: svg('<path d="m9 6 6 6-6 6"/>'), down: svg('<path d="m6 9 6 6 6-6"/>'), up: svg('<path d="m6 15 6-6 6 6"/>'),
  play: svg('<path d="M7 4v16l13-8z" fill="currentColor"/>'), pause: svg('<path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor"/>'),
  sound: svg('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'), mute: svg('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 6m0-6-5 6"/>'),
  star: svg('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  pip: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="12" width="7" height="5" rx="1"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'), az: svg('<path d="M4 18 7.5 6 11 18M5.2 14h4.6M14 6h6l-6 12h6"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'), now: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/>'),
  zoom: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>'),
};

function template() {
  return `<nav class="tv-cats" aria-label="Catégories">
    <div class="tv-head"><h1>Catégories</h1>
      <button class="tv-ghost" type="button" data-ui="search" aria-label="Chercher une chaîne" title="Chercher">${ICONS.search}</button>
      <button class="tv-ghost" type="button" data-ui="sources" aria-label="Gérer les sources TV" title="Sources">${ICONS.gear}</button>
      <button class="tv-ghost" type="button" data-ui="hide-cats" aria-label="Masquer les catégories" title="Masquer">${ICONS.left}</button></div>
    <label class="tv-sr" for="tv-source">Source</label><select id="tv-source" class="tv-select" hidden></select>
    <ul id="tv-groups" class="tv-group-list"></ul>
  </nav>
  <section class="tv-chans" aria-label="Chaînes">
    <div class="tv-head">
      <button class="tv-ghost tv-reopen" type="button" data-ui="show-cats" aria-label="Afficher les catégories" title="Catégories">${ICONS.right}</button>
      <h2 id="tv-group-title">Chaînes</h2><span class="tv-count" id="tv-count"></span>
      <button class="tv-ghost tv-narrow" type="button" data-ui="search" aria-label="Chercher une chaîne" title="Chercher">${ICONS.search}</button>
      <button class="tv-ghost tv-narrow" type="button" data-ui="sources" aria-label="Gérer les sources TV" title="Sources">${ICONS.gear}</button>
      <button class="tv-ghost" type="button" data-ui="sort" id="tv-sort" aria-pressed="false" aria-label="Trier de A à Z" title="Trier de A à Z">${ICONS.az}</button>
      <button class="tv-ghost" type="button" data-ui="hide-chans" aria-label="Masquer les chaînes" title="Masquer">${ICONS.left}</button></div>
    <label class="tv-sr" for="tv-group">Catégorie</label><select id="tv-group" class="tv-select tv-group-select"></select>
    <label class="tv-search" id="tv-search-box" hidden>${ICONS.search}<span class="tv-sr">Chercher une chaîne</span><input id="tv-search" type="search" placeholder="Chercher une chaîne…" autocomplete="off" maxlength="80"></label>
    <ul id="tv-channels" class="tv-channels" role="listbox" aria-label="Chaînes" tabindex="0"></ul>
    <p class="tv-empty" id="tv-empty" hidden></p>
  </section>
  <section class="tv-stage">
    <div class="tv-player" id="tv-player" tabindex="-1">
      <video id="tv-video" playsinline autoplay></video>
      <div class="tv-status" id="tv-status" aria-live="polite"></div>
      <button class="tv-ghost tv-reopen tv-reopen-player" type="button" data-ui="show-chans" aria-label="Afficher les chaînes" title="Chaînes">${ICONS.right}</button>
      <div class="tv-osd-top" id="tv-osd-top"><img id="tv-osd-logo" alt=""><div><div class="tv-osd-name" id="tv-osd-name"></div><div class="tv-osd-prog" id="tv-osd-prog"></div></div></div>
      <div class="tv-controls" id="tv-controls">
        <button type="button" class="tv-ctl" data-act="toggle" id="tv-toggle" aria-label="Pause">${ICONS.pause}</button>
        <button type="button" class="tv-ctl" data-act="prev" aria-label="Chaîne précédente" title="Chaîne précédente">${ICONS.up}</button>
        <button type="button" class="tv-ctl" data-act="next" aria-label="Chaîne suivante" title="Chaîne suivante">${ICONS.down}</button>
        <span class="tv-time" id="tv-time"></span><span class="tv-spacer"></span>
        <span class="tv-live" id="tv-live"><i></i>EN DIRECT</span>
        <button type="button" class="tv-ctl" data-act="mute" id="tv-mute" aria-label="Couper le son">${ICONS.sound}</button>
        <input type="range" min="0" max="100" id="tv-volume" aria-label="Volume">
        <button type="button" class="tv-ctl" data-act="fav" id="tv-fav" aria-label="Ajouter aux favoris" aria-pressed="false">${ICONS.star}</button>
        <button type="button" class="tv-ctl" data-act="pip" id="tv-pip" aria-label="Image dans l’image" title="Image dans l’image">${ICONS.pip}</button>
        <button type="button" class="tv-ctl" data-act="full" aria-label="Plein écran" title="Plein écran (F)">${ICONS.full}</button>
      </div>
      <div class="tv-zap" id="tv-zap" hidden></div>
    </div>
    <section class="tv-guide" id="tv-guide" aria-label="Guide des programmes">
      <div class="tv-guide-head">
        <button class="tv-ghost" type="button" data-ui="guide" id="tv-guide-toggle" aria-expanded="true" aria-label="Replier le guide">${ICONS.down}</button>
        <div class="tv-guide-title" id="tv-guide-title"></div>
        <button class="tv-ghost" type="button" data-ui="now" aria-label="Revenir à maintenant" title="Maintenant">${ICONS.now}</button>
        <button class="tv-ghost" type="button" data-ui="zoom" aria-label="Changer l’échelle" title="Échelle">${ICONS.zoom}</button>
        <div class="tv-day"><button class="tv-ghost" type="button" data-ui="day-prev" aria-label="Jour précédent">${ICONS.left}</button><span id="tv-day"></span><button class="tv-ghost" type="button" data-ui="day-next" aria-label="Jour suivant">${ICONS.right}</button></div>
      </div>
      <div class="tv-timeline" id="tv-timeline" tabindex="0"><div class="tv-track" id="tv-track"></div></div>
    </section>
  </section>
  <dialog id="tv-sources" class="tv-dialog" aria-labelledby="tv-sources-title">
    <form method="dialog" class="tv-dialog-head"><h2 id="tv-sources-title">Sources TV</h2><button class="tv-ghost" aria-label="Fermer">✕</button></form>
    <ul id="tv-source-list" class="tv-source-list"></ul>
    <form id="tv-add" class="tv-add">
      <fieldset class="tv-kind"><legend>Ajouter une source</legend>
        <label><input type="radio" name="type" value="m3u" checked> Liste M3U</label>
        <label><input type="radio" name="type" value="xtream"> Xtream Codes</label>
      </fieldset>
      <label>Nom <input name="name" maxlength="60" placeholder="Ma TV"></label>
      <div data-kind="m3u"><label>Adresse de la liste <input name="url" type="url" placeholder="https://…/playlist.m3u"></label></div>
      <div data-kind="xtream" hidden>
        <label>Serveur <input name="server" type="url" placeholder="http://fournisseur:8080"></label>
        <label>Identifiant <input name="username" autocomplete="off"></label>
        <label>Mot de passe <input name="password" type="password" autocomplete="new-password"></label>
      </div>
      <label>Guide des programmes XMLTV <small>(facultatif)</small> <input name="epg" type="url" placeholder="https://…/guide.xml.gz"></label>
      <p class="tv-note">Une adresse « get.php » de fournisseur Xtream est reconnue : catégories, logos et guide viennent de son API. Les identifiants restent sur le serveur Cockpit ; les flux sont relayés par lui.</p>
      <p class="tv-error" id="tv-add-error" role="alert"></p>
      <button class="tv-primary" type="submit">Ajouter</button>
    </form>
  </dialog>`;
}

export function createTvUI({ toast = () => {} } = {}) {
  const state = { sources: [], source: null, channels: [], byId: new Map(), groups: [], group: ALL, query: '', list: [], shown: 0, hasEpg: false,
    selected: null, playing: null, focus: null, epg: new Map(), epgAsked: new Set(), full: new Map(), favs: [], recents: [], engine: null, attempt: 0,
    zap: '', sortAZ: store.get('sort', false), day: 0, zoom: store.get('zoom', 1), pick: null, startedAt: 0 };
  let root = null, $ = () => null, video = null, timers = [], epgTimer, searchTimer;
  const scripts = {};

  async function api(path, options = {}) {
    const r = await fetch('/api/iptv/' + path, { credentials: 'same-origin', headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) }, ...options });
    if (r.status === 401) { location.reload(); throw new Error('Connexion requise.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Erreur ' + r.status);
    return data;
  }
  const hm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const progress = p => p ? Math.max(0, Math.min(100, (Date.now() - p.start) / (p.stop - p.start) * 100)) : 0;
  const current = id => (state.epg.get(id) || []).find(p => p.start <= Date.now() && p.stop > Date.now());
  const focusId = () => state.focus || state.playing || state.selected;

  // ---------- sources ----------
  async function loadSources() {
    state.sources = (await api('sources')).sources;
    const select = $('tv-source');
    select.innerHTML = state.sources.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    select.hidden = state.sources.length < 2;
    renderSourceList();
    if (!state.sources.length) { showEmpty('Aucune source TV. Ajoutez une liste M3U ou un compte Xtream Codes avec le bouton réglages.'); $('tv-sources').showModal(); return; }
    const saved = store.get('source', null);
    await selectSource(state.sources.some(s => s.id === saved) ? saved : state.sources[0].id);
  }
  async function selectSource(id) {
    state.source = id; store.set('source', id); $('tv-source').value = id;
    state.favs = store.get('fav.' + id, []); state.recents = store.get('recent.' + id, []);
    state.epg.clear(); state.epgAsked.clear(); state.full.clear();
    showEmpty('Chargement des chaînes…');
    try {
      const data = await api('sources/' + id + '/channels');
      state.channels = data.channels; state.byId = new Map(data.channels.map(c => [c.id, c])); state.groups = data.groups; state.hasEpg = data.epg;
    } catch (e) { state.channels = []; state.byId = new Map(); state.groups = []; renderGroups(); showEmpty(e.message); return; }
    state.group = store.get('group.' + id, state.groups[0] || ALL);
    if (!groupItems().some(([g]) => g === state.group)) state.group = state.groups[0] || ALL;
    renderGroups(); applyFilter(); renderGuide();
    const last = store.get('last.' + id, null);
    if (last && state.byId.has(last)) { select(last, true); play(last); }
  }
  function renderSourceList() {
    $('tv-source-list').innerHTML = state.sources.length ? state.sources.map(s => `<li><span>${esc(s.name)} <small>${esc(s.type === 'xtream' ? 'Xtream' : 'M3U')} · ${esc(s.host)}${s.epg ? ' · guide' : ''}</small></span>
      <button type="button" class="tv-ghost" data-refresh="${esc(s.id)}" aria-label="Recharger ${esc(s.name)}" title="Recharger">↻</button>
      <button type="button" class="tv-ghost" data-remove="${esc(s.id)}" aria-label="Supprimer ${esc(s.name)}" title="Supprimer">✕</button></li>`).join('') : '<li><span><small>Aucune source pour l’instant.</small></span></li>';
  }

  // ---------- catégories et chaînes ----------
  function groupItems() {
    const counts = new Map(); for (const c of state.channels) counts.set(c.group, (counts.get(c.group) || 0) + 1);
    return [[FAV, state.favs.filter(id => state.byId.has(id)).length], [RECENT, state.recents.filter(id => state.byId.has(id)).length], ...state.groups.map(g => [g, counts.get(g) || 0]), [ALL, state.channels.length]];
  }
  function renderGroups() {
    const items = groupItems();
    $('tv-groups').innerHTML = items.map(([g, n]) => `<li><button type="button" data-group="${esc(g)}" aria-current="${g === state.group && !state.query}"><span>${esc(g)}</span><small>${n}</small></button></li>`).join('');
    $('tv-group').innerHTML = items.map(([g, n]) => `<option value="${esc(g)}"${g === state.group ? ' selected' : ''}>${esc(g)} (${n})</option>`).join('');
    $('tv-group').value = state.group;
  }
  function setGroup(g) {
    state.group = g; store.set('group.' + state.source, g);
    state.query = ''; $('tv-search').value = '';
    renderGroups(); applyFilter(); $('tv-channels').scrollTop = 0;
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
    $('tv-group-title').textContent = q ? 'Recherche' : state.group;
    $('tv-count').textContent = String(list.length);
    $('tv-sort').setAttribute('aria-pressed', String(state.sortAZ));
    $('tv-channels').innerHTML = '';
    $('tv-empty').hidden = !!list.length;
    if (!list.length) $('tv-empty').textContent = q ? 'Aucune chaîne ne correspond.' : state.group === FAV ? 'Pas encore de favoris : l’étoile d’une chaîne l’ajoute ici.' : 'Aucune chaîne.';
    more();
  }
  function showEmpty(text) { $('tv-channels').innerHTML = ''; $('tv-empty').hidden = false; $('tv-empty').textContent = text; $('tv-count').textContent = ''; }
  function rowHtml(c) {
    const p = current(c.id), fav = state.favs.includes(c.id), asked = state.epg.has(c.id);
    const logo = c.logo ? `<img class="tv-logo" loading="lazy" src="${esc(c.logo)}" alt="">` : '<span class="tv-logo none" aria-hidden="true"></span>';
    const prog = p ? `<span class="tv-ch-prog">${esc(p.title)}</span><span class="tv-ch-times"><time>${hm(p.start)}</time><span class="tv-bar"><i style="width:${progress(p)}%"></i></span><time>${hm(p.stop)}</time></span>`
      : `<span class="tv-ch-prog tv-dim">${asked || !state.hasEpg ? 'Pas d’information de programme' : ''}</span>`;
    return `<li class="tv-ch${state.playing === c.id ? ' playing' : ''}" role="option" id="tvch-${c.id}" data-id="${c.id}" aria-selected="${state.selected === c.id}">
      ${logo}<span class="tv-ch-text"><span class="tv-ch-name">${esc(c.name)}</span>${prog}</span>
      <span class="tv-ch-tools"><button type="button" class="tv-mini${fav ? ' on' : ''}" data-row="fav" aria-pressed="${fav}" aria-label="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'} : ${esc(c.name)}">${ICONS.star}</button>
      ${p || state.hasEpg ? `<button type="button" class="tv-mini" data-row="info" aria-label="Programme de ${esc(c.name)}">${ICONS.info}</button>` : ''}</span></li>`;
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
    renderOsd(); renderGuide(false);
  }

  // ---------- guide des programmes ----------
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
          if (batch.includes(state.playing)) renderOsd();
        } catch { for (const id of batch) state.epg.set(id, []); }
      }
    }, 150);
  }
  async function loadFull(id) {
    if (!state.hasEpg || state.full.has(id)) return;
    state.full.set(id, null);
    try { const { programmes } = await api('sources/' + state.source + '/epg?full=1&ids=' + id); state.full.set(id, programmes[id] || []); }
    catch { state.full.set(id, []); }
    if (focusId() === id) renderGuide(true);
  }
  const dayStart = offset => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d.getTime(); };
  // Frise horizontale d'une journée : règle des heures, blocs proportionnels à la durée, repère « maintenant ».
  function renderGuide(scrollToNow = false) {
    if (!root) return;
    const c = state.byId.get(focusId());
    const ppm = ZOOMS[state.zoom] || 4, from = dayStart(state.day), to = from + 86400000, px = t => Math.round((t - from) / 60000 * ppm);
    const dayLabel = state.day === 0 ? 'Aujourd’hui' : state.day === 1 ? 'Demain' : state.day === -1 ? 'Hier' : '';
    $('tv-day').innerHTML = `<strong>${dayLabel}</strong><small>${new Date(from).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}</small>`;
    const list = c ? state.full.get(c.id) : null;
    const pick = state.pick && list?.find(p => p.start === state.pick) || list?.find(p => p.start <= Date.now() && p.stop > Date.now());
    $('tv-guide-title').innerHTML = !c ? '<span class="tv-dim">Choisissez une chaîne.</span>'
      : `<strong>${esc(c.name)}</strong><span>${pick ? `${hm(pick.start)} – ${hm(pick.stop)} · ${esc(pick.title)}` : !state.hasEpg ? 'Pas de guide pour cette source.' : list === null || list === undefined ? 'Chargement du guide…' : 'Pas d’information de programme.'}</span>${pick?.desc ? `<p>${esc(pick.desc)}</p>` : ''}`;
    if (c) loadFull(c.id);
    const hours = Array.from({ length: 24 }, (_, h) => `<span class="tv-hour" style="left:${px(from + h * 3600000)}px">${String(h).padStart(2, '0')}:00</span>`).join('');
    const blocks = (list || []).filter(p => p.stop > from && p.start < to).map(p => {
      const left = Math.max(0, px(p.start)), width = Math.max(6, px(Math.min(p.stop, to)) - left - 3);
      const cls = p.stop <= Date.now() ? ' past' : p.start <= Date.now() ? ' now' : '';
      return `<button type="button" class="tv-prog${cls}${pick === p ? ' picked' : ''}" data-start="${p.start}" style="left:${left}px;width:${width}px" title="${esc(hm(p.start) + ' – ' + hm(p.stop) + ' · ' + p.title)}"><time>${hm(p.start)}</time><span>${esc(p.title)}</span></button>`;
    }).join('');
    const nowAt = Date.now() >= from && Date.now() < to ? `<span class="tv-nowline" style="left:${px(Date.now())}px"><b>${hm(Date.now())}</b></span>` : '';
    const track = $('tv-track');
    track.style.width = px(to) + 'px';
    track.innerHTML = `<div class="tv-ruler">${hours}</div><div class="tv-lane">${blocks}</div>${nowAt}`;
    if (scrollToNow) scrollGuide();
  }
  function scrollGuide() {
    const tl = $('tv-timeline'), ppm = ZOOMS[state.zoom] || 4, from = dayStart(state.day);
    const target = state.day === 0 ? (Date.now() - from) / 60000 * ppm : 18 * 60 * ppm;
    tl.scrollLeft = Math.max(0, target - tl.clientWidth / 3);
  }

  // ---------- lecture ----------
  const loadScript = src => scripts[src] ||= new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => { delete scripts[src]; reject(new Error('Lecteur indisponible.')); }; document.head.append(s); });
  const status = text => { const el = $('tv-status'); if (el) el.textContent = text || ''; };
  function stop() {
    const e = state.engine; state.engine = null;
    try { if (e?.unload) { e.pause(); e.unload(); e.detachMediaElement(); } e?.destroy(); } catch {}
    if (video) { video.removeAttribute('src'); video.load(); }
  }
  // Essais successifs pour une chaîne : flux principal, puis adresse HLS du fournisseur, puis l'autre lecteur.
  function attempts(r) {
    const list = [[r.url, r.kind]];
    if (r.alt) list.push([r.alt, r.altKind || 'hls']);
    if (r.kind !== 'file') list.push([r.url, r.kind === 'hls' ? 'ts' : 'hls']);
    return list;
  }
  async function start(r, id) {
    stop();
    const [rel, kind] = attempts(r)[state.attempt] || [];
    if (!rel) { status('Cette chaîne ne répond pas (hors ligne, ou fournisseur limité à une connexion déjà utilisée ailleurs).'); return; }
    // Adresse absolue : mpegts.js lit le flux depuis un worker, où une adresse relative ne se résout pas.
    const url = new URL(rel, location.href).href;
    const retry = () => { if (state.playing !== id || !root) return; state.attempt++; status('Nouvel essai…'); start(r, id); };
    try {
      if (kind === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
        await loadScript('/vendor/hls.min.js');
        if (state.playing !== id) return;
        const hls = new window.Hls({ maxBufferLength: 30, backBufferLength: 30, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 2 });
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
        const p = m.createPlayer({ type: 'mpegts', isLive: true, url }, { enableWorker: true, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 8, liveBufferLatencyMinRemain: 2, autoCleanupSourceBuffer: true });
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
    state.playing = id; state.focus = null; state.pick = null; state.day = 0; state.attempt = 0; state.startedAt = Date.now();
    if (previous) updateRow(previous); updateRow(id);
    store.set('last.' + state.source, id);
    state.recents = [id, ...state.recents.filter(x => x !== id)].slice(0, 30); store.set('recent.' + state.source, state.recents); renderGroups();
    stop(); status('Chargement de ' + c.name + '…'); renderOsd(); renderGuide(true); flashOsd();
    loadEpg([id]);
    try {
      const r = await api('sources/' + state.source + '/play/' + id);
      if (state.playing === id) await start(r, id);
    } catch (e) { if (state.playing === id) status(e.message); }
  }
  function renderOsd() {
    const c = state.byId.get(state.playing); if (!c || !root) return;
    const p = current(c.id);
    $('tv-osd-name').textContent = (c.num ? c.num + ' · ' : '') + c.name;
    $('tv-osd-prog').textContent = p ? hm(p.start) + ' – ' + hm(p.stop) + ' · ' + p.title : '';
    if (c.logo) $('tv-osd-logo').src = c.logo; else $('tv-osd-logo').removeAttribute('src');
    const fav = state.favs.includes(c.id);
    $('tv-fav').setAttribute('aria-pressed', String(fav)); $('tv-fav').setAttribute('aria-label', fav ? 'Retirer des favoris' : 'Ajouter aux favoris'); $('tv-fav').title = fav ? 'Retirer des favoris' : 'Ajouter aux favoris';
    $('tv-mute').innerHTML = video.muted ? ICONS.mute : ICONS.sound; $('tv-mute').setAttribute('aria-label', video.muted ? 'Rétablir le son' : 'Couper le son');
    $('tv-volume').value = Math.round(video.volume * 100);
    $('tv-toggle').innerHTML = video.paused ? ICONS.play : ICONS.pause; $('tv-toggle').setAttribute('aria-label', video.paused ? 'Lecture' : 'Pause');
  }
  function tickTime() {
    if (!root || !state.playing) return;
    const s = Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000));
    $('tv-time').textContent = (s >= 3600 ? Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') : Math.floor(s / 60)) + ':' + String(s % 60).padStart(2, '0');
  }
  let osdTimer;
  function flashOsd() { const el = $('tv-player'); if (!el) return; el.classList.add('osd'); clearTimeout(osdTimer); osdTimer = setTimeout(() => el.classList.remove('osd'), 3500); }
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
    store.set('fav.' + state.source, state.favs); renderOsd(); updateRow(id); renderGroups();
    if (state.group === FAV) applyFilter();
  }
  function setMuted(m) { video.muted = m; store.set('muted', m); renderOsd(); }
  function fullscreen() {
    const el = $('tv-player');
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen().catch(() => {}); else video.webkitEnterFullscreen?.();
  }
  function togglePlay() {
    if (!state.playing) return;
    if (video.paused) { if (state.engine?.unload) { state.attempt = 0; play(state.playing); } else video.play().catch(() => {}); } // direct : on reprend au présent
    else video.pause();
  }
  // Télécommande : flèches/Page sur le lecteur pour zapper, chiffres pour un numéro, F plein écran, M muet, I bandeau, espace pause.
  function onKey(e) {
    if (!root || e.defaultPrevented || e.target.closest?.('input,select,textarea,dialog,[contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!document.fullscreenElement && !root.contains(e.target) && e.target !== document.body) return;
    const onPlayer = document.fullscreenElement || e.target.closest?.('#tv-player');
    if (onPlayer && ['ArrowUp', 'PageUp', 'ChannelUp'].includes(e.key)) zap(-1);
    else if (onPlayer && ['ArrowDown', 'PageDown', 'ChannelDown'].includes(e.key)) zap(1);
    else if (onPlayer && e.key === ' ') togglePlay();
    else if (e.key === 'f' || e.key === 'F') fullscreen();
    else if (e.key === 'm' || e.key === 'M') { setMuted(!video.muted); flashOsd(); }
    else if (e.key === 'i' || e.key === 'I') flashOsd();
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
  }
  function layout(cls, on) { root.classList.toggle(cls, on); store.set('layout.' + cls, on); }

  function bind() {
    root.addEventListener('click', e => {
      const ui = e.target.closest('[data-ui]')?.dataset.ui;
      if (!ui) return;
      if (ui === 'hide-cats') layout('no-cats', true);
      else if (ui === 'show-cats') layout('no-cats', false);
      else if (ui === 'hide-chans') layout('no-chans', true);
      else if (ui === 'show-chans') { layout('no-chans', false); }
      else if (ui === 'sources') $('tv-sources').showModal();
      else if (ui === 'search') { const box = $('tv-search-box'); box.hidden = !box.hidden; layout('no-chans', false); if (!box.hidden) $('tv-search').focus(); else if (state.query) { state.query = ''; $('tv-search').value = ''; renderGroups(); applyFilter(); } }
      else if (ui === 'sort') { state.sortAZ = !state.sortAZ; store.set('sort', state.sortAZ); applyFilter(); }
      else if (ui === 'guide') { const open = root.classList.toggle('guide-closed'); store.set('layout.guide-closed', open); $('tv-guide-toggle').setAttribute('aria-expanded', String(!open)); }
      else if (ui === 'now') { state.day = 0; state.pick = null; renderGuide(true); }
      else if (ui === 'zoom') { state.zoom = (state.zoom + 1) % ZOOMS.length; store.set('zoom', state.zoom); renderGuide(true); }
      else if (ui === 'day-prev' && state.day > -1) { state.day--; state.pick = null; renderGuide(true); }
      else if (ui === 'day-next' && state.day < 1) { state.day++; state.pick = null; renderGuide(true); }
    });
    $('tv-groups').addEventListener('click', e => { const b = e.target.closest('[data-group]'); if (b) setGroup(b.dataset.group); });
    $('tv-group').addEventListener('change', e => setGroup(e.target.value));
    $('tv-channels').addEventListener('click', e => {
      const li = e.target.closest('[data-id]'); if (!li) return;
      const row = e.target.closest('[data-row]')?.dataset.row;
      if (row === 'fav') return toggleFav(li.dataset.id);
      if (row === 'info') { select(li.dataset.id); state.focus = li.dataset.id === state.playing ? null : li.dataset.id; state.pick = null; state.day = 0; root.classList.remove('guide-closed'); renderGuide(true); return; }
      select(li.dataset.id); play(li.dataset.id);
    });
    $('tv-channels').addEventListener('scroll', e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) more(); });
    $('tv-channels').addEventListener('error', e => { if (e.target.matches?.('img.tv-logo')) e.target.replaceWith(Object.assign(document.createElement('span'), { className: 'tv-logo none' })); }, true);
    $('tv-channels').addEventListener('keydown', e => {
      const i = state.list.findIndex(c => c.id === state.selected);
      const go = n => { const c = state.list[Math.max(0, Math.min(state.list.length - 1, n))]; if (c) select(c.id, true); };
      if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1);
      else if (e.key === 'PageDown') go(i + 10); else if (e.key === 'PageUp') go(i - 10);
      else if (e.key === 'Enter' && state.selected) play(state.selected); else return;
      e.preventDefault();
    });
    $('tv-track').addEventListener('click', e => { const b = e.target.closest('[data-start]'); if (b) { state.pick = Number(b.dataset.start); renderGuide(false); } });
    $('tv-search').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = e.target.value; renderGroups(); applyFilter(); }, 120); });
    $('tv-source').addEventListener('change', e => selectSource(e.target.value));
    $('tv-player').addEventListener('mousemove', flashOsd);
    $('tv-player').addEventListener('dblclick', e => { if (!e.target.closest('.tv-controls')) fullscreen(); });
    video.addEventListener('click', () => { flashOsd(); $('tv-player').focus(); });
    for (const ev of ['play', 'pause']) video.addEventListener(ev, renderOsd);
    video.addEventListener('playing', () => status(''));
    video.addEventListener('waiting', () => { if (state.playing) status('Chargement…'); });
    video.addEventListener('error', () => { if (!state.engine && video.getAttribute('src') && state.playing) { state.attempt++; api('sources/' + state.source + '/play/' + state.playing).then(r => start(r, state.playing)).catch(() => {}); } });
    $('tv-controls').addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'prev') zap(-1); else if (act === 'next') zap(1); else if (act === 'fav') toggleFav(state.playing); else if (act === 'full') fullscreen();
      else if (act === 'mute') setMuted(!video.muted); else if (act === 'toggle') togglePlay();
      else if (act === 'pip') (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture?.())?.catch?.(() => {});
    });
    if (!document.pictureInPictureEnabled) $('tv-pip').hidden = true;
    $('tv-volume').addEventListener('input', e => { video.volume = e.target.value / 100; video.muted = false; store.set('volume', video.volume); store.set('muted', false); renderOsd(); });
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
          await api('sources/' + refresh + '/refresh', { method: 'POST' });
          if (state.source === refresh) await selectSource(refresh);
          b.disabled = false; toast('Source TV rechargée.');
        }
      } catch (err) { toast(err.message); }
    });
  }

  function enter() {
    const el = document.getElementById('tv-root');
    if (!el || el === root) return;
    root = el;
    root.innerHTML = template();
    for (const cls of ['no-cats', 'no-chans', 'guide-closed']) root.classList.toggle(cls, !!store.get('layout.' + cls, false));
    $ = id => root.querySelector('#' + id);
    video = $('tv-video');
    video.volume = store.get('volume', 0.8); video.muted = store.get('muted', false);
    bind();
    document.addEventListener('keydown', onKey);
    timers.push(setInterval(refreshProgress, 30000), setInterval(tickTime, 1000));
    state.playing = null; state.selected = null; state.focus = null;
    loadSources().catch(e => showEmpty(e.message));
  }
  function leave() {
    if (!root) return;
    stop();
    document.removeEventListener('keydown', onKey);
    timers.forEach(clearInterval); timers = [];
    clearTimeout(osdTimer); clearTimeout(epgTimer);
    root = null; video = null; state.playing = null;
  }
  return { enter, leave, html: () => '<div id="tv-root" class="tv-root" data-morph-keep></div>' };
}
