'use strict';
// CO-163 : l'écran affiche l'état attendu dès le geste, puis celui de Home Assistant le confirme, le remplace ou l'annule.
const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} };
const load = () => import('../public/expected-state.js');
const light = (state, attributes = {}) => ({ entity_id: 'light.salon', state, attributes });

test('chaque commande prévoit seulement ce qu’elle change', async () => {
  const { expectedPatch, applyPatch } = await load(), now = Date.parse('2026-12-31T08:00:10Z');
  assert.deepEqual(expectedPatch(light('off'), 'toggle'), { state: 'on', attributes: {} });
  assert.deepEqual(expectedPatch(light('on'), 'toggle'), { state: 'off' });
  assert.deepEqual(expectedPatch(light('on'), 'turn_on', { brightness_pct: 40 }), { state: 'on', attributes: { brightness: 102 } });
  assert.deepEqual(expectedPatch(light('on'), 'turn_on', { brightness_pct: 0 }), { state: 'off' });
  // Une lampe rallumée montre sa dernière intensité connue, sans l'exiger de la réponse.
  const relit = expectedPatch(light('off'), 'turn_on', {}, 60);
  assert.equal(applyPatch(light('off'), relit).attributes.brightness, 60);
  assert.deepEqual(expectedPatch({ entity_id: 'climate.salon', state: 'heat', attributes: { temperature: 21 } }, 'set_temperature', { temperature: 22 }), { attributes: { temperature: 22 } });
  assert.deepEqual(expectedPatch({ entity_id: 'cover.volet', state: 'closed', attributes: {} }, 'toggle'), { state: 'opening' });
  const player = { entity_id: 'media_player.spotify', state: 'playing', attributes: { media_position: 30, media_position_updated_at: '2026-12-31T08:00:00Z' } };
  assert.deepEqual(expectedPatch(player, 'media_play_pause', {}, null, now), { state: 'paused', attributes: { media_position: 40, media_position_updated_at: '2026-12-31T08:00:10.000Z' } });
  for (const st of [light('unavailable'), { entity_id: 'button.reboot', state: 'unknown', attributes: {} }, { entity_id: 'media_player.tv', state: 'idle', attributes: {} }]) assert.equal(expectedPatch(st, 'media_play_pause'), null);
});

test('une réponse arrondie ou une scène confirme, un état différent non', async () => {
  const { confirms } = await load();
  assert.equal(confirms(light('on', { brightness: 100 }), { state: 'on', attributes: { brightness: 102 } }), true);
  assert.equal(confirms(light('on', { brightness: 20 }), { state: 'on', attributes: { brightness: 102 } }), false);
  assert.equal(confirms(light('on'), { state: 'off' }), false);
  assert.equal(confirms({ entity_id: 'scene.soir', state: '2026-12-31T08:00:00Z', attributes: {} }, { state: 'x' }), true);
});

async function house(states) {
  const { Sources } = await import('../public/data.js'), s = new Sources(), calls = [];
  s.status.ha = 'connected'; s.data.states = states;
  let answer = Promise.resolve(); s.ha = { close() {}, callService: (...a) => { calls.push(a); return answer; } };
  return { s, calls, refuse: () => { answer = Promise.reject(new Error('Appareil injoignable')); answer.catch(() => {}); }, state: id => s.data.states.find(x => x.entity_id === id) };
}

test('deux appuis de suite s’ajoutent, et la réponse du premier ne fait pas reculer l’affichage', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { s, calls, state } = await house([{ entity_id: 'climate.salon', state: 'heat', attributes: { temperature: 21 } }]);
  const plus = () => s.action('climate', 'set_temperature', 'climate.salon', { temperature: state('climate.salon').attributes.temperature + 1 });
  await plus(); await plus();
  assert.deepEqual(calls.map(c => c[3].temperature), [22, 23]);
  assert.equal(s.receiveState('climate.salon', { entity_id: 'climate.salon', state: 'heat', attributes: { temperature: 22 } }), false);
  assert.equal(state('climate.salon').attributes.temperature, 23);
  assert.equal(s.receiveState('climate.salon', { entity_id: 'climate.salon', state: 'heat', attributes: { temperature: 23 } }), true);
  assert.equal(s.expected.size, 0);
});

