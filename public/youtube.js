// CO-157 : module « YouTube » — coller un lien, choisir MP4 ou MP3 et la qualité, récupérer le fichier.
// Le travail est fait par le serveur (/api/youtube, service deploy/youtube). Un seul état pour la page : toutes les tuiles montrent le même.
import { esc, icon, read, write } from './core.js';

const PREFS = 'mb.youtube.prefs.v1', JOB = 'mb.youtube.job.v1';
export const BITRATES = [320, 256, 192, 128], HEIGHTS = [2160, 1440, 1080, 720, 480, 360];
const saved = read(PREFS, {});
export const state = {
  url: '', format: saved.format === 'mp3' ? 'mp3' : 'mp4', mp4: Number(saved.mp4) || 1080, mp3: BITRATES.includes(saved.mp3) ? saved.mp3 : 320,
  info: null, loading: false, error: '', job: null,
};
let timer = null, asked = '', mine = '';

// Lien collé (vidéo, partage youtu.be, Short, direct passé, intégration, YouTube Music) → identifiant de la vidéo, ou ''.
export function videoId(value) {
  const text = String(value ?? '').trim().match(/(?:https?:\/\/)?[\w.-]*youtu[\w.-]*\/\S+/i)?.[0];
  if (!text) return '';
  let url; try { url = new URL(/^https?:/i.test(text) ? text : 'https://' + text); } catch { return ''; }
  const host = url.hostname.replace(/^(www|m|music)\./, ''), parts = url.pathname.split('/');
  const id = host === 'youtu.be' ? parts[1] : !['youtube.com', 'youtube-nocookie.com'].includes(host) ? '' : ['shorts', 'live', 'embed', 'v'].includes(parts[1]) ? parts[2] : url.searchParams.get('v');
  return /^[\w-]{11}$/.test(id || '') ? id : '';
}
export const duration = s => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = n => String(n).padStart(2, '0'); return (h ? h + ':' + p(m) : m) + ':' + p(Math.floor(s) % 60); };
export const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(1).replace('.', ',') + ' Go' : bytes >= 1e6 ? Math.round(bytes / 1e6) + ' Mo' : Math.max(1, Math.round(bytes / 1e3)) + ' ko';
// Qualités proposées : celles de la vidéo dès qu'elle est connue. Celle demandée, sinon la meilleure en dessous.
export const qualities = () => state.format === 'mp3' ? BITRATES : state.info?.heights.length ? state.info.heights : HEIGHTS;
export function quality() {
  const list = qualities(), wanted = state[state.format];
  return list.find(q => q <= wanted) || list.at(-1);
}

