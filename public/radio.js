// CO-50 : lecteur OpenRadio intégré au tableau de bord (même présentation que le module Spotify).
// Les stations viennent de l’OpenRadio auto-hébergé via /api/openradio/* ; jamais du site public.
// Un seul lecteur audio pour la page : plusieurs modules Radio affichent et pilotent le même état.
import { esc, icon, read, write } from './core.js';

const FAVS = 'mb.radio.favs.v1', LAST = 'mb.radio.last.v1', VOLUME = 'mb.radio.volume';
const state = {
  station: read(LAST, null), playing: false, loading: false, error: '', title: '',
  favs: read(FAVS, []), results: null, query: '', searching: false, popular: null, unavailable: '', random: null, shuffling: false,
};
let audio = null, nowTimer = null;
const hlsOk = () => typeof document !== 'undefined' && !!document.createElement('audio').canPlayType?.('application/vnd.apple.mpegurl');
export const playable = s => !!s && (!s.hls || hlsOk());

function player() {
  if (audio) return audio;
  audio = new Audio(); document.body.append(audio); audio.preload = 'none'; // dans la page : updates.js voit qu'elle joue
  audio.volume = Math.max(0, Math.min(1, read(VOLUME, 0.8)));
  audio.addEventListener('playing', () => { state.playing = true; state.loading = false; state.error = ''; update(); });
  audio.addEventListener('waiting', () => { state.loading = true; update(); });
  audio.addEventListener('pause', () => { state.playing = false; state.loading = false; update(); });
  audio.addEventListener('error', () => { if (!audio.getAttribute('src')) return; state.playing = false; state.loading = false; state.error = 'Cette station ne répond pas. Essayez-en une autre.'; update(); });
  return audio;
}
async function api(path) {
  const r = await fetch('/api/openradio/' + path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'OpenRadio ne répond pas.');
  return data;
}
async function nowPlaying() {
  const id = state.station?.id; if (!id || !state.playing) return;
  try { const { title } = await api('now-playing/' + id); if (state.station?.id === id && (title || '') !== state.title) { state.title = title || ''; update(); } } catch {}
}
function play(station) {
  if (!station) return;
  if (!playable(station)) { state.station = station; state.error = 'Flux HLS non pris en charge par ce navigateur : ouvrez-la dans OpenRadio.'; update(); return; }
  const a = player(), same = state.station?.id === station.id && a.getAttribute('src');
  state.station = station; state.error = ''; state.loading = true; if (!same) state.title = '';
  write(LAST, station);
  if (!same) a.src = station.stream;
  a.play().catch(e => { if (e.name !== 'AbortError') { state.loading = false; state.error = e.name === 'NotAllowedError' ? 'Touchez lecture pour démarrer.' : 'Cette station ne répond pas. Essayez-en une autre.'; update(); } });
  clearInterval(nowTimer); nowTimer = setInterval(nowPlaying, 30000); setTimeout(nowPlaying, 1500);
  update();
}
function stop() {
  if (!audio) return;
  // Un direct ne se met pas en pause : on coupe le flux pour ne pas le télécharger en arrière-plan.
  audio.pause(); audio.removeAttribute('src'); audio.load();
  clearInterval(nowTimer); state.playing = false; state.loading = false; update();
}
// File de lecture pour précédent / suivant : favoris, puis stations populaires.
const queue = () => [...state.favs, ...(state.popular || []).filter(x => !state.favs.some(f => f.id === x.id))];
function step(delta) {
  const items = queue().filter(playable); if (!items.length) return;
  const i = items.findIndex(s => s.id === state.station?.id);
  play(items[(i + delta + items.length) % items.length]);
}
function toggleFav(station) {
  if (!station) return;
  state.favs = state.favs.some(s => s.id === station.id) ? state.favs.filter(s => s.id !== station.id) : [...state.favs, station].slice(-30);
  write(FAVS, state.favs); update();
}
async function search(text) {
  state.query = text.trim(); if (!state.query) { state.results = null; update(); return; }
  state.searching = true; update();
  try { state.results = (await api('stations?limit=20&text=' + encodeURIComponent(state.query))).stations; state.unavailable = ''; }
  catch (e) { state.results = []; state.unavailable = e.message; }
  state.searching = false; update();
}
// Une station au hasard dans le monde entier (tri aléatoire de l’annuaire OpenRadio).
async function randomStation() {
  if (state.shuffling) return;
  state.shuffling = true; state.error = ''; update();
  try {
    const list = (await api('stations?order=random&limit=10')).stations.filter(x => playable(x) && x.id !== state.station?.id);
    state.shuffling = false;
    if (list.length) { state.random = [list[0], ...(state.random || []).filter(x => x.id !== list[0].id)].slice(0, 5); play(list[0]); }
    else { state.error = 'Aucune station trouvée, réessayez.'; update(); }
  } catch (e) { state.shuffling = false; state.error = e.message; update(); }
}
// Après un échec : nouvel essai dans une minute, jamais au rendu suivant (CO-147 : chaque rendu relançait la demande, en boucle).
let popularRetry = 0;
async function loadPopular() {
  if (state.popular || Date.now() < popularRetry) return; state.popular = [];
  try { state.popular = (await api('stations?country=FR&limit=12')).stations; state.unavailable = ''; }
  catch (e) { state.unavailable = e.message; state.popular = null; popularRetry = Date.now() + 60000; setTimeout(() => { if (!state.popular) loadPopular(); }, 60500); }
  update();
}
const find = id => [state.station, ...state.favs, ...(state.results || []), ...(state.random || []), ...(state.popular || [])].find(s => s?.id === id);

