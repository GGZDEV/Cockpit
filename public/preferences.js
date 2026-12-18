import { read, write } from './core.js';

export const pageOrder = ['overview','agents','projects','home','news','tv','games','system'];
export const screenOrder = ['desktop','tablet','phone','compact'];
// Le téléphone reprend l’apparence de la tablette, en une seule colonne.
export const usesGrid = profile => profile === 'tablet' || profile === 'phone';
// Écran de téléphone : petit côté sous 600 px et écran tactile, en portrait comme en paysage.
export const isPhoneScreen = (w = globalThis.screen) => !!w && Math.min(w.width, w.height) < 600 && !!globalThis.matchMedia?.('(pointer:coarse)').matches;
export const defaultProfile = ({ phone = false, servedByHA = false } = {}) => phone ? 'phone' : servedByHA ? 'tablet' : 'desktop';
// DA 3.0 « Instrument » par défaut ; Graphite et Verre restent au choix dans les réglages.
export const themes = ['instrument','feedme','home'];
export const selectedTheme = () => { const t = read('mb.theme', 'instrument'); return themes.includes(t) ? t : 'instrument'; };
// Accent du thème Instrument : rouge signal par défaut, trois variantes de la maquette.
export const instrumentAccents = [['#ff4a3d','Signal'],['#2f6feb','Cobalt'],['#3dd68c','Menthe'],['#f5a524','Ambre']];
export const instrumentAccent = () => { const a = String(read('mb.accent', instrumentAccents[0][0])).toLowerCase(); return instrumentAccents.some(([c]) => c === a) ? a : instrumentAccents[0][0]; };
// Migration unique vers la DA 3.0 : chaque appareil passe une fois en Instrument ; Graphite et Verre restent au choix ensuite.
// La synchro du compte n'importe le thème que s'il a été enregistré après cette migration (themeVersion ≥ 3).
export const themeVersion = 3;
export function migrateTheme() { if (read('mb.da3', false)) return false; write('mb.theme', 'instrument'); write('mb.da3', true); return true; }
// CO-119 : les pages créées (« page-… ») ont aussi leurs onglets par écran, rangés après les pages d’origine.
const customTab = id => typeof id === 'string' && /^page-[a-z0-9]{1,40}$/.test(id);
const orderTabs = ids => [...pageOrder.filter(id => ids.includes(id)), ...[...new Set(ids.filter(customTab))].slice(0, 40)];
export function sanitizeTabs(value) {
  const out = {};
  for (const screen of screenOrder) {
    const saved = value && value[screen];
    const valid = Array.isArray(saved) ? orderTabs(saved) : null;
    out[screen] = valid?.length ? valid : screen === 'compact' ? ['overview','agents'] : [...pageOrder];
  }
  return out;
}
// Hauteur maximale d’un module, en rangs : sur le téléphone (une colonne) un module peut occuper tout l’écran.
// La tablette compte huit rangées fines par page (home-grid.js).
export const maxHeight = profile => profile === 'phone' || profile === 'tablet' ? 8 : 4;
// Première ouverture du téléphone : on repart des modules de la tablette, ramenés à une colonne (mêmes notes).
// Une hauteur de la grille fine (demi-rangées) redevient une hauteur du téléphone.
export const phoneWidgets = list => JSON.parse(JSON.stringify(list || [])).map(({ half, x, y, ...w }) => ({ ...w, width: 1, size: 'normal', ...(half && w.height ? { height: Math.max(1, Math.ceil(w.height / 2)) } : {}) }));
export let tabPreferences = sanitizeTabs(read('mb.tabs.v1', null));
// L'onglet Projets apparaît une fois sur le bureau et la tablette, même avec des choix déjà enregistrés.
if (!read('mb.tabs.projects', false)) { for (const screen of ['desktop','tablet']) if (!tabPreferences[screen].includes('projects')) tabPreferences[screen] = pageOrder.filter(id => [...tabPreferences[screen],'projects'].includes(id)); write('mb.tabs.v1', tabPreferences); write('mb.tabs.projects', true); }
// CO-72 : l'onglet TV apparaît une fois sur chaque écran (sauf compact), même avec des choix déjà enregistrés.
if (!read('mb.tabs.tv', false)) { for (const screen of ['desktop','tablet','phone']) if (!tabPreferences[screen].includes('tv')) tabPreferences[screen] = pageOrder.filter(id => [...tabPreferences[screen],'tv'].includes(id)); write('mb.tabs.v1', tabPreferences); write('mb.tabs.tv', true); }
// CO-115 : l'onglet Jeux apparaît une fois sur le bureau et la tablette (le téléphone le garde au choix dans les réglages).
if (!read('mb.tabs.games', false)) { for (const screen of ['desktop','tablet']) if (!tabPreferences[screen].includes('games')) tabPreferences[screen] = pageOrder.filter(id => [...tabPreferences[screen],'games'].includes(id)); write('mb.tabs.v1', tabPreferences); write('mb.tabs.games', true); }
// Pages qui existent encore (le dock peut en retirer ou en créer) : un onglet d’une page retirée n’est plus affiché.
let knownPages = null;
export function setKnownPages(ids) { knownPages = Array.isArray(ids) && ids.length ? [...ids] : null; }
export const visibleTabs = profile => {
  const saved = tabPreferences[profile] || tabPreferences.desktop;
  if (!knownPages) return saved;
  const shown = saved.filter(id => knownPages.includes(id));
  return shown.length ? shown : knownPages.slice(0, 1);
};
// Une page créée ou rétablie apparaît sur chaque écran ; une page supprimée quitte tous les écrans.
export function showTabEverywhere(id) {
  for (const screen of screenOrder) if (!tabPreferences[screen].includes(id)) tabPreferences[screen] = orderTabs([...tabPreferences[screen], id]);
  return write('mb.tabs.v1', tabPreferences);
}
export function forgetTab(id) {
  for (const screen of screenOrder) { const rest = tabPreferences[screen].filter(t => t !== id); if (rest.length) tabPreferences[screen] = rest; }
  return write('mb.tabs.v1', tabPreferences);
}
export function setTabs(profile, ids) {
  if (!screenOrder.includes(profile)) return false;
  const valid = orderTabs(ids);
  if (!valid.length) return false;
  tabPreferences[profile] = valid;
  return write('mb.tabs.v1', tabPreferences);
}
export function importTabs(value) { tabPreferences = sanitizeTabs(value); write('mb.tabs.v1',tabPreferences); }
