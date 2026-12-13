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

test('score, drops and state machine', async () => {
  const { brickPoints, clearBonus, pickDrop, DROPS, canGo } = await mod();
  assert.equal(brickPoints(1, 1), 10); assert.equal(brickPoints(3, 1), 30); assert.ok(brickPoints(1, 8) > brickPoints(1, 2), 'combo');
  assert.ok(clearBonus(3, 2) > clearBonus(1, 2));
  assert.equal(pickDrop(() => 0), DROPS[0].kind); assert.equal(pickDrop(() => 0.9999), DROPS.at(-1).kind);
  assert.ok(canGo('intro', 'serve') && canGo('serve', 'play') && canGo('play', 'serve') && canGo('play', 'clear'));
  assert.ok(canGo('clear', 'serve') && canGo('play', 'defeat') && canGo('defeat', 'serve') && canGo('defeat', 'outro'));
  assert.ok(!canGo('defeat', 'play') && !canGo('outro', 'serve'));
});

test('record: its own key, separate from the Boss Eye record', async () => {
  const { best, saveBest, BEST_KEY } = await mod();
  const boss = await import('../public/easter-egg/boss-eye/trigger.js');
  const ls = memStore();
  assert.deepEqual(best(ls), { score: 0, phase: 0 });
  assert.equal(saveBest({ score: 1200, level: 3 }, ls).record, true);
  assert.equal(saveBest({ score: 900, level: 5 }, ls).record, false);
  assert.deepEqual(JSON.parse(ls.m.get(BEST_KEY)), { score: 1200, phase: 3 });
  assert.equal(BEST_KEY, 'breakoutBest');
  assert.deepEqual(boss.best(ls), { score: 0, phase: 0 }, 'le record du Boss Eye n’est pas touché');
});

test('integration: ./breakout in the voice terminal, lazy-loaded, no static import, Boss Eye base reused', () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /'\.\/breakout'/);
  assert.match(voice, /await import\('\.\.\/easter-egg\/breakout\/game\.js'\)/);
  assert.doesNotMatch(voice, /^import .*breakout/m, 'jamais importé statiquement');
  const game = read('public/easter-egg/breakout/game.js');
  for (const m of ['pool.js', 'sfx.js', 'look.js', 'bossConfig.js']) assert.match(game, new RegExp(`from '\\.\\./boss-eye/${m.replace('.', '\\.')}'`), m);
  assert.match(game, /eye\.control\(null\)/, 'rend l’œil à l’agent en sortant');
  assert.match(game, /removeEventListener\('keydown', onKey, true\)/);
  assert.match(game, /stopImmediatePropagation/, 'Échap ne ferme pas la vue pendant le jeu');
  assert.doesNotMatch(game, /fetch\(|\/api\//, 'aucun appel réseau');
});
