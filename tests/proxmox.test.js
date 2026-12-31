const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createProxmox, parseSmart } = require('../proxmox.cjs');

const NOW = Date.parse('2026-12-19T10:00:00Z');
const S = NOW / 1000, DAY = 86400, GB = 1024 ** 3;
const TOKEN = 'cockpit@pve!tuile=0b4f2a1e-1111-2222-3333-444455556666';

// Réponses de l'API Proxmox (forme réelle des routes /api2/json/…, champ data déjà extrait).
function fixture(over = {}) {
  return {
    '/cluster/resources': [
      { id: 'node/pve', type: 'node', node: 'pve', status: 'online', cpu: 0.123, maxcpu: 8, mem: 20 * GB, maxmem: 32 * GB, disk: 30 * GB, maxdisk: 100 * GB, uptime: 3 * DAY },
      { id: 'node/pve2', type: 'node', node: 'pve2', status: 'offline' },
      { id: 'lxc/104', type: 'lxc', vmid: 104, name: 'openclaw', node: 'pve', status: 'running', cpu: 0.05, maxcpu: 4, mem: 2 * GB, maxmem: 8 * GB, disk: 20 * GB, maxdisk: 40 * GB, uptime: 2 * DAY, template: 0 },
      { id: 'qemu/200', type: 'qemu', vmid: 200, name: 'haos', node: 'pve', status: 'running', cpu: 0.02, maxcpu: 2, mem: 3 * GB, maxmem: 4 * GB, disk: 0, maxdisk: 32 * GB, uptime: 3600 },
      { id: 'lxc/113', type: 'lxc', vmid: 113, name: 'application', node: 'pve', status: 'stopped', mem: 0, maxmem: 4 * GB, disk: 0, maxdisk: 20 * GB, uptime: 0 },
      { id: 'lxc/900', type: 'lxc', vmid: 900, name: 'modele', node: 'pve', status: 'stopped', template: 1 },
      { id: 'storage/pve/local', type: 'storage', storage: 'local', node: 'pve', status: 'available', plugintype: 'dir', disk: 40 * GB, maxdisk: 100 * GB, content: 'iso,vztmpl,backup', shared: 0 },
      { id: 'storage/pve/local-zfs', type: 'storage', storage: 'local-zfs', node: 'pve', status: 'available', plugintype: 'zfspool', disk: 900 * GB, maxdisk: 1000 * GB, content: 'images,rootdir', shared: 0 },
      { id: 'storage/pve/nas', type: 'storage', storage: 'nas', node: 'pve', status: 'available', plugintype: 'nfs', disk: 1, maxdisk: 10, content: 'backup', shared: 1 },
      { id: 'storage/pve2/nas', type: 'storage', storage: 'nas', node: 'pve2', status: 'available', plugintype: 'nfs', disk: 1, maxdisk: 10, content: 'backup', shared: 1 },
    ],
    '/nodes/pve/status': { cpu: 0.15, loadavg: ['0.52', '0.61', '0.70'], memory: { total: 32 * GB, used: 24 * GB, free: 8 * GB }, swap: { total: 8 * GB, used: 1 * GB, free: 7 * GB }, uptime: 3 * DAY + 7200, cpuinfo: { cpus: 8, model: 'Intel(R) Core(TM) i5' }, pveversion: 'pve-manager/8.3.1/abc', kversion: 'Linux 6.17.13-1-pve', rootfs: { total: 100 * GB, used: 30 * GB } },
    '/nodes/pve/disks/zfs': [{ name: 'rpool', size: 1000 * GB, alloc: 600 * GB, free: 400 * GB, frag: 12, dedup: 1, health: 'DEGRADED' }],
    '/nodes/pve/disks/list': [
      { devpath: '/dev/sda', model: 'Samsung SSD 870', serial: 'S1', size: 1000 * GB, type: 'ssd', health: 'PASSED', wearout: 97 },
      { devpath: '/dev/nvme0n1', model: 'WD Black', serial: 'N1', size: 500 * GB, type: 'nvme', health: 'FAILED', wearout: 'N/A' },
    ],
    '/nodes/pve/disks/smart?disk=%2Fdev%2Fsda': { health: 'PASSED', type: 'ata', attributes: [
      { id: '  5', name: 'Reallocated_Sector_Ct', raw: '8' }, { id: '  9', name: 'Power_On_Hours', raw: '21345' }, { id: '194', name: 'Temperature_Celsius', raw: '34 (Min/Max 20/55)' },
    ] },
    '/nodes/pve/disks/smart?disk=%2Fdev%2Fnvme0n1': { health: 'FAILED', type: 'text', text: 'SMART/Health Information\nTemperature:                        41 Celsius\nPower On Hours:                     1,234\n' },
    '/nodes/pve/tasks?typefilter=vzdump&limit=200': [
      { type: 'vzdump', id: '200', status: 'OK', starttime: S - 2 * DAY - 600, endtime: S - 2 * DAY, node: 'pve' },
      { type: 'vzdump', id: '', status: 'job errors', starttime: S - DAY - 600, endtime: S - DAY, node: 'pve' },
      { type: 'vzdump', id: '104', starttime: S - 60, node: 'pve' }, // en cours
    ],
    '/nodes/pve/apt/update': [{ Package: 'pve-manager', OldVersion: '8.3.1', Version: '8.3.2', Title: 'PVE' }, { Package: 'zfsutils-linux', OldVersion: '2.2.6', Version: '2.2.7' }],
    '/nodes/pve/storage/local/content?content=backup': [{ volid: 'local:backup/vzdump-lxc-104.tar.zst', vmid: 104, ctime: S - 9 * DAY, subtype: 'lxc' }],
    '/nodes/pve/storage/nas/content?content=backup': [{ volid: 'nas:backup/vzdump-lxc-104-b.tar.zst', vmid: 104, ctime: S - 10 * DAY }, { volid: 'nas:backup/vzdump-qemu-200.vma.zst', vmid: 200, ctime: S - 3 * DAY }],
    ...over,
  };
}

