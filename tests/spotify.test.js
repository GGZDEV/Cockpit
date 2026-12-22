'use strict';
// CO-102 : Spotify intégré à Cockpit — appli et compte gardés par le serveur, API Web de Spotify simulée.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpotify, handles, slimPlayer, SCOPES, CALLBACK } = require('../spotify.cjs');

const CID = 'a'.repeat(32), SECRET = 'b'.repeat(32), TRACK = '4uLU6hMCjMI75M1A2tKUQC', PL = '5xddIVAtLrZKtt4YGLM1SQ';
const track = { type: 'track', id: TRACK, uri: 'spotify:track:' + TRACK, name: 'Get Lucky', duration_ms: 248000, artists: [{ name: 'Daft Punk' }, { name: 'Pharrell Williams' }], album: { name: 'RAM', images: [{ url: 'big', width: 640 }, { url: 'mid', width: 300 }] } };

function fakeSpotify() {
  const calls = [];
  let refreshCount = 0;
  const J = (j, status = 200, headers = {}) => ({ ok: status < 400, status, json: async () => j, headers: { get: k => headers[k.toLowerCase()] } });
  const fetch = async (url, opts = {}) => {
    url = String(url); const method = opts.method || 'GET';
    calls.push(method + ' ' + url.replace('https://api.spotify.com/v1', ''));
    if (url.endsWith('/api/token')) {
      const ok = opts.headers.Authorization === 'Basic ' + Buffer.from(CID + ':' + SECRET).toString('base64');
      if (!ok) return J({ error: 'invalid_client' }, 400);
      const body = new URLSearchParams(String(opts.body));
      if (body.get('grant_type') === 'authorization_code') return body.get('code') === 'good' ? J({ access_token: 'acc1', refresh_token: 'ref1', expires_in: 3600, scope: SCOPES.join(' ') }) : J({ error: 'invalid_grant' }, 400);
      if (body.get('grant_type') === 'refresh_token') { refreshCount++; return J({ access_token: 'acc' + (refreshCount + 1), expires_in: 3600 }); }
      return J({ access_token: 'app', expires_in: 3600 });
    }
    if (url.includes('/me/player/devices')) return J({ devices: [{ id: 'dev1', name: 'PC Bureau', type: 'Computer', is_active: true, volume_percent: 40 }] });
    if (url.includes('/me/player/play')) return J(null, 204);
    if (url.match(/\/me\/player\?/)) return J({ is_playing: true, progress_ms: 1000, shuffle_state: false, repeat_state: 'context', device: { id: 'dev1', name: 'PC Bureau', is_active: true, volume_percent: 40 }, item: track });
    if (url.includes('/me/library/contains')) return J([true]);
    if (url.includes('/me/library')) return J(null, 200);
    if (url.endsWith('/me')) return J({ id: 'gui', display_name: 'Guillaume' });
    if (url.includes('/me/playlists')) return J({ items: [{ id: PL, name: 'Soirée', owner: { id: 'gui', display_name: 'Guillaume' }, items: { total: 2 }, images: [] }], next: null });
    if (url.includes(`/playlists/${PL}/items`)) return J({ items: [{ item: track }, { item: { ...track, is_local: true, id: null } }, { item: null }], next: null });
    if (url.includes('/playlists/37i9dQZF1DXcBWIGoYBM5M/items')) return J({ error: { message: 'Not found' } }, 404);
    if (url.includes('/search')) return J({ playlists: { items: [{ id: PL, name: 'Rock', owner: { id: 'u' }, images: [] }, null] } });
    return J({ error: { message: 'unknown' } }, 404);
  };
  return { fetch, calls };
}

function harness() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co102-sp-'));
  const fake = fakeSpotify();
  const sp = createSpotify({ stateDir, env: {}, fetch: fake.fetch });
  const call = async (method, pathname, body, headers = {}) => {
    let out; const res = { writeHead(status, h) { out = { status, location: h.Location }; }, end() {} };
    const req = { method, headers: { host: 'cockpit.example', 'x-forwarded-proto': 'https', ...headers }, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
    await sp.handle(req, res, new URL('https://cockpit.example' + pathname), (r, status, value) => { out = { status, value }; });
    return out;
  };
  return { stateDir, call, ...fake, done: () => fs.rmSync(stateDir, { recursive: true, force: true }) };
}

