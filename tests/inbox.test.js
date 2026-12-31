const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInbox } = require('../inbox.cjs');

const NOW = Date.parse('2026-12-19T10:00:00Z');
const ago = min => new Date(NOW - min * 60000).toISOString();
const snapshot = () => ({
  projects: [
    { id: 'p1', name: 'Cockpit', deployState: { registered: { status: 'ok' }, last: { id: 'd1', status: 'failed', message: 'Build cassé', finishedAt: ago(30) } } },
    { id: 'p2', name: 'Ancien', archived: true, deployState: { last: { status: 'failed' } } },
    { id: 'p3', name: 'Site', deployState: { registered: { status: 'ok' }, last: { status: 'rolled_back', finishedAt: ago(5) } } },
    { id: 'p4', name: 'Calme', deployState: { last: { status: 'succeeded' } } },
  ],
  tasks: [
    { id: 't1', code: 'CO-1', title: 'Vieille', status: 'review', projectId: 'p1', movedAt: ago(600) },
    { id: 't2', code: 'CO-2', title: 'Récente', status: 'review', projectId: 'p1', movedAt: ago(10) },
    { id: 't3', code: 'CO-3', title: 'En cours', status: 'doing', projectId: 'p1' },
    { id: 't4', code: 'CO-DOC1', title: 'Doc', status: 'review', projectId: 'p1', hidden: 'docs' },
  ],
  deployInfo: { p1: { missing: '', active: false }, p3: { missing: 'URL manquante', active: false } },
  capabilities: { deploy: { configured: true } },
});
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function setup(t, { env = {}, routes = {}, ha = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secret = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, value); return f; };
  if (ha) fs.writeFileSync(path.join(dir, 'ha-session.json'), JSON.stringify(ha));
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    for (const [pattern, handler] of Object.entries(routes)) if (String(url).includes(pattern)) return typeof handler === 'function' ? handler(url, options) : reply(handler);
    return reply({ error: 'inconnu' }, 404);
  };
  const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, typeof v === 'object' ? secret(v.file, v.value) : v]));
  const inbox = createInbox({ projects: { snapshot }, stateDir: dir, env: resolved, fetchImpl, now: () => NOW });
  return { inbox, calls };
}

test('Cockpit tasks to review and failed deployments are listed by severity then age, with real actions', async t => {
  const { inbox } = setup(t);
  const data = await inbox.snapshot();
  assert.deepEqual(data.items.map(i => i.id), ['deploy:p1', 'deploy:p3', 'task:t1', 'task:t2']);
  const [failed, rolled, oldest] = data.items;
  assert.equal(failed.severity, 'critical');
  assert.deepEqual(failed.actions.map(a => a.label), ['Voir le journal', 'Relancer']);
  assert.equal(failed.actions[1].url, '/api/projects/projects/p1/deploy');
  assert.match(failed.actions[1].confirm, /Cockpit/);
  // Déploiement impossible (réglage manquant) : pas de bouton mort, seulement le lien vers le journal.
  assert.deepEqual(rolled.actions.map(a => a.kind), ['open']);
  assert.deepEqual(oldest.actions, [{ kind: 'open', label: 'Ouvrir la tâche', target: { type: 'task', id: 't1' } }]);
  assert.equal(oldest.sourceLabel, 'Tâches');
  const unconfigured = data.sources.filter(s => !s.configured).map(s => s.id).sort();
  assert.deepEqual(unconfigured, ['cal', 'ha', 'media', 'proxmox']);
});

test('results are cached for 60 s; a forced refresh is throttled', async t => {
  let reads = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = NOW;
  const inbox = createInbox({ projects: { snapshot: () => { reads++; return snapshot(); } }, stateDir: dir, env: {}, fetchImpl: async () => reply({}), now: () => now });
  await inbox.snapshot(); await inbox.snapshot();
  assert.equal(reads, 2); // tâches + déploiements, une seule collecte
  now += 30000; await inbox.snapshot(); assert.equal(reads, 2);
  await inbox.snapshot({ force: true }); assert.equal(reads, 4);
  now += 1000; await inbox.snapshot({ force: true }); assert.equal(reads, 4); // moins de 5 s : le cache reste
  now += 61000; await inbox.snapshot(); assert.equal(reads, 6);
});

