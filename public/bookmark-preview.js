// CO-156 : aperçu du site dans la tuile « Marque-page ». Vignette non interactive : la tuile entière reste le lien.
// Le gabarit (bookmark.js) pose un emplacement .bm-shot que les rendus suivants ne touchent plus (data-morph-keep) ;
// ce fichier le remplit quand il est visible : le serveur dit si le site accepte un cadre (site-preview.cjs), sinon
// la tuile montre l'image de présentation du site, ou la raison. Les tuiles trop petites (styles.css) ne chargent rien.
import { esc, icon, timeoutSignal } from './core.js';

const RETRY = 60000, REVEAL = 8000, PAGE = 1280, PHONE = 430;
const desktop = () => typeof window !== 'undefined' && typeof window.metaDesktop?.allowFrame === 'function';

// Page affichée à une largeur réaliste puis réduite à la tuile : version ordinateur, ou version téléphone pour une tuile étroite ou en hauteur.
export function previewBox(width, height) {
  const page = width < 300 || height > width * 1.1 ? Math.max(PHONE, width) : Math.max(PAGE, width), scale = width / page;
  return { width: page, height: Math.ceil(height / scale), scale };
}
// Ce que la tuile affiche, d'après la réponse du serveur : { frame }, { image, reason } ou { reason }.
export function previewPlan(info, { origin, app = false }) {
  let url; try { url = new URL(info.url); } catch { return { reason: 'Aperçu indisponible.' }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { reason: 'Aperçu indisponible.' };
  // Jamais Cockpit dans Cockpit : un cadre de même origine sortirait de son isolement.
  if (url.origin === origin) return { reason: 'Cockpit ne s’affiche pas dans lui-même.' };
  if (!info.ok) return { reason: info.reason || 'Aperçu indisponible.', retry: true };
  const local = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname);
  if ((info.frame || app) && url.protocol === 'http:' && origin.startsWith('https:') && !local) return { reason: 'Site en http : le navigateur bloque son aperçu.' };
  if (info.frame || app) return { frame: url.href };
  return { reason: info.reason || 'Ce site n’autorise pas son affichage ici.', image: /^https?:\/\//i.test(info.image || '') ? info.image : '' };
}

function fit(shot) {
  const frame = shot.querySelector('iframe'), { clientWidth: w, clientHeight: h } = shot;
  if (!frame || !w || !h) return;
  const box = previewBox(w, h);
  frame.style.width = box.width + 'px'; frame.style.height = box.height + 'px'; frame.style.transform = `scale(${box.scale})`;
}
function message(shot, reason, retry) {
  shot.dataset.state = 'failed'; shot.dataset.retryAt = retry ? String(Date.now() + RETRY) : '';
  shot.innerHTML = `<p class="bm-note">${icon('globe')}<span>${esc(reason)}</span></p>`;
}
async function load(shot) {
  shot.dataset.state = 'loading'; shot.innerHTML = '<span class="wv-progress"></span>';
  let info;
  try {
    const response = await fetch('/api/site-preview?url=' + encodeURIComponent(shot.dataset.preview), { headers: { Accept: 'application/json' }, signal: timeoutSignal(15000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    info = await response.json();
  } catch { if (shot.isConnected) message(shot, 'Aperçu indisponible.', true); return; }
  if (!shot.isConnected) return;
  const plan = previewPlan(info, { origin: location.origin, app: desktop() });
  if (plan.image) {
    const img = document.createElement('img');
    img.className = 'bm-image'; img.alt = ''; img.referrerPolicy = 'no-referrer';
    img.onload = () => { shot.dataset.state = 'ready'; };
    img.onerror = () => message(shot, plan.reason, false);
    img.src = plan.image; shot.append(img); return;
  }
  if (!plan.frame) return message(shot, plan.reason, plan.retry);
  const frame = document.createElement('iframe');
  frame.className = 'bm-frame'; frame.title = 'Aperçu du site'; frame.tabIndex = -1;
  // Ni fenêtres, ni formulaires, ni téléchargements, ni navigation de Cockpit : le site s'affiche, rien de plus.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  const reveal = () => { if (shot.isConnected) shot.dataset.state = 'ready'; };
  frame.addEventListener('load', reveal); setTimeout(reveal, REVEAL); // page aux ressources interminables : montrée telle quelle
  if (desktop()) try { await window.metaDesktop.allowFrame(plan.frame); } catch { /* ancienne application : le site décidera */ }
  if (!shot.isConnected) return;
  frame.src = plan.frame; shot.append(frame); fit(shot);
}

const visible = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (isIntersecting && !target.dataset.state) { visible.unobserve(target); load(target); }
}) : null;
const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => entries.forEach(({ target }) => fit(target))) : null;
let watched = new Set();

// Après chaque rendu : suit les nouveaux aperçus, oublie les retirés, retente les sites qui étaient injoignables.
export function wakePreviews(root) {
  const shots = new Set(root.querySelectorAll('.bm-shot'));
  for (const shot of watched) if (!shots.has(shot)) { visible?.unobserve(shot); sized?.unobserve(shot); }
  for (const shot of shots) {
    if (Number(shot.dataset.retryAt) && Date.now() > Number(shot.dataset.retryAt)) { delete shot.dataset.state; delete shot.dataset.retryAt; visible?.observe(shot); }
    if (watched.has(shot)) continue;
    visible?.observe(shot); sized?.observe(shot);
  }
  watched = shots;
}
