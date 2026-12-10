'use strict';
// CO-100 : easter egg « Boss Eye » — déclencheur, règles de dégâts, phases, machine à états, intégration paresseuse.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = f => import('../public/easter-egg/boss-eye/' + f + '.js');

test('trigger: 10 clicks on the pupil, each under 1.2 s apart, fire once', async () => {
  const { createTrigger, stageFor } = await mod('trigger');
  const t = createTrigger();
  let r;
  for (let i = 0; i < 9; i++) { r = t.click(true, i * 1000); assert.equal(r.fire, false); }
  assert.equal(r.count, 9); assert.equal(r.stage, 2);
  r = t.click(true, 9 * 1000);
  assert.equal(r.fire, true); assert.equal(r.count, 10); assert.equal(t.count, 0, 'remis à zéro après le lancement');
  assert.deepEqual([1, 3, 4, 6, 7, 9, 10].map(stageFor), [0, 0, 1, 1, 2, 2, 3]);
});

test('trigger: a click off the pupil or a pause over 1.2 s resets the count', async () => {
  const { createTrigger } = await mod('trigger');
  const t = createTrigger();
  for (let i = 0; i < 6; i++) t.click(true, i * 500);
  assert.equal(t.click(false, 3100).count, 0, 'clic hors pupille');
  assert.equal(t.click(true, 3300).count, 1);
  t.click(true, 3800);
  assert.equal(t.click(true, 3800 + 1201).count, 1, 'délai trop long : on recommence à 1');
  assert.equal(t.click(true, 3800 + 1201 + 1200).count, 2, '1,2 s pile passe encore');
});

test('trigger: unlock flag lives in localStorage.bossEyeUnlocked', async () => {
  const { unlocked, unlock } = await mod('trigger');
  const store = new Map(); const ls = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  assert.equal(unlocked(ls), false); unlock(ls);
  assert.equal(store.get('bossEyeUnlocked'), 'true'); assert.equal(unlocked(ls), true);
});

test('damage: blink absorbs everything, pupil ×2, iris ×1, sclera 0', async () => {
  const { zoneAt, damageFor } = await mod('rules');
  const { BOSS } = await mod('bossConfig');
  const eye = { gaze: [0, -1], pupil: 0.3, open: 1, closure: 0 };
  assert.equal(zoneAt(0, eye), 'pupil');
  assert.equal(zoneAt(0.3, eye), 'iris');
  assert.equal(zoneAt(0.7, eye), 'sclera');
  assert.equal(zoneAt(1.2, eye), 'miss');
  assert.equal(zoneAt(0, { ...eye, closure: 0.9 }), 'lid', 'clignement');
  assert.equal(zoneAt(0.42, { ...eye, gaze: [1, 0] }), 'pupil', 'la pupille suit le regard');
  assert.equal(damageFor('pupil'), BOSS.shotDamage * 2);
  assert.equal(damageFor('iris'), BOSS.shotDamage);
  assert.equal(damageFor('sclera'), 0);
  assert.equal(damageFor('lid'), 0);
  assert.equal(damageFor('pupil', { invulnerable: true }), 0, 'transitions : invulnérable');
});

test('phases: thresholds at 150 and 50 HP, victory at 0, only enabled phases', async () => {
  const { phaseFor, afterHit } = await mod('rules');
  const all = { enabled: 3 };
  assert.deepEqual([300, 151, 150, 51, 50, 1].map(hp => phaseFor(hp, all)), [1, 1, 2, 2, 3, 3]);
  assert.equal(afterHit('phase1', 151, all), 'phase1');
  assert.equal(afterHit('phase1', 150, all), 'transition2');
  assert.equal(afterHit('phase2', 50, all), 'phase3');
  assert.equal(afterHit('phase3', 0, all), 'victory');
  // Livraison actuelle : phase 1 seule, elle va jusqu’à 0 PV.
  assert.equal(phaseFor(20, { enabled: 1 }), 1);
  assert.equal(afterHit('phase1', 100, { enabled: 1 }), 'phase1');
  assert.equal(afterHit('phase1', 0, { enabled: 1 }), 'victory');
});

