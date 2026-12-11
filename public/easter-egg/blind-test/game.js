// CO-102 : « Blind test » secret — 10 clics sur « Lecture aléatoire » du lecteur Spotify.
// On choisit une playlist (bibliothèque Home Assistant ou lien Spotify), puis chaque manche joue un titre au hasard :
// il faut trouver l'artiste ET le titre, dans une seule zone de texte. Chargé seulement au lancement.
import { check, roundPoints, shuffle, trackId, playlistId } from './match.js';

const ROUNDS = 10, ROUND_SECONDS = 30, REVEAL_SECONDS = 6, START_TIMEOUT = 9000;
const PLAYLIST_KEY = 'mb.blindtest.playlist', BEST_KEY = 'mb.blindtest.best';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const playable = it => it?.can_play && !it.can_expand && (trackId(it.media_content_id) || /track/i.test(it.media_content_type || it.media_class || ''));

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
  let screen = 'setup', stack = [], node = null, error = '', busy = false;
  let game = null, timer = 0, closed = false, prefix = '';

  const paint = html => { root.innerHTML = `<div class="bt-card">${html}</div>`; };
  const head = sub => `<header class="bt-head"><div><p class="bt-kicker">Mode secret</p><h2>Blind test</h2>${sub ? `<p class="bt-sub">${sub}</p>` : ''}</div><button class="bt-x" data-bt="quit" aria-label="Quitter le blind test">✕</button></header>`;

  // ——— Choix de la playlist ———
  async function browse(item, back = false) {
    busy = true; error = ''; renderSetup();
    try {
      const res = await ha.browseMedia(entity, item?.media_content_id, item?.media_content_type);
      if (!back && node) stack.push(node);
      node = { ...res, ref: item || null };
      // Les identifiants récents de HA sont préfixés (spotify://<entrée>/…) : on le retient pour ouvrir un lien collé.
      for (const c of res.children || []) { const m = String(c.media_content_id || '').match(/^(spotify:\/\/[^/]+\/)/); if (m) { prefix = m[1]; break; } }
    } catch (e) { error = e.message || String(e); }
    busy = false; renderSetup();
  }
  function renderSetup() {
    if (closed || screen !== 'setup') return;
    const last = load(PLAYLIST_KEY, null), best = load(BEST_KEY, 0);
    const kids = node?.children || [], tracks = kids.filter(playable).length;
    paint(`${head('Choisissez une playlist : un titre au hasard, trouvez l’artiste <b>et</b> le titre.')}
      ${last ? `<button class="bt-primary bt-last" data-bt="replay"><span>Rejouer</span><b>${esc(last.title)}</b></button>` : ''}
      <form class="bt-link" data-bt-form="link"><input name="link" type="url" inputmode="url" placeholder="…ou collez un lien de playlist Spotify" autocomplete="off" aria-label="Lien de playlist Spotify"><button class="bt-ghost">Ouvrir</button></form>
      <div class="bt-browser">
        <div class="bt-crumb">${stack.length ? '<button class="bt-ghost" data-bt="up">‹ Retour</button>' : ''}<span>${esc(node?.title || 'Bibliothèque')}</span></div>
        ${tracks ? `<button class="bt-primary" data-bt="pick">Blind test avec « ${esc(node.title)} » · ${tracks} titre${tracks > 1 ? 's' : ''}</button>` : ''}
        ${busy ? '<p class="bt-muted">Lecture de la bibliothèque…</p>' : error ? `<p class="bt-error">${esc(error)}</p>` : ''}
        <div class="bt-list">${kids.filter(c => c.can_expand).map(c => `<button class="bt-item" data-bt="open" data-i="${kids.indexOf(c)}">${c.thumbnail ? `<img src="${esc(media(c.thumbnail))}" alt="" loading="lazy">` : '<i>♪</i>'}<span>${esc(c.title)}</span></button>`).join('')}</div>
      </div>
      ${best ? `<p class="bt-muted bt-best">Meilleur score : ${best} pts</p>` : ''}`);
  }
  async function openLink(text) {
    const id = playlistId(text);
    if (!id) { error = 'Lien de playlist Spotify non reconnu.'; renderSetup(); return; }
    const uri = 'spotify:playlist:' + id;
    for (const content of [...new Set([prefix && prefix + uri, uri])].filter(Boolean)) {
      try { await ha.browseMedia(entity, content, 'playlist'); return browse({ media_content_id: content, media_content_type: 'playlist' }); } catch (e) { error = e.message; }
    }
    error = 'Home Assistant n’a pas pu ouvrir cette playlist : ' + error; renderSetup();
  }

  // ——— Partie ———
  async function start(playlist) {
    screen = 'loading'; paint(`${head()}<p class="bt-muted bt-center">Préparation de « ${esc(playlist.title)} »…</p>`);
    try {
      const res = await ha.browseMedia(entity, playlist.id, playlist.type);
      const tracks = shuffle((res.children || []).filter(playable));
      if (!tracks.length) throw new Error('Aucun titre jouable dans cette playlist.');
      save(PLAYLIST_KEY, playlist);
      game = { playlist, tracks, round: 0, total: Math.min(ROUNDS, tracks.length), score: 0, history: [] };
      nextRound();
    } catch (e) { screen = 'setup'; error = e.message || String(e); renderSetup(); }
  }
  function waitFor(id, since) {
    return new Promise(resolve => {
      const done = st => { clearTimeout(to); sources.removeEventListener('change', on); resolve(st); };
      const ok = st => st && (id ? trackId(st.attributes.media_content_id) === id : st.attributes.media_title && st.last_changed > since) && st.attributes.media_title;
      const on = () => { const st = state(); if (ok(st)) done(st); };
      const to = setTimeout(() => done(null), START_TIMEOUT);
      sources.addEventListener('change', on); on();
    });
  }
  async function nextRound() {
    if (closed) return;
    clearInterval(timer);
    if (game.round >= game.total) return finish();
    const item = game.tracks[game.round++];
    const id = trackId(item.media_content_id), since = new Date().toISOString();
    screen = 'round';
    const r = game.cur = { item, found: { artist: false, title: false }, left: ROUND_SECONDS, answer: null, tries: [] };
    paintRound('Lancement du titre…');
    try { await sources.action('media_player', 'play_media', entity, { media_content_id: item.media_content_id, media_content_type: item.media_content_type || 'track' }); }
    catch (e) { return paintRound('Lecture impossible : ' + (e.message || e), true); }
    const st = await waitFor(id, since);
    if (closed || game.cur !== r) return;
    // Home Assistant ne donne l'artiste qu'une fois le titre lancé ; à défaut on garde le nom vu dans la bibliothèque.
    const a = st?.attributes || {};
    r.answer = { title: a.media_title || item.title, artist: a.media_artist || '', album: a.media_album_name || '', art: media(a.entity_picture) };
    if (!st) return paintRound('Le titre ne démarre pas sur le lecteur. On passe au suivant.', true);
    const dur = Number(a.media_duration) || 0;
    if (dur > 90) sources.action('media_player', 'media_seek', entity, { seek_position: Math.round(dur * (0.2 + Math.random() * 0.2)) }).catch(() => {});
    paintRound();
    timer = setInterval(() => { if (--r.left <= 0) reveal(); else tick(); }, 1000);
  }
  const chip = (label, ok, plain = false) => `<span class="bt-chip${ok ? ' is-ok' : ''}">${ok ? '✓' : plain ? '✗' : '?'} ${label}${ok && !plain && game.cur.answer ? ` : <b>${esc(label === 'Artiste' ? game.cur.answer.artist : game.cur.answer.title)}</b>` : ''}</span>`;
  function paintRound(note = '', skipOnly = false) {
    const r = game.cur;
    paint(`${head(`Manche ${game.round}/${game.total} · ${esc(game.playlist.title)}`)}
      <div class="bt-stage"><div class="bt-disc${r.answer && !skipOnly ? ' is-spinning' : ''}"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="bt-score"><b>${game.score}</b> pts</div></div>
      <div class="bt-timer"><i style="width:${r.left / ROUND_SECONDS * 100}%"></i></div>
      <div class="bt-chips">${chip('Artiste', r.found.artist)}${chip('Titre', r.found.title)}</div>
      <form class="bt-guess" data-bt-form="guess"><input name="guess" placeholder="Artiste, titre… ou les deux" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Votre réponse" ${r.answer && !skipOnly ? '' : 'disabled'}><button class="bt-primary" ${r.answer && !skipOnly ? '' : 'disabled'}>Valider</button></form>
      <p class="bt-note" aria-live="polite">${esc(note)}</p>
      <div class="bt-actions"><button class="bt-ghost" data-bt="skip">${skipOnly ? 'Titre suivant' : 'Passer'}</button></div>`);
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
    game.history.push({ ...r.answer, found: r.found, pts });
    const a = r.answer || { title: r.item.title, artist: '' };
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
    sources.action('media_player', 'media_pause', entity).catch(() => {});
    const max = game.total * 3, best = load(BEST_KEY, 0), record = game.score > best;
    if (record) save(BEST_KEY, game.score);
    paint(`${head('Partie terminée')}
      <div class="bt-final"><b>${game.score}</b><span>/ ${max} pts${record ? ' · nouveau record !' : best ? ` · record : ${best}` : ''}</span></div>
      <ol class="bt-recap">${game.history.map(h => `<li><span>${esc(h.artist)} — ${esc(h.title)}</span><b>${h.found.artist ? '✓' : '·'}${h.found.title ? '✓' : '·'}</b></li>`).join('')}</ol>
      <div class="bt-actions"><button class="bt-ghost" data-bt="change">Changer de playlist</button><button class="bt-primary" data-bt="replay">Rejouer</button></div>`);
  }
  function close() {
    if (closed) return;
    closed = true; clearInterval(timer);
    if (game && screen !== 'end') sources.action('media_player', 'media_pause', entity).catch(() => {});
    document.removeEventListener('keydown', onKey, true);
    root.remove(); current = null;
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }

  root.addEventListener('click', e => {
    const el = e.target.closest('[data-bt]'); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    const act = el.dataset.bt, kids = node?.children || [];
    if (act === 'quit') close();
    else if (act === 'open') browse(kids[Number(el.dataset.i)]);
    else if (act === 'up') { node = stack.pop() || null; browse(node?.ref, true); }
    else if (act === 'pick') start({ id: node.ref?.media_content_id, type: node.ref?.media_content_type, title: node.title });
    else if (act === 'replay') { const last = load(PLAYLIST_KEY, null); if (last) start(last); }
    else if (act === 'change') { screen = 'setup'; game = null; renderSetup(); }
    else if (act === 'skip') reveal();
    else if (act === 'next') nextRound();
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const input = e.target.querySelector('input'), text = input?.value.trim() || '';
    if (e.target.dataset.btForm === 'link') openLink(text);
    else if (text) guess(text);
  });
  document.addEventListener('keydown', onKey, true);
  renderSetup(); browse(null);
  return current = { close };
}
