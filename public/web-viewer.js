// CO-124 : navigateur intégré de la Veille. La page de l'article s'ouvre dans une surcouche au-dessus de Cockpit,
// hors du rendu des modules (les rafraîchissements ne la rechargent pas). Dans un navigateur web, seuls les sites qui
// acceptent d'être affichés dans un cadre s'y ouvrent (le serveur l'indique : `frame`) ; l'application PC, elle,
// lève cette interdiction pour la page demandée (desktop.cjs) et passe ainsi aussi les protections anti-robots.
import { esc, icon } from './core.js';
import { openLayer, closeLayer } from './layers.js';

let layer = null, lastFocus = null;
const desktop = () => typeof window !== 'undefined' && typeof window.metaDesktop?.allowFrame === 'function';

function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }
function httpUrl(url) { try { const u = new URL(url); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }

export async function openWeb(url, { title = '', source = '' } = {}) {
  const href = httpUrl(url); if (!href) return false;
  closeWeb(false);
  lastFocus = document.activeElement;
  layer = document.createElement('div');
  layer.className = 'web-viewer';
  layer.setAttribute('role', 'dialog'); layer.setAttribute('aria-modal', 'true'); layer.setAttribute('aria-label', 'Navigateur intégré');
  layer.innerHTML = `<div class="wv-bar">
    <button class="wv-btn wv-back" data-wv="close" aria-label="Revenir à Cockpit" title="Revenir (Échap)">${icon('back')}<span>Retour</span></button>
    <div class="wv-address" title="${esc(href)}">${icon('globe')}<span class="wv-host">${esc(host(href))}</span><span class="wv-title">${esc(title || source)}</span></div>
    <button class="wv-btn" data-wv="reload" aria-label="Recharger la page" title="Recharger">${icon('refresh')}</button>
    <a class="wv-btn wv-external" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Ouvrir dans le navigateur">${icon('external')}<span>Navigateur</span></a>
  </div><div class="wv-stage"><div class="wv-progress" aria-hidden="true"></div></div>`;
  const frame = document.createElement('iframe');
  frame.className = 'wv-frame'; frame.name = 'cockpit-web'; frame.title = title || 'Page de l’article';
  // Scripts et formulaires permis (sites modernes, vérifications anti-robots) ; jamais de navigation de Cockpit lui-même.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('allow', 'fullscreen; clipboard-write');
  frame.addEventListener('load', () => { if (frame.getAttribute('src')) layer?.classList.add('loaded'); }); // CO-163 : pas pour le cadre encore vide
  layer.querySelector('.wv-stage').append(frame);
  layer.addEventListener('click', event => {
    const button = event.target.closest('[data-wv]'); if (!button) return;
    if (button.dataset.wv === 'close') closeWeb();
    else if (button.dataset.wv === 'reload') { layer.classList.remove('loaded'); frame.src = href; }
  });
  document.body.append(layer);
  document.documentElement.classList.add('web-viewer-open');
  layer.querySelector('.wv-back').focus(); openLayer('web', closeWeb);
  try { if (desktop()) await window.metaDesktop.allowFrame(href); } catch { /* ancienne application : le site décidera */ }
  if (layer && frame.isConnected) frame.src = href;
  return true;
}

export function closeWeb(restore = true) {
  if (!layer) return;
  layer.remove(); layer = null; closeLayer('web');
  document.documentElement.classList.remove('web-viewer-open');
  if (restore && lastFocus?.isConnected) lastFocus.focus();
}

// Échap ferme le navigateur avant tout le reste (lecteur, fenêtres).
if (typeof document !== 'undefined') document.addEventListener('keydown', event => {
  if (layer && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); closeWeb(); }
}, true);
