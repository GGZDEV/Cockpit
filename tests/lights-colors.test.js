const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

// CO-159 : palette élargie et couleur libre du module Éclairage.
function modules() {
  const HD = {}, c = { HD, window: { HD } };
  vm.createContext(c);
  for (const file of ['home-icons.js', 'home-model.js', 'home-modules.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/vendor', file), 'utf8'), c);
  return HD.Modules;
}
const lamp = attributes => ({ entity_id: 'light.a', state: 'on', attributes: { friendly_name: 'A', brightness: 128, supported_color_modes: ['color_temp', 'hs'], ...attributes } });
const html = (M, st) => M.types.lights.render({ id: 'm', w: 2, h: 2, options: {} }, [st], { roomName: '' });

test('every preset is recognised when the lamp reports it back, even slightly off', () => {
  const M = modules();
  for (const t of M.TONES) {
    const st = t.kelvin ? lamp({ color_mode: 'color_temp', color_temp_kelvin: t.kelvin + 20 }) : lamp({ color_mode: 'xy', rgb_color: t.rgb.map(v => Math.max(0, v - 4)) });
    assert.equal(M.lightState([st]).tone?.id, t.id, t.id);
  }
});
test('a free colour is shown on the custom swatch, not on a preset', () => {
  const M = modules(), out = html(M, lamp({ color_mode: 'hs', rgb_color: [170, 255, 80] }));
  assert.match(out, /Couleur personnalisée/); assert.match(out, /value="#aaff50"/);
  assert.match(out, /tone-custom is-on/); assert.doesNotMatch(out, /class="tone is-on"/);
});
test('only what the lamps support is offered', () => {
  const M = modules();
  const white = html(M, lamp({ supported_color_modes: ['color_temp'], color_mode: 'color_temp', color_temp_kelvin: 2700 }));
  assert.equal(white.match(/data-act="tone"/g).length, 4); assert.doesNotMatch(white, /tone-custom/);
  assert.doesNotMatch(html(M, lamp({ supported_color_modes: ['brightness'], color_mode: 'brightness' })), /class="tone/);
});
