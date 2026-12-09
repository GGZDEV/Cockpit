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

test('Streaming on iPhone: the Jellyfin frame fills its area and the page itself never scrolls', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tv.css'), 'utf8');
  const source = fs.readFileSync(path.join(__dirname, '../public/streaming.js'), 'utf8');
  // Safari iOS ne résout pas height:100% dans un élément flexible : le cadre est positionné sur toute la zone.
  assert.match(css, /\.stream-body\{position:relative;/);
  assert.match(css, /\.stream-frame\{position:absolute;inset:0;/);
  // Coins droits : un border-radius sur l'iframe fait abandonner à Chrome la couche vidéo
  // matérielle (rendu noir jusqu'au plein écran) au lieu de la composer dans la page.
  assert.match(css, /\.stream-frame\{[^}]*border-radius:0/);
  assert.doesNotMatch(css, /\.stream-frame\{[^}]*border-radius:(?!0)[^;}]+/);
  // Téléphone : contenu fixé au-dessus de la barre d'onglets, document figé tant que la page Streaming est ouverte.
  assert.match(css, /body\[data-profile="phone"\] \.stream-root\{position:fixed;[^}]*bottom:calc\(69px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(css, /html\[data-streaming\] body\[data-profile="phone"\]\{height:100%;overflow:hidden;overscroll-behavior:none\}/);
  assert.match(source, /document\.documentElement\.dataset\.streaming = ''/);
  assert.match(source, /delete document\.documentElement\.dataset\.streaming/);
});

test('CO-88: Live/VOD is chosen from a menu opened by the Streaming icon, not a top bar', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/streaming.js'), 'utf8');
  assert.doesNotMatch(source, /stream-switch|stream-tab/);
  assert.match(source, /\[data-action="page"\]\[data-id="tv"\]/);
  assert.match(source, /stream-menu-title">Vidéo</);
  assert.match(source, /role="menuitemradio"/);
});