test('Cal.com bookings of the next 48 h, Seerr failures and Home Assistant alerts are read server side', async t => {
  const { inbox, calls } = setup(t, {
    env: {
      COCKPIT_CAL_API_URL: 'http://cal.local:3321', COCKPIT_CAL_URL: 'https://cal.example', COCKPIT_CAL_API_KEY_FILE: { file: 'cal', value: 'cal_live_secret\n' },
      COCKPIT_SEERR_URL: 'http://seerr.local:5055', COCKPIT_SEERR_WEB_URL: 'https://seerr.example', COCKPIT_SEERR_API_KEY_FILE: { file: 'seerr', value: 'seerr-secret' },
    },
    ha: { url: 'https://ha.example', token: 'ha-token' },
    routes: {
      '/v2/bookings': { status: 'success', data: [
        { id: 1, uid: 'abc', title: 'Mini-séance', status: 'accepted', start: '2026-12-19T15:00:00Z', end: '2026-12-19T16:00:00Z', attendees: [{ name: 'Alice' }] },
        { id: 2, uid: 'def', title: 'Séance', status: 'pending', start: '2026-12-20T09:00:00Z', end: '2026-12-20T10:00:00Z', attendees: [{ name: 'Bob' }] },
        { id: 3, uid: 'ghi', title: 'Annulée', status: 'cancelled', start: '2026-12-19T18:00:00Z', end: '2026-12-19T19:00:00Z' },
        { id: 4, uid: 'old', title: 'Passée', status: 'accepted', start: '2026-12-19T07:00:00Z', end: '2026-12-19T08:00:00Z' },
      ] },
      'filter=failed': { results: [{ id: 7, media: { tmdbId: 603, mediaType: 'movie' }, updatedAt: ago(120) }] },
      'filter=processing': { results: [{ id: 8, media: { tmdbId: 1399, mediaType: 'tv', downloadStatus: [{ title: 'Game S01E01', status: 'warning' }] }, updatedAt: ago(60) }, { id: 9, media: { downloadStatus: [{ status: 'downloading' }] } }] },
      '/api/v1/movie/603': { title: 'Matrix' },
      '/api/states': [
        { entity_id: 'binary_sensor.fuite_cuisine', state: 'on', last_changed: ago(3), attributes: { device_class: 'moisture', friendly_name: 'Fuite cuisine' } },
        { entity_id: 'binary_sensor.porte_entree', state: 'on', last_changed: ago(2), attributes: { device_class: 'door', friendly_name: 'Porte entrée' } },
        { entity_id: 'binary_sensor.porte_garage', state: 'on', last_changed: ago(45), attributes: { device_class: 'garage_door', friendly_name: 'Garage' } },
        { entity_id: 'binary_sensor.mouvement', state: 'on', last_changed: ago(1), attributes: { device_class: 'motion' } },
        { entity_id: 'light.salon', state: 'on', attributes: {} },
      ],
    },
  });
  const data = await inbox.snapshot();
  const ids = data.items.map(i => i.id);
  assert.deepEqual(ids.slice(0, 2), ['deploy:p1', 'ha:binary_sensor.fuite_cuisine']); // urgences en tête, la plus ancienne d'abord
  assert.ok(ids.includes('ha:binary_sensor.porte_garage'));
  assert.ok(!ids.includes('ha:binary_sensor.porte_entree'), 'porte ouverte depuis moins de 10 min : pas encore à traiter');
  assert.ok(!ids.some(id => id.includes('mouvement') || id.includes('salon')));
  assert.ok(ids.includes('cal:abc') && ids.includes('cal:def') && !ids.includes('cal:ghi') && !ids.includes('cal:old'));
  const pending = data.items.find(i => i.id === 'cal:def');
  assert.equal(pending.severity, 'high');
  assert.equal(pending.actions[0].target.url, 'https://cal.example/booking/def');
  const failed = data.items.find(i => i.id === 'seerr:failed:7');
  assert.equal(failed.title, 'Matrix · demande en échec');
  assert.deepEqual(failed.actions.map(a => a.label), ['Relancer', 'Voir la demande', 'Streaming']);
  assert.equal(failed.actions[0].url, '/api/inbox/seerr/7/retry');
  assert.equal(failed.actions[1].target.url, 'https://seerr.example/movie/603');
  assert.ok(ids.includes('seerr:stuck:8') && !ids.includes('seerr:stuck:9'));
  const garage = data.items.find(i => i.id === 'ha:binary_sensor.porte_garage');
  assert.deepEqual(garage.actions[0].target, { type: 'room', entity: 'binary_sensor.porte_garage', url: 'https://ha.example/history?entity_id=binary_sensor.porte_garage' });
  // Les clés restent côté serveur : envoyées aux services, jamais dans la réponse.
  const body = JSON.stringify(data);
  for (const secret of ['cal_live_secret', 'seerr-secret', 'ha-token']) assert.ok(!body.includes(secret), secret);
  assert.equal(calls.find(c => c.url.includes('/v2/bookings')).options.headers.Authorization, 'Bearer cal_live_secret');
  assert.equal(calls.find(c => c.url.includes('filter=failed')).options.headers['X-Api-Key'], 'seerr-secret');
  assert.ok(data.sources.every(s => s.ok || !s.configured), JSON.stringify(data.sources));
});

