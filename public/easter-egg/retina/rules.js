// CO-112 : règles pures de « RÉTINE » (arcade cachée, « ./retine ») — façon Missile Command : l’œil fait pleuvoir du
// code malveillant sur la rétine (six amas de cellules) ; on clique pour faire éclater des interceptions dont le souffle
// détruit le code. Un code détruit éclate à son tour : réactions en chaîne, multiplicateur. Aucun DOM : tout est testable.

export const RETINA = {
  cells: 6, silos: 3, ammo: 10,            // munitions par silo et par vague
  shot: { speed: 900 },                      // interception (px/s)
  blast: { r: 46, growMs: 260, holdMs: 220, shrinkMs: 320, chainR: 0.6 },   // chainR : rayon d’un éclat de code détruit
  code: { speed: [42, 115], perWave: 5, wave1: 10, split: { from: 3, chance: [0.12, 0.3], at: [0.25, 0.6] }, worm: { from: 4, chance: 0.18 }, bomb: { from: 6, chance: 0.12 } },
  burstMs: [1500, 600],                      // délai entre deux salves (de la vague 1 vers le plafond)
  score: { code: 25, split: 50, worm: 75, bomb: 120, eyeHit: 500, cell: 100, ammo: 5, chainStep: 1 },
  newCellEvery: 10000,
};

// Progression 0 → 1 de la difficulté (plafond doux).
export const curve = wave => 1 - Math.exp(-(wave - 1) / 7);
export const between = ([a, b], k) => a + (b - a) * k;
export const waveSize = wave => RETINA.code.wave1 + RETINA.code.perWave * (wave - 1);
export const codeSpeed = (wave, rand = Math.random) => between(RETINA.code.speed, curve(wave)) * (0.85 + 0.3 * rand());
export const burstDelay = wave => between(RETINA.burstMs, curve(wave));

// Genre d’un code selon la vague : 'code' (droit), 'split' (se divise), 'worm' (zigzague), 'bomb' (lourd, lent, gros souffle).
export function codeKind(wave, rand = Math.random) {
  const { split, worm, bomb } = RETINA.code;
  const r = rand();
  if (wave >= bomb.from && r < bomb.chance) return 'bomb';
  if (wave >= worm.from && r < bomb.chance + worm.chance) return 'worm';
  if (wave >= split.from && r < bomb.chance + worm.chance + between(split.chance, curve(wave))) return 'split';
  return 'code';
}

// Rayon d’une explosion à l’âge t (ms) : croît, tient, rétrécit ; 0 une fois finie.
export function blastRadius(t, r = RETINA.blast.r, { growMs, holdMs, shrinkMs } = RETINA.blast) {
  if (t < 0) return 0;
  if (t < growMs) return r * (1 - (1 - t / growMs) ** 2);
  if (t < growMs + holdMs) return r;
  const k = (t - growMs - holdMs) / shrinkMs;
  return k >= 1 ? 0 : r * (1 - k);
}
export const blastDone = (t, b = RETINA.blast) => t >= b.growMs + b.holdMs + b.shrinkMs;

// Vitesse d’un projectile de (x0, y0) vers (x1, y1) à `speed` px/s : { vx, vy, ms } (ms : durée du trajet).
export function aim(x0, y0, x1, y1, speed) {
  const d = Math.hypot(x1 - x0, y1 - y0) || 1;
  return { vx: (x1 - x0) / d * speed, vy: (y1 - y0) / d * speed, ms: d / speed * 1000 };
}

// Silo le plus proche de la cible qui a encore des munitions (index, ou -1).
export function pickSilo(silos, x) {
  let best = -1, bd = Infinity;
  silos.forEach((s, i) => { if (s.ammo > 0 && s.alive !== false) { const d = Math.abs(s.x - x); if (d < bd) { bd = d; best = i; } } });
  return best;
}

// Cible d’un code : une cellule vivante (ou un silo, une fois sur quatre), au hasard.
export function pickTarget(cells, silos, rand = Math.random) {
  const alive = cells.filter(c => c.alive);
  const pool = rand() < 0.25 ? silos.filter(s => s.alive !== false) : alive;
  const list = pool.length ? pool : alive.length ? alive : silos;
  return list[Math.floor(rand() * list.length)] || null;
}

// Points d’un code détruit : selon son genre, multipliés par le rang dans la réaction en chaîne (1, 2, 3…).
export const codePoints = (kind, chain = 1) => (RETINA.score[kind] ?? RETINA.score.code) * Math.max(1, chain);
// Bonus de fin de vague : cellules intactes et munitions restantes, × numéro de vague (plafonné à ×5).
export const waveBonus = (wave, cellsAlive, ammoLeft) => (cellsAlive * RETINA.score.cell + ammoLeft * RETINA.score.ammo) * Math.min(5, wave);
// Nouvelles cellules gagnées en passant de `before` à `after` points.
export const cellsEarned = (before, after, every = RETINA.newCellEvery) => Math.floor(after / every) - Math.floor(before / every);
