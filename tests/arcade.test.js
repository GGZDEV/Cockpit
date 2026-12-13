'use strict';
// CO-112 : arcade cachée de la vue vocale — registre (commandes, records, découverte, omniscience, défi du jour),
// réglages par jeu (mode édition), intégration paresseuse dans le terminal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const reg = () => import('../public/easter-egg/arcade/registry.js');
const memStore = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

test('registry: every game has a unique id and commands, and a game.js the terminal can load', async () => {
  const { GAMES } = await reg();
  const ids = GAMES.map(g => g.id), cmds = GAMES.flatMap(g => g.cmds);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(cmds).size, cmds.length, 'aucune commande en double');
  assert.ok(GAMES.length >= 10);
  const voice = read('public/voice/voice.js');
  for (const g of GAMES) {
    assert.ok(g.title && g.blurb && g.par > 0, g.id);
    assert.ok(g.cmds.every(c => c.startsWith('./')), g.id);
    if (g.unlock) assert.ok(g.hint, `${g.id} : indice pour le jeu caché`);
    if (g.legacy) continue;
    assert.match(voice, new RegExp(`${g.id}: \\(\\) => import\\('\\.\\./easter-egg/${g.id}/game\\.js'\\)`), `${g.id} chargé à la demande`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', `public/easter-egg/${g.id}/game.js`)), `${g.id}/game.js existe`);
  }
});

test('registry: terminal commands (game, edit, daily, hub), unknown text is left to the agent', async () => {
  const { parseCommand } = await reg();
  assert.deepEqual(parseCommand('./arcade'), { id: 'arcade', edit: false, daily: false });
  assert.deepEqual(parseCommand('  ./Breakout '), { id: 'breakout', edit: false, daily: false });
  assert.deepEqual(parseCommand('./casse-brique'), { id: 'breakout', edit: false, daily: false });
  assert.deepEqual(parseCommand('./type edit'), { id: 'type', edit: true, daily: false });
  assert.deepEqual(parseCommand('./retine --edit'), { id: 'retina', edit: true, daily: false });
  assert.deepEqual(parseCommand('./tetris daily'), { id: 'tetris', edit: false, daily: true });
  assert.equal(parseCommand('./type tout de suite'), null);
  assert.equal(parseCommand('bonjour'), null);
  assert.equal(parseCommand('./inconnu'), null);
  assert.equal(parseCommand('./boss').id, 'boss');
});

test('registry: records per game, legacy keys kept (Boss Eye, casse-briques)', async () => {
  const { best, saveBest, bestKey } = await reg();
  const ls = memStore();
  assert.equal(bestKey('breakout'), 'breakoutBest');
  assert.equal(bestKey('boss'), 'bossEyeBest');
  assert.equal(bestKey('type'), 'arcade:type:best');
  assert.deepEqual(best('type', ls), { score: 0, level: 0 });
  assert.equal(saveBest('type', { score: 900, level: 3 }, ls).record, true);
  assert.equal(saveBest('type', { score: 500, level: 9 }, ls).record, false);
  assert.deepEqual(best('type', ls), { score: 900, level: 3 });
  assert.deepEqual(best('pong', ls), { score: 0, level: 0 }, 'chaque jeu a son record');
});

test('registry: omniscience grows fast then caps at 100 per game, ranks in order', async () => {
  const { points, omniscience, saveBest, RANKS, rankFor, GAMES } = await reg();
  assert.equal(points('retina', 0), 0);
  assert.ok(points('retina', 2500) >= 30, 'progression rapide au début');
  assert.equal(points('retina', 1e9), 100);
  const ls = memStore();
  for (const g of GAMES) saveBest(g.id, { score: g.par * 2 }, ls);
  const o = omniscience(ls);
  assert.equal(o.index, o.max);
  assert.equal(o.rank.name, 'OMNISCIENT');
  assert.equal(o.next, null);
  for (let i = 1; i < RANKS.length; i++) assert.ok(RANKS[i].at > RANKS[i - 1].at);
  assert.equal(rankFor(0).name, 'AVEUGLE');
});

test('registry: hidden games are revealed by their condition or by playing them once', async () => {
  const { revealed, saveBest, markPlayed, newlyRevealed } = await reg();
  const ls = memStore();
  assert.equal(revealed('breakout', ls), true, 'jeu de départ');
  assert.equal(revealed('type', ls), false);
  assert.equal(revealed('boss', ls), false);
  saveBest('breakout', { score: 3000 }, ls);
  assert.equal(revealed('type', ls), true, 'condition remplie');
  assert.deepEqual(newlyRevealed(ls).map(g => g.id), ['type'], 'annoncé une fois');
  assert.deepEqual(newlyRevealed(ls), [], 'pas deux fois');
  markPlayed('panoptique', ls);
  assert.equal(revealed('panoptique', ls), true, 'deviné et lancé');
  ls.setItem('bossEyeUnlocked', 'true');
  assert.equal(revealed('boss', ls), true);
});

