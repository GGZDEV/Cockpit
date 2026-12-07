// CO-72 : TV en direct. Sources gérées par le serveur (/api/iptv/*) ; favoris, récents et dernière chaîne
// restent dans ce navigateur. Lecture HLS (hls.js) ou MPEG-TS (mpegts.js), chargés seulement au besoin.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem('cockpit.tv.' + key)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem('cockpit.tv.' + key, JSON.stringify(value)); } catch {} },
};
const FAV = '★ Favoris', RECENT = '↺ Récents', ALL = 'Toutes les chaînes';
const PAGE = 200;

const state = { sources: [], source: null, channels: [], byId: new Map(), groups: [], group: ALL, query: '', list: [], shown: 0,
  selected: null, playing: null, epg: new Map(), epgAsked: new Set(), favs: [], recents: [], engine: null, retried: false, zap: '' };

async function api(path, options = {}) {
  const r = await fetch('/api/iptv/' + path, { credentials: 'same-origin', headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}) }, ...options });
  if (r.status === 401) { location.reload(); throw new Error('Connexion requise.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Erreur ' + r.status);
  return data;
}

// ---------- horloge et utilitaires d'horaires ----------
const hm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const progress = p => p ? Math.max(0, Math.min(100, (Date.now() - p.start) / (p.stop - p.start) * 100)) : 0;
const current = id => (state.epg.get(id) || []).find(p => p.start <= Date.now() && p.stop > Date.now());
const tick = () => { $('tv-clock').textContent = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); };
tick(); setInterval(() => { tick(); refreshProgress(); }, 30000);

// ---------- sources ----------
async function loadSources() {
  state.sources = (await api('sources')).sources;
  const select = $('tv-source');
  select.innerHTML = state.sources.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  select.hidden = state.sources.length < 2;
  renderSourceList();
  if (!state.sources.length) { showEmpty('Aucune source TV. Ajoutez une liste M3U ou un compte Xtream Codes.'); $('tv-sources').showModal(); return; }
  const saved = store.get('source', null);
  await selectSource(state.sources.some(s => s.id === saved) ? saved : state.sources[0].id);
}
async function selectSource(id) {
  state.source = id; store.set('source', id); $('tv-source').value = id;
  state.favs = store.get('fav.' + id, []); state.recents = store.get('recent.' + id, []);
  state.epg.clear(); state.epgAsked.clear();
  showEmpty('Chargement des chaînes…');
  try {
    const data = await api('sources/' + id + '/channels');
    state.channels = data.channels; state.byId = new Map(data.channels.map(c => [c.id, c])); state.groups = data.groups; state.hasEpg = data.epg;
  } catch (e) { state.channels = []; state.byId = new Map(); state.groups = []; showEmpty(e.message); renderGroups(); return; }
  const last = store.get('last.' + id, null);
  state.group = store.get('group.' + id, ALL);
  if (!groupItems().some(([g]) => g === state.group)) state.group = ALL;
  renderGroups(); applyFilter();
  if (last && state.byId.has(last)) { select(last, false); play(last); }
}
function renderSourceList() {
  $('tv-source-list').innerHTML = state.sources.length ? state.sources.map(s => `<li><span>${esc(s.name)} <small>${esc(s.type === 'xtream' ? 'Xtream' : 'M3U')} · ${esc(s.host)}${s.epg ? ' · guide' : ''}</small></span>
    <button type="button" class="tv-icon" data-refresh="${esc(s.id)}" aria-label="Recharger ${esc(s.name)}" title="Recharger">↻</button>
    <button type="button" class="tv-icon" data-remove="${esc(s.id)}" aria-label="Supprimer ${esc(s.name)}" title="Supprimer">🗑</button></li>`).join('') : '<li><span><small>Aucune source pour l’instant.</small></span></li>';
}

