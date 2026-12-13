// CO-112 : mode édition par jeu — chaque jeu de l’arcade a ses propres réglages d’apparence (rendu du Boss Eye : image,
// lueur, œil et pluie, CRT, mouvement) plus un groupe « perso » (couleur, taille du texte, volume, habillages propres au
// jeu). Réglages gardés dans le navigateur sous une clé par jeu : régler un jeu ne touche jamais les autres.
// Pur et testable : schéma, bornes, préréglages, lecture / écriture.
import { LOOK_PARAMS, PRESETS as BASE_PRESETS } from '../boss-eye/look.js';
import { PALETTES } from '../boss-eye/bossConfig.js';

// Couleurs proposées (palettes du Boss Eye) ; « auto » : la couleur choisie par le jeu (niveau, phase…).
export const ACCENTS = ['auto', ...Object.keys(PALETTES).filter(k => k !== 'rainbow'), 'arc-en-ciel'];

// Personnalisation commune à tous les jeux de l’arcade.
export const COMMON_CUSTOM = [
  { key: 'accent', group: 'perso', label: 'couleur du jeu', type: 'select', options: ACCENTS, def: 'auto' },
  { key: 'textSize', group: 'perso', label: 'taille des glyphes', min: 0.8, max: 1.6, step: 0.05, def: 1, unit: '×' },
  { key: 'volume', group: 'perso', label: 'volume', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  { key: 'particles', group: 'perso', label: 'particules', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  { key: 'eyeSize', group: 'perso', label: 'taille de l’œil', min: 0.5, max: 1.6, step: 0.05, def: 1, unit: '×' },
];

// Schéma de réglages d’un jeu : paramètres de rendu du Boss Eye + perso commun + perso du jeu (`extra`).
// Types : nombre (curseur), 'bool' (case), 'select' (liste : options, valeur texte).
export function createLookSchema({ key, extra = [], presets = {}, base = LOOK_PARAMS, common = COMMON_CUSTOM } = {}) {
  const seen = new Set(), params = [];
  for (const p of [...base, ...common, ...extra]) { if (seen.has(p.key)) continue; seen.add(p.key); params.push(p); }
  const byKey = Object.fromEntries(params.map(p => [p.key, p]));
  const groups = [...new Set(params.map(p => p.group))];
  const defaults = () => Object.fromEntries(params.map(p => [p.key, p.def]));
  // Valeur ramenée dans les bornes (arrondie au pas) ; clé inconnue ou valeur invalide : null.
  function clampParam(k, v) {
    const p = byKey[k];
    if (!p || v === null || v === undefined || v === '') return null;
    if (p.type === 'select') { const s = String(v); return p.options.includes(s) ? s : null; }
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    const c = Math.min(p.max, Math.max(p.min, n));
    return p.type === 'bool' ? (c >= 0.5 ? 1 : 0) : +(Math.round(c / p.step) * p.step).toFixed(4);
  }
  function normalize(partial = {}) {
    const look = defaults();
    if (partial && typeof partial === 'object') for (const k in partial) { const v = clampParam(k, partial[k]); if (v !== null) look[k] = v; }
    return look;
  }
  const same = (p, v) => p.type === 'select' ? v === p.def : Math.abs((v ?? p.def) - p.def) <= 1e-9;
  function diff(look) {
    const out = {};
    for (const p of params) if (look[p.key] !== undefined && !same(p, look[p.key])) out[p.key] = look[p.key];
    return out;
  }
  const storeKey = key;
  return {
    key: storeKey, params, groups, byKey, defaults, clampParam, normalize, diff, same,
    presets: { ...BASE_PRESETS, ...presets },
    load(store = globalThis.localStorage) {
      try { return normalize(JSON.parse(store?.getItem(storeKey) || '{}')); } catch { return defaults(); }
    },
    save(look, store = globalThis.localStorage) {
      try { const d = diff(look); if (Object.keys(d).length) store?.setItem(storeKey, JSON.stringify(d)); else store?.removeItem(storeKey); } catch {}
    },
  };
}

// Clé de stockage des réglages d’un jeu de l’arcade.
export const lookKey = id => `arcade:${id}:look`;

// Palette à utiliser : la couleur imposée par le réglage « couleur du jeu », sinon celle du jeu. `t` (ms) fait tourner
// l’arc-en-ciel.
const RAINBOW_KEYS = ['red', 'amber', 'gold', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'magenta'];
export function accentPalette(accent, fallback = 'green', t = 0) {
  if (accent === 'arc-en-ciel') return PALETTES[RAINBOW_KEYS[Math.floor(t / 900) % RAINBOW_KEYS.length]];
  return PALETTES[accent] || PALETTES[fallback] || PALETTES.green;
}
