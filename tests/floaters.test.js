'use strict';
// CO-112 : « CORPS.FLOTTANTS » — asteroids dans un globe oculaire (règles pures, intégration au moteur de l’arcade).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/floaters/rules.js');
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

test('disc wrap: leaving at θ comes back at θ+π, just inside the ring', async () => {
  const { wrapDisc } = await mod();
  assert.equal(wrapDisc(150, 100, 100, 100, 100), null, 'dedans : inchangé');
  const w = wrapDisc(205, 100, 100, 100, 100);
  assert.ok(w.x < 100 && Math.abs(w.y - 100) < 1e-9, 'côté opposé');
  assert.ok(Math.abs(Math.hypot(w.x - 100, w.y - 100) - 99) < 1e-9);
  const d = wrapDisc(100 + 80, 100 + 80, 100, 100, 100);
  assert.ok(d.x < 100 && d.y < 100, 'diagonale renvoyée en diagonale opposée');
});

test('black hole: pulls toward the pupil, stronger when close, capped near the centre', async () => {
  const { gravity, FLOAT } = await mod();
  const far = gravity(0, 0, 200, 0, 300), near = gravity(150, 0, 200, 0, 300);
  assert.ok(far.ax > 0 && Math.abs(far.ay) < 1e-9, 'vers la pupille');
  assert.ok(near.ax > far.ax * 4, 'plus fort près du trou');
  const inside = gravity(199, 0, 200, 0, 300), cap = gravity(200 - FLOAT.gravity.near * 300, 0, 200, 0, 300);
  assert.ok(Math.abs(inside.ax - cap.ax) < 1e-9, 'plafonné sous la distance minimale');
  assert.ok(Math.abs(gravity(0, 0, 200, 0, 300, 0.5).ax - far.ax / 2) < 1e-9, 'proportionnel à la masse');
});

test('split: two faster shards on either side of the original heading', async () => {
  const { splitVel } = await mod();
  const [a, b] = splitVel(100, 0, () => 0.5);
  assert.ok(a.vy < 0 && b.vy > 0 && a.vx > 0 && b.vx > 0);
  assert.ok(Math.hypot(a.vx, a.vy) > 100 && Math.abs(Math.hypot(a.vx, a.vy) - Math.hypot(b.vx, b.vy)) < 1e-9);
  assert.ok(Math.hypot(...Object.values(splitVel(0, 0, () => 0)[0])) >= 30, 'un corps immobile éclate quand même');
});

test('precision: hits build the multiplier, a lost bullet halves the streak', async () => {
  const { streakAfter, multFor, FLOAT } = await mod();
  let s = 0; for (let i = 0; i < 7; i++) s = streakAfter(s, true);
  assert.equal(s, 7); assert.equal(multFor(s), 3);
  s = streakAfter(s, false); assert.equal(s, 3); assert.equal(multFor(s), 2);
  assert.equal(streakAfter(1, false), 0);
  assert.equal(multFor(1000), FLOAT.mult.max, 'plafonné');
});

test('score: smaller bodies are worth more, swallowing beats shooting, extra life every 10 000', async () => {
  const { bodyPoints, swallowPoints, livesEarned, waveBonus } = await mod();
  assert.deepEqual([3, 2, 1].map(s => bodyPoints(s)), [20, 50, 100]);
  assert.equal(bodyPoints(1, 4), 400, 'taille × multiplicateur');
  for (const s of [1, 2, 3]) assert.ok(swallowPoints(s, 2) > bodyPoints(s, 2));
  assert.equal(livesEarned(9900, 10100), 1); assert.equal(livesEarned(100, 25000), 2); assert.equal(livesEarned(10100, 10200), 0);
  assert.ok(waveBonus(5, 3) > waveBonus(1, 1));
});

test('waves: more bodies, hunters from wave 3, shooting filaments from wave 4', async () => {
  const { waveSpec, shooterDelay, FLOAT } = await mod();
  assert.deepEqual(waveSpec(1), { big: 3, hunters: 0, shooters: 0, speed: 1 });
  assert.ok(waveSpec(3).hunters > 0 && waveSpec(3).shooters === 0);
  assert.ok(waveSpec(4).shooters > 0);
  assert.ok(waveSpec(40).big <= 9 && waveSpec(40).hunters <= 4 && waveSpec(40).speed <= 1.7, 'plafonds');
  assert.ok(shooterDelay(4) > shooterDelay(12) && shooterDelay(100) >= FLOAT.shooter.everyMs[1]);
});

test('drops, hyperspace and spawn points', async () => {
  const { pickDrop, hyperSpot, edgeSpawn, FLOAT } = await mod();
  assert.equal(pickDrop(1, () => 0), null, 'jamais par un petit corps');
  assert.equal(pickDrop(3, seq(0, 0)), 'tear'); assert.equal(pickDrop(3, seq(0, 0.99)), 'slow');
  assert.equal(pickDrop(3, () => 0.5), null);
  for (let i = 0; i < 50; i++) { const p = hyperSpot(0, 0, 100); assert.ok(Math.hypot(p.x, p.y) <= 100 * FLOAT.hyper.reach + 1e-9); }
  const e = edgeSpawn(0, 0, 100, 0, 60, () => 0.5);
  assert.ok(e.y < 0, 'loin du vaisseau (côté opposé)');
});

test('touch aim: auto-fire only with a body in the cone; shortest turn', async () => {
  const { inCone, turnToward } = await mod();
  assert.ok(inCone(0, 0, 0, 200, 10, 400));
  assert.ok(!inCone(0, 0, 0, 0, 200, 400), 'sur le côté');
  assert.ok(!inCone(0, 0, 0, 600, 0, 400), 'hors de portée');
  assert.ok(Math.abs(turnToward(3, -3, 0.1) - 3.1) < 1e-9, 'passe par π');
  assert.equal(turnToward(0, 0.05, 0.1), 0.05);
});

test('integration: built on the arcade kit, exports launch, no network', () => {
  const game = read('public/easter-egg/floaters/game.js');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/);
  assert.match(game, /export function launch\(/);
  assert.match(game, /id: 'floaters'/);
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
  assert.match(read('public/voice/voice.js'), /floaters: \(\) => import\('\.\.\/easter-egg\/floaters\/game\.js'\)/);
});
