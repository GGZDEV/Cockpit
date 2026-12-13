'use strict';
// CO-112 : « PANOPTIQUE » — Pac-Man d’infiltration de l’arcade cachée (règles pures, intégration paresseuse).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/panoptique/rules.js');
const rng = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('maze: symmetric, fully connected, no dead end, framed by walls', async () => {
  const { genMaze, openTiles, distances, deadEnds } = await mod();
  for (const [cw, ch, s] of [[13, 13, 1], [11, 17, 7], [7, 5, 42], [13, 12, 99]]) {
    const m = genMaze(cw, ch, rng(s));
    assert.equal(m.w, 2 * cw + 1); assert.equal(m.h, 2 * ch + 1);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) assert.equal(m.wall[y * m.w + x], m.wall[y * m.w + m.w - 1 - x], 'miroir gauche/droite');
    for (let x = 0; x < m.w; x++) assert.ok(m.wall[x] && m.wall[(m.h - 1) * m.w + x], 'cadre');
    const tiles = openTiles(m), d = distances(m, 1, 1);
    assert.equal(tiles.filter(([x, y]) => d[y * m.w + x] >= 0).length, tiles.length, 'tout est accessible');
    assert.equal(deadEnds(m).length, 0, 'sans cul-de-sac');
  }
});

test('maze: reproducible with the same seed, different with another', async () => {
  const { genMaze } = await mod();
  assert.deepEqual(genMaze(13, 13, rng(5)).wall, genMaze(13, 13, rng(5)).wall);
  assert.notDeepEqual(genMaze(13, 13, rng(5)).wall, genMaze(13, 13, rng(6)).wall);
});

test('fitMaze: centre column on the axis, fits the area, taller on a phone', async () => {
  const { fitMaze, PANO } = await mod();
  const desk = fitMaze(664, 760, 7.2, 12), phone = fitMaze(366, 640, 7.2, 12);
  for (const f of [desk, phone]) { assert.equal(f.w % 4, 3); assert.equal(f.h % 2, 1); assert.equal(f.cw % 2, 1); }
  assert.ok(desk.w <= PANO.maxW && desk.w * 2 * 7.2 * desk.k <= 664 + 1e-6);
  assert.ok(phone.w * 2 * 7.2 * phone.k <= 366 + 1e-6 && phone.h * 12 * phone.k <= 640 + 1e-6);
  assert.ok(phone.h > phone.w, 'labyrinthe en hauteur sur téléphone');
});

test('vision cone: looks ahead, widens, stops at walls', async () => {
  const { visionCone, sight } = await mod();
  // Couloir horizontal court qui débouche sur une salle 5×5.
  const w = 11, h = 7, wall = new Uint8Array(w * h).fill(1);
  for (let x = 1; x <= 3; x++) wall[3 * w + x] = 0;
  for (let y = 1; y <= 5; y++) for (let x = 4; x <= 8; x++) wall[y * w + x] = 0;
  const m = { w, h, wall };
  const cone = visionCone(m, 1, 3, 1, 10).map(i => [i % w, (i / w) | 0]);
  assert.ok(cone.some(([x, y]) => x === 8 && y === 3), 'voit le long du couloir');
  assert.ok(cone.some(([, y]) => y !== 3), 's’élargit dans la salle');
  assert.ok(cone.every(([x]) => x > 1), 'rien derrière');
  assert.equal(visionCone(m, 1, 3, 3, 10).length, 0, 'face au mur : rien');
  assert.equal(sight(m, 1, 3, 8, 3), true); assert.equal(sight(m, 1, 3, 4, 5), false);
});

test('guards: never turn back at a junction, head to target, return home downhill', async () => {
  const { genMaze, chooseDir, reverse, canGo, distances, downhill, DIRS } = await mod();
  const m = genMaze(13, 13, rng(3));
  for (let y = 1; y < m.h; y += 2) for (let x = 1; x < m.w; x += 2) for (let d = 0; d < 4; d++) {
    const k = chooseDir(m, x, y, d, null, rng(x * 31 + y));
    assert.ok(canGo(m, x, y, k));
    if ([0, 1, 2, 3].filter(n => n !== reverse(d) && canGo(m, x, y, n)).length) assert.notEqual(k, reverse(d));
  }
  const dist = distances(m, 13, 13);
  let x = 1, y = 1, d = 1;
  for (let n = 0; n < 200 && dist[y * m.w + x] > 0; n++) { d = downhill(m, dist, x, y, d); x += DIRS[d][0]; y += DIRS[d][1]; }
  assert.equal(dist[y * m.w + x], 0, 'arrive au nid');
});

test('chase targets differ by temperament', async () => {
  const { chaseTarget } = await mod();
  assert.deepEqual(chaseTarget('traqueur', 5, 5, 1, 0, 0), [5, 5]);
  assert.deepEqual(chaseTarget('embusqueur', 5, 5, 1, 0, 0), [9, 5]);
  assert.equal(chaseTarget('errant', 20, 20, 1, 0, 0), null, 'loin : il erre');
  assert.deepEqual(chaseTarget('errant', 3, 3, 1, 1, 1), [3, 3]);
});

test('scoring: guards 200→1600, stealth doubles the level bonus, sweep band', async () => {
  const { guardPoints, levelBonus, inBand, PANO } = await mod();
  assert.deepEqual([0, 1, 2, 3, 4].map(guardPoints), [200, 400, 800, 1600, 1600]);
  assert.equal(levelBonus(3, true), 2 * levelBonus(3, false));
  assert.equal(levelBonus(1, false), PANO.score.level);
  assert.ok(inBand('x', 10, 3, 11, 0) && !inBand('x', 10, 3, 12, 0) && inBand('y', 4, 3, 99, 5));
});

test('difficulty ramps: faster guards, shorter lids, more frequent sweeps, wider cones', async () => {
  const { speeds, lidMs, sweepEvery, coneRange, guardCount, PANO } = await mod();
  assert.ok(speeds(6).patrol > speeds(1).patrol && speeds(6).chase >= speeds(1).chase);
  assert.ok(speeds(30).chase <= speeds(30).player * 1.02 + 1e-9, 'on peut toujours fuir');
  assert.ok(lidMs(1) === PANO.lidMs[0] && lidMs(8) < lidMs(2) && lidMs(99) >= PANO.lidMs[1]);
  assert.ok(sweepEvery(8) < sweepEvery(1));
  assert.ok(coneRange(5) > coneRange(1) && coneRange(99) === PANO.cone.max);
  assert.equal(guardCount(1), 3); assert.equal(guardCount(3), 4);
});

test('integration: built on the arcade kit, lazy, no network', () => {
  const game = read('public/easter-egg/panoptique/game.js');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(/);
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
  assert.doesNotMatch(game, /Math\.random\(\)\s*[<*].*(chooseDir|genMaze)/, 'logique de jeu sur api.rand');
  assert.match(read('public/voice/voice.js'), /panoptique: \(\) => import\('\.\.\/easter-egg\/panoptique\/game\.js'\)/);
});
