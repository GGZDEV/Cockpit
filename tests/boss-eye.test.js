'use strict';
// CO-100 : easter egg « Boss Eye » — déclencheur, règles de dégâts, phases, machine à états, intégration paresseuse.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const mod = f => import('../public/easter-egg/boss-eye/' + f + '.js');

test('trigger: 10 clicks on the pupil, each under 1.2 s apart, fire once', async () => {
  const { createTrigger, stageFor } = await mod('trigger');
  const t = createTrigger();
  let r;
  for (let i = 0; i < 9; i++) { r = t.click(true, i * 1000); assert.equal(r.fire, false); }
  assert.equal(r.count, 9); assert.equal(r.stage, 2);
  r = t.click(true, 9 * 1000);
  assert.equal(r.fire, true); assert.equal(r.count, 10); assert.equal(t.count, 0, 'remis à zéro après le lancement');
  assert.deepEqual([1, 3, 4, 6, 7, 9, 10].map(stageFor), [0, 0, 1, 1, 2, 2, 3]);
});

test('trigger: a click off the pupil or a pause over 1.2 s resets the count', async () => {
  const { createTrigger } = await mod('trigger');
  const t = createTrigger();
  for (let i = 0; i < 6; i++) t.click(true, i * 500);
  assert.equal(t.click(false, 3100).count, 0, 'clic hors pupille');
  assert.equal(t.click(true, 3300).count, 1);
  t.click(true, 3800);
  assert.equal(t.click(true, 3800 + 1201).count, 1, 'délai trop long : on recommence à 1');
  assert.equal(t.click(true, 3800 + 1201 + 1200).count, 2, '1,2 s pile passe encore');
});

test('trigger: unlock flag lives in localStorage.bossEyeUnlocked', async () => {
  const { unlocked, unlock } = await mod('trigger');
  const store = new Map(); const ls = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  assert.equal(unlocked(ls), false); unlock(ls);
  assert.equal(store.get('bossEyeUnlocked'), 'true'); assert.equal(unlocked(ls), true);
});

test('damage: blink absorbs everything, pupil ×2, iris ×1, sclera 0', async () => {
  const { zoneAt, damageFor } = await mod('rules');
  const { BOSS } = await mod('bossConfig');
  const eye = { gaze: [0, -1], pupil: 0.3, open: 1, closure: 0 };
  assert.equal(zoneAt(0, eye), 'pupil');
  assert.equal(zoneAt(0.3, eye), 'iris');
  assert.equal(zoneAt(0.7, eye), 'sclera');
  assert.equal(zoneAt(1.2, eye), 'miss');
  assert.equal(zoneAt(0, { ...eye, closure: 0.9 }), 'lid', 'clignement');
  assert.equal(zoneAt(0.42, { ...eye, gaze: [1, 0] }), 'pupil', 'la pupille suit le regard');
  assert.equal(damageFor('pupil'), BOSS.shotDamage * 2);
  assert.equal(damageFor('iris'), BOSS.shotDamage);
  assert.equal(damageFor('sclera'), 0);
  assert.equal(damageFor('lid'), 0);
  assert.equal(damageFor('pupil', { invulnerable: true }), 0, 'transitions : invulnérable');
});

test('phases: 300→150, 150→0, then a fake death and a hidden final form', async () => {
  const { phaseFor, afterHit } = await mod('rules');
  const { BOSS } = await mod('bossConfig');
  assert.deepEqual([300, 151, 150, 1, 0].map(hp => phaseFor(hp)), [1, 1, 2, 2, 2]);
  assert.equal(afterHit('phase1', 151), 'phase1');
  assert.equal(afterHit('phase1', 150), 'transition2');
  assert.equal(afterHit('phase2', 1), 'phase2');
  assert.equal(afterHit('phase2', 0), 'rebirth', 'à 0 PV il fait le mort…');
  assert.equal(afterHit('phase3', 1), 'phase3');
  assert.equal(afterHit('phase3', 0), 'victory', '… puis la forme finale meurt pour de bon');
  assert.equal(afterHit('phase2', 0, { finalForm: false }), 'victory');
  assert.ok(BOSS.finalForm && BOSS.finalHp > 0);
});

