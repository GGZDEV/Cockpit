// CO-141 · Audit d'alignement (géométrie pure), réglages de la Règle (serveur) et garde-fou scripts/ui-audit.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { analyze, describe } = require('../public/align-audit.js');
const { createUiOverrides, sanitize, toCss, safeSelector } = require('../ui-overrides.cjs');
const { parse, compare, prelude } = require('../scripts/ui-audit.cjs');

const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
let n = 0;
const item = (sel, r, extra = {}) => ({ id: ++n, sel, kind: 'box', rect: r, layer: 0, ancestors: new Set(), container: null, frame: null, ...extra });
const rules = issues => issues.map(i => `${i.rule}:${i.edge || ''}:${i.delta}`);

test('Bords presque alignés : deux cartes empilées décalées de 2 px sont signalées, pas celles alignées ni les décalages voulus', () => {
  assert.deepEqual(rules(analyze([item('.tabs', rect(18, 90, 1404, 44)), item('.card', rect(20, 148, 1400, 200))])), ['edge:left:2']);
  // Alignées au pixel (ou à un arrondi de sous-pixel près) : rien.
  assert.deepEqual(analyze([item('.a', rect(20, 0, 100, 40)), item('.b', rect(20.3, 50, 300, 40))]), []);
  // Retrait franc (plus de 4 px) : choix de mise en page.
  assert.deepEqual(analyze([item('.a', rect(20, 0, 100, 40)), item('.b', rect(40, 50, 300, 40))]), []);
  // Trop loin l'un de l'autre (plus de 48 px) : pas comparés.
  assert.deepEqual(analyze([item('.a', rect(20, 0, 100, 40)), item('.b', rect(22, 200, 300, 40))]), []);
  // Les bords droits comptent aussi.
  assert.deepEqual(rules(analyze([item('.a', rect(0, 0, 100, 40)), item('.b', rect(40, 50, 63, 40))])), ['edge:right:3']);
});

test('Centres décalés : une icône à côté de son libellé, 2 px trop haut', () => {
  const icon = item('svg.icon', rect(10, 11, 16, 16), { kind: 'atom' });
  const label = item('span::texte', rect(32, 12, 60, 18), { kind: 'text', lines: 1, font: 13 });
  assert.deepEqual(rules(analyze([icon, label])), ['center:cy:2']);
  // Centrés : rien. Libellé sur deux lignes : on ne compare pas (souvent aligné en haut, volontairement).
  assert.deepEqual(analyze([item('svg', rect(10, 13, 16, 16), { kind: 'atom' }), item('t', rect(32, 12, 60, 18), { kind: 'text', lines: 1, font: 13 })]), []);
  assert.deepEqual(analyze([item('svg', rect(10, 11, 16, 16), { kind: 'atom' }), item('t', rect(32, 12, 60, 36), { kind: 'text', lines: 2, font: 13 })]), []);
});

test('Parenté, calques et chevauchement', () => {
  const parent = item('.card', rect(0, 0, 200, 100));
  const child = item('.inner', rect(2, 2, 100, 40), { ancestors: new Set([parent.id]) });
  assert.deepEqual(analyze([parent, child]), [], 'un enfant ne se compare pas à son parent');
  // Un élément flottant (menu, bulle) vit sur son propre calque.
  assert.deepEqual(analyze([item('.a', rect(20, 0, 100, 40)), item('.pop', rect(22, 50, 100, 40), { layer: 9 })]), []);
  // Deux frères qui se recouvrent.
  assert.deepEqual(rules(analyze([item('.a', rect(0, 0, 100, 40), { container: 1 }), item('.b', rect(90, 10, 100, 40), { container: 1 })])), ['overlap::10']);
});

