'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createServer } = require('../server');
const { parseM3u, createXmltvParser, xmltvTime, repairGuideIds } = require('../iptv.cjs');

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

test('parseM3u reads attributes, groups, the guide address and skips invalid entries', () => {
  const { channels, epg } = parseM3u('#EXTM3U url-tvg="http://g/epg.xml"\n#EXTINF:-1 tvg-id="tf1.fr" tvg-logo="http://l/tf1.png" group-title="France, TNT",TF1 HD\nhttp://s/1.ts\n#EXTINF:-1,Sans attributs\n#EXTGRP:Divers\nhttps://s/2.m3u8\n#EXTINF:-1,Cassée\nnot-a-url\n');
  assert.equal(epg, 'http://g/epg.xml');
  assert.equal(channels.length, 2);
  assert.deepEqual({ ...channels[0] }, { name: 'TF1 HD', group: 'France, TNT', logo: 'http://l/tf1.png', tvgId: 'tf1.fr', tvgName: '', num: '', url: 'http://s/1.ts' });
  assert.equal(channels[1].group, 'Divers');
});

test('XMLTV parser keeps programmes inside the window, with time zones and entities', () => {
  assert.equal(xmltvTime('20261207120000 +0100'), Date.UTC(2026, 11, 7, 11));
  const p = createXmltvParser({ from: Date.UTC(2026, 11, 7, 10), to: Date.UTC(2026, 11, 7, 14) });
  const xml = '<tv><channel id="a"><display-name>Chaîne A</display-name></channel><programme start="20261207110000 +0000" stop="20261207120000 +0000" channel="a"><title>Info &amp; météo</title><desc><![CDATA[Le <b>direct</b>]]></desc></programme>'
    + '<programme start="20261201000000 +0000" stop="20261201010000 +0000" channel="a"><title>Ancien</title></programme></tv>';
  for (let i = 0; i < xml.length; i += 7) p.write(xml.slice(i, i + 7)); // découpage arbitraire du flux
  const { programmes, names } = p.end();
  assert.equal(names.get('chaîne a'), 'a');
  assert.deepEqual(programmes.get('a').map(x => [x.title, x.desc]), [['Info & météo', 'Le <b>direct</b>']]);
});