test('state machine follows idle → arming → intro → phase1 → transition2 → phase2 → rebirth → phase3 → victory | defeat → outro → idle', async () => {
  const { canGo } = await mod('rules');
  for (const [a, b] of [['idle', 'arming'], ['arming', 'intro'], ['intro', 'phase1'], ['phase1', 'transition2'], ['transition2', 'phase2'], ['phase2', 'rebirth'], ['rebirth', 'phase3'], ['phase3', 'victory'], ['phase1', 'defeat'], ['phase3', 'defeat'], ['defeat', 'intro'], ['victory', 'outro'], ['outro', 'idle']]) assert.ok(canGo(a, b), `${a} → ${b}`);
  for (const [a, b] of [['idle', 'phase1'], ['victory', 'phase1'], ['phase1', 'phase3'], ['phase2', 'phase3'], ['phase1', 'victory'], ['outro', 'phase1']]) assert.ok(!canGo(a, b), `${a} ↛ ${b}`);
});

test('HUD, rank and pool', async () => {
  const { hpBar, hudFields, rankFor } = await mod('rules');
  const { createPool } = await mod('pool');
  assert.equal(hpBar(212), 'AGENT.EYE  [██████████████░░░░░░]  212/300');
  assert.deepEqual(hudFields({ lives: 2, shield: 1, score: 4250, combo: 7, shots: 100, hits: 64, ms: 102000, dash: 0, missile: 2100, super: 0.5 }).map(f => f[1]), ['♥♥♡', '◆', '004250', 'x7', '64%', '01:42', 'prêt', '2.1s', '50%'], 'pas de numéro de phase');
  assert.equal(hpBar(50, 100, 10, 50, 'AGENT.EYE//FINAL'), 'AGENT.EYE//FINAL  [█████░░░░░]   50/100');
  const { heartRows } = await mod('rules');
  const rows = heartRows(2);
  assert.equal(rows.length, 3, 'grands cœurs sur 3 lignes');
  assert.ok(rows[0].startsWith('▄██▄██▄ ▄██▄██▄ ▄▀▀▄▀▀▄'), 'deux pleins, un creux');
  assert.equal(hpBar(150, 300, 20, 210), 'AGENT.EYE  [██████████▓▓▓▓░░░░░░]  150/300', 'dégâts récents en ▓');
  assert.equal(rankFor({ accuracy: 0.6, hitsTaken: 0 }), 'S');
  assert.equal(rankFor({ accuracy: 0.6, hitsTaken: 1 }), 'A');
  assert.equal(rankFor({ accuracy: 0.1, hitsTaken: 2 }), 'B');
  assert.equal(rankFor({ accuracy: 0.9, hitsTaken: 3 }), 'C');
  const pool = createPool(3, () => ({ x: 0 })), first = pool.items[0];
  for (let i = 0; i < 5; i++) pool.spawn(o => { o.x = i; });
  assert.equal(pool.count(), 3); assert.equal(pool.items.length, 3, 'aucune allocation au-delà de la taille');
  assert.equal(pool.items[0], first);
});