// ---------- groupes et liste ----------
function groupItems() {
  const counts = new Map(); for (const c of state.channels) counts.set(c.group, (counts.get(c.group) || 0) + 1);
  return [[FAV, state.favs.filter(id => state.byId.has(id)).length], [RECENT, state.recents.filter(id => state.byId.has(id)).length], [ALL, state.channels.length], ...state.groups.map(g => [g, counts.get(g) || 0])];
}
function renderGroups() {
  $('tv-groups').innerHTML = groupItems().map(([g, n]) => `<li><button type="button" data-group="${esc(g)}" aria-current="${g === state.group}"><span>${esc(g)}</span><small>${n}</small></button></li>`).join('');
}
function applyFilter() {
  const q = state.query.trim().toLowerCase();
  let list;
  if (q) list = state.channels.filter(c => c.name.toLowerCase().includes(q));
  else if (state.group === FAV) list = state.favs.map(id => state.byId.get(id)).filter(Boolean);
  else if (state.group === RECENT) list = state.recents.map(id => state.byId.get(id)).filter(Boolean);
  else if (state.group === ALL) list = state.channels;
  else list = state.channels.filter(c => c.group === state.group);
  state.list = list; state.shown = 0;
  $('tv-group-title').textContent = q ? 'Recherche' : state.group;
  $('tv-count').textContent = list.length ? String(list.length) : '';
  $('tv-channels').innerHTML = '';
  $('tv-empty').hidden = !!list.length;
  if (!list.length) $('tv-empty').textContent = q ? 'Aucune chaîne ne correspond.' : state.group === FAV ? 'Pas encore de favoris : ☆ sur le lecteur pour en ajouter.' : 'Aucune chaîne.';
  more();
}
function showEmpty(text) { $('tv-channels').innerHTML = ''; $('tv-empty').hidden = false; $('tv-empty').textContent = text; $('tv-count').textContent = ''; }
function rowHtml(c, index) {
  const p = current(c.id), fav = state.favs.includes(c.id);
  const logo = c.logo ? `<img class="tv-logo" loading="lazy" src="${esc(c.logo)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'tv-logo none',textContent:'TV'}))">` : '<span class="tv-logo none">TV</span>';
  return `<li class="tv-ch${state.playing === c.id ? ' playing' : ''}" role="option" id="ch-${c.id}" data-id="${c.id}" aria-selected="${state.selected === c.id}">
    <span class="tv-ch-num">${esc(c.num || index + 1)}</span>${logo}
    <span class="tv-ch-text"><div class="tv-ch-name">${esc(c.name)}</div><div class="tv-ch-prog">${p ? esc(hm(p.start) + ' ' + p.title) : ''}</div>${p ? `<div class="tv-bar"><i style="width:${progress(p)}%"></i></div>` : ''}</span>
    <span class="tv-ch-fav">${fav ? '★' : ''}</span></li>`;
}
function more() {
  const start = state.shown, end = Math.min(state.list.length, start + PAGE);
  if (start >= end) return;
  $('tv-channels').insertAdjacentHTML('beforeend', state.list.slice(start, end).map((c, i) => rowHtml(c, start + i)).join(''));
  state.shown = end;
  loadEpg(state.list.slice(start, end).map(c => c.id));
}
function updateRow(id) {
  const el = document.getElementById('ch-' + id); if (!el) return;
  el.outerHTML = rowHtml(state.byId.get(id), state.list.findIndex(c => c.id === id));
}
function refreshProgress() { for (let i = 0; i < state.shown; i++) if (state.epg.get(state.list[i].id)?.length) updateRow(state.list[i].id); renderInfo(); renderOsd(); }
$('tv-channels').parentElement.addEventListener('scroll', e => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) more(); });