// Rendu : réutilise les classes du lecteur Spotify (.sp, .sp-top, .player-btn…).
export const radioView = (widgetId = '') => `<div class="sp radio-mod" data-radio-widget="${esc(widgetId)}">${content(widgetId)}</div>`;
function content(widgetId) {
  if (typeof window !== 'undefined') loadPopular();
  const volume = Math.round((audio ? audio.volume : read(VOLUME, 0.8)) * 100);
  const s = state.station, fav = s && state.favs.some(f => f.id === s.id);
  const art = s?.favicon ? `<img src="${esc(s.favicon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('music');
  const sub = state.error || (state.loading ? 'Connexion au flux…' : state.title || (s ? [s.country, ...(s.tags || []).slice(0, 2)].filter(Boolean).join(' · ') : 'Choisissez-en une ci-dessous.'));
  const btn = (act, glyph, label, enabled = true, extra = '') => `<button class="player-btn ${glyph === 'play' || glyph === 'pause' ? 'play' : ''}" data-radio="${act}" ${extra} aria-label="${label}" title="${label}" ${enabled ? '' : 'disabled'}>${icon(glyph)}</button>`;
  const hasList = queue().filter(playable).length > 1;
  const row = x => `<li class="radio-row ${x.id === s?.id ? 'is-on' : ''}"><button class="radio-pick" data-radio="play" data-id="${esc(x.id)}" ${playable(x) ? '' : 'disabled title="Flux HLS non pris en charge ici"'}><span class="radio-ico">${x.favicon ? `<img src="${esc(x.favicon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('music')}</span><span class="radio-name">${esc(x.name)}<small>${esc([x.country, x.codec && x.bitrate ? x.codec + ' ' + x.bitrate + ' k' : x.codec].filter(Boolean).join(' · '))}</small></span></button><button class="radio-star ${state.favs.some(f => f.id === x.id) ? 'is-on' : ''}" data-radio="fav" data-id="${esc(x.id)}" aria-label="${state.favs.some(f => f.id === x.id) ? 'Retirer des favoris' : 'Ajouter aux favoris'} ${esc(x.name)}">${icon('star')}</button></li>`;
  const favIds = new Set(state.favs.map(f => f.id));
  // Les favoris restent toujours visibles : une étoile ajoutée depuis une recherche ou le hasard y apparaît aussitôt.
  // Recherche en cours : ses résultats, puis les favoris ; sinon tirages au hasard, favoris, stations populaires.
  const sections = (state.results ? [[state.searching ? 'Recherche…' : `${state.results.length} résultat${state.results.length > 1 ? 's' : ''}`, state.results], ['Vos favoris', state.favs]]
    : [['Au hasard', (state.random || []).filter(x => !favIds.has(x.id))], ['Vos favoris', state.favs], ['Populaires en France', (state.popular || []).filter(x => !favIds.has(x.id))]]).filter(([, l]) => l.length);
  const body = state.searching && !state.results ? '<div class="radio-list-head">Recherche…</div>' : state.unavailable && !sections.some(([, l]) => l.length) ? `<p class="settings-help">${esc(state.unavailable)}</p>` : `<div class="radio-list">${sections.map(([h, l]) => `<div class="radio-list-head">${esc(h)}</div><ul>${l.map(row).join('')}</ul>`).join('')}</div>`;
  return `<div class="sp-top"><div class="sp-art">${art}</div><div class="sp-main"><div class="sp-title">${esc(s?.name || 'Aucune station')}</div><div class="sp-sub ${state.error ? 'radio-error' : ''}" aria-live="polite">${esc(sub)}</div></div><div class="sp-controls">${btn('fav-current', 'star', fav ? 'Retirer des favoris' : 'Ajouter aux favoris', !!s, `aria-pressed="${!!fav}"`)}${btn('prev', 'previous', 'Station précédente', hasList)}${btn('toggle', state.playing || state.loading ? 'pause' : 'play', state.playing || state.loading ? 'Arrêter' : 'Écouter', !!s)}${btn('next', 'next', 'Station suivante', hasList)}${btn('random', 'shuffle', state.shuffling ? 'Recherche d’une station…' : 'Une radio au hasard dans le monde', !state.shuffling, state.shuffling ? 'aria-busy="true"' : '')}</div></div><div class="sp-row"><span class="sp-vol-icon">${icon('volume')}</span><input class="player-volume thin-range" type="range" min="0" max="100" value="${volume}" style="--v: ${volume}%" data-radio-volume aria-label="Volume de la radio"><a class="player-btn open" href="/openradio.html" aria-label="Ouvrir OpenRadio" title="Ouvrir OpenRadio">${icon('expand')}</a></div><form class="radio-search" data-radio-form><label class="sr-only" for="radio-q-${esc(widgetId)}">Chercher une station</label><input id="radio-q-${esc(widgetId)}" name="q" type="search" maxlength="100" placeholder="Chercher une station, un style…" value="${esc(state.query)}" autocomplete="off"><button class="player-btn" aria-label="Chercher">${icon('search')}</button>${state.results ? `<button type="button" class="player-btn" data-radio="clear" aria-label="Effacer la recherche">${icon('close')}</button>` : ''}</form>${body}`;
}

function update() {
  if (typeof document === 'undefined') return;
  // CO-163 : mise à jour sur place (home-morph.js) ; la liste garde son défilement et le champ son curseur.
  for (const el of document.querySelectorAll('.radio-mod')) {
    const list = el.querySelector('.radio-list'), top = list?.scrollTop; globalThis.HD.morph(el, content(el.dataset.radioWidget));
    if (top && list.isConnected) list.scrollTop = top; // première étoile : la rubrique « Vos favoris » s'insère sans faire remonter la liste
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', event => {
    const b = event.target.closest?.('[data-radio]'); if (!b || !b.closest('.radio-mod')) return;
    event.preventDefault(); event.stopPropagation();
    const act = b.dataset.radio;
    if (act === 'play') { const st = find(b.dataset.id); if (st?.id === state.station?.id && state.playing) return; play(st); }
    else if (act === 'toggle') { if (state.playing || state.loading) stop(); else play(state.station); }
    else if (act === 'prev' || act === 'next') step(act === 'next' ? 1 : -1);
    else if (act === 'fav') toggleFav(find(b.dataset.id));
    else if (act === 'fav-current') toggleFav(state.station);
    else if (act === 'random') randomStation();
    else if (act === 'clear') { state.query = ''; state.results = null; update(); }
  }, true);
  document.addEventListener('submit', event => {
    const form = event.target.closest?.('[data-radio-form]'); if (!form) return;
    event.preventDefault(); event.stopPropagation(); search(String(new FormData(form).get('q') || ''));
  }, true);
  document.addEventListener('input', event => {
    const el = event.target;
    if (el.matches?.('[data-radio-volume]')) { const v = Math.max(0, Math.min(100, Number(el.value))) / 100; player().volume = v; write(VOLUME, v); }
    else if (el.matches?.('.radio-search input')) state.query = el.value;
  });
}
export const radioState = state;
// CO-56 : commandes de l'assistant vocal (même lecteur que les modules Radio).
export const radioControl = {
  async play(text = '') {
    let station = state.station;
    if (text.trim()) station = (await api('stations?limit=10&text=' + encodeURIComponent(text.trim().slice(0, 100)))).stations.find(playable);
    if (!station) throw new Error(text ? 'Aucune station trouvée pour « ' + text + ' ».' : 'Aucune station récente : précisez laquelle.');
    play(station); return { station: station.name, pays: station.country || '' };
  },
  stop() { stop(); return { arretee: true }; },
};