test('state machine follows idle → arming → intro → phases → victory | defeat → outro → idle', async () => {
  const { canGo } = await mod('rules');
  for (const [a, b] of [['idle', 'arming'], ['arming', 'intro'], ['intro', 'phase1'], ['phase1', 'transition2'], ['transition2', 'phase2'], ['phase2', 'phase3'], ['phase3', 'victory'], ['phase1', 'defeat'], ['defeat', 'intro'], ['victory', 'outro'], ['outro', 'idle']]) assert.ok(canGo(a, b), `${a} → ${b}`);
  for (const [a, b] of [['idle', 'phase1'], ['victory', 'phase1'], ['phase1', 'phase3'], ['outro', 'phase1']]) assert.ok(!canGo(a, b), `${a} ↛ ${b}`);
});

test('HUD, rank and pool', async () => {
  const { hpBar, hudFields, rankFor } = await mod('rules');
  const { createPool } = await mod('pool');
  assert.equal(hpBar(212), 'AGENT.EYE  [██████████████░░░░░░]  212/300');
  assert.deepEqual(hudFields({ lives: 2, score: 4250, combo: 7, shots: 100, hits: 64, phase: 2, ms: 102000 }).map(f => f[1]), ['♥♥♡', '004250', 'x7', '64%', '2/3', '01:42']);
  assert.equal(rankFor({ accuracy: 0.6, hitsTaken: 0 }), 'S');
  assert.equal(rankFor({ accuracy: 0.6, hitsTaken: 1 }), 'A');
  assert.equal(rankFor({ accuracy: 0.1, hitsTaken: 2 }), 'B');
  assert.equal(rankFor({ accuracy: 0.9, hitsTaken: 3 }), 'C');
  const pool = createPool(3, () => ({ x: 0 })), first = pool.items[0];
  for (let i = 0; i < 5; i++) pool.spawn(o => { o.x = i; });
  assert.equal(pool.count(), 3); assert.equal(pool.items.length, 3, 'aucune allocation au-delà de la taille');
  assert.equal(pool.items[0], first);
});

test('patterns are declarative and spawn bullets', async () => {
  const { PATTERNS, PHASE_PATTERNS, pickPattern } = await mod('patterns');
  let n = 0, lasers = 0;
  const api = { W: 1200, H: 800, eye: { cx: 600, cy: 160, scale: 120 }, player: { x: 300, y: 700 }, rand: Math.random, bullet: () => n++, laser: () => lasers++ };
  for (const name of PHASE_PATTERNS[1]) {
    const p = PATTERNS[name], s = {};
    assert.ok(p.telegraph >= 500 && p.telegraph <= 800, `${name} : télégraphie 0,5–0,8 s`);
    assert.ok(p.duration > 0 && typeof p.spawn === 'function');
    p.setup(api, s); assert.ok(Array.isArray(s.look));
    for (let t = 0; t <= p.duration; t += 1000 / 60) p.spawn(t, api, s);
  }
  assert.ok(n > 50); assert.equal(lasers, 1);
  for (let i = 0; i < 30; i++) assert.notEqual(pickPattern(1, 'rain'), 'rain');
});

test('gaze: smooth pursuit follows a moving target', async () => {
  const { createGaze } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ now: 0, tremor: 0, random: () => 0.5 });
  gaze.track(0.8, -1);
  let s; for (let t = 0; t < 1500; t += 16) s = gaze.update(t);
  assert.ok(Math.abs(s.x - 0.8) < 0.05 && Math.abs(s.y + 1) < 0.05, `regard ${s.x},${s.y}`);
  assert.ok('closure' in s);
});

test('integration: game is lazy-loaded, the trigger is tiny, quiet hours mute', async () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /await import\('\.\.\/easter-egg\/boss-eye\/game\.js'\)/);
  assert.doesNotMatch(voice, /^import .*game\.js/m, 'le jeu n’est jamais importé statiquement');
  assert.match(voice, /state === 'speaking' \|\| toolBusy/, 'désactivé quand l’agent parle ou exécute un outil');
  assert.match(voice, /'\.\/boss'/);
  const eye = read('public/voice/eye.js');
  assert.match(eye, /pupilHit\(/); assert.match(eye, /eye-pointer/);
  const { quietHours } = await mod('sfx');
  assert.equal(quietHours(new Date(2026, 0, 1, 22)), true);
  assert.equal(quietHours(new Date(2026, 0, 1, 7, 59)), true);
  assert.equal(quietHours(new Date(2026, 0, 1, 8)), false);
  assert.equal(quietHours(new Date(2026, 0, 1, 20, 59)), false);
});
