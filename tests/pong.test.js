'use strict';
// CO-112 : « PING-ŒIL » (arcade cachée) — pong vertical contre l’œil : règles pures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mod = () => import('../public/easter-egg/pong/rules.js');

test('the eye improves with each level and unlocks attacks', async () => {
  const { eyeLevel, attackFor } = await mod();
  const a = eyeLevel(1), b = eyeLevel(5);
  assert.ok(b.speed > a.speed && b.thinkMs < a.thinkMs && b.spinAware > a.spinAware);
  assert.deepEqual(a.attacks, []); assert.equal(attackFor(1, () => 0), null);
  assert.ok(b.attacks.length >= 2); assert.ok(b.attacks.includes(attackFor(5, () => 0)));
});

test('prediction: straight lines and wall bounces are exact, spin fools it', async () => {
  const { predict } = await mod();
  const straight = predict({ x: 50, y: 100, vx: 0, vy: -100 }, 0, 0, 100);
  assert.ok(Math.abs(straight.x - 50) < 0.5 && Math.abs(straight.t - 1) < 0.01 && straight.bounces === 0);
  const bounce = predict({ x: 90, y: 100, vx: 50, vy: -100 }, 0, 0, 100);
  assert.ok(Math.abs(bounce.x - 60) < 1, `rebond : ${bounce.x}`); assert.equal(bounce.bounces, 1);
  assert.equal(predict({ x: 0, y: 100, vx: 0, vy: 100 }, 0, 0, 100), null, 'balle qui s’éloigne');
  const ball = { x: 50, y: 100, vx: 0, vy: -100, spin: 200 };
  const blind = predict(ball, 0, 0, 1000, 0), real = predict(ball, 0, 0, 1000, 1);
  assert.ok(real.x - blind.x > 20, 'l’effet courbe la balle hors de sa prédiction');
});

test('paddle bounce keeps speed and enough vertical, transfers spin', async () => {
  const { paddleBounce, PONG } = await mod();
  for (const off of [-1, -0.3, 0, 0.7, 1]) {
    const v = paddleBounce(off, 400, -1, 900);
    assert.ok(Math.abs(Math.hypot(v.vx, v.vy) - 400) < 1e-6); assert.ok(v.vy < 0);
    assert.ok(Math.abs(v.vy) >= 400 * Math.cos(PONG.angle * Math.PI / 180) - 1e-6);
  }
  assert.ok(paddleBounce(0, 400, -1, 300).spin > 0); assert.equal(paddleBounce(0, 400, -1, 1e6).spin, PONG.spin.max);
});

test('charge and ball speed', async () => {
  const { chargeLevel, chargedSpeed, ballSpeed, PONG } = await mod();
  assert.equal(chargeLevel(0), 0); assert.equal(chargeLevel(1e6), 1);
  assert.ok(chargedSpeed(1, 1, true) > chargedSpeed(1, 1) && chargedSpeed(1, 1) > chargedSpeed(1, 0));
  assert.ok(ballSpeed(1, 10) > ballSpeed(1, 0)); assert.equal(ballSpeed(50, 100), PONG.ball.max);
});

test('scoring: rally multiplier, trick bonuses, set bonus and winner', async () => {
  const { rallyMult, goalPoints, setBonus, setWinner, PONG } = await mod();
  assert.equal(rallyMult(0), 1); assert.equal(rallyMult(1000), 6);
  const plain = goalPoints({ set: 1 }), fancy = goalPoints({ set: 2, hits: 6, spin: 500, bounces: 2, charged: true, perfect: true, blink: true });
  assert.equal(plain.total, PONG.score.goal);
  assert.ok(fancy.total > plain.total * 5); assert.equal(fancy.total, fancy.parts.reduce((a, [, p]) => a + p, 0));
  assert.ok(setBonus(1, 0) > setBonus(1, 4));
  assert.equal(setWinner({ me: 5, eye: 2 }), 'me'); assert.equal(setWinner({ me: 1, eye: 5 }), 'eye'); assert.equal(setWinner({ me: 4, eye: 4 }), null);
});

test('integration: built on the arcade kit, no network', () => {
  const game = fs.readFileSync(path.join(__dirname, '..', 'public/easter-egg/pong/game.js'), 'utf8');
  assert.match(game, /from '\.\.\/arcade\/kit\.js'/); assert.match(game, /export function launch\(opts\)/);
  assert.match(game, /custom: \[/); assert.doesNotMatch(game, /fetch\(|\/api\//);
});
