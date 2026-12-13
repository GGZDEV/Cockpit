'use strict';
// CO-112 : « IRIS-TRIS » — tetris dont l’œil fait tourner la gravité (règles pures, intégration au moteur d’arcade).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/tetris/rules.js');
// Graine reproductible (mulberry32, comme le défi du jour de l’arcade).
const rng = seed => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// Grille depuis un dessin : une chaîne par rangée, « # » plein, « . » vide.
const grid = rows => rows.map(r => [...r].map(c => (c === '.' ? '' : c === '#' ? 'X' : c)));
const draw = b => b.map(r => r.map(c => (c ? '#' : '.')).join(''));
const sorted = cells => cells.map(c => c.join(',')).sort();

test('shapes: four orientations of four cells; O does not move; I spins inside its 4×4 box', async () => {
  const { PIECES, shapeOf } = await mod();
  for (const t of PIECES) for (let r = 0; r < 4; r++) assert.equal(new Set(shapeOf(t, r).map(String)).size, 4, `${t}${r}`);
  assert.deepEqual(sorted(shapeOf('T', 1)), sorted([[1, 0], [1, 1], [2, 1], [1, 2]]), 'T horaire : pointe à droite');
  assert.deepEqual(sorted(shapeOf('I', 1)), sorted([[2, 0], [2, 1], [2, 2], [2, 3]]), 'I vertical en colonne 2');
  assert.deepEqual(shapeOf('T', 4), shapeOf('T', 0));
  assert.deepEqual(shapeOf('T', -1), shapeOf('T', 3));
});

test('movement and collisions: walls, floor, stack; above the well is allowed; spawn moves aside when walled', async () => {
  const { emptyBoard, spawn, tryMove, collides, dropDistance, lock } = await mod();
  const b = emptyBoard(12);
  const p = spawn(b, 'T');
  assert.deepEqual(p, { t: 'T', r: 0, x: 4, y: 0 });
  assert.equal(spawn(b, 'I').y, -1, 'la barre apparaît sur la rangée du haut');
  assert.equal(tryMove(b, { ...p, x: 0 }, -1, 0), null, 'mur de gauche');
  assert.equal(tryMove(b, { ...p, x: 9 }, 1, 0), null, 'mur de droite');
  assert.equal(collides(b, { ...p, y: -1 }), false, 'au-dessus du puits : permis');
  assert.equal(dropDistance(b, p), 10);
  const { board, out } = lock(b, { ...p, y: 10 });
  assert.equal(out, false);
  assert.equal(board[11].filter(Boolean).length, 3);
  assert.equal(lock(b, { ...p, y: -1 }).out, true, 'verrouillé au-dessus : débordement');
  // Centre muré (mur latéral après une rotation) : la pièce apparaît à la place libre la plus proche.
  const walled = emptyBoard(12); for (let y = 1; y < 12; y++) for (let x = 0; x < 7; x++) walled[y][x] = 'X';
  const s = spawn(walled, 'T'); assert.ok(s && s.x >= 7, 'décalée à droite du mur');
  const full = emptyBoard(12); for (let x = 0; x < 12; x++) full[1][x] = 'X';
  assert.equal(spawn(full, 'T'), null, 'aucune place : fin de partie');
});

