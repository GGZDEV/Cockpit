const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createNotifications, filterItems, cleanSettings } = require('../notifications.cjs');

const T0 = Date.parse('2026-12-20T10:00:00Z');
const at = min => new Date(T0 + min * 60000).toISOString();
function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = T0;
  const make = (extra = {}) => createNotifications({ stateDir: dir, now: () => clock, ...options, ...extra });
  const n = make();
  t.after(() => n.close());
  return { dir, n, make, tick: min => { clock += min * 60000; } };
}
const state = (tasks, projects = [{ id: 'p1', name: 'Cockpit' }]) => ({ projects, tasks });

test('création sans doublon : un même identifiant ne crée qu’une notification', t => {
  const { n } = setup(t);
  assert.ok(n.add({ id: 'x', source: 'tasks', title: 'Un', severity: 'info' }));
  assert.equal(n.add({ id: 'x', source: 'tasks', title: 'Un encore' }), null);
  assert.equal(n.list().items.length, 1);
  assert.equal(n.list().items[0].title, 'Un');
});

test('historique borné aux plus récentes, purge des trop anciennes', t => {
  const { n, tick } = setup(t, { limit: 5, maxAge: 60 * 60000 });
  for (let i = 0; i < 8; i++) { n.add({ id: 'n' + i, source: 'tasks', title: 'N' + i }); tick(1); }
  const items = n.list().items;
  assert.equal(items.length, 5);
  assert.deepEqual(items.map(i => i.id), ['n7', 'n6', 'n5', 'n4', 'n3']);
  // une fois sortie de l'historique, une notification plus ancienne que tout ce qui reste n'y revient pas
  assert.equal(n.add({ id: 'old', source: 'tasks', title: 'Vieille', at: at(-30) }), null);
  tick(120);
  assert.equal(n.list().items.length, 0, 'au-delà de maxAge, tout est purgé');
});

test('passage lu / non lu, tout marquer comme lu, suppression', t => {
  const { n } = setup(t);
  n.add({ id: 'a', source: 'tasks', title: 'A' }); n.add({ id: 'b', source: 'deploy', title: 'B' }); n.add({ id: 'c', source: 'deploy', title: 'C' });
  assert.equal(n.list().unread, 3);
  n.setRead('a', true); assert.equal(n.list().unread, 2);
  n.setRead('a', false); assert.equal(n.list().unread, 3);
  assert.equal(n.readAll({ source: 'deploy' }), 2);
  assert.equal(n.list().unread, 1);
  assert.equal(n.list().items.length, 3, 'une notification lue reste dans l’historique');
  assert.equal(n.remove('b'), true); assert.equal(n.remove('b'), false);
  assert.equal(n.clear({ readOnly: true }), 1);
  assert.deepEqual(n.list().items.map(i => i.id), ['a']);
});

test('filtrage par source et par sévérité', t => {
  const { n } = setup(t);
  n.add({ id: 'a', source: 'tasks', severity: 'success', title: 'A' });
  n.add({ id: 'b', source: 'deploy', severity: 'critical', title: 'B' });
  n.add({ id: 'c', source: 'proxmox', severity: 'warning', title: 'C' });
  assert.deepEqual(n.list({ source: 'deploy' }).items.map(i => i.id), ['b']);
  assert.deepEqual(n.list({ source: 'tasks,proxmox' }).items.map(i => i.id).sort(), ['a', 'c']);
  assert.deepEqual(n.list({ severity: 'critical' }).items.map(i => i.id), ['b']);
  assert.equal(filterItems([{ source: 'x', severity: 'info', read: true }], { unread: true }).length, 0);
});

test('persistance : le journal et l’état de référence survivent à un redémarrage', t => {
  const { n, make } = setup(t);
  n.add({ id: 'a', source: 'tasks', title: 'A' }); n.setRead('a'); n.flush();
  const again = make(); t.after(() => again.close());
  assert.equal(again.list().items[0].read, true);
});

