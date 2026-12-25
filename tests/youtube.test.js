const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { once } = require('node:events');
const service = require('../deploy/youtube/server.cjs');
const { createServer } = require('../server.js');
const ID = 'jNQXAC9IVRw';

test('CO-157 : tous les liens YouTube courants sont reconnus, les autres refusés', async () => {
  const { videoId } = await import('../public/youtube.js');
  for (const link of ['https://www.youtube.com/watch?v=' + ID, 'youtube.com/watch?list=PL1&v=' + ID + '&t=3s', `https://youtu.be/${ID}?si=abc`, 'https://m.youtube.com/shorts/' + ID, 'https://music.youtube.com/watch?v=' + ID, 'https://www.youtube.com/live/' + ID, `Regarde : https://youtu.be/${ID}`]) assert.equal(videoId(link), ID, link);
  for (const link of ['', null, 'bonjour', 'https://exemple.fr/watch?v=' + ID, 'https://youtube.com.exemple.fr/watch?v=' + ID, 'https://www.youtube.com/@chaine', 'https://youtu.be/court', 'https://www.youtube.com/playlist?list=PL1']) assert.equal(videoId(link), '', String(link));
});

test('CO-157 : la tuile propose les qualités de la vidéo et échappe son titre', async () => {
  const { youtubeView, state, quality } = await import('../public/youtube.js');
  assert.match(youtubeView(), /value="1080" selected/);
  state.info = { id: ID, title: '<b>Titre', channel: 'Chaîne', duration: 3725, heights: [720, 360] };
  assert.equal(quality(), 720); assert.doesNotMatch(youtubeView(), /1080p|<b>/); assert.match(youtubeView(), /1:02:05/);
  state.format = 'mp3'; assert.equal(quality(), 320); assert.match(youtubeView(), /128 kbit\/s/);
  state.job = { id: 'x', state: 'done', name: '"><script>.mp3', size: 5e6 }; assert.match(youtubeView(), /5 Mo/); assert.doesNotMatch(youtubeView(), /<script>/);
});

test('CO-157 : demande contrôlée, erreurs traduites, qualités lues', () => {
  assert.deepEqual(service.request({ id: ID, format: 'mp3', quality: 192, autre: 1 }), { id: ID, format: 'mp3', quality: 192 });
  for (const bad of [null, {}, { id: '--exec=ls', format: 'mp4', quality: 720 }, { id: ID, format: 'mp4', quality: 192 }, { id: ID, format: 'avi', quality: 720 }]) assert.equal(service.request(bad), null);
  assert.deepEqual(service.progress('@@ none 50 200 NA'), { step: 'audio', percent: 25 }); assert.equal(service.progress('autre'), null);
  assert.match(service.failure('ERROR: [youtube] x: Private video. Sign in'), /privée/);
  assert.deepEqual(service.describe({ formats: [{ vcodec: 'avc1', format_note: '1080p60', width: 1920, height: 804 }, { vcodec: 'vp9', width: 360, height: 640 }, { vcodec: 'none' }] }).heights, [1080, 360]);
});

test('CO-157 : de la demande au fichier, à travers Cockpit', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co157-')), command = path.join(dir, 'yt-dlp');
  // Faux yt-dlp : écrit le fichier dans le dossier demandé (-P).
  fs.writeFileSync(command, `#!${process.execPath}\nconst a = process.argv; if (a.at(-1).endsWith('aaaaaaaaaaa')) { console.error('ERROR: [youtube] a: Video unavailable'); process.exit(1); }\nconsole.log('@@ none 1 2 NA'); require('fs').writeFileSync(a[a.indexOf('-P') + 1] + '/Été (live).mp3', 'son');\n`, { mode: 0o755 });
  const companion = service.createService({ dir: path.join(dir, 'jobs'), command, minFree: 0 }).listen(0, '127.0.0.1'); await once(companion, 'listening');
  process.env.COCKPIT_YOUTUBE_UPSTREAM = 'http://127.0.0.1:' + companion.address().port;
  const cockpit = createServer({ serverMode: false, projects: {}, stateDir: path.join(dir, 'state') }).listen(0, '127.0.0.1'); await once(cockpit, 'listening');
  t.after(() => { delete process.env.COCKPIT_YOUTUBE_UPSTREAM; for (const s of [cockpit, companion]) { s.close(); s.closeAllConnections(); } fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (route, options) => fetch(`http://127.0.0.1:${cockpit.address().port}/api/youtube/${route}`, options);
  const create = body => call('jobs', { method: 'POST', body: JSON.stringify(body) });
  const finished = async created => { let job = await created.json(); while (['queued', 'running'].includes(job.state)) { await new Promise(r => setTimeout(r, 20)); job = await (await call('jobs/' + job.id)).json(); } return job; };
  assert.equal((await create({ id: 'https://exemple.fr', format: 'mp3', quality: 320 })).status, 400);
  assert.equal((await call('healthz')).status, 404);
  assert.match((await finished(await create({ id: 'aaaaaaaaaaa', format: 'mp3', quality: 320 }))).error, /pas disponible/);
  const job = await finished(await create({ id: ID, format: 'mp3', quality: 320 }));
  assert.equal(job.state, 'done'); assert.equal(job.name, 'Été (live).mp3');
  const file = await call(`jobs/${job.id}/file`);
  assert.equal(file.headers.get('content-type'), 'audio/mpeg'); assert.match(file.headers.get('content-disposition'), /^attachment;.*%C3%89t%C3%A9%20%28live%29\.mp3$/);
  assert.equal(await file.text(), 'son');
  assert.equal((await call('jobs/' + job.id, { method: 'DELETE' })).status, 200); assert.equal((await call('jobs/' + job.id)).status, 404);
  process.env.COCKPIT_YOUTUBE_UPSTREAM = 'http://127.0.0.1:9';
  const down = await call('info/' + ID); assert.equal(down.status, 502); assert.match((await down.json()).error, /ne répond pas/);
});

test('CO-157 : sans « source », la recette fait construire l’image par Compose', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../deploy/youtube', file), 'utf8');
  assert.equal(JSON.parse(read('application.json')).source, undefined);
  assert.match(read('docker-compose.yml'), /build:\n {6}context: \.\.\/\.\.\n {6}dockerfile: deploy\/youtube\/Dockerfile/);
});