test('IPTV API: add an M3U source, list channels, read the guide and relay HLS through signed links', async t => {
  const now = Date.now(), fmt = t => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
  const guide = zlib.gzipSync(`<tv><programme start="${fmt(now - 600000)}" stop="${fmt(now + 600000)}" channel="one"><title>Journal</title></programme></tv>`);
  const upstream = http.createServer((req, res) => {
    if (req.url === '/list.m3u') return res.end(`#EXTM3U url-tvg="http://127.0.0.1:${req.socket.localPort}/guide.xml.gz"\n#EXTINF:-1 tvg-id="one" group-title="Infos",Une\nhttp://127.0.0.1:${req.socket.localPort}/live/one.m3u8\n#EXTINF:-1 group-title="Films",Deux\nhttp://127.0.0.1:${req.socket.localPort}/live/two\n`);
    if (req.url === '/guide.xml.gz') return res.end(guide);
    if (req.url === '/live/one.m3u8') { res.setHeader('content-type', 'application/vnd.apple.mpegurl'); return res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\nhttp://10.0.0.1/evil.ts\n'); }
    if (req.url === '/live/seg1.ts') { res.setHeader('content-type', 'video/mp2t'); return res.end('TSDATA'); }
    if (req.url === '/live/two') { res.setHeader('content-type', 'text/html'); return res.end('<script>alert(1)</script>'); }
    res.statusCode = 404; res.end();
  });
  const up = await listen(upstream);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-iptv-'));
  const server = createServer({ stateDir });
  const port = await listen(server);
  t.after(() => { server.close(); upstream.close(); fs.rmSync(stateDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + port;
  const call = async (p, opts = {}) => { const r = await fetch(base + p, { ...opts, headers: { 'content-type': 'application/json' } }); return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), body: await r.text() }; };

  const bad = await call('/api/iptv/sources', { method: 'POST', body: JSON.stringify({ type: 'm3u', url: 'ftp://x' }) });
  assert.equal(bad.status, 400);
  const added = await call('/api/iptv/sources', { method: 'POST', body: JSON.stringify({ type: 'm3u', name: 'Test', url: `http://127.0.0.1:${up}/list.m3u` }) });
  assert.equal(added.status, 200, added.body);
  const { source } = JSON.parse(added.body);
  assert.equal(source.host, '127.0.0.1:' + up);
  assert.equal(JSON.stringify(JSON.parse((await call('/api/iptv/sources')).body)).includes('list.m3u'), false, 'adresse de la liste jamais renvoyée');
  assert.equal(fs.statSync(path.join(stateDir, 'iptv.json')).mode & 0o777, 0o600);

  const list = JSON.parse((await call(`/api/iptv/sources/${source.id}/channels`)).body);
  assert.deepEqual(list.groups, ['Infos', 'Films']);
  assert.equal(list.epg, true);
  assert.equal(JSON.stringify(list).includes('/live/'), false, 'adresses des flux jamais renvoyées');
  const [one, two] = list.channels;

  const epg = JSON.parse((await call(`/api/iptv/sources/${source.id}/epg?ids=${one.id},${two.id}`)).body);
  assert.deepEqual(epg.programmes[one.id].map(p => p.title), ['Journal']);
  assert.equal(epg.programmes[two.id], undefined);

  const play = JSON.parse((await call(`/api/iptv/sources/${source.id}/play/${one.id}`)).body);
  assert.equal(play.kind, 'hls');
  const m3u8 = await call(play.url);
  assert.equal(m3u8.type, 'application/vnd.apple.mpegurl');
  const links = m3u8.body.split('\n').filter(l => l.startsWith('/api/iptv/s/'));
  assert.equal(links.length, 2);
  assert.match(m3u8.body, /URI="\/api\/iptv\/s\/[\w-]+\.[\w-]+"/);
  assert.deepEqual(await call(links[0]).then(r => [r.status, r.body]), [200, 'TSDATA']);
  assert.equal((await call(links[1])).status, 403, 'adresse privée étrangère à la source refusée');
  assert.equal((await call(play.url.slice(0, -2) + 'xx')).status, 403, 'jeton modifié refusé');

  const html = await call(JSON.parse((await call(`/api/iptv/sources/${source.id}/play/${two.id}`)).body).url);
  assert.equal(html.type, 'application/octet-stream', 'contenu non vidéo jamais servi comme page');
  assert.match(html.csp, /sandbox/);

  assert.equal((await call(`/api/iptv/sources/${source.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(play.url)).status, 403, 'jetons d’une source supprimée inutilisables');
});

test('guide ids: variants borrow the matching guide, other channels\' guides are dropped, numbers and countries must match', () => {
  const ch = [['FR:Canal+Foot.SD', 'Studio_Comedy.fr'], ['FR:Canal+Foot.HD', 'CanalPlusFoot.fr'], ['FR:Canal+Foot.4K', ''],
    ['FR:Canal+360.HD', 'Studio_Comedy.fr'], ['FR:Studio Comedy HD', 'Studio_Comedy.fr'], ['beIN:Sport4.HD', 'beINSports1En.qa'],
    ['FR:beINSport1.HD', 'Studio_Comedy.fr'], ['beIN:Sport1.SD', 'beINSports1.qa'], ['FR:TF1.SD', '']].map(([name, tvgId]) => ({ name, tvgId }));
  repairGuideIds(ch);
  assert.deepEqual(ch.map(c => c.tvgId), ['CanalPlusFoot.fr', 'CanalPlusFoot.fr', 'CanalPlusFoot.fr', '', 'Studio_Comedy.fr', 'beINSports1En.qa', '', 'beINSports1.qa', '']);
});
