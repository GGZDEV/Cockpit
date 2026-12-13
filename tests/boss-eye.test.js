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

test('infinite: at 0 HP a phase ends — transition, or a fake death when the next eye is an elite', async () => {
  const { afterHit, phaseBonus, bossLabel } = await mod('rules');
  assert.equal(afterHit('fight', 1), 'fight');
  assert.equal(afterHit('fight', 0), 'shift');
  assert.equal(afterHit('fight', 0, { entry: 'rebirth' }), 'rebirth', 'il fait le mort… et revient en élite');
  for (const entry of ['crack', 'tear', 'left', 'right', 'top', 'bottom']) assert.equal(afterHit('fight', 0, { entry }), 'shift');
  assert.equal(afterHit('shift', 0), 'shift', 'invulnérable pendant la transition');
  const b = phaseBonus({ n: 3, ms: 30000, hp: 170, taken: 0 });
  assert.deepEqual(b, { clear: 3000, noHit: 1500, speed: 2100, total: 6600 });
  assert.equal(phaseBonus({ n: 3, ms: 999999, hp: 170, taken: 1 }).total, 3000, 'lent et touché : juste le bonus de phase');
  assert.equal(phaseBonus({ n: 6, ms: 999999, hp: 290, taken: 1, elite: true }).total, 12000, 'élite : doublé');
  assert.equal(phaseBonus({ n: 6, ms: 999999, hp: 290, taken: 1, elite: true, ultra: true }).total, 24000, 'œil rare : quadruplé');
  assert.equal(bossLabel({ n: 7, name: 'ARGUS.3f', elite: false }), '#07 ARGUS.3f');
  assert.equal(bossLabel({ n: 12, name: 'NYX.0a', elite: true }), '#12 NYX.0a // ÉLITE');
  assert.equal(bossLabel({ n: 12, name: 'NYX.0a', elite: true }, true), '#12 ÉLITE');
});

