// CO-112 : « CORPS.FLOTTANTS » — arcade cachée de la vue vocale (« ./flottants »). Asteroids dans un globe oculaire :
// l’arène est un disque (anneau de glyphes) centré sur le grand œil ; sortir par un bord fait revenir au point opposé.
// La pupille est un trou noir : elle attire le vaisseau, les tirs, les corps et les bonus — la toucher tue, y pousser un
// corps rapporte (« avalé »). Les corps flottants se divisent (gros → moyens → petits) ; chasseurs et filaments tireurs
// arrivent avec les vagues. Hyperespace = clignement : l’œil se ferme, noir 0,3 s, téléportation au hasard (risquée).
// Score : taille du corps × multiplicateur de précision (série de tirs au but ; une balle perdue la divise par deux).
import { launchArcadeGame, COLORS, createPool, clamp, approach } from '../arcade/kit.js';
import { FLOAT, gravity, wrapDisc, splitVel, waveSpec, shooterDelay, streakAfter, multFor, bodyPoints, swallowPoints, waveBonus, livesEarned, pickDrop, hyperSpot, edgeSpawn, inCone, turnToward, circleHit } from './rules.js';

const SHIPS = { 'flèche': ['➤', 0], delta: ['▲', Math.PI / 2], chevron: ['≻', 0], iris: ['◉', 0] };
const BODIES = { glyphes: { core: '°', bits: '~*°' }, bulles: { core: '◯', bits: 'o○°' }, filaments: { core: '∿', bits: '~∿≈' } };
const SHOTS = { point: '•', tiret: '—', 'étoile': '*', larme: '°' };
const RINGS = { cils: '|', points: '·', runes: 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾ', double: '○' };
const DROPS = { tear: ['◊', '#9be9ff', 'LARME · BOUCLIER'], triple: ['⋔', '#ffd23f', 'TIR TRIPLE'], slow: ['◷', '#d2b5ff', 'RALENTI'] };
const BLINK = { close: 120, black: FLOAT.hyper.blackMs, open: 150 };
const HYPER_MS = BLINK.close + BLINK.black + BLINK.open;

export const FLOATERS_DEF = {
  id: 'floaters', title: 'CORPS.FLOTTANTS', tag: 'floaters', palette: 'teal', lives: FLOAT.lives,
  intro: '[ WARN ] corps étrangers dans le vitré — la pupille aspire tout',
  controls: [['← →  Q D', 'rotation'], ['↑  Z', 'poussée'], ['Espace / clic', 'tir'], ['Maj  S', 'clignement (hyperespace)'], ['pupille', 'trou noir : y pousser un corps rapporte'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['glisser', 'orienter (loin : pousser)'], ['tir', 'automatique dans l’axe'], ['◉ cligne', 'hyperespace'], ['pupille', 'trou noir']],
  keys: { ArrowLeft: 'left', KeyA: 'left', KeyQ: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', KeyZ: 'up', Space: 'fire' },
  pads: [{ id: 'hyper', label: '◉ cligne', title: 'Clignement : hyperespace' }],
  custom: [
    { key: 'ship', group: 'perso', label: 'vaisseau', type: 'select', options: Object.keys(SHIPS), def: 'flèche' },
    { key: 'bodies', group: 'perso', label: 'corps flottants', type: 'select', options: Object.keys(BODIES), def: 'glyphes' },
    { key: 'shots', group: 'perso', label: 'tirs', type: 'select', options: Object.keys(SHOTS), def: 'point' },
    { key: 'ring', group: 'perso', label: 'anneau', type: 'select', options: Object.keys(RINGS), def: 'cils' },
  ],
  presets: { 'nébuleuse': { accent: 'violet', glow: 1.7, persist: 0.6, bodies: 'bulles', ring: 'runes', shots: 'étoile' } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  const C = { x: 0, y: 0, R: 200, K: 1 };
  const ship = { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, a: -Math.PI / 2, alive: true, dead: 0, safe: 0, shield: false, triple: 0, cool: 0, thrust: 0 };
  const bodies = createPool(90, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, size: 3, r: 20, kind: 'drift', rot: 0, spin: 0, seed: 0, fireT: 0, hitT: 0, push: 0, art: [] }));
  const shots = createPool(60, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, life: 0, enemy: false }));
  const drops = createPool(8, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, kind: 'tear', life: 0 }));
  const flashes = [];   // éclats de l’anneau (sortie / retour d’un bord) : { a, t }
  const joy = { on: false, ox: 0, oy: 0, x: 0, y: 0 };
  let wave = 1, phase = 'wave', phaseT = 0, streak = 0, slow = 0, hyperT = -1, hyperCool = 0, gulp = 0, mock = 0, hurt = 0, mouseFire = false, mass = 1;
  let gaze = [0, 0];
  const stats = { shots: 0, hits: 0, killed: 0, swallowed: 0, blinks: 0, bestMult: 1 };

  function layout() {
    C.x = area.cx; C.y = area.cy;
    C.R = Math.max(110, Math.min(area.w, area.h) / 2 - api.CH * 1.6);
    C.K = clamp(C.R / 300, 0.6, 1.3);
  }
  const pupil = () => { const p = api.eye.pupilDisc?.(); return p && Number.isFinite(p.x) ? { x: p.x, y: p.y, r: Math.max(8, p.r) } : { x: C.x, y: C.y, r: C.R * 0.08 }; };
  const mult = () => multFor(streak);
  const weight = b => b.size === 3 ? 7 : b.size === 2 ? 3 : 1;

  function reset() {
    bodies.clear(); shots.clear(); drops.clear(); flashes.length = 0;
    wave = 1; streak = 0; slow = 0; hyperT = -1; hyperCool = 0; gulp = 0; mock = 0; hurt = 0;
    Object.assign(stats, { shots: 0, hits: 0, killed: 0, swallowed: 0, blinks: 0, bestMult: 1 });
    layout(); spawnShip(); ship.shield = false; ship.triple = 0; startWave();
  }
  function spawnShip() {
    Object.assign(ship, { x: C.x, y: C.y + C.R * 0.62, vx: 0, vy: 0, a: -Math.PI / 2, alive: true, dead: 0, safe: FLOAT.ship.safeMs, cool: 0, thrust: 0 });
    ship.px = ship.x; ship.py = ship.y;
  }
  function startWave() {
    const spec = waveSpec(wave);
    phase = 'wave'; phaseT = 0;
    const add = (size, kind) => {
      const p = edgeSpawn(C.x, C.y, C.R, ship.x, ship.y, api.rand), dir = p.a + Math.PI + (api.rand() < 0.5 ? -1 : 1) * (0.5 + 0.5 * api.rand());
      const sp = api.between(FLOAT.body.speed[size]) * spec.speed * C.K;
      spawnBody(size, kind, p.x, p.y, Math.cos(dir) * sp, Math.sin(dir) * sp);
    };
    for (let i = 0; i < spec.big; i++) add(3, 'drift');
    for (let i = 0; i < spec.shooters; i++) add(2, 'shooter');
    for (let i = 0; i < spec.hunters; i++) add(1, 'hunter');
    mass = bodies.items.reduce((a, b) => a + (b.on ? weight(b) : 0), 0) || 1;
    ctl.irr = clamp((wave - 1) * 0.1);
    sfx.drone(Math.min(3, 1 + Math.floor((wave - 1) / 3))); sfx.play('warn');
    api.log(`[ INFO ] vague ${wave} — ${spec.big} gros corps${spec.hunters ? ` · ${spec.hunters} chasseurs` : ''}${spec.shooters ? ` · ${spec.shooters} filaments tireurs` : ''}`, wave > 1 ? 'vx-warn' : '');
  }
  function spawnBody(size, kind, x, y, vx, vy) {
    return bodies.spawn(b => {
      Object.assign(b, { x, y, px: x, py: y, vx, vy, size, kind, r: FLOAT.body.r[size] * (kind === 'hunter' ? 1.2 : 1), rot: Math.random() * 6.3, spin: (Math.random() - 0.5) * 1.4, seed: Math.random() * 100, fireT: shooterDelay(wave) * (0.5 + api.rand()), hitT: 0, push: 0 });
      const n = [0, 4, 7, 11][size]; b.art.length = 0;
      for (let i = 1; i < n; i++) { const a = i / (n - 1) * Math.PI * 2 + Math.random() * 0.6, r = 0.5 + Math.random() * 0.5; b.art.push(Math.cos(a) * r, Math.sin(a) * r); }
    });
  }

  // ——— Score ———
  function addScore(pts, x, y, text, color) {
    const before = api.score; api.score += pts;
    api.float(x, y, text, color);
    for (let i = livesEarned(before, api.score); i > 0; i--) { api.lives += 1; api.float(ship.x, ship.y - 30, 'VIE +1', COLORS.white, true); sfx.play('heart'); api.log('[ OK ] vie bonus', 'vx-ok'); }
  }
  function shotResult(hit) {
    const was = mult(); streak = streakAfter(streak, hit);
    if (hit) { stats.hits++; stats.bestMult = Math.max(stats.bestMult, mult()); if (mult() > was) { api.float(ship.x, ship.y - 24, `PRÉCISION ×${mult()}`, '#ffd23f'); sfx.play('ding', 0.8 + mult() * 0.1); } }
    else if (mult() < was) { api.float(ship.x, ship.y - 24, `×${mult()}`, COLORS.redHi); sfx.play('graze', 0.6); }
  }

  // ——— Corps ———
  function breakBody(b, by = 'shot') {
    b.on = false; stats.killed++;
    const m = mult(), pts = bodyPoints(b.size, m), col = b.kind === 'hunter' ? COLORS.redHi : pal.hi;
    addScore(pts, b.x, b.y - b.r - 6, m > 1 ? `+${pts} ×${m}` : `+${pts}`, m >= 4 ? COLORS.white : col);
    api.burstN(6 + b.size * 5, b.x, b.y, (BODIES[vis.bodies] || BODIES.glyphes).bits, i => i % 3 ? pal.hi : COLORS.white, 90 + b.size * 30, 650, 0);
    if (b.size === 3) { api.blast(b.x, b.y, pal.c, 12, 150, 300); api.kick(0.35); }
    sfx.play(b.size === 1 ? 'kill' : 'hit', 0.7 + (3 - b.size) * 0.3);
    if (b.size > 1) for (const v of splitVel(b.vx, b.vy, api.rand)) spawnBody(b.size - 1, 'drift', b.x + v.vx * 0.04, b.y + v.vy * 0.04, v.vx, v.vy).push = FLOAT.body.pushMs;
    const kind = by === 'shot' && pickDrop(b.size, api.rand);
    if (kind) drops.spawn(d => Object.assign(d, { x: b.x, y: b.y, px: b.x, py: b.y, vx: b.vx * 0.3, vy: b.vy * 0.3, kind, life: FLOAT.drops.lifeMs }));
  }
  function swallow(b, p) {
    b.on = false; stats.swallowed++;
    const m = mult(), pts = swallowPoints(b.size, m);
    addScore(pts, p.x, p.y - p.r - 18, `AVALÉ +${pts}`, '#ffd23f');
    gulp = 1; api.shockwave(p.x, p.y); api.kick(0.25 + b.size * 0.1); sfx.play('absorb', 0.6 + b.size * 0.15); sfx.sweep(420, 60, 0.35);
    api.burstN(10, p.x, p.y, '·°', pal.dim, 60, 500, 0);
    if (b.size === 3) api.log('[ OK ] gros corps avalé par la pupille', 'vx-ok');
  }

  // ——— Vaisseau ———
  function fire() {
    if (!ship.alive || hyperT >= 0 || ship.cool > 0 || shots.items.filter(s => s.on && !s.enemy).length >= FLOAT.shot.max) return;
    ship.cool = FLOAT.shot.cooldownMs * (api.coarse ? 1.5 : 1);
    const angles = ship.triple > 0 ? [-FLOAT.shot.spread, 0, FLOAT.shot.spread] : [0], sp = FLOAT.shot.speed * C.K;
    for (const da of angles) {
      const a = ship.a + da, x = ship.x + Math.cos(a) * 12, y = ship.y + Math.sin(a) * 12;
      shots.spawn(s => Object.assign(s, { x, y, px: x, py: y, vx: Math.cos(a) * sp + ship.vx * 0.5, vy: Math.sin(a) * sp + ship.vy * 0.5, life: FLOAT.shot.lifeMs, enemy: false }));
      stats.shots++;
    }
    sfx.play('shoot', ship.triple > 0 ? 1.3 : 1.1);
  }
  function hyperspace() {
    if (!ship.alive || hyperT >= 0 || hyperCool > 0 || phase !== 'wave' && phase !== 'clear') return;
    hyperT = 0; stats.blinks++; sfx.play('teleport'); api.log('[ INFO ] clignement — hyperespace');
  }
  function kill(why) {
    if (!ship.alive || ship.safe > 0 || api.invincible) return;
    if (ship.shield && why !== 'pupil') { ship.shield = false; ship.safe = 900; sfx.play('shieldBreak'); api.burstN(14, ship.x, ship.y, '◊·', '#9be9ff', 160, 500, 0); api.float(ship.x, ship.y - 24, 'BOUCLIER BRISÉ', '#9be9ff'); return; }
    ship.alive = false; ship.dead = FLOAT.ship.respawnMs; ship.triple = 0; streak = 0; hurt = 1; mock = 1400;
    api.blast(ship.x, ship.y, COLORS.redHi, 20, 220, 420); api.burstN(16, ship.x, ship.y, (SHIPS[vis.ship] || SHIPS['flèche'])[0] + '*#', COLORS.white, 180, 800, 0);
    api.kick(1); api.flash(110); sfx.play('boom'); sfx.play('hurt');
    api.lives -= 1;
    if (api.lives <= 0) api.gameOver(why === 'pupil' ? '>> aspiré par la pupille. le globe t’a digéré.' : '>> vaisseau dissous dans le vitré.');
    else api.log(why === 'pupil' ? '[ DMG ] aspiré par la pupille' : why === 'shot' ? '[ DMG ] touché par un filament' : '[ DMG ] collision avec un corps', 'vx-warn');
  }
  function wrapFlash(x, y, nx, ny) { flashes.push({ a: Math.atan2(y - C.y, x - C.x), t: 500 }, { a: Math.atan2(ny - C.y, nx - C.x), t: 500 }); }
  // Déplacement + gravité + bord du disque, commun à tous les objets.
  function move(o, s, massK, p, k = 1) {
    const gr = gravity(o.x, o.y, p.x, p.y, C.R, massK);
    o.vx += gr.ax * s; o.vy += gr.ay * s;
    o.px = o.x; o.py = o.y; o.x += o.vx * s * k; o.y += o.vy * s * k;
    const w = wrapDisc(o.x, o.y, C.x, C.y, C.R);
    if (w) { o.x = o.px = w.x; o.y = o.py = w.y; return true; }
    return false;
  }

  // ——— Pas de logique ———
  function update(dt) {
    const s = dt / 1000, p = pupil(), sk = slow > 0 ? FLOAT.drops.slowK : 1, G = FLOAT.gravity;
    layout(); phaseT += dt;
    slow = Math.max(0, slow - dt); hyperCool = Math.max(0, hyperCool - dt); gulp = Math.max(0, gulp - dt / 700); mock = Math.max(0, mock - dt); hurt = Math.max(0, hurt - dt / 900);
    for (let i = flashes.length - 1; i >= 0; i--) if ((flashes[i].t -= dt) <= 0) flashes.splice(i, 1);
    // Clignement : fermeture, noir, téléportation au milieu du noir, réouverture.
    if (hyperT >= 0) {
      const was = hyperT; hyperT += dt;
      const mid = BLINK.close + BLINK.black / 2;
      if (was < mid && hyperT >= mid) { let q = hyperSpot(C.x, C.y, C.R, api.rand); if (Math.hypot(q.x - p.x, q.y - p.y) < C.R * 0.15) q = hyperSpot(C.x, C.y, C.R, api.rand); Object.assign(ship, { x: q.x, y: q.y, px: q.x, py: q.y, vx: ship.vx * 0.3, vy: ship.vy * 0.3 }); }
      if (hyperT >= HYPER_MS) { hyperT = -1; hyperCool = FLOAT.hyper.cooldownMs; api.burstN(10, ship.x, ship.y, '·*', pal.hi, 90, 400, 0); }
    }
    // Vaisseau.
    if (ship.alive && hyperT < 0) {
      const S = FLOAT.ship, kb = api.keys;
      ship.safe = Math.max(0, ship.safe - dt); ship.cool = Math.max(0, ship.cool - dt);
      ship.triple = Math.max(0, ship.triple - dt);
      let thrust = kb.up ? 1 : 0;
      if (kb.left) ship.a -= S.turn * s; if (kb.right) ship.a += S.turn * s;
      if (joy.on) {
        const dx = joy.x - joy.ox, dy = joy.y - joy.oy, m = Math.hypot(dx, dy);
        if (m > 14) ship.a = turnToward(ship.a, Math.atan2(dy, dx), S.turn * 1.4 * s);
        if (m > 34) thrust = Math.max(thrust, clamp((m - 34) / 40, 0.35, 1));
      }
      ship.thrust = thrust;
      if (thrust) {
        ship.vx += Math.cos(ship.a) * S.thrust * C.K * thrust * s; ship.vy += Math.sin(ship.a) * S.thrust * C.K * thrust * s;
        if (Math.random() < 0.7) { const b = ship.a + Math.PI + (Math.random() - 0.5) * 0.6; api.spark(ship.x + Math.cos(b) * 9, ship.y + Math.sin(b) * 9, Math.cos(b) * 140 + ship.vx * 0.4, Math.sin(b) * 140 + ship.vy * 0.4, 0, 380, '·', pal.hi, '#*+·.'); }
      }
      const drag = Math.exp(-S.drag * s); ship.vx *= drag; ship.vy *= drag;
      const v = Math.hypot(ship.vx, ship.vy), max = S.max * C.K; if (v > max) { ship.vx *= max / v; ship.vy *= max / v; }
      const ox = ship.x, oy = ship.y;
      if (move(ship, s, G.ship, p)) { wrapFlash(ox, oy, ship.x, ship.y); sfx.play('dash', 1.4); }
      if (kb.fire || mouseFire) fire();
      // Tactile : tir automatique quand un corps est dans l’axe.
      if (api.coarse && phase === 'wave' && bodies.items.some(b => b.on && inCone(ship.x, ship.y, ship.a, b.x, b.y, FLOAT.shot.speed * C.K * FLOAT.shot.lifeMs / 1000 * 0.85))) fire();
      if (Math.hypot(ship.x - p.x, ship.y - p.y) < p.r + 2) kill('pupil');
    } else if (!ship.alive && api.lives > 0) {
      ship.dead -= dt;
      const sx = C.x, sy = C.y + C.R * 0.62;
      if (ship.dead <= 0 && (ship.dead < -2500 || !bodies.items.some(b => b.on && Math.hypot(b.x - sx, b.y - sy) < b.r + 70))) { spawnShip(); api.burstN(12, ship.x, ship.y, '+·', pal.hi, 120, 500, 0); sfx.play('ready'); }
    }
    // Corps.
    const visible = ship.alive && hyperT < 0;
    bodies.each(b => {
      b.hitT = Math.max(0, b.hitT - dt); b.rot += b.spin * s;
      if (b.kind === 'hunter' && visible) {
        const dx = ship.x - b.x, dy = ship.y - b.y, d = Math.hypot(dx, dy) || 1, H = FLOAT.hunter;
        b.vx += dx / d * H.accel * C.K * s; b.vy += dy / d * H.accel * C.K * s;
        const v = Math.hypot(b.vx, b.vy), max = H.max * C.K * (1 + 0.04 * wave); if (v > max) { b.vx *= max / v; b.vy *= max / v; }
      }
      if (b.kind === 'shooter' && visible && (b.fireT -= dt * sk) <= 0) {
        b.fireT = shooterDelay(wave) * (0.8 + 0.4 * api.rand());
        const a = Math.atan2(ship.y - b.y, ship.x - b.x) + (api.rand() - 0.5) * 0.25, sp = FLOAT.shooter.speed * C.K;
        shots.spawn(o => Object.assign(o, { x: b.x, y: b.y, px: b.x, py: b.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 2200, enemy: true }));
        sfx.play('laser', 1.3); api.burstN(4, b.x, b.y, '*', '#ff8fe0', 60, 250, 0);
      }
      // Un corps qui dérive seul glisse sur l’horizon de la pupille ; seul un éclat projeté (division récente) y tombe.
      b.push = Math.max(0, b.push - dt);
      const dp = Math.hypot(b.x - p.x, b.y - p.y) || 1, edge = p.r * FLOAT.body.horizon + b.r;
      if (!b.push && dp < edge) { const k = (edge - dp) / edge * 900 * s; b.vx += (b.x - p.x) / dp * k; b.vy += (b.y - p.y) / dp * k; }
      move(b, s, b.push ? G.body * 3 : G.body, p, sk);
      if (b.push && Math.hypot(b.x - p.x, b.y - p.y) < p.r + b.r * 0.4) { swallow(b, p); return; }
      if (visible && circleHit(b.x, b.y, b.r * 0.85, ship.x, ship.y, FLOAT.ship.r)) { if (ship.safe <= 0 && !api.invincible) { const shielded = ship.shield; kill('body'); if (shielded || !ship.alive) breakBody(b, 'ram'); } }
    });
    // Tirs : courbés par la pupille ; un tir perdu (portée épuisée) casse la série, un tir avalé est neutre.
    shots.each(o => {
      o.life -= dt * (o.enemy ? sk : 1);
      move(o, s, o.enemy ? G.shot * 0.5 : G.shot, p, o.enemy ? sk : 1);
      if (Math.hypot(o.x - p.x, o.y - p.y) < p.r * 0.8) { o.on = false; api.spark(o.x, o.y, 0, 0, 0, 200, '·', pal.dim); return; }
      if (o.life <= 0) { o.on = false; if (!o.enemy) shotResult(false); return; }
      if (o.enemy) { if (visible && circleHit(o.x, o.y, 3, ship.x, ship.y, FLOAT.ship.r)) { o.on = false; kill('shot'); } return; }
      for (const b of bodies.items) if (b.on && circleHit(o.x, o.y, 3, b.x, b.y, b.r)) { o.on = false; shotResult(true); breakBody(b); return; }
    });
    // Bonus : ils tombent vers la pupille — à attraper avant qu’elle les avale.
    drops.each(d => {
      d.life -= dt; move(d, s, G.drop, p);
      if (d.life <= 0 || Math.hypot(d.x - p.x, d.y - p.y) < p.r) { d.on = false; api.burstN(5, d.x, d.y, '·', pal.dim, 40, 300, 0); return; }
      if (visible && circleHit(d.x, d.y, 10, ship.x, ship.y, FLOAT.ship.r + 4)) {
        d.on = false; const [ch, col, label] = DROPS[d.kind];
        if (d.kind === 'tear') ship.shield = true; else if (d.kind === 'triple') ship.triple = FLOAT.drops.ms.triple; else slow = FLOAT.drops.ms.slow;
        api.float(d.x, d.y - 20, label, col, true); api.burstN(10, d.x, d.y, ch, col, 120, 500, 0); sfx.play('pickup');
      }
    });
    // Fin de vague.
    if (phase === 'wave' && bodies.count() === 0) {
      phase = 'clear'; phaseT = 0;
      const bonus = waveBonus(wave, mult());
      addScore(bonus, C.x, C.y + C.R * 0.35, `VAGUE ${wave} · +${bonus}`, COLORS.white);
      sfx.play('win'); api.log(`[ OK ] vitré nettoyé — vague ${wave}, bonus ${bonus}`, 'vx-ok');
    } else if (phase === 'clear' && phaseT > 2400) { wave++; startWave(); }
    // L’œil : il suit le vaisseau, se dilate quand il avale, se moque quand tu meurs, se ferme au clignement.
    const tx = visible ? clamp((ship.x - C.x) / C.R * 0.7, -0.6, 0.6) : 0, ty = visible ? clamp(-(ship.y - C.y) / C.R * 0.7, -0.6, 0.6) : 0;
    gaze = [approach(gaze[0], tx, 4, dt), approach(gaze[1], ty, 4, dt)];
    ctl.gaze = gaze;
    ctl.pupil = clamp(0.3 + 0.015 * wave + 0.35 * gulp + (slow > 0 ? -0.1 : 0), 0.15, 0.9);
    ctl.openMul = hyperT < 0 ? 1 : hyperT < BLINK.close ? 1 - hyperT / BLINK.close : hyperT < BLINK.close + BLINK.black ? 0 : (hyperT - BLINK.close - BLINK.black) / BLINK.open;
    ctl.smile = mock > 0 ? 0.6 : 0; ctl.red = hurt * 0.6;
  }

  // ——— Rendu ———
  function drawRing() {
    const R = C.R + api.CH * 0.7, style = vis.ring, n = Math.max(24, Math.floor(Math.PI * 2 * R / (api.charW * (style === 'cils' ? 1.5 : 1.9)))), spin = api.clock / 9000;
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + spin, x = C.x + Math.cos(a) * R, y = C.y + Math.sin(a) * R;
      let lit = 0; for (const f of flashes) { const d = Math.abs(Math.atan2(Math.sin(a - f.a), Math.cos(a - f.a))); if (d < 0.25) lit = Math.max(lit, (1 - d / 0.25) * f.t / 500); }
      g.globalAlpha = api.fade * (0.45 + 0.55 * lit + 0.15 * Math.sin(a * 3 + api.clock / 700));
      const col = lit > 0.3 ? COLORS.white : pal.dim;
      if (style === 'cils') { g.save(); g.translate(x, y); g.rotate(a + Math.PI / 2 + 0.25 * Math.sin(api.clock / 900 + i)); api.text('|', 0, 0, col); g.restore(); }
      else if (style === 'runes') api.text(RINGS.runes[(i + Math.floor(api.clock / 400)) % RINGS.runes.length], x, y, col);
      else if (style === 'double') { api.text('○', x, y, col); api.text('·', C.x + Math.cos(a) * (R - api.CH), C.y + Math.sin(a) * (R - api.CH), pal.dim); }
      else api.text(i % 6 ? '·' : '•', x, y, col);
    }
    g.globalAlpha = api.fade;
  }
  function drawBody(b) {
    const x = api.ix(b), y = api.iy(b), style = b.kind === 'shooter' ? 'filaments' : vis.bodies, set = BODIES[style] || BODIES.glyphes;
    const col = b.hitT > 0 ? COLORS.white : b.kind === 'hunter' ? COLORS.redHi : b.kind === 'shooter' ? '#ff8fe0' : b.size === 3 ? pal.c : pal.hi;
    const cos = Math.cos(b.rot), sin = Math.sin(b.rot), r = b.r;
    g.font = api.FONT.replace(/\d+px/, Math.round(api.CH * [1, 1, 1.2, 1.45][b.size]) + 'px');
    if (style === 'filaments') {
      const n = b.art.length / 2 + 3;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1) * 2 - 1, u = t * r * 1.1, v = Math.sin(t * 2.6 + api.clock / 300 + b.seed) * r * 0.4;
        api.text(i === 0 || i === n - 1 ? (b.kind === 'shooter' ? '*' : '∙') : set.bits[i % set.bits.length], x + u * cos - v * sin, y + u * sin + v * cos, col);
      }
    } else for (let i = 0; i < b.art.length; i += 2) {
      const u = b.art[i] * r, v = b.art[i + 1] * r, rx = u * cos - v * sin, ry = u * sin + v * cos;
      const ch = style === 'glyphes' && Math.abs(rx) > r * 0.55 && Math.abs(ry) < r * 0.6 ? (rx < 0 ? '(' : ')') : set.bits[(i / 2) % set.bits.length];
      api.text(ch, x + rx, y + ry, col);
    }
    api.glow(col, 8); api.text(b.kind === 'hunter' ? 'ʘ' : set.core, x, y, b.size === 1 ? col : COLORS.white); api.noGlow(); g.font = api.FONT;
  }
  function drawShip() {
    if (!ship.alive || hyperT >= 0 && hyperT > BLINK.close / 2 && hyperT < HYPER_MS - BLINK.open / 2) return;
    if (ship.safe > 0 && Math.floor(ship.safe / 90) % 2) return;
    const x = api.ix(ship), y = api.iy(ship), [ch, off] = SHIPS[vis.ship] || SHIPS['flèche'];
    g.save(); g.translate(x, y); g.rotate(ship.a + off); g.font = api.BIG; api.glow(pal.hi, 12);
    api.text(ch, 0, 0, ship.triple > 0 ? '#ffd23f' : COLORS.white); g.restore(); api.noGlow();
    if (vis.ship === 'iris') api.text('·', x + Math.cos(ship.a) * 14, y + Math.sin(ship.a) * 14, pal.hi);
    if (ship.shield) for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + api.clock / 400; api.text(i % 2 ? '·' : '◊', x + Math.cos(a) * 17, y + Math.sin(a) * 17, '#9be9ff'); }
  }
  function render() {
    g.globalAlpha = api.fade;
    // Voile léger dans le disque (lisibilité des glyphes sur l’œil).
    g.fillStyle = 'rgba(0,0,0,.22)'; g.beginPath(); g.arc(C.x, C.y, C.R, 0, Math.PI * 2); g.fill();
    drawRing();
    const p = pupil();
    // Horizon du trou noir : un anneau de points qui tourne vers l’intérieur.
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2 - api.clock / 500, rr = p.r * (1.5 + 0.4 * ((api.clock / 600 + i / 12) % 1)); g.globalAlpha = api.fade * 0.35; api.text('·', p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr, pal.dim); }
    g.globalAlpha = api.fade;
    drops.each(d => { const [ch, col] = DROPS[d.kind]; if (d.life < 2000 && Math.floor(d.life / 120) % 2) return; api.glow(col, 10); api.text(`[${ch}]`, api.ix(d), api.iy(d), col); api.noGlow(); });
    bodies.each(drawBody);
    const sh = SHOTS[vis.shots] || SHOTS.point;
    shots.each(o => {
      const x = api.ix(o), y = api.iy(o);
      if (o.enemy) { api.glow(COLORS.red, 8); api.text('∗', x, y, COLORS.redHi); api.noGlow(); return; }
      g.globalAlpha = api.fade * 0.35; api.text('·', x - o.vx * 0.02, y - o.vy * 0.02, pal.hi); g.globalAlpha = api.fade;
      api.glow(pal.hi, 6);
      if (sh === '—') { g.save(); g.translate(x, y); g.rotate(Math.atan2(o.vy, o.vx)); api.text(sh, 0, 0, COLORS.white); g.restore(); } else api.text(sh, x, y, COLORS.white);
      api.noGlow();
    });
    drawShip();
    // Joystick tactile.
    if (joy.on) { g.globalAlpha = 0.5; api.text('◯', joy.ox, joy.oy, pal.dim); api.text('●', joy.x, joy.y, pal.hi); g.globalAlpha = api.fade; }
    if (api.state === 'play') {
      if (phase === 'clear') api.title(`VAGUE ${wave + 1}`, C.y - C.R * 0.4, pal.hi);
      else if (wave === 1 && phaseT < 3000 && stats.shots === 0) { api.title('CORPS.FLOTTANTS', C.y - C.R * 0.45, pal.hi); api.text(api.coarse ? 'glisse pour piloter · tir auto' : '← → ↑ · Espace · Maj = cligner', C.x, C.y - C.R * 0.45 + 30, pal.dim); }
      if (!ship.alive && api.lives > 0) api.text('… reconstitution', C.x, C.y + C.R * 0.62, pal.dim);
    }
    g.globalAlpha = 1;
  }
  // Clignement : écran noir par-dessus tout.
  function overlay() {
    if (hyperT < 0) return;
    const k = hyperT < BLINK.close ? hyperT / BLINK.close : hyperT < BLINK.close + BLINK.black ? 1 : 1 - (hyperT - BLINK.close - BLINK.black) / BLINK.open;
    g.fillStyle = `rgba(0,0,0,${(0.97 * clamp(k, 0, 1)).toFixed(3)})`; g.fillRect(-20, -20, api.W + 40, api.H + 40);
  }

  return {
    reset, update, render, overlay,
    resize: layout,
    begin: () => sfx.drone(1),
    eye: () => ({ x: C.x || area.cx, y: C.y || area.cy, s: C.R * 0.62 }),
    level: () => wave,
    top: () => {
      const left = bodies.items.reduce((a, b) => a + (b.on ? weight(b) : 0), 0);
      const pw = [ship.shield && 'bouclier', ship.triple > 0 && `triple ${Math.ceil(ship.triple / 1000)}s`, slow > 0 && `ralenti ${Math.ceil(slow / 1000)}s`, hyperCool > 0 && 'œil fatigué'].filter(Boolean).join(' · ');
      return { name: `VAGUE ${wave} · CORPS.FLOTTANTS`, short: `V${wave}`, bar: clamp(left / mass, 0, 1), num: `${bodies.count()} corps · ${api.root.classList.contains('vx-narrow') ? '' : 'précision '}×${mult()}`, power: pw, sub: `série ${streak}` };
    },
    report: () => [['vague atteinte', String(wave)], ['corps détruits', String(stats.killed)], ['avalés par l’œil', String(stats.swallowed)], ['précision', stats.shots ? Math.round(100 * stats.hits / stats.shots) + ' %' : '—'], ['multiplicateur max', '×' + stats.bestMult], ['clignements', String(stats.blinks)]],
    key(e, k, down, code) { if (down && !e.repeat && (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyS' || code === 'ArrowDown')) hyperspace(); return true; },
    pointer(type, x, y, e) {
      if (api.coarse || e.pointerType === 'touch') {
        if (type === 'down') Object.assign(joy, { on: true, ox: x, oy: y, x, y }); else if (type === 'move' && joy.on) { joy.x = x; joy.y = y; } else if (type === 'up') joy.on = false;
      } else if (e.button === 0 || type !== 'down') mouseFire = type === 'down' ? true : type === 'up' ? false : mouseFire;
    },
    pad(id, down) { if (id === 'hyper' && down) hyperspace(); },
    release() { joy.on = false; mouseFire = false; },
    tools: [
      { id: 'swarm', label: 'essaim', title: 'Quatre gros corps', run() { for (let i = 0; i < 4; i++) { const q = edgeSpawn(C.x, C.y, C.R, ship.x, ship.y); spawnBody(3, 'drift', q.x, q.y, -Math.cos(q.a) * 40, -Math.sin(q.a) * 40); } } },
      { id: 'gulp', label: 'aspiration', title: 'Tous les corps foncent vers la pupille', run() { const p = pupil(); bodies.each(b => { const d = Math.hypot(p.x - b.x, p.y - b.y) || 1; b.vx = (p.x - b.x) / d * 160; b.vy = (p.y - b.y) / d * 160; }); } },
      { id: 'drops', label: 'bonus', title: 'Un de chaque bonus près du vaisseau', run() { FLOAT.drops.kinds.forEach((kind, i) => drops.spawn(d => Object.assign(d, { x: ship.x + (i - 1) * 40, y: ship.y - 50, px: ship.x, py: ship.y - 50, vx: 0, vy: 0, kind, life: FLOAT.drops.lifeMs }))); } },
      { id: 'next', label: 'vague +1', title: 'Passer à la vague suivante', run() { bodies.clear(); shots.clear(); wave++; startWave(); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(FLOATERS_DEF, opts); }