function setup(t, { routes = fixture(), env = {}, token = TOKEN } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxmox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'token'); fs.writeFileSync(file, token + '\n');
  const calls = [];
  const request = async route => {
    calls.push(route);
    if (!(route in routes)) { const e = new Error('404'); throw e; }
    const v = routes[route]; if (v instanceof Error) throw v; return JSON.parse(JSON.stringify(v));
  };
  let clock = NOW;
  const pve = createProxmox({ env: { COCKPIT_PROXMOX_URL: 'https://192.168.1.253:8006/', COCKPIT_PROXMOX_TOKEN_FILE: file, ...env }, request, now: () => clock });
  return { pve, calls, tick: ms => { clock += ms; } };
}

test('Nœuds, invités, stockage, ZFS, SMART, sauvegardes et mises à jour calculés depuis l’API', async t => {
  const { pve } = setup(t);
  const d = await pve.snapshot();
  assert.equal(d.ok, true); assert.equal(d.url, 'https://192.168.1.253:8006');
  const [n1, n2] = d.nodes;
  assert.deepEqual([n1.name, n1.online, n1.cpu, n1.mem, n1.swap, n1.cpus, n1.uptime], ['pve', true, 15, 75, 12.5, 8, 3 * DAY + 7200]);
  assert.deepEqual(n1.load, [0.52, 0.61, 0.7]);
  assert.deepEqual([n2.name, n2.online, n2.cpu, n2.mem], ['pve2', false, null, null]);

  assert.deepEqual(d.guests.map(g => g.vmid), ['104', '113', '200'], 'modèle exclu, tri par vmid');
  const ct = d.guests[0], vm = d.guests[2], off = d.guests[1];
  assert.equal(ct.mem, 25); assert.equal(ct.disk, 50); assert.equal(ct.startedAt, new Date(NOW - 2 * DAY * 1000).toISOString());
  assert.equal(ct.lastBackup, new Date((S - 9 * DAY) * 1000).toISOString(), 'archive la plus récente tous stockages confondus');
  assert.equal(ct.backupAgeDays, 9); assert.equal(ct.backupStorage, 'local');
  assert.equal(vm.diskUsed, null, 'disque des VM inconnu sans agent invité');
  assert.equal(vm.backupAgeDays, 2, 'tâche vzdump OK plus récente que l’archive');
  assert.equal(off.running, false); assert.equal(off.mem, null); assert.equal(off.diskUsed, null, 'CT arrêté : disque inconnu'); assert.equal(off.lastBackup, '');

  assert.deepEqual(d.storage.map(s => [s.name, s.typeLabel, s.pct]), [['local-zfs', 'ZFS', 90], ['local', 'Répertoire', 40], ['nas', 'NFS', 10]], 'stockage partagé compté une fois, trié par occupation');
  assert.deepEqual(d.pools.map(p => [p.name, p.health, p.pct]), [['rpool', 'DEGRADED', 60]]);
  assert.deepEqual(d.disks.map(x => [x.dev, x.health, x.temp, x.hours, x.realloc]), [['/dev/sda', 'PASSED', 34, 21345, 8], ['/dev/nvme0n1', 'FAILED', 41, 1234, null]]);
  assert.deepEqual(d.updates, [{ node: 'pve', count: 2, packages: [{ name: 'pve-manager', from: '8.3.1', to: '8.3.2' }, { name: 'zfsutils-linux', from: '2.2.6', to: '2.2.7' }] }]);

  const texts = d.alerts.map(a => a.level + ' ' + a.text);
  assert.deepEqual(texts, [
    'critical Nœud pve2 hors ligne', 'critical Pool ZFS rpool : DEGRADED', 'critical Disque /dev/nvme0n1 (WD Black) : SMART en échec',
    'warning Stockage local-zfs à 90 %', 'warning CT 104 · openclaw : sauvegarde de 9 j', 'warning CT 113 · application : aucune sauvegarde', 'warning Tâche de sauvegarde en échec (pve)',
  ]);
  assert.deepEqual(d.warnings, []);
  assert.doesNotMatch(JSON.stringify(d), /0b4f2a1e|PVEAPIToken|cockpit@pve/, 'aucun secret dans la réponse');
});

