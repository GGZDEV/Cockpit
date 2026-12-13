// CO-112 : règles pures d’« IRIS-TRIS » (arcade cachée, « ./iristris ») — un tetris dans un puits carré N×N dont l’œil
// fait tourner la gravité : toutes les ~40 s le puits pivote de 90°, le tas devient un mur latéral et ses blocs retombent
// cellule par cellule (cascade) ; pendant l’onde de choc qui suit, chaque ligne effacée laisse retomber les blocs et
// peut en compléter d’autres (chaîne, multiplicateur de profondeur). Sac de 7, SRS (wall kicks), réserve, fantôme.
// Grille : tableau de N rangées (0 = haut) de N cases ('' = vide, sinon la lettre de la pièce). Aucun DOM.

export const TETRIS = {
  lockMs: 500, lockResets: 15,                // délai de verrouillage (remis à zéro par un mouvement, 15 fois au plus)
  das: 150, arr: 40, softMs: 30,              // clavier : délai avant répétition, répétition, chute douce (ms par case)
  linesPerLevel: 10,
  gravity: { first: 40000, step: 2500, min: 20000, warn: 3000 },   // rotation de gravité : période (ms) et compte à rebours
  aftershock: 7,                              // pièces pendant lesquelles les lignes effacées laissent tout retomber
  score: { lines: [0, 100, 300, 500, 800], combo: 50, b2b: 1.5, perfect: 2000, soft: 1, hard: 2 },
};
export const PIECES = 'IJLOSTZ';

// Cases de chaque pièce dans son état 0 (repère SRS, y vers le bas) et taille de sa boîte de rotation.
const SHAPES = {
  I: [4, [[0, 1], [1, 1], [2, 1], [3, 1]]], O: [2, [[0, 0], [1, 0], [0, 1], [1, 1]]],
  T: [3, [[1, 0], [0, 1], [1, 1], [2, 1]]], S: [3, [[1, 0], [2, 0], [0, 1], [1, 1]]], Z: [3, [[0, 0], [1, 0], [1, 1], [2, 1]]],
  J: [3, [[0, 0], [0, 1], [1, 1], [2, 1]]], L: [3, [[2, 0], [0, 1], [1, 1], [2, 1]]],
};
// Les quatre orientations, précalculées par rotation horaire dans la boîte : (x, y) → (n-1-y, x).
const ROT = Object.fromEntries(Object.entries(SHAPES).map(([t, [n, cells]]) => {
  const states = [cells];
  for (let r = 1; r < 4; r++) states.push(states[r - 1].map(([x, y]) => [n - 1 - y, x]));
  return [t, states];
}));
export const shapeOf = (t, r = 0) => ROT[t][((r % 4) + 4) % 4];

// Tables de décalage SRS (« wall kicks ») : clé « départ>arrivée », y vers le haut comme dans la norme.
const KICKS = {
  '0>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], '1>0': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '1>2': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], '2>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '2>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], '3>2': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '3>0': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], '0>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const KICKS_I = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]], '1>0': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]], '2>1': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]], '3>2': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]], '0>3': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

export const emptyBoard = n => Array.from({ length: n }, () => Array(n).fill(''));
export const cloneBoard = b => b.map(r => r.slice());
export const cellsOf = p => shapeOf(p.t, p.r).map(([x, y]) => [p.x + x, p.y + y]);

// Collision : hors des bords ou du fond, ou sur une case pleine. Au-dessus du puits (y < 0) : permis.
export function collides(board, p) {
  const n = board.length;
  return cellsOf(p).some(([x, y]) => x < 0 || x >= n || y >= n || (y >= 0 && board[y][x]));
}
// Pièce qui apparaît en haut, centrée — ou, si le centre est muré (après une rotation de gravité), à la place libre la
// plus proche sur la rangée du haut. null si elle ne peut apparaître nulle part : fin de partie.
export function spawn(board, t) {
  const n = board.length, size = SHAPES[t][0], x0 = Math.floor((n - size) / 2);
  for (let k = 0; k <= n; k++) for (const dx of k ? [k, -k] : [0]) {
    const p = { t, r: 0, x: x0 + dx, y: t === 'I' ? -1 : 0 };
    if (!collides(board, p)) return p;
  }
  return null;
}
export function tryMove(board, p, dx, dy) {
  const q = { ...p, x: p.x + dx, y: p.y + dy };
  return collides(board, q) ? null : q;
}
// Rotation SRS (dir : +1 horaire, -1 anti-horaire) : essaie les cinq décalages ; null si tout est bloqué.
// Le résultat porte `kick` (index du décalage retenu, 0 = sur place).
export function tryRotate(board, p, dir) {
  if (p.t === 'O') return { ...p, kick: 0 };
  const to = (((p.r + dir) % 4) + 4) % 4, table = (p.t === 'I' ? KICKS_I : KICKS)[`${p.r}>${to}`];
  for (let i = 0; i < table.length; i++) {
    const [kx, ky] = table[i], q = { ...p, r: to, x: p.x + kx, y: p.y - ky, kick: i };
    if (!collides(board, q)) return q;
  }
  return null;
}
// Distance de chute jusqu’au tas (pièce fantôme, chute instantanée).
export function dropDistance(board, p) { let d = 0; while (!collides(board, { ...p, y: p.y + d + 1 })) d++; return d; }
// Pose la pièce ; `out` vrai si une case dépasse en haut du puits (fin de partie).
export function lock(board, p) {
  const b = cloneBoard(board); let out = false;
  for (const [x, y] of cellsOf(p)) { if (y < 0) out = true; else b[y][x] = p.t; }
  return { board: b, out };
}

