'use strict';
// CO-120 : en mode serveur, Cockpit sert lui-même les agents OpenClaw (plus de passerelle FeedMe sur le PC).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createServer } = require('../server');

async function start(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-agents-server-'));
  const server = createServer({ allowedHosts: ['127.0.0.1'], webPassword: 'secret', projects: { allowedRoute: () => false }, stateDir: dir, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = { Authorization: 'Basic ' + Buffer.from('cockpit:secret').toString('base64'), 'Content-Type': 'application/json' };
  return { dir, origin, headers };
}

test('server mode serves agents, sessions and quotas natively with encrypted secrets', async t => {
  const { dir, origin, headers } = await start(t, { serverMode: true });
  assert.equal((await fetch(origin + '/api/feedme/agents/')).status, 401);
  const status = await (await fetch(origin + '/api/status', { headers })).json();
  assert.equal(status.agents, true); assert.equal(status.feedme, false);
  const empty = await (await fetch(origin + '/api/feedme/agents/', { headers })).json();
  // CO-134 : seul l'agent local « Cockpit » est proposé d'emblée, sans adresse ni secret de passerelle.
  assert.deepEqual([empty.connections.map(c => [c.id, c.kind, c.endpoint, c.hasToken]), empty.conversations, empty.contacts.map(c => c.connectionId)], [[['cockpit', 'cockpit', '', false]], [], ['cockpit']]);
  const saved = await fetch(origin + '/api/feedme/agents/connections', { method: 'POST', headers, body: JSON.stringify({ kind: 'openclaw', name: 'Maison', model: 'default', endpoint: 'http://192.168.1.50:18789', password: 'mot-de-passe-prive', authMode: 'token' }) });
  assert.equal(saved.status, 200);
  const connection = await saved.json();
  assert.equal(connection.endpoint, 'ws://192.168.1.50:18789');
  assert.equal(connection.authMode, 'token'); assert.equal(connection.tokenStorage, 'encrypted'); assert.equal(connection.secret, undefined);
  const stored = fs.readFileSync(path.join(dir, 'agents', 'agents-store.json'), 'utf8');
  assert.ok(!stored.includes('mot-de-passe-prive'));
  assert.ok(fs.existsSync(path.join(dir, 'agents', 'storage.key')));
  // Une passerelle publique sans TLS est refusée.
  const insecure = await fetch(origin + '/api/feedme/agents/connections', { method: 'POST', headers, body: JSON.stringify({ kind: 'openclaw', name: 'Public', model: 'default', endpoint: 'ws://8.8.8.8:18789', password: 'x' }) });
  assert.equal(insecure.status, 400);
  const usage = await fetch(origin + '/api/feedme/ai-usage', { headers });
  assert.equal(usage.status, 200); assert.equal((await usage.json()).configured, false);
  assert.equal((await fetch(origin + '/api/feedme/ai-usage/config', { headers })).status, 200);
  assert.equal((await fetch(origin + '/api/feedme/agents/exec', { method: 'POST', headers, body: '{}' })).status, 405);
  const removed = await fetch(origin + '/api/feedme/agents/connections/' + connection.id, { method: 'DELETE', headers });
  assert.equal(removed.status, 200);
  assert.deepEqual((await (await fetch(origin + '/api/feedme/agents/', { headers })).json()).connections.map(c => c.id), ['cockpit']);
});

test('local mode keeps the PC FeedMe gateway unless native agents are requested', async t => {
  const { origin } = await start(t, { serverMode: false });
  assert.equal((await (await fetch(origin + '/api/status')).json()).agents, false);
});