test('Seuils : stockage > 95 % critique, invités ignorés, échec de sauvegarde d’un invité', async t => {
  const routes = fixture();
  routes['/cluster/resources'] = routes['/cluster/resources'].filter(r => r.type !== 'node' || r.node === 'pve').map(r => r.storage === 'local-zfs' ? { ...r, disk: 960 * GB } : r);
  routes['/nodes/pve/disks/zfs'] = [{ name: 'rpool', size: 10, alloc: 5, health: 'ONLINE' }];
  routes['/nodes/pve/disks/list'] = [];
  routes['/nodes/pve/tasks?typefilter=vzdump&limit=200'] = [{ type: 'vzdump', id: '200', status: 'ERROR: backup failed', starttime: S - 3600, endtime: S - 3000 }];
  const { pve } = setup(t, { routes, env: { COCKPIT_PROXMOX_IGNORE: '113, 104' } });
  const d = await pve.snapshot();
  assert.deepEqual(d.alerts.map(a => a.level + ' ' + a.text), ['critical Stockage local-zfs à 96 %', 'warning VM 200 · haos : dernière sauvegarde en échec']);
  assert.equal(d.guests.find(g => g.vmid === '200').backupFailed, new Date((S - 3000) * 1000).toISOString());
});

test('Erreurs partielles : SMART refusé ou mises à jour indisponibles ne cassent pas la tuile', async t => {
  const routes = fixture();
  delete routes['/nodes/pve/disks/smart?disk=%2Fdev%2Fsda'];
  delete routes['/nodes/pve/apt/update'];
  const { pve } = setup(t, { routes });
  const d = await pve.snapshot();
  assert.equal(d.ok, true);
  assert.equal(d.disks[0].health, 'PASSED', 'santé de /disks/list en repli');
  assert.equal(d.disks[0].temp, null);
  assert.deepEqual(d.updates, []);
  assert.deepEqual(d.warnings.sort(), ['Mises à jour : erreur inattendue', 'SMART : erreur inattendue']);
});

test('API injoignable, non configurée ou jeton illisible : repli signalé sans secret', async t => {
  const routes = fixture({ '/cluster/resources': new Error('ECONNREFUSED') });
  const { pve } = setup(t, { routes });
  const d = await pve.snapshot();
  assert.deepEqual([d.configured, d.ok, d.error], [true, false, 'erreur inattendue']);

  const none = createProxmox({ env: {}, request: async () => { throw new Error('ne doit pas être appelé'); } });
  assert.deepEqual([(await none.snapshot()).configured, (await none.snapshot()).ok], [false, false]);

  const { pve: bad } = setup(t, { token: 'pas-un-jeton' });
  assert.match((await bad.snapshot()).error, /jeton Proxmox incomplet ou illisible/);
});

