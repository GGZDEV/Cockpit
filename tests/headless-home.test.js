// CO-59 : plus d'en-tête sur la grille (Mon bureau, Veille, Pièces), outils en bas du rail, module Heure et date.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const pub = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8');
const source = file => read(file).replace(/^import .*;\r?\n/gm, '').replace(/\bexport /g, '');

function load(fullscreen = true, desktop = false) {
  const c = { read: (k, d) => d, write: () => true, esc: s => String(s).replace(/</g, '&lt;'), icon: name => `<i data-icon="${name}"></i>`, num: String, uid: () => 'x', modules: {}, bellButton: (cls = 'rail-btn rail-bell') => c.bell ? `<button class="${cls}" data-action="notif-open"></button>` : '', window: desktop ? { metaDesktop: {} } : {},
    document: { documentElement: {}, fullscreenEnabled: fullscreen }, cockpitSymbol: '<svg></svg>', cockpitWordmark: '', nativeTitle: t => t, houseNote: () => '',
    defaultDock: () => [], dockIcon: i => `<i data-icon="${i}"></i>`, lookClass: i => `dock-look${i?.style ? ' ds-' + i.style : ''}`, lookAttr: () => '', ownPage: p => ['projects', 'agents', 'news', 'tv', 'games'].includes(p), usesGrid: p => p !== 'compact', visibleTabs: () => ['overview', 'home', 'news', 'projects'] };
  c.visibleDock = dock => dock;
  vm.createContext(c); vm.runInContext(source('home-display.js') + '\n' + source('shell.js') + '\nglobalThis.isoWeek = isoWeek;', c);
  return c;
}
const dock = [{ kind: 'page', id: 'overview' }, { kind: 'page', id: 'news' }, { kind: 'sep', id: 'sep-settings' }, { kind: 'settings', id: 'settings' }];
const render = (c, opts) => c.shell({ profile: 'tablet', page: 'overview', pages: { overview: [], news: [], home: [], projects: [], system: [] }, profiles: {}, dock, sources: { status: {}, states: () => [], data: {} }, editing: false, room: null, rooms: [], list: [], widgetHTML: () => '', ...opts });

