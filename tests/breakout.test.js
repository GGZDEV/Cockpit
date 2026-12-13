'use strict';
// CO-110 : easter egg « Brick Eye » — casse-briques ASCII contre l’œil (règles pures, intégration paresseuse).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/breakout/rules.js');
const memStore = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test('layout: level 1 is a full, easy wall; every level keeps something to break and a way through', async () => {
  const { levelLayout, breakable, STEEL, rng, SHAPE_COUNT } = await mod();
  const one = levelLayout(1, 12, 6, rng(1));
  assert.equal(one.length, 72, 'mur plein');
  assert.ok(one.every(b => b.hp === 1 || b.hp === 2));
  for (let level = 1; level <= SHAPE_COUNT + 8; level++) {
    const bricks = levelLayout(level, 14, 7, rng(level));
    assert.ok(breakable(bricks) > 0, `niveau ${level} : au moins une brique cassable`);
    assert.ok(bricks.every(b => b.c >= 0 && b.c < 14 && b.r >= 0 && b.r < 7));
    assert.ok(bricks.every(b => b.hp === STEEL || (b.hp >= 1 && b.hp <= 3)));
    for (let r = 0; r < 7; r++) {
      const steel = bricks.filter(b => b.r === r && b.hp === STEEL).length;
      assert.ok(steel <= 14 / 3, `niveau ${level} rangée ${r} : pas de rangée d’acier`);
      if (r === 6) assert.equal(steel, 0, 'jamais d’acier sur la rangée du bas');
    }
  }
  assert.deepEqual(levelLayout(9, 12, 6, rng(42)), levelLayout(9, 12, 6, rng(42)), 'reproductible à graine égale');
});

test('layout: bricks get tougher with the level, steel only from level 3', async () => {
  const { levelLayout, STEEL, rng } = await mod();
  const max = l => Math.max(...levelLayout(l, 16, 8, rng(7)).filter(b => b.hp !== STEEL).map(b => b.hp));
  assert.equal(max(1), 2); assert.equal(max(2), 2); assert.equal(max(4), 3);
  for (const l of [1, 2]) for (let s = 0; s < 20; s++) assert.ok(levelLayout(l, 16, 8, rng(s)).every(b => b.hp !== STEEL));
  let seen = false; for (let s = 0; s < 40 && !seen; s++) seen = levelLayout(8, 16, 8, rng(s)).some(b => b.hp === STEEL);
  assert.ok(seen, 'de l’acier finit par apparaître');
});

test('paddle bounce: centre goes straight up, edges tilt, speed is kept', async () => {
  const { paddleBounce, BREAKOUT } = await mod();
  const c = paddleBounce(0, 300);
  assert.ok(Math.abs(c.vx) < 1e-9); assert.equal(c.vy, -300);
  const r = paddleBounce(1, 300), l = paddleBounce(-1, 300);
  assert.ok(r.vx > 0 && l.vx < 0 && r.vy < 0 && l.vy < 0);
  assert.ok(Math.abs(Math.hypot(r.vx, r.vy) - 300) < 1e-6);
  assert.ok(Math.abs(Math.atan2(r.vx, -r.vy) * 180 / Math.PI - BREAKOUT.paddle.angle) < 1e-6);
  assert.deepEqual(paddleBounce(5, 300), paddleBounce(1, 300), 'décalage borné');
});

test('keepAngle: no near-horizontal ball, speed unchanged', async () => {
  const { keepAngle, BREAKOUT } = await mod();
  const v = keepAngle(400, -5);
  assert.ok(v.vy < 0 && v.vx > 0, 'mêmes sens');
  assert.ok(Math.abs(v.vy) >= BREAKOUT.ball.minVy * 400 - 1e-6);
  assert.ok(Math.abs(Math.hypot(v.vx, v.vy) - Math.hypot(400, -5)) < 1e-6);
  assert.deepEqual(keepAngle(100, 200), { vx: 100, vy: 200 }, 'angle correct : inchangé');
});

test('hitRect: no contact, then the shallowest side decides the bounce', async () => {
  const { hitRect } = await mod();
  const rect = { x: 100, y: 100, w: 28, h: 14 };
  assert.equal(hitRect(50, 50, 4, rect), null);
  assert.deepEqual(hitRect(110, 98, 4, rect), { axis: 'y', dir: -1, depth: 2 }, 'par-dessus');
  assert.equal(hitRect(110, 116, 4, rect).dir, 1, 'par-dessous');
  const side = hitRect(98, 107, 4, rect);
  assert.equal(side.axis, 'x'); assert.equal(side.dir, -1);
  assert.equal(hitRect(96.5, 97.5, 4, rect), null, 'coin effleuré sans contact');
});