test('patterns are declarative, deterministic, with an eye attitude and on-screen guides', async () => {
  const { PATTERNS, SCRIPTS, scriptStep } = await mod('patterns');
  const run = alt => {
    const out = { n: 0, lasers: 0, calls: new Set(), xs: [] };
    const api = {
      W: 1200, H: 800, eye: { cx: 600, cy: 160, scale: 120 }, player: { x: 300, y: 700 }, mul: 1.15, density: 0.85, phase: 2, alt, side: -1,
      bounds: { x0: 140, x1: 1060, y0: 120, y1: 330 }, rand: () => { throw new Error('aucun hasard dans les attaques'); },
      pupil: () => ({ x: 600, y: 170 }), irisPoint: k => ({ x: 610 + k * 30, y: 175 }),
      bullet: (x, y) => { out.n++; out.xs.push(Math.round(x)); }, laser: () => out.lasers++,
      wall: () => out.calls.add('wall'), minis: () => out.calls.add('minis'), sweep: () => out.calls.add('sweep'),
      zone: { top: 420, bottom: 760 }, grid: lines => { out.calls.add('grid'); out.grid = (out.grid || 0) + lines.length; },
    };
    const names = [...new Set(Object.values(SCRIPTS).flat().flatMap(st => st.do))];
    for (const name of names) {
      const p = PATTERNS[name], s = {};
      assert.ok(p.telegraph >= 500 && p.telegraph <= 800, `${name} : télégraphie 0,5–0,8 s`);
      assert.ok(p.eye?.tele && p.eye?.fire, `${name} : attitude de l’œil`);
      p.setup(api, s); assert.ok(Array.isArray(s.look));
      assert.ok(s.lanes || s.line != null || s.paths || s.arc || s.spots || name === 'spiral' || name === 'shards' || name === 'grid', `${name} : repère à l’écran`);
      for (let t = 0; t <= p.duration; t += 1000 / 60) p.spawn(t, api, s);
    }
    return { ...out, names };
  };
  const a = run(false), b = run(false), c = run(true);
  assert.deepEqual(a.xs, b.xs, 'mêmes entrées, mêmes tirs');
  assert.notDeepEqual(a.xs, c.xs, 'une fois sur deux, la variante alternée');
  assert.deepEqual(a.names.sort(), ['grid', 'laser', 'minis', 'rain', 'shards', 'spiral', 'sweep', 'tears', 'wall'], 'plus d’écran noir');
  assert.ok(a.n > 100); assert.equal(a.lasers, 1);
  assert.deepEqual([...a.calls].sort(), ['grid', 'minis', 'sweep', 'wall']);
  assert.ok(SCRIPTS[1].every(st => st.do.every(n => ['rain', 'laser', 'tears'].includes(n))), 'phase 1 : attaques simples');
  assert.deepEqual(scriptStep(1, SCRIPTS[1].length), SCRIPTS[1][0], 'le script tourne en boucle');
  for (const ph of [1, 2, 3]) assert.ok(SCRIPTS[ph].every(st => ['left', 'right', 'center', 'player'].includes(st.at)), 'l’œil se place avant d’attaquer');
});

test('gaze: smooth pursuit follows a moving target', async () => {
  const { createGaze } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ now: 0, tremor: 0, random: () => 0.5 });
  gaze.track(0.8, -1);
  let s; for (let t = 0; t < 1500; t += 16) s = gaze.update(t);
  assert.ok(Math.abs(s.x - 0.8) < 0.05 && Math.abs(s.y + 1) < 0.05, `regard ${s.x},${s.y}`);
  assert.ok('closure' in s);
});

test('integration: game is lazy-loaded, the trigger is tiny, quiet hours mute', async () => {
  const voice = read('public/voice/voice.js');
  assert.match(voice, /await import\('\.\.\/easter-egg\/boss-eye\/game\.js'\)/);
  assert.doesNotMatch(voice, /^import .*game\.js/m, 'le jeu n’est jamais importé statiquement');
  assert.match(voice, /state === 'speaking' \|\| toolBusy/, 'désactivé quand l’agent parle ou exécute un outil');
  assert.match(voice, /'\.\/boss'/);
  const eye = read('public/voice/eye.js');
  assert.match(eye, /pupilHit\(/); assert.match(eye, /eye-pointer/);
  const { quietHours } = await mod('sfx');
  assert.equal(quietHours(new Date(2026, 0, 1, 22)), true);
  assert.equal(quietHours(new Date(2026, 0, 1, 7, 59)), true);
  assert.equal(quietHours(new Date(2026, 0, 1, 8)), false);
  assert.equal(quietHours(new Date(2026, 0, 1, 20, 59)), false);
});

test('boss roams within bounds and moves far enough to be seen', async () => {
  const { pickSpot } = await mod('rules');
  const bounds = { x0: 140, x1: 1060, y0: 120, y1: 330 };
  for (let i = 0; i < 200; i++) {
    const from = [600, 200], [x, y] = pickSpot({ W: 1200, bounds, range: 0.5, from });
    assert.ok(x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1, `${x},${y}`);
    const [, yLow] = pickSpot({ W: 1200, bounds, range: 0.2, low: 0.45 });
    assert.ok(yLow <= bounds.y0 + (bounds.y1 - bounds.y0) * 0.45 + 1e-9, 'phase 1 : reste en haut');
  }
  const { PHASES } = await mod('bossConfig');
  assert.equal(PHASES[1].move.teleportFrom, Infinity, 'phase 1 : il dérive seulement');
  assert.ok(PHASES[2].move.teleportFrom < 1 && PHASES[3].move.teleportFrom < 1, 'ensuite : téléportations sur les longs trajets');
});

test('controls: ZQSD by physical key, left click fire, right click missile, Space dash', async () => {
  const game = read('public/easter-egg/boss-eye/game.js');
  for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) assert.match(game, new RegExp(code), code);
  assert.match(game, /e\.code === 'Space'\) \{[^}]*dash\(\)/);
  assert.match(game, /e\.button === 2\) fireMissile/);
  assert.match(game, /e\.button === 0\) \{ mouse\.fire = true/);
  assert.match(game, /contextmenu/);
  const { CONTROLS } = await mod('bossConfig');
  assert.deepEqual(CONTROLS.map(c => c[0]).slice(0, 4), ['Z Q S D', 'clic gauche', 'clic droit', 'Espace']);
});