test('routes: the API under /api/spotify/ and the OAuth return outside /api (cross-site redirect)', () => {
  assert.equal(handles('/api/spotify/player'), true);
  assert.equal(handles(CALLBACK), true);
  assert.equal(CALLBACK.startsWith('/api/'), false);
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const at = server.indexOf("require('./spotify.cjs').handles"), auth = server.indexOf('if (!trusted(req, !url.pathname.startsWith');
  assert.ok(auth > 0 && at > auth, 'après la session et le contrôle d’origine');
});

test('setup: app keys checked before being kept (0600), account linked through the OAuth return, secrets never sent back', async () => {
  const h = harness();
  let st = (await h.call('GET', '/api/spotify/status')).value;
  assert.deepEqual([st.configured, st.linked, st.redirectUri], [false, false, 'https://cockpit.example/spotify-callback']);
  assert.equal((await h.call('PUT', '/api/spotify/config', { clientId: CID, clientSecret: 'c'.repeat(32) })).status, 400, 'secret refusé par Spotify');
  assert.equal(fs.existsSync(path.join(h.stateDir, 'spotify.json')), false);
  assert.equal((await h.call('PUT', '/api/spotify/config', { clientId: CID, clientSecret: SECRET })).status, 200);
  assert.equal(fs.statSync(path.join(h.stateDir, 'spotify.json')).mode & 0o777, 0o600);

  const auth = await h.call('GET', '/api/spotify/authorize');
  const go = new URL(auth.location);
  assert.equal(go.origin, 'https://accounts.spotify.com');
  assert.equal(go.searchParams.get('redirect_uri'), 'https://cockpit.example/spotify-callback');
  assert.deepEqual(go.searchParams.get('scope').split(' ').sort(), [...SCOPES].sort());
  assert.equal((await h.call('GET', CALLBACK + '?code=good&state=forged')).location, '/?spotify=error&reason=state', 'state inconnu refusé');
  const back = await h.call('GET', CALLBACK + '?code=good&state=' + go.searchParams.get('state'));
  assert.equal(back.location, '/?spotify=linked');
  assert.equal((await h.call('GET', CALLBACK + '?code=good&state=' + go.searchParams.get('state'))).location, '/?spotify=error&reason=state', 'state à usage unique');

  st = (await h.call('GET', '/api/spotify/status')).value;
  assert.deepEqual([st.linked, st.user?.name, st.missingScopes.length], [true, 'Guillaume', 0]);
  assert.doesNotMatch(JSON.stringify(st), new RegExp(SECRET + '|ref1|acc1'), 'ni secret ni jeton vers le navigateur');

  assert.equal((await h.call('DELETE', '/api/spotify/link')).value.linked, false);
  assert.equal((await h.call('GET', '/api/spotify/player')).status, 409, 'délié : plus de lecture');
  h.done();
});

async function linked() {
  const h = harness();
  await h.call('PUT', '/api/spotify/config', { clientId: CID, clientSecret: SECRET });
  const go = new URL((await h.call('GET', '/api/spotify/authorize')).location);
  await h.call('GET', CALLBACK + '?code=good&state=' + go.searchParams.get('state'));
  h.calls.length = 0;
  return h;
}