test('eye zones: closed lid blocks, pupil ×2, iris ×1, sclera only bounces', async () => {
  const { eyeZone, eyeDamage } = await mod();
  const eye = { pupil: { x: 0, y: 0, r: 10 }, irisR: 30 };
  assert.equal(eyeZone(2, 2, eye), 'pupil');
  assert.equal(eyeZone(20, 0, eye), 'iris');
  assert.equal(eyeZone(50, 0, eye), 'sclera');
  assert.equal(eyeZone(0, 0, { ...eye, closure: 0.8 }), 'lid');
  assert.equal(eyeZone(0, 0, { ...eye, open: 0.2 }), 'lid');
  assert.deepEqual(['pupil', 'iris', 'sclera', 'lid'].map(eyeDamage), [2, 1, 0, 0]);
});

test('difficulty: faster balls and tougher, tearful eyes as levels go up', async () => {
  const { ballSpeed, eyeHp, tearDelay, BREAKOUT, colorFor } = await mod();
  assert.equal(ballSpeed(1), BREAKOUT.ball.speed);
  assert.ok(ballSpeed(5) > ballSpeed(2));
  assert.equal(ballSpeed(500), BREAKOUT.ball.max, 'plafonnée');
  assert.ok(ballSpeed(3, true) < ballSpeed(3), 'ralenti');
  assert.ok(eyeHp(4) > eyeHp(1));
  assert.equal(tearDelay(1), Infinity, 'pas de larmes au niveau 1');
  assert.ok(tearDelay(2) > tearDelay(6) && tearDelay(60) >= BREAKOUT.tears.everyMs[1]);
  assert.equal(colorFor(1), 'green');
});

test('score and combo: ×2 every 3 bricks without touching the paddle, capped', async () => {
  const { brickPoints, comboMul, clearBonus, pickDrop, DROPS, BREAKOUT } = await mod();
  assert.equal(brickPoints(1, 1), 10); assert.equal(brickPoints(3, 1), 30); assert.ok(brickPoints(1, 8) > brickPoints(1, 2), 'combo');
  assert.deepEqual([0, 1, 2, 3, 5, 6, 9].map(n => comboMul(n)), [1, 1, 1, 2, 2, 3, 4]);
  assert.equal(comboMul(10000), BREAKOUT.combo.max);
  assert.equal(brickPoints(2, 6), 10 * 2 * 3);
  assert.ok(clearBonus(3, 2) > clearBonus(1, 2));
  assert.equal(pickDrop(() => 0), DROPS[0].kind); assert.equal(pickDrop(() => 0.9999), DROPS.at(-1).kind);
});

test('glyph bricks: roles, binary solidity, split, bomb neighbours, scan row', async () => {
  const { decorate, levelLayout, rng, isBreakable, solidNow, splitBrick, blastNeighbours, scanRow, letterCount, STEEL } = await mod();
  const deco = decorate(levelLayout(6, 16, 8, rng(3)), 6, rng(3));
  const kinds = new Set(deco.map(b => b.kind));
  for (const k of ['n', 'bomb', 'bin', 'split']) assert.ok(kinds.has(k), `rôle ${k} présent au niveau 6`);
  assert.ok(deco.every(b => (b.kind === 'steel') === (b.hp === STEEL)));
  assert.equal(deco.filter(b => b.letter).length, letterCount(6));
  assert.ok(decorate(levelLayout(1, 12, 6, rng(1)), 1, rng(1)).every(b => b.kind !== 'bin' && b.kind !== 'split'), 'niveau 1 : pas de binaire ni de scission');
  assert.ok(solidNow({ kind: 'bin', bit: 0, hp: 1 }) && !solidNow({ kind: 'bin', bit: 1, hp: 1 }) && solidNow({ kind: 'steel', hp: STEEL }));
  assert.ok(isBreakable({ kind: 'bin', hp: 1 }) && !isBreakable({ kind: 'steel', hp: STEEL }) && !isBreakable({ kind: 'n', hp: 0 }));
  const halves = splitBrick({ c: 2, r: 1, hp: 0, kind: 'split', letter: true });
  assert.deepEqual(halves.map(h => [h.kind, h.hp, h.w, h.off, h.letter]), [['half', 1, 0.5, 0, false], ['half', 1, 0.5, 0.5, false]]);
  const grid = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) grid.push({ c, r, hp: 1 });
  const ctr = b => ({ x: b.c * 10 + 5, y: b.r * 5 + 2.5 });
  assert.equal(blastNeighbours(grid, grid[4], ctr, 10, 5).length, 8, 'la bombe du milieu touche ses 8 voisines');
  assert.equal(blastNeighbours(grid, grid[0], ctr, 10, 5).length, 3, 'en coin : 3');
  assert.equal(scanRow([{ r: 0, hp: 1, kind: 'n' }, { r: 1, hp: 1, kind: 'n' }, { r: 1, hp: 2, kind: 'n' }, { r: 2, hp: STEEL, kind: 'steel' }]), 1);
  assert.equal(scanRow([{ r: 0, hp: 1, kind: 'n' }, { r: 3, hp: 1, kind: 'n' }]), 3, 'à égalité : la plus basse');
  assert.equal(scanRow([]), -1);
});

