// CO-141 · Réglages d'interface de la Règle : chargés au démarrage et appliqués partout par une feuille de style dédiée.
// Enregistrés par Cockpit (/api/ui-overrides, communs à tous les appareils) ; copie locale si le serveur ne répond pas
// (tablette servie par Home Assistant, hors connexion). Même CSS que toCss() de ui-overrides.cjs.
import { read, write } from './core.js';

const KEY = 'mb.ui.overrides';
const ROUTE = 'api/ui-overrides';

// Même refus que le serveur : rien qui puisse sortir de la règle CSS.
export const safeSelector = value => { const s = typeof value === 'string' ? value.trim() : ''; return s && s.length <= 300 && !/[{}<;@\\]|\/\*|\*\/|url\s*\(|expression/i.test(s) ? s : ''; };
// CO-160 : la grille seule place et dimensionne les modules (même règle que ui-overrides.cjs). Un réglage de la Règle posé sur un module
// (« le 9e de la page ») cassait les écarts, et passait à un autre module dès que la disposition changeait.
export const gridOwned = selector => String(selector || '').split(',').some(s => /\.(native-widget|mods)(?![\w-])/.test(s.trim().split(/[\s>+~]+/).pop()));
const GRID_PROPS = /^(translate|width|height|min-width|min-height|gap|margin-.+|padding-.+|align-self|justify-self|display)$/;
// Compensations d'anciens défauts, corrigés depuis dans les feuilles de style : ignorées à cette valeur exacte seulement.
// CO-163 : le bandeau d'un projet réglé à 1752,6 px de large sur un grand écran débordait à droite sur tous les autres.
const RETIRED = ['span.mp-bar:nth-of-type(1)|0px 10px', 'span.mp-times:nth-of-type(2) > span:nth-of-type(1)|0px 10px', 'span.mp-times:nth-of-type(2) > span:nth-of-type(2)|0px 5px', 'section.pj-context|0px -2.6px', 'section.pj-context|1752.6px'];
// CO-163 : sans classe ni identifiant (« input:nth-of-type(2) »), un sélecteur touche n'importe quelle page : le réglage est ignoré.
export const precise = selector => String(selector || '').split(',').every(s => /[.#]/.test(s));
export const liveProps = (selector, props) => Object.fromEntries(Object.entries(props).filter(([k, v]) => precise(selector) && !(GRID_PROPS.test(k) && gridOwned(selector)) && !RETIRED.includes(selector + '|' + v)));
const THEMES = ['instrument', 'feedme', 'home'], PROFILES = ['desktop', 'tablet', 'phone', 'compact'];
function cleanList(list) {
  return (Array.isArray(list) ? list : []).filter(r => r && safeSelector(r.selector) && r.props && typeof r.props === 'object')
    .map(r => ({ ...r, props: liveProps(r.selector.trim(), r.props) })).filter(r => Object.keys(r.props).length)
    .map(({ theme, profile, ...r }) => ({ ...r, ...(THEMES.includes(theme) ? { theme } : {}), ...(PROFILES.includes(profile) ? { profile } : {}) }));
}

let rules = cleanList(read(KEY, []));
let remote = null; // true : enregistré sur le serveur ; false : seulement sur cet appareil
const scopeOf = r => `body${r.theme ? `[data-theme="${r.theme}"]` : ''}${r.profile ? `[data-profile="${r.profile}"]` : ''}`;
const cssValue = v => String(v).replace(/[;{}<>\\]/g, '');
export function toCss(list = rules) {
  return cleanList(list).map(r => {
    const scope = scopeOf(r), selector = r.selector.split(',').map(s => `${scope} ${s.trim()}`).join(', ');
    return `${selector} { ${Object.entries(r.props).map(([k, v]) => `${k.replace(/[^a-z-]/g, '')}: ${cssValue(v)} !important;`).join(' ')} }`;
  }).join('\n');
}
function apply() {
  if (typeof document === 'undefined') return;
  let style = document.getElementById('ui-overrides');
  if (!style) { style = document.createElement('style'); style.id = 'ui-overrides'; style.setAttribute('data-align-ignore', ''); document.head.append(style); }
  // Une règle au sélecteur invalide pour ce navigateur ne doit pas annuler les autres : une feuille par règle valide.
  style.textContent = cleanList(rules).filter(r => { try { document.querySelector(scopeOf(r) + ' ' + r.selector); return true; } catch { return false; } }).map(r => toCss([r])).join('\n');
}
export const overrides = () => rules.map(r => ({ ...r, props: { ...r.props } }));
export const savedRemotely = () => remote;

export async function loadOverrides(fetchImpl = globalThis.fetch) {
  apply();
  try {
    const r = await fetchImpl(new URL(ROUTE, location.href), { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    rules = cleanList(data.rules); remote = true; write(KEY, rules); apply();
  } catch { remote = false; }
  return overrides();
}
// Aperçu immédiat (pendant un réglage), sans enregistrer.
export function previewOverrides(list) { rules = cleanList(list); apply(); }
let saving = null, pending = null;
export function saveOverrides(list, fetchImpl = globalThis.fetch) {
  rules = cleanList(list); write(KEY, rules); apply();
  pending = rules;
  // Un seul envoi à la fois ; le dernier état gagne.
  saving ||= (async () => {
    let error = '';
    while (pending) {
      const body = JSON.stringify({ rules: pending }); pending = null;
      try {
        const r = await fetchImpl(new URL(ROUTE, location.href), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || 'erreur ' + r.status);
        remote = true; error = '';
      } catch (e) { remote = false; error = e.message || 'serveur injoignable'; }
    }
    saving = null;
    return error;
  })();
  return saving;
}