test('Espacements irréguliers, débordement, texte coupé, regroupement des répétitions', () => {
  const row = [0, 1, 2].map(k => item('.chip', rect(k * 50 + (k === 2 ? 2 : 0), 0, 40, 20), { container: 7, direct: true }));
  const gap = analyze(row).find(i => i.rule === 'gap');
  assert.equal(gap.delta, 2); assert.deepEqual(gap.gaps, [10, 12]);
  const frame = item('.card', rect(0, 0, 100, 100));
  const out = analyze([frame, item('.btn', rect(10, 10, 93, 20), { frame: frame.id, ancestors: new Set([frame.id]) }), item('.cut', rect(10, 50, 20, 60), { frame: frame.id, clipFrame: true, ancestors: new Set([frame.id]) })]);
  assert.deepEqual(rules(out).sort(), ['clip::10', 'overflow::3']);
  assert.match(describe(out.find(i => i.rule === 'overflow')), /^Dépasse de son cadre : 3 px · \.btn ↔ \.card$/);
  assert.deepEqual(rules(analyze([item('.title', rect(0, 0, 50, 20), { truncated: 12 })])), ['truncate::12']);
  // Dix rangées avec la même icône décalée : un seul constat, compté dix fois.
  const list = [];
  for (let k = 0; k < 10; k++) list.push(item('svg.icon', rect(10, k * 100 + 11, 16, 16), { kind: 'atom' }), item('span::texte', rect(32, k * 100 + 12, 60, 18), { kind: 'text', lines: 1, font: 13 }));
  const grouped = analyze(list).filter(i => i.rule === 'center');
  assert.equal(grouped.length, 1); assert.equal(grouped[0].count, 10);
  assert.match(grouped[0].key, /^center · cy · /);
});

test('Réglages de la Règle : validation stricte, CSS produit, enregistrement dans le dossier d’état', async t => {
  assert.equal(safeSelector('.a > .b:nth-of-type(2)'), '.a > .b:nth-of-type(2)');
  for (const bad of ['.a{color:red}', '.a;x', '@import x', '.a /* x */', 'div[style=url(x)]', '<b>', '']) assert.equal(safeSelector(bad), '', bad);
  assert.throws(() => sanitize([{ selector: '.a', props: { color: 'red' } }]), /propriété inconnue/);
  assert.throws(() => sanitize([{ selector: '.a', props: { 'margin-top': '3px; color:red' } }]), /valeur refusée/);
  assert.throws(() => sanitize([{ selector: '.a}', props: { 'margin-top': '3px' } }]), /sélecteur refusé/);
  const clean = sanitize([{ selector: '.tabs', theme: 'instrument', profile: 'desktop', props: { 'margin-left': '2px', translate: '0px -1px', 'align-items': 'center', 'line-height': '1.2' } }, { selector: '.x', props: {} }, { selector: '.y', theme: 'autre', props: { width: 'auto' } }]);
  assert.deepEqual(clean, [{ selector: '.tabs', theme: 'instrument', profile: 'desktop', props: { 'margin-left': '2px', translate: '0px -1px', 'align-items': 'center', 'line-height': '1.2' } }, { selector: '.y', props: { width: 'auto' } }]);
  assert.equal(toCss(clean), 'body[data-theme="instrument"][data-profile="desktop"] .tabs { margin-left: 2px !important; translate: 0px -1px !important; align-items: center !important; line-height: 1.2 !important; }\nbody .y { width: auto !important; }');

  // CO-160 : place, taille et marges d'un module appartiennent à la grille ; l'intérieur d'un module reste réglable. Serveur et page d'accord.
  const page = await import('../public/ui-overrides.js');
  const grid = [{ selector: 'section.widget.native-widget:nth-of-type(9)', props: { translate: '0px -6px', height: '222.7px', 'border-radius': '4px' } }, { selector: 'div.dashboard.mods', props: { translate: '0px -2px' } },
    { selector: 'span.mp-bar:nth-of-type(1)', props: { translate: '0px 10px' } }, { selector: 'section.native-widget > div.x', props: { translate: '0px 1px' } }];
  assert.deepEqual(sanitize(grid), [{ selector: grid[0].selector, props: { 'border-radius': '4px' } }, grid[3]]);
  assert.equal(page.toCss(grid), toCss(grid));
  // CO-163 : « le 2e champ » de n'importe quelle page n'est pas un réglage ; le bandeau de projet élargi à la main non plus.
  const loose = [{ selector: 'input:nth-of-type(2)', props: { translate: '-41px -70.5px' } }, { selector: '.a, button', props: { gap: '4px' } }, { selector: 'section.pj-context', props: { translate: '0px -2.6px', width: '1752.6px', gap: '4px' } }];
  assert.deepEqual(sanitize(loose), [{ selector: 'section.pj-context', props: { gap: '4px' } }]);
  assert.equal(page.toCss(loose), toCss(loose));

  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'regle-')); t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const service = createUiOverrides({ stateDir: state });
  const call = async (method, pathname, body) => {
    let sent; const head = {};
    const req = { method, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); } };
    const res = { writeHead: (status, headers) => Object.assign(head, { status, headers }), end: text => { sent = { status: head.status, text }; } };
    await service.handle(req, res, new URL('http://x' + pathname), (r, status, data) => { sent = { status, body: data }; });
    return sent;
  };
  assert.deepEqual(await call('GET', '/api/ui-overrides'), { status: 200, body: { rules: [] } });
  assert.equal((await call('PUT', '/api/ui-overrides', { rules: [{ selector: '.a{', props: { gap: '4px' } }] })).status, 400);
  assert.equal((await call('PUT', '/api/ui-overrides', 'pas du json')).status, 400);
  assert.equal((await call('POST', '/api/ui-overrides', {})).status, 405);
  const saved = await call('PUT', '/api/ui-overrides', { rules: [{ selector: '.tabs', profile: 'phone', props: { gap: '8px' } }] });
  assert.deepEqual(saved, { status: 200, body: { rules: [{ selector: '.tabs', profile: 'phone', props: { gap: '8px' } }] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'ui-overrides.json'), 'utf8')).rules, saved.body.rules);
  assert.deepEqual((await call('GET', '/api/ui-overrides')).body.rules, saved.body.rules);
  const css = await call('GET', '/api/ui-overrides.css');
  assert.equal(css.status, 200); assert.match(css.text, /body\[data-profile="phone"\] \.tabs \{ gap: 8px !important; \}/);
});