const voiceBtn = '<button class="rail-btn rail-voice dock-look" data-action="voice"[^>]*><i data-icon="x:sparkles"></i><span class="rail-voice-dot"[^>]*></span></button>';
const menuBtn = '<span class="rail-sep rail-menu-sep" role="separator"></span><button class="rail-btn rail-menu-btn dock-look" data-action="rail-menu" aria-haspopup="menu" aria-expanded="false" aria-controls="rail-menu"[^>]*><i data-icon="menu"></i></button>';
const panelOf = html => (html.match(/<div class="rail-menu"[^]*?<\/div>/) || [''])[0];
const panelActions = html => [...panelOf(html).matchAll(/data-action="([\w-]+)"/g)].map(m => m[1]);
test('the grid pages lose their header; the assistant tile and a menu button sit at the bottom of the rail', () => {
  const c = load();
  for (const page of ['overview', 'system']) {
    const html = render(c, { page });
    assert.doesNotMatch(html, /<header/, page);
    assert.match(html, /native-home-panel [^"]*is-headless/);
    assert.match(html, /rail has-tools/);
    // CO-74 : tuile de l’assistant, filet, bouton du panneau ; le panneau regroupe Personnaliser (E), Plein écran (F), Réglages (,).
    assert.match(html, new RegExp('<span class="rail-push"[^>]*></span>' + voiceBtn + menuBtn + '<span class="rail-spacer"></span></nav><div class="rail-menu" id="rail-menu" role="menu"[^>]*hidden>'));
    assert.deepEqual(panelActions(html), ['edit', 'fullscreen', 'settings']);
    assert.match(panelOf(html), /Personnaliser la page<\/span><kbd>E<\/kbd>[^]*Plein écran<\/span><kbd>F<\/kbd>[^]*Réglages<\/span><kbd>,<\/kbd>/);
    assert.doesNotMatch(html.slice(0, html.indexOf('</nav>')), /data-action="(settings|edit|fullscreen)"/, 'plus dans le rail');
  }
  const rooms = render(c, { page: 'home', room: { id: 'r', name: 'Bureau', active: 0 }, rooms: [{ id: 'r', name: 'Bureau' }] });
  assert.doesNotMatch(rooms, /<header/); assert.match(rooms, /class="room-tabs"/, 'les onglets des pièces restent');
  const editing = render(c, { editing: true });
  for (const action of ['library', 'edit']) assert.match(editing, new RegExp(`rail-tool[^"]*" data-action="${action}"`));
  assert.match(editing, /rail-voice[^"]*" data-action="dock-edit" data-id="voice"/, 'en personnalisation, l’assistant ouvre le réglage de son icône');
  assert.doesNotMatch(editing, /data-action="fullscreen"|rail-menu/);
  assert.match(editing, /data-action="dock-edit" data-id="settings"/, 'en personnalisation, Paramètres revient dans le rail pour être réglé');
  assert.deepEqual(panelActions(render(load(false), {})), ['edit', 'settings'], 'pas de plein écran là où il est impossible');
  assert.deepEqual(panelActions(render(load(true, true), {})), ['edit', 'windows-app', 'settings'], 'application Windows : le plein écran est dans la barre de la fenêtre ; CO-114 : entrée Application Windows (version, mise à jour)');
  assert.deepEqual(panelActions(render(c, { serverMode: true })), ['edit', 'fullscreen', 'windows-app', 'settings'], 'CO-114 : Cockpit hébergé — télécharger l’application Windows');
  // Le groupe Paramètres du dock (ici un lien GitHub) part dans le haut du panneau, avant un filet.
  const grouped = render(c, { dock: [...dock, { kind: 'link', id: 'gh', label: 'GitHub', href: 'https://github.com/', icon: 'x:code', newTab: true }, { kind: 'sep', id: 'sep-2' }, { kind: 'page', id: 'projects' }] });
  assert.match(panelOf(grouped), /^<div[^>]*><a class="rail-menu-item" role="menuitem" href="https:\/\/github.com\/" target="_blank"[^]*GitHub<\/span><\/a><hr class="rail-menu-sep">/);
  assert.match(grouped.slice(0, grouped.indexOf('</nav>')), /data-id="projects"/, 'au-delà du filet suivant, les entrées restent dans le rail');
  assert.doesNotMatch(grouped.slice(0, grouped.indexOf('</nav>')), /github/);
  const styled = render(c, { dock: [...dock, { kind: 'voice', id: 'voice', icon: 'x:message', style: 'fill', label: 'Chat' }] });
  assert.match(styled, /rail-voice dock-look ds-fill is-plain" data-action="voice" aria-label="Ouvrir Chat"[^>]*><i data-icon="x:message">/);
});

test('Projets gets the same full-height rail (no Personnaliser in its panel); the phone keeps its header', () => {
  const c = load();
  const projects = render(c, { page: 'projects', pageHTML: '<div class="pj"></div>' });
  assert.match(projects, /rail has-tools/);
  assert.match(projects, new RegExp('<span class="rail-push"[^>]*></span>' + voiceBtn + menuBtn));
  assert.deepEqual(panelActions(projects), ['fullscreen', 'settings']);
  assert.doesNotMatch(projects, /data-action="edit"|<header/);
  const phone = render(c, { profile: 'phone' });
  assert.match(phone, /<header class="page-head is-home/);
  // CO-62 : sur téléphone, seul le crayon passe dans le dock, avant Paramètres ; l'en-tête ne le montre plus.
  assert.match(phone, /<button class="rail-btn rail-tool" data-action="edit"[^>]*><i data-icon="edit"><\/i><\/button><span class="rail-sep" role="separator"><\/span><button class="rail-btn dock-look" data-action="settings"/);
  assert.equal((phone.match(/data-action="edit"/g) || []).length, 1);
  const phoneEditing = render(c, { profile: 'phone', editing: true });
  assert.match(phoneEditing, /rail-tool is-on" data-action="edit"[^>]*><i data-icon="check">/);
  assert.match(phoneEditing, /head-fixed">[^]*data-action="library"/, 'Module reste dans l’en-tête');
  assert.doesNotMatch(render(c, { profile: 'phone', page: 'projects', pageHTML: '' }), /rail-tool/);
});

test('the clock module shows day, ISO week, time with seconds, date and the sun', () => {
  const c = load(), now = new Date(2026, 11, 4, 13, 11, 39);
  assert.equal(c.isoWeek(now), 49); assert.equal(c.isoWeek(new Date(2027, 0, 1)), 53); assert.equal(c.isoWeek(new Date(2026, 0, 1)), 1);
  const html = c.clockModuleHTML(now, { attributes: { next_rising: new Date(2026, 11, 5, 8, 31).toISOString(), next_setting: new Date(2026, 11, 4, 16, 53).toISOString() } });
  assert.match(html, /data-cm-day>vendredi</); assert.match(html, /data-cm-week>S49</);
  assert.match(html, /data-cm-hm><span class="cm-hh">13<\/span><span class="clock-sep">:<\/span><span class="cm-mm">11<\/span></); assert.match(html, /data-cm-sec>39</);
  assert.match(html, /data-cm-date>4 décembre</); assert.match(html, /<span>Lever 08:31<\/span><span class="cm-sun-sep"> · <\/span><span>Coucher 16:53<\/span>/);
  assert.match(html, /data-cm-bar style="width:66\.7%"/, 'barre des secondes (40 s sur 60)');
  assert.match(html, /<\/time><div class="cm-secs"><span class="cm-bar" aria-hidden="true"><i data-cm-bar[^>]*><\/i><\/span><span class="cm-sec" data-cm-sec>39<\/span><\/div><p class="cm-date"/, 'barre et secondes dans un seul conteneur, entre l’heure et la date');
  assert.doesNotMatch(c.clockModuleHTML(now), /cm-sun/, 'sans Home Assistant, pas de ligne soleil');
  assert.match(read('modules.js'), /\n  clock: meta\('Heure et date'/);
  assert.match(read('native-renderers.js'), /if \(type === 'clock'\) return clockModuleHTML\(new Date\(\), c\.sources\.states\('sun'\)\[0\]\);/);
  assert.match(read('app.js'), /clockModuleTick\(document, now\);/, 'rafraîchi chaque seconde');
  assert.match(read('app.js'), /read\('mb\.clock-module\.v1', \{\}\)/, 'ajouté une seule fois à Mon bureau');
});

test('the green connection LED is gone from the rail; the voice assistant button takes its place', () => {
  const c = load();
  for (const page of ['overview', 'news', 'projects']) {
    const html = render(c, { page });
    assert.doesNotMatch(html, /native-rail-mode|status-dot/, page);
    assert.match(html, new RegExp('<span class="rail-push"[^>]*></span>' + voiceBtn), page);
  }
  assert.match(render(c, { profile: 'phone' }), /<\/nav><div class="rail rail-end"><button class="rail-btn rail-voice/, 'téléphone : bout droit de la barre du bas, hors de la zone qui défile');
  assert.match(read('app.js'), /case 'voice': document\.querySelector\('\.voice-fab'\)\?\.click\(\); break;/);
  assert.match(read('voice.css'), /body:not\(\[data-profile="phone"\]\):has\(\.rail-voice\) \.voice-fab\{display:none\}/);
});

// CO-135 : la cloche du centre de notifications se pose juste avant l'assistant, et disparaît en personnalisation.
test('the notification bell sits right before the assistant tile, not while customising', () => {
  const c = load(); c.bell = true;
  const html = render(c);
  assert.match(html, /<button class="rail-btn rail-bell" data-action="notif-open"><\/button><button class="rail-btn rail-voice/);
  assert.doesNotMatch(render(c, { editing: true }), /notif-open/);
  assert.match(render(c, { profile: 'phone' }), /notif-open/);
});