async function api(route, options) {
  const r = await fetch('/api/youtube/' + route, { credentials: 'same-origin', ...options });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Le service YouTube ne répond pas.'), { status: r.status });
  return data;
}
async function lookup() {
  const id = videoId(state.url);
  if (id === asked) return;
  asked = id; state.info = null; state.error = ''; state.loading = !!id; update();
  if (!id) return;
  try { const info = await api('info/' + id); if (asked !== id) return; state.info = info; if (info.live || info.tooLong) state.error = info.live ? 'Un direct en cours ne peut pas être téléchargé.' : 'Vidéo trop longue : 6 heures au maximum.'; }
  catch (error) { if (asked !== id) return; state.error = error.message; asked = ''; }
  state.loading = false; update();
}
const busy = () => ['queued', 'running'].includes(state.job?.state);
function setJob(job) { state.job = job; write(JOB, job && job.state !== 'error' ? job.id : null); }
async function start() {
  if (busy()) return;
  const id = videoId(state.url);
  if (!id) { state.error = state.url.trim() ? 'Ce lien n’est pas une vidéo YouTube.' : 'Collez d’abord un lien YouTube.'; update(); return; }
  state.error = ''; state.job = { state: 'queued' }; update();
  try { setJob(await api('jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, format: state.format, quality: quality() }) })); mine = state.job.id; follow(); }
  catch (error) { state.job = null; state.error = error.message; }
  update();
}
function follow() { clearTimeout(timer); timer = setTimeout(poll, 1000); }
async function poll() {
  const id = state.job?.id; if (!id) return;
  try {
    const job = await api('jobs/' + id); if (state.job?.id !== id) return;
    setJob(job);
    // Enregistrement automatique seulement pour un téléchargement lancé ici ; le bouton « Enregistrer » reste ensuite.
    if (job.state === 'done' && mine === id) { mine = ''; const a = document.createElement('a'); a.href = fileUrl(job); a.download = job.name; document.body.append(a); a.click(); a.remove(); }
  } catch (error) {
    if (state.job?.id !== id) return;
    if (error.status === 404) { setJob(null); if (mine === id) state.error = 'Le téléchargement a été interrompu. Relancez-le.'; }
  }
  if (busy()) follow();
  update();
}
function cancel() {
  const id = state.job?.id; if (!id) return;
  clearTimeout(timer); setJob(null); update();
  api('jobs/' + id, { method: 'DELETE' }).catch(() => {});
}
const fileUrl = job => `/api/youtube/jobs/${job.id}/file`;

function status() {
  const job = state.job;
  if (busy()) {
    const step = job.state === 'queued' ? 'En attente…' : { video: 'Téléchargement de la vidéo', audio: 'Téléchargement du son', convert: 'Conversion…' }[job.step] || 'Préparation…';
    const known = job.state === 'running' && job.step !== 'convert' && Number.isFinite(job.percent);
    return `<div class="yt-status"><div class="yt-line"><span role="status">${step}</span>${known ? `<span class="yt-num">${job.percent} %</span>` : ''}${job.id ? '<button type="button" class="yt-link" data-yt="cancel">Annuler</button>' : ''}</div><div class="yt-bar ${known ? '' : 'is-wait'}" role="progressbar" aria-label="Téléchargement" ${known ? `aria-valuenow="${job.percent}" aria-valuemin="0" aria-valuemax="100"` : ''}><i ${known ? `style="width:${job.percent}%"` : ''}></i></div></div>`;
  }
  const error = state.error || (job?.state === 'error' ? job.error : '');
  if (error) return `<div class="yt-status"><p class="yt-error" role="alert">${esc(error)}</p></div>`;
  if (job?.state === 'done') return `<div class="yt-status"><div class="yt-line"><span class="yt-name" role="status" title="${esc(job.name)}">${esc(job.name)}</span><span class="yt-num">${size(job.size)}</span><a class="yt-link" href="${esc(fileUrl(job))}" download="${esc(job.name)}">Enregistrer</a></div></div>`;
  return '';
}
function preview() {
  const { info } = state;
  if (info) return `<div class="yt-video"><img src="https://i.ytimg.com/vi/${esc(info.id)}/mqdefault.jpg" alt="" referrerpolicy="no-referrer"><span class="yt-about"><strong>${esc(info.title)}</strong><small>${esc([info.channel, info.duration ? duration(info.duration) : ''].filter(Boolean).join(' · '))}</small></span></div>`;
  return state.loading ? '<p class="yt-hint" role="status">Lecture de la vidéo…</p>' : '';
}
const content = () => {
  const chosen = quality(), unit = state.format === 'mp3' ? ' kbit/s' : 'p';
  return `<form class="yt-form" data-yt-form><input type="text" name="url" inputmode="url" autocapitalize="none" autocomplete="off" spellcheck="false" maxlength="2000" placeholder="Coller un lien YouTube" aria-label="Lien YouTube" value="${esc(state.url)}">${preview()}
<div class="yt-options"><div class="yt-formats" role="group" aria-label="Format">${['mp4', 'mp3'].map(f => `<button type="button" data-yt="${f}" aria-pressed="${state.format === f}">${f.toUpperCase()}</button>`).join('')}</div>
<select data-yt-quality aria-label="Qualité">${qualities().map(q => `<option value="${q}" ${q === chosen ? 'selected' : ''}>${q}${unit}</option>`).join('')}</select>
<button class="yt-go" type="submit" aria-label="Télécharger" title="Télécharger" ${busy() || state.info?.live || state.info?.tooLong ? 'disabled' : ''}>${icon('download')}<span>Télécharger</span></button></div></form>${status()}`;
};
export const youtubeView = () => `<div class="yt-mod">${content()}</div>`;

function update() {
  if (typeof document === 'undefined') return;
  // home-morph.js : le champ en cours de saisie garde son curseur.
  for (const el of document.querySelectorAll('.yt-mod')) globalThis.HD.morph(el, content());
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', event => {
    const act = event.target.closest?.('.yt-mod [data-yt]')?.dataset.yt; if (!act) return;
    if (act === 'cancel') return cancel();
    state.format = act; write(PREFS, { format: state.format, mp4: state.mp4, mp3: state.mp3 }); update();
  });
  document.addEventListener('submit', event => {
    if (!event.target.matches?.('[data-yt-form]')) return;
    event.preventDefault(); event.stopPropagation(); start();
  }, true);
  document.addEventListener('input', event => {
    if (event.target.matches?.('.yt-form input')) { state.url = event.target.value; state.error = ''; if (state.job?.state === 'error') setJob(null); lookup(); }
  });
  document.addEventListener('change', event => {
    if (!event.target.matches?.('[data-yt-quality]')) return;
    state[state.format] = Number(event.target.value); write(PREFS, { format: state.format, mp4: state.mp4, mp3: state.mp3 });
  });
  // Page rechargée pendant un téléchargement : on le retrouve.
  const last = read(JOB, null);
  if (last) { state.job = { id: last, state: 'queued' }; poll(); }
}
