// CO-111 · Version mobile : pas de zoom de page, feuilles refermables au doigt, capteurs horodatés lisibles.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const pub = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8');

test('every Cockpit page locks the zoom like an app (viewport), the main page loads the touch guard first', () => {
  for (const page of ['index.html', 'godseye.html', 'openradio.html', 'excalidraw.html', 'worldmonitor.html']) {
    const viewport = /<meta name="viewport" content="([^"]*)">/.exec(read(page))?.[1] || '';
    assert.match(viewport, /maximum-scale=1/, page); assert.match(viewport, /user-scalable=no/, page);
  }
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'web-session.cjs'), 'utf8'), /name="viewport" content="[^"]*maximum-scale=1,user-scalable=no/, 'page de connexion');
  const html = read('index.html');
  assert.match(html, /<script src="boot-guard\.js"><\/script><script src="touch-guard\.js"><\/script>/, 'chargé dès l’en-tête, avant l’application');
  assert.match(read('pwa.css'), /@media \(pointer:coarse\)\{\s*html\{touch-action:manipulation;-webkit-text-size-adjust:100%/, 'pas de zoom au double toucher');
});

function guard(profile = 'phone') {
  const handlers = {};
  const document = { body: { getAttribute: name => name === 'data-profile' ? profile : null }, addEventListener: (type, fn, options) => { handlers[type] = { fn, options }; } };
  vm.runInNewContext(read('touch-guard.js'), { document, setTimeout: fn => fn() });
  return handlers;
}

test('the touch guard cancels Safari pinch gestures and two-finger zoom, not one-finger scrolling', () => {
  const on = guard();
  for (const type of ['gesturestart', 'gesturechange']) {
    let prevented = false; on[type].fn({ target: { closest: () => null }, preventDefault: () => { prevented = true; } });
    assert.ok(prevented, type); assert.equal(on[type].options.passive, false);
  }
  let zoomed = true; on.gesturestart.fn({ target: { closest: sel => sel === '.pj-lightbox' ? {} : null }, preventDefault: () => { zoomed = false; } });
  assert.ok(zoomed, 'une capture agrandie se zoome encore');
  assert.match(read('touch-guard.js'), /e\.touches\.length > 1 && e\.cancelable && !zoomable\(e\)\) e\.preventDefault\(\)/, 'pincement à deux doigts annulé ; un doigt fait toujours défiler');
});

test('on the phone, a sheet pulled down by its heading closes; a short pull puts it back', () => {
  const run = dy => {
    const on = guard(), state = { open: true, style: {} };
    const sheet = { open: true, style: state.style, classList: { contains: () => false }, close() { this.open = false; } };
    const target = { closest: sel => sel === 'dialog[open]' ? sheet : /dialog-heading/.test(sel) ? {} : null };
    on.touchstart.fn({ touches: [{ clientY: 100 }], target });
    on.touchmove.fn({ touches: [{ clientY: 100 + dy }] });
    on.touchend.fn({});
    return sheet;
  };
  assert.equal(run(40).open, true, 'tirée de 40 px : elle reste');
  assert.equal(run(160).open, false, 'tirée de 160 px : fermée');
  const tablet = guard('tablet'), sheet = { open: true, style: {}, classList: { contains: () => false }, close() { this.open = false; } };
  tablet.touchstart.fn({ touches: [{ clientY: 0 }], target: { closest: sel => sel === 'dialog[open]' ? sheet : /dialog-heading/.test(sel) ? {} : null } });
  tablet.touchmove.fn({ touches: [{ clientY: 300 }] }); tablet.touchend.fn({});
  assert.equal(sheet.open, true, 'hors téléphone, les fenêtres ne se tirent pas');
});

test('timestamp sensors show a readable time instead of an ISO string', () => {
  const source = read('vendor/home-modules.js'), fn = /function sensorTime[\s\S]*?\n  }\n/.exec(source)[0];
  const sensorTime = new Function(fn + 'return sensorTime;')();
  const today = new Date(); today.setHours(12, 42, 0, 0);
  assert.equal(sensorTime({ state: today.toISOString(), attributes: { device_class: 'timestamp' } }), '12:42');
  assert.match(sensorTime({ state: '2026-01-05T08:00:00', attributes: {} }), /^5 janv\.? 08:00$/);
  assert.match(sensorTime({ state: '2026-12-20', attributes: { device_class: 'date' } }), /^20 déc\.?$/);
  assert.equal(sensorTime({ state: '22.3', attributes: { device_class: 'temperature' } }), '');
  assert.match(source, /const val = when \|\| /);
});

test('the phone layout keeps titles, task actions and the active tab on screen', () => {
  const css = read('phone.css');
  assert.match(read('home-display.js'), /const titled = !!title && \(phone \|\| /, 'titre de la page sur téléphone');
  assert.match(css, /\.page-head\.is-home:not\(\.is-editing\):not\(:has\(\.hitem\)\):not\(:has\(\.page-title\)\)\{display:none\}/, 'en-tête vide masqué');
  assert.match(css, /\.pj-chat-head:has\(>\.pj-chat-title\)>\.pj-panel-actions\{display:contents\}/, 'actions de la tâche sur une 2e ligne');
  assert.match(css, /dialog\[open\]:not\(\.settings-dialog\):not\(\.pj-lightbox\)\{position:fixed;inset:auto 0 0 0/, 'feuilles en bas de l’écran');
  assert.match(read('app.js'), /if \(profile === 'phone'\) revealActiveTab\(\); revealPill\(\);/, 'l’onglet et la pièce choisis restent à l’écran');
  // CO-163 : une seule liste de noms, celle des pages ; les réglages d’onglets la lisent.
  assert.match(read('app.js'), /tv: \['Streaming', 'x:tv'\]/); assert.match(read('settings.js'), /esc\(pages\[id\]\[0\]\)/, 'la ligne Streaming des onglets a un nom');
  assert.match(read('instrument.css'), /input\[type="checkbox"\]:where\(:not\(\.settings-switch\)\)/, 'les interrupteurs gardent leur forme');
});

test('the « Programme » choice of the phone category menu survives HTML parsing (no NUL in its value)', () => {
  const foot = /const FOOT = '([^']*)'/.exec(read('tv.js'))?.[1];
  assert.ok(foot, 'FOOT est une chaîne simple');
  assert.doesNotMatch(foot, /\\u0000|\0/, 'un caractère nul devient « � » dans <option value> : le choix ne valait plus FOOT');
  assert.match(read('tv.js'), /\$\('tv-group'\)\.addEventListener\('change', e => e\.target\.value === FOOT \? setFoot\(true\)/);
});
