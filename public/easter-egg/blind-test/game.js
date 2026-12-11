// CO-102 : « Blind test » secret — 10 clics sur « Lecture aléatoire » du lecteur Spotify.
// Passe par le Spotify relié à Cockpit (Paramètres › Spotify) : appareils Spotify Connect, vos playlists et la recherche
// dans tout Spotify. Chaque titre arrive avec son artiste : la manche démarre et se corrige sans attendre le lecteur.
// Il faut trouver l'artiste ET le titre, dans une seule zone de texte. Chargé seulement au lancement.
// CO-104 : BlindTestModal — logique dans store.js, affichage dans components.js (RoundHeader, Player, AnswerInput,
// RevealCard, ResultsScreen) ; ce module garde le choix de playlist, la musique et le branchement des événements.
import { shuffle, normalize } from './match.js';
import { createBlindTest, recordResult, readBest } from './store.js';
import { esc, icon, CloseButton, RoundScreen, ResultsScreen, shareText } from './components.js';
import { spotifyApi } from '../../cockpit-spotify.js';

const PLAYLIST_KEY = 'mb.blindtest.playlist', DEVICE_KEY = 'mb.blindtest.device';
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export const filterPlaylists = (list, q) => { const n = normalize(q); return n ? list.filter(p => normalize(p.title).includes(n)) : list; };
// Départ dans le morceau (20 à 40 %) pour éviter les intros, sauf titres courts.
export const startAt = (durationMs, rand = Math.random) => durationMs > 90000 ? Math.round(durationMs * (0.2 + rand() * 0.2)) : 0;
// Appareil proposé : celui choisi la dernière fois s'il est là, sinon l'actif, sinon le premier.
export const pickDevice = (devices, saved) => (devices.find(d => d.id === saved) || devices.find(d => d.active) || devices[0])?.id || '';

// Met à jour `el` pour qu'il ait le contenu de `html`, en gardant les nœuds identiques : égaliseur animé, barre de temps
// en transition, champ de saisie (valeur, focus) survivent au rendu de chaque seconde. data-key distingue les blocs.
export function morph(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  patchChildren(el, tpl.content);
}
function patchChildren(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  b.forEach((y, i) => {
    const x = a[i];
    if (!x) return from.append(y);
    if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || x.nodeType === 1 && x.getAttribute('data-key') !== y.getAttribute('data-key')) return from.replaceChild(y, x);
    if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; return; }
    for (const { name } of [...x.attributes]) if (!y.hasAttribute(name)) x.removeAttribute(name);
    for (const { name, value } of [...y.attributes]) if (x.getAttribute(name) !== value) x.setAttribute(name, value);
    patchChildren(x, y);
  });
  for (let i = a.length - 1; i >= b.length; i--) a[i].remove();
}

let current = null;