test('eye never sleeps while the game drives it, and gets the agent state back afterwards', async () => {
  const src = read('public/voice/eye.js');
  assert.match(src, /if \(this\._ctl\) \{ this\._agentState = state; return; \}/, 'l’état de l’agent est mis de côté');
  assert.match(src, /if \(this\._ctl\) this\.gaze\.activity\(\);/, 'activité permanente : pas de veille');
  const { createGaze } = await import('../public/voice/gaze.js');
  const gaze = createGaze({ now: 0, tremor: 0 });
  let s; for (let t = 0; t < 180000; t += 100) { gaze.activity(); s = gaze.update(t); }
  assert.notEqual(s.mode, 'idle');
});

test('shields: config, HUD and pickups exist; no black-screen attack', async () => {
  const { SHIELDS, PHASES } = await mod('bossConfig');
  assert.equal(SHIELDS.max, 1, 'un seul bouclier à la fois, et rares');
  assert.ok(SHIELDS.everyMs[0] >= 30000);
  assert.ok(PHASES[2].maxBullets < 100 && PHASES[3].maxBullets < 100, 'plafond de projectiles');
  const game = read('public/easter-egg/boss-eye/game.js');
  assert.match(game, /if \(player\.shield > 0\) \{/, 'le bouclier encaisse avant les vies');
  assert.doesNotMatch(game, /blackout|blackUntil/);
  assert.match(game, /RAINBOW/, 'explosions multicolores');
  assert.match(game, /player\.ready = 650/, 'le vaisseau clignote quand le missile est prêt');
});

test('smoothness: interpolated rendering, eye at 60 fps in game, no layout read per frame', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js');
  assert.match(game, /alpha = paused \? 1 : clamp\(acc \/ STEP\)/, 'rendu interpolé');
  assert.match(game, /new ResizeObserver\(\(\) => \{ dirty = true; \}\)/, 'mesures seulement au redimensionnement');
  assert.match(game, /if \(!dirty\) return;/);
  assert.match(eye, /this\._ctl \? 60 : FPS/, 'œil à 60 im/s pendant le jeu');
  assert.doesNotMatch(game, /showBanner|PHASE 1|phase 2\/3/, 'pas d’annonce de phase');
});

