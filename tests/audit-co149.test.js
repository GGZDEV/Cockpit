// CO-149 : une source en panne se voit (agenda, Proxmox, caméra), et une tâche ne laisse qu'une notification non lue.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createProxmox } = require('../proxmox.cjs');
const { createInbox } = require('../inbox.cjs');
const { createNotifications } = require('../notifications.cjs');

globalThis.HD = { Auth: { servedByHA: () => false } };
globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window ||= globalThis;
const sourcesClass = async () => (await import('../public/data.js')).Sources;
const settle = () => new Promise(r => setTimeout(r, 5));
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'co149-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const NODE = [{ id: 'node/proxmox', type: 'node', node: 'proxmox', status: 'online' }];
const ENV = { COCKPIT_PROXMOX_URL: 'https://pve.invalid:8006', COCKPIT_PROXMOX_IGNORE: '' };
const denied = () => Object.assign(new Error('403'), { denied: true });

test('agenda : les pannes sont comptées, les autres agendas gardent leurs événements', async () => {
  const s = new (await sourcesClass())(), ev = { summary: 'Dentiste' };
  s.ha = { fetchCalendarEvents: async id => { if (id !== 'calendar.ok') throw new Error('erreur 400'); return [ev]; } };
  const of = ids => ids.map(entity_id => ({ entity_id }));
  s.calendarFor(of(['calendar.ok', 'calendar.a', 'calendar.b'])); await settle();
  const slot = s.calendarFor(of(['calendar.ok', 'calendar.a', 'calendar.b']));
  assert.equal(slot.failed, 2); assert.match(slot.error, /^2 agendas sur 3 ne répondent pas/); assert.deepEqual(slot.raw['calendar.ok'], [ev]);
  s.calendarFor(of(['calendar.a'])); await settle();
  assert.doesNotMatch(s.calendarFor(of(['calendar.a'])).error, /400|calendar\./, 'pas d’erreur technique');
  s.calendarFor(of(['calendar.ok'])); await settle();
  assert.equal(s.calendarFor(of(['calendar.ok'])).error, null);
});

test('caméra : direct en panne, puis image fixe en panne, puis nouvel essai après cinq minutes', async () => {
  const s = new (await sourcesClass())();
  assert.equal(s.cameraDown('camera.x'), 0);
  s.cameraFailed('camera.x', true); assert.equal(s.cameraDown('camera.x'), 1);
  s.cameraFailed('camera.x', false); assert.equal(s.cameraDown('camera.x'), 2);
  s.cameraFailures['camera.x'].at -= 300001; assert.equal(s.cameraDown('camera.x'), 0);
});

test('Proxmox : jeton sans droit = « none », ni sauvegarde connue ni « connecté »', async t => {
  const file = path.join(tmp(t), 'token'); fs.writeFileSync(file, 'a@pam!cockpit=0b4f2a1e-1111-2222-3333-444455556666');
  const request = async route => { if (route === '/cluster/resources') return NODE; if (route === '/version') return { version: '9.1' }; if (/\/tasks/.test(route)) return []; throw denied(); };
  const pve = createProxmox({ env: { ...ENV, COCKPIT_PROXMOX_TOKEN_FILE: file }, request });
  const d = await pve.snapshot();
  assert.equal(d.access, 'none'); assert.match(d.error, /PVEAuditor/); assert.equal(d.backups.known, false);
  assert.equal(pve.publicSettings().status.ok, false);
  assert.equal((await pve.testSettings()).noRights, true);
  // Avec PVEAuditor, seules les mises à jour restent refusées : lecture complète.
  const full = createProxmox({ env: { ...ENV, COCKPIT_PROXMOX_TOKEN_FILE: file }, request: async route => { if (route === '/cluster/resources') return [{ ...NODE[0], maxmem: 1 }, { type: 'lxc', vmid: 1, node: 'proxmox', status: 'running' }]; if (/apt/.test(route)) throw denied(); return []; } });
  assert.equal((await full.snapshot()).access, 'full');
});

test('À traiter : Proxmox sans droit est en panne, l’info trafic n’est pas une alerte', async t => {
  const dir = tmp(t), ha = path.join(dir, 'ha.json'), token = path.join(dir, 'token');
  fs.writeFileSync(ha, JSON.stringify({ url: 'http://ha.invalid', token: 'x' })); fs.writeFileSync(token, 'a@pam!cockpit=0b4f2a1e-1111');
  const on = (entity_id, attributes) => ({ entity_id, state: 'on', last_changed: '2026-12-22T10:00:00Z', attributes: { device_class: 'problem', ...attributes } });
  const fetchImpl = async url => ({ ok: true, status: 200, json: async () => /api\/states/.test(url) ? [on('binary_sensor.rer', { effect: 'SIGNIFICANT_DELAYS', severity: 30 }), on('binary_sensor.pompe', {})] : { data: NODE } });
  const inbox = createInbox({ projects: { snapshot: () => ({ projects: [], tasks: [] }) }, haSessionFile: ha, fetchImpl, env: { ...ENV, COCKPIT_PROXMOX_TOKEN_FILE: token } });
  const d = await inbox.snapshot({ force: true });
  assert.deepEqual(d.items.map(i => i.id), ['ha:binary_sensor.pompe']);
  const pve = d.sources.find(s => s.id === 'proxmox'); assert.equal(pve.ok, false); assert.match(pve.error, /sans droit de lecture/);
});