// ---------- guide des programmes ----------
let epgTimer;
function loadEpg(ids) {
  if (!state.hasEpg) return;
  ids.filter(id => !state.epgAsked.has(id)).forEach(id => state.epgAsked.add(id));
  clearTimeout(epgTimer);
  epgTimer = setTimeout(async () => {
    const wanted = [...state.epgAsked].filter(id => !state.epg.has(id));
    const source = state.source;
    for (let i = 0; i < wanted.length; i += 150) {
      const batch = wanted.slice(i, i + 150);
      try {
        const { programmes } = await api('sources/' + source + '/epg?ids=' + batch.join(','));
        if (source !== state.source) return;
        for (const id of batch) { state.epg.set(id, programmes[id] || []); updateRow(id); }
        if (batch.includes(state.playing)) { renderInfo(); renderOsd(); }
      } catch { for (const id of batch) state.epg.set(id, []); }
    }
  }, 150);
}
function renderInfo() {
  const c = state.byId.get(state.playing || state.selected), box = $('tv-info');
  if (!c) { box.innerHTML = ''; return; }
  const list = (state.epg.get(c.id) || []).filter(p => p.stop > Date.now()), now = list.find(p => p.start <= Date.now());
  box.innerHTML = `<div class="when">${esc(c.group)}${c.num ? ' · ' + esc(c.num) : ''}</div><h2>${esc(c.name)}</h2>` +
    (now ? `<div class="when">${hm(now.start)} – ${hm(now.stop)} · ${esc(now.title)}</div><div class="tv-bar"><i style="width:${progress(now)}%"></i></div>${now.desc ? `<p>${esc(now.desc)}</p>` : ''}` : state.hasEpg ? '<p class="when">Pas de programme connu pour cette chaîne.</p>' : '') +
    (list.length > (now ? 1 : 0) ? `<ul class="tv-next">${list.filter(p => p !== now).slice(0, 6).map(p => `<li><time>${hm(p.start)} – ${hm(p.stop)}</time><span>${esc(p.title)}</span></li>`).join('')}</ul>` : '');
}

// ---------- lecture ----------
const video = $('tv-video');
video.volume = store.get('volume', 0.8); video.muted = store.get('muted', false);
const scripts = {};
const loadScript = src => scripts[src] ||= new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Lecteur indisponible.')); document.head.append(s); });
function status(text) { $('tv-status').textContent = text || ''; }
function stop() {
  const e = state.engine; state.engine = null;
  try { if (e?.unload) { e.pause(); e.unload(); e.detachMediaElement(); } e?.destroy(); } catch {}
  video.removeAttribute('src'); video.load();
}
async function start(url, kind, id) {
  stop();
  if (kind === 'hls' && !video.canPlayType('application/vnd.apple.mpegurl')) {
    await loadScript('/vendor/hls.min.js');
    if (state.playing !== id) return;
    const hls = new window.Hls({ maxBufferLength: 30, backBufferLength: 30 });
    state.engine = hls;
    hls.on(window.Hls.Events.ERROR, (_e, d) => {
      if (!d.fatal || state.engine !== hls) return;
      if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR) return hls.recoverMediaError();
      fallback(url, 'hls', id);
    });
    hls.loadSource(url); hls.attachMedia(video);
  } else if (kind === 'ts') {
    await loadScript('/vendor/mpegts.min.js');
    if (state.playing !== id) return;
    const m = window.mpegts;
    if (!m.getFeatureList().mseLivePlayback) return fallback(url, 'ts', id);
    const p = m.createPlayer({ type: 'mpegts', isLive: true, url }, { enableWorker: true, liveBufferLatencyChasing: true, lazyLoad: false });
    state.engine = p;
    p.on(m.Events.ERROR, () => { if (state.engine === p) fallback(url, 'ts', id); });
    p.attachMediaElement(video); p.load();
  } else video.src = url;
  video.play().catch(e => { if (e.name === 'NotAllowedError' && state.playing === id) status('Appuyez sur lecture pour démarrer.'); });
}
// Une adresse sans extension peut être du HLS comme du MPEG-TS : on tente l'autre lecteur une fois.
function fallback(url, kind, id) {
  if (state.playing !== id) return;
  if (!state.retried && kind !== 'file') { state.retried = true; status('Changement de lecteur…'); return start(url, kind === 'hls' ? 'ts' : 'hls', id); }
  stop(); status('Cette chaîne ne peut pas être lue dans le navigateur (flux hors ligne ou format non pris en charge).');
}
video.addEventListener('playing', () => status(''));
video.addEventListener('waiting', () => status('Chargement…'));
video.addEventListener('error', () => { if (video.getAttribute('src')) fallback(video.currentSrc, 'file', state.playing); });

