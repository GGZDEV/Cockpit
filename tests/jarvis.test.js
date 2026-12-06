'use strict';
// CO-65 : store de l’agent JARVIS et séquence de démarrage (sans délai artificiel).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = f => import(pathToFileURL(path.join(__dirname, '..', 'public', 'voice', 'jarvis', f)).href);

test('le store ne notifie que les vrais changements et donne le statut affiché', async () => {
  const { createAgentStore, statusOf } = await load('store.js');
  const store = createAgentStore(); const seen = [];
  store.subscribe(st => seen.push(st.phase + '/' + st.s));
  store.set({ phase: 'boot' });
  store.set({ phase: 'ready' }); store.set({ s: 'think' });
  assert.deepStrictEqual(seen, ['ready/idle', 'ready/think']);
  assert.strictEqual(statusOf({ phase: 'boot', s: 'idle' }), 'CONNEXION À L’AGENT');
  assert.strictEqual(statusOf({ phase: 'ready', s: 'talk' }), 'RÉPONSE');
});

test('démarrage : connexion → « connecté en X s », phase done puis ready ; échec → error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createAgentStore } = await load('store.js'), { createBoot } = await load('boot.js');
  const store = createAgentStore(), lines = [];
  const boot = createBoot({ store, log: l => lines.push(l.tag + ' ' + l.text) });
  boot.report('OK', 'météo · 4 villes');
  boot.connected();
  assert.match(lines.at(-2), /^\[ OK \] JARVIS · connecté en \d+,\d s$/);
  assert.strictEqual(lines.at(-1), '[ OK ] initialisation terminée');
  assert.strictEqual(store.get().phase, 'done');
  t.mock.timers.tick(700);
  assert.strictEqual(store.get().phase, 'ready');
  const store2 = createAgentStore(), boot2 = createBoot({ store: store2, log: () => {} });
  boot2.failed('agent injoignable');
  assert.deepStrictEqual([store2.get().phase, store2.get().s], ['error', 'error']);
});

test('outils Spotify (connexion Cockpit) et serveur Proxmox (via Home Assistant)', async () => {
  const { createToolRunner } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'voice', 'tools.js')).href);
  const calls = [];
  const sources = { status: { ha: 'connected' }, ha: {}, data: { states: [], spotify: { connected: true, playing: true, progressMs: 61000, device: { name: 'Salon' }, track: { title: 'Titre', artist: 'Artiste', durationMs: 200000 } } },
    api: async route => { calls.push(route); return {}; }, refresh: async () => {} };
  const system = () => ({ nodes: [{ name: 'pve-01', cpu: 27.4, mem: 60.2, disk: 61, uptime: 3600 }], guests: [{ name: 'cockpit', kind: 'lxc', vmid: '113', running: true }] });
  const tools = ['spotify_lecture', 'spotify_commande', 'serveur_etat'].map(name => ({ name, where: 'client' }));
  const run = createToolRunner({ sources, radio: {}, tools, system });
  assert.deepStrictEqual((await run.run('spotify_lecture')).resultat, { lecture: true, titre: 'Titre', artiste: 'Artiste', album: '', appareil: 'Salon', position_s: 61, duree_s: 200 });
  assert.strictEqual((await run.run('spotify_commande', { action: 'suivant' })).resultat.fait, true);
  assert.deepStrictEqual(calls, ['spotify/command/next']);
  const srv = (await run.run('serveur_etat')).resultat;
  assert.deepStrictEqual([srv.serveur, srv.cpu_pct, srv.invites[0].actif], ['pve-01', 27, true]);
  sources.data.spotify.connected = false;
  assert.match((await run.run('spotify_lecture')).erreur, /pas connecté/);
});