test('Proxmox: stopped guests, full disks and old backups point to the server tile', async t => {
  const { inbox } = setup(t, {
    env: { COCKPIT_PROXMOX_URL: 'http://pve.local:8006', COCKPIT_PROXMOX_TOKEN_FILE: { file: 'pve', value: 'cockpit@pve!inbox=1234-abcd' }, COCKPIT_PROXMOX_IGNORE: '999' },
    routes: {
      '/cluster/resources': { data: [
        { type: 'lxc', id: 'lxc/113', vmid: 113, name: 'application', node: 'pve', status: 'running', disk: 9e9, maxdisk: 10e9 },
        { type: 'qemu', id: 'qemu/120', vmid: 120, name: 'win', node: 'pve', status: 'stopped', disk: 0, maxdisk: 0 },
        { type: 'qemu', id: 'qemu/999', vmid: 999, name: 'ignoré', node: 'pve', status: 'stopped' },
        { type: 'lxc', id: 'lxc/900', vmid: 900, template: 1, status: 'stopped' },
        { type: 'storage', id: 'storage/pve/local', storage: 'local', node: 'pve', status: 'available', disk: 50, maxdisk: 100, content: 'backup,iso' },
        { type: 'storage', id: 'storage/pve/data', storage: 'data', node: 'pve', status: 'available', disk: 96, maxdisk: 100, content: 'images' },
      ] },
      '/storage/local/content': { data: [{ vmid: 113, ctime: Math.floor((NOW - 86400000) / 1000) }, { vmid: 120, ctime: Math.floor((NOW - 10 * 86400000) / 1000) }] },
    },
  });
  const data = await inbox.snapshot();
  const ids = data.items.map(i => i.id);
  assert.deepEqual(ids.filter(id => id.startsWith('pve:')).sort(), ['pve:backup:qemu/120', 'pve:disk:lxc/113', 'pve:disk:storage/pve/data', 'pve:stopped:qemu/120']);
  assert.equal(data.items[0].id, 'pve:disk:storage/pve/data'); // > 95 % : urgent
  assert.deepEqual(data.items.find(i => i.id === 'pve:stopped:qemu/120').actions[0].target, { type: 'widget', widget: 'server', url: 'http://pve.local:8006/#v1:0:=qemu%2F120' });
});

test('a failing source is reported without hiding the others', async t => {
  const { inbox } = setup(t, {
    env: { COCKPIT_SEERR_URL: 'http://seerr.local:5055', COCKPIT_SEERR_API_KEY_FILE: { file: 'seerr', value: 'k' } },
    routes: { '/api/v1/request': () => reply({}, 401) },
  });
  const data = await inbox.snapshot();
  const media = data.sources.find(s => s.id === 'media');
  assert.deepEqual([media.configured, media.ok, media.error], [true, false, 'accès refusé (clé invalide ?)']);
  assert.equal(data.items.length, 4);
});

