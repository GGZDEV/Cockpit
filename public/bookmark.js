// CO-155 : module « Marque-page » — un lien vers un site, lisible d'une cellule à la page entière.
// La mise en page suit la taille de la tuile (requêtes de conteneur, styles.css) : un seul gabarit pour toutes les tailles.
import { esc, icon } from './core.js';

export const URL_MAX = 2000;
// Sites dont l'icône n'a pas pu être chargée : leur initiale la remplace, sans nouvel essai à chaque rendu.
export const failedIcons = new Set();

// Adresse saisie → adresse complète, ou '' si elle n'est pas une page web. « exemple.fr » devient https://exemple.fr/ ;
// une machine du réseau local (IP, localhost, .local, nom seul) sans protocole est ouverte en http.
export function bookmarkUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > URL_MAX || /\s/.test(text)) return '';
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text);
  if (!full && /^[^/?#]*@|^[/?#]/.test(text)) return '';
  const host = text.split(/[/?#:]/)[0], local = /^\d{1,3}(\.\d{1,3}){3}$|\.(local|lan|home)$|^[^.]+$/i.test(host);
  try {
    const url = new URL(full ? text : (local ? 'http://' : 'https://') + text);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : '';
  } catch { return ''; }
}
export const bookmarkHost = url => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; } };

// CO-156 : emplacement de l'aperçu, rempli par bookmark-preview.js. L'identifiant suit l'adresse : en changer recrée l'aperçu,
// les autres rendus le laissent en place (home-morph.js) et le site n'est pas rechargé.
function previewSlot(id, url) {
  let hash = 5381; for (const ch of url) hash = (hash * 33 ^ ch.codePointAt(0)) >>> 0;
  return `<div class="bm-shot" id="bm-shot-${esc(id)}-${hash.toString(36)}" data-preview="${esc(url)}" data-morph-keep inert aria-hidden="true"></div>`;
}

export function bookmarkView(c) {
  const url = bookmarkUrl(c.widget.options?.url);
  if (!url) return `<button type="button" class="bm-mod is-empty" data-action="configure" data-id="${esc(c.widget.id)}" aria-label="Choisir le site du marque-page"><span class="bm-icon">${icon('bookmark')}</span><span class="bm-text"><strong class="bm-title">Choisir un site</strong><span class="bm-host">Indiquez son adresse</span></span></button>`;
  const host = bookmarkHost(url), title = c.widget.title || host, origin = new URL(url).origin;
  const mark = failedIcons.has(origin) ? esc([...title][0].toUpperCase()) : `<img src="${esc(origin)}/favicon.ico" data-favicon="${esc(origin)}" data-initial="${esc([...title][0].toUpperCase())}" alt="" referrerpolicy="no-referrer">`;
  return `${previewSlot(c.widget.id, url)}<a class="bm-mod" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(title === host ? host : title + ' · ' + host)}" aria-label="Ouvrir ${esc(title)} dans un nouvel onglet"><span class="bm-icon" aria-hidden="true">${mark}</span><span class="bm-text"><strong class="bm-title">${esc(title)}</strong>${title === host ? '' : `<span class="bm-host">${esc(host)}</span>`}</span><span class="bm-go">${icon('external')}</span></a>`;
}