test('tâches : premier passage appris sans bruit, puis chaque changement de colonne une seule fois', t => {
  const { n, make, tick } = setup(t);
  const task = { id: 't1', code: 'CO-1', title: 'Cloche', projectId: 'p1', status: 'doing', runs: [] };
  assert.equal(n.observeProjects(state([task])).length, 0);
  tick(1);
  Object.assign(task, { status: 'done', movedAt: at(1) });
  const created = n.observeProjects(state([task]));
  assert.equal(created.length, 1);
  assert.equal(created[0].title, 'CO-1 · Cloche · terminée');
  assert.deepEqual(created[0].link, { type: 'task', id: 't1' });
  assert.equal(n.observeProjects(state([task])).length, 0, 'relire le même état ne répète rien');
  n.flush();
  const again = make(); t.after(() => again.close());
  assert.equal(again.observeProjects(state([task])).length, 0, 'ni après un redémarrage');
});

test('fin d’exécution : résultat et jetons, colonne « à valider » racontée dans la même notification', t => {
  const { n, tick } = setup(t);
  const task = { id: 't1', code: 'CO-2', title: 'Run', projectId: 'p1', status: 'doing', runs: [{ id: 'r0', status: 'succeeded', endedAt: at(-5) }] };
  n.observeProjects(state([task]));
  tick(2);
  task.runs.push({ id: 'r1', status: 'succeeded', outcome: 'result', endedAt: at(1), metrics: { totalTokens: 12345 } });
  task.status = 'review';
  const created = n.observeProjects(state([task]));
  assert.equal(created.length, 1);
  assert.equal(created[0].id, 'run:r1');
  assert.equal(created[0].severity, 'success');
  assert.match(created[0].detail, /Tâche à valider/);
  assert.match(created[0].detail, /12 345 jetons/);
  tick(1);
  task.runs.push({ id: 'r2', status: 'failed', error: 'Plantage', endedAt: at(3) });
  task.status = 'blocked';
  const failed = n.observeProjects(state([task]));
  assert.equal(failed.length, 1);
  assert.equal(failed[0].severity, 'critical');
  assert.match(failed[0].title, /en échec/);
});

test('déploiements : réussi, échoué, annulé ; un déploiement en cours ne notifie rien', t => {
  const { n } = setup(t);
  const p = { id: 'p1', name: 'Cockpit', deployState: { last: { id: 'd1', status: 'succeeded', finishedAt: at(-10) } } };
  n.observeProjects(state([], [p]));
  p.deployState.last = { id: 'd2', status: 'running' };
  assert.equal(n.observeProjects(state([], [p])).length, 0);
  p.deployState.last = { id: 'd2', status: 'failed', message: 'Build cassé', finishedAt: at(1) };
  const [failed] = n.observeProjects(state([], [p]));
  assert.equal(failed.severity, 'critical'); assert.match(failed.detail, /Build cassé/); assert.deepEqual(failed.link, { type: 'project', id: 'p1' });
  p.deployState.last = { id: 'd3', status: 'rolled_back', finishedAt: at(2) };
  assert.match(n.observeProjects(state([], [p]))[0].title, /annulé/);
  assert.equal(n.observeProjects(state([], [p])).length, 0);
});

test('familles coupées : rien n’est créé, et les réactiver ne rejoue pas le passé', t => {
  const { n } = setup(t);
  const task = { id: 't1', code: 'CO-3', title: 'Muet', projectId: 'p1', status: 'doing', runs: [] };
  n.observeProjects(state([task]));
  n.updateSettings({ families: { tasks: false } });
  task.status = 'done';
  assert.equal(n.observeProjects(state([task])).length, 0);
  n.updateSettings({ families: { tasks: true } });
  assert.equal(n.observeProjects(state([task])).length, 0);
});