test('Cache 30 s, données lentes (SMART, apt, archives) 10 min, actualisation forcée limitée', async t => {
  const { pve, calls, tick } = setup(t);
  await pve.snapshot();
  const first = calls.length;
  await pve.snapshot(); assert.equal(calls.length, first, 'servi depuis le cache');
  tick(31000); await pve.snapshot();
  const second = calls.slice(first);
  assert.ok(second.includes('/cluster/resources') && second.includes('/nodes/pve/status'));
  assert.ok(!second.some(r => /smart|apt|content|disks\/list/.test(r)), 'SMART, apt et archives gardés 10 min');
  await pve.snapshot({ force: true }); const n = calls.length;
  await pve.snapshot({ force: true }); assert.equal(calls.length, n, 'deux actualisations forcées à moins de 10 s : une seule requête');
  let sent;
  await pve.handle({ method: 'GET' }, {}, new URL('http://x/api/proxmox'), (res, status, body) => { sent = { status, body }; });
  assert.equal(sent.status, 200); assert.equal(sent.body.ok, true);
  await pve.handle({ method: 'POST' }, {}, new URL('http://x/api/proxmox'), (res, status) => { sent = { status }; });
  assert.equal(sent.status, 405);
});

test('Requête réelle : en-tête PVEAPIToken envoyé au seul serveur Proxmox, 401 → jeton invalide', async t => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === '/api2/json/cluster/resources' && req.headers.authorization === 'PVEAPIToken=' + TOKEN) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [] })); }
    res.writeHead(401); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxmox-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 't'); fs.writeFileSync(file, TOKEN);
  const base = 'http://127.0.0.1:' + server.address().port;
  const ok = await createProxmox({ env: { COCKPIT_PROXMOX_URL: base, COCKPIT_PROXMOX_TOKEN_FILE: file } }).snapshot();
  assert.equal(ok.ok, true); assert.deepEqual(ok.nodes, []);
  assert.equal(seen[0].auth, 'PVEAPIToken=' + TOKEN);
  fs.writeFileSync(file, 'x@pve!y=faux');
  const denied = await createProxmox({ env: { COCKPIT_PROXMOX_URL: base, COCKPIT_PROXMOX_TOKEN_FILE: file } }).snapshot();
  assert.equal(denied.error, 'accès refusé (jeton invalide ?)');
});

test('parseSmart : ATA, NVMe et valeurs absurdes', () => {
  assert.deepEqual(parseSmart({ attributes: [{ id: '190', name: 'Airflow_Temperature_Cel', raw: '38' }, { id: '9', name: 'Power_On_Hours', raw: '1234h+05m+01.123s' }] }), { temp: 38, hours: 1234, realloc: null });
  assert.deepEqual(parseSmart({ text: 'Temperature: 300 Celsius\nPower On Hours: 12' }), { temp: null, hours: 12, realloc: null });
  assert.deepEqual(parseSmart(null), { temp: null, hours: null, realloc: null });
});

