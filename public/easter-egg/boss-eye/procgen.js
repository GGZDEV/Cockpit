// CO-106 : « Infinite Eye Boss » — génération procédurale des phases, pure et déterministe (même graine, même partie).
// Une phase : { n, elite, ultra, hp, name, cfg, mods, script, look }. ultra : forme ultime (CO-105), un élite plus rare.
//   cfg : vitesse, télégraphie, densité, pause entre attaques, plafond de balles, déplacements, clignements ;
//   mods : variantes des attaques (couloirs de pluie, bras de spirale, quadrillage serré) ;
//   script : étapes { at, do } jouées en boucle le temps de la phase (on l’apprend pendant qu’on se bat) ;
//   look : l’œil lui-même (couleur, veines, fente, glitch, rotation, taille, pluie, flammes de l’élite).
// Règles d’équité : quadrillage toujours seul, jamais deux rayons ensemble, deux attaques simultanées au plus,
// pas deux fois la même attaque d’affilée, un seul quadrillage et un seul lâcher de mini-yeux par script.
import { BOSS, INFINITE, PALETTES, EYE_NAMES } from './bossConfig.js';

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
function weighted(rand, names) {
  const total = names.reduce((s, n) => s + INFINITE.weight[n], 0);
  let x = rand() * total;
  for (const n of names) { x -= INFINITE.weight[n]; if (x < 0) return n; }
  return names[names.length - 1];
}

// Difficulté de 0 (phase 1) vers 1 (plafond) ; un élite est un cran au-dessus.
export const difficulty = (n, elite = false) => Math.min(1, 1 - Math.exp(-(n - 1) / INFINITE.curve) + (elite ? 0.15 : 0));
export const hpFor = (n, elite = false, ultra = false) => Math.round(INFINITE.hp * Math.min(INFINITE.hpCap, 1 + INFINITE.grow * (n - 1)) * (elite ? INFINITE.eliteHp : 1) * (ultra ? BOSS.ultraHp : 1) / 10) * 10;
export const unlockedAt = n => Object.keys(INFINITE.unlock).filter(a => INFINITE.unlock[a] <= n);

export const SOLO = ['grid'];
export const BEAMS = ['laser', 'sweep'];
const ALONE = ['grid', 'minis', 'wall'];   // jamais accompagnées d’une deuxième attaque

// Où l’œil se place pour une attaque.
function spotFor(name, rand) {
  if (name === 'laser') return 'player';
  if (name === 'grid' || name === 'minis' || name === 'spiral') return 'center';
  if (name === 'tears') return rand() < 0.5 ? 'left' : 'right';
  return pick(rand, ['center', 'left', 'right']);
}

export function genScript(n, rand, { elite = false, d = difficulty(n, elite) } = {}) {
  const pool = unlockedAt(elite ? Math.max(n, 6) : n);
  const len = Math.round(L(INFINITE.steps, d)) + (elite ? 1 : 0);
  const comboOk = elite || n >= INFINITE.combo.from, comboChance = L(INFINITE.combo.chance, d) + (elite ? 0.1 : 0);
  const seconds = ['shards', 'tears', ...(d >= 0.6 ? ['rain'] : [])].filter(a => pool.includes(a));
  const want = Math.min(3, pool.length);
  let script = [];
  // Variété minimale (trois attaques différentes au moins) : on retire quelques fois, toujours avec la même graine.
  for (let attempt = 0; attempt < 8; attempt++) {
    const used = { grid: 0, minis: 0 };
    let prev = null;
    script = [];
    for (let i = 0; i < len; i++) {
      let name;
      if (elite && i === 0) name = 'grid';   // l’élite ouvre sur son quadrillage, comme l’ancienne forme finale
      else {
        const options = pool.filter(a => a !== prev && !(a in used && used[a] >= 1));
        name = weighted(rand, options.length ? options : pool.filter(a => a !== prev));
      }
      if (name in used) used[name]++;
      const step = { at: spotFor(name, rand), do: [name] };
      if (comboOk && !ALONE.includes(name) && rand() < comboChance) {
        const second = seconds.filter(a => a !== name && !(BEAMS.includes(a) && BEAMS.includes(name)));
        if (second.length) step.do.push(pick(rand, second));
      }
      script.push(step); prev = name;
    }
    // La boucle reprend au début : la dernière étape ne doit pas répéter la première.
    if (script.length > 1 && script[script.length - 1].do[0] === script[0].do[0]) continue;
    if (new Set(script.map(s => s.do[0])).size >= want) break;
  }
  return script;
}

export function genLook(n, rand, { elite = false, ultra = false, prevColor = null } = {}) {
  if (n === 1 && !elite) return { color: 'green', tint: 0, rgb: null, irr: 0, slit: 0, glitch: 0, spin: 0, pupil: null, scale: 1, rain: 1, rainA: 0, fire: 0, rainbow: 0 };
  // Forme ultime (CO-105) : flammes, iris et pluie multicolores ; les tirs défilent dans l’arc-en-ciel.
  if (ultra) return { color: 'rainbow', tint: 0, rgb: null, irr: 0.25, slit: 0.65, glitch: 0, spin: 0, pupil: null, scale: BOSS.ultraScale, rain: 1.8, rainA: 0.25, fire: 1.5, rainbow: 1 };
  if (elite) {
    const color = pick(rand, ['red', 'amber'].filter(c => c !== prevColor));
    return { color, tint: 1, rgb: PALETTES[color].rgb, irr: 0.25, slit: 0.65, glitch: 0, spin: 0, pupil: null, scale: INFINITE.elite.scale, rain: 1.6, rainA: 0.2, fire: 1.3, rainbow: 0 };
  }
  // La phase 2 est toujours l’œil rouge d’origine ; ensuite, une couleur différente de la précédente.
  const color = n === 2 ? 'red' : pick(rand, Object.keys(PALETTES).filter(c => c !== 'green' && c !== 'rainbow' && c !== prevColor));
  const look = { color, tint: 1, rgb: PALETTES[color].rgb, irr: 0, slit: 0, glitch: 0, spin: 0, pupil: null, scale: 1, rain: 0.7, rainA: 0.12, fire: 0, rainbow: 0 };
  if (n === 2) return { ...look, irr: 0.85 };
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

export function genPhase(n, rand, { elite = false, ultra = false, prevColor = null } = {}) {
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
  const look = genLook(n, rand, { elite, ultra, prevColor });
  const script = genScript(n, rand, { elite, d });
  return { n, elite, ultra, d: r2(d), hp: hpFor(n, elite, ultra), name, cfg, mods, script, look };
}

function isElite(n, lastElite, rand) {
  const E = INFINITE.elite;
  if (n < E.first) return false;
  const gap = lastElite ? n - lastElite : n - E.first + E.min;
  if (gap < E.min) return false;
  if (gap >= E.max) return true;
  return rand() < E.chance;
}

// Une partie : suite de phases tirées de la graine. next() donne la phase suivante.
export function createRun(seed = newSeed()) {
  let n = 0, lastElite = 0, elites = 0, prevColor = null;
  return {
    seed,
    get n() { return n; },
    next() {
      n++;
      const rand = rng(mix(seed, n)), elite = isElite(n, lastElite, rand);
      if (elite) { lastElite = n; elites++; }
      const ultra = elite && elites % INFINITE.elite.ultraEvery === 0;   // un élite sur ultraEvery : forme ultime
      const p = genPhase(n, rand, { elite, ultra, prevColor });
      prevColor = p.look.color;
      return p;
    },
  };
}