test('registry: daily challenge — same seed for the same day and game, daily record reset each day', async () => {
  const { dailySeed, dailyBest, saveDaily, dayKey, rng } = await reg();
  assert.equal(dailySeed('type', '2026-12-13'), dailySeed('type', '2026-12-13'));
  assert.notEqual(dailySeed('type', '2026-12-13'), dailySeed('type', '2026-12-14'));
  assert.notEqual(dailySeed('type', '2026-12-13'), dailySeed('pong', '2026-12-13'));
  const a = rng(dailySeed('x', 'd')), b = rng(dailySeed('x', 'd'));
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.equal(dayKey(new Date(2026, 0, 5)), '2026-01-05');
  const ls = memStore();
  assert.equal(saveDaily('type', 400, ls, 'J1').record, true);
  assert.equal(saveDaily('type', 300, ls, 'J1').record, false);
  assert.equal(dailyBest('type', ls, 'J1'), 400);
  assert.equal(dailyBest('type', ls, 'J2'), 0, 'nouveau jour : nouveau défi');
});

test('look: one settings key per game, personalisation (lists) on top of the Boss Eye render settings', async () => {
  const { createLookSchema, lookKey, COMMON_CUSTOM, accentPalette } = await import('../public/easter-egg/arcade/look.js');
  const boss = await import('../public/easter-egg/boss-eye/look.js');
  const s = createLookSchema({ key: lookKey('type'), extra: [{ key: 'skin', group: 'perso', label: 'skin', type: 'select', options: ['a', 'b'], def: 'a' }] });
  assert.equal(s.key, 'arcade:type:look');
  for (const p of [...boss.LOOK_PARAMS, ...COMMON_CUSTOM]) assert.ok(s.byKey[p.key], p.key);
  assert.ok(s.groups.includes('perso'));
  const d = s.defaults();
  assert.equal(d.skin, 'a'); assert.equal(d.accent, 'auto'); assert.equal(d.glow, 1);
  assert.equal(s.clampParam('skin', 'b'), 'b');
  assert.equal(s.clampParam('skin', 'zzz'), null, 'option inconnue refusée');
  assert.equal(s.clampParam('glow', 99), 5);
  assert.equal(s.clampParam('nope', 1), null);
  const ls = memStore();
  s.save({ ...d, skin: 'b', glow: 2 }, ls);
  assert.deepEqual(JSON.parse(ls.m.get('arcade:type:look')), { glow: 2, skin: 'b' });
  assert.equal(s.load(ls).skin, 'b');
  assert.equal(ls.m.has(boss.LOOK_KEY), false, 'le Boss Eye garde ses propres réglages');
  s.save(d, ls); assert.equal(ls.m.has('arcade:type:look'), false);
  ls.setItem('arcade:type:look', '{oops'); assert.deepEqual(s.load(ls), d);
  assert.equal(accentPalette('cyan').c, '#3bd5ff');
  assert.equal(accentPalette('auto', 'amber').c, '#ffa21f');
});

test('integration: hub and games lazy-loaded from the terminal, editor accepts a schema per game', () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /parseCommand\(text\)/);
  assert.match(voice, /await import\('\.\.\/easter-egg\/arcade\/hub\.js'\)/);
  assert.doesNotMatch(voice, /^import .*(hub|kit|game)\.js/m, 'jamais importés statiquement');
  assert.match(voice, /launchHub\(id, true\)/, 'retour au hub en quittant un jeu choisi dans le hub');
  const kit = read('public/easter-egg/arcade/kit.js');
  assert.match(kit, /createLookSchema\(\{ key: lookKey\(def\.id\)/, 'réglages propres au jeu');
  assert.match(kit, /createLookEditor\(\{/);
  assert.match(kit, /eye\.control\(null\)/, 'rend l’œil à l’agent');
  assert.match(kit, /stopImmediatePropagation/);
  assert.match(kit, /removeEventListener\('keydown', onKey, true\)/);
  assert.doesNotMatch(kit + read('public/easter-egg/arcade/hub.js'), /fetch\(|\/api\//, 'aucun appel réseau');
  const editor = read('public/easter-egg/boss-eye/editor.js');
  assert.match(editor, /schema = BOSS_SCHEMA/);
  assert.match(editor, /type === 'select'/);
  const css = read('public/voice.css');
  for (const c of ['.ar-hub{', '.ar-pads{', '.ar-type{', '.ah-list li.is-locked']) assert.ok(css.includes(c), c);
});
