// CO-102 : « Blind test » secret — 10 clics sur « Lecture aléatoire » du lecteur Spotify.
// Tout passe par l'intégration Spotify de Home Assistant : on choisit l'appareil (sources Spotify Connect) et une de
// ses playlists, puis chaque manche joue un titre au hasard. Il faut trouver l'artiste ET le titre, dans une seule
// zone de texte. Chargé seulement au lancement.
import { check, roundPoints, shuffle, trackId, normalize } from './match.js';

const ROUNDS = 10, ROUND_SECONDS = 30, REVEAL_SECONDS = 6, WAKE_TIMEOUT = 12000;
const PLAYLIST_KEY = 'mb.blindtest.playlist', BEST_KEY = 'mb.blindtest.best', DEVICE_KEY = 'mb.blindtest.device';
// MediaPlayerEntityFeature : sans appareil actif, l'entité Spotify de HA n'expose plus que le choix de la source.
export const FEATURE = { PLAY_MEDIA: 512, SELECT_SOURCE: 2048, BROWSE_MEDIA: 131072 };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const playable = it => it?.can_play && !it.can_expand && (trackId(it.media_content_id) || /track/i.test(it.media_content_type || it.media_class || ''));
export const supports = (st, bit) => { const f = st?.attributes?.supported_features; return f == null || (Number(f) & bit) === bit; };

// Messages de Home Assistant rendus lisibles.
export function haMessage(e) {
  const m = e?.message || String(e || '');
  if (/does not support (browsing media|action media_player\.(play_media|select_source))/i.test(m)) return 'Spotify n’a pas d’appareil actif : choisissez où jouer ci-dessus (Spotify doit être ouvert sur cet appareil, ou l’enceinte allumée).';
  return m;
}

// Les playlists de l'utilisateur dans la bibliothèque Spotify de HA (dossier « Playlists » de la racine) et les
// collections utiles à côté (titres likés, top titres) : tout ce qui contient des titres jouables.
const PLAYLISTS = /current_user_playlists$/, EXTRAS = /current_user_(saved_tracks|top_tracks|recently_played)$/;
export function libraryFolders(root) {
  const kids = root?.children || [];
  const playlists = kids.find(c => PLAYLISTS.test(c.media_content_id || '')) || kids.find(c => /playlist/i.test(c.title || '') && c.can_expand);
  return { playlists, extras: kids.filter(c => EXTRAS.test(c.media_content_id || '')) };
}
export const filterPlaylists = (list, q) => { const n = normalize(q); return n ? list.filter(p => normalize(p.title).includes(n)) : list; };

let current = null;

