'use strict';
// CO-102 : blind test secret — correspondance des réponses (une seule zone de texte) et branchement sur « Lecture aléatoire ».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = () => import('../public/easter-egg/blind-test/match.js');
const song = { artist: 'Daft Punk, Pharrell Williams, Nile Rodgers', title: 'Get Lucky (feat. Pharrell Williams) - Radio Edit' };

test('a single input finds artist and title separately or together', async () => {
  const { check } = await mod();
  assert.deepEqual(check('daft punk', song), { artist: true, title: false });
  assert.deepEqual(check('Get lucky', song), { artist: false, title: true });
  assert.deepEqual(check('daft punk get lucky', song), { artist: true, title: true });
  assert.deepEqual(check('pharrell', song), { artist: false, title: false }, 'un prénom seul ne suffit pas');
  assert.deepEqual(check('Pharrell Williams', song), { artist: true, title: false }, 'un artiste invité compte');
  assert.deepEqual(check('', song), { artist: false, title: false });
});

test('accents, articles, punctuation and small typos are forgiven', async () => {
  const { check } = await mod();
  const s = { artist: 'The Beatles', title: 'Hey Jude - Remastered 2015' };
  assert.equal(check('beatles', s).artist, true);
  assert.equal(check('the beatels', s).artist, true, 'une faute');
  assert.equal(check('hey jude', s).title, true);
  assert.equal(check('hey', s).title, false);
  const fr = { artist: 'Édith Piaf', title: 'Non, je ne regrette rien' };
  assert.deepEqual(check('edith piaf non je ne regrette rien', fr), { artist: true, title: true });
  assert.equal(check('ACDC', { artist: 'AC/DC', title: 'Thunderstruck' }).artist, true);
  assert.equal(check('u3', { artist: 'U2', title: 'One' }).artist, false, 'pas de faute sur les noms courts');
});

test('scoring, shuffle and Spotify ids', async () => {
  const { roundPoints, shuffle, trackId, playlistId } = await mod();
  assert.deepEqual([[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, t]) => roundPoints({ artist: !!a, title: !!t })), [0, 1, 1, 3]);
  const list = [1, 2, 3, 4, 5];
  assert.deepEqual(shuffle(list).sort(), list); assert.deepEqual(list, [1, 2, 3, 4, 5], 'liste d’origine intacte');
  assert.equal(trackId('spotify://abc/spotify:track:4uLU6hMCjMI75M1A2tKUQC'), '4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(playlistId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x'), '37i9dQZF1DXcBWIGoYBM5M');
});

test('the shuffle button of the Spotify player opens the blind test lazily after 10 clicks (Cockpit or HA player)', () => {
  const app = read('public/app.js');
  assert.match(app, /if \(arg === 'shuffle'\) secretBlindTest\(element\);/, 'lecteur Home Assistant');
  assert.match(app, /if \(act === 'media-cmd' && arg === 'shuffle'\) secretBlindTest\(element\); await sources\.cockpitSpotify\.control\(element\)/, 'lecteur Spotify de Cockpit');
  assert.match(app, /blindTestTrigger\(\{ sources/);
  assert.doesNotMatch(app, /blind-test\/game/, 'le jeu n’est pas chargé au démarrage');
});

test('trigger: 10 quick shuffle clicks launch the game once, a pause starts over', async () => {
  const { blindTestTrigger } = await import('../public/easter-egg/blind-test/trigger.js');
  let t = 0, launched = 0;
  const click = blindTestTrigger({ sources: {}, toast: () => {}, now: () => t, load: async () => ({ launchBlindTest: () => launched++ }) });
  for (let i = 0; i < 9; i++) { click(null); t += 1000; }
  t += 600; click(null); assert.equal(launched, 0, 'pause de 1,6 s : on recommence');
  for (let i = 1; i < 10; i++) { t += 1400; await click(null); }
  assert.equal(launched, 1);
});

test('game helpers: playlist filter, start inside the song, device choice', async () => {
  const { filterPlaylists, startAt, pickDevice } = await import('../public/easter-egg/blind-test/game.js');
  const list = [{ title: 'CHILL.' }, { title: 'Soirée années 2000' }, { title: 'Rock FR' }];
  assert.deepEqual(filterPlaylists(list, 'soiree').map(p => p.title), ['Soirée années 2000'], 'sans accents ni casse');
  assert.equal(filterPlaylists(list, '  ').length, 3);
  assert.equal(startAt(60000), 0, 'titre court : depuis le début');
  assert.equal(startAt(200000, () => 0), 40000); assert.equal(startAt(200000, () => 1), 80000);
  const devices = [{ id: 'a', active: false }, { id: 'b', active: true }];
  assert.equal(pickDevice(devices, 'a'), 'a', 'le choix mémorisé'); assert.equal(pickDevice(devices, 'zz'), 'b', 'sinon l’actif'); assert.equal(pickDevice([], 'a'), '');
  const game = read('public/easter-egg/blind-test/game.js');
  assert.doesNotMatch(game, /sources\.action|browseMedia|api\.spotify\.com/, 'ni Home Assistant ni appel direct à Spotify : tout passe par le serveur Cockpit');
  assert.match(game, /player\/play', \{ method: 'POST', body: \{ deviceId: deviceId\(\), uris: \[track\.uri\]/);
});
