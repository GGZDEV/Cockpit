'use strict';
// CO-97 : œil de l’assistant vocal (composant <voice-eye>).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('eye: luminosity ramp, blink curve and pupil dilation follow the audio level', async () => {
  const eye = await import('../public/voice/eye.js');
  assert.equal(eye.RAMP, ' .:-=+*#%@&');
  assert.equal(eye.blinkClosure(-1), 0);
  assert.equal(eye.blinkClosure(eye.BLINK_MS), 0);
  assert.ok(eye.blinkClosure(70) > 0.99, 'fermé au milieu du clignement');
  assert.ok(eye.pupilTarget('listening', 1) > eye.pupilTarget('listening', 0), 'la voix dilate la pupille');
  assert.ok(eye.pupilTarget('speaking', 0.8) > eye.pupilTarget('speaking', 0));
  assert.ok(eye.pupilTarget('thinking', 0) < eye.pupilTarget('listening', 0), 'pupille resserrée pendant la réflexion');
  assert.equal(eye.pupilTarget('listening', NaN), eye.pupilTarget('listening', 0));
  assert.ok(eye.pupilTarget('speaking', 5) <= 1);
  for (let i = 0; i < 50; i++) { const d = eye.nextBlinkDelay(); assert.ok(d >= 180 && d <= 6500); }
  assert.ok(eye.lookFor('thinking').open < eye.lookFor('listening').open, 'paupières plissées en réflexion');
  assert.equal(eye.lookFor('inconnu'), eye.LOOKS.listening);
});

test('eye: gaze points toward the cursor and stays bounded', async () => {
  const { gazeToward } = await import('../public/voice/eye.js');
  const rect = { left: 0, top: 0, width: 400, height: 250 };
  assert.deepEqual(gazeToward(rect, 200, 125), [0, 0]);
  const [x, y] = gazeToward(rect, 5000, -5000);
  assert.ok(x > 0 && y > 0, 'en haut à droite, y vers le haut');
  assert.ok(Math.hypot(x, y) <= 1.0001);
  const [lx] = gazeToward(rect, 0, 125);
  assert.ok(lx < 0);
});

test('the voice view shows the ASCII eye over a digit rain instead of the orb', () => {
  const js = read('public/voice/voice.js'), css = read('public/voice.css'), eye = read('public/voice/eye.js');
  assert.match(js, /import '\.\/eye\.js'/);
  assert.match(js, /<voice-eye class="voice-eye"/);
  assert.match(js, /<voice-eye class="voice-eye" ascii/);
  assert.doesNotMatch(js, /voice-eye-mode/);
  assert.match(js, /eye\.level = /);
  assert.doesNotMatch(js + css, /voice-orb/);
  assert.match(eye, /customElements\.define\('voice-eye'/);
  assert.match(eye, /texture2D\(uAtlas/);
  assert.match(eye, /\[\.\.\.RAMP, \.\.\.DIGITS\]/, 'l’atlas contient les chiffres de la pluie');
});
