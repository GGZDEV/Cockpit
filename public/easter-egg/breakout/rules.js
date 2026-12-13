// CO-110 / CO-112 : règles pures d’IRIS.BREAKER, le casse-briques caché (« ./breakout », « ./iris » dans le terminal
// de la vue vocale) — niveaux, briques-glyphes à rôles, rebonds, combo, lettres à collecter, regard de l’œil, boss.
// Aucun DOM : tout est testable. Le record est tenu par le registre de l’arcade (clé « breakoutBest »).

export const BREAKOUT = {
  lives: 3,
  ball: { speed: 330, perLevel: 22, max: 600, r: 4, minVy: 0.35 },   // px CSS/s ; minVy : part minimale de vitesse verticale
  paddle: { chars: 9, wide: 15, speed: 760, angle: 62, stunMs: 900 },  // angle : déviation max (°) au bord de la raquette
  brick: { chars: 4, h: 14, minCols: 8, maxCols: 18, rows: 6 },
  eye: { hp: 6, perLevel: 3, hitCooldownMs: 280, blinkMs: [4200, 7000] },
  // Larmes de l’œil (dès le niveau 2) : elles assomment la raquette.
  tears: { from: 2, everyMs: [5200, 2600], speed: 170, perLevel: 12 },
  drops: { chance: 0.14, fall: 110, wideMs: 12000, slowMs: 8000, slowMul: 0.7, fireMs: 6000 },
  score: { brick: 10, eye: 50, crit: 2, clear: 500, word: 300, boss: 3000 },
  combo: { per: 3, max: 20 },                                         // ×2 toutes les 3 briques sans retoucher la raquette
  // Rôles des briques-glyphes (chance par brique ordinaire, à partir du niveau `from`).
  roles: { bomb: { from: 1, chance: 0.06 }, gift: { from: 1, chance: 0.04 }, split: { from: 2, chance: 0.07 }, bin: { from: 3, chance: 0.09 } },
  letters: { base: 3, max: 6 },                                       // briques à lettre par niveau
  laserMs: 5000, magnetUses: 3, magnetHoldMs: 3000,
  // Le regard : l’œil fixe la raquette (annonce), puis un rayon la fait fondre si l’on reste dessous.
  stare: { from: 3, everyMs: [11000, 5500], aimMs: 1000, beamMs: 2800, speed: [120, 260], meltMs: 280, regenMs: 900, minChars: 3 },
  blink: { hideMs: 1000 },
  boss: { every: 5, hp: 14, perBoss: 6, spin: [0.45, 0.3], regrowMs: 4500 },
  slowMs: 260, slowScale: 0.25,                                       // ralenti de la dernière brique (temps de jeu)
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

// Combo : nombre de briques cassées depuis le dernier contact de la raquette → multiplicateur (×1, ×2 dès 3 briques…).
export const comboMul = (combo, { per, max } = BREAKOUT.combo) => Math.min(max, 1 + Math.floor(Math.max(0, combo) / per));
// Points d’une brique cassée : selon sa solidité d’origine, × le multiplicateur de combo.
export const brickPoints = (hp0, combo) => BREAKOUT.score.brick * Math.max(1, Math.min(3, hp0)) * comboMul(combo);
export const clearBonus = (level, lives) => BREAKOUT.score.clear * level + 100 * lives;

// ——— Briques-glyphes à rôles ———
// 'n' ordinaire (1 à 3 PV), 'steel' # incassable, 'bomb' @ explose (casse ses voisines, en chaîne), 'bin' 0/1 binaire
// (s’inverse à chaque rebond sur la raquette, cassable seulement à 1), 'gift' ? bonus surprise, 'split' % se divise en deux
// demi-briques (1 PV), 'half' demi-brique. `letter` : la brique lâche la prochaine lettre du mot en cours.
export function decorate(bricks, level, rand = Math.random) {
  const out = bricks.map(b => ({ ...b, kind: b.hp === STEEL ? 'steel' : 'n', w: 1, off: 0, bit: 0, letter: false }));
  for (const b of out) {
    if (b.kind !== 'n') continue;
    const r = rand(); let acc = 0;
    for (const [kind, { from, chance }] of Object.entries(BREAKOUT.roles)) {
      if (level < from) continue;
      acc += chance;
      if (r < acc) { b.kind = kind; b.hp = 1; if (kind === 'bin') b.bit = rand() < 0.5 ? 1 : 0; break; }
    }
  }
  const plain = out.filter(b => b.kind === 'n');
  for (let i = 0, n = Math.min(plain.length, letterCount(level)); i < n; i++) plain.splice(Math.floor(rand() * plain.length), 1)[0].letter = true;
  return out;
}
export const letterCount = level => Math.min(BREAKOUT.letters.max, BREAKOUT.letters.base + Math.floor((level - 1) / 2));
// Peut-on casser cette brique (balle ordinaire) ? Le binaire à 0 renvoie la balle comme de l’acier.
export const solidNow = b => b.kind === 'steel' || (b.kind === 'bin' && !b.bit);
export const isBreakable = b => b.hp > 0 && b.kind !== 'steel';
// Brique % cassée : deux demi-briques d’un PV à la même place.
export const splitBrick = b => [0, 0.5].map(off => ({ ...b, kind: 'half', hp: 1, hp0: 1, w: 0.5, off, letter: false }));
// Voisines touchées par une explosion : celles dont le centre est à moins d’une case (cellW × cellH) de la bombe.
export function blastNeighbours(bricks, bomb, center, cellW, cellH) {
  const c = center(bomb);
  return bricks.filter(b => b !== bomb && b.hp > 0 && (o => Math.abs(o.x - c.x) <= cellW * 1.25 && Math.abs(o.y - c.y) <= cellH * 1.4)(center(b)));
}
// S-C-A-N : la rangée qui contient le plus de briques cassables (la plus basse à égalité) ; -1 s’il n’y en a plus.
export function scanRow(bricks) {
  const n = new Map();
  for (const b of bricks) if (isBreakable(b) && b.r != null) n.set(b.r, (n.get(b.r) || 0) + 1);
  let row = -1, most = 0;
  for (const [r, k] of n) if (k > most || (k === most && r > row)) { row = r; most = k; }
  return row;
}

// ——— Lettres à collecter ———
// Les briques à lettre lâchent toujours la lettre suivante du mot en cours ; mot complet → pouvoir, puis mot suivant.
export const WORDS = [
  { word: 'EYE', power: 'laser', info: 'balle laser : traverse tout' },
  { word: 'OMNI', power: 'magnet', info: 'aimant : la balle colle à la raquette' },
  { word: 'SCAN', power: 'scan', info: 'une rangée entière s’efface' },
];
export function addLetter(wordIdx, got, letter) {
  const { word } = WORDS[wordIdx % WORDS.length];
  if (word[got] !== letter) return { wordIdx, got, done: null };
  if (got + 1 < word.length) return { wordIdx, got: got + 1, done: null };
  return { wordIdx: (wordIdx + 1) % WORDS.length, got: 0, done: WORDS[wordIdx % WORDS.length] };
}
export const wordShown = (wordIdx, got) => [...WORDS[wordIdx % WORDS.length].word].map((ch, i) => i < got ? ch : '_').join(' ');

// ——— Le regard ———
export const isBoss = level => level % BREAKOUT.boss.every === 0;
export function stareDelay(level) {
  const { from, everyMs: [a, b] } = BREAKOUT.stare;
  if (level < from && !isBoss(level)) return Infinity;
  return a + (b - a) * (1 - Math.exp(-Math.max(0, level - from) / 5));
}
export const beamSpeed = level => { const [a, b] = BREAKOUT.stare.speed; return a + (b - a) * (1 - Math.exp(-(level - 1) / 8)); };
// Le rayon suit la raquette à vitesse bornée : bouger suffit à le semer.
export function beamStep(x, target, speed, dtMs) {
  const d = target - x, max = speed * dtMs / 1000;
  return Math.abs(d) <= max ? target : x + Math.sign(d) * max;
}
// Largeur de la raquette (caractères) après `meltMs` passés sous le rayon.
export const meltedChars = (chars, meltMs, { meltMs: per, minChars } = BREAKOUT.stare) => Math.max(minChars, chars - Math.floor(meltMs / per));

// ——— Boss (tous les 5 niveaux) : l’iris est un anneau de briques qui tourne autour de la pupille ———
export const bossNumber = level => Math.floor(level / BREAKOUT.boss.every);
export const bossHp = level => BREAKOUT.boss.hp + BREAKOUT.boss.perBoss * (bossNumber(level) - 1);
// Deux anneaux (n0 briques dedans, n1 dehors) : { ring, slot, a (angle de départ), hp, kind } — l’anneau extérieur
// garde quelques briques d’acier dès le 2e boss, des bombes partout pour ouvrir des brèches en chaîne.
export function ringLayout(level, n0, n1, rand = Math.random) {
  const k = bossNumber(level), out = [];
  for (const [ring, n] of [[0, n0], [1, n1]]) for (let slot = 0; slot < n; slot++) {
    const steel = ring === 1 && k >= 2 && slot % Math.max(3, 7 - k) === 0;
    const kind = steel ? 'steel' : rand() < 0.1 ? 'bomb' : 'n';
    const hp = steel ? STEEL : kind === 'bomb' ? 1 : ring === 0 ? Math.min(3, 1 + Math.floor(k / 2)) : 1 + (rand() < 0.3 ? 1 : 0);
    out.push({ ring, slot, a: slot / n * Math.PI * 2, hp, hp0: hp, kind, w: 1, off: 0, bit: 0, letter: ring === 0 && slot % Math.ceil(n / 3) === 0 && kind === 'n' });
  }
  return out;
}