test('Tuile : compact (état, CPU/RAM, stockage critique, sauvegarde la plus ancienne, alertes) et détail', async t => {
  const { proxmoxView, proxmoxSummary, withHaBadge, fmtBytes, fmtAge } = await import('../public/proxmox.js');
  const { pve } = setup(t);
  const data = await pve.snapshot();
  const sources = { demo: true, errors: {}, data: {} };
  const sum = proxmoxSummary(data);
  assert.deepEqual([sum.online, sum.total, sum.critical, sum.warning, sum.storage.name, sum.oldest.vmid, sum.backupLate, sum.updates], [1, 2, 3, 4, 'local-zfs', '113', true, 2]);
  assert.deepEqual(proxmoxSummary(data, { device: 'pve:pve' }).nodes.map(x => x.name), ['pve']);
  assert.equal(proxmoxSummary(data, { device: 'ancien-id-ha' }).nodes.length, 2, 'un ancien choix Home Assistant ne masque pas tout');

  const compact = proxmoxView({ widget: { id: 'w9', width: 2, height: 3 }, sources }, data, NOW);
  assert.match(compact, /1\/2 nœuds</);
  assert.match(compact, /pvx-pill is-crit">3 critiques/); assert.match(compact, /pvx-pill is-warn">4 alertes/);
  assert.match(compact, /<span>CPU<\/span><b>15 %<\/b>/); assert.match(compact, /<span>RAM<\/span><b>75 %<\/b>/);
  assert.match(compact, /pvx-fact is-warn"><span title="Stockage le plus plein">Stockage<\/span><b>local-zfs · 90 %/);
  assert.match(compact, /pvx-fact is-crit"><span>Pool ZFS<\/span><b>rpool · DEGRADED/);
  assert.match(compact, /pvx-fact is-warn"><span title="Sauvegarde la plus ancienne">Sauvegarde<\/span><b>CT 113 · application · aucune/);
  assert.match(compact, /hors ligne/);
  assert.match(compact, /data-action="detail" data-id="w9"/);
  assert.match(compact, /data-action="proxmox-refresh"/);
  assert.equal((compact.match(/<li class="is-(crit|warn)">/g) || []).length, 4, 'tuile haute : 4 alertes, le reste en « + n »');
  assert.match(compact, /is-more">\+ 3/);

  const detail = proxmoxView({ widget: { id: 'w9' }, detail: true, sources }, data, NOW);
  for (const title of ['Nœuds', 'VM et conteneurs', 'Stockage', 'Disques physiques (SMART)', 'Sauvegardes', 'Mises à jour']) assert.match(detail, new RegExp('<h4>' + title.replace(/[()]/g, '\\$&')));
  assert.match(detail, /0,52 · 0,61 · 0,70/);
  assert.match(detail, /24 Go \/ 32 Go/);
  assert.match(detail, /Swap/);
  assert.match(detail, /CT 104 · openclaw/); assert.match(detail, /il y a 9 j/);
  assert.match(detail, /pvx-tr is-late" role="row"><span role="cell" data-label="Invité"><b>CT 104/);
  assert.match(detail, /ZFS/); assert.match(detail, /DEGRADED/);
  assert.match(detail, /is-crit">FAILED/); assert.match(detail, /34 °C/); assert.match(detail, /21\s345 h/); assert.match(detail, /is-warn">8</);
  assert.match(detail, /pve-manager<\/b> <small>8\.3\.1 → 8\.3\.2/);
  assert.match(detail, /data-kind="url" data-url="https:\/\/192\.168\.1\.253:8006">Ouvrir Proxmox/);

  assert.match(withHaBadge('<div class="mod-head"><h2>Serveur</h2></div>', 'API Proxmox : injoignable'), /<\/h2><span class="pvx-ha" title="API Proxmox : injoignable">via HA<\/span>/);
  assert.match(withHaBadge('<div>x</div>', ''), /^<div class="pvx-ha-row">/);
  assert.equal(fmtBytes(1.5 * GB), '1,5 Go'); assert.equal(fmtBytes(2 * 1024 ** 4), '2 To');
  assert.equal(fmtAge(new Date(NOW - 3 * 3600000).toISOString(), NOW), 'il y a 3 h');
});

test('Branchements : route serveur, rendu de la tuile, bouton Actualiser, aucune nouvelle page', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('server.js'), /require\('\.\/proxmox\.cjs'\)\.handles\(url\.pathname\)/);
  assert.match(read('public/native-renderers.js'), /type === 'server' && !c\.pveFallback/);
  assert.match(read('public/app.js'), /case 'proxmox-refresh'/);
  assert.match(read('public/modules.js'), /system: \['system', 'server', 'updates', 'sensors', 'guests'\]/, 'tuiles Système inchangées');
  assert.doesNotMatch(read('public/proxmox.js'), /PVEAPIToken|TOKEN_FILE/, 'le navigateur ne voit jamais le jeton');
});

test('Réglages depuis Cockpit : vérifiés avant enregistrement, fichier 600, secret jamais renvoyé, prioritaires sur l’environnement', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxmox-set-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const routes = { ...fixture(), '/version': { version: '8.3.2' } };
  const request = async (route, cfg) => {
    seen.push({ route, cfg });
    if (cfg.token !== TOKEN) throw new Error('401');
    if (!(route in routes)) throw new Error('404'); return JSON.parse(JSON.stringify(routes[route]));
  };
  let changed = 0;
  const pve = createProxmox({ stateDir: dir, env: {}, request, now: () => NOW, onChange: () => { changed++; } });
  assert.equal(pve.publicSettings().source, 'none');
  assert.equal((await pve.snapshot()).configured, false);

  const call = async (method, pathname, body) => { let out; const req = (async function* () { if (body) yield JSON.stringify(body); })(); req.method = method; await pve.handle(req, {}, new URL('http://x' + pathname), (res, status, value) => { out = { status, body: value }; }); return out; };
  const [id, secret] = TOKEN.split('=');
  let r = await call('PUT', '/api/proxmox/settings', { url: 'pas une adresse', tokenId: id, secret });
  assert.equal(r.status, 400); assert.match(r.body.error, /Adresse invalide/);
  r = await call('PUT', '/api/proxmox/settings', { url: 'https://192.168.1.253:8006', tokenId: id, secret: 'mauvais-secret' });
  assert.equal(r.status, 400); assert.match(r.body.error, /Rien n’a été enregistré/);
  assert.equal(fs.existsSync(path.join(dir, 'proxmox.json')), false, 'accès refusé : rien n’est écrit');

  r = await call('PUT', '/api/proxmox/settings', { url: 'https://192.168.1.253:8006/#v1', tokenId: TOKEN, insecure: true, ignore: '113, 104 abc', storageWarn: 80, backupDays: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.test, { version: '8.3.2', nodes: 2, guests: 3 });
  assert.deepEqual({ ...r.body.settings, status: undefined }, { source: 'settings', url: 'https://192.168.1.253:8006', tokenId: id, hasSecret: true, insecure: true, ignore: ['113', '104'], storageWarn: 80, backupDays: 3, canSave: true, status: undefined });
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(secret), 'secret jamais renvoyé');
  const file = path.join(dir, 'proxmox.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(changed, 1, 'cache vidé et « À traiter » prévenu');

  // Secret laissé vide : on garde celui enregistré pour le même identifiant.
  r = await call('PUT', '/api/proxmox/settings', { url: 'https://192.168.1.253:8006', tokenId: id, secret: '', storageWarn: 90, backupDays: 7, insecure: false });
  assert.equal(r.status, 200); assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).secret, secret); assert.equal(r.body.settings.insecure, false);

  const d = await pve.snapshot();
  assert.equal(d.ok, true); assert.equal(d.thresholds.storageWarn, 90);
  assert.ok(seen.at(-1).cfg.token === TOKEN);

  assert.equal((await call('POST', '/api/proxmox/settings/test')).body.ok, true);
  assert.equal((await call('GET', '/api/proxmox/settings')).body.source, 'settings');
  r = await call('DELETE', '/api/proxmox/settings');
  assert.equal(r.body.settings.source, 'none'); assert.equal(fs.existsSync(file), false);
});

test('Seuils et invités ignorés réglés dans Cockpit, appliqués aux alertes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxmox-th-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [tokenId, secret] = TOKEN.split('=');
  fs.writeFileSync(path.join(dir, 'proxmox.json'), JSON.stringify({ url: 'https://pve.lan:8006', tokenId, secret, storageWarn: 95, backupDays: 10, ignore: ['113'] }));
  const routes = fixture();
  const pve = createProxmox({ stateDir: dir, env: { COCKPIT_PROXMOX_URL: 'https://autre:8006', COCKPIT_PROXMOX_TOKEN_FILE: '/nexiste/pas' }, request: async route => { if (!(route in routes)) throw new Error('404'); return JSON.parse(JSON.stringify(routes[route])); }, now: () => NOW });
  const d = await pve.snapshot();
  assert.equal(d.url, 'https://pve.lan:8006', 'réglages Cockpit prioritaires sur l’environnement');
  assert.ok(!d.alerts.some(a => a.kind === 'storage'), 'local-zfs à 90 % sous le seuil de 95 %');
  assert.ok(!d.alerts.some(a => /CT 104 .*sauvegarde de 9 j/.test(a.text)), '9 j < 10 j');
  assert.ok(!d.alerts.some(a => /CT 113/.test(a.text)), 'invité ignoré');
});
