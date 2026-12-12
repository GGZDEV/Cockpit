// CO-106 : « Infinite Eye Boss » — génération procédurale des phases, pure et déterministe (même graine, même partie).
// CO-108 : cycles de trois phases (deux yeux, puis un élite). Une phase :
//   { n, elite, ultra, d, hp, name, cfg, mods, picks, script, look, entry }
//   picks : les attaques de cet œil, tirées dans la bibliothèque de 50 (3 pour un œil, 5 pour un élite) ;
//   script : étapes { at, do } jouées en boucle le temps de la phase, faites de ces attaques seulement ;
//   cfg : vitesse, télégraphie, densité, pause entre attaques, plafond de balles, déplacements, clignements ;
//   mods : variantes des attaques (couloirs de pluie, bras de spirale, quadrillage serré) ;
//   look : l’œil (pulse : il bat comme un cœur ; couleur, iris d’une autre couleur, veines, fente, glitch, rotation, taille, pluie, design d’élite) ;
//   entry : comment il arrive (roar = il s’énerve sur place, crack, tear, left, right, top, bottom, rebirth = fausse
//   mort, fakeEnd = fausse fin).
//   ultra : l’œil rare multicolore (un élite, plus de score, feu d’artifice quand il tombe).
// Couleurs et attaques sont tirées indépendamment (aucun lien entre les deux).
// Règles d’équité : quadrillage toujours seul, jamais deux rayons ensemble, deux attaques simultanées au plus (la
// seconde toujours « légère »), pas deux fois la même attaque d’affilée, un seul quadrillage et un seul lâcher de
// mini-yeux par script, au plus une attaque « seule » par œil (deux pour un élite).
import { BOSS, INFINITE, PALETTES, EYE_NAMES } from './bossConfig.js';
import { PATTERNS } from './patterns.js';

// Générateur pseudo-aléatoire à graine (mulberry32) : nombres dans [0, 1).
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Graine propre à la phase n (les phases ne dépendent pas de l’ordre des tirages des autres).
const mix = (seed, n) => { let h = (seed ^ Math.imul(n, 0x9E3779B1)) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35); return (h ^ (h >>> 16)) >>> 0; };
export const newSeed = () => { try { return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]; } catch { return Math.floor(Math.random() * 4294967296); } };
export const seedLabel = seed => (seed >>> 0).toString(16).toUpperCase().padStart(8, '0');