test('player: playback state slimmed and shared by all screens for a moment, commands go to the chosen device', async () => {
  const h = await linked();
  const p = (await h.call('GET', '/api/spotify/player')).value;
  assert.deepEqual([p.playing, p.track.title, p.track.artist, p.track.art, p.device.name, p.repeat], [true, 'Get Lucky', 'Daft Punk, Pharrell Williams', 'mid', 'PC Bureau', 'context']);
  await h.call('GET', '/api/spotify/player');
  assert.equal(h.calls.filter(c => c.startsWith('GET /me/player?')).length, 1, 'un seul appel à Spotify pour deux écrans');
  assert.equal((await h.call('POST', '/api/spotify/player/play', { deviceId: 'dev1', uris: ['spotify:track:' + TRACK, 'javascript:x'], positionMs: 30000 })).status, 200);
  assert.ok(h.calls.some(c => c === 'PUT /me/player/play?device_id=dev1'));
  assert.equal((await h.call('POST', '/api/spotify/player/hack', {})).status, 404);
  assert.equal(slimPlayer(null).active, false, 'rien en lecture (réponse 204 de Spotify)');
  h.done();
});

test('library: liked state and toggle, your playlists, playlist tracks with artists, editorial playlists explained, global search', async () => {
  const h = await linked();
  assert.deepEqual((await h.call('GET', `/api/spotify/saved?ids=${TRACK},bad`)).value.saved, { [TRACK]: true });
  assert.equal((await h.call('POST', '/api/spotify/saved', { id: TRACK, saved: false })).status, 200);
  assert.ok(h.calls.includes('DELETE /me/library?uris=spotify%3Atrack%3A' + TRACK));
  assert.deepEqual((await h.call('GET', '/api/spotify/playlists')).value.playlists.map(p => p.title), ['Soirée']);
  const tracks = (await h.call('GET', `/api/spotify/playlists/${PL}/tracks`)).value.tracks;
  assert.deepEqual(tracks.map(t => [t.title, t.artist]), [['Get Lucky', 'Daft Punk, Pharrell Williams']], 'titres locaux et vides écartés');
  const editorial = await h.call('GET', '/api/spotify/playlists/37i9dQZF1DXcBWIGoYBM5M/tracks');
  assert.equal(editorial.status, 404); assert.match(editorial.value.error, /éditées par Spotify/);
  assert.deepEqual((await h.call('GET', '/api/spotify/search?q=rock')).value.playlists.map(p => p.uri), ['spotify:playlist:' + PL]);
  assert.equal((await h.call('GET', '/api/spotify/search?q=')).status, 400);
  h.done();
});

test('browser: the Cockpit Spotify state is shown with the usual player layout', async () => {
  const { haState } = await import('../public/cockpit-spotify.js');
  assert.equal(haState(null), null);
  const st = haState({ active: true, playing: false, progressMs: 61000, at: 0, shuffle: true, repeat: 'track', device: { id: 'dev1', name: 'PC', volume: 40 }, track: { title: 'T', artist: 'A', album: 'B', art: 'https://i', uri: 'spotify:track:' + TRACK, durationMs: 200000 } }, [{ id: 'dev1', name: 'PC' }, { id: 'dev2', name: 'Echo' }]);
  assert.equal(st.state, 'paused');
  assert.ok(/spotify/.test(st.entity_id), 'reconnu comme lecteur Spotify (bouton favori, barre de lecture)');
  assert.deepEqual([st.attributes.media_title, st.attributes.media_duration, st.attributes.media_position, st.attributes.volume_level, st.attributes.repeat, st.attributes.source, st.attributes.source_list], ['T', 200, 61, 0.4, 'one', 'PC', ['PC', 'Echo']]);
  assert.equal(haState({ active: false, playing: false }, [{ name: 'PC' }]).state, 'idle');
});

test('widget and controls prefer the Cockpit Spotify when linked, Home Assistant otherwise', () => {
  const renderers = fs.readFileSync(path.join(__dirname, '../public/native-renderers.js'), 'utf8');
  assert.ok(renderers.indexOf('c.sources.cockpitSpotify?.linked?.()') < renderers.indexOf("type === 'spotify' && c.sources.status?.ha === 'connected'"));
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /widget\.type === 'spotify' && sources\.cockpitSpotify\?\.linked\(\) && act\?\.startsWith\('media-'\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/settings.js'), 'utf8'), /spotifySettingsCard\(c\.sources\.cockpitSpotify\)/);
});