async function play(id) {
  const c = state.byId.get(id); if (!c) return;
  const previous = state.playing;
  state.playing = id; state.retried = false;
  if (previous) updateRow(previous); updateRow(id);
  store.set('last.' + state.source, id);
  state.recents = [id, ...state.recents.filter(x => x !== id)].slice(0, 30); store.set('recent.' + state.source, state.recents); renderGroups();
  status('Chargement de ' + c.name + '…'); renderInfo(); renderOsd(); flashOsd();
  loadEpg([id]);
  try {
    const { url, kind } = await api('sources/' + state.source + '/play/' + id);
    if (state.playing === id) await start(url, kind, id);
  } catch (e) { if (state.playing === id) status(e.message); }
}
function renderOsd() {
  const c = state.byId.get(state.playing); if (!c) return;
  const p = current(c.id);
  $('tv-osd-name').textContent = (c.num ? c.num + ' · ' : '') + c.name;
  $('tv-osd-prog').textContent = p ? hm(p.start) + ' – ' + hm(p.stop) + ' · ' + p.title : '';
  $('tv-osd-bar').style.width = progress(p) + '%';
  $('tv-osd-logo').src = c.logo || '';
  const fav = state.favs.includes(c.id);
  $('tv-fav').textContent = fav ? '★' : '☆'; $('tv-fav').setAttribute('aria-label', fav ? 'Retirer des favoris' : 'Ajouter aux favoris');
  $('tv-mute').textContent = video.muted ? '🔇' : '🔊'; $('tv-volume').value = Math.round(video.volume * 100);
}
let osdTimer;
function flashOsd() { $('tv-player').classList.add('osd'); clearTimeout(osdTimer); osdTimer = setTimeout(() => $('tv-player').classList.remove('osd'), 3500); }
function zap(step) {
  const list = state.list.length ? state.list : state.channels; if (!list.length) return;
  const i = list.findIndex(c => c.id === state.playing);
  const next = list[(i + step + list.length) % list.length];
  select(next.id, true); play(next.id);
}
function select(id, scroll) {
  const old = state.selected; state.selected = id;
  if (old) document.getElementById('ch-' + old)?.setAttribute('aria-selected', 'false');
  let el = document.getElementById('ch-' + id);
  const index = state.list.findIndex(c => c.id === id);
  while (!el && index >= state.shown && state.shown < state.list.length) { more(); el = document.getElementById('ch-' + id); }
  el?.setAttribute('aria-selected', 'true');
  $('tv-channels').setAttribute('aria-activedescendant', el ? el.id : '');
  if (scroll) el?.scrollIntoView({ block: 'nearest' });
  if (!state.playing) renderInfo();
}
function toggleFav() {
  const id = state.playing; if (!id) return;
  state.favs = state.favs.includes(id) ? state.favs.filter(x => x !== id) : [...state.favs, id];
  store.set('fav.' + state.source, state.favs); renderOsd(); updateRow(id); renderGroups();
  if (state.group === FAV) applyFilter();
}
function fullscreen() {
  const el = $('tv-player');
  if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen?.().catch(() => {}) ?? video.webkitEnterFullscreen?.();
}