const L = ([a, b], k) => a + (b - a) * k;
const r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000;
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
function weighted(rand, items, weight) {
  const total = items.reduce((s, n) => s + weight(n), 0);
  let x = rand() * total;
  for (const n of items) { x -= weight(n); if (x < 0) return n; }
  return items[items.length - 1];
}
function shuffle(rand, list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Difficulté de 0 (phase 1) vers 1 (plafond) ; un élite est un cran au-dessus.
export const difficulty = (n, elite = false) => Math.min(1, 1 - Math.exp(-(n - 1) / INFINITE.curve) + (elite ? 0.15 : 0));
export const hpFor = (n, elite = false, ultra = false) => Math.round(INFINITE.hp * Math.min(INFINITE.hpCap, 1 + INFINITE.grow * (n - 1)) * (elite ? INFINITE.eliteHp : 1) * (ultra ? BOSS.ultraHp : 1) / 10) * 10;
export const isElite = n => n % INFINITE.cycle === 0;
// Fausse fin (« terminé, merci d’avoir joué ») après le premier et le deuxième élite seulement (phases 3 et 6).
export const fakeEndAfter = n => isElite(n) && n / INFINITE.cycle <= INFINITE.fakeEnds;
// Niveau d’attaque le plus dur tirable en phase n (un cycle plus tôt pour un élite).
export const maxTier = (n, elite = false) => { const m = n + (elite ? INFINITE.cycle : 0); return m >= INFINITE.tiers[3] ? 3 : m >= INFINITE.tiers[2] ? 2 : 1; };
export const tierPool = (n, elite = false) => Object.keys(PATTERNS).filter(a => PATTERNS[a].tier <= maxTier(n, elite));

export const BEAMS = Object.keys(PATTERNS).filter(a => PATTERNS[a].beam);
export const SOLO = Object.keys(PATTERNS).filter(a => PATTERNS[a].solo);
const ONCE = a => PATTERNS[a].solo || a === 'minis' || a === 'minisTrio';   // une fois par script

// Les attaques d’un œil : count tirées sans remise, les dures de plus en plus souvent ; au plus `alone` attaques
// qui occupent l’écran seules.
export function pickPatterns(n, rand, { elite = false, d = difficulty(n, elite), count = elite ? INFINITE.elitePicks : INFINITE.picks } = {}) {
  let pool = tierPool(n, elite);
  const picks = [], maxAlone = elite ? 2 : 1;
  const weight = a => L(INFINITE.tierWeight[PATTERNS[a].tier], d);
  const bullets = a => !PATTERNS[a].beam && !PATTERNS[a].lines && !PATTERNS[a].alone;
  while (picks.length < count && pool.length) {
    // Toujours au moins une attaque à balles : la dernière place lui revient si besoin.
    const last = picks.length === count - 1 && !picks.some(bullets);
    const a = weighted(rand, last ? pool.filter(bullets) : pool, weight);
    picks.push(a);
    pool = pool.filter(x => x !== a && !(PATTERNS[x].alone && picks.filter(y => PATTERNS[y].alone).length >= maxAlone));
  }
  return picks;
}

// Où l’œil se place pour une attaque.
function spotFor(name, rand) {
  const at = PATTERNS[name].at;
  if (at === 'player' || at === 'center') return at;
  if (at === 'side') return rand() < 0.5 ? 'left' : 'right';
  return pick(rand, ['center', 'left', 'right']);
}
// Deux attaques ensemble : la seconde est légère, différente, et jamais rayon + rayon ni rayon + traits.
const pairOk = (a, b) => a !== b && PATTERNS[b].light && !PATTERNS[a].alone && !PATTERNS[b].alone && !((PATTERNS[a].beam || PATTERNS[a].lines) && (PATTERNS[b].beam || PATTERNS[b].lines));

export function genScript(n, rand, { elite = false, d = difficulty(n, elite), picks = pickPatterns(n, rand, { elite, d }) } = {}) {
  const len = Math.max(picks.length, Math.round(L(INFINITE.steps, d)) + (elite ? 1 : 0));
  const comboOk = elite || n >= INFINITE.combo.from, comboChance = L(INFINITE.combo.chance, d) + (elite ? 0.1 : 0);
  let script = [];
  for (let attempt = 0; attempt < 12; attempt++) {
    const used = {}, order = shuffle(rand, picks);
    let prev = null;
    script = [];
    for (let i = 0; i < len; i++) {
      // Chaque attaque de l’œil passe une fois d’abord (on les voit toutes), puis le script les mélange.
      let name = order[i];
      if (!name) {
        const options = picks.filter(a => a !== prev && !(ONCE(a) && used[a]));
        name = options.length ? pick(rand, options) : picks.find(a => a !== prev) || picks[0];
      }
      used[name] = (used[name] || 0) + 1;
      const step = { at: spotFor(name, rand), do: [name] };
      if (comboOk && rand() < comboChance) {
        const second = picks.filter(b => pairOk(name, b));
        if (second.length) step.do.push(pick(rand, second));
      }
      script.push(step); prev = name;
    }
    // La boucle reprend au début : la dernière étape ne doit pas répéter la première.
    if (!(script.length > 1 && script[script.length - 1].do[0] === script[0].do[0])) break;
  }
  return script;
}

const LOOK = { tint: 1, rgb: null, color2: null, rgb2: null, duo: 0, red: 0, pulse: 0, irr: 0, slit: 0, glitch: 0, spin: 0, pupil: null, scale: 1, rain: 0.7, rainA: 0.12, fire: 0, aura: null, auraRgb: null, rainbow: 0 };
const COLORS = Object.keys(PALETTES).filter(c => c !== 'rainbow');
export function genLook(n, rand, { elite = false, ultra = false, prevColor = null, prevAura = null } = {}) {
  // Premier cycle : l’œil vert d’origine, puis vert à l’iris rouge, puis l’élite rouge en feu.
  if (n === 1) return { ...LOOK, color: 'green', tint: 0, rain: 1, rainA: 0 };
  // Phase 2 : l’œil vert « agacé » du déclenchement — veines gonflées et caractères qui virent au rouge un peu
  // partout (ctl.red) ; une balle sur deux est rouge.
  if (n === 2) return { ...LOOK, color: 'green', tint: 0, color2: 'red', rgb2: PALETTES.red.rgb, red: 0.75, irr: 0.85, rain: 1, rainA: 0.12 };
  // Phase 3 : le premier élite est simplement rouge — pas de design, mais la colère se voit : veines gonflées, pupille
  // en fente, il bat comme un cœur (pulse) et glitche par à-coups. Les flammes restent dans la liste des suivants.
  if (n === 3) return { ...LOOK, color: 'red', rgb: PALETTES.red.rgb, irr: 1, slit: 0.8, glitch: 0.08, scale: INFINITE.elite.scale, rain: 1.4, rainA: 0.18, pulse: 1 };
  if (elite) {
    const aura = pick(rand, INFINITE.auras.filter(a => a !== prevAura));
    const elite = { ...LOOK, irr: 0.25, slit: 0.65, scale: INFINITE.elite.scale, rain: 1.6, rainA: 0.2, fire: 1.3, aura };
    // L’œil rare : iris, design et pluie multicolores, plus grand.
    if (ultra) return { ...elite, color: 'rainbow', tint: 0, scale: BOSS.ultraScale, rain: 1.8, rainA: 0.25, fire: 1.5, rainbow: 1 };
    const color = pick(rand, COLORS.filter(c => c !== 'green' && c !== prevColor));
    // Flammes « classiques » (braises) pour le rouge et l’ambre ; ailleurs le design prend la couleur de l’œil.
    return { ...elite, color, rgb: PALETTES[color].rgb, auraRgb: aura === 'fire' && (color === 'red' || color === 'amber') ? null : PALETTES[color].rgb };
  }
  const color = pick(rand, COLORS.filter(c => c !== 'green' && c !== prevColor));
  const look = { ...LOOK, color, rgb: PALETTES[color].rgb };
  if (rand() < INFINITE.duo) { look.color2 = pick(rand, COLORS.filter(c => c !== color)); look.rgb2 = PALETTES[look.color2].rgb; look.duo = 1; }
  look.irr = r2(rand() * 0.85);
  if (rand() < 0.35) look.slit = r2(0.3 + 0.5 * rand());
  if (rand() < 0.25) look.glitch = r2(0.06 + 0.12 * rand());
  if (rand() < 0.2) look.spin = r2((rand() < 0.5 ? -1 : 1) * (0.25 + 0.3 * rand()));
  if (rand() < 0.3) look.pupil = r2(0.2 + 0.4 * rand());
  look.scale = r2(0.9 + 0.2 * rand());
  look.rain = r2(0.5 + 1.1 * rand());
  look.rainA = r2(0.06 + 0.12 * rand());
  return look;
}

// Arrivée de l’œil n : fausse fin après les phases 2, 4, 8…, sinon (élite) fausse mort une fois sur deux, sinon une
// entrée tirée au hasard (pas deux fois la même d’affilée).
function entryFor(n, rand, { elite, prevEntry }) {
  if (n === 1) return 'intro';
  if (n <= INFINITE.cycle) return 'roar';   // premier cycle : transitions scriptées (il s’énerve, puis devient rouge)
  if (fakeEndAfter(n - 1)) return 'fakeEnd';
  if (elite && rand() < INFINITE.eliteRebirth) return 'rebirth';
  return pick(rand, INFINITE.entries.filter(e => e !== prevEntry));
}

export function genPhase(n, rand, { elite = isElite(n), ultra = false, prevColor = null, prevAura = null, prevEntry = null } = {}) {
  elite ||= ultra;
  const d = Math.min(1, difficulty(n, elite) + (ultra ? 0.05 : 0)), I = INFINITE;
  const cfg = {
    speed: r3(L(I.speed, d)), tele: r2(L(I.tele, d)), density: r3(L(I.density, d)),
    pause: Math.round(L(I.pause, d)), maxBullets: Math.round(L(I.maxBullets, d)),
    move: { rate: r2(L(I.move.rate, d)), teleportFrom: n === 1 ? Infinity : r2(L(I.move.teleportFrom, d)), sway: r2(L(I.move.sway, d)) },
    blinkEvery: elite || d >= I.blinkFrom ? I.blinkEvery : null,
  };
  const mods = { lanes: elite || d >= 0.5 ? 5 : 4, arms: elite || d >= 0.5 ? 4 : 3, gridFinal: elite || d >= 0.75, gridUltra: ultra };
  const name = `${pick(rand, EYE_NAMES)}.${Math.floor(rand() * 256).toString(16).padStart(2, '0')}`;
  const look = genLook(n, rand, { elite, ultra, prevColor, prevAura });
  const picks = pickPatterns(n, rand, { elite, d });
  const script = genScript(n, rand, { elite, d, picks });
  const entry = entryFor(n, rand, { elite, prevEntry });
  return { n, elite, ultra, d: r2(d), hp: hpFor(n, elite, ultra), name, cfg, mods, picks, script, look, entry };
}

// Une partie : suite de phases tirées de la graine. next() donne la phase suivante.
export function createRun(seed = newSeed()) {
  let n = 0, prevColor = null, prevAura = null, prevEntry = null;
  return {
    seed,
    get n() { return n; },
    next() {
      n++;
      const rand = rng(mix(seed, n)), elite = isElite(n);
      const ultra = elite && n >= INFINITE.elite.rareFrom && rand() < INFINITE.elite.rare;
      const p = genPhase(n, rand, { elite, ultra, prevColor, prevAura, prevEntry });
      prevColor = p.look.color; if (p.look.aura) prevAura = p.look.aura; prevEntry = p.entry;
      return p;
    },
  };
}
