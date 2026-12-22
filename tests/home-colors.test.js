const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const pub = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8');
const source = file => read(file).replace(/^import .*;\r?\n/gm, '').replace(/\bexport /g, '');

// CO-147 : un seul thème ; l'en-tête garde son placement, les anciens réglages de fond (Verre) sont ignorés sans casser.
test('a fresh header is centered, and a display saved with the removed backgrounds still loads', () => {
  const c = { read: () => null, write: () => true, esc: String, icon: String, num: String, uid: () => 'x', modules: {}, window: {}, document: { body: {} } };
  vm.createContext(c); vm.runInContext(source('home-display.js'), c);
  assert.equal(c.sanitizeDisplay(null).header.filter(m => m.zone === 'center').map(m => m.type).join(), 'h-clock,h-date', 'heure au centre, date dessous');
  const old = c.sanitizeDisplay({ look: 2, accent: '#F5C542', bg: { preset: 'nuit', image: 'x' }, header: [{ id: 'a', type: 'h-clock', zone: 'left' }] });
  assert.equal(old.header.length, 1); assert.equal(old.bg, undefined);
});
test('settings are split into sections, and unknown sections fall back to the first', () => {
  const card = name => () => `<section>${name}</section>`;
  const c = { read: (k, d) => d, esc: String, icon: String, dockIcon: String, visibleTabs: () => ['overview'], instrumentAccent: () => '#ff4a3d', instrumentAccents: [['#ff4a3d', 'Signal']], fullscreenSupported: () => true, HD: {}, window: {},
    agentsSettingsCard: card('agents'), proxmoxSettingsCard: card('proxmox'), spotifySettingsCard: card('spotify'), voiceSettingsCard: card('voix'), mediaSettingsCard: card('medias'), notificationsSettingsCard: card('notif') };
  vm.createContext(c); vm.runInContext(source('settings.js') + ';this.html = settingsHTML;', c);
  const sources = { status: {}, data: {}, errors: {}, cockpitSpotify: {} }, html = section => c.html({ section, profile: 'tablet', profiles: { tablet: ['Grand écran', 'monitor'] }, pages: { overview: ['Vue'] }, sources, serverMode: true });
  assert.match(html('display'), /data-layout-profile/); assert.match(html('display'), /data-layout-actions/); assert.doesNotMatch(html('display'), /data-form="ha"/);
  for (const part of ['data-form="ha"', 'spotify', 'medias', 'proxmox', 'data-form="feed-add"']) assert.ok(html('services').includes(part), part);
  assert.match(html('assistant'), /voix[^]*agents/); assert.match(html('app'), /notif[^]*action="\/logout"/);
  assert.equal(html('inconnue'), html('display'));
  for (const page of ['display', 'services', 'assistant', 'app']) assert.equal((html(page).match(/role="tab"/g) || []).length, 4);
});