export function launchBlindTest({ sources }) {
  if (current) return current;
  if (!document.querySelector('link[data-blind-test]')) {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = new URL('./blind-test.css', import.meta.url).href; css.dataset.blindTest = '';
    document.head.append(css);
  }
  const root = document.createElement('div');
  root.className = 'bt-overlay'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Blind test');
  document.body.append(root);
  const linked = () => !!sources?.cockpitSpotify?.linked?.();
  let screen = 'setup', game = null, vm = null, closed = false, searchTimer = 0;
  const pick = { playlists: null, devices: null, device: '', deviceError: '', query: '', error: '', busy: false };
  const remote = { results: null, busy: false, error: '', seq: 0 };

  const paint = html => { root.innerHTML = `<div class="bt-card">${html}</div>`; };
  const head = sub => `<header class="bt-head"><div class="bt-head-main"><p class="bt-kicker">Mode secret</p><h1 class="bt-h1">Blind test</h1>${sub ? `<p class="bt-sub">${sub}</p>` : ''}</div><div class="bt-head-side">${CloseButton()}</div></header>`;
  const part = (sel, html) => { const el = root.querySelector(sel); if (el) el.innerHTML = html; };
  const deviceId = () => pick.device;

  // ——— Choix : appareil, vos playlists (filtre) et tout Spotify ———
  function renderSetup() {
    if (closed || screen !== 'setup') return;
    if (!linked()) {
      return paint(`${head('Le blind test utilise le Spotify relié à Cockpit.')}
        <section class="bt-connect"><p>Reliez votre compte dans <b>Paramètres › Spotify</b> : identifiant et secret de l’appli Spotify, puis « Relier mon compte ». Revenez ensuite ici avec les 10 clics sur la lecture aléatoire.</p>
        <div class="bt-actions"><button class="bt-btn bt-primary" data-action="settings" data-bt-pass>Ouvrir les paramètres</button></div></section>`);
    }
    const last = load(PLAYLIST_KEY, null), best = last?.id ? readBest(localStorage, last.id) : 0;
    paint(`${head('Choisissez une playlist : un titre au hasard, trouvez l’artiste <b>et</b> le titre.')}
      ${last?.id && last.source === 'cockpit' ? `<button class="bt-btn bt-primary bt-last" data-bt="replay">${icon('replay', 18)}<span><small>Rejouer</small><b>${esc(last.title)}</b></span></button>` : ''}
      <div class="bt-devices"></div>
      <label class="bt-search"><span class="sr-only">Chercher une playlist</span><input type="search" data-bt-search placeholder="Chercher une playlist : les vôtres et tout Spotify" autocomplete="off" spellcheck="false" value="${esc(pick.query)}"></label>
      <div class="bt-results" aria-live="polite"></div>
      <div class="bt-global" aria-live="polite"></div>
      ${best ? `<p class="bt-muted bt-best">Record perso sur « ${esc(last.title)} » : ${best} pts</p>` : ''}`);
    renderDevices(); renderList(); renderGlobal();
    if (!pick.playlists && !pick.busy) loadPlaylists();
    if (!pick.devices) loadDevices();
    root.querySelector('[data-bt-search]')?.focus();
  }
  async function loadDevices() {
    part('.bt-devices', '<span class="bt-muted">Recherche des appareils Spotify…</span>');
    try { pick.devices = (await spotifyApi('devices')).devices || []; pick.deviceError = ''; }
    catch (e) { pick.devices = []; pick.deviceError = e.message; }
    pick.device = pickDevice(pick.devices, load(DEVICE_KEY, ''));
    renderDevices();
  }
  function renderDevices() {
    if (!pick.devices) return;
    const list = pick.devices;
    part('.bt-devices', list.length
      ? `<label><span>Lecture sur</span><select data-bt-device>${list.map(d => `<option value="${esc(d.id)}"${d.id === pick.device ? ' selected' : ''}>${esc(d.name)}${d.active ? ' · actif' : ''}</option>`).join('')}</select></label><button class="bt-icon-btn" data-bt="devices" aria-label="Actualiser les appareils">${icon('replay', 18)}</button>`
      : `<span class="bt-muted">${esc(pick.deviceError || 'Aucun appareil Spotify disponible : ouvrez Spotify sur le PC ou le téléphone, ou allumez une enceinte.')}</span><button class="bt-btn bt-secondary" data-bt="devices">${icon('replay', 18)}<span>Actualiser</span></button>`);
  }
  async function loadPlaylists() {
    pick.busy = true; pick.error = ''; renderList();
    try { pick.playlists = (await spotifyApi('playlists')).playlists || []; } catch (e) { pick.error = e.message; }
    pick.busy = false; renderList();
  }
  const item = (p, bt, i) => `<button type="button" class="bt-item" data-bt="${bt}" data-i="${i}"${p.spotifyOwned ? ' disabled title="Spotify ne laisse pas lire les titres de ses playlists éditoriales"' : ''}>${p.art ? `<img src="${esc(p.art)}" alt="" loading="lazy">` : `<i>${icon('list', 20)}</i>`}<span><b>${esc(p.title)}</b><small>${esc([p.owner && 'par ' + p.owner, p.total != null && p.total + ' titres', p.spotifyOwned && 'réservée à Spotify'].filter(Boolean).join(' · '))}</small></span></button>`;
  function renderList() {
    const all = pick.playlists || [], list = filterPlaylists(all, pick.query);
    part('.bt-results', pick.busy ? '<p class="bt-muted">Lecture de vos playlists…</p>'
      : pick.error ? `<p class="bt-error">${esc(pick.error)}</p><button class="bt-btn bt-secondary" data-bt="reload">Réessayer</button>`
      : `<p class="bt-crumb">Vos playlists${pick.query.trim() ? ` · ${list.length} sur ${all.length}` : ''}</p>
         <div class="bt-list">${list.map(p => item(p, 'pick', all.indexOf(p))).join('') || '<p class="bt-muted">Aucune de vos playlists ne correspond.</p>'}</div>`);
  }
  function globalSearch(q) {
    clearTimeout(searchTimer);
    const query = q.trim(), seq = ++remote.seq;
    if (query.length < 2) { remote.results = null; return renderGlobal(); }
    remote.busy = true; renderGlobal();
    searchTimer = setTimeout(async () => {
      try { const j = await spotifyApi('search?q=' + encodeURIComponent(query)); if (seq === remote.seq) { remote.results = j.playlists || []; remote.error = ''; } }
      catch (e) { if (seq === remote.seq) { remote.results = []; remote.error = e.message; } }
      if (seq === remote.seq) { remote.busy = false; renderGlobal(); }
    }, 350);
  }
  function renderGlobal() {
    if (pick.query.trim().length < 2) return part('.bt-global', '');
    const list = remote.results || [];
    part('.bt-global', `<p class="bt-crumb">Sur Spotify</p>
      ${remote.busy ? '<p class="bt-muted">Recherche…</p>' : remote.error ? `<p class="bt-error">${esc(remote.error)}</p>` : !list.length ? '<p class="bt-muted">Aucune playlist.</p>'
      : `<div class="bt-list">${list.map((p, i) => item(p, 'global-pick', i)).join('')}</div>`}`);
  }

  // ——— Partie : le store gère la logique, les composants l'affichage, ce module la musique et le DOM ———
  async function start(playlist) {
    stopGame(); screen = 'loading'; vm = null;
    paint(`${head()}<p class="bt-muted bt-center">Préparation de « ${esc(playlist.title)} »…</p>`);
    try {
      const tracks = shuffle((await spotifyApi('playlists/' + playlist.id + '/tracks')).tracks || []);
      if (closed) return;
      if (!tracks.length) throw new Error('Aucun titre jouable dans cette playlist.');
      if (!deviceId()) { await loadDevices(); if (!deviceId()) throw new Error('Aucun appareil Spotify disponible : ouvrez Spotify sur un appareil ou allumez une enceinte.'); }
      if (closed) return;
      save(PLAYLIST_KEY, { source: 'cockpit', id: playlist.id, title: playlist.title });
      screen = 'game';
      vm = { playlist, liked: {}, summary: null, record: null, shareNote: '' };
      game = createBlindTest({ tracks, onChange: () => render() });
      vm.state = game.state;
      render(); playRound();
    } catch (e) { if (closed) return; screen = 'setup'; renderSetup(); part('.bt-results', `<p class="bt-error">${esc(e.message)}</p><button class="bt-btn bt-secondary" data-bt="reload">Revenir à vos playlists</button>`); }
  }
  // Lance le titre de la manche ; le chrono ne part qu'une fois la musique lancée.
  async function playRound(replay = false) {
    const r = game?.state.cur; if (!r || closed) return;
    if (!replay) r.startMs = startAt(r.track.durationMs);
    try { await spotifyApi('player/play', { method: 'POST', body: { deviceId: deviceId(), uris: [r.track.uri], positionMs: r.startMs } }); }
    catch (e) { if (!replay && game?.state.cur === r && !closed) game.fail(e.message); return; }
    if (!replay && !closed && game?.state.cur === r) game.begin();
  }
  function advance() {
    if (!game) return;
    game.next();
    if (game.state.phase === 'round') { playRound(); focusSoon('#bt-guess'); }
  }
  // Affichage : différence avec le DOM en place (garde animations, transitions et focus).
  let lastPhase = '', lastIndex = -1;
  function render() {
    if (closed || screen !== 'game' || !game) return;
    const st = game.state;
    if (st.phase === 'end' && !vm.summary) {
      vm.summary = game.summary();
      vm.record = recordResult(localStorage, vm.playlist.id, vm.summary.score);
      pause();
    }
    card().classList.toggle('is-wide', st.phase === 'end');
    morph(card(), st.phase === 'end' ? ResultsScreen(vm) : RoundScreen({ ...vm, liked: st.cur?.track?.id ? (vm.liked[st.cur.track.id] ?? false) : undefined }));
    // Focus utile à chaque changement d'écran : la saisie en jeu, « Manche suivante » à la révélation, « Rejouer » à la fin.
    if (st.phase !== lastPhase || st.index !== lastIndex) {
      if (st.phase === 'reveal') focusSoon('[data-bt=next]');
      else if (st.phase === 'end') focusSoon('[data-bt=again]');
    }
    if (st.phase === 'round' && st.cur?.live && !root.contains(document.activeElement)) focusSoon('#bt-guess');
    lastPhase = st.phase; lastIndex = st.index;
  }
  const card = () => root.querySelector('.bt-card');
  const focusSoon = sel => requestAnimationFrame(() => { const el = root.querySelector(sel); if (el && !el.disabled) el.focus({ preventScroll: true }); });
  function stopGame() { game?.destroy(); game = null; }
  const pause = () => spotifyApi('player/pause', { method: 'POST', body: { deviceId: deviceId() } }).catch(() => {});
  async function share() {
    const text = shareText(vm);
    try {
      if (navigator.share) { await navigator.share({ title: 'Blind test', text }); vm.shareNote = 'Défi envoyé !'; }
      else { await navigator.clipboard.writeText(text); vm.shareNote = 'Score copié : collez-le à qui vous voulez défier.'; }
    } catch (e) { if (e?.name === 'AbortError') return; vm.shareNote = text; }
    render();
  }
  async function like() {
    const id = game?.state.cur?.track?.id; if (!id || vm.liked[id]) return;
    vm.liked[id] = true; render();
    try { await spotifyApi('saved', { method: 'POST', body: { id, saved: true } }); }
    catch { vm.liked[id] = false; render(); }
  }
  function close() {
    if (closed) return;
    closed = true; clearTimeout(searchTimer);
    if (game && game.state.phase !== 'end') pause();
    stopGame();
    document.removeEventListener('keydown', onKey, true);
    root.remove(); current = null;
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }

  root.addEventListener('click', e => {
    // « Ouvrir les paramètres » : on ferme le jeu et on laisse le clic remonter jusqu'à Cockpit.
    if (e.target.closest('[data-bt-pass]')) return close();
    const el = e.target.closest('[data-bt]'); if (!el || el.disabled) return;
    e.preventDefault(); e.stopPropagation();
    const act = el.dataset.bt, i = Number(el.dataset.i);
    if (act === 'quit') close();
    else if (act === 'pick') { const p = pick.playlists?.[i]; if (p) start(p); }
    else if (act === 'global-pick') { const p = remote.results?.[i]; if (p) start(p); }
    else if (act === 'reload') loadPlaylists();
    else if (act === 'devices') loadDevices();
    else if (act === 'replay') { const last = load(PLAYLIST_KEY, null); if (last?.id) start(last); }
    else if (act === 'again') start(vm.playlist);
    else if (act === 'change') { if (game && game.state.phase !== 'end') pause(); stopGame(); vm = null; screen = 'setup'; card().classList.remove('is-wide'); renderSetup(); }
    else if (act === 'skip') { if (game?.state.phase === 'reveal') advance(); else game?.skip(); }
    else if (act === 'next') advance();
    else if (act === 'retry') { game?.retry(); playRound(); }
    else if (act === 'hint') game?.hint();
    else if (act === 'replay-track') playRound(true);
    else if (act === 'share') share();
    else if (act === 'like') like();
  });
  root.addEventListener('input', e => { if (e.target.matches('[data-bt-search]')) { pick.query = e.target.value; renderList(); globalSearch(pick.query); } });
  root.addEventListener('change', e => { if (e.target.matches('[data-bt-device]')) { pick.device = e.target.value; save(DEVICE_KEY, pick.device); } });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const input = e.target.querySelector('input'), text = input?.value.trim() || '';
    if (!text || !game) return;
    input.value = '';
    game.guess(text);
  });
  document.addEventListener('keydown', onKey, true);
  renderSetup();
  return current = { close };
}