test('state machine: idle → arming → intro → fight ⇄ shift | rebirth … → defeat → intro | outro → idle', async () => {
  const { canGo } = await mod('rules');
  for (const [a, b] of [['idle', 'arming'], ['arming', 'intro'], ['intro', 'fight'], ['fight', 'shift'], ['shift', 'fight'], ['fight', 'rebirth'], ['rebirth', 'fight'], ['fight', 'defeat'], ['defeat', 'intro'], ['defeat', 'outro'], ['outro', 'idle']]) assert.ok(canGo(a, b), `${a} → ${b}`);
  for (const [a, b] of [['idle', 'fight'], ['shift', 'rebirth'], ['shift', 'defeat'], ['rebirth', 'defeat'], ['outro', 'fight'], ['fight', 'victory']]) assert.ok(!canGo(a, b), `${a} ↛ ${b}`);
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
  const { PATTERNS, scriptStep } = await mod('patterns');
  const run = alt => {
    const out = { n: 0, lasers: 0, calls: new Set(), xs: [] };
    const api = {
      W: 1200, H: 800, eye: { cx: 600, cy: 160, scale: 120 }, player: { x: 300, y: 700 }, mul: 1.15, density: 0.85, mods: { lanes: 4, arms: 3, gridFinal: false }, alt, side: -1,
      bounds: { x0: 140, x1: 1060, y0: 120, y1: 330 }, rand: () => { throw new Error('aucun hasard dans les attaques'); },
      pupil: () => ({ x: 600, y: 170 }), irisPoint: k => ({ x: 610 + k * 30, y: 175 }),
      bullet: (x, y) => { out.n++; out.xs.push(Math.round(x)); }, laser: () => out.lasers++,
      wall: () => out.calls.add('wall'), minis: () => out.calls.add('minis'), sweep: () => out.calls.add('sweep'),
      zone: { top: 420, bottom: 760 }, grid: lines => { out.calls.add('grid'); out.grid = (out.grid || 0) + lines.length; },
    };
    for (const name of Object.keys(PATTERNS)) {
      const p = PATTERNS[name], s = {};
      assert.ok(p.telegraph >= 500 && p.telegraph <= 800, `${name} : télégraphie 0,5–0,8 s`);
      assert.ok(p.eye?.tele && p.eye?.fire, `${name} : attitude de l’œil`);
      p.setup(api, s); assert.ok(Array.isArray(s.look));
      assert.ok(s.lanes || s.line != null || s.paths || s.arc || s.spots || s.rays || s.rows || s.cols || name === 'spiral' || name === 'shards' || name === 'grid', `${name} : repère à l’écran`);
      assert.ok([1, 2, 3].includes(p.tier) && ['center', 'side', 'player', 'any'].includes(p.at), `${name} : fiche (niveau, placement)`);
      for (let t = 0; t <= p.duration; t += 1000 / 60) p.spawn(t, api, s);
    }
    return out;
  };
  const a = run(false), b = run(false), c = run(true);
  assert.deepEqual(a.xs, b.xs, 'mêmes entrées, mêmes tirs');
  assert.notDeepEqual(a.xs, c.xs, 'une fois sur deux, la variante alternée');
  assert.equal(Object.keys(PATTERNS).length, 50, 'bibliothèque de 50 attaques');
  for (const n of ['grid', 'laser', 'minis', 'rain', 'shards', 'spiral', 'sweep', 'tears', 'wall']) assert.ok(PATTERNS[n], `attaque d’origine conservée : ${n}`);
  assert.ok(!Object.keys(PATTERNS).some(n => /black|dark/i.test(n)), 'plus d’écran noir');
  for (const t of [1, 2, 3]) assert.ok(Object.values(PATTERNS).filter(p => p.tier === t).length >= 7, `assez d’attaques de niveau ${t}`);
  assert.ok(a.n > 100); assert.equal(a.lasers, 1);
  assert.deepEqual([...a.calls].sort(), ['grid', 'minis', 'sweep', 'wall']);
  const script = [{ at: 'center', do: ['rain'] }, { at: 'left', do: ['tears'] }];
  assert.deepEqual(scriptStep(script, 2), script[0], 'le script tourne en boucle');
  // Variantes de phase : couloirs, bras, quadrillage serré.
  const lanes = n => { const s = {}; PATTERNS.rain.setup({ W: 1200, eye: { cx: 600, cy: 160, scale: 120 }, mods: { lanes: n }, alt: false }, s); return s.lanes.length; };
  assert.deepEqual([lanes(4), lanes(5)], [4, 5]);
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
  const { createRun } = await mod('procgen');
  const r = createRun(7), p1 = r.next(), p2 = r.next();
  assert.equal(p1.cfg.move.teleportFrom, Infinity, 'phase 1 : il dérive seulement');
  assert.ok(p2.cfg.move.teleportFrom < 1, 'ensuite : téléportations sur les longs trajets');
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
  const { SHIELDS, INFINITE } = await mod('bossConfig');
  assert.equal(SHIELDS.max, 1, 'un seul bouclier à la fois, et rares');
  assert.ok(SHIELDS.everyMs[0] >= 30000);
  assert.ok(INFINITE.maxBullets[1] < 100, 'plafond de projectiles');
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
  const { PATTERNS, ENEMY_GLYPHS, GLYPHS } = await mod('patterns');
  const seen = new Set();
  const api = {
    W: 1200, H: 800, eye: { cx: 600, cy: 160, scale: 120 }, player: { x: 300, y: 700 }, mul: 1, density: 1, mods: { lanes: 5, arms: 4, gridFinal: true }, alt: false, side: 1,
    bounds: { x0: 140, x1: 1060, y0: 120, y1: 330 }, pupil: () => ({ x: 600, y: 170 }), irisPoint: k => ({ x: 600 + k * 30, y: 175 }),
    bullet: (x, y, vx, vy, ch) => seen.add(ch), laser() {}, wall() {}, minis() {}, sweep() {}, grid() {}, zone: { top: 420, bottom: 760 },
  };
  for (const name of Object.keys(PATTERNS)) {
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
  // CO-108 : coup reçu = vignette rouge seulement ; toucher l’œil = petite réaction de l’œil, sans vignette ni secousse.
  const hurtFn = game.match(/function hurt\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(hurtFn, /hurtFlash = HURT_MS;/, 'vignette rouge quand on est touché');
  assert.doesNotMatch(hurtFn, /hitStop\(|kick\(|aberr\(|blast\(|shake =/, 'pas d’autre animation quand on est touché');
  assert.match(game, /const edge = easeOut\(hurtFlash \/ HURT_MS\);/, 'la vignette ne vient que des coups reçus');
  assert.doesNotMatch(game, /beatEnv/, 'plus de bords qui battent en dernière vie');
  const dmgFn = game.match(/function damage\([\s\S]*?\n  \}/)[0];
  assert.doesNotMatch(dmgFn, /hurtFlash/, 'toucher l’œil ne fait pas de vignette');
  assert.match(dmgFn, /if \(!fromShot\) kick\(0\.3\)/, 'les tirs ne secouent pas l’écran');
  assert.match(game, /ctl\.flash = flashT > 0 \? 0\.35 : 0/, 'éclat discret de l’œil');
  assert.match(game, /if \(stopT > 0 && !paused\)/);
  assert.match(game, /haloSprite\(\)/, 'halo sombre qui atténue la pluie autour des balles');
  assert.match(game, /destination-out/, 'rémanence du phosphore en mode CRT');
  assert.match(eye, /uniform float uFlash;uniform vec3 uShock;/);
  assert.match(css, /\.voice-overlay\.boss-crt::after/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.voice-overlay\.boss-crt::after\{display:none\}/);
});

test('elite: grid pattern builds a grid alone on screen, with free cells, tighter for elites', async () => {
  const { PATTERNS, GRID_WAVES, GRID_WAVES_FINAL } = await mod('patterns');
  assert.ok(PATTERNS.grid.solo, 'quadrillage seul à l’écran');
  const lines = waves => Math.max(...waves.map(w => w.length));
  assert.ok(lines(GRID_WAVES_FINAL) > lines(GRID_WAVES), 'élite : quadrillage plus serré');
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
  assert.match(game, /ctl\.fire = cur\.look\.fire \* easeOut\(span\(k, 3000, 4000\)\)/, 'l’élite revient directement en feu');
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
  assert.match(game, /crt = !!vis\.crt && !reducedMotion;/, 'CRT actif par défaut (réglable, CO-109)');
  assert.doesNotMatch(game, /COMBO x\$\{/, 'plus de combo affiché sur le vaisseau');
  assert.match(game, /ny = clamp\(player\.y \+ my, topH \+ 18,/, 'vol libre jusqu’à l’en-tête');
  assert.doesNotMatch(game, /zone de vol/);
  assert.ok(BOSS.scale >= 0.7, 'œil plus grand');
  assert.match(css, /\.boss-top\{position:absolute/);
});

// CO-106 : jeu infini, phases générées.
test('procgen: same seed, same run; different seeds, different runs', async () => {
  const { createRun, rng, seedLabel } = await mod('procgen');
  const take = (seed, n) => { const r = createRun(seed); return Array.from({ length: n }, () => r.next()); };
  assert.deepEqual(take(42, 25), take(42, 25), 'graine identique → mêmes phases');
  assert.notDeepEqual(take(42, 5).map(p => p.script), take(43, 5).map(p => p.script));
  const r = rng(1); for (let i = 0; i < 1000; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }
  assert.equal(seedLabel(255), '000000FF');
});

test('procgen (CO-108): 100 phases stay fair — cycles of 3, picks from the library, grid alone, no double beam, caps', async () => {
  const { createRun, maxTier, difficulty, hpFor, BEAMS, fakeEndAfter } = await mod('procgen');
  const { PATTERNS } = await mod('patterns');
  const { INFINITE, PALETTES } = await mod('bossConfig');
  const seen = new Set(), auras = new Set(), entries = new Set();
  let rares = 0, duos = 0;
  for (const seed of [1, 2, 3, 0xdeadbeef, 123456789, 77, 4242]) {
    const r = createRun(seed);
    let prev = null, prevElite = null;
    for (let n = 1; n <= 100; n++) {
      const p = r.next();
      assert.equal(p.n, n);
      assert.equal(p.elite, n % 3 === 0, 'cycle de trois : deux yeux puis un élite');
      assert.ok(p.hp > 0 && p.hp <= hpFor(100, true, true));
      const c = p.cfg;
      assert.ok(c.speed >= 1 && c.speed <= INFINITE.speed[1] + 1e-9, 'vitesse plafonnée');
      assert.ok(c.maxBullets <= INFINITE.maxBullets[1] && c.maxBullets < 100, 'plafond de balles');
      assert.ok(c.pause >= INFINITE.pause[1] && c.tele >= INFINITE.tele[1] - 1e-9, 'toujours une respiration et une annonce lisible');
      // Les attaques de l’œil : 3 (5 pour un élite), distinctes, du bon niveau, au moins une à balles.
      assert.equal(p.picks.length, p.elite ? INFINITE.elitePicks : INFINITE.picks);
      assert.equal(new Set(p.picks).size, p.picks.length);
      for (const a of p.picks) { assert.ok(PATTERNS[a], a); assert.ok(PATTERNS[a].tier <= maxTier(n, p.elite), `${a} trop dur en phase ${n}`); seen.add(a); }
      assert.ok(p.picks.filter(a => PATTERNS[a].alone).length <= (p.elite ? 2 : 1), 'peu d’attaques qui occupent l’écran seules');
      assert.ok(p.picks.some(a => !PATTERNS[a].beam && !PATTERNS[a].lines && !PATTERNS[a].alone), 'au moins une attaque à balles');
      assert.ok(p.script.length >= Math.max(p.picks.length, INFINITE.steps[0]));
      assert.deepEqual(new Set(p.script.map(st => st.do[0])), new Set(p.picks), 'le script joue toutes les attaques de l’œil, et seulement elles');
      for (let i = 0; i < p.script.length; i++) {
        const st = p.script[i];
        assert.ok(['left', 'right', 'center', 'player'].includes(st.at));
        assert.ok(st.do.length >= 1 && st.do.length <= 2, 'deux attaques simultanées au plus');
        for (const a of st.do) assert.ok(p.picks.includes(a), `${a} : une attaque de cet œil`);
        if (st.do.some(a => PATTERNS[a].alone)) assert.equal(st.do.length, 1, 'quadrillage, mini-yeux et murs toujours seuls');
        if (st.do.length === 2) assert.ok(PATTERNS[st.do[1]].light && st.do[0] !== st.do[1], 'la seconde attaque est légère');
        assert.ok(st.do.filter(a => BEAMS.includes(a) || PATTERNS[a].lines).length <= 1, 'jamais deux rayons ensemble');
        if (i) assert.notEqual(st.do[0], p.script[i - 1].do[0], 'pas deux fois la même attaque d’affilée');
      }
      assert.ok(p.script.filter(st => st.do[0] === 'grid').length <= 1, 'un seul quadrillage par script');
      // L’œil : premier cycle fixe, puis couleurs au hasard.
      if (n === 1) assert.deepEqual([p.look.color, p.look.tint, p.look.duo], ['green', 0, 0], 'phase 1 : l’œil vert');
      if (n === 1) assert.ok(p.picks.every(a => PATTERNS[a].tier === 1), 'phase 1 : attaques simples');
      if (n === 2) assert.deepEqual([p.look.color, p.look.tint, p.look.duo, p.look.red > 0, p.look.color2], ['green', 0, 0, true, 'red'], 'phase 2 : vert piqué de rouge, comme au déclenchement');
      if (n === 2 || n === 3) assert.equal(p.entry, 'roar', 'premier cycle : il s’énerve sur place');
      if (n === 3) assert.deepEqual([p.look.color, p.look.tint, p.look.aura, p.look.fire, p.look.pulse > 0, p.ultra], ['red', 1, null, 0, true, false], 'phase 3 : l’élite juste rouge, qui bat de colère (pas de flammes)');
      assert.ok(PALETTES[p.look.color]); if (p.look.duo) { duos++; assert.ok(PALETTES[p.look.color2] && p.look.color2 !== p.look.color); }
      if (prev && n > 2) assert.notEqual(p.look.color, prev.look.color, 'chaque œil change de couleur');
      if (p.elite && n > 3) {
        assert.ok(INFINITE.auras.includes(p.look.aura) && p.look.fire > 0 && p.mods.gridFinal, 'élite : un design (flammes, orage, couronne)');
        if (prevElite && !p.ultra) assert.notEqual(p.look.aura, prevElite.look.aura, 'deux élites de suite n’ont pas le même design');
        auras.add(`${p.look.aura}:${p.look.color}`);
        if (p.ultra) { rares++; assert.ok(n >= INFINITE.elite.rareFrom && p.look.rainbow === 1 && p.look.color === 'rainbow'); }
        prevElite = p;
      } else if (!p.elite) assert.ok(!p.look.aura && !p.ultra && p.look.fire === 0);
      // Arrivée : fausse fin après le premier et le deuxième élite seulement ; sinon une des transitions.
      if (n > 1) { assert.equal(p.entry === 'fakeEnd', fakeEndAfter(n - 1), `phase ${n} : ${p.entry}`); entries.add(p.entry); }
      if (p.entry === 'rebirth') assert.ok(p.elite, 'la fausse mort annonce un élite');
      if (prev && !p.elite && !prev.elite) assert.ok(p.hp >= prev.hp && p.d >= prev.d, 'jamais plus facile');
      prev = p;
    }
  }
  assert.deepEqual([3, 6].map(fakeEndAfter), [true, true]);
  assert.deepEqual([1, 2, 4, 8, 9, 12, 16].map(fakeEndAfter), [false, false, false, false, false, false, false]);
  assert.ok(seen.size >= 45, `la bibliothèque sert presque entière (${seen.size}/50)`);
  assert.ok(new Set([...auras].map(a => a.split(':')[0])).size === 3 && auras.size >= 12, 'trois designs, déclinés en plusieurs couleurs');
  assert.ok(rares >= 2 && rares <= 40, `œil rare : rare (${rares})`); assert.ok(duos > 20, 'des yeux bicolores');
  for (const e of [...INFINITE.entries, 'roar', 'rebirth', 'fakeEnd']) assert.ok(entries.has(e), `transition ${e}`);
  assert.equal(difficulty(1), 0);
  assert.ok(difficulty(10) > 0.5 && difficulty(100) <= 1);
  assert.ok(maxTier(1) === 1 && maxTier(3, true) === 2 && maxTier(7) === 3, 'attaques plus dures au fil des cycles');
  assert.equal(hpFor(1), INFINITE.hp);
});

test('records: best score kept in localStorage.bossEyeBest, replaced only when beaten', async () => {
  const { best, saveBest } = await mod('trigger');
  const store = new Map(); const ls = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  assert.deepEqual(best(ls), { score: 0, phase: 0 });
  assert.deepEqual(saveBest({ score: 5000, phase: 4 }, ls), { best: { score: 5000, phase: 4 }, record: true });
  assert.equal(saveBest({ score: 4000, phase: 6 }, ls).record, false);
  assert.deepEqual(best(ls), { score: 5000, phase: 4 });
  store.set('bossEyeBest', '{oops'); assert.deepEqual(best(ls), { score: 0, phase: 0 }, 'valeur abîmée : on repart de zéro');
});

test('infinite integration: game uses generated phases, eye tint per phase, transition hook', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css');
  assert.match(game, /createRun\(newSeed\(\)\)/, 'graine aléatoire à chaque partie');
  assert.match(game, /scriptStep\(cur\.script, scriptI\+\+\)/);
  assert.match(game, /function shift\(dt\)/, 'transition entre phases : point d’accroche');
  assert.match(game, /function enterPhase\(p\)/);
  assert.doesNotMatch(game, /PHASES\[|phaseNow\(\)|'phase[123]'/, 'plus de phases écrites à la main');
  assert.match(eye, /uniform vec3 uRedC;/, 'teinte de l’œil configurable');
  assert.match(eye, /ctl\?\.tintColor \|\| RED/);
  assert.match(css, /\.bt-hp\{background:var\(--bt-c\)/, 'barre de vie à la couleur de l’œil');
});

test('rare eye and fake end (CO-105 → CO-108): multicolour elite worth more, fake end screen, the wall tears again', async () => {
  const { canGo, afterHit, bossLabel } = await mod('rules');
  const { BOSS, INFINITE } = await mod('bossConfig');
  for (const [a, b] of [['fight', 'ascend'], ['ascend', 'fight'], ['ascend', 'outro']]) assert.ok(canGo(a, b), `${a} → ${b}`);
  assert.ok(!canGo('ascend', 'defeat') && !canGo('shift', 'ascend'), 'la séquence ne se saute pas');
  assert.equal(afterHit('fight', 0, { entry: 'fakeEnd' }), 'ascend');
  assert.equal(bossLabel({ n: 21, name: 'NYX.0a', elite: true, ultra: true }), '#21 NYX.0a // RARE');
  assert.ok(BOSS.ultraHp > 1 && BOSS.ultraScale > INFINITE.elite.scale && BOSS.ascendMs > 0 && BOSS.fakeEndMs >= 2500);
  assert.ok(INFINITE.bonus.rareMul > INFINITE.bonus.eliteMul, 'l’œil rare rapporte plus');
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css');
  assert.match(game, /function drawFakeEnd\(\)/, 'écran de fin factice');
  assert.match(game, /merci d’avoir joué ♥/); assert.match(game, /retour au terminal dans/);
  assert.match(game, /put\('fakeEnd', state === 'ascend' && st < BOSS\.fakeEndMs \+ 1500, v => \{ top\.style\.visibility = hud\.style\.visibility/, 'en-tête et bandeau disparaissent pendant la fausse fin');
  assert.match(game, /ctl\.reveal = easeInOut\(span\(k, 900, 2700\)\)/, 'le mur se redéchire');
  assert.match(game, /ctl\.rainbow = look\.rainbow \|\| 0/, 'iris et design multicolores pendant l’œil rare');
  assert.match(game, /pal\.cycle \? RAINBOW/, 'tirs arc-en-ciel');
  assert.match(game, /Object\.assign\(pal, \{ cycle: false \}/, 'les tirs ne restent pas arc-en-ciel après l’œil rare');
  assert.match(game, /if \(shiftFrom\?\.ultra\) launchFireworks\(\)/, 'feu d’artifice multicolore');
  assert.match(game, /if \(from\?\.ultra && next !== 'shift'\) launchFireworks\(\)/, 'quelle que soit la transition');
  assert.match(game, /function updateFireworks\(\)/);
  assert.match(eye, /uniform float uRainbow;/);
  assert.match(eye, /const reveal = ctl\?\.reveal != null/);
  assert.match(css, /\.bt-boss\.is-ultra \.bt-hp\{background:linear-gradient/);
});

test('CO-108: transitions, elite designs in the shader, two-tone eyes, mobile HP and pads on the right', async () => {
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css');
  const { INFINITE } = await mod('bossConfig');
  assert.deepEqual(INFINITE.entries.slice().sort(), ['bottom', 'crack', 'left', 'right', 'tear', 'top']);
  assert.match(game, /const DASH = \{ left: \[-1, 0\], right: \[1, 0\], top: \[0, -1\], bottom: \[0, 1\] \}/, 'arrivée en trombe depuis un bord');
  assert.match(game, /ctl\.reveal = easeInOut\(span\(e, 100, 1300\)\)/, 'le fond se déchire sur le nouvel œil');
  assert.match(game, /skipPhase\('entry'\)/, 'debug : faire défiler les transitions');
  assert.match(game, /function roar\(dt\)/, 'transition scriptée : rugissement');
  assert.match(game, /for \(let i = 0; i < 1 \+ 2 \* R; i\+\+\) if \(crossed\(k, dt, cry \+ i \* 230\)\) shockwave/, 'ondes de choc en anneaux, plus nombreuses la seconde fois');
  assert.match(game, /shocks\.push/, 'plusieurs anneaux à la fois');
  assert.match(game, /function cells\(str, x, y, color\)/, 'panneaux alignés sur la grille');
  assert.match(game, /const draw = \(t\) => align === 'left' \? cells/);
  // Cadres de fin de partie et de fausse fin : toutes les lignes ont la même largeur (36 caractères).
  const ctx = { fakeEnd: { n: 12, ms: 83000, score: 525680 }, cur: { n: 6 }, stats: { ms: 180000, crits: 310, kills: 0, score: 525680 }, rec: '★ NOUVEAU', count: 'ERR', accuracy: 0.53, mmss: () => '03:00', seedLabel: () => '7433D912', run: {} };
  const rows = [...game.matchAll(/^\s+([`'][┌└│].*[`']),$/gm)].map(m => new Function(...Object.keys(ctx), `return ${m[1]}`)(...Object.values(ctx)));
  assert.ok(rows.length >= 20);
  for (const r of rows) assert.equal([...r].length, 36, `ligne de cadre : ${r}`);
  assert.match(eye, /uniform float uAura;uniform vec3 uAuraC;uniform float uAuraT;uniform vec3 uRedC2;uniform float uDuo;/);
  assert.match(eye, /if\(uAura<\.5\)\{[\s\S]*\}else if\(uAura<1\.5\)\{[\s\S]*\}else\{/, 'flammes, orage, couronne');
  assert.match(game, /aura: AURAS\[look\.aura\] \|\| 0, auraColor: look\.auraRgb/);
  assert.match(game, /b\.c2 \? bcol2 : bcol/, 'œil bicolore : une balle sur deux à la couleur de l’iris');
  assert.ok(INFINITE.touchHp < 1 && INFINITE.touchHp >= 0.6, 'mobile : un peu moins de PV');
  assert.match(game, /const hp = coarse \? .*INFINITE\.touchHp/);
  assert.match(css, /\.boss-pads\{position:absolute;z-index:3;right:calc\(14px/, 'boutons regroupés à droite');
  assert.doesNotMatch(css, /\.boss-pads\{[^}]*left:0/, 'plus de bouton à gauche');
  for (const b of ['missile', 'dash', 'super']) assert.match(css, new RegExp(`\\.boss-pads \\[data-p=${b}\\]\\{right:`), `${b} à droite`);
});

test('difficulty (CO-105): every knob ramps steadily from one phase to the next, then levels off', async () => {
  const { createRun } = await mod('procgen');
  const { INFINITE } = await mod('bossConfig');
  const r = createRun(5), ph = [];
  for (let n = 1; n <= 30; n++) { const p = r.next(); if (!p.elite) ph.push(p.cfg); }
  const rate = p => p.speed * p.density;   // tirs par seconde, relatif
  for (let i = 1; i < ph.length; i++) {
    const [a, b] = [ph[i - 1], ph[i]];
    assert.ok(b.speed >= a.speed && b.tele <= a.tele && b.pause <= a.pause && b.maxBullets >= a.maxBullets && rate(b) >= rate(a) - 2e-3, `${i} → ${i + 1} jamais plus facile (à l’arrondi près)`);
    assert.ok(b.speed - a.speed <= 0.12 && a.pause - b.pause <= 220 && rate(b) / rate(a) < 1.1, `${i} → ${i + 1} : pas de marche brutale`);
  }
  assert.deepEqual([ph[0].pause, ph[0].maxBullets], [INFINITE.pause[0], INFINITE.maxBullets[0]], 'phase 1 : réglages de CO-105');
  assert.ok(ph.every(p => p.maxBullets < 100));
});

// CO-109 : mode édition — réglages de l’apparence (look.js), panneau (editor.js), branchement dans le jeu.
test('look: defaults reproduce the original render and survive a round trip', async () => {
  const { defaults, normalize, diff, cssVars, LOOK_PARAMS, PRESETS, loadLook, saveLook, LOOK_KEY } = await mod('look');
  const d = defaults();
  assert.ok(LOOK_PARAMS.length >= 25, 'beaucoup de curseurs');
  for (const p of LOOK_PARAMS) assert.ok(p.def >= p.min && p.def <= p.max, p.key + ' : défaut dans les bornes');
  assert.equal(new Set(LOOK_PARAMS.map(p => p.key)).size, LOOK_PARAMS.length, 'clés uniques');
  assert.deepEqual(diff(d), {}, 'rien à garder par défaut');
  const v = cssVars(d, { crt: true });
  assert.equal(v['--bl-eye'], 'contrast(1.12) brightness(1.08) saturate(1.1) hue-rotate(0deg) invert(0)', 'filtre CRT d’origine sur l’œil');
  assert.equal(v['--bl-scan'], '0.28'); assert.equal(v['--bl-gap'], '3px'); assert.equal(v['--bl-line'], '1px');
  assert.equal(v['--bl-curve'], '3.5% / 5%'); assert.equal(v['--bl-vig'], '0.6');
  assert.match(cssVars(d, { crt: false })['--bl-eye'], /^contrast\(1\) brightness\(1\) saturate\(1\)/);
  // Bornes, pas, clés inconnues.
  const n = normalize({ glow: 99, blur: -3, scanGap: 4.4, crt: false, nope: 3, hue: 'x' });
  assert.equal(n.glow, 5); assert.equal(n.blur, 0); assert.equal(n.scanGap, 4); assert.equal(n.crt, 0); assert.equal(n.hue, 0); assert.ok(!('nope' in n));
  for (const [name, p] of Object.entries(PRESETS)) assert.deepEqual(normalize(p), { ...d, ...p }, 'préréglage ' + name + ' dans les bornes');
  // Stockage : seules les différences, et rien du tout au retour à l’origine.
  const mem = new Map(), store = { getItem: k => mem.get(k) ?? null, setItem: (k, x) => mem.set(k, x), removeItem: k => mem.delete(k) };
  saveLook({ ...d, glow: 2, rgb: 1.5 }, store);
  assert.deepEqual(JSON.parse(mem.get(LOOK_KEY)), { glow: 2, rgb: 1.5 });
  assert.equal(loadLook(store).glow, 2);
  saveLook(d, store); assert.equal(mem.has(LOOK_KEY), false);
  store.setItem(LOOK_KEY, '{oops'); assert.deepEqual(loadLook(store), d, 'stockage abîmé : rendu d’origine');
});

test('look: the game, the eye shader and the CSS read the settings live', () => {
  const game = read('public/easter-egg/boss-eye/game.js'), eye = read('public/voice/eye.js'), css = read('public/voice.css'), voice = read('public/voice/voice.js');
  const editor = read('public/easter-egg/boss-eye/editor.js');
  assert.match(game, /eye\.look = vis;/, 'réglages passés au shader');
  assert.match(eye, /uniform vec3 uLook;/); assert.match(eye, /gl\.uniform3f\(u\.uLook, L \? L\.halo : 1, L \? L\.rainLum : 1, L \? L\.eyeLum : 1\)/);
  assert.match(eye, /if \(!ctl\) this\.look = null;/, 'l’œil retrouve son rendu en quittant le jeu');
  assert.match(game, /acc \+= dt \* scale \* vis\.speed;/, 'vitesse du jeu');
  assert.match(game, /5 \* shake \* vis\.shake/, 'secousses');
  assert.match(game, /rgba\(0,0,0,\$\{\(1 - vis\.persist\)/, 'rémanence');
  assert.doesNotMatch(game, /g\.shadowBlur = [1-9]\d*;/, 'toutes les lueurs suivent le curseur');
  assert.match(game, /data-m="look">\[V\] apparence/, 'bouton dans la pause');
  assert.match(game, /if \(edit\) openEditor\(\);/);
  assert.match(game, /root\.style\.removeProperty\(k\)/, 'variables retirées à la sortie');
  assert.match(voice, /'\.\/boss edit'/, 'commande ./boss edit');
  assert.match(css, /var\(--bl-scan,\.28\)/); assert.match(css, /\.boss-look\{/);
  for (const id of ['card', 'freeze', 'hit', 'boom', 'glitch', 'salvo', 'elite']) assert.match(game, new RegExp(`id: '${id}'`), 'outil d’écran test ' + id);
  assert.match(editor, /dblclick/, 'double-clic : valeur d’origine');
});