test('notifications : exécutée, déployée, déploiement réussi → une seule non lue ; remise non lue respectée', t => {
  const n = createNotifications({ stateDir: tmp(t), now: () => Date.parse('2026-12-22T12:00:00Z') }); t.after(() => n.close());
  const task = { id: 't1', code: 'CO-1', title: 'A', status: 'doing', projectId: 'p1', runs: [] }, p = { id: 'p1', name: 'Cockpit', deployState: {} };
  const see = () => n.observeProjects({ tasks: [task], projects: [p] }), unread = () => n.list({ unread: true }).items.map(i => i.title);
  see();
  Object.assign(task, { status: 'review', runs: [{ id: 'r1', status: 'succeeded', endedAt: '2026-12-22T12:01:00Z' }] }); see();
  p.deployState.last = { id: 'd1', status: 'succeeded', finishedAt: '2026-12-22T12:02:00Z' }; see();
  Object.assign(task, { status: 'deployed', deployCheck: 'd1', movedAt: '2026-12-22T12:02:01Z' }); see();
  assert.deepEqual(unread(), ['CO-1 · A · déployée']); assert.equal(n.list().total, 3, 'le journal garde tout');
  n.setRead('deploy:p1:d1:succeeded', false); see(); assert.equal(unread().length, 2);
  p.deployState.last = { id: 'd2', status: 'failed', finishedAt: '2026-12-22T12:03:00Z' }; see();
  assert.ok(unread().some(x => /déploiement échoué/.test(x)));
});

test('images : réduites à 1920 px de côté, jamais agrandies', async () => {
  const { fitWithin } = await import('../public/image-shrink.js');
  assert.deepEqual(fitWithin(3840, 2160), { width: 1920, height: 1080 }); assert.deepEqual(fitWithin(800, 1200), { width: 800, height: 1200 });
});

test('pièces : la disposition suit la pièce quand l’adresse de Home Assistant change', async () => {
  const { roomLayoutKey, savedRoomLayout, oldRoomKeys } = await import('../public/rooms.js');
  const at = baseUrl => ({ demo: false, ha: { baseUrl } }), room = { id: 'chambre' };
  const old = (url, id = 'chambre') => 'room:ha-' + encodeURIComponent(url) + ':' + id, A = 'http://maison.local:8123', B = 'https://maison.example';
  assert.equal(roomLayoutKey(at(A), room), roomLayoutKey(at(B), room));
  const layouts = { [old(A)]: [{ id: 'a' }], [old(B)]: [{ id: 'b' }], [old(A, 'grande_chambre')]: [{ id: 'x' }] };
  assert.equal(savedRoomLayout(layouts, at(B), room)[0].id, 'b', 'adresse actuelle d’abord');
  assert.equal(savedRoomLayout(layouts, at('https://nouvelle.example'), room)[0].id, 'a', 'sinon une autre adresse');
  assert.equal(savedRoomLayout({ [old(A)]: [{ id: 'a' }], [old(B)]: [] }, at(B), room).length, 0, 'page vidée exprès');
  assert.equal(savedRoomLayout({ [old(A)]: [] }, at(B), room), null);
  assert.equal(savedRoomLayout({ ...layouts, [roomLayoutKey(at(B), room)]: [{ id: 'n' }] }, at(B), room)[0].id, 'n');
  assert.deepEqual(oldRoomKeys(layouts, at(B), room), [old(B), old(A)]);
  assert.notEqual(savedRoomLayout(layouts, at(B), room), layouts[old(B)], 'copie : l’ancienne disposition reste intacte');
  assert.equal(savedRoomLayout(layouts, { demo: true }, room), null);
});

test('modules de l’ancienne application PC : message clair et bouton pour les retirer', async t => {
  globalThis.COCKPIT_SERVER_MODE = true; t.after(() => { delete globalThis.COCKPIT_SERVER_MODE; });
  const { modules, presets } = await import('../public/modules.js');
  for (const type of ['boards', 'feedme-weather']) {
    const html = modules[type].render({ widget: { id: 'w1', type }, sources: { data: {}, status: {} } });
    assert.match(html, /ne fonctionne plus/); assert.match(html, /data-action="remove" data-id="w1"/);
  }
  assert.ok(!presets.news.includes('boards'));
});
