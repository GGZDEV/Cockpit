'use strict';
// CO-112 : « HYPNOSE » (arcade cachée) — Simon contre l’œil : règles pures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mod = () => import('../public/easter-egg/simon/rules.js');

test('zones: 4, then 6, then 8; keys map to zones; mirror swaps left and right', async () => {
  const { zoneCount, zonesFor, zoneForCode, mirrorZone, SIMON } = await mod();
  assert.equal(zoneCount(1), 4); assert.equal(zoneCount(SIMON.sixFrom), 6); assert.equal(zoneCount(SIMON.eightFrom), 8);
  assert.deepEqual(zonesFor(1), ['up', 'right', 'down', 'left']);
  assert.equal(zoneForCode('ArrowUp'), 'up'); assert.equal(zoneForCode('KeyA'), 'left'); assert.equal(zoneForCode('KeyX'), null);
  assert.equal(mirrorZone('left'), 'right'); assert.equal(mirrorZone('ul'), 'ur'); assert.equal(mirrorZone('up'), 'up');
});

test('rounds get longer and faster', async () => {
  const { seqLength, stepMs, inputTimeout } = await mod();
  assert.equal(seqLength(1), 2); assert.equal(seqLength(5), 6);
  assert.ok(stepMs(10) < stepMs(1)); assert.ok(inputTimeout(10) < inputTimeout(1));
});

test('never the same zone three times in a row', async () => {
  const { nextZone } = await mod();
  for (let i = 0; i < 50; i++) assert.notEqual(nextZone(1, ['up', 'up'], () => 0), 'up');
});

test('tricks: none early, never twice in a row; expected answer per trick', async () => {
  const { trickFor, expected, TRICKS } = await mod();
  assert.equal(trickFor(1, () => 0), null);
  for (let i = 0; i < 40; i++) { const t = trickFor(12, () => (i % 10) / 10, 'reverse'); assert.notEqual(t, 'reverse'); if (t) assert.ok(TRICKS[t]); }
  assert.deepEqual(expected(['up', 'left'], 'reverse'), ['left', 'up']);
  assert.deepEqual(expected(['up', 'left'], 'mirror'), ['up', 'right']);
  assert.deepEqual(expected(['up', 'left'], null), ['up', 'left']);
});

test('playback: decoy is extra and flagged, silence hides one light', async () => {
  const { playback } = await mod();
  const seq = ['up', 'left', 'down'];
  const d = playback(seq, 'decoy', 5, () => 0.4);
  assert.equal(d.length, 4); assert.equal(d.filter(s => s.decoy).length, 1);
  assert.deepEqual(d.filter(s => !s.decoy).map(s => s.zone), seq);
  const s = playback(seq, 'silence', 8, () => 0.1);
  assert.equal(s.filter(x => !x.light).length, 1);
});

test('answers and scoring', async () => {
  const { check, multFor, speedBonus, elementPoints, roundBonus, SIMON } = await mod();
  assert.equal(check(['up', 'left'], 0, 'up'), 'ok'); assert.equal(check(['up', 'left'], 1, 'left'), 'done'); assert.equal(check(['up'], 0, 'down'), 'wrong');
  assert.equal(multFor(0), 1); assert.equal(multFor(1e6), SIMON.score.maxMult);
  assert.equal(speedBonus(0), SIMON.score.speed); assert.equal(speedBonus(1e6), 0);
  assert.ok(elementPoints(200, 12) > elementPoints(2000, 0));
  assert.equal(roundBonus(3, true, 'mirror'), SIMON.score.perfect * 3 + SIMON.score.trick);
});

test('integration: built on the arcade kit, no network', () => {
  const game = fs.readFileSync(path.join(__dirname, '..', 'public/easter-egg/simon/game.js'), 'utf8');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/); assert.match(game, /export function launch\(opts\)/);
  assert.match(game, /custom: \[/); assert.doesNotMatch(game, /fetch\(|\/api\//);
});