test('enemy projectiles use dense glyphs only (never thin characters)', async () => {
  const { PATTERNS, SCRIPTS, ENEMY_GLYPHS, GLYPHS } = await mod('patterns');
  const seen = new Set();
  const api = {
    W: 1200, H: 800, eye: { cx: 600, cy: 160, scale: 120 }, player: { x: 300, y: 700 }, mul: 1, density: 1, phase: 3, alt: false, side: 1,
    bounds: { x0: 140, x1: 1060, y0: 120, y1: 330 }, pupil: () => ({ x: 600, y: 170 }), irisPoint: k => ({ x: 600 + k * 30, y: 175 }),
    bullet: (x, y, vx, vy, ch) => seen.add(ch), laser() {}, wall() {}, minis() {}, sweep() {}, grid() {}, zone: { top: 420, bottom: 760 },
  };
  for (const name of new Set(Object.values(SCRIPTS).flat().flatMap(st => st.do))) {
    const p = PATTERNS[name], s = {}; p.setup(api, s);
    for (let t = 0; t <= p.duration; t += 1000 / 60) p.spawn(t, api, s);
  }
  seen.add(GLYPHS.mini);
  for (const ch of seen) {
    assert.doesNotMatch(ch, /[.,'`\-_:]/, `glyphe fin interdit : ${ch}`);
    assert.ok(ENEMY_GLYPHS.includes(ch), `glyphe dense attendu : ${ch}`);
  }
  const game = read('public/easter-egg/boss-eye/game.js');
  assert.doesNotMatch(game, /'01#=%'/, 'le mur n’utilise plus de caractères fins');
});

test('game feel: hit-stop, glyph ramps, impact sparks, shock wave, flash, CRT toggle', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css');
  assert.match(game, /const EXPLODE = '@#\*\+:'/, 'explosions : rampe de densité');
  assert.match(game, /const FADE = 'Oo°·'/, 'glyphes qui se transforment');
  assert.match(game, /hitStop\(fromShot \? 55 : 80\)/, 'arrêt sur image sur un critique');
  assert.match(game, /hitStop\(120\)/, 'arrêt sur image quand le joueur est touché');
  assert.match(game, /kick\(0\.06 \+ dmg \* 0\.04\)/, 'secousse proportionnelle aux dégâts');
  assert.match(game, /if \(stopT > 0 && !paused\)/);
  assert.match(game, /haloSprite\(\)/, 'halo sombre qui atténue la pluie autour des balles');
  assert.match(game, /destination-out/, 'rémanence du phosphore en mode CRT');
  assert.match(eye, /uniform float uFlash;uniform vec3 uShock;/);
  assert.match(css, /\.voice-overlay\.boss-crt::after/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.voice-overlay\.boss-crt::after\{display:none\}/);
});

test('final form: grid pattern builds a grid alone on screen, with free cells', async () => {
  const { PATTERNS, SCRIPTS, GRID_WAVES, GRID_WAVES_FINAL } = await mod('patterns');
  assert.ok(PATTERNS.grid.solo, 'quadrillage seul à l’écran');
  for (const ph of [2, 3]) assert.ok(SCRIPTS[ph].some(st => st.do.length === 1 && st.do[0] === 'grid'), `phase ${ph} : quadrillage, jamais combiné`);
  const lines = waves => Math.max(...waves.map(w => w.length));
  assert.ok(lines(GRID_WAVES_FINAL) > lines(GRID_WAVES), 'forme finale : quadrillage plus serré');
  assert.ok(GRID_WAVES.some(w => w.some(l => l[0] === 'h')) && GRID_WAVES.some(w => w.some(l => l[0] === 'v')));
  for (const w of [...GRID_WAVES, ...GRID_WAVES_FINAL]) for (const axis of ['h', 'v']) {
    const ps = [0, ...w.filter(l => l[0] === axis).map(l => l[1]).sort(), 1];
    for (let i = 1; i < ps.length; i++) assert.ok(ps[i] - ps[i - 1] >= 0.16, `case libre assez large (${axis})`);
  }
  const game = read('public/easter-egg/boss-eye/game.js');
  assert.match(game, /PATTERNS\[n\]\.solo\)\) \{ cancelWave/, 'les balles sont annulées avant le quadrillage');
});

test('juice: super, bullet cancel into bonuses, combo pitch, slow-mo final blow, buffering, gamepad, music stems', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), sfx = read('public/easter-egg/boss-eye/sfx.js'), eye = read('public/voice/eye.js');
  assert.match(game, /function activateSuper\(\)/); assert.match(game, /e\.code === 'KeyE'\) \{ activateSuper\(\)/);
  assert.match(game, /function cancelWave\(/); assert.match(game, /bonuses\.spawn/);
  assert.match(game, /sfx\.play\(crit \? 'crit' : 'hit', semitones\(streak\)\)/, 'combo : un demi-ton par coup');
  assert.match(game, /sfx\.play\('shoot', 0\.95 \+ Math\.random\(\) \* 0\.1\)/, 'tir : hauteur ±5 %');
  assert.match(game, /scale = 0\.2/, 'ralenti ×0,2 au coup final');
  assert.match(game, /clock - shotBuf < 100/); assert.match(game, /clock - dashBuf < 100/);
  assert.match(game, /vibrationActuator/); assert.match(game, /getGamepads/);
  assert.match(game, /T\.lag\.style\.transform/, 'barre à deux couches (perte en blanc)');
  assert.match(sfx, /layers\(n\)/); assert.match(sfx, /duck\(amount = 0\.3, ms = 200\)/); assert.match(sfx, /tension\(on\)/);
  assert.match(eye, /uniform float uFire;/, 'œil enflammé dans le shader');
  assert.doesNotMatch(game, /cracks/, 'plus d’éclairs dessinés par-dessus l’œil');
  assert.match(game, /ctl\.irr = 0\.25; ctl\.fire = 1\.3 \* easeOut\(span\(k, 3000, 4000\)\)/, 'il revient directement en feu (pas de veines qui battent)');
  assert.match(game, /impact\(s\.x, y, zone === 'pupil' \? 'crit' : 'hit'\)/, 'marques d’impact');
  const { semitones } = await mod('sfx');
  assert.ok(Math.abs(semitones(12) - 2) < 1e-9);
});