test('SRS rotation: in place when free, wall kicks against the walls and the floor, null when boxed in', async () => {
  const { emptyBoard, tryRotate, cellsOf, collides } = await mod();
  const b = emptyBoard(10);
  const free = tryRotate(b, { t: 'T', r: 0, x: 4, y: 4 }, 1);
  assert.equal(free.kick, 0); assert.equal(free.r, 1); assert.equal(free.x, 4);
  assert.equal(tryRotate(b, { t: 'T', r: 0, x: 4, y: 4 }, -1).r, 3);
  // I vertical collé au mur de gauche (colonne 0) : la rotation vers l’horizontale doit le décaler vers la droite.
  const iWall = { t: 'I', r: 1, x: -2, y: 3 };
  assert.ok(!collides(b, iWall));
  const k = tryRotate(b, iWall, 1);
  assert.ok(k && k.kick > 0 && k.r === 2, 'décalage I au mur');
  assert.ok(cellsOf(k).every(([x]) => x >= 0));
  // T bloqué sous sa pointe : premier décalage SRS (0→1 : une case à gauche).
  const blocked = emptyBoard(10); blocked[6][5] = 'X';
  const kicked = tryRotate(blocked, { t: 'T', r: 0, x: 4, y: 4 }, 1);
  assert.deepEqual({ r: kicked.r, x: kicked.x, y: kicked.y, kick: kicked.kick }, { r: 1, x: 3, y: 4, kick: 1 });
  // Enfermé : aucune rotation possible.
  const box = emptyBoard(10); for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) box[y][x] = 'X';
  for (const [x, y] of cellsOf({ t: 'J', r: 0, x: 4, y: 4 })) box[y][x] = '';
  assert.equal(tryRotate(box, { t: 'J', r: 0, x: 4, y: 4 }, 1), null);
  assert.equal(tryRotate(box, { t: 'O', r: 0, x: 4, y: 4 }, 1).kick, 0, 'le carré ne tourne pas');
});

test('lines: classic collapse keeps holes, wipe leaves empties for cell gravity', async () => {
  const { fullRows, collapse, wipe, isEmpty } = await mod();
  const b = grid(['#...', '####', '#.##', '####']);
  assert.deepEqual(fullRows(b), [1, 3]);
  assert.deepEqual(draw(collapse(b, [1, 3])), ['....', '....', '#...', '#.##']);
  assert.deepEqual(draw(wipe(b, [1, 3])), ['#...', '....', '#.##', '....']);
  assert.ok(isEmpty(collapse(grid(['....', '####']), [1])), 'puits vide');
});

test('gravity rotation: the floor becomes a side wall, then blocks fall cell by cell', async () => {
  const { rotateGrid, gravityStep, settle } = await mod();
  const b = grid(['....', '....', '#...', '###.']);
  assert.deepEqual(draw(rotateGrid(b, 1)), ['##..', '#...', '#...', '....'], 'sens horaire : le fond devient le mur de gauche');
  assert.deepEqual(draw(rotateGrid(b, -1)), ['....', '...#', '...#', '..##'], 'anti-horaire : mur de droite');
  assert.deepEqual(rotateGrid(rotateGrid(b, 1), -1), b, 'aller-retour');
  assert.deepEqual(draw(rotateGrid(rotateGrid(rotateGrid(rotateGrid(b, 1), 1), 1), 1)), draw(b), 'quatre quarts de tour');
  // Un pas : chaque colonne suspendue descend d’une rangée, d’un bloc.
  let r = gravityStep(rotateGrid(b, 1));
  assert.deepEqual(draw(r.board), ['....', '##..', '#...', '#...']);
  let steps = 1; while (r.moved) { r = gravityStep(r.board); steps++; }
  assert.deepEqual(draw(r.board), draw(settle(rotateGrid(b, 1))));
  assert.deepEqual(draw(r.board), ['....', '#...', '#...', '##..']);
  assert.ok(steps <= 4);
});

test('cascade: cleared lines let blocks fall again and chain further lines', async () => {
  const { cascade, rotateGrid } = await mod();
  // Une ligne pleine au-dessus de deux trous : effacée, la colonne suspendue retombe, bouche le premier trou (ligne 2),
  // puis le second (ligne 3) — trois étages, puits vide.
  const b = grid(['.#...', '.#...', '#####', '#.###', '#.###']);
  const r = cascade(b);
  assert.deepEqual(r.chain, [1, 1, 1]);
  assert.deepEqual(draw(r.board), Array(5).fill('.....'));
  // Rotation de gravité : le fond devient un mur, rien ne se complète tant que le tas ne remplit pas toutes les rangées.
  assert.deepEqual(cascade(rotateGrid(grid(['....', '....', '##.#', '###.']), 1)).chain, []);
  const tall = cascade(rotateGrid(grid(['#...', '##.#', '#.##', '###.']), 1));
  assert.deepEqual(tall.chain, [1], 'tas haut : le mur complète une ligne en retombant');
  assert.deepEqual(cascade(grid(['....', '#...', '##..', '###.'])).chain, [], 'rien à effacer');
});

