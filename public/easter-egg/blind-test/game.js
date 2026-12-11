// CO-102 : « Blind test » secret — 10 clics sur « Lecture aléatoire » du lecteur Spotify.
// Passe par le Spotify relié à Cockpit (Paramètres › Spotify) : appareils Spotify Connect, vos playlists et la recherche
// dans tout Spotify. Chaque titre arrive avec son artiste : la manche démarre et se corrige sans attendre le lecteur.
// Il faut trouver l'artiste ET le titre, dans une seule zone de texte. Chargé seulement au lancement.
import { check, roundPoints, shuffle, normalize } from './match.js';
import { spotifyApi } from '../../cockpit-spotify.js';

const ROUNDS = 10, ROUND_SECONDS = 30, REVEAL_SECONDS = 6;
const PLAYLIST_KEY = 'mb.blindtest.playlist', BEST_KEY = 'mb.blindtest.best', DEVICE_KEY = 'mb.blindtest.device';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export const filterPlaylists = (list, q) => { const n = normalize(q); return n ? list.filter(p => normalize(p.title).includes(n)) : list; };
// Départ dans le morceau (20 à 40 %) pour éviter les intros, sauf titres courts.
export const startAt = (durationMs, rand = Math.random) => durationMs > 90000 ? Math.round(durationMs * (0.2 + rand() * 0.2)) : 0;
// Appareil proposé : celui choisi la dernière fois s'il est là, sinon l'actif, sinon le premier.
export const pickDevice = (devices, saved) => (devices.find(d => d.id === saved) || devices.find(d => d.active) || devices[0])?.id || '';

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
  let screen = 'setup', game = null, timer = 0, closed = false, searchTimer = 0;
  const pick = { playlists: null, devices: null, device: '', deviceError: '', query: '', error: '', busy: false };
  const remote = { results: null, busy: false, error: '', seq: 0 };

  const paint = html => { root.innerHTML = `<div class="bt-card">${html}</div>`; };
  const head = sub => `<header class="bt-head"><div><p class="bt-kicker">Mode secret</p><h2>Blind test</h2>${sub ? `<p class="bt-sub">${sub}</p>` : ''}</div><button class="bt-x" data-bt="quit" aria-label="Quitter le blind test">✕</button></header>`;
  const part = (sel, html) => { const el = root.querySelector(sel); if (el) el.innerHTML = html; };
  const deviceId = () => pick.device;

  // ——— Choix : appareil, vos playlists (filtre) et tout Spotify ———
  function renderSetup() {
    if (closed || screen !== 'setup') return;
    if (!linked()) {
      return paint(`${head('Le blind test utilise le Spotify relié à Cockpit.')}
        <section class="bt-connect"><p>Reliez votre compte dans <b>Paramètres › Spotify</b> : identifiant et secret de l’appli Spotify, puis « Relier mon compte ». Revenez ensuite ici avec les 10 clics sur la lecture aléatoire.</p>
        <div class="bt-actions"><button class="bt-primary" data-action="settings" data-bt-pass>Ouvrir les paramètres</button></div></section>`);
    }
    const last = load(PLAYLIST_KEY, null), best = load(BEST_KEY, 0);
    paint(`${head('Choisissez une playlist : un titre au hasard, trouvez l’artiste <b>et</b> le titre.')}
      ${last?.id && last.source === 'cockpit' ? `<button class="bt-primary bt-last" data-bt="replay"><span>Rejouer</span><b>${esc(last.title)}</b></button>` : ''}
      <div class="bt-devices"></div>
      <label class="bt-search"><span class="sr-only">Chercher une playlist</span><input type="search" data-bt-search placeholder="Chercher une playlist : les vôtres et tout Spotify" autocomplete="off" spellcheck="false" value="${esc(pick.query)}"></label>
      <div class="bt-results" aria-live="polite"></div>
      <div class="bt-global" aria-live="polite"></div>
      ${best ? `<p class="bt-muted bt-best">Meilleur score : ${best} pts</p>` : ''}`);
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
      ? `<label><span>Lecture sur</span><select data-bt-device>${list.map(d => `<option value="${esc(d.id)}"${d.id === pick.device ? ' selected' : ''}>${esc(d.name)}${d.active ? ' · actif' : ''}</option>`).join('')}</select></label><button class="bt-link-btn" data-bt="devices" aria-label="Actualiser les appareils">↻</button>`
      : `<span class="bt-muted">${esc(pick.deviceError || 'Aucun appareil Spotify disponible : ouvrez Spotify sur le PC ou le téléphone, ou allumez une enceinte.')}</span><button class="bt-link-btn" data-bt="devices">↻ Actualiser</button>`);
  }
  async function loadPlaylists() {
    pick.busy = true; pick.error = ''; renderList();
    try { pick.playlists = (await spotifyApi('playlists')).playlists || []; } catch (e) { pick.error = e.message; }
    pick.busy = false; renderList();
  }
  const item = (p, bt, i) => `<button class="bt-item" data-bt="${bt}" data-i="${i}"${p.spotifyOwned ? ' disabled title="Spotify ne laisse pas lire les titres de ses playlists éditoriales"' : ''}>${p.art ? `<img src="${esc(p.art)}" alt="" loading="lazy">` : '<i>♪</i>'}<span><b>${esc(p.title)}</b><small>${esc([p.owner && 'par ' + p.owner, p.total != null && p.total + ' titres', p.spotifyOwned && 'réservée à Spotify'].filter(Boolean).join(' · '))}</small></span></button>`;
  function renderList() {
    const all = pick.playlists || [], list = filterPlaylists(all, pick.query);
    part('.bt-results', pick.busy ? '<p class="bt-muted">Lecture de vos playlists…</p>'
      : pick.error ? `<p class="bt-error">${esc(pick.error)}</p><button class="bt-ghost" data-bt="reload">Réessayer</button>`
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

  // ——— Partie ———
  async function start(playlist) {
    screen = 'loading'; paint(`${head()}<p class="bt-muted bt-center">Préparation de « ${esc(playlist.title)} »…</p>`);
    try {
      const tracks = shuffle((await spotifyApi('playlists/' + playlist.id + '/tracks')).tracks || []);
      if (!tracks.length) throw new Error('Aucun titre jouable dans cette playlist.');
      if (!deviceId()) { await loadDevices(); if (!deviceId()) throw new Error('Aucun appareil Spotify disponible : ouvrez Spotify sur un appareil ou allumez une enceinte.'); }
      save(PLAYLIST_KEY, { source: 'cockpit', id: playlist.id, title: playlist.title });
      game = { playlist, tracks, round: 0, total: Math.min(ROUNDS, tracks.length), score: 0, history: [] };
      nextRound();
    } catch (e) { screen = 'setup'; renderSetup(); part('.bt-results', `<p class="bt-error">${esc(e.message)}</p><button class="bt-ghost" data-bt="reload">Revenir à vos playlists</button>`); }
  }
  async function nextRound() {
    if (closed) return;
    clearInterval(timer);
    if (game.round >= game.total) return finish();
    const track = game.tracks[game.round++];
    screen = 'round';
    const r = game.cur = { track, found: { artist: false, title: false }, left: ROUND_SECONDS, answer: { title: track.title, artist: track.artist, album: track.album, art: track.art }, live: false };
    paintRound('Lancement du titre…');
    try { await spotifyApi('player/play', { method: 'POST', body: { deviceId: deviceId(), uris: [track.uri], positionMs: startAt(track.durationMs) } }); }
    catch (e) { if (game?.cur === r && !closed) paintRound(e.message, true); return; }
    if (closed || game?.cur !== r) return;
    r.live = true; paintRound();
    timer = setInterval(() => { if (--r.left <= 0) reveal(); else tick(); }, 1000);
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
        <div><p class="bt-r-title">${esc(a.title)}</p><p class="bt-r-artist">${esc(a.artist)}</p>
        <div class="bt-chips">${chips(r, true)}</div>
        <p class="bt-pts">${pts ? `+${pts} pt${pts > 1 ? 's' : ''}${pts === 3 ? ' · carton plein !' : ''}` : 'Raté !'}</p></div></div>
      <div class="bt-actions"><span class="bt-score"><b>${game.score}</b> pts</span><button class="bt-primary" data-bt="next">${game.round >= game.total ? 'Résultats' : 'Titre suivant'} ›</button></div>`);
    root.querySelector('[data-bt=next]')?.focus();
    let left = REVEAL_SECONDS;
    timer = setInterval(() => { if (--left <= 0) nextRound(); }, 1000);
  }
  const pause = () => spotifyApi('player/pause', { method: 'POST', body: { deviceId: deviceId() } }).catch(() => {});
  function finish() {
    clearInterval(timer); screen = 'end';
    pause();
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
    if (game && screen !== 'end') pause();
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
    else if (act === 'change') { clearInterval(timer); if (game) pause(); screen = 'setup'; game = null; renderSetup(); }
    else if (act === 'skip') reveal();
    else if (act === 'retry') { game.round--; nextRound(); }
    else if (act === 'next') nextRound();
  });
  root.addEventListener('input', e => { if (e.target.matches('[data-bt-search]')) { pick.query = e.target.value; renderList(); globalSearch(pick.query); } });
  root.addEventListener('change', e => { if (e.target.matches('[data-bt-device]')) { pick.device = e.target.value; save(DEVICE_KEY, pick.device); } });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const text = e.target.querySelector('input')?.value.trim() || '';
    if (text) guess(text);
  });
  document.addEventListener('keydown', onKey, true);
  renderSetup();
  return current = { close };
}
