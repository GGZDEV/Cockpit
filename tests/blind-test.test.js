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

test('your playlists come from the HA Spotify library and can be filtered', async () => {
  const { libraryFolders, filterPlaylists } = await import('../public/easter-egg/blind-test/game.js');
  const root = { children: [
    { title: 'Playlists', media_content_id: 'spotify://e1/current_user_playlists', can_expand: true },
    { title: 'Liked Songs', media_content_id: 'spotify://e1/current_user_saved_tracks', can_expand: true },
    { title: 'Featured Playlists', media_content_id: 'spotify://e1/featured_playlists', can_expand: true },
  ] };
  const { playlists, extras } = libraryFolders(root);
  assert.equal(playlists.title, 'Playlists', 'le dossier des playlists de l’utilisateur, pas celles mises en avant');
  assert.deepEqual(extras.map(e => e.title), ['Liked Songs']);
  const list = [{ title: 'CHILL.' }, { title: 'Soirée années 2000' }, { title: 'Rock FR' }];
  assert.deepEqual(filterPlaylists(list, 'soiree').map(p => p.title), ['Soirée années 2000'], 'sans accents ni casse');
  assert.equal(filterPlaylists(list, '  ').length, 3);
});

test('Home Assistant errors are explained, idle players are detected, shuffle is not sent to a player that cannot shuffle', async () => {
  const { haMessage, supports, FEATURE } = await import('../public/easter-egg/blind-test/game.js');
  assert.match(haMessage(new Error('Player does not support browsing media')), /choisissez où jouer/);
  assert.match(haMessage(new Error('Entity media_player.x does not support action media_player.play_media')), /appareil actif/);
  assert.equal(haMessage(new Error('autre')), 'autre');
  assert.equal(supports({ attributes: { supported_features: FEATURE.SELECT_SOURCE } }, FEATURE.BROWSE_MEDIA), false, 'Spotify sans appareil actif');
  assert.equal(supports({ attributes: { supported_features: FEATURE.SELECT_SOURCE | FEATURE.BROWSE_MEDIA | FEATURE.PLAY_MEDIA } }, FEATURE.PLAY_MEDIA), true);
  assert.equal(supports({ attributes: {} }, FEATURE.PLAY_MEDIA), true, 'fonctions inconnues : on essaie');
  assert.match(read('public/app.js'), /features == null \|\| Number\(features\) & 32768\) await sources\.action\('media_player','shuffle_set'/);
});

test('the round does not wait for the player: the HA state only completes the answer', () => {
  const game = read('public/easter-egg/blind-test/game.js');
  assert.doesNotMatch(game, /spotify\.js|api\.spotify\.com/, 'aucune API Spotify directe : tout passe par HA');
  assert.match(game, /r\.live = true; paintRound\(\);[\s\S]*await waitState\(/, 'la manche démarre avant l’état du lecteur');
  assert.match(game, /select_source/, 'appareil choisi via les sources Spotify Connect de HA');
});