test('the inbox route answers through the Cockpit server and retries a Seerr request', async t => {
  const { createServer } = require('../server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-srv-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = createServer({ projects: { snapshot, allowedRoute: () => false }, stateDir: dir, haSessionFile: path.join(dir, 'ha.json') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const r = await fetch(origin + '/api/inbox'); assert.equal(r.status, 200);
  const data = await r.json();
  assert.ok(data.items.some(i => i.id === 'task:t1'));
  const retry = await fetch(origin + '/api/inbox/seerr/7/retry', { method: 'POST' });
  assert.equal(retry.status, 502); // Seerr non configuré : message clair, aucune action fantôme
  assert.match((await retry.json()).error, /Seerr/);
  assert.equal((await fetch(origin + '/api/inbox/seerr/7/retry')).status, 405);
  assert.equal((await fetch(origin + '/api/inbox', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
});

test('the tile fills its height, keeps only real actions as buttons, and the detail panel shows everything', async () => {
  const { inboxView, compactRows, ageLabel } = await import('../public/inbox.js');
  const item = (n, severity = 'action') => ({ id: 'x' + n, source: 'projects', sourceLabel: 'Tâches', severity, title: 'Tâche <' + n + '>', detail: 'Cockpit', since: ago(n * 90),
    actions: [{ kind: 'open', label: 'Ouvrir la tâche', target: { type: 'task', id: 't' + n } }, { kind: 'run', label: 'Relancer', url: '/api/projects/projects/p/deploy', confirm: 'Sûr ?' }] });
  const sources = items => ({ demo: true, errors: {}, data: { inbox: { generatedAt: new Date().toISOString(), items, sources: [{ id: 'projects', label: 'Tâches', configured: true, ok: true, count: items.length }, { id: 'cal', label: 'Réservations', configured: false, ok: false, count: 0 }] } } });
  const list = Array.from({ length: 8 }, (_, i) => item(i + 1));
  const compact = inboxView({ widget: { id: 'w1', height: 2 }, sources: sources(list) });
  assert.equal((compact.match(/class="inbox-row/g) || []).length, 8); // CO-163 : celles qui ne tiennent pas entières sont masquées par le style
  assert.equal((compact.match(/class="inbox-btn"/g) || []).length, 8); // « Relancer » ; le titre remplace « Ouvrir la tâche »
  assert.doesNotMatch(compact, /inbox-head|>Ouvrir la tâche</);
  assert.match(compact, /class="upc-foot">.*Tout voir.*inbox-refresh/);
  assert.match(compact, /data-action="detail" data-id="w1">Tout voir \(8\)/);
  assert.match(compact, /Tâche &lt;1&gt;/);
  assert.match(compact, /data-action="inbox-open" data-kind="task" data-id="t1"/);
  assert.match(compact, /data-action="inbox-run" data-url="\/api\/projects\/projects\/p\/deploy" data-method="POST" data-confirm="Sûr \?"/);
  assert.equal(compactRows({ height: 1 }), 7); assert.equal(compactRows({ height: 3 }), 21); assert.equal(compactRows({}), 14);
  const detail = inboxView({ widget: { id: 'w1', height: 2 }, detail: true, sources: sources(list) });
  assert.equal((detail.match(/class="inbox-row/g) || []).length, 8);
  assert.doesNotMatch(detail, /Tout voir/);
  assert.match(detail, />Ouvrir la tâche<\/button>.*>Relancer<\/button>/);
  assert.match(detail, /non configurée sur le serveur/);
  const empty = inboxView({ widget: { id: 'w1' }, sources: sources([]) });
  assert.match(empty, /Rien à traiter/);
  assert.equal(ageLabel({ since: new Date(Date.now() - 3 * 3600000).toISOString() }), '3 h');
  assert.equal(ageLabel({ since: new Date(Date.now() - 2 * 86400000).toISOString() }), '2 j');
  assert.match(ageLabel({ at: new Date(Date.now() + 86400000).toISOString() }), /^demain \d\d:\d\d$/);
});

test('the module is offered in the library and wired into the dashboard', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/modules.js'), /inbox: meta\('À traiter', 'Quotidien', 'feedme', 'inbox'/);
  assert.match(read('public/native-renderers.js'), /inbox: 'À traiter'/);
  const app = read('public/app.js');
  for (const action of ['inbox-open', 'inbox-run', 'inbox-refresh']) assert.match(app, new RegExp(`case '${action}'`));
  assert.doesNotMatch(read('public/inbox.js'), /api[-_]?key|token/i);
});
