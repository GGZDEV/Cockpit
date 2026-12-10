'use strict';
// CO-97 : œil de l’assistant vocal — moteur de regard (gaze.js), mise en forme (hud.js), intégration de la vue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// Générateur pseudo-aléatoire reproductible.
const seeded = (seed = 7) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
// Fait tourner le moteur à 30 im/s et collecte les instantanés.
function run(gaze, from, to, step = 1000 / 30, each = () => {}) {
  let s; for (let t = from; t <= to; t += step) { each(t); s = gaze.update(t); } return s;
}

test('gaze: saccades reach their target in ~80 ms, fixations last 0.45–3 s, ~35 % return to the centre', async () => {
  const { createGaze, TIMING } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ random: seeded(1), now: 0, tremor: 0 });
  const fixations = [], targets = [];
  let prev = gaze.update(0), saccadeStart = null, longest = 0;
  for (let t = 5; t < 600000; t += 5) {
    const s = gaze.update(t);
    if (s.phase === 'saccade' && prev.phase === 'fixation') { saccadeStart = t; fixations.push(prev.fixationMs); }
    if (s.phase === 'fixation' && prev.phase === 'saccade') { longest = Math.max(longest, t - saccadeStart); targets.push([s.x, s.y]); }
    prev = s;
    gaze.activity();   // reste éveillé
  }
  assert.ok(targets.length > 200, 'beaucoup de saccades en 10 min');
  assert.ok(longest <= TIMING.saccadeMs + 10, `saccade ≤ ~80 ms (${longest})`);
  const body = fixations.slice(1);
  assert.ok(Math.min(...body) >= 440 && Math.max(...body) <= 3010, 'fixations entre 0,45 et 3 s');
  const centre = targets.filter(([x, y]) => Math.hypot(x, y) < 1e-6).length / targets.length;
  assert.ok(centre > 0.25 && centre < 0.45, `retour au centre ~35 % (${centre.toFixed(2)})`);
  assert.ok(targets.every(([x, y]) => Math.abs(x) <= 0.8 && Math.abs(y) <= 0.6), 'regard borné');
});

test('gaze: micro-tremors never stop, but stay tiny', async () => {
  const { createGaze } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ random: seeded(3), now: 0 });
  const xs = [];
  run(gaze, 0, 400, 33, t => { xs.push(gaze.update(t).x); });
  const deltas = xs.slice(1).map((x, i) => Math.abs(x - xs[i]));
  assert.ok(deltas.some(d => d > 0), 'tremblement présent');
  assert.ok(deltas.every(d => d < 0.03), 'tremblement léger');
});

test('gaze: random blinks every 2.4–6.6 s, ~20 % doubles, 90 ms close / 150 ms open', async () => {
  const { createGaze, blinkClosure } = await import('../public/voice/gaze.js');
  assert.equal(blinkClosure(0), 0);
  assert.ok(blinkClosure(90) > 0.99, 'fermé à 90 ms');
  assert.ok(blinkClosure(165) > 0.3 && blinkClosure(165) < 0.9, 'en cours de réouverture');
  assert.equal(blinkClosure(240), 0);
  const gaze = createGaze({ random: seeded(5), now: 0 });
  const starts = []; let last = 0;
  for (let t = 0; t < 1200000; t += 10) { const s = gaze.update(t); if (s.blinks !== last) { starts.push(t); last = s.blinks; } gaze.activity(); }
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  const doubles = gaps.filter(g => g < 1000).length, singles = gaps.filter(g => g >= 1000);
  assert.ok(singles.every(g => g >= 2400 && g <= 6600 + 260), 'intervalle 2,4–6,6 s');
  const ratio = doubles / (singles.length + doubles);
  assert.ok(ratio > 0.1 && ratio < 0.3, `~20 % de doubles (${ratio.toFixed(2)})`);
});

test('gaze: states — listening dilated and stable, speaking follows the TTS amplitude, thinking looks up-left', async () => {
  const { createGaze, LOOKS } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ random: seeded(9), now: 0, tremor: 0 });
  gaze.setState('listening');
  const quiet = run(gaze, 0, 2000);
  gaze.setAmplitude(1);
  const loud = run(gaze, 2000, 3000);
  assert.ok(Math.abs(quiet.pupil - loud.pupil) < 0.01, 'à l’écoute, la pupille ne suit pas le son');
  assert.ok(quiet.pupil > LOOKS.thinking.pupil + 0.1 && quiet.pupil > LOOKS.speaking.pupil + 0.1, 'pupille dilatée');

  gaze.setState('speaking'); gaze.setAmplitude(0);
  const silent = run(gaze, 3000, 4000);
  gaze.setAmplitude(0.9);
  const voiced = run(gaze, 4000, 4400);
  assert.ok(voiced.pupil > silent.pupil + 0.3, 'la voix dilate la pupille');
  assert.ok(voiced.glow > silent.glow + 0.4, 'et renforce le halo');

  gaze.setState('thinking');
  const xs = [], ys = [];
  run(gaze, 4400, 20000, 33, t => { const s = gaze.update(t); if (s.phase === 'fixation') { xs.push(s.x); ys.push(s.y); } });
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  assert.ok(mx < -0.25 && my > 0.25, `regard en haut à gauche (${mx.toFixed(2)}, ${my.toFixed(2)})`);
});