test('7-bag: every run of seven holds each piece once, reproducible with the same seed, peek matches next', async () => {
  const { createBag, PIECES } = await mod();
  const a = createBag(rng(42)), b = createBag(rng(42)), c = createBag(rng(7));
  const seq = Array.from({ length: 70 }, () => a.next());
  for (let i = 0; i < 70; i += 7) assert.deepEqual([...seq.slice(i, i + 7)].sort(), [...PIECES].sort(), `sac ${i / 7}`);
  assert.deepEqual(Array.from({ length: 70 }, () => b.next()), seq, 'même graine, même suite');
  assert.notDeepEqual(Array.from({ length: 70 }, () => c.next()), seq);
  const d = createBag(rng(3)), peek = d.peek(3);
  assert.deepEqual([d.next(), d.next(), d.next()], peek);
});

test('score: line values × level, back-to-back tetris, combo, cascade depth, empty well', async () => {
  const { clearScore, TETRIS } = await mod();
  assert.deepEqual([1, 2, 3, 4].map(lines => clearScore({ lines }).points), [100, 300, 500, 800]);
  assert.equal(clearScore({ lines: 0, level: 9 }).points, 0);
  assert.equal(clearScore({ lines: 2, level: 3 }).points, 900);
  assert.equal(clearScore({ lines: 4, level: 2, b2b: true }).points, 2400, 'tétris enchaîné ×1,5');
  assert.equal(clearScore({ lines: 1, b2b: true }).points, 100, 'le back-to-back ne vaut que pour un tétris');
  assert.equal(clearScore({ lines: 1, level: 2, combo: 3 }).points, 200 + 3 * TETRIS.score.combo * 2);
  assert.equal(clearScore({ lines: 2, depth: 3 }).points, 900, 'cascade : × profondeur');
  assert.equal(clearScore({ lines: 4, perfect: true }).points, 800 + TETRIS.score.perfect);
});

test('pace: level every 10 lines, faster fall, gravity turns more often but never under 20 s', async () => {
  const { levelFor, fallMs, gravityEvery, stackHeight, emptyBoard } = await mod();
  assert.deepEqual([0, 9, 10, 25].map(levelFor), [1, 1, 2, 3]);
  assert.equal(Math.round(fallMs(1)), 1000);
  for (let l = 1; l < 20; l++) assert.ok(fallMs(l + 1) <= fallMs(l));
  assert.ok(fallMs(40) >= 30);
  assert.equal(gravityEvery(1), 40000);
  assert.ok(gravityEvery(3) < gravityEvery(1));
  assert.equal(gravityEvery(50), 20000);
  const b = emptyBoard(10); assert.equal(stackHeight(b), 0); b[5][3] = 'T'; assert.equal(stackHeight(b), 0.5);
});

test('integration: game file uses the arcade kit, exports launch, no network; registered and loaded by the terminal', () => {
  const src = read('public/easter-egg/tetris/game.js');
  assert.match(src, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(src, /export function launch\(/);
  assert.match(src, /id: 'tetris'/);
  assert.doesNotMatch(src, /fetch\(|\/api\//);
  assert.match(read('public/easter-egg/arcade/registry.js'), /'\.\/iristris'/);
  assert.match(read('public/voice/voice.js'), /tetris: \(\) => import\('\.\.\/easter-egg\/tetris\/game\.js'\)/);
});
