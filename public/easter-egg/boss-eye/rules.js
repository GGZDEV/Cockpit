// CO-100 : règles pures du « Boss Eye » — zones de l’œil, dégâts, phases, machine à états, rang, HUD.
import { BOSS, RANKS } from './bossConfig.js';

// Zone touchée par un tir montant à l’abscisse px (unités de l’œil, comme le shader : demi-largeur 1).
// La pupille et l’iris sont des disques centrés sur gaze × (0,42 ; 0,2), de rayon 0,4 (iris) et
// mix(0,24 ; 0,68 ; pupil) × 0,4 (pupille). Paupière fermée (clignement) : tout est absorbé.
export function zoneAt(px, { gaze = [0, 0], pupil = 0.4, open = 1, closure = 0 } = {}) {
  if (Math.abs(px) > 1.02) return 'miss';
  if (closure > 0.5 || open < 0.3) return 'lid';
  const dx = Math.abs(px - gaze[0] * 0.42), pr = (0.24 + 0.44 * pupil) * 0.4;
  if (dx < pr) return 'pupil';
  if (dx < 0.4) return 'iris';
  return 'sclera';
}

export const ZONE_MUL = { pupil: 2, iris: 1, sclera: 0, lid: 0, miss: 0 };
export function damageFor(zone, { base = BOSS.shotDamage, critMul = BOSS.critMul, invulnerable = false } = {}) {
  if (invulnerable) return 0;
  return zone === 'pupil' ? base * critMul : base * (ZONE_MUL[zone] ?? 0);
}

// Phase (1, 2, 3) pour des PV donnés, limitée aux phases disponibles.
export function phaseFor(hp, { phases = BOSS.phases, enabled = BOSS.enabledPhases } = {}) {
  const list = phases.slice(0, Math.max(1, enabled));
  for (const p of list) if (hp > p.until) return p.id;
  return list[list.length - 1].id;
}

// Machine à états : idle → arming → intro → phase1 → transition2 → phase2 → phase3 → victory | defeat → outro → idle.
export const STATES = ['idle', 'arming', 'intro', 'phase1', 'transition2', 'phase2', 'phase3', 'victory', 'defeat', 'outro'];
const NEXT = {
  idle: ['arming', 'intro'], arming: ['idle', 'intro'], intro: ['phase1', 'outro'],
  phase1: ['transition2', 'victory', 'defeat', 'outro'], transition2: ['phase2', 'outro'],
  phase2: ['phase3', 'victory', 'defeat', 'outro'], phase3: ['victory', 'defeat', 'outro'],
  victory: ['outro'], defeat: ['intro', 'outro'], outro: ['idle'],
};
export const canGo = (from, to) => !!NEXT[from]?.includes(to);

// Après un impact : état suivant selon les PV (victoire à 0, transition quand on franchit un seuil actif).
export function afterHit(state, hp, opts = {}) {
  if (!/^phase\d$/.test(state)) return state;
  if (hp <= 0) return 'victory';
  const current = Number(state.slice(5)), next = phaseFor(hp, opts);
  if (next > current) return next === 2 ? 'transition2' : 'phase' + next;
  return state;
}

export function rankFor({ accuracy = 0, hitsTaken = 0 } = {}, ranks = RANKS) {
  for (const r of ranks) if (accuracy >= r.accuracy && hitsTaken <= r.hits) return r.rank;
  return ranks[ranks.length - 1].rank;
}

const two = n => String(Math.floor(n)).padStart(2, '0');
export const mmss = ms => `${two(Math.max(0, ms) / 60000)}:${two((Math.max(0, ms) / 1000) % 60)}`;

// `AGENT.EYE  [██████████████░░░░░░]  212/300` ; chip : PV affichés en retard (dégâts récents en ▓, qui fondent).
export function hpBar(hp, max = BOSS.hp, width = 20, chip = hp) {
  const cells = v => Math.max(0, Math.min(width, Math.round(width * v / max)));
  const full = cells(hp), lag = Math.max(full, cells(chip));
  return `AGENT.EYE  [${'█'.repeat(full)}${'▓'.repeat(lag - full)}${'░'.repeat(width - lag)}]  ${String(Math.max(0, Math.ceil(hp))).padStart(3, ' ')}/${max}`;
}
export const hearts = (lives, max = 3) => '♥'.repeat(Math.max(0, lives)) + '♡'.repeat(Math.max(0, max - lives));
const ready = ms => ms > 0 ? (ms / 1000).toFixed(1) + 's' : 'prêt';
export function hudFields({ lives, shield = 0, score, combo, shots, hits, phase, phases = 3, ms, dash = 0, missile = 0 }) {
  return [
    ['vies', hearts(lives)], ['bouclier', shield > 0 ? '◆'.repeat(shield) : '—'], ['score', String(score).padStart(6, '0')], ['combo', 'x' + combo],
    ['précision', `${shots ? Math.round(100 * hits / shots) : 0}%`], ['phase', `${phase}/${phases}`], ['temps', mmss(ms)],
    ['dash', ready(dash)], ['missile', ready(missile)],
  ];
}

// Prochaine position de l’œil (px CSS) : autour du centre (± range × largeur), dans la zone permise, assez loin
// de la position actuelle pour que le déplacement se voie. low < 1 : reste dans la partie haute de la zone.
export function pickSpot({ W, bounds, range = 0.3, from = null, low = 1, rand = Math.random, minDist = 0.12 }) {
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  let spot = [cl(W / 2, bounds.x0, bounds.x1), bounds.y0];
  for (let i = 0; i < 8; i++) {
    spot = [cl(W / 2 + (rand() * 2 - 1) * range * W, bounds.x0, bounds.x1), bounds.y0 + (bounds.y1 - bounds.y0) * cl(low, 0, 1) * rand()];
    if (!from || Math.hypot(spot[0] - from[0], spot[1] - from[1]) >= minDist * W) break;
  }
  return spot;
}