test('gaze: idle after 60 s (half-closed lid, slower blinks), brief squint on error, wake and glance', async () => {
  const { createGaze, TIMING } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ random: seeded(11), now: 0, tremor: 0 });
  gaze.setState('listening');
  assert.equal(run(gaze, 0, 59000).mode, 'listening');
  const idle = run(gaze, 59000, 65000);
  assert.equal(idle.mode, 'idle');
  assert.ok(idle.open < 0.6, 'paupière mi-close');
  gaze.setAmplitude(0.5);
  assert.equal(gaze.update(65033).mode, 'listening', 'la voix réveille');

  gaze.setState('error');
  const squint = run(gaze, 65033, 65400);
  assert.ok(squint.open < 0.6, 'plissement');
  const after = run(gaze, 65400, 67000);
  assert.ok(after.open > 0.7, 'bref');

  gaze.setState('listening');
  const before = run(gaze, 67000, 68000);
  gaze.wake();
  const woke = run(gaze, 68000, 68200);
  assert.ok(woke.pupil > before.pupil + 0.1, 'sursaut de pupille');
  assert.ok(woke.open > 1, 'ouverture large');

  gaze.glance(0.9, -0.1);
  const g = run(gaze, 68200, 68200 + TIMING.saccadeMs + 40);
  assert.ok(g.x > 0.8, 'coup d’œil vers le terminal');
  const back = run(gaze, 68300, 69300);
  assert.ok(Math.abs(back.x) < 0.75, 'puis retour');
});

test('hud: terminal formatting and fixed-width telemetry strip', async () => {
  const hud = await import('../public/voice/hud.js');
  assert.equal(hud.clock(192000), '03:12');
  assert.equal(hud.lastLogin(new Date(2026, 11, 10, 13, 5, 2)), 'Last login: Thu Dec 10 13:05:02 on ttys002');
  assert.equal(hud.toolLine('home_assistant.light.turn_on', { entity: 'salon' }), 'home_assistant.light.turn_on salon');
  assert.equal(hud.toolStatus(true, 141.6), '[ OK ] 142ms');
  assert.equal(hud.toolStatus(false, 12), '[FAIL] 12ms');
  assert.equal(hud.toolStatus(null), '[ .. ]');
  const a = hud.stripValues({ gazePx: [3, -2], phase: 'fixation', fixationMs: 1200, pupilPx: 18.4, lidPct: 0.92, amplitude: 0.34, saccades: 7, blinks: 2, nextBlinkMs: 3200 }, { sessionMs: 5000 });
  const b = hud.stripValues({ gazePx: [-120, 88], phase: 'saccade', fixationMs: 0, pupilPx: 9, lidPct: 1, amplitude: 1, saccades: 12345, blinks: 999, nextBlinkMs: 12000 }, { sessionMs: 3599000, mode: 'écrit' });
  for (const [key, , width] of hud.STRIP) { assert.equal(a[key].length, width, key); assert.equal(b[key].length, width, key); }
  assert.equal(a.pupille, '18px'); assert.equal(a.paupiere, ' 92%'); assert.equal(a.regard, '+003 +002');
  assert.equal(hud.LABELS.speaking, 'PARLE'); assert.equal(hud.LABELS.listening, 'ÉCOUTE'); assert.equal(hud.LABELS.thinking, 'RÉFLÉCHIT');
});

test('the voice view: Matrix eye driven by eye.setState / eye.setAmplitude, terminal, visualiser and strip', () => {
  const js = read('public/voice/voice.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css');
  assert.match(js, /eye\.setState\?\.\(/);
  assert.match(js, /eye\.setAmplitude\?\.\(/);
  assert.match(js, /term\.tool\(call\.name, call\.args\)/, 'appels d’outils dans le terminal');
  assert.match(js, /onClose\(transcript\)/);
  assert.match(eye, /setState\(state\)/); assert.match(eye, /setAmplitude\(value\)/);
  assert.match(eye, /export const RAMP = ' \.:-=\+\*#%@'/);
  assert.match(eye, /sin\(ang\*38\./, 'fibres radiales');
  assert.match(eye, /smoothstep\(\.95,1\.3,d\)/, 'fondu de la pluie autour de l’amande');
  assert.doesNotMatch(eye + read('public/voice/gaze.js'), /pointermove|clientX/, 'aucun suivi du curseur');
  assert.match(css, /JetBrains Mono/); assert.match(read('public/fonts/fonts.css'), /jetbrains-mono-400\.woff2/);
  assert.doesNotMatch(css.slice(css.indexOf('CO-97'), css.indexOf('.voice-confirm{')), /#9a9a9f|grey|gray/, 'pas de gris');
});
