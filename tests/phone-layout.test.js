const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const pub = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(pub, file), 'utf8');
const source = file => read(file).replace(/^import .*;\r?\n/gm, '').replace(/\bexport /g, '');
const rules = css => css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map(r => r.trim().replace(/^@supports[^{]*\{\s*/, '')).filter(Boolean);

test('the settings offer a Téléphone layout next to Grand écran and Compact', () => {
  const app = read('app.js');
  assert.match(app, /const profiles = \{ tablet: \['Grand écran', 'monitor'\], phone: \['Téléphone', 'phone'\], compact: \['Compact', 'panel'\] \};/);
  assert.match(read('settings.js'), /<select data-layout-profile[^`]*Object\.entries\(profiles\)/, 'le menu Disposition liste tous les profils');
  assert.match(app, /defaultProfile\(\{ phone: isPhoneScreen\(\)/, 'un téléphone ouvre la disposition Téléphone par défaut');
  assert.match(read('settings.js'), /display: c => \[deviceCard\(c\)/, 'la carte « Sur cet appareil » et sa Disposition ouvrent les réglages');
  assert.match(read('core.js'), /\n  phone: '<rect/);
});

test('on the phone every module is one column wide and only its height can be stretched', () => {
  const app = read('app.js');
  assert.match(app, /widget: profile === 'phone' \? \{ \.\.\.widget, width: 1, size: 'normal' \} : coarse\(widget\)/);
  assert.match(app, /const width = profile === 'phone' \? 1 : spanWidth\(widget\);/);
  assert.match(app, /profile === 'phone' \? \[\['s','Hauteur'\]\]/);
  assert.match(app, /profile === 'phone' && layouts\.tablet\?\.\[page\]\) layouts\[profile\]\[page\] = phoneWidgets\(layouts\.tablet\[page\]\)/);
  assert.match(read('shell.js'), /profile === 'phone' \? 'Maintenez un module pour le déplacer · étirez son bord bas pour changer sa hauteur\.'/, 'consigne courte sur le téléphone');
});

test('phone.css only styles the phone layout, after the safe-area sheet, with a full-width bottom tab bar', () => {
  const html = read('index.html'), css = read('phone.css');
  assert.ok(html.indexOf('href="phone.css"') > html.indexOf('href="pwa.css"'), 'les règles du téléphone passent après pwa.css');
  for (const rule of rules(css)) for (const selector of rule.slice(0, rule.indexOf('{')).split(',')) assert.match(selector.trim(), /^body\[data-profile="phone"\]/, selector);
  const rail = rules(css).find(r => /^body\[data-profile="phone"\] \.rail\{/.test(r));
  assert.match(rail, /position:fixed/); assert.match(rail, /left:0;right:0;bottom:0/); assert.match(rail, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.rail>\.cockpit-rail-brand,[^{]*\.rail>\.native-rail-mode[^{]*\{display:none\}/, 'logo et libellé de connexion masqués : la barre tient en largeur');
  assert.match(read('styles.css'), /\.status-band\{[^}]*position:fixed[^}]*top:0[^}]*height:max\(2px,env\(safe-area-inset-top\)\)/, 'bandeau sous la barre d’état');
  assert.match(html, /<body>\s*<div class="status-band" aria-hidden="true"><\/div>/, 'vrai élément fixe : Safari en reprend la couleur pour la barre d’état');
  assert.match(css, /body\[data-profile="phone"\] #app\{[^}]*env\(safe-area-inset-top\)[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.mods>\.mod\.type-rooms\{height:auto\}/, 'toutes les pièces restent visibles');
});

test('the weather card no longer clips its title with its rounded corner', () => {
  assert.match(read('styles.css'), /\.native-home-panel \.hero-weather-content\{border-radius:0\}/);
});

// CO-5 : retours sur iPhone (chevauchements, modules limités à 1×4, Kanban rogné).
function header({ fullscreen = false, phone = true, editing = false } = {}) {
  const c = { read: () => null, write: () => true, esc: String, icon: name => `<i data-icon="${name}"></i>`, num: String, uid: () => 'x', modules: {}, window: {},
    document: { documentElement: {}, fullscreenEnabled: fullscreen } };
  vm.createContext(c); vm.runInContext(source('home-display.js'), c);
  return c.homeHeader({ editing, phone, sources: { states: () => [] }, nativeTitle: () => '' });
}

test('on the phone the pencil and the edit buttons sit outside the scrolling right zone, and the useless fullscreen chip is hidden', () => {
  const html = header();
  const right = html.slice(html.indexOf('hz-right'), html.lastIndexOf('<span class="head-fixed">'));
  assert.doesNotMatch(right, /head-fixed/, 'les boutons fixes ne défilent plus avec les pastilles');
  // CO-62 : le crayon passe dans le dock du bas ; en personnalisation, Module · Terminé restent en tête.
  assert.match(html, /<\/div><span class="head-fixed"><\/span><\/header>$/);
  assert.match(header({ editing: true }), /<span class="head-fixed">[^]*data-action="library"[^]*data-action="edit"[^]*<\/span><\/header>$/);
  assert.doesNotMatch(html, /Plein écran/, 'iPhone : pas de plein écran possible, pas de pastille');
  assert.match(header({ editing: true }), /Plein écran/, 'en personnalisation, la pastille reste visible pour pouvoir la retirer');
  assert.match(header({ fullscreen: true }), /data-action="fullscreen"/, 'un téléphone qui sait passer en plein écran garde le bouton');
  const tablet = header({ phone: false });
  assert.match(tablet, /<span class="head-fixed">[\s\S]*<\/span><\/div><\/header>$/, 'tablette et bureau inchangés');
  assert.match(tablet, /Plein écran/);
});

test('the phone header is a fixed grid, so an empty centre zone can no longer put the chips on top of the date and clock', () => {
  const css = rules(read('phone.css')), find = re => css.find(r => re.test(r)) || '';
  assert.match(find(/\.page-head\.is-home\{display:grid/), /grid-template-areas:"l c f" "r r r"/);
  assert.match(find(/\.page-head\.is-home>\.hz-right\{/), /grid-area:r/);
  assert.match(find(/\.page-head\.is-home>\.head-fixed\{/), /grid-area:f/);
  assert.match(find(/\.page-head\.is-home\.is-editing\{/), /grid-template-areas:"f" "l" "c" "r"/, 'en personnalisation, une ligne par zone');
  assert.match(find(/\.is-editing \.hitem-tools\{/), /position:static/, 'les boutons d’un élément ne recouvrent plus son texte');
  assert.match(find(/\.native-home-panel\.is-editing \.mods>\.mod:not\(\.add-tile\)\{/), /padding-top:56px/, 'la barre du module ne recouvre plus son titre');
  assert.doesNotMatch(read('phone.css'), /hz-right\{flex:1 0 100%/, 'l’ancienne règle (passage à la ligne annulé par la marge négative) a disparu');
});

test('phone modules go up to eight rows high, like the fine tablet grid; the other layouts keep four', () => {
  const c = { read: () => null, write: () => true, location: { pathname: '/' }, globalThis: {} };
  vm.createContext(c); vm.runInContext(source('preferences.js') + '\nthis.maxHeight = maxHeight;', c);
  assert.equal(c.maxHeight('phone'), 8); assert.equal(c.maxHeight('tablet'), 8); assert.equal(c.maxHeight('desktop'), 4);
  const app = read('app.js');
  assert.match(app, /Number\(w\.height\) <= maxHeight\(p\) \? Number\(w\.height\) : 2/, 'une hauteur de 8 enregistrée sur le téléphone survit au rechargement');
  assert.match(app, /maxHeight: \(\) => maxHeight\(profile\)/, 'l’étirement suit la limite de la disposition');
  assert.match(app, /Math\.min\(maxHeight\(profile\),Math\.round\(Number\(fd\.get\('height'\)\)\)/);
  const m = { esc: String, row: (l, html) => `<${l}>${html}`, spanWidth: () => 1 };
  const settings = read('module-settings.js').match(/export function moduleSettingsHTML[\s\S]*?const dimensions[^\n]*\n/)[0].replace('export ', '') + 'return dimensions; }';
  vm.createContext(m); vm.runInContext(source('module-settings.js').match(/function choiceButtons[\s\S]*?\n}\n/)[0] + settings, m);
  const phone = m.moduleSettingsHTML({ height: 6 }, {}, [], true, '', null, [], { phone: true }), tablet = m.moduleSettingsHTML({ height: 2 }, {}, [], true, '');
  assert.equal((phone.match(/data-setting="height"/g) || []).length, 8); assert.match(phone, /data-value="6" class="is-on"/);
  assert.doesNotMatch(phone, /data-setting="width"/, 'une seule colonne : pas de largeur à choisir');
  assert.equal((tablet.match(/data-setting="height"/g) || []).length, 8); assert.equal((tablet.match(/data-setting="width"/g) || []).length, 8, 'huit colonnes fines');
});

test('on the phone the Kanban is a swipeable carousel of full columns and the project filters scroll on one line', () => {
  const css = rules(read('phone.css')), find = re => css.find(r => re.test(r)) || '';
  assert.match(find(/\.pj-board-scroll\{/), /scroll-snap-type:x mandatory/);
  assert.match(find(/\.pj-board-scroll\{/), /margin:0 -10px;padding:0 10px/, 'les colonnes ne sont plus rognées par la double marge');
  assert.match(find(/\.pj-col\{/), /scroll-snap-align:start/);
  assert.match(find(/\.pj-board\{/), /repeat\(5,calc\(min\(100vw,560px\) - 48px\)\)/, 'une colonne par écran, la suivante dépasse');
  assert.match(find(/\.pj-filters>\.pj-chips,/), /flex-wrap:nowrap[^}]*overflow-x:auto/);
  assert.match(find(/\.pj-search input\{/), /font-size:16px/, 'pas de zoom automatique d’iOS sur le champ');
  assert.match(find(/\.pj-actions \.pj-cta\{/), /font-size:0/, '« Nouvelle tâche » devient un bouton + à côté de la recherche');
});

// CO-22 : marges latérales doublées par le thème Verre, Paramètres coupés en haut et en bas, flou qui bave sur les boutons.
test('on the phone the side margin is 10 px, the status bar band is not blurred and the settings fill the screen below the status bar', () => {
  const sheet = read('phone.css'), css = rules(sheet), find = re => css.find(r => re.test(r)) || '';
  assert.match(find(/ #app\{/), /calc\(10px \+ env\(safe-area-inset-right\)\)/);
  assert.match(find(/ \.panel\.native-home-panel\{/), /padding:0/);
  assert.doesNotMatch(rules(read('styles.css')).find(r => /^\.status-band\{/.test(r)) || 'x', /backdrop-filter|rgba|transparent/, 'bandeau opaque, sans flou');
  assert.match(rules(read('styles.css')).find(r => /^\.status-band\{/.test(r)) || '', /background:var\(--bg,#0a0a0b\)/);
  const dialog = find(/ dialog\.settings-dialog\[open\]\{/);
  assert.match(dialog, /height:100dvh/); assert.match(dialog, /max-height:none/, 'la règle générale des dialogues ne la raccourcit plus');
  const head = find(/ \.settings-dialog \.dialog-heading\{/);
  assert.match(head, /position:sticky/); assert.match(head, /env\(safe-area-inset-top\)/, 'titre et bouton Fermer sous la barre d’état');
  assert.match(find(/ \.settings-dialog \.dialog-body\{/), /env\(safe-area-inset-bottom\)/);
  assert.match(find(/\.pj-root\.is-chat>\.pj-chat-main\{/), /border-radius:0[^}]*backdrop-filter:none/, 'chat plein écran sans carte vitrée qui bave en haut');
  assert.match(find(/ \.settings-dialog \.dialog-heading\{/), /background:#08080b/, 'le texte qui défile ne transparaît plus sous le titre');
  assert.doesNotMatch(sheet, /-14px/, 'plus de marge négative de l’ancienne largeur');
});

test('the Messages module fits a phone-width card: + instead of « Nouveau », no keyboard shortcut on touch screens', () => {
  const css = read('integrations/feedme/embedded.css');
  assert.match(css, /@media\(hover:none\) and \(pointer:coarse\)\{\.kbd,\.messenger-search kbd\{display:none\}\}/);
  assert.match(css, /@media\(max-width:420px\)\{[^\n]*\.messenger-top \.messenger-new\{[^}]*font-size:0/);
});

test('the weather card lists every upcoming day and clips the ones that do not fit', () => {
  const js = read('native-renderers.js'), css = read('design/home.css');
  assert.match(js, /const next = nDays \? upcoming : \[\];/);
  assert.match(js, /wh-day\$\{i >= nDays \? ' is-extra' : ''\}/);
  assert.match(css, /\.wh-days \{[^}]*flex-wrap: wrap;[^}]*overflow: hidden;/);
  assert.match(css, /@media \(max-width: 860px\), \(max-height: 620px\) \{ \.wh-day\.is-extra \{ display: none; \} \}/, 'les cartes à hauteur naturelle gardent leur nombre de jours');
});

test('the weather tile follows the « Tuile météo » mockup (CO-60)', () => {
  const js = read('native-renderers.js'), css = read('design/home.css');
  assert.match(js, /'Mis à jour ' \+ hhmm/);
  assert.match(js, /chip\(IC\.wind, 'Vent', wind\) \+ chip\(IC\.drop, 'Humidité', hum\) \+ chip\([^)]*'Pluie', rain\)/);
  assert.match(js, /Ressenti \$\{n0\(feels\)\}/);
  assert.match(js, /'Maint\.'/);
  assert.match(css, /\.wh-track em \{/, 'la température actuelle est marquée sur la barre du jour');
  assert.doesNotMatch(js.slice(js.indexOf('function homeWeather'), js.indexOf('function homeRooms')), /class="wx-(range|lo|temp)"/, 'pas de collision avec les classes .wx-* existantes');
});

// CO-152 : défauts relevés sur téléphone avec les vraies données.
test('on the phone the dock is opaque, settings cards fill the width and task buttons never overflow their card', () => {
  const css = rules(read('phone.css')), find = re => css.find(r => re.test(r)) || '';
  assert.match(find(/ \.rail\{position:fixed/), /background:#0e0e10;[^}]*backdrop-filter:none/, 'le contenu ne transparaît plus sous les onglets');
  assert.match(read('settings.css'), /@media\(max-width:760px\)\{\.settings-grid,\.settings-grid:has\([^{]*\{grid-template-columns:minmax\(0,1fr\)\}/, 'une section à deux cartes passe aussi sur une colonne');
  assert.match(find(/\.pj-review>\.pj-panel-actions\{/), /flex-wrap:wrap/);
  assert.match(find(/\.pj-review>\.pj-panel-actions>\.pj-help\{/), /flex:1 0 100%/);
});

test('CO-158 : colonnes de même hauteur, boutons du projet sur une ligne pleine, Horloge sans double marge', () => {
  const css = rules(read('phone.css')), find = re => css.filter(r => re.test(r)).at(-1) || '';
  assert.match(find(/\.pj-board\{/), /align-items:stretch/, 'une colonne vide ne suit plus la longueur de son nom');
  assert.match(find(/\.pj-ctx-head>\.pj-grow\{/), /flex:1 0 100%/, 'les boutons commencent toujours sur leur propre ligne');
  assert.match(find(/\.pj-ctx-head>\.button\{/), /flex:1 1 auto/);
  assert.match(find(/\.mod\.type-clock\{/), /padding:0!important/);
});
