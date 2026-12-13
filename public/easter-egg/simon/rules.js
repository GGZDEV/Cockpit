// CO-112 : règles pures de « HYPNOSE » (arcade cachée, « ./hypnose ») — Simon contre l’œil : il regarde des zones autour
// de lui, qui s’illuminent et chantent ; on répète. Chaque manche ajoute un élément, la lecture accélère, et l’œil triche
// (fausse piste, inversion, miroir, silence). 4 zones, puis 6 (diagonales du haut), puis 8. Aucun DOM : tout est testable.

export const SIMON = {
  lives: 3, firstLength: 2,
  sixFrom: 7, eightFrom: 13,                 // manche où arrivent 6 puis 8 zones
  stepMs: [640, 250],                        // durée d’un élément à la lecture (manche 1 → plafond)
  timeoutMs: [5000, 2400],                   // délai max entre deux réponses
  trick: { from: 3, chance: [0.3, 0.7] },
  score: { element: 50, speed: 50, fastMs: 300, slowMs: 1500, perfect: 100, trick: 250, multEvery: 6, maxMult: 8 },
};

// Zones : direction (angle en degrés, 0 = droite, 90 = haut) ; mêmes rangs pour les notes.
export const ZONES = [
  { id: 'up', a: 90 }, { id: 'right', a: 0 }, { id: 'down', a: 270 }, { id: 'left', a: 180 },
  { id: 'ul', a: 135 }, { id: 'ur', a: 45 }, { id: 'dl', a: 225 }, { id: 'dr', a: 315 },
];
// Touches physiques (e.code) : flèches, WASD (ZQSD en AZERTY) + QE ZC pour les diagonales, pavé numérique et chiffres.
export const KEYS = {
  up: ['ArrowUp', 'KeyW', 'Numpad8', 'Digit8'], right: ['ArrowRight', 'KeyD', 'Numpad6', 'Digit6'],
  down: ['ArrowDown', 'KeyS', 'Numpad2', 'Digit2'], left: ['ArrowLeft', 'KeyA', 'Numpad4', 'Digit4'],
  ul: ['KeyQ', 'Numpad7', 'Digit7'], ur: ['KeyE', 'Numpad9', 'Digit9'], dl: ['KeyZ', 'Numpad1', 'Digit1'], dr: ['KeyC', 'Numpad3', 'Digit3'],
};
export const zoneForCode = code => Object.keys(KEYS).find(id => KEYS[id].includes(code)) || null;
export const MIRROR = { left: 'right', right: 'left', ul: 'ur', ur: 'ul', dl: 'dr', dr: 'dl', up: 'up', down: 'down' };
export const mirrorZone = id => MIRROR[id] || id;

// Gammes (demi-tons au-dessus de la tonique, une par zone).
export const SCALES = {
  majeure: [0, 2, 4, 5, 7, 9, 11, 12], pentatonique: [0, 2, 4, 7, 9, 12, 14, 16],
  mineure: [0, 2, 3, 5, 7, 8, 10, 12], chromatique: [0, 1, 2, 3, 4, 5, 6, 7],
};
// Les notes montent dans le sens des aiguilles d’une montre depuis le haut : l’oreille suit le regard.
const NOTE_ORDER = ['up', 'ur', 'right', 'dr', 'down', 'dl', 'left', 'ul'];
export const noteFreq = (id, scale = 'majeure', root = 261.63) => root * 2 ** ((SCALES[scale] || SCALES.majeure)[NOTE_ORDER.indexOf(id)] / 12);

export const curve = round => 1 - Math.exp(-(round - 1) / 8);
const between = ([a, b], k) => a + (b - a) * k;
export const zoneCount = round => (round >= SIMON.eightFrom ? 8 : round >= SIMON.sixFrom ? 6 : 4);
export const zonesFor = round => ZONES.slice(0, zoneCount(round)).map(z => z.id);
export const stepMs = round => Math.round(between(SIMON.stepMs, curve(round)));
export const inputTimeout = round => Math.round(between(SIMON.timeoutMs, curve(round)));
export const seqLength = round => SIMON.firstLength + round - 1;

// Nouvel élément : une zone active au hasard, jamais trois fois de suite la même.
export function nextZone(round, seq, rand = Math.random) {
  const zones = zonesFor(round), n = seq.length;
  const banned = n >= 2 && seq[n - 1] === seq[n - 2] ? seq[n - 1] : null;
  const pool = zones.filter(z => z !== banned);
  return pool[Math.floor(rand() * pool.length)];
}

// Triche de l’œil pour une manche (ou null) : jamais deux fois la même de suite ; chacune a sa manche d’apparition.
export const TRICKS = { decoy: { from: 3, label: 'FAUSSE PISTE', hint: 'la zone rouge n’en fait pas partie' }, reverse: { from: 4, label: 'INVERSION', hint: 'répète à l’envers' }, mirror: { from: 5, label: 'MIROIR', hint: 'gauche ↔ droite' }, silence: { from: 6, label: 'SILENCE', hint: 'une note sans lumière : écoute' } };
export function trickFor(round, rand = Math.random, last = null) {
  if (round < SIMON.trick.from || rand() >= between(SIMON.trick.chance, curve(round))) return null;
  const pool = Object.keys(TRICKS).filter(t => round >= TRICKS[t].from && t !== last);
  return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
}
// Ce que le joueur doit taper.
export function expected(seq, trick) {
  if (trick === 'reverse') return [...seq].reverse();
  if (trick === 'mirror') return seq.map(mirrorZone);
  return [...seq];
}
// Lecture par l’œil : [{ zone, light, decoy }] — fausse piste insérée (zone rouge, hors séquence), silence sur un élément.
export function playback(seq, trick, round, rand = Math.random) {
  const steps = seq.map(zone => ({ zone, light: true, decoy: false }));
  if (trick === 'decoy') { const zones = zonesFor(round); steps.splice(1 + Math.floor(rand() * seq.length), 0, { zone: zones[Math.floor(rand() * zones.length)], light: true, decoy: true }); }
  if (trick === 'silence') steps[Math.floor(rand() * steps.length)].light = false;
  return steps;
}
// Réponse : 'ok', 'done' (séquence complète) ou 'wrong'.
export function check(exp, idx, zone) {
  if (exp[idx] !== zone) return 'wrong';
  return idx + 1 >= exp.length ? 'done' : 'ok';
}

// ——— Score ———
export const multFor = streak => Math.min(SIMON.score.maxMult, 1 + Math.floor(streak / SIMON.score.multEvery));
export function speedBonus(ms) {
  const { speed, fastMs, slowMs } = SIMON.score;
  return Math.round(speed * Math.min(1, Math.max(0, (slowMs - ms) / (slowMs - fastMs))));
}
export const elementPoints = (reactionMs, streak) => (SIMON.score.element + speedBonus(reactionMs)) * multFor(streak);
export const roundBonus = (round, perfect, trick) => (perfect ? SIMON.score.perfect * round : 0) + (trick ? SIMON.score.trick : 0);
