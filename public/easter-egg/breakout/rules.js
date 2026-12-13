// CO-110 : règles pures du casse-briques caché (« ./breakout » dans le terminal de la vue vocale) — niveaux,
// rebonds, score, bonus, record. Aucun DOM : tout est testable. Le jeu (game.js) reprend la base du « Boss Eye ».
import { best as readBest, saveBest as writeBest } from '../boss-eye/trigger.js';

export const BREAKOUT = {
  lives: 3,
  ball: { speed: 330, perLevel: 22, max: 600, r: 4, minVy: 0.35 },   // px CSS/s ; minVy : part minimale de vitesse verticale
  paddle: { chars: 9, wide: 15, speed: 760, angle: 62, stunMs: 900 },  // angle : déviation max (°) au bord de la raquette
  brick: { chars: 4, h: 14, minCols: 8, maxCols: 18, rows: 6 },
  eye: { hp: 6, perLevel: 3, hitCooldownMs: 280, blinkMs: [4200, 7000] },
  // Larmes de l’œil (dès le niveau 2) : elles assomment la raquette.
  tears: { from: 2, everyMs: [5200, 2600], speed: 170, perLevel: 12 },
  drops: { chance: 0.14, fall: 110, wideMs: 12000, slowMs: 8000, slowMul: 0.7, fireMs: 6000 },
  score: { brick: 10, combo: 5, eye: 50, crit: 2, clear: 500, life: 1000 },
};

// Couleurs des yeux, niveau après niveau (palettes du Boss Eye) ; le premier est l’œil vert d’origine.
export const LEVEL_COLORS = ['green', 'cyan', 'amber', 'magenta', 'red', 'violet', 'gold', 'teal', 'blue', 'rose', 'lime', 'ice'];
export const colorFor = level => LEVEL_COLORS[(level - 1) % LEVEL_COLORS.length];

// Bonus : W raquette large, M multi-balle, S ralenti, F balle de feu (traverse les briques), + vie (rare).
export const DROPS = [
  { kind: 'W', weight: 5 }, { kind: 'M', weight: 4 }, { kind: 'S', weight: 3 }, { kind: 'F', weight: 2 }, { kind: '+', weight: 1 },
];
export function pickDrop(rand = Math.random) {
  const total = DROPS.reduce((s, d) => s + d.weight, 0);
  let r = rand() * total;
  for (const d of DROPS) { r -= d.weight; if (r < 0) return d.kind; }
  return DROPS[0].kind;
}

// Générateur pseudo-aléatoire reproductible (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const STEEL = 9;   // brique incassable
// Motifs : vrai = brique à cet endroit (c colonne, r rangée, cols × rows).
const SHAPES = [
  (c, r) => true,                                                                  // mur plein
  (c, r) => (c + r) % 2 === 0,                                                      // damier
  (c, r, cols, rows) => Math.abs(c - (cols - 1) / 2) <= (rows - r) * cols / (2 * rows) + 0.5, // pyramide inversée
  (c, r, cols) => c % 3 !== 1,                                                      // colonnes
  (c, r, cols, rows) => { const dx = Math.abs(c - (cols - 1) / 2) / (cols / 2), dy = Math.abs(r - (rows - 1) / 2) / (rows / 2); return dx + dy <= 1.05; }, // losange
  (c, r, cols, rows) => r === 0 || r === rows - 1 || c === 0 || c === cols - 1 || (r === Math.floor(rows / 2) && c % 2 === 0), // cadre
  (c, r) => r % 2 === 0 || c % 4 === 0,                                             // grille
];
export const SHAPE_COUNT = SHAPES.length;

// Briques d’un niveau : { c, r, hp } (hp 1 à 3, STEEL incassable). Le niveau 1 est un mur plein facile ; ensuite les
// motifs se suivent (au hasard à partir du 8e), les briques durcissent et quelques briques d’acier apparaissent
// (niveau 3 et plus, jamais plus d’un tiers d’une rangée ni sur la rangée du bas : la balle peut toujours passer).
export function levelLayout(level, cols, rows = BREAKOUT.brick.rows, rand = Math.random) {
  const shape = level <= SHAPES.length ? SHAPES[level - 1] : SHAPES[Math.floor(rand() * SHAPES.length)];
  const bricks = [], maxHp = Math.min(3, 1 + Math.floor(level / 2));
  for (let r = 0; r < rows; r++) {
    let steel = 0;
    for (let c = 0; c < cols; c++) {
      if (!shape(c, r, cols, rows)) continue;
      // Plus solides en haut (près de l’œil) et avec le niveau.
      let hp = level === 1 ? (r < 2 ? 2 : 1) : 1 + Math.floor((rows - 1 - r) * maxHp / rows);
      if (level >= 3 && r < rows - 1 && steel + 1 <= cols / 3 && rand() < Math.min(0.12, 0.03 * (level - 2))) { hp = STEEL; steel++; }
      bricks.push({ c, r, hp });
    }
  }
  if (!bricks.some(b => b.hp !== STEEL)) bricks.push({ c: Math.floor(cols / 2), r: rows - 1, hp: 1 });
  return bricks;
}
export const breakable = bricks => bricks.filter(b => b.hp > 0 && b.hp !== STEEL).length;