test('v2 (CO-105): DOM header, CRT always on, no combo over the ship, free flight, bigger eye', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), css = read('public/voice.css');
  const { BOSS } = await mod('bossConfig');
  assert.match(game, /<div class="bt-me">[\s\S]*<div class="bt-boss">[\s\S]*<div class="bt-side">/, 'vies à gauche, œil au centre, score à droite');
  assert.match(game, /data-b="pause"[\s\S]*data-b="mute"/);
  assert.doesNotMatch(game, /data-b="crt"/, 'plus de bouton CRT');
  assert.match(game, /const crt = !reducedMotion;/, 'CRT actif par défaut');
  assert.doesNotMatch(game, /COMBO x\$\{/, 'plus de combo affiché sur le vaisseau');
  assert.match(game, /ny = clamp\(player\.y \+ my, topH \+ 18,/, 'vol libre jusqu’à l’en-tête');
  assert.doesNotMatch(game, /zone de vol/);
  assert.ok(BOSS.scale >= 0.7, 'œil plus grand');
  assert.match(css, /\.boss-top\{position:absolute/);
});

test('phase 4 (CO-105): fake end, the wall tears again, rainbow flames, then the real end', async () => {
  const { canGo, afterHit } = await mod('rules');
  const { BOSS } = await mod('bossConfig');
  const { SCRIPTS } = await mod('patterns');
  for (const [a, b] of [['phase3', 'victory'], ['victory', 'ascend'], ['ascend', 'phase4'], ['phase4', 'victory'], ['phase4', 'defeat'], ['victory', 'outro']]) assert.ok(canGo(a, b), `${a} → ${b}`);
  assert.ok(!canGo('phase3', 'ascend') && !canGo('ascend', 'victory'), 'la forme ultime ne se saute pas');
  assert.equal(afterHit('phase4', 1), 'phase4');
  assert.equal(afterHit('phase4', 0), 'victory');
  assert.ok(BOSS.ultraForm && BOSS.ultraHp > BOSS.finalHp && BOSS.ultraScale > BOSS.finalScale);
  assert.ok(SCRIPTS[4].some(st => st.do.length === 1 && st.do[0] === 'grid'), 'quadrillage seul, comme avant');
  assert.ok(SCRIPTS[4].filter(st => st.do.length > 1).length > SCRIPTS[3].filter(st => st.do.length > 1).length, 'plus de doublés qu’en phase 3');
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js');
  assert.match(game, /data-m="done">\$\{coarse \? '' : '\[Entrée\] '\}terminé/, 'bouton « terminé » à la fausse fin');
  assert.match(game, /if \(fakeEnd\(\)\) \{ if \(scoreShown && st > 2900\) advance\('ascend'\); return; \}/);
  assert.match(game, /ctl\.reveal = easeInOut\(span\(k, 900, 2700\)\)/, 'le mur se redéchire');
  assert.match(game, /ctl\.rainbow = boss\.ultra \? 1 : 0/, 'flammes multicolores pendant la phase 4');
  assert.match(eye, /uniform float uRainbow;/);
  assert.match(eye, /const reveal = ctl\?\.reveal != null/);
});

test('difficulty (CO-105): every knob ramps steadily from phase 1 to 4', async () => {
  const { PHASES } = await mod('bossConfig');
  const ph = [1, 2, 3, 4].map(n => PHASES[n]);
  const rate = p => p.speed * p.density;   // tirs par seconde, relatif
  for (let i = 1; i < ph.length; i++) {
    const [a, b] = [ph[i - 1], ph[i]];
    assert.ok(b.speed > a.speed && b.tele <= a.tele && b.pause < a.pause && b.maxBullets > a.maxBullets && rate(b) > rate(a), `phase ${i} → ${i + 1} plus dure`);
    assert.ok(b.speed - a.speed <= 0.12 && a.pause - b.pause <= 220 && rate(b) / rate(a) < 1.1, `phase ${i} → ${i + 1} : pas de marche brutale`);
  }
  assert.ok(ph.every(p => p.maxBullets < 100));
});