// sources : le modèle de Cockpit (sources.ha, sources.data.states, sources.action, évènement « change »).
export function launchBlindTest({ sources, entity }) {
  if (current) return current;
  if (!sources?.ha || !entity) throw new Error('Blind test : lecteur Spotify Home Assistant introuvable.');
  if (!document.querySelector('link[data-blind-test]')) {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = new URL('./blind-test.css', import.meta.url).href; css.dataset.blindTest = '';
    document.head.append(css);
  }
  const root = document.createElement('div');
  root.className = 'bt-overlay'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Blind test');
  document.body.append(root);
  const ha = sources.ha;
  const state = () => (sources.data.states || []).find(s => s.entity_id === entity);
  const media = url => !url ? '' : /^https?:/.test(url) ? url : ha.baseUrl ? ha.baseUrl + url : '';
  const nudge = () => sources.action('homeassistant', 'update_entity', entity).catch(() => {});
  let screen = 'setup', game = null, timer = 0, closed = false;
  const lib = { playlists: null, extras: [], query: '', error: '', busy: false, waking: false };

  const paint = html => { root.innerHTML = `<div class="bt-card">${html}</div>`; };
  const head = sub => `<header class="bt-head"><div><p class="bt-kicker">Mode secret</p><h2>Blind test</h2>${sub ? `<p class="bt-sub">${sub}</p>` : ''}</div><button class="bt-x" data-bt="quit" aria-label="Quitter le blind test">✕</button></header>`;
  const part = (sel, html) => { const el = root.querySelector(sel); if (el) el.innerHTML = html; };

  // Attend un état du lecteur (HA ne le pousse qu'après le prochain rafraîchissement Spotify : on le relance au passage).
  function waitState(pred, ms, nudges = [1500, 5000]) {
    return new Promise(resolve => {
      const timers = nudges.filter(t => t < ms).map(t => setTimeout(nudge, t));
      const done = st => { clearTimeout(to); timers.forEach(clearTimeout); sources.removeEventListener('change', on); resolve(st); };
      const on = () => { if (closed) return done(null); const st = state(); if (st && pred(st)) done(st); };
      const to = setTimeout(() => done(null), ms);
      sources.addEventListener('change', on); on();
    });
  }

  // ——— Appareil : les sources Spotify Connect du lecteur HA ———
  const devices = () => { const a = state()?.attributes || {}; return Array.isArray(a.source_list) ? a.source_list : []; };
  const chosenDevice = () => { const list = devices(), cur = state()?.attributes?.source, saved = load(DEVICE_KEY, ''); return list.includes(saved) ? saved : list.includes(cur) ? cur : list[0] || ''; };
  // Avant de jouer : bascule sur l'appareil choisi et attend que Spotify y soit actif (lecture possible).
  async function ensureDevice(bit = FEATURE.PLAY_MEDIA) {
    const st = state(), device = chosenDevice();
    if (device && st?.attributes?.source !== device) {
      await sources.action('media_player', 'select_source', entity, { source: device }).catch(e => { throw new Error(haMessage(e)); });
      await waitState(s => s.attributes.source === device && supports(s, bit), WAKE_TIMEOUT);
    } else if (!supports(st, bit)) await waitState(s => supports(s, bit), WAKE_TIMEOUT / 2, [0, 3000]);
    if (!supports(state(), bit)) throw new Error(devices().length ? 'Spotify ne répond pas sur « ' + (device || '?') + ' » : vérifiez que l’appareil est allumé et réessayez.' : haMessage({ message: 'does not support browsing media' }));
  }
  function deviceRow() {
    const list = devices(), dev = chosenDevice();
    return list.length
      ? `<label><span>Lecture sur</span><select data-bt-device>${list.map(d => `<option${d === dev ? ' selected' : ''}>${esc(d)}</option>`).join('')}</select></label><button class="bt-link-btn" data-bt="refresh" aria-label="Actualiser les appareils">↻</button>`
      : `<span class="bt-muted">Aucun appareil Spotify disponible : ouvrez Spotify sur le PC ou le téléphone, ou allumez une enceinte.</span><button class="bt-link-btn" data-bt="refresh">↻ Actualiser</button>`;
  }

  // ——— Écran de choix : vos playlists, filtrables ———
  function renderSetup() {
    if (closed || screen !== 'setup') return;
    const last = load(PLAYLIST_KEY, null), best = load(BEST_KEY, 0);
    paint(`${head('Choisissez une de vos playlists : un titre au hasard, trouvez l’artiste <b>et</b> le titre.')}
      ${last?.id && last.source !== 'spotify' ? `<button class="bt-primary bt-last" data-bt="replay"><span>Rejouer</span><b>${esc(last.title)}</b></button>` : ''}
      <div class="bt-devices">${deviceRow()}</div>
      <label class="bt-search"><span class="sr-only">Chercher dans vos playlists</span><input type="search" data-bt-search placeholder="Chercher dans vos playlists" autocomplete="off" spellcheck="false" value="${esc(lib.query)}"></label>
      <div class="bt-results" aria-live="polite"></div>
      ${best ? `<p class="bt-muted bt-best">Meilleur score : ${best} pts</p>` : ''}`);
    renderList();
    if (!lib.playlists && !lib.busy) loadLibrary();
  }
  async function loadLibrary(wake = false) {
    lib.busy = true; lib.error = ''; renderList();
    try {
      if (wake || !supports(state(), FEATURE.BROWSE_MEDIA)) { lib.waking = true; renderList(); await ensureDevice(FEATURE.BROWSE_MEDIA); }
      const rootNode = await ha.browseMedia(entity);
      const { playlists, extras } = libraryFolders(rootNode);
      if (!playlists) throw new Error('Dossier « Playlists » introuvable dans la bibliothèque Spotify de Home Assistant.');
      const res = await ha.browseMedia(entity, playlists.media_content_id, playlists.media_content_type);
      lib.playlists = (res.children || []).filter(c => c.can_expand || c.can_play);
      lib.extras = extras;
    } catch (e) { lib.error = haMessage(e); }
    lib.busy = false; lib.waking = false; renderList();
  }
  function renderList() {
    const all = lib.playlists || [], list = filterPlaylists(all, lib.query);
    const item = (p, kind, i) => `<button class="bt-item" data-bt="pick" data-kind="${kind}" data-i="${i}">${p.thumbnail ? `<img src="${esc(media(p.thumbnail))}" alt="" loading="lazy">` : '<i>♪</i>'}<span><b>${esc(p.title)}</b></span></button>`;
    part('.bt-results', lib.busy ? `<p class="bt-muted">${lib.waking ? 'Réveil de Spotify sur l’appareil choisi…' : 'Lecture de vos playlists…'}</p>`
      : lib.error ? `<p class="bt-error">${esc(lib.error)}</p><button class="bt-ghost" data-bt="reload">Réessayer</button>`
      : `${!lib.query && lib.extras.length ? `<div class="bt-list">${lib.extras.map((p, i) => item(p, 'extra', i)).join('')}</div>` : ''}
         <p class="bt-crumb">Vos playlists${lib.query ? ` · ${list.length} sur ${all.length}` : ''}</p>
         <div class="bt-list">${list.map(p => item(p, 'playlist', all.indexOf(p))).join('') || '<p class="bt-muted">Aucune playlist ne correspond.</p>'}</div>`);
  }

  // ——— Partie ———
  async function start(playlist) {
    screen = 'loading'; paint(`${head()}<p class="bt-muted bt-center">Préparation de « ${esc(playlist.title)} »…</p>`);
    try {
      if (!supports(state(), FEATURE.BROWSE_MEDIA)) await ensureDevice(FEATURE.BROWSE_MEDIA);
      const res = await ha.browseMedia(entity, playlist.id, playlist.type).catch(e => { throw new Error(haMessage(e)); });
      const tracks = shuffle((res.children || []).filter(playable).map(it => ({ uri: it.media_content_id, type: it.media_content_type || 'track', title: it.title, art: media(it.thumbnail) })));
      if (!tracks.length) throw new Error('Aucun titre jouable dans cette playlist.');
      save(PLAYLIST_KEY, { source: 'ha', ...playlist });
      game = { playlist, tracks, round: 0, total: Math.min(ROUNDS, tracks.length), score: 0, history: [] };
      nextRound();
    } catch (e) { screen = 'setup'; lib.error = e.message || String(e); renderSetup(); }
  }
  async function nextRound() {
    if (closed) return;
    clearInterval(timer);
    if (game.round >= game.total) return finish();
    const track = game.tracks[game.round++];
    screen = 'round';
    // Le titre est connu par la bibliothèque ; l'artiste arrivera avec l'état du lecteur, sans bloquer la manche.
    const r = game.cur = { track, found: { artist: false, title: false }, left: ROUND_SECONDS, answer: { title: track.title, artist: '', art: track.art }, tries: [], live: false };
    paintRound('Lancement du titre…');
    try {
      await ensureDevice();
      await sources.action('media_player', 'play_media', entity, { media_content_id: track.uri, media_content_type: track.type }).catch(e => { throw new Error(haMessage(e)); });
    } catch (e) { if (game?.cur === r && !closed) paintRound(e.message, true); return; }
    if (closed || game?.cur !== r) return;
    r.live = true; paintRound();
    const startedAt = Date.now();
    timer = setInterval(() => { if (--r.left <= 0) reveal(); else tick(); }, 1000);
    const id = trackId(track.uri), want = normalize(track.title);
    const st = await waitState(s => id ? trackId(s.attributes.media_content_id) === id : normalize(s.attributes.media_title) === want, ROUND_SECONDS * 1000, [1500, 6000, 15000]);
    if (!st || closed || game?.cur !== r) return;
    const a = st.attributes;
    r.answer = { title: a.media_title || track.title, artist: a.media_artist || '', album: a.media_album_name || '', art: media(a.entity_picture) || track.art };
    // Démarrage dans le morceau, seulement si l'état est arrivé vite (sinon on a déjà entendu le début).
    const dur = Number(a.media_duration) || 0;
    if (dur > 90 && Date.now() - startedAt < 3000) sources.action('media_player', 'media_seek', entity, { seek_position: Math.round(dur * (0.2 + Math.random() * 0.2)) }).catch(() => {});
    // Ce qui a été tapé avant l'arrivée de l'artiste compte aussi.
    for (const t of r.tries) { const hit = check(t, r.answer); r.found = { artist: r.found.artist || hit.artist, title: r.found.title || hit.title }; }
    if (screen !== 'round') return;
    if (r.found.artist && r.found.title) return reveal();
    part('.bt-chips', chips(r));
  }
  const chip = (label, ok, value, plain = false) => `<span class="bt-chip${ok ? ' is-ok' : ''}">${ok ? '✓' : plain ? '✗' : '?'} ${label}${ok && !plain && value ? ` : <b>${esc(value)}</b>` : ''}</span>`;
  const chips = (r, plain = false) => chip('Artiste', r.found.artist, r.answer.artist, plain) + chip('Titre', r.found.title, r.answer.title, plain);
  function paintRound(note = '', failed = false) {
    const r = game.cur, live = r.live && !failed;
    paint(`${head(`Manche ${game.round}/${game.total} · ${esc(game.playlist.title)}`)}
      <div class="bt-stage"><div class="bt-eq${live ? ' is-live' : ''}" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
        <div class="bt-score"><b>${game.score}</b> pts</div></div>
      <div class="bt-timer"><i style="width:${r.left / ROUND_SECONDS * 100}%"></i></div>
      <div class="bt-chips">${chips(r)}</div>
      <form class="bt-guess" data-bt-form="guess"><input name="guess" placeholder="Artiste, titre… ou les deux" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Votre réponse" ${live ? '' : 'disabled'}><button class="bt-primary" ${live ? '' : 'disabled'}>Valider</button></form>
      <p class="bt-note${failed ? ' bt-error' : ''}" aria-live="polite">${esc(note)}</p>
      <div class="bt-actions">${failed ? '<button class="bt-ghost" data-bt="change">Changer de playlist</button><button class="bt-ghost" data-bt="retry">Réessayer</button><button class="bt-primary" data-bt="skip">Titre suivant</button>' : '<button class="bt-ghost" data-bt="skip">Passer</button>'}</div>`);
    root.querySelector('[name=guess]:not([disabled])')?.focus();
  }
  function tick() { const bar = root.querySelector('.bt-timer i'); if (bar) bar.style.width = game.cur.left / ROUND_SECONDS * 100 + '%'; }
  function guess(text) {
    const r = game.cur; if (!r?.live || screen !== 'round') return;
    r.tries.push(text);
    const hit = check(text, r.answer), before = { ...r.found };
    r.found = { artist: r.found.artist || hit.artist, title: r.found.title || hit.title };
    const fresh = [r.found.artist && !before.artist && 'artiste', r.found.title && !before.title && 'titre'].filter(Boolean);
    if (r.found.artist && r.found.title) return reveal();
    paintRound(fresh.length ? `Bien vu : ${fresh.join(' et ')} !` : `« ${text} » : non.`);
    root.classList.remove('bt-hit', 'bt-miss'); void root.offsetWidth; root.classList.add(fresh.length ? 'bt-hit' : 'bt-miss');
  }
  function reveal() {
    clearInterval(timer);
    const r = game.cur; if (!r || screen !== 'round') return;
    screen = 'reveal';
    const pts = roundPoints(r.found); game.score += pts;
    const a = r.answer;
    game.history.push({ ...a, found: r.found, pts });
    paint(`${head(`Manche ${game.round}/${game.total}`)}
      <div class="bt-reveal">${a.art ? `<img src="${esc(a.art)}" alt="Pochette">` : '<div class="bt-art-ph" aria-hidden="true">♪</div>'}
        <div><p class="bt-r-title">${esc(a.title)}</p><p class="bt-r-artist">${esc(a.artist || 'Artiste non communiqué par Home Assistant')}</p>
        <div class="bt-chips">${chips(r, true)}</div>
        <p class="bt-pts">${pts ? `+${pts} pt${pts > 1 ? 's' : ''}${pts === 3 ? ' · carton plein !' : ''}` : 'Raté !'}</p></div></div>
      <div class="bt-actions"><span class="bt-score"><b>${game.score}</b> pts</span><button class="bt-primary" data-bt="next">${game.round >= game.total ? 'Résultats' : 'Titre suivant'} ›</button></div>`);
    root.querySelector('[data-bt=next]')?.focus();
    let left = REVEAL_SECONDS;
    timer = setInterval(() => { if (--left <= 0) nextRound(); }, 1000);
  }
  const pause = () => sources.action('media_player', 'media_pause', entity).catch(() => {});
  function finish() {
    clearInterval(timer); screen = 'end';
    pause();
    const max = game.total * 3, best = load(BEST_KEY, 0), record = game.score > best;
    if (record) save(BEST_KEY, game.score);
    paint(`${head('Partie terminée')}
      <div class="bt-final"><b>${game.score}</b><span>/ ${max} pts${record ? ' · nouveau record !' : best ? ` · record : ${best}` : ''}</span></div>
      <ol class="bt-recap">${game.history.map(h => `<li><span>${esc(h.artist || '?')} — ${esc(h.title)}</span><b>${h.found.artist ? '✓' : '·'}${h.found.title ? '✓' : '·'}</b></li>`).join('')}</ol>
      <div class="bt-actions"><button class="bt-ghost" data-bt="change">Changer de playlist</button><button class="bt-primary" data-bt="replay">Rejouer</button></div>`);
  }
  function close() {
    if (closed) return;
    closed = true; clearInterval(timer);
    if (game && screen !== 'end') pause();
    document.removeEventListener('keydown', onKey, true);
    root.remove(); current = null;
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }

  root.addEventListener('click', e => {
    const el = e.target.closest('[data-bt]'); if (!el || el.disabled) return;
    e.preventDefault(); e.stopPropagation();
    const act = el.dataset.bt;
    if (act === 'quit') close();
    else if (act === 'pick') {
      const p = (el.dataset.kind === 'extra' ? lib.extras : lib.playlists || [])[Number(el.dataset.i)];
      if (p) start({ id: p.media_content_id, type: p.media_content_type, title: p.title });
    }
    else if (act === 'reload') loadLibrary(true);
    else if (act === 'refresh') { nudge().then(() => setTimeout(() => part('.bt-devices', deviceRow()), 1500)); }
    else if (act === 'replay') { const last = load(PLAYLIST_KEY, null); if (last?.id) start({ id: last.id, type: last.type, title: last.title }); }
    else if (act === 'change') { clearInterval(timer); if (game) pause(); screen = 'setup'; game = null; renderSetup(); }
    else if (act === 'skip') reveal();
    else if (act === 'retry') { game.round--; nextRound(); }
    else if (act === 'next') nextRound();
  });
  root.addEventListener('input', e => { if (e.target.matches('[data-bt-search]')) { lib.query = e.target.value; renderList(); } });
  root.addEventListener('change', e => {
    if (!e.target.matches('[data-bt-device]')) return;
    save(DEVICE_KEY, e.target.value);
    // Choisir l'appareil y réveille Spotify ; si la bibliothèque n'avait pas répondu, on la relit ensuite.
    sources.action('media_player', 'select_source', entity, { source: e.target.value }).then(() => { if (!lib.playlists) loadLibrary(true); }).catch(err => { lib.error = haMessage(err); renderList(); });
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const text = e.target.querySelector('input')?.value.trim() || '';
    if (text) guess(text);
  });
  document.addEventListener('keydown', onKey, true);
  renderSetup();
  return current = { close };
}