// Vitesse de la balle à un niveau donné (ralenti compris).
export const ballSpeed = (level, slow = false) => Math.min(BREAKOUT.ball.max, BREAKOUT.ball.speed + BREAKOUT.ball.perLevel * (level - 1)) * (slow ? BREAKOUT.drops.slowMul : 1);
export const eyeHp = level => BREAKOUT.eye.hp + BREAKOUT.eye.perLevel * (level - 1);
// Délai entre deux larmes (ms) : de everyMs[0] au niveau 2 vers everyMs[1], plafonné.
export function tearDelay(level) {
  const { from, everyMs: [a, b] } = BREAKOUT.tears;
  if (level < from) return Infinity;
  const k = 1 - Math.exp(-(level - from) / 4);
  return a + (b - a) * k;
}

// Rebond sur la raquette : offset ∈ [−1, 1] (centre → bord) ; la balle repart vers le haut, plus inclinée au bord.
export function paddleBounce(offset, speed, maxAngle = BREAKOUT.paddle.angle) {
  const o = Math.max(-1, Math.min(1, offset)), a = o * maxAngle * Math.PI / 180;
  return { vx: Math.sin(a) * speed, vy: -Math.cos(a) * speed };
}
// Évite les balles presque horizontales (allers-retours sans fin) en gardant la vitesse.
export function keepAngle(vx, vy, minVy = BREAKOUT.ball.minVy) {
  const s = Math.hypot(vx, vy) || 1, min = minVy * s;
  if (Math.abs(vy) >= min) return { vx, vy };
  const ny = (vy < 0 ? -1 : 1) * min, nx = Math.sign(vx || 1) * Math.sqrt(s * s - ny * ny);
  return { vx: nx, vy: ny };
}

// Balle (x, y, rayon r) contre un rectangle : null si pas de contact, sinon l’axe du rebond ('x' ou 'y') selon la
// plus petite pénétration, et la direction vers laquelle repousser la balle.
export function hitRect(x, y, r, rect) {
  const nx = Math.max(rect.x, Math.min(x, rect.x + rect.w)), ny = Math.max(rect.y, Math.min(y, rect.y + rect.h));
  if ((x - nx) ** 2 + (y - ny) ** 2 > r * r) return null;
  const left = x + r - rect.x, right = rect.x + rect.w - (x - r), top = y + r - rect.y, bottom = rect.y + rect.h - (y - r);
  const px = Math.min(left, right), py = Math.min(top, bottom);
  return px < py ? { axis: 'x', dir: left < right ? -1 : 1, depth: px } : { axis: 'y', dir: top < bottom ? -1 : 1, depth: py };
}

// Zone de l’œil touchée au point (x, y) : 'lid' (paupière fermée), 'pupil' (×2), 'iris' (×1), 'sclera' (rebond seul).
export function eyeZone(x, y, { pupil, irisR, open = 1, closure = 0 }) {
  if (closure > 0.5 || open < 0.3) return 'lid';
  const d = Math.hypot(x - pupil.x, y - pupil.y);
  if (d <= pupil.r * 1.15) return 'pupil';
  if (d <= irisR) return 'iris';
  return 'sclera';
}
export const eyeDamage = zone => zone === 'pupil' ? BREAKOUT.score.crit : zone === 'iris' ? 1 : 0;

// Points d’une brique cassée : selon sa solidité d’origine, plus un bonus par brique enchaînée sans toucher la raquette.
export const brickPoints = (hp0, combo) => BREAKOUT.score.brick * hp0 + BREAKOUT.score.combo * Math.max(0, combo - 1);
export const clearBonus = (level, lives) => BREAKOUT.score.clear * level + 100 * lives;

// Machine à états : intro → serve (balle posée) → play → serve (balle perdue) / clear (œil crevé) → serve … ;
// play → defeat (plus de vie) → serve (rejouer) ou outro.
const NEXT = { intro: ['serve', 'outro'], serve: ['play', 'outro'], play: ['serve', 'clear', 'defeat', 'outro'], clear: ['serve', 'outro'], defeat: ['serve', 'outro'], outro: [] };
export const canGo = (from, to) => !!NEXT[from]?.includes(to);

// Record (score, niveau atteint), gardé dans le navigateur sous sa propre clé.
export const BEST_KEY = 'breakoutBest';
export const best = (store = globalThis.localStorage) => readBest(store, BEST_KEY);
export const saveBest = ({ score, level }, store = globalThis.localStorage) => {
  const r = writeBest({ score, phase: level }, store, BEST_KEY);
  return { record: r.record, best: { score: r.best.score, level: r.best.phase } };
};
