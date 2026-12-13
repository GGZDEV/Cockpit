// CO-112 : règles pures de « CORPS.FLOTTANTS » (arcade cachée, « ./flottants ») — Asteroids dans un globe oculaire :
// l’arène est un disque centré sur le grand œil (sortir par un bord fait revenir au point opposé), sa pupille est un trou
// noir qui attire tout. Les corps flottants se divisent (gros → moyens → petits) ; le score dépend de la taille du corps
// et d’un multiplicateur de précision (série de tirs au but, une balle perdue le divise par deux). Aucun DOM.

export const FLOAT = {
  lives: 3, extraEvery: 10000,
  ship: { turn: 4.4, thrust: 270, drag: 0.5, max: 330, r: 8, respawnMs: 1500, safeMs: 2400 },     // turn : rad/s ; thrust : px/s²
  shot: { speed: 540, lifeMs: 820, cooldownMs: 160, max: 7, spread: 0.2 },
  body: { r: [0, 9, 16, 26], pts: [0, 100, 50, 20], speed: [[0, 0], [55, 100], [38, 72], [22, 48]], pushMs: 1600, horizon: 2.2 },   // pushMs : un éclat projeté peut être avalé ; horizon : × rayon de pupille   // par taille 1..3
  hunter: { from: 3, accel: 70, max: 105 },
  shooter: { from: 4, everyMs: [3600, 2200], speed: 190 },
  gravity: { k: 0.08, near: 0.12, ship: 1, shot: 0.55, body: 0.2, drop: 0.7 },    // a = k·R·(R/2 ÷ d)² ; d ≥ near·R
  hyper: { blackMs: 300, cooldownMs: 1100, reach: 0.86 },
  drops: { chance: 0.14, kinds: ['tear', 'triple', 'slow'], ms: { triple: 9000, slow: 7000 }, slowK: 0.4, lifeMs: 9000 },
  score: { swallow: 150, wave: 400 },
  mult: { per: 3, max: 8 },
  autoCone: 0.24,                                                                 // tir auto (tactile) : demi-angle du cône
};

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const circleHit = (ax, ay, ar, bx, by, br) => (ax - bx) ** 2 + (ay - by) ** 2 <= (ar + br) ** 2;

// Attraction du trou noir (pupille en px, rayon de l’arène R) sur un objet en (x, y), × `mass` : { ax, ay }.
export function gravity(x, y, px, py, R, mass = 1, { k, near } = FLOAT.gravity) {
  const dx = px - x, dy = py - y, d = Math.hypot(dx, dy) || 1, e = Math.max(d, near * R);
  const a = k * R * (R / 2 / e) ** 2 * mass;
  return { ax: dx / d * a, ay: dy / d * a };
}

// Bord du disque : un objet sorti en θ revient en θ+π (point opposé), un peu à l’intérieur ; null s’il est dedans.
export function wrapDisc(x, y, cx, cy, R) {
  const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
  if (d <= R) return null;
  const k = (R - 1) / d;
  return { x: cx - dx * k, y: cy - dy * k };
}

// Division d’un corps touché : deux éclats de taille − 1, écartés de part et d’autre de la vitesse, plus rapides.
export function splitVel(vx, vy, rand = Math.random) {
  const sp = Math.max(30, Math.hypot(vx, vy)) * (1.15 + 0.35 * rand()), a = Math.atan2(vy, vx), d = 0.35 + 0.5 * rand();
  return [a - d, a + d].map(t => ({ vx: Math.cos(t) * sp, vy: Math.sin(t) * sp }));
}

// Composition d’une vague : gros corps, chasseurs, filaments tireurs, vitesse.
export function waveSpec(wave) {
  const big = Math.min(9, 2 + wave);
  const hunters = wave >= FLOAT.hunter.from ? Math.min(4, Math.floor((wave - 1) / 2)) : 0;
  const shooters = wave >= FLOAT.shooter.from ? Math.min(3, Math.floor((wave - 2) / 2)) : 0;
  return { big, hunters, shooters, speed: Math.min(1.7, 1 + 0.07 * (wave - 1)) };
}
export const shooterDelay = wave => { const [a, b] = FLOAT.shooter.everyMs; return b + (a - b) * Math.exp(-(wave - FLOAT.shooter.from) / 4); };

// Précision : un tir au but allonge la série, une balle perdue la divise par deux. Multiplicateur : 1 + série / 3.
export const streakAfter = (streak, hit) => hit ? streak + 1 : Math.floor(streak / 2);
export const multFor = streak => Math.min(FLOAT.mult.max, 1 + Math.floor(streak / FLOAT.mult.per));
export const bodyPoints = (size, mult = 1) => (FLOAT.body.pts[size] || 0) * mult;
export const swallowPoints = (size, mult = 1) => ((FLOAT.body.pts[size] || 0) + FLOAT.score.swallow) * mult;
export const waveBonus = (wave, mult = 1) => FLOAT.score.wave * Math.min(10, wave) * Math.min(4, mult);
export const livesEarned = (before, after, every = FLOAT.extraEvery) => Math.floor(after / every) - Math.floor(before / every);

// Bonus lâché par un corps détruit (jamais par les petits) : 'tear' (bouclier), 'triple', 'slow', ou null.
export function pickDrop(size, rand = Math.random) {
  if (size < 2 || rand() >= FLOAT.drops.chance) return null;
  const k = FLOAT.drops.kinds;
  return k[Math.min(k.length - 1, Math.floor(rand() * k.length))];
}

// Hyperespace (clignement) : point uniforme dans le disque — y compris près de la pupille (c’est le risque).
export function hyperSpot(cx, cy, R, rand = Math.random) {
  const r = Math.sqrt(rand()) * R * FLOAT.hyper.reach, a = rand() * Math.PI * 2;
  return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
}

// Point d’apparition d’un corps : sur le bord, loin du vaisseau (côté opposé ± 90°).
export function edgeSpawn(cx, cy, R, sx, sy, rand = Math.random) {
  const away = Math.atan2(cy - sy, cx - sx), a = away + (rand() - 0.5) * Math.PI;
  return { x: cx + Math.cos(a) * R * 0.92, y: cy + Math.sin(a) * R * 0.92, a };
}

// Tir auto (tactile) : une cible dans le cône devant le vaisseau, à portée ?
export function inCone(sx, sy, angle, tx, ty, range, cone = FLOAT.autoCone) {
  const dx = tx - sx, dy = ty - sy, d = Math.hypot(dx, dy);
  if (d > range) return false;
  const diff = Math.atan2(Math.sin(Math.atan2(dy, dx) - angle), Math.cos(Math.atan2(dy, dx) - angle));
  return Math.abs(diff) <= cone + Math.atan2(12, d || 1);
}

// Rotation la plus courte de `from` vers `to`, limitée à `max` (rad).
export function turnToward(from, to, max) {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + clamp(d, -max, max);
}