test('Garde-fou : options, différence avec la référence (par clé, pas par pixel), préparation de la page', () => {
  assert.deepEqual(parse(['--pages', 'overview,system', '--views=desktop']).pages, ['overview', 'system']);
  assert.throws(() => parse(['--views', 'montre']), /Écran inconnu/);
  assert.throws(() => parse(['--bof']), /Option inconnue/);
  const found = { 'instrument/desktop/overview': [{ key: 'edge · left · .a ↔ .b' }, { key: 'gap ·  · .c ↔ .c' }], 'instrument/phone/overview': [{ key: 'x' }] };
  const fresh = compare(found, { 'instrument/desktop/overview': ['edge · left · .a ↔ .b'], 'instrument/phone/overview': ['x'] });
  assert.deepEqual(fresh, { 'instrument/desktop/overview': [{ key: 'gap ·  · .c ↔ .c' }] });
  assert.deepEqual(compare(found, {})['instrument/phone/overview'], [{ key: 'x' }]);
  const script = prelude('system', 'feedme');
  assert.match(script, /mb\.page', "\\"system\\""/); assert.match(script, /mb\.theme', "\\"feedme\\""/);
  new Function(script); // syntaxe valide
  assert.doesNotMatch(script, /maison\.invalid/, 'page ordinaire : aucune maison');
  // CO-148 : « @maison » ouvre la même page avec une maison de démonstration.
  const home = prelude('system@maison', 'instrument');
  assert.match(home, /mb\.page', "\\"system\\""/); assert.match(home, /maison\.invalid/); new Function(home);
});

test('Un bord commun suffit : deux boutons de largeurs différentes calés à droite sont alignés', () => {
  assert.deepEqual(analyze([item('.fold', rect(1380, 0, 28, 28)), item('.next', rect(1376, 40, 32, 32))]), []);
  assert.deepEqual(analyze([item('.a', rect(20, 0, 100, 40)), item('.b', rect(20, 50, 103, 40))]), []);
});

test('Deux lignes de gros chiffres à interligne serré ne « se chevauchent » pas', () => {
  const hh = item('.hh::texte', rect(0, 0, 120, 135), { kind: 'text', container: 3, font: 120 }), mm = item('.mm::texte', rect(0, 95, 124, 135), { kind: 'text', container: 3, font: 120 });
  assert.deepEqual(analyze([hh, mm]).filter(i => i.rule === 'overlap'), []);
  const a = item('.a::texte', rect(0, 0, 100, 20), { kind: 'text', container: 4 }), b = item('.b::texte', rect(50, 2, 100, 20), { kind: 'text', container: 4 });
  assert.equal(analyze([a, b]).filter(i => i.rule === 'overlap').length, 1, 'deux textes sur la même ligne qui se marchent dessus');
  assert.deepEqual(analyze([{ ...a, wraps: true }, b]).filter(i => i.rule === 'overlap'), [], 'texte en gras à cheval sur deux lignes d’un même paragraphe');
});

test('Gros caractères : calés sur leur dessin ou sur leur boîte, les deux conviennent ; un signe isolé ne compte pas', () => {
  const line = () => item('p::texte', rect(20, 60, 90, 16), { kind: 'text', lines: 1, font: 13 }), hour = (left, extra) => item('.hm::texte', rect(left, 0, 70, 58), { kind: 'text', lines: 1, font: 58, ...extra });
  assert.deepEqual(analyze([hour(17.5, { ink: 20 }), line()]), [], 'le chiffre dessiné tombe au bord du texte');
  assert.deepEqual(analyze([hour(20, { ink: 22.5 }), line()]), [], 'boîte calée : rien ne change');
  assert.deepEqual(rules(analyze([hour(17, { ink: 22 }), line()])), ['edge:left:3'], 'ni l’un ni l’autre');
  assert.deepEqual(rules(analyze([hour(17.5), line()])), ['edge:left:2.5'], 'sans mesure du dessin, la boîte compte');
  assert.deepEqual(analyze([item('.sep::texte', rect(17, 0, 19, 58), { kind: 'text', lines: 1, font: 58, sign: true }), line()]), []);
});

test('Deux cadres centrés de largeurs voisines (barre d’onglets 18→1422, modules 20→1420) : défaut, même centrés', () => {
  assert.deepEqual(rules(analyze([item('.tabs', rect(18, 90, 1404, 44), { centred: true }), item('.widget', rect(20, 148, 1400, 200), { centred: true })])), ['edge:left:2']);
  // Mise en page centrée avec du texte (état vide) : les départs diffèrent forcément, ce n'est pas un défaut.
  assert.deepEqual(analyze([item('p::texte', rect(185, 200, 88, 30), { kind: 'text', centred: true }), item('.btn', rect(182, 240, 94, 34), { centred: true })]), []);
});

test('Icône et boîte : seuls les bords du contenu comptent (poignée d’en-tête contre début du corps)', () => {
  const head = item('.head', rect(17, 148, 1406, 40));
  const grip = item('.grip svg', rect(28, 161, 13, 13), { kind: 'atom', scope: head.id, ancestors: new Set([head.id]) });
  const title = item('h2::texte', rect(49, 160, 60, 16), { kind: 'text', scope: head.id, ancestors: new Set([head.id]) });
  const art = item('.sp-art', rect(32, 200, 52, 52)); // dans le corps : même cadre que l'en-tête (le module)
  // La poignée commence sa rangée, la pochette aussi : 4 px d'écart = défaut (cadres imbriqués d'un niveau).
  const found = analyze([head, grip, title, art]).filter(i => i.selA === '.grip svg' || i.selB === '.grip svg');
  assert.deepEqual(rules(found), ['edge:left:4']);
  // Une icône au milieu d'une rangée (pas la première) ne se compare pas aux bords d'une boîte voisine.
  const mid = item('.mid svg', rect(300, 161, 14, 14), { kind: 'atom', scope: head.id, ancestors: new Set([head.id]) });
  const box = item('.box', rect(302, 200, 52, 52));
  assert.deepEqual(analyze([head, grip, mid, box]).filter(i => i.selA === '.mid svg' || i.selB === '.mid svg'), []);
});

test('Règle : l’aimant cale le bord le plus proche d’une ligne (6 px au plus), sinon la grille de 8 px', async () => {
  const { snapAxis } = await import('../public/align-tool.js');
  const lines = [{ v: 100, from: 0, to: 10 }, { v: 205, from: 0, to: 10 }];
  // Bords gauche, centre, droit d'un élément de 0 à 60 décalé : 97 / 127 / 157 → le gauche se cale sur 100 (+3).
  assert.equal(snapAxis([97, 127, 157], lines).d, 3);
  assert.equal(snapAxis([97, 127, 157], lines).line.v, 100);
  // Le plus proche l'emporte : le droit à 203 (+2) bat le gauche à 97 (+3).
  assert.deepEqual([snapAxis([97, 150, 203], lines).d, snapAxis([97, 150, 203], lines).edge], [2, 2]);
  // Trop loin : pas d'aimant ; avec la grille, le bord le plus proche d'un multiple de 8 (à 3 px au plus).
  assert.equal(snapAxis([300, 330, 360], lines).d, 0);
  assert.equal(snapAxis([302, 331, 361], lines, { origin: 0 }).d, -1); // 361 → 360
});
