// CO-102 : « Blind test » secret — 10 clics sur « Lecture aléatoire » du lecteur Spotify.
// On choisit une playlist puis chaque manche joue un titre au hasard : il faut trouver l'artiste ET le titre,
// dans une seule zone de texte. Deux sources : le compte Spotify relié au navigateur (recherche interactive, appareils
// Spotify Connect) et, en secours, la bibliothèque du lecteur Home Assistant. Chargé seulement au lancement.
import { check, roundPoints, shuffle, trackId, playlistId } from './match.js';
import * as spotify from './spotify.js';

const ROUNDS = 10, ROUND_SECONDS = 30, REVEAL_SECONDS = 6, START_TIMEOUT = 9000;
const PLAYLIST_KEY = 'mb.blindtest.playlist', BEST_KEY = 'mb.blindtest.best', DEVICE_KEY = 'mb.blindtest.device';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const playable = it => it?.can_play && !it.can_expand && (trackId(it.media_content_id) || /track/i.test(it.media_content_type || it.media_class || ''));
// Messages de Home Assistant rendus lisibles.
export function haMessage(e) {
  const m = e?.message || String(e || '');
  if (/does not support browsing media/i.test(m)) return 'Le lecteur Spotify de Home Assistant ne donne pas accès à sa bibliothèque en ce moment (souvent : aucun appareil actif). Reliez Spotify ci-dessus pour chercher vos playlists.';
  if (/does not support action media_player\.play_media/i.test(m)) return 'Le lecteur Home Assistant refuse de lancer un titre (aucun appareil actif ?).';
  return m;
}

let current = null;