test('letters: E-Y-E, O-M-N-I, S-C-A-N in order, wrong letter ignored', async () => {
  const { addLetter, wordShown, WORDS } = await mod();
  assert.deepEqual(WORDS.map(w => w.word), ['EYE', 'OMNI', 'SCAN']);
  let s = { wordIdx: 0, got: 0 };
  assert.equal(wordShown(0, 0), '_ _ _');
  s = addLetter(s.wordIdx, s.got, 'Y'); assert.equal(s.got, 0, 'mauvaise lettre');
  for (const l of 'EY') s = addLetter(s.wordIdx, s.got, l);
  assert.equal(wordShown(s.wordIdx, s.got), 'E Y _');
  s = addLetter(s.wordIdx, s.got, 'E');
  assert.equal(s.done.power, 'laser'); assert.deepEqual([s.wordIdx, s.got], [1, 0]);
  for (const l of 'OMN') s = addLetter(s.wordIdx, s.got, l);
  assert.equal(addLetter(s.wordIdx, s.got, 'I').done.power, 'magnet');
  assert.equal(addLetter(2, 3, 'N').done.power, 'scan'); assert.equal(addLetter(2, 3, 'N').wordIdx, 0, 'on reboucle');
});

test('gaze beam: starts at level 3, follows the paddle at bounded speed, melts it down to a minimum', async () => {
  const { stareDelay, beamStep, beamSpeed, meltedChars, BREAKOUT } = await mod();
  assert.equal(stareDelay(1), Infinity); assert.equal(stareDelay(2), Infinity);
  assert.ok(Number.isFinite(stareDelay(5)), 'boss : il fixe aussi');
  assert.ok(stareDelay(3) > stareDelay(12) && stareDelay(100) >= BREAKOUT.stare.everyMs[1]);
  assert.equal(beamStep(0, 10, 1000, 100), 10, 'cible proche : atteinte');
  assert.equal(beamStep(0, 500, 100, 1000), 100, 'vitesse bornée : bouger le sème');
  assert.equal(beamStep(0, -500, 100, 1000), -100);
  assert.ok(beamSpeed(10) > beamSpeed(1));
  assert.equal(meltedChars(9, 0), 9);
  assert.equal(meltedChars(9, BREAKOUT.stare.meltMs * 2 + 1), 7);
  assert.equal(meltedChars(9, 1e9), BREAKOUT.stare.minChars);
});

test('boss every 5 levels: rotating ring of bricks, tougher each time', async () => {
  const { isBoss, bossHp, ringLayout, rng, STEEL } = await mod();
  assert.deepEqual([1, 4, 5, 9, 10].map(isBoss), [false, false, true, false, true]);
  assert.ok(bossHp(10) > bossHp(5));
  const ring = ringLayout(5, 20, 26, rng(2));
  assert.equal(ring.filter(b => b.ring === 0).length, 20); assert.equal(ring.filter(b => b.ring === 1).length, 26);
  assert.ok(ring.every(b => b.a >= 0 && b.a < Math.PI * 2));
  assert.ok(!ring.some(b => b.hp === STEEL), '1er boss : pas d’acier');
  assert.ok(ringLayout(10, 20, 26, rng(2)).some(b => b.kind === 'steel'), 'acier dès le 2e boss');
  assert.ok(ring.some(b => b.letter), 'des lettres dans l’anneau');
});

test('record: kept under the historical key breakoutBest', async () => {
  const reg = await import('../public/easter-egg/arcade/registry.js');
  assert.equal(reg.bestKey('breakout'), 'breakoutBest');
  assert.equal(reg.byId('breakout').title, 'IRIS.BREAKER');
  for (const c of ['./breakout', './casse-brique', './iris']) assert.equal(reg.parseCommand(c)?.id, 'breakout');
});

test('integration: lazy-loaded by the voice terminal, built on the arcade engine, no network', () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /breakout: \(\) => import\('\.\.\/easter-egg\/breakout\/game\.js'\)/);
  assert.doesNotMatch(voice, /^import .*breakout/m, 'jamais importé statiquement');
  const game = read('public/easter-egg/breakout/game.js');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(opts\)/);
  assert.match(game, /launchArcadeGame\(/);
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
});
