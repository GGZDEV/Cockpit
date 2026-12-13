'use strict';
// CO-112 : « RÉTINE » (arcade cachée) — façon Missile Command contre l’œil : règles pures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mod = () => import('../public/easter-egg/retina/rules.js');

test('waves get bigger and faster, then level off', async () => {
  const { waveSize, codeSpeed, burstDelay, curve, RETINA } = await mod();
  assert.equal(waveSize(1), RETINA.code.wave1);
  assert.ok(waveSize(5) > waveSize(2));
  const mid = () => 0.5;
  assert.ok(codeSpeed(8, mid) > codeSpeed(1, mid));
  assert.ok(codeSpeed(200, mid) <= RETINA.code.speed[1] * 1.15 + 1e-9, 'vitesse plafonnée');
  assert.ok(burstDelay(10) < burstDelay(1));
  assert.ok(curve(1) === 0 && curve(50) < 1);
});

test('code kinds unlock with the waves', async () => {
  const { codeKind } = await mod();
  const kinds = w => new Set(Array.from({ length: 200 }, (_, i) => codeKind(w, () => i / 200)));
  assert.deepEqual([...kinds(1)], ['code']);
  assert.ok(kinds(3).has('split') && !kinds(3).has('worm'));
  assert.ok(kinds(4).has('worm'));
  assert.ok(kinds(6).has('bomb'));
});

test('blast grows, holds, shrinks, ends', async () => {
  const { blastRadius, blastDone, RETINA } = await mod();
  const { growMs, holdMs, shrinkMs, r } = RETINA.blast;
  assert.equal(blastRadius(0), 0);
  assert.ok(blastRadius(growMs / 2) > 0 && blastRadius(growMs / 2) < r);
  assert.equal(blastRadius(growMs + holdMs / 2), r);
  assert.ok(blastRadius(growMs + holdMs + shrinkMs / 2) < r);
  assert.equal(blastRadius(growMs + holdMs + shrinkMs + 1), 0);
  assert.equal(blastDone(growMs + holdMs + shrinkMs), true);
});

test('aim, silo choice and targets', async () => {
  const { aim, pickSilo, pickTarget } = await mod();
  const v = aim(0, 0, 300, 400, 500);
  assert.ok(Math.abs(Math.hypot(v.vx, v.vy) - 500) < 1e-9);
  assert.equal(Math.round(v.ms), 1000);
  const silos = [{ x: 0, ammo: 3 }, { x: 500, ammo: 0 }, { x: 1000, ammo: 1 }];
  assert.equal(pickSilo(silos, 600), 2, 'le plus proche avec des munitions');
  assert.equal(pickSilo(silos, 100), 0);
  assert.equal(pickSilo(silos.map(s => ({ ...s, ammo: 0 })), 100), -1);
  const cells = [{ alive: false }, { alive: true, id: 'a' }];
  assert.equal(pickTarget(cells, [], () => 0.9).id, 'a', 'jamais une cellule morte');
});

test('scoring: chain multiplier, wave bonus, extra cells', async () => {
  const { codePoints, waveBonus, cellsEarned, RETINA } = await mod();
  assert.equal(codePoints('code', 1), RETINA.score.code);
  assert.equal(codePoints('code', 3), RETINA.score.code * 3);
  assert.ok(codePoints('bomb') > codePoints('worm') && codePoints('worm') > codePoints('code'));
  assert.equal(waveBonus(2, 6, 10), (6 * RETINA.score.cell + 10 * RETINA.score.ammo) * 2);
  assert.equal(waveBonus(9, 1, 0), RETINA.score.cell * 5, 'multiplicateur plafonné');
  assert.equal(cellsEarned(9900, 10100), 1);
  assert.equal(cellsEarned(100, 200), 0);
});

test('integration: built on the arcade kit, no network', () => {
  const game = fs.readFileSync(path.join(__dirname, '..', 'public/easter-egg/retina/game.js'), 'utf8');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(opts\)/);
  assert.match(game, /custom: \[/, 'personnalisation propre au jeu');
  assert.doesNotMatch(game, /fetch\(|\/api\//);
});