// sources : le modèle de Cockpit (sources.ha, sources.data.states, sources.action, évènement « change »).
// entity : lecteur Spotify de Home Assistant (facultatif si Spotify est relié au navigateur).
export function launchBlindTest({ sources, entity = '' }) {
  if (current) return current;
  if (!document.querySelector('link[data-blind-test]')) {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = new URL('./blind-test.css', import.meta.url).href; css.dataset.blindTest = '';
    document.head.append(css);
  }
  const root = document.createElement('div');
  root.className = 'bt-overlay'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Blind test');
  document.body.append(root);
  const ha = entity && sources?.ha ? sources.ha : null;
  const state = () => (sources?.data?.states || []).find(s => s.entity_id === entity);
  const media = url => !url ? '' : /^https?:/.test(url) ? url : ha?.baseUrl ? ha.baseUrl + url : '';
  let screen = 'setup', game = null, timer = 0, closed = false;
  // Choix : Spotify relié (recherche, appareils) ou bibliothèque HA (navigation).
  const pick = { results: null, query: '', error: '', busy: false, devices: null, device: load(DEVICE_KEY, ''), seq: 0 };
  const lib = { stack: [], node: null, error: '', busy: false };
  let searchTimer = 0;

  const paint = html => { root.innerHTML = `<div class="bt-card">${html}</div>`; };
  const head = sub => `<header class="bt-head"><div><p class="bt-kicker">Mode secret</p><h2>Blind test</h2>${sub ? `<p class="bt-sub">${sub}</p>` : ''}</div><button class="bt-x" data-bt="quit" aria-label="Quitter le blind test">✕</button></header>`;
  const part = (sel, html) => { const el = root.querySelector(sel); if (el) el.innerHTML = html; };

  // ——— Écran de choix ———
  function renderSetup() {
    if (closed || screen !== 'setup') return;
    const last = load(PLAYLIST_KEY, null), best = load(BEST_KEY, 0), linked = spotify.connected();
    const canReplay = last && (last.source === 'spotify' ? linked : ha);
    paint(`${head('Choisissez une playlist : un titre au hasard, trouvez l’artiste <b>et</b> le titre.')}
      ${canReplay ? `<button class="bt-primary bt-last" data-bt="replay"><span>Rejouer</span><b>${esc(last.title)}</b></button>` : ''}
      ${linked ? `<div class="bt-devices"></div>
        <label class="bt-search"><span class="sr-only">Rechercher une playlist sur Spotify</span><input type="search" data-bt-search placeholder="Rechercher une playlist sur Spotify, ou coller un lien" autocomplete="off" spellcheck="false" value="${esc(pick.query)}"></label>
        <div class="bt-results" aria-live="polite"></div>
        <p class="bt-muted bt-foot">Spotify relié à ce navigateur · <button class="bt-link-btn" data-bt="unlink">Déconnecter</button></p>`
      : connectHTML()}
      ${ha ? `<details class="bt-browser"${linked ? '' : ' open'}><summary>Bibliothèque du lecteur Home Assistant</summary><div class="bt-lib"></div></details>` : ''}
      ${best ? `<p class="bt-muted bt-best">Meilleur score : ${best} pts</p>` : ''}`);
    if (linked) { renderDevices(); renderResults(); root.querySelector('[data-bt-search]')?.focus(); }
    if (ha) renderLib();
  }
  function connectHTML() {
    const secure = !!globalThis.crypto?.subtle && location.protocol === 'https:';
    return `<section class="bt-connect"><h3>Relier Spotify pour chercher vos playlists</h3>
      ${secure ? `<ol><li>Sur <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">developer.spotify.com/dashboard</a>, créez une appli (API : <i>Web API</i>).</li>
        <li>Ajoutez cette adresse de redirection : <code data-bt-copy>${esc(spotify.redirectUri())}</code> <button class="bt-link-btn" data-bt="copy">Copier</button></li>
        <li>Collez l’identifiant client (<i>Client ID</i>) de l’appli :</li></ol>
      <form class="bt-link" data-bt-form="client"><input name="client" placeholder="Client ID" autocomplete="off" spellcheck="false" value="${esc(spotify.clientId())}" aria-label="Client ID Spotify"><button class="bt-primary">Relier Spotify</button></form>
      <p class="bt-muted">Spotify Premium est nécessaire. Le compte reste relié à ce navigateur seulement.</p>`
      : '<p class="bt-muted">La connexion Spotify demande d’ouvrir Cockpit par son adresse HTTPS.</p>'}
      ${pick.error ? `<p class="bt-error">${esc(pick.error)}</p>` : ''}</section>`;
  }
  async function renderDevices(refresh = false) {
    if (refresh || !pick.devices) {
      part('.bt-devices', '<span class="bt-muted">Recherche des appareils Spotify…</span>');
      try { pick.devices = await spotify.devices(); } catch (e) { if (e.code === 'NOT_CONNECTED') return renderSetup(); pick.devices = []; pick.deviceError = e.message; }
      const active = pick.devices.find(d => d.is_active);
      if (!pick.devices.some(d => d.id === pick.device)) pick.device = active?.id || pick.devices[0]?.id || '';
    }
    const list = pick.devices || [];
    part('.bt-devices', list.length
      ? `<label><span>Lecture sur</span><select data-bt-device>${list.map(d => `<option value="${esc(d.id)}"${d.id === pick.device ? ' selected' : ''}>${esc(d.name)}${d.is_active ? ' · actif' : ''}</option>`).join('')}</select></label><button class="bt-link-btn" data-bt="devices" aria-label="Actualiser les appareils">↻</button>`
      : `<span class="bt-muted">${esc(pick.deviceError || 'Aucun appareil Spotify disponible : ouvrez Spotify sur le PC, le téléphone ou une enceinte.')}</span><button class="bt-link-btn" data-bt="devices">↻ Actualiser</button>`);
    pick.deviceError = '';
  }
  async function search(q) {
    const seq = ++pick.seq;
    pick.query = q; pick.busy = true; pick.error = ''; renderResults();
    try {
      const id = playlistId(q);
      const results = id ? [await spotify.playlist(id)] : q.trim() ? await spotify.searchPlaylists(q.trim()) : await spotify.myPlaylists();
      if (seq !== pick.seq) return;
      pick.results = results;
    } catch (e) {
      if (seq !== pick.seq) return;
      if (e.code === 'NOT_CONNECTED') { pick.busy = false; pick.results = null; pick.error = e.message; return renderSetup(); }
      pick.results = []; pick.error = e.message;
    }
    pick.busy = false; renderResults();
  }
  function renderResults() {
    if (!pick.results && !pick.busy) return search(pick.query);
    const list = pick.results || [];
    part('.bt-results', `<p class="bt-crumb">${pick.query.trim() ? 'Résultats' : 'Vos playlists'}</p>
      ${pick.busy ? '<p class="bt-muted">Recherche…</p>' : pick.error ? `<p class="bt-error">${esc(pick.error)}</p>` : !list.length ? '<p class="bt-muted">Aucune playlist.</p>' : ''}
      <div class="bt-list">${list.map((p, i) => `<button class="bt-item" data-bt="sp-pick" data-i="${i}"${p.spotifyOwned ? ' disabled title="Les playlists éditées par Spotify ne sont pas lisibles par une appli personnelle"' : ''}>${p.art ? `<img src="${esc(p.art)}" alt="" loading="lazy">` : '<i>♪</i>'}<span><b>${esc(p.title)}</b><small>${esc([p.owner && 'par ' + p.owner, p.total != null && p.total + ' titres', p.spotifyOwned && 'réservée à Spotify'].filter(Boolean).join(' · '))}</small></span></button>`).join('')}</div>`);
  }
  async function browse(item, back = false) {
    lib.busy = true; lib.error = ''; renderLib();
    try {
      const res = await ha.browseMedia(entity, item?.media_content_id, item?.media_content_type);
      if (!back && lib.node) lib.stack.push(lib.node);
      lib.node = { ...res, ref: item || null };
    } catch (e) { lib.error = haMessage(e); }
    lib.busy = false; renderLib();
  }
  function renderLib() {
    if (!lib.node && !lib.busy && !lib.error) return browse(null);
    const kids = lib.node?.children || [], tracks = kids.filter(playable).length;
    part('.bt-lib', `<div class="bt-crumb">${lib.stack.length ? '<button class="bt-ghost" data-bt="up">‹ Retour</button>' : ''}<span>${esc(lib.node?.title || 'Bibliothèque')}</span></div>
      ${tracks ? `<button class="bt-primary" data-bt="ha-pick">Blind test avec « ${esc(lib.node.title)} » · ${tracks} titre${tracks > 1 ? 's' : ''}</button>` : ''}
      ${lib.busy ? '<p class="bt-muted">Lecture de la bibliothèque…</p>' : lib.error ? `<p class="bt-error">${esc(lib.error)}</p>` : ''}
      <div class="bt-list">${kids.filter(c => c.can_expand).map(c => `<button class="bt-item" data-bt="open" data-i="${kids.indexOf(c)}">${c.thumbnail ? `<img src="${esc(media(c.thumbnail))}" alt="" loading="lazy">` : '<i>♪</i>'}<span>${esc(c.title)}</span></button>`).join('')}</div>`);
  }

  // ——— Sources de lecture : chacune charge les titres, en lance un (et renvoie la réponse), met en pause ———
  const spotifyPlayer = playlist => ({
    async tracks() { return spotify.playlistTracks(playlist.id); },
    async play(track) {
      const d = track.durationMs, start = d > 90000 ? d * (0.2 + Math.random() * 0.2) : 0;
      await spotify.play(pick.device, track.uri, start);
      return track.answer;
    },
    pause() { return spotify.pause(pick.device); },
  });
  const haPlayer = playlist => ({
    async tracks() {
      const res = await ha.browseMedia(entity, playlist.id, playlist.type).catch(e => { throw new Error(haMessage(e)); });
      return (res.children || []).filter(playable).map(it => ({ uri: it.media_content_id, type: it.media_content_type || 'track', title: it.title }));
    },
    async play(track) {
      const since = new Date().toISOString();
      await sources.action('media_player', 'play_media', entity, { media_content_id: track.uri, media_content_type: track.type }).catch(e => { throw new Error(haMessage(e)); });
      const st = await waitFor(trackId(track.uri), since);
      if (!st) throw new Error('Le titre ne démarre pas sur le lecteur.');
      // Home Assistant ne donne l'artiste qu'une fois le titre lancé.
      const a = st.attributes, dur = Number(a.media_duration) || 0;
      if (dur > 90) sources.action('media_player', 'media_seek', entity, { seek_position: Math.round(dur * (0.2 + Math.random() * 0.2)) }).catch(() => {});
      return { title: a.media_title || track.title, artist: a.media_artist || '', album: a.media_album_name || '', art: media(a.entity_picture) };
    },
    pause() { return sources.action('media_player', 'media_pause', entity).catch(() => {}); },
  });
  function waitFor(id, since) {
    return new Promise(resolve => {
      const done = st => { clearTimeout(to); sources.removeEventListener('change', on); resolve(st); };
      const ok = st => st && (id ? trackId(st.attributes.media_content_id) === id : st.attributes.media_title && st.last_changed > since) && st.attributes.media_title;
      const on = () => { const st = state(); if (ok(st)) done(st); };
      const to = setTimeout(() => done(null), START_TIMEOUT);
      sources.addEventListener('change', on); on();
    });
  }

  // ——— Partie ———
  async function start(playlist) {
    const player = playlist.source === 'spotify' ? spotifyPlayer(playlist) : haPlayer(playlist);
    screen = 'loading'; paint(`${head()}<p class="bt-muted bt-center">Préparation de « ${esc(playlist.title)} »…</p>`);
    try {
      const tracks = shuffle(await player.tracks());
      if (!tracks.length) throw new Error('Aucun titre jouable dans cette playlist.');
      save(PLAYLIST_KEY, playlist);
      game = { playlist, player, tracks, round: 0, total: Math.min(ROUNDS, tracks.length), score: 0, history: [] };
      nextRound();
    } catch (e) {
      screen = 'setup'; renderSetup();
      if (playlist.source === 'spotify') { pick.error = e.message; renderResults(); } else { lib.error = e.message; renderLib(); }
    }
  }
  async function nextRound() {
    if (closed) return;
    clearInterval(timer);
    if (game.round >= game.total) return finish();
    const track = game.tracks[game.round++];
    screen = 'round';
    const r = game.cur = { track, found: { artist: false, title: false }, left: ROUND_SECONDS, answer: null };
    paintRound('Lancement du titre…');
    try { r.answer = await game.player.play(track); }
    catch (e) { if (game.cur === r && !closed) { r.answer = track.answer || { title: track.title || '?', artist: '' }; paintRound(e.message, true); } return; }
    if (closed || game.cur !== r) return;
    paintRound();
    timer = setInterval(() => { if (--r.left <= 0) reveal(); else tick(); }, 1000);
  }
  const chip = (label, ok, plain = false) => `<span class="bt-chip${ok ? ' is-ok' : ''}">${ok ? '✓' : plain ? '✗' : '?'} ${label}${ok && !plain && game.cur.answer ? ` : <b>${esc(label === 'Artiste' ? game.cur.answer.artist : game.cur.answer.title)}</b>` : ''}</span>`;
  function paintRound(note = '', failed = false) {
    const r = game.cur, live = r.answer && !failed;
    paint(`${head(`Manche ${game.round}/${game.total} · ${esc(game.playlist.title)}`)}
      <div class="bt-stage"><div class="bt-disc${live ? ' is-spinning' : ''}"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="bt-score"><b>${game.score}</b> pts</div></div>
      <div class="bt-timer"><i style="width:${r.left / ROUND_SECONDS * 100}%"></i></div>
      <div class="bt-chips">${chip('Artiste', r.found.artist)}${chip('Titre', r.found.title)}</div>
      <form class="bt-guess" data-bt-form="guess"><input name="guess" placeholder="Artiste, titre… ou les deux" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Votre réponse" ${live ? '' : 'disabled'}><button class="bt-primary" ${live ? '' : 'disabled'}>Valider</button></form>
      <p class="bt-note${failed ? ' bt-error' : ''}" aria-live="polite">${esc(note)}</p>
      <div class="bt-actions">${failed ? '<button class="bt-ghost" data-bt="change">Changer de playlist</button>' : ''}<button class="bt-ghost" data-bt="${failed ? 'retry' : 'skip'}">${failed ? 'Réessayer' : 'Passer'}</button>${failed ? '<button class="bt-primary" data-bt="skip">Titre suivant</button>' : ''}</div>`);
    root.querySelector('[name=guess]:not([disabled])')?.focus();
  }
  function tick() { const bar = root.querySelector('.bt-timer i'); if (bar) bar.style.width = game.cur.left / ROUND_SECONDS * 100 + '%'; }
  function guess(text) {
    const r = game.cur; if (!r?.answer || screen !== 'round') return;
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
    const a = r.answer || { title: r.track.title || '?', artist: '' };
    game.history.push({ ...a, found: r.found, pts });
    paint(`${head(`Manche ${game.round}/${game.total}`)}
      <div class="bt-reveal">${a.art ? `<img src="${esc(a.art)}" alt="Pochette">` : '<div class="bt-art-ph" aria-hidden="true">♪</div>'}
        <div><p class="bt-r-title">${esc(a.title)}</p><p class="bt-r-artist">${esc(a.artist)}</p>
        <div class="bt-chips">${chip('Artiste', r.found.artist, true)}${chip('Titre', r.found.title, true)}</div>
        <p class="bt-pts">${pts ? `+${pts} pt${pts > 1 ? 's' : ''}${pts === 3 ? ' · carton plein !' : ''}` : 'Raté !'}</p></div></div>
      <div class="bt-actions"><span class="bt-score"><b>${game.score}</b> pts</span><button class="bt-primary" data-bt="next">${game.round >= game.total ? 'Résultats' : 'Titre suivant'} ›</button></div>`);
    root.querySelector('[data-bt=next]')?.focus();
    let left = REVEAL_SECONDS;
    timer = setInterval(() => { if (--left <= 0) nextRound(); }, 1000);
  }
  function finish() {
    clearInterval(timer); screen = 'end';
    game.player.pause();
    const max = game.total * 3, best = load(BEST_KEY, 0), record = game.score > best;
    if (record) save(BEST_KEY, game.score);
    paint(`${head('Partie terminée')}
      <div class="bt-final"><b>${game.score}</b><span>/ ${max} pts${record ? ' · nouveau record !' : best ? ` · record : ${best}` : ''}</span></div>
      <ol class="bt-recap">${game.history.map(h => `<li><span>${esc(h.artist)} — ${esc(h.title)}</span><b>${h.found.artist ? '✓' : '·'}${h.found.title ? '✓' : '·'}</b></li>`).join('')}</ol>
      <div class="bt-actions"><button class="bt-ghost" data-bt="change">Changer de playlist</button><button class="bt-primary" data-bt="replay">Rejouer</button></div>`);
  }
  function close() {
    if (closed) return;
    closed = true; clearInterval(timer); clearTimeout(searchTimer);
    if (game && screen !== 'end') game.player.pause();
    document.removeEventListener('keydown', onKey, true);
    root.remove(); current = null;
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }

  root.addEventListener('click', e => {
    const el = e.target.closest('[data-bt]'); if (!el || el.disabled) return;
    if (el.tagName === 'A') return;
    e.preventDefault(); e.stopPropagation();
    const act = el.dataset.bt, kids = lib.node?.children || [];
    if (act === 'quit') close();
    else if (act === 'open') browse(kids[Number(el.dataset.i)]);
    else if (act === 'up') { lib.node = lib.stack.pop() || null; browse(lib.node?.ref, true); }
    else if (act === 'ha-pick') start({ source: 'ha', id: lib.node.ref?.media_content_id, type: lib.node.ref?.media_content_type, title: lib.node.title });
    else if (act === 'sp-pick') { const p = pick.results?.[Number(el.dataset.i)]; if (p) start({ source: 'spotify', id: p.id, title: p.title }); }
    else if (act === 'devices') renderDevices(true);
    else if (act === 'unlink') { spotify.disconnect(); pick.results = null; pick.devices = null; renderSetup(); }
    else if (act === 'copy') navigator.clipboard?.writeText(spotify.redirectUri()).then(() => { el.textContent = 'Copié ✓'; }, () => {});
    else if (act === 'replay') { const last = load(PLAYLIST_KEY, null); if (last) start({ source: 'ha', ...last }); }
    else if (act === 'change') { clearInterval(timer); if (game) game.player.pause(); screen = 'setup'; game = null; renderSetup(); }
    else if (act === 'skip') reveal();
    else if (act === 'retry') { game.round--; nextRound(); }
    else if (act === 'next') nextRound();
  });
  root.addEventListener('input', e => {
    if (e.target.matches('[data-bt-search]')) { clearTimeout(searchTimer); const q = e.target.value; searchTimer = setTimeout(() => search(q), 350); }
  });
  root.addEventListener('change', e => { if (e.target.matches('[data-bt-device]')) { pick.device = e.target.value; save(DEVICE_KEY, pick.device); } });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const input = e.target.querySelector('input'), text = input?.value.trim() || '';
    if (e.target.dataset.btForm === 'client') spotify.login(text, entity).catch(err => { pick.error = err.message; renderSetup(); });
    else if (text) guess(text);
  });
  document.addEventListener('keydown', onKey, true);
  renderSetup();
  return current = { close };
}
