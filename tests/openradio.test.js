const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs'), path = require('node:path');
const radio = require('../openradio.cjs');

const ID = '31074f8a-e6f4-11e9-a96c-52543be04c81', HLS = '042d3140-227c-4fac-9387-4903b692d5f2';
const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
async function listen(handler) { const s = http.createServer(handler); await new Promise(r => s.listen(0, '127.0.0.1', r)); return s; }
async function call(handler, pathname, opts) {
  const s = await listen((req, res) => radio.handle(req, res, new URL(req.url, 'http://x'), json, opts));
  try { const r = await fetch('http://127.0.0.1:' + s.address().port + pathname); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }; }
  finally { s.closeAllConnections(); s.close(); }
}

test('stations come from the self-hosted OpenRadio, filtered and slimmed; HTTP streams are relayed', async t => {
  let seen;
  const audio = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'audio/aac' }); res.end('AUDIO'); });
  const up = await listen((req, res) => {
    seen = req.url;
    if (req.url.startsWith('/api/stations?')) return json(res, 200, { stations: [
      { id: ID, name: 'France Info', streamUrl: 'http://icecast.example/franceinfo.aac', faviconUrl: 'http://insecure/icon.png', country: 'France', tags: ['news'], codec: 'AAC', bitrate: 128, isHls: false },
      { id: HLS, name: 'RTL', streamUrl: 'https://live.example/index.m3u8', faviconUrl: 'https://x/rtl.png', isHls: true },
      { id: 'bad', name: 'Bad', streamUrl: 'javascript:alert(1)' },
    ] });
    if (req.url === '/api/now-playing/' + ID) return json(res, 200, { title: 'Le journal' });
    if (req.url === '/api/stations/' + ID) return json(res, 200, { station: { streamUrl: 'http://localhost:' + audio.address().port + '/live' } });
    json(res, 404, {});
  });
  t.after(() => { for (const s of [up, audio]) { s.closeAllConnections(); s.close(); } });
  const upstream = 'http://127.0.0.1:' + up.address().port;

  const list = await call(null, '/api/openradio/stations?text=info&country=fr&limit=999&order=evil&extra=1', { upstream });
  assert.equal(list.status, 200);
  assert.equal(seen, '/api/stations?text=info&country=FR&order=popular&limit=50');
  const { stations } = JSON.parse(list.body);
  assert.deepEqual(stations.map(s => s.id), [ID, HLS]);
  assert.equal(stations[0].stream, '/api/openradio/stream/' + ID, 'HTTP stream goes through Cockpit');
  assert.equal(stations[0].favicon, '', 'insecure favicon dropped');
  assert.equal(stations[1].stream, 'https://live.example/index.m3u8');
  assert.equal(stations[1].hls, true);

  assert.deepEqual(JSON.parse((await call(null, '/api/openradio/now-playing/' + ID, { upstream })).body), { title: 'Le journal' });
  assert.equal((await call(null, '/api/openradio/now-playing/../../etc', { upstream })).status, 404);

  // Résolution injectée : le nom public pointe vers le serveur audio de test.
  const lookup = (host, o, cb) => o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
  const stream = await call(null, '/api/openradio/stream/' + ID, { upstream, lookup });
  assert.equal(stream.status, 200); assert.equal(stream.type, 'audio/aac'); assert.equal(stream.body, 'AUDIO');
  // Sans injection, « localhost » résout vers la boucle locale : refusé.
  assert.equal((await call(null, '/api/openradio/stream/' + ID, { upstream })).status, 403);
});

test('no upstream means no radio, never the public site; only GET', async () => {
  const off = await call(null, '/api/openradio/stations', { upstream: '' });
  assert.equal(off.status, 503); assert.doesNotMatch(off.body, /openradio\.space/);
  const s = await listen((req, res) => radio.handle(req, res, new URL(req.url, 'http://x'), json, { upstream: 'http://127.0.0.1:9' }));
  try { assert.equal((await fetch('http://127.0.0.1:' + s.address().port + '/api/openradio/stations', { method: 'POST' })).status, 405); }
  finally { s.closeAllConnections(); s.close(); }
});

test('relay rejects private, loopback and link-local destinations', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.1.236', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1']) assert.equal(radio.publicAddress(a), false, a);
  for (const a of ['8.8.8.8', '2a01:e0a::1', '::ffff:1.1.1.1']) assert.equal(radio.publicAddress(a), true, a);
});

test('dashboard module: Radio widget is registered and uses only the local OpenRadio', async () => {
  const { modules } = await import('../public/modules.js');
  assert.ok(modules.radio, 'module radio');
  const html = modules.radio.render({ widget: { id: 'w1' } });
  assert.match(html, /class="sp radio-mod"/);
  assert.match(html, /href="\/openradio\.html"/);
  assert.match(html, /data-radio="toggle"/);
  const src = fs.readFileSync(path.join(__dirname, '../public/radio.js'), 'utf8');
  assert.doesNotMatch(src, /openradio\.space|radio-browser\.info/);
  assert.match(src, /\/api\/openradio\//);
});

test('Radio widget: random button, and favourites stay listed during a search', async () => {
  const { radioView, radioState } = await import('../public/radio.js');
  const st = (id, name) => ({ id, name, stream: 'https://x/' + id, tags: [] });
  assert.match(radioView('w'), /data-radio="random"/);
  Object.assign(radioState, { favs: [st('a', 'Fav FM')], results: [st('b', 'Found FM')], query: 'found' });
  const html = radioView('w');
  assert.match(html, /Found FM/);
  assert.match(html, /Vos favoris[\s\S]*Fav FM/);
  Object.assign(radioState, { results: null, query: '', random: [st('c', 'Lucky FM')] });
  assert.match(radioView('w'), /Au hasard[\s\S]*Lucky FM[\s\S]*Vos favoris/);
  Object.assign(radioState, { favs: [], random: null });
});

test('server routes /api/openradio before other /api proxies', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.ok(src.indexOf("require('./openradio.cjs').handles") < src.indexOf("require('./godseye.cjs').handles"));
});