// ——— Lignes ———
export const fullRows = board => board.map((r, i) => (r.every(Boolean) ? i : -1)).filter(i => i >= 0);
export const isEmpty = board => board.every(r => r.every(c => !c));
// Effacement classique : les rangées au-dessus descendent d’un bloc (les trous restent).
export function collapse(board, rows) {
  const n = board.length, keep = board.filter((_, i) => !rows.includes(i));
  return [...Array.from({ length: n - keep.length }, () => Array(n).fill('')), ...keep.map(r => r.slice())];
}
// Effacement « cascade » : les rangées se vident sur place ; la gravité cellule par cellule fera le reste.
export function wipe(board, rows) { const b = cloneBoard(board); for (const i of rows) b[i].fill(''); return b; }

// ——— Gravité ———
// Pivote la grille de 90° (dir +1 : sens horaire — le fond devient le mur de gauche ; -1 : anti-horaire).
export function rotateGrid(board, dir) {
  const n = board.length, b = emptyBoard(n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (dir > 0) b[x][n - 1 - y] = board[y][x]; else b[n - 1 - x][y] = board[y][x];
  }
  return b;
}
// Un pas de chute : chaque case qui a du vide dessous descend d’une rangée. { board, moved }.
export function gravityStep(board) {
  const n = board.length, b = cloneBoard(board); let moved = 0;
  for (let y = n - 2; y >= 0; y--) for (let x = 0; x < n; x++) {
    if (b[y][x] && !b[y + 1][x]) { b[y + 1][x] = b[y][x]; b[y][x] = ''; moved++; }
  }
  return { board: b, moved };
}
// Tassement complet (chaque colonne tombe au fond).
export function settle(board) {
  const n = board.length, b = emptyBoard(n);
  for (let x = 0; x < n; x++) { let y = n - 1; for (let r = n - 1; r >= 0; r--) if (board[r][x]) b[y--][x] = board[r][x]; }
  return b;
}
// Cascade complète (version instantanée de l’animation du jeu) : on efface les lignes pleines, puis les blocs retombent pas
// à pas ; dès qu’une ligne se complète en cours de chute, elle s’efface (étage suivant de la chaîne), et ainsi de suite.
// → { board, chain: [lignes par étage] }.
export function cascade(board) {
  let b = board; const chain = [];
  for (;;) {
    const rows = fullRows(b);
    if (rows.length) { chain.push(rows.length); b = wipe(b, rows); continue; }
    const r = gravityStep(b); if (!r.moved) break; b = r.board;
  }
  return { board: b, chain };
}

// ——— Sac de 7 ———
// Chaque série de 7 pièces contient les 7 tétrominos une fois (mélange de Fisher-Yates sur `rand`) ; peek(k) pour l’aperçu.
export function createBag(rand = Math.random) {
  const queue = [];
  const refill = () => { const s = [...PIECES]; for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; } queue.push(...s); };
  const ensure = k => { while (queue.length < k) refill(); };
  return { next() { ensure(1); return queue.shift(); }, peek(k = 3) { ensure(k); return queue.slice(0, k); } };
}

// ——— Rythme ———
export const levelFor = lines => 1 + Math.floor(lines / TETRIS.linesPerLevel);
// Temps de chute d’une case (courbe « guideline »), plancher 30 ms.
export const fallMs = level => Math.max(30, 1000 * (0.8 - (level - 1) * 0.007) ** (level - 1));
// Période entre deux rotations de gravité : 40 s, puis 2,5 s de moins par niveau (plancher 20 s).
export const gravityEvery = (level, g = TETRIS.gravity) => Math.max(g.min, g.first - (level - 1) * g.step);

// ——— Score ———
// Ligne(s) effacée(s) : base × niveau, × 1,5 si tétris enchaîné (back-to-back), + combo (pièces consécutives qui effacent),
// × profondeur de la cascade (1 pour la première ligne d’une chaîne), + bonus puits vide.
export function clearScore({ lines, level = 1, combo = 0, b2b = false, depth = 1, perfect = false }, s = TETRIS.score) {
  if (!lines) return { points: 0, base: 0, bonus: 0 };
  const base = s.lines[Math.min(4, lines)] * level * (b2b && lines >= 4 ? s.b2b : 1);
  const bonus = s.combo * combo * level + (perfect ? s.perfect * level : 0);
  return { points: Math.round((base + bonus) * Math.max(1, depth)), base, bonus };
}
// Hauteur du tas (0 = vide, 1 = plein) : l’œil se fâche quand elle monte.
export function stackHeight(board) { const i = board.findIndex(r => r.some(Boolean)); return i < 0 ? 0 : (board.length - i) / board.length; }