test('commande refusée ou sans réponse : l’état réel revient', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { s, refuse, state } = await house([light('on', { brightness: 200 })]);
  await s.action('light', 'turn_off', 'light.salon');
  assert.equal(state('light.salon').state, 'off');
  t.mock.timers.tick(3100);
  assert.equal(state('light.salon').state, 'on', 'appareil muet : retour au bout de trois secondes');
  refuse(); await assert.rejects(s.action('light', 'turn_off', ['light.salon']), /injoignable/);
  assert.equal(state('light.salon').state, 'on');
});

test('pendant une reconnexion, la commande attend la maison ; liaison tombée avant la réponse, elle repart une seule fois', async () => {
  const { s, calls, state } = await house([light('off'), { entity_id: 'lock.porte', state: 'locked', attributes: {} }]);
  // La maison revient : état réel relu, l'état attendu reste affiché par-dessus.
  const back = states => { s.status.ha = 'connected'; s.data.states = s.withExpected(states); s.haReady = true; s.emit(); };
  s.status.ha = 'reconnecting'; s.haReady = false;
  const first = s.action('light', 'toggle', 'light.salon'); await new Promise(setImmediate);
  assert.equal(state('light.salon').state, 'on'); assert.equal(calls.length, 0, 'rien ne part dans le vide');
  back([light('off'), { entity_id: 'lock.porte', state: 'locked', attributes: {} }]); await first;
  assert.equal(calls.length, 1); assert.equal(state('light.salon').state, 'on');
  s.receiveState('light.salon', light('on')); assert.equal(s.expected.size, 0);
  // Liaison morte : la première tentative est perdue.
  const send = s.ha.callService; let lost = 1;
  s.ha.callService = (...a) => { send(...a); if (lost-- > 0) { s.status.ha = 'reconnecting'; s.haReady = false; return Promise.reject(Object.assign(new Error('perdue'), { lost: true })); } return Promise.resolve(); };
  const second = s.action('light', 'toggle', 'light.salon'); await new Promise(setImmediate);
  back([light('on')]); await second;
  assert.equal(calls.length, 3); assert.equal(state('light.salon').state, 'off');
  // Déjà faite quand la maison revient : elle ne repart pas (un second « toggle » l'annulerait).
  s.receiveState('light.salon', light('off')); lost = 1;
  const third = s.action('light', 'toggle', 'light.salon'); await new Promise(setImmediate);
  back([light('on'), { entity_id: 'lock.porte', state: 'locked', attributes: {} }]); await third;
  assert.equal(calls.length, 4); assert.equal(state('light.salon').state, 'on');
  // Une serrure ne s'ouvre jamais en différé.
  lost = 1; await assert.rejects(s.action('lock', 'unlock', 'lock.porte'), /non confirmée/);
  assert.equal(calls.length, 5); assert.equal(state('lock.porte').state, 'locked');
});

test('une serrure qui répond directement « déverrouillée » confirme la commande', async () => {
  const { confirms } = await load();
  assert.equal(confirms({ entity_id: 'lock.porte', state: 'unlocked', attributes: {} }, { state: 'unlocking' }), true);
  assert.equal(confirms({ entity_id: 'cover.volet', state: 'closed', attributes: {} }, { state: 'opening' }), false);
});

test('un appareil qui change garde sa place dans la liste', async () => {
  const { s } = await house([light('off'), { entity_id: 'light.cuisine', state: 'off', attributes: {} }, { entity_id: 'light.bureau', state: 'off', attributes: {} }]);
  s.receiveState('light.salon', light('on')); s.receiveState('light.neuve', { entity_id: 'light.neuve', state: 'on', attributes: {} }); s.receiveState('light.cuisine', null);
  assert.deepEqual(s.data.states.map(x => x.entity_id + ':' + x.state), ['light.salon:on', 'light.bureau:off', 'light.neuve:on']);
});