test('alertes de « À traiter » : une seule notification par apparition, rien pour un état déjà connu', t => {
  const { n, tick } = setup(t);
  const read = items => ({ sources: [{ id: 'proxmox', configured: true, ok: true }, { id: 'projects', configured: true, ok: true }], items });
  const stopped = { id: 'pve:stopped:lxc/101', source: 'proxmox', severity: 'high', title: 'CT 101 · arrêté', detail: 'Nœud pve', actions: [{ kind: 'open', target: { type: 'widget', widget: 'server', url: 'https://pve:8006/' } }] };
  const disk = { id: 'pve:disk:local', source: 'proxmox', severity: 'critical', title: 'Stockage local · 96 %', actions: [] };
  assert.equal(n.observeInbox(read([disk])).length, 0, 'première lecture : état appris');
  const created = n.observeInbox(read([disk, stopped, { id: 'task:x', source: 'projects', severity: 'action', title: 'À valider' }]));
  assert.equal(created.length, 1);
  assert.equal(created[0].severity, 'warning');
  assert.deepEqual(created[0].link, { type: 'widget', id: 'server', url: 'https://pve:8006/' });
  assert.equal(n.observeInbox(read([disk, stopped])).length, 0, 'toujours là : pas de répétition');
  assert.equal(n.observeInbox({ sources: [{ id: 'proxmox', configured: true, ok: false }], items: [] }).length, 0, 'source en panne : rien n’est réglé');
  assert.equal(n.observeInbox(read([disk, stopped])).length, 0);
  n.observeInbox(read([disk])); tick(5);
  assert.equal(n.observeInbox(read([disk, stopped])).length, 1, 'revenue après avoir disparu : nouvelle notification');
});

test('réglages : nettoyés, sévérités système et bureau Windows', t => {
  const s = cleanSettings({ families: { media: false, inconnue: true }, system: ['critical', 'nimporte'], desktop: 1 });
  assert.equal(s.families.media, false); assert.equal(s.families.tasks, true); assert.equal('inconnue' in s.families, false);
  assert.deepEqual(s.system, ['critical']); assert.equal(s.desktop, true);
  const { n } = setup(t);
  n.add({ id: 'w', source: 'deploy', severity: 'warning', title: 'W' }); n.add({ id: 'i', source: 'tasks', severity: 'info', title: 'I' });
  assert.deepEqual(n.desktop().items, [], 'bureau Windows coupé par défaut');
  n.updateSettings({ desktop: true });
  assert.deepEqual(n.desktop().items.map(i => i.id), ['w']);
});

test('routes HTTP : liste filtrée, lu, tout lu, suppression, réglages', async t => {
  const { n } = setup(t);
  n.add({ id: 'run:a', source: 'tasks', title: 'A' }); n.add({ id: 'deploy:p:1', source: 'deploy', severity: 'critical', title: 'B' });
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  const server = http.createServer((req, res) => n.handle(req, res, new URL(req.url, 'http://x'), json));
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/notifications';
  const call = async (p, init) => { const r = await fetch(base + p, init && init.body ? { ...init, headers: { 'Content-Type': 'application/json' } } : init); return { status: r.status, body: await r.json() }; };
  assert.deepEqual((await call('?source=deploy')).body.items.map(i => i.id), ['deploy:p:1']);
  assert.equal((await call('/summary')).body.unread, 2);
  assert.equal((await call('/item/' + encodeURIComponent('run:a') + '/read', { method: 'POST', body: '{}' })).body.unread, 1);
  assert.equal((await call('/item/inconnue/read', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await call('/read-all', { method: 'POST', body: '{}' })).body.unread, 0);
  assert.equal((await call('/item/' + encodeURIComponent('run:a'), { method: 'DELETE' })).status, 200);
  assert.equal((await call('/settings', { method: 'PUT', body: JSON.stringify({ families: { ha: false }, desktop: true }) })).body.settings.families.ha, false);
  assert.equal((await call('/settings')).body.settings.desktop, true);
  assert.equal((await call('/settings', { method: 'POST' })).status, 405);
});

test('serveur Cockpit : /api/notifications suit le service Projets sans IA', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-srv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const task = { id: 't1', code: 'CO-9', title: 'Cloche', projectId: 'p1', status: 'doing', runs: [] };
  const projects = { snapshot: () => state([task]), allowedRoute: () => false };
  const server = require('../server.js').createServer({ projects, stateDir: dir, agents: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await (await fetch(base + '/api/notifications')).json()).items.length, 0);
  task.status = 'review'; task.movedAt = new Date().toISOString();
  const body = await (await fetch(base + '/api/notifications')).json();
  assert.equal(body.unread, 1);
  assert.match(body.items[0].title, /CO-9 · Cloche · à valider/);
  assert.equal((await (await fetch(base + '/api/notifications/summary')).json()).unread, 1);
});
