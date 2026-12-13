'use strict';
// CO-112 : « NERF.OPTIQUE » — snake qui fuit le regard (règles pures, intégration paresseuse).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/snake/rules.js');
const rng = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('turn queue: two turns ahead, no U-turn, no repeat', async () => {
  const { queueTurn, relTurn } = await mod();
  assert.deepEqual(queueTurn([], 3, 1), [], 'demi-tour refusé');
  assert.deepEqual(queueTurn([], 1, 1), [], 'même sens ignoré');
  assert.deepEqual(queueTurn([], 0, 1), [0]);
  assert.deepEqual(queueTurn([0], 3, 1), [0, 3], 'haut puis gauche : virage en U rapide permis');
  assert.deepEqual(queueTurn([0, 3], 2, 1), [0, 3], 'file pleine');
  assert.deepEqual(queueTurn([0], 2, 1), [0], 'demi-tour par rapport au dernier virage prévu');
  assert.equal(relTurn([], 1, 'left'), 0); assert.equal(relTurn([], 1, 'right'), 2); assert.equal(relTurn([2], 1, 'right'), 3);
});

test('collision: walls, obstacles, own body — the leaving tail is free', async () => {
  const { collision } = await mod();
  const body = [[3, 3], [2, 3], [2, 4], [3, 4]];
  assert.equal(collision(-1, 3, body, 10, 10), 'wall');
  assert.equal(collision(10, 3, body, 10, 10), 'wall');
  assert.equal(collision(5, 5, body, 10, 10, new Set([55])), 'wall');
  assert.equal(collision(2, 4, body, 10, 10), 'self');
  assert.equal(collision(3, 4, body, 10, 10), null, 'la queue s’en va');
  assert.equal(collision(3, 4, body, 10, 10, new Set(), true), 'self', 'sauf si le serpent grandit');
  assert.equal(collision(4, 3, body, 10, 10), null);
});

test('gaze: disc corrected for 2:1 cells; burn fills in light, cools outside', async () => {
  const { inGaze, burnStep, SNAKE } = await mod();
  const gz = { x: 10, y: 10, r: 3 };
  assert.ok(inGaze(10, 12, gz, 1.2)); assert.ok(!inGaze(10, 14, gz, 1.2));
  assert.ok(inGaze(12, 10, gz, 1.2) && !inGaze(13, 10, gz, 1.2), 'plus étroit en colonnes');
  let b = 0, full = false;
  for (let t = 0; t < SNAKE.burn.fillMs + 50 && !full; t += 16) ({ burn: b, full } = burnStep(b, true, 16));
  assert.ok(full && b === 1);
  assert.ok(burnStep(0.5, false, 100).burn < 0.5); assert.equal(burnStep(0, false, 100).burn, 0);
});

test('burnt tail: loses segments, dies when too short', async () => {
  const { burnTail, SNAKE } = await mod();
  assert.deepEqual(burnTail(10), { len: 10 - SNAKE.burn.cut, dead: false });
  assert.equal(burnTail(SNAKE.minLen + SNAKE.burn.cut).dead, false);
  assert.equal(burnTail(SNAKE.minLen + SNAKE.burn.cut - 1).dead, true);
});

test('stealth multiplier climbs out of sight and is capped; points scale with it', async () => {
  const { stealthMult, dataPoints, SNAKE } = await mod();
  assert.equal(stealthMult(0), 1);
  assert.equal(stealthMult(SNAKE.stealth.everyMs), 1.5);
  assert.equal(stealthMult(1e9), SNAKE.stealth.max);
  assert.equal(dataPoints('data', 2), 2 * SNAKE.score.data);
  assert.equal(dataPoints('gold', 1), SNAKE.score.gold);
});

test('progression: levels, faster steps, faster and twin gaze, obstacles', async () => {
  const { levelFor, stepMs, gazeSpeed, gazeCount, obstacleCount, SNAKE } = await mod();
  assert.equal(levelFor(0), 1); assert.equal(levelFor(SNAKE.perLevel), 2);
  assert.ok(stepMs(5) < stepMs(1) && stepMs(99) >= SNAKE.stepMs[1]);
  assert.ok(gazeSpeed(6) > gazeSpeed(1));
  assert.equal(gazeCount(SNAKE.gaze.twinFrom - 1), 1); assert.equal(gazeCount(SNAKE.gaze.twinFrom), 2);
  assert.equal(obstacleCount(1), 0); assert.ok(obstacleCount(4) > obstacleCount(2)); assert.equal(obstacleCount(99), SNAKE.obstacles.max);
});

test('placement: free cells and obstacles avoid what is taken and the head; reproducible', async () => {
  const { freeCell, obstacle, rollBonus } = await mod();
  const taken = new Set([0, 1, 2, 3, 4, 5]);
  for (let s = 1; s < 30; s++) {
    const c = freeCell(10, 8, taken, rng(s), [5, 4], 3);
    assert.ok(!taken.has(c[1] * 10 + c[0]) && Math.abs(c[0] - 5) + Math.abs(c[1] - 4) >= 3);
    const o = obstacle(20, 15, taken, rng(s), [10, 7]);
    assert.ok(o.length >= 2 && o.length <= 4 && o.every(i => !taken.has(i) && Math.abs(i % 20 - 10) + Math.abs(Math.floor(i / 20) - 7) >= 5));
  }
  assert.equal(freeCell(2, 2, new Set([0, 1, 2]), rng(1))[0], 1, 'dernière case');
  assert.equal(freeCell(1, 1, new Set([0]), rng(1)), null);
  assert.deepEqual(obstacle(20, 15, taken, rng(9)), obstacle(20, 15, taken, rng(9)));
  const r = rng(11), kinds = new Set(Array.from({ length: 300 }, () => rollBonus(r)));
  for (const k of ['gold', 'lens', 'bomb', null]) assert.ok(kinds.has(k), String(k));
});

test('moveGaze: bounded speed, lands on target', async () => {
  const { moveGaze } = await mod();
  const gz = { x: 0, y: 0, tx: 10, ty: 0 };
  assert.equal(moveGaze(gz, 1000, 4), false); assert.ok(Math.abs(gz.x - 4) < 1e-9);
  assert.equal(moveGaze(gz, 2000, 4), true); assert.equal(gz.x, 10);
});

test('integration: built on the arcade kit, lazy, no network', () => {
  const game = read('public/easter-egg/snake/game.js');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(/);
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
  assert.match(game, /ctl\.gaze = /, 'l’œil regarde là où est le regard');
  assert.match(read('public/voice/voice.js'), /snake: \(\) => import\('\.\.\/easter-egg\/snake\/game\.js'\)/);
});
