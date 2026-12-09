'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Streaming page frames Jellyfin directly (never through Cockpit) and keeps one player alive', async () => {
  const { JELLYFIN_URL, createStreamingUI } = await import('../public/streaming.js');
  assert.equal(new URL(JELLYFIN_URL).origin, 'https://jellyfin.ggz.ovh');
  const calls = [];
  const ui = createStreamingUI({ tvUI: { enter: () => calls.push('enter'), leave: () => calls.push('leave') } });
  assert.match(ui.html(), /id="stream-root"[^>]*data-morph-keep/);
  const source = fs.readFileSync(path.join(__dirname, '../public/streaming.js'), 'utf8');
  assert.match(source, /allow="fullscreen; autoplay; picture-in-picture/);
  assert.match(source, /allowfullscreen/);
  assert.match(source, /tvUI\.leave\(\);[^\n]*\n[^\n]*about:blank/, 'switching tabs stops the TV and blanks the frame first');
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /if \(page === 'tv'\) streamingUI\.enter\(\); else streamingUI\.leave\(\);/);
});
