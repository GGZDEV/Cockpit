// CO-109 : mode édition du « Boss Eye » — réglages du rendu (image, lueur, œil et pluie, CRT, mouvement, tailles).
// Pur et testable : la liste des paramètres, les préréglages, la lecture / l’écriture dans le navigateur et le calcul
// des variables CSS. Le jeu (game.js) lit ces valeurs à chaque image, le panneau (editor.js) les modifie en direct.
// Toutes les valeurs par défaut reproduisent le rendu d’origine.

// { key, label, group, min, max, step, def, unit } ; type 'bool' : case à cocher (0 / 1).
export const LOOK_PARAMS = [
  // Image : filtres appliqués à l’œil (shader) et au calque de jeu.
  { key: 'contrast', group: 'image', label: 'contraste', min: 0.3, max: 2.5, step: 0.01, def: 1, unit: '×' },
  { key: 'brightness', group: 'image', label: 'luminosité', min: 0.3, max: 2.5, step: 0.01, def: 1, unit: '×' },
  { key: 'saturate', group: 'image', label: 'saturation', min: 0, max: 3, step: 0.01, def: 1, unit: '×' },
  { key: 'hue', group: 'image', label: 'teinte', min: -180, max: 180, step: 1, def: 0, unit: '°' },
  { key: 'blur', group: 'image', label: 'flou', min: 0, max: 4, step: 0.05, def: 0, unit: 'px' },
  { key: 'invert', group: 'image', label: 'négatif', min: 0, max: 1, step: 0.01, def: 0, unit: '' },
  // Lueur : halos des tirs et des rayons, halo de l’œil, cœur blanc des balles, halo sombre autour des balles.
  { key: 'glow', group: 'lueur', label: 'lueur des tirs', min: 0, max: 5, step: 0.05, def: 1, unit: '×' },
  { key: 'core', group: 'lueur', label: 'cœur blanc des balles', min: 0, max: 1, step: 0.01, def: 0.35, unit: '' },
  { key: 'halo', group: 'lueur', label: 'halo de l’œil', min: 0, max: 5, step: 0.05, def: 1, unit: '×' },
  { key: 'shade', group: 'lueur', label: 'ombre autour des balles', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  { key: 'bloom', group: 'lueur', label: 'bloom (calque de jeu)', min: 0, max: 16, step: 0.5, def: 0, unit: 'px' },
  // Œil et mur de chiffres (shader).
  { key: 'eyeLum', group: 'œil & pluie', label: 'luminosité de l’œil', min: 0.2, max: 2.5, step: 0.01, def: 1, unit: '×' },
  { key: 'rainLum', group: 'œil & pluie', label: 'luminosité de la pluie', min: 0, max: 3, step: 0.01, def: 1, unit: '×' },
  { key: 'rainSpeed', group: 'œil & pluie', label: 'vitesse de la pluie', min: 0, max: 4, step: 0.05, def: 1, unit: '×' },
  { key: 'glitch', group: 'œil & pluie', label: 'glitch permanent', min: 0, max: 1, step: 0.01, def: 0, unit: '' },
  { key: 'bursts', group: 'œil & pluie', label: 'glitchs aléatoires', min: 0, max: 4, step: 0.05, def: 0, unit: '/s' },
  // CRT : scanlines, vignette, courbure, rémanence du phosphore, scintillement, grain, aberration chromatique.
  { key: 'crt', group: 'crt', label: 'effet CRT', type: 'bool', min: 0, max: 1, step: 1, def: 1, unit: '' },
  { key: 'scan', group: 'crt', label: 'scanlines', min: 0, max: 1, step: 0.01, def: 0.28, unit: '' },
  { key: 'scanGap', group: 'crt', label: 'pas des scanlines', min: 2, max: 10, step: 1, def: 3, unit: 'px' },
  { key: 'vignette', group: 'crt', label: 'vignette', min: 0, max: 1, step: 0.01, def: 0.6, unit: '' },
  { key: 'vigSize', group: 'crt', label: 'centre net', min: 0.1, max: 0.95, step: 0.01, def: 0.58, unit: '' },
  { key: 'curve', group: 'crt', label: 'courbure des coins', min: 0, max: 15, step: 0.5, def: 3.5, unit: '%' },
  { key: 'edge', group: 'crt', label: 'lueur des bords', min: 0, max: 1, step: 0.01, def: 0.25, unit: '' },
  { key: 'persist', group: 'crt', label: 'rémanence', min: 0, max: 0.95, step: 0.01, def: 0.5, unit: '' },
  { key: 'flicker', group: 'crt', label: 'scintillement', min: 0, max: 1, step: 0.01, def: 0, unit: '' },
  { key: 'grain', group: 'crt', label: 'grain', min: 0, max: 1, step: 0.01, def: 0, unit: '' },
  { key: 'rgb', group: 'crt', label: 'aberration chromatique', min: 0, max: 8, step: 0.1, def: 0, unit: 'px' },
  // Mouvement : vitesse du jeu, secousses, aberration des impacts.
  { key: 'speed', group: 'mouvement', label: 'vitesse du jeu', min: 0.1, max: 2, step: 0.05, def: 1, unit: '×' },
  { key: 'shake', group: 'mouvement', label: 'secousses', min: 0, max: 3, step: 0.05, def: 1, unit: '×' },
  { key: 'hitRgb', group: 'mouvement', label: 'aberration des impacts', min: 0, max: 4, step: 0.05, def: 1, unit: '×' },
  // Tailles.
  { key: 'bulletSize', group: 'tailles', label: 'taille des balles', min: 0.5, max: 2.5, step: 0.05, def: 1, unit: '×' },
];
export const LOOK_GROUPS = [...new Set(LOOK_PARAMS.map(p => p.group))];
const BY_KEY = Object.fromEntries(LOOK_PARAMS.map(p => [p.key, p]));

export function defaults() { return Object.fromEntries(LOOK_PARAMS.map(p => [p.key, p.def])); }

// Ramène une valeur dans les bornes de son paramètre (arrondie au pas) ; clé inconnue ou valeur non numérique : null.
export function clampParam(key, v) {
  const p = BY_KEY[key], n = typeof v === 'boolean' ? Number(v) : Number(v);
  if (!p || v === null || v === '' || !Number.isFinite(n)) return null;
  const c = Math.min(p.max, Math.max(p.min, n));
  return p.type === 'bool' ? (c >= 0.5 ? 1 : 0) : Math.round(c / p.step) * p.step;
}

// Réglage complet à partir d’un objet partiel (préréglage, import, stockage) : les clés inconnues sont ignorées.
export function normalize(partial = {}) {
  const look = defaults();
  if (partial && typeof partial === 'object') for (const k in partial) { const v = clampParam(k, partial[k]); if (v !== null) look[k] = +v.toFixed(4); }
  return look;
}

// Seules les valeurs qui diffèrent du rendu d’origine (export, stockage).
export function diff(look) {
  const out = {};
  for (const p of LOOK_PARAMS) if (Math.abs((look[p.key] ?? p.def) - p.def) > 1e-9) out[p.key] = look[p.key];
  return out;
}

export const PRESETS = {
  origine: {},
  phosphore: { glow: 2.2, halo: 1.8, persist: 0.82, scan: 0.42, blur: 0.35, bloom: 4, contrast: 1.15, edge: 0.45 },
  net: { crt: 0, persist: 0, glow: 0.6, halo: 0.8, scan: 0, vignette: 0, curve: 0, edge: 0 },
  vhs: { rgb: 2.5, grain: 0.45, flicker: 0.35, bursts: 0.8, saturate: 1.35, blur: 0.6, scan: 0.35, scanGap: 4, hitRgb: 2 },
  néon: { glow: 3.2, halo: 2.6, bloom: 6, contrast: 1.3, saturate: 1.7, core: 0.6, rainLum: 0.6 },
  ombre: { brightness: 0.75, contrast: 1.5, rainLum: 0.35, vignette: 0.9, vigSize: 0.35, glow: 0.8, shade: 1.6 },
  terminal: { saturate: 0, contrast: 1.25, glow: 1.4, scan: 0.38, persist: 0.65, curve: 6, vignette: 0.75 },
};

export const LOOK_KEY = 'bossEyeLook';
export function loadLook(store = globalThis.localStorage) {
  try { return normalize(JSON.parse(store?.getItem(LOOK_KEY) || '{}')); } catch { return defaults(); }
}
export function saveLook(look, store = globalThis.localStorage) {
  try { const d = diff(look); if (Object.keys(d).length) store?.setItem(LOOK_KEY, JSON.stringify(d)); else store?.removeItem(LOOK_KEY); } catch {}
}

// Variables CSS du rendu (posées sur la vue vocale). Les filtres de l’œil gardent le réglage CRT d’origine
// (contraste 1,12, luminosité 1,08, saturation 1,1) multiplié par les curseurs ; le calque de jeu n’en a aucun
// par défaut. flicker : luminosité de l’image (1 = stable), calculée à chaque image par le jeu.
export function cssVars(look, { crt = true, flicker = 1 } = {}) {
  const L = look, f = n => +n.toFixed(4);
  const base = crt ? [1.12, 1.08, 1.1] : [1, 1, 1];
  const common = `hue-rotate(${f(L.hue)}deg) invert(${f(L.invert)})${L.blur > 0 ? ` blur(${f(L.blur)}px)` : ''}`;
  const rgb = L.rgb > 0 ? ` drop-shadow(${f(L.rgb)}px 0 rgba(255,40,40,.75)) drop-shadow(${f(-L.rgb)}px 0 rgba(40,220,255,.7))` : '';
  const eye = `contrast(${f(base[0] * L.contrast)}) brightness(${f(base[1] * L.brightness * flicker)}) saturate(${f(base[2] * L.saturate)}) ${common}${rgb}`;
  const bloom = L.bloom > 0 ? ` drop-shadow(0 0 ${f(L.bloom)}px rgba(255,255,255,.35))` : '';
  const layer = `contrast(${f(L.contrast)}) brightness(${f(L.brightness * flicker)}) saturate(${f(L.saturate)}) ${common}${rgb}${bloom}`;
  const hit = f(2 * L.hitRgb);
  return {
    '--bl-eye': eye,
    '--bl-layer': layer,
    '--bl-hit': `drop-shadow(${hit}px 0 rgba(255,59,59,.85)) drop-shadow(${-hit}px 0 rgba(61,255,143,.7))`,
    '--bl-scan': String(f(L.scan)),
    '--bl-gap': `${f(L.scanGap)}px`,
    '--bl-line': `${f(Math.max(1, L.scanGap / 3))}px`,
    '--bl-vig': String(f(L.vignette)),
    '--bl-vigsize': `${f(L.vigSize * 100)}%`,
    '--bl-curve': `${f(L.curve)}% / ${f(L.curve * 10 / 7)}%`,
    '--bl-edge': String(f(L.edge)),
    '--bl-grain': String(f(L.grain * 0.3)),   // grain : léger même au maximum
  };
}
