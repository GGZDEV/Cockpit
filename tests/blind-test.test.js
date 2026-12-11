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

test('the shuffle button of the Spotify player opens the blind test lazily after 10 clicks', () => {
  const app = read('public/app.js');
  assert.match(app, /if \(arg === 'shuffle'\) secretBlindTest\(element, state\.entity_id\);/);
  assert.match(app, /blindTestTrigger\(\{ sources/);
  assert.doesNotMatch(app, /blind-test\/game/, 'le jeu n’est pas chargé au démarrage');
});

test('trigger: 10 quick shuffle clicks launch the game once, a pause starts over', async () => {
  const { blindTestTrigger } = await import('../public/easter-egg/blind-test/trigger.js');
  let t = 0, launched = [];
  const click = blindTestTrigger({ sources: {}, toast: () => {}, now: () => t, load: async () => ({ launchBlindTest: o => launched.push(o.entity) }) });
  for (let i = 0; i < 9; i++) { click(null, 'media_player.spotify'); t += 1000; }
  t += 600; click(null, 'media_player.spotify'); assert.equal(launched.length, 0, 'pause de 1,6 s : on recommence');
  for (let i = 1; i < 10; i++) { t += 1400; await click(null, 'media_player.spotify'); }
  assert.deepEqual(launched, ['media_player.spotify']);
});

test('direct Spotify: playlist items (new `item` field or old `track`) become answers, local and empty ones are skipped', async () => {
  const sp = await import('../public/easter-egg/blind-test/spotify.js');
  const track = { type: 'track', uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', id: '4uLU6hMCjMI75M1A2tKUQC', name: 'Get Lucky', duration_ms: 248000, artists: [{ name: 'Daft Punk' }, { name: 'Pharrell Williams' }], album: { name: 'RAM', images: [{ url: 'big', width: 640 }, { url: 'small', width: 64 }] } };
  assert.deepEqual(sp.toTrack({ item: track }), { uri: track.uri, id: track.id, durationMs: 248000, answer: { title: 'Get Lucky', artist: 'Daft Punk, Pharrell Williams', album: 'RAM', art: 'small' } });
  assert.equal(sp.toTrack({ track }).answer.title, 'Get Lucky', 'ancien format');
  assert.equal(sp.toTrack({ item: { ...track, is_local: true } }), null);
  assert.equal(sp.toTrack({ item: { ...track, type: 'episode' } }), null);
  assert.equal(sp.toTrack({ item: null }), null);
  const p = sp.playlistSummary({ id: 'x', name: 'Top', owner: { id: 'spotify', display_name: 'Spotify' }, items: { total: 50 }, images: [] });
  assert.deepEqual([p.spotifyOwned, p.total, p.owner], [true, 50, 'Spotify'], 'les playlists éditées par Spotify sont signalées (illisibles en appli personnelle)');
  assert.equal(sp.validClientId('0123456789abcdef0123456789ABCDEF'), true);
  assert.equal(sp.validClientId('pas-un-id'), false);
  assert.equal(sp.redirectUri('https://cockpit.example'), 'https://cockpit.example/spotify-callback.html');
});

test('back from the Spotify login the blind test reopens once, with the same player', async () => {
  const { reopenAfterLogin, REOPEN_KEY } = await import('../public/easter-egg/blind-test/trigger.js');
  const data = { [REOPEN_KEY]: JSON.stringify({ entity: 'media_player.spotify' }) }, launched = [];
  const store = { getItem: k => data[k] ?? null, removeItem: k => { delete data[k]; } };
  const load = async () => ({ launchBlindTest: o => launched.push(o.entity) });
  await reopenAfterLogin({ sources: {}, toast: () => {}, store, load });
  assert.equal(reopenAfterLogin({ sources: {}, toast: () => {}, store, load }), null, 'une seule fois');
  assert.deepEqual(launched, ['media_player.spotify']);
  assert.ok(fs.existsSync(path.join(__dirname, '../public/spotify-callback.html')));
});

test('Home Assistant errors are explained, and shuffle is not sent to a player that cannot shuffle', async () => {
  const { haMessage } = await import('../public/easter-egg/blind-test/game.js');
  assert.match(haMessage(new Error('Player does not support browsing media')), /Reliez Spotify/);
  assert.equal(haMessage(new Error('autre')), 'autre');
  assert.match(read('public/app.js'), /features == null \|\| Number\(features\) & 32768\) await sources\.action\('media_player','shuffle_set'/);
});