// ---------- événements ----------
$('tv-groups').addEventListener('click', e => {
  const b = e.target.closest('[data-group]'); if (!b) return;
  state.group = b.dataset.group; store.set('group.' + state.source, state.group);
  state.query = ''; $('tv-search').value = '';
  renderGroups(); applyFilter(); $('tv-channels').parentElement.scrollTop = 0;
});
$('tv-channels').addEventListener('click', e => { const li = e.target.closest('[data-id]'); if (li) { select(li.dataset.id); play(li.dataset.id); } });
$('tv-channels').addEventListener('keydown', e => {
  const i = state.list.findIndex(c => c.id === state.selected);
  const go = n => { const c = state.list[Math.max(0, Math.min(state.list.length - 1, n))]; if (c) select(c.id, true); };
  if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1);
  else if (e.key === 'PageDown') go(i + 10); else if (e.key === 'PageUp') go(i - 10);
  else if (e.key === 'Enter' && state.selected) play(state.selected); else return;
  e.preventDefault();
});
let searchTimer;
$('tv-search').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = e.target.value; applyFilter(); }, 120); });
$('tv-source').addEventListener('change', e => selectSource(e.target.value));
$('tv-player').addEventListener('mousemove', flashOsd);
$('tv-player').addEventListener('dblclick', e => { if (!e.target.closest('.tv-osd-actions')) fullscreen(); });
video.addEventListener('click', () => { flashOsd(); $('tv-player').focus(); });
$('tv-osd').addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'prev') zap(-1); else if (act === 'next') zap(1); else if (act === 'fav') toggleFav(); else if (act === 'full') fullscreen();
  else if (act === 'mute') { video.muted = !video.muted; store.set('muted', video.muted); renderOsd(); }
  else if (act === 'pip') (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture?.())?.catch?.(() => {});
});
if (!document.pictureInPictureEnabled) $('tv-pip').hidden = true;
$('tv-volume').addEventListener('input', e => { video.volume = e.target.value / 100; video.muted = false; store.set('volume', video.volume); store.set('muted', false); renderOsd(); });
// Télécommande : flèches/Page sur le lecteur pour zapper, chiffres pour aller à un numéro, F plein écran, M muet.
document.addEventListener('keydown', e => {
  if (e.target.closest?.('input,select,textarea,dialog') || e.ctrlKey || e.metaKey || e.altKey) return;
  const onPlayer = document.fullscreenElement || e.target.closest?.('#tv-player');
  if (onPlayer && (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'ChannelUp')) zap(-1);
  else if (onPlayer && (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'ChannelDown')) zap(1);
  else if (e.key === 'f' || e.key === 'F') fullscreen();
  else if (e.key === 'm' || e.key === 'M') { video.muted = !video.muted; store.set('muted', video.muted); renderOsd(); flashOsd(); }
  else if (e.key === 'i' || e.key === 'I') flashOsd();
  else if (/^\d$/.test(e.key) && state.channels.length) {
    state.zap = (state.zap + e.key).slice(-4); $('tv-zap').hidden = false; $('tv-zap').textContent = state.zap;
    clearTimeout(state.zapTimer);
    state.zapTimer = setTimeout(() => {
      const n = state.zap; state.zap = ''; $('tv-zap').hidden = true;
      const c = state.channels.find(x => x.num === n) || state.channels[Number(n) - 1];
      if (c) { if (!state.list.includes(c)) { state.group = ALL; state.query = ''; $('tv-search').value = ''; renderGroups(); applyFilter(); } select(c.id, true); play(c.id); }
    }, 1200);
  } else return;
  e.preventDefault();
});

// ---------- gestion des sources ----------
$('tv-manage').addEventListener('click', () => $('tv-sources').showModal());
$('tv-add').addEventListener('change', e => {
  if (e.target.name !== 'type') return;
  for (const el of document.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== e.target.value;
});
$('tv-add').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target), button = e.target.querySelector('button[type=submit]');
  button.disabled = true; button.textContent = 'Vérification de la source…'; $('tv-add-error').textContent = '';
  try {
    const { source } = await api('sources', { method: 'POST', body: JSON.stringify(Object.fromEntries(form)) });
    e.target.reset(); for (const el of document.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== 'm3u';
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
      e.target.closest('button').disabled = true;
      await api('sources/' + refresh + '/refresh', { method: 'POST' });
      if (state.source === refresh) await selectSource(refresh);
      e.target.closest('button').disabled = false;
    }
  } catch (err) { alert(err.message); }
});

loadSources().catch(e => showEmpty(e.message));
