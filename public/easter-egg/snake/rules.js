// CO-112 : règles pures de « NERF.OPTIQUE » (arcade cachée, « ./nerf ») — snake qui fuit le regard : le serpent-câble
// mange des données ◆ pendant que le regard du grand œil (zone éclairée) parcourt le terrain. Tête dans la lumière :
// la jauge de brûlure monte, pleine elle grille la queue. Hors du regard, le multiplicateur de discrétion grimpe.
// Aucun DOM : tout est testable. Coordonnées en cases ; une case = 2 caractères de large × 1 ligne.

export const SNAKE = {
  maxCols: 34, maxRows: 26, start: 4, minLen: 3,
  stepMs: [135, 58], perLevel: 6,             // pas du serpent (niveau 1 → plancher) ; données par niveau
  burn: { fillMs: 1300, coolMs: 2600, cut: 3, after: 0.35 },
  stealth: { everyMs: 2500, step: 0.5, max: 5 },
  gaze: { r: [3.2, 4.6], speed: [3.2, 8.5], retargetMs: [1400, 2800], twinFrom: 6 },
  bonus: { gold: 0.16, lens: 0.09, bomb: 0.07, lifeMs: 7000, goldMs: 4500, lensMs: 5000, bombMs: 4000 },
  score: { data: 10, gold: 100, bonus: 25 },
  obstacles: { from: 2, per: 2, max: 16 },
};
export const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];   // haut, droite, bas, gauche
export const curve = level => 1 - Math.exp(-(level - 1) / 6);
const lerpK = ([a, b], k) => a + (b - a) * k;

// Taille de la grille pour une zone (px) : { cols, rows, k } (k : échelle d’affichage des glyphes).
export function fitGrid(areaW, areaH, charW, lineH) {
  const cols = Math.max(12, Math.min(SNAKE.maxCols, Math.floor(areaW / (2 * charW))));
  const rows = Math.max(10, Math.min(SNAKE.maxRows + (areaH > areaW * 1.3 ? 10 : 0), Math.floor(areaH / lineH)));
  const k = Math.min(1.7, Math.max(0.6, Math.min(areaW / (cols * 2 * charW), areaH / (rows * lineH))));
  return { cols, rows, k };
}

// File de virages (2 au plus) : on refuse le demi-tour et la répétition par rapport au dernier sens prévu.
export function queueTurn(queue, d, current) {
  const last = queue.length ? queue[queue.length - 1] : current;
  if (queue.length >= 2 || d === last || d === (last + 2) % 4) return queue;
  return [...queue, d];
}
export const relTurn = (queue, current, side) => { const last = queue.length ? queue[queue.length - 1] : current; return (last + (side === 'left' ? 3 : 1)) % 4; };

// Collision de la case (x, y) : 'wall' (bord ou obstacle), 'self' (corps, la queue qui s’en va exceptée), ou null.
export function collision(x, y, body, cols, rows, blocked = new Set(), growing = false) {
  if (x < 0 || y < 0 || x >= cols || y >= rows || blocked.has(y * cols + x)) return 'wall';
  const n = growing ? body.length : body.length - 1;
  for (let i = 0; i < n; i++) if (body[i][0] === x && body[i][1] === y) return 'self';
  return null;
}

// La case (x, y) est-elle dans le regard (disque de rayon r, cases 2:1 corrigées par `aspect` = largeur/hauteur) ?
export const inGaze = (x, y, gz, aspect = 1.2) => Math.hypot((x - gz.x) * aspect, y - gz.y) <= gz.r;
// Jauge de brûlure : monte dans la lumière, redescend dehors ; { burn, full }.
export function burnStep(burn, lit, dt) {
  const b = SNAKE.burn, v = Math.max(0, Math.min(1, burn + (lit ? dt / b.fillMs : -dt / b.coolMs)));
  return { burn: v, full: v >= 1 };
}
// Queue grillée : longueur restante, et mort si le serpent devient trop court.
export function burnTail(len, cut = SNAKE.burn.cut, min = SNAKE.minLen) { const left = len - cut; return { len: Math.max(0, left), dead: left < min }; }
// Multiplicateur de discrétion selon le temps passé hors du regard : 1, 1.5, 2… plafonné.
export const stealthMult = outMs => Math.min(SNAKE.stealth.max, 1 + Math.floor(outMs / SNAKE.stealth.everyMs) * SNAKE.stealth.step);
export const dataPoints = (kind, mult) => Math.round((kind === 'gold' ? SNAKE.score.gold : kind === 'data' ? SNAKE.score.data : SNAKE.score.bonus) * mult);

export const levelFor = eaten => 1 + Math.floor(eaten / SNAKE.perLevel);
export const stepMs = level => Math.round(lerpK(SNAKE.stepMs, curve(level)));
export const gazeCount = level => level >= SNAKE.gaze.twinFrom ? 2 : 1;
export const gazeSpeed = level => lerpK(SNAKE.gaze.speed, curve(level));
export const gazeRadius = level => lerpK(SNAKE.gaze.r, curve(level));
export const obstacleCount = level => level < SNAKE.obstacles.from ? 0 : Math.min(SNAKE.obstacles.max, (level - 1) * SNAKE.obstacles.per);

// Bonus qui accompagne une donnée mangée (ou null) : 'gold', 'lens', 'bomb'.
export function rollBonus(rand = Math.random) {
  const r = rand(), b = SNAKE.bonus;
  return r < b.bomb ? 'bomb' : r < b.bomb + b.lens ? 'lens' : r < b.bomb + b.lens + b.gold ? 'gold' : null;
}

// Case libre au hasard (hors `taken`, et à `away` cases au moins de `from`) ; null si la grille est pleine.
export function freeCell(cols, rows, taken, rand = Math.random, from = null, away = 0) {
  for (let n = 0; n < 400; n++) {
    const x = Math.floor(rand() * cols), y = Math.floor(rand() * rows);
    if (taken.has(y * cols + x)) continue;
    if (from && Math.abs(x - from[0]) + Math.abs(y - from[1]) < away) continue;
    return [x, y];
  }
  for (let i = 0; i < cols * rows; i++) if (!taken.has(i)) return [i % cols, Math.floor(i / cols)];
  return null;
}
// Obstacle : barre de 2 à 4 cases, horizontale ou verticale, entièrement libre et loin de la tête ; liste d’index.
export function obstacle(cols, rows, taken, rand = Math.random, head = null) {
  for (let n = 0; n < 60; n++) {
    const len = 2 + Math.floor(rand() * 3), horiz = rand() < 0.5;
    const x = 1 + Math.floor(rand() * (cols - 2 - (horiz ? len : 0))), y = 1 + Math.floor(rand() * (rows - 2 - (horiz ? 0 : len)));
    const cells = Array.from({ length: len }, (_, i) => (y + (horiz ? 0 : i)) * cols + x + (horiz ? i : 0));
    if (cells.some(c => taken.has(c))) continue;
    if (head && cells.some(c => Math.abs(c % cols - head[0]) + Math.abs(Math.floor(c / cols) - head[1]) < 5)) continue;
    return cells;
  }
  return null;
}

// Regard : avance vers sa cible à vitesse bornée (cases/s) ; renvoie true une fois arrivé.
export function moveGaze(gz, dt, speed) {
  const dx = gz.tx - gz.x, dy = gz.ty - gz.y, d = Math.hypot(dx, dy), s = speed * dt / 1000;
  if (d <= s) { gz.x = gz.tx; gz.y = gz.ty; return true; }
  gz.x += dx / d * s; gz.y += dy / d * s; return false;
}
