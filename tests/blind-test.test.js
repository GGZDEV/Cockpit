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

test('server: global Spotify search and track cards with app credentials, secret kept on the server', async () => {
  const os = require('node:os');
  const { createBlindtest, handles } = require('../blindtest.cjs');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co102-'));
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push(String(url));
    const J = (j, status = 200) => ({ ok: status < 400, status, json: async () => j });
    if (String(url).includes('/api/token')) return opts.headers.Authorization === 'Basic ' + Buffer.from('a'.repeat(32) + ':' + 'b'.repeat(32)).toString('base64') ? J({ access_token: 't', expires_in: 3600 }) : J({ error: 'invalid_client' }, 400);
    if (String(url).includes('/search')) return J({ playlists: { items: [{ id: '37i9dQZF1DXcBWIGoYBM5M', name: 'Today', owner: { id: 'spotify' }, images: [] }, null, { id: '5xddIVAtLrZKtt4YGLM1SQ', name: 'Rock FR', owner: { id: 'u', display_name: 'Alex' }, items: { total: 80 }, images: [{ url: 'img', width: 300 }] }] } });
    if (String(url).includes('/tracks/')) return J({ name: 'Get Lucky', artists: [{ name: 'Daft Punk' }, { name: 'Pharrell Williams' }], album: { name: 'RAM', images: [] }, duration_ms: 248000 });
    return J({}, 404);
  };
  const bt = createBlindtest({ stateDir, env: {}, fetch });
  const call = async (method, route, body) => {
    let out; const res = {};
    const req = { method, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
    await bt.handle(req, res, new URL('http://x/api/blindtest/' + route), (r, status, value) => { out = { status, value }; });
    return out;
  };
  assert.equal(handles('/api/blindtest/search'), true);
  assert.deepEqual((await call('GET', 'status')).value.search, false);
  assert.equal((await call('GET', 'search?q=rock')).status, 409, 'non configuré');
  assert.equal((await call('PUT', 'credentials', { clientId: 'a'.repeat(32), clientSecret: 'c'.repeat(32) })).status, 502, 'secret refusé par Spotify : rien d’enregistré');
  assert.equal(fs.existsSync(path.join(stateDir, 'spotify-app.json')), false);
  assert.equal((await call('PUT', 'credentials', { clientId: 'a'.repeat(32), clientSecret: 'b'.repeat(32) })).status, 200);
  assert.equal(fs.statSync(path.join(stateDir, 'spotify-app.json')).mode & 0o777, 0o600);
  const status = (await call('GET', 'status')).value;
  assert.equal(status.search, true); assert.doesNotMatch(JSON.stringify(status), /bbbb/, 'le secret ne repart pas');
  const found = (await call('GET', 'search?q=rock')).value.playlists;
  assert.deepEqual(found.map(p => [p.uri, p.spotifyOwned]), [['spotify:playlist:37i9dQZF1DXcBWIGoYBM5M', true], ['spotify:playlist:5xddIVAtLrZKtt4YGLM1SQ', false]]);
  const card = (await call('GET', 'track/4uLU6hMCjMI75M1A2tKUQC')).value;
  assert.deepEqual([card.title, card.artist, card.durationMs], ['Get Lucky', 'Daft Punk, Pharrell Williams', 248000]);
  await call('GET', 'track/4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(calls.filter(u => u.includes('/tracks/')).length, 1, 'fiche en cache');
  assert.equal(calls.filter(u => u.includes('/api/token')).length, 3, 'un seul jeton réutilisé après la vérification');
  assert.equal((await call('GET', 'track/abc%2F..')).status, 400);
  assert.equal((await call('DELETE', 'credentials')).value.search, false);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('server routes the blind test module behind the usual session and origin checks', () => {
  const server = read('server.js');
  const at = server.indexOf("require('./blindtest.cjs').handles"), auth = server.indexOf('if (!trusted(req, !url.pathname.startsWith');
  assert.ok(auth > 0 && at > auth, 'après l’authentification et le contrôle d’origine');
});
