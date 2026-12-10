// CO-100 : easter egg « Boss Eye » — boss fight caché dans la vue vocale. Chargé à la demande (import dynamique)
// par public/voice/voice.js après 10 clics sur la pupille ; rien de ce fichier n’existe tant que le jeu n’est pas lancé.
// L’œil reste celui de <voice-eye> (shader, atlas, moteur de regard) piloté par eye.control() ; balles, vaisseau et
// textes sont dessinés sur un calque 2D au-dessus, dans la même grille de caractères (JetBrains Mono, cellules 7×12).
// Boucle à pas fixe (60 mises à jour/s), rendu par requestAnimationFrame, pools d’objets.
// Commandes : ZQSD / flèches (touches physiques : WASD en QWERTY), clic gauche tir, clic droit missile, Espace dash.
import { BOSS, PHASES, PLAYER, INTRO_MS, OUTRO_MS, ATTACKS, COLORS, SCORE, VICTORY_LINES, CONTROLS, CONTROLS_TOUCH } from './bossConfig.js';
import { zoneAt, damageFor, afterHit, canGo, rankFor, hpBar, hudFields, mmss, phaseFor, pickSpot } from './rules.js';
import { createPool } from './pool.js';
import { PATTERNS, pickPattern, SOLO } from './patterns.js';
import { createSfx } from './sfx.js';
import { unlock } from './trigger.js';

const CW = 7, CH = 12, STEP = 1000 / 60;
const FONT = 'bold 12px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const SHIP = ['^', '/█\\', '/_|_\\'];
const MINI = [' .-. ', '(-o-)', " '-' "];
const PAUSED = ['█▀█ ▄▀█ █ █ █▀ █▀▀ █▀▄', '█▀▀ █▀█ █▄█ ▄█ ██▄ █▄▀'];
const NOISE = '█▓▒░#@%&$?!<>/\\01';
const RAMP = '.:-=+*#%@';
const CODES = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = k => 1 - (1 - clamp(k)) ** 3;
const easeInOut = k => (k = clamp(k), k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const span = (k, a, b) => clamp((k - a) / (b - a));
const approach = (v, t, rate, dtMs) => v + (t - v) * (1 - Math.exp(-rate * dtMs / 1000));
const pick = s => s[Math.floor(Math.random() * s.length)];
const between = ([a, b]) => a + (b - a) * Math.random();

export function launchBossEye({ root, eye, term, strip, audio = null, reducedMotion = false, debug = false, speak = () => {}, onExit = () => {} }) {
  // ——— DOM : calque de jeu, HUD dans le bandeau, combat log dans le terminal, boutons pause / son / tactile ———
  const el = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
  const coarse = !!globalThis.matchMedia?.('(pointer: coarse)').matches;
  const canvas = el('canvas', 'boss-layer'); canvas.setAttribute('aria-label', 'Combat contre l’œil'); canvas.tabIndex = -1;
  eye.after(canvas);
  const g = canvas.getContext('2d');
  const hud = el('div', 'boss-hud'); strip.append(hud);
  const hudEls = hudFields({ lives: 3, score: 0, combo: 0, shots: 0, hits: 0, phase: 1, ms: 0 }).map(([k]) => {
    const f = el('span', 'boss-f', `<span class="vx-k">${k}</span><span class="vx-v"></span>`); hud.append(f); return f.lastChild;
  });
  const log = el('ol', 'vx-log boss-log'); log.setAttribute('aria-live', 'polite');
  (term.querySelector('.vx-log') || term).after(log);
  const ctlBar = el('div', 'boss-ctl', '<button type="button" data-b="pause" aria-label="Pause (Échap)">❚❚</button><button type="button" data-b="mute"></button>');
  const pads = el('div', 'boss-pads', '<button type="button" data-p="dash" aria-label="Dash">⇢</button><button type="button" data-p="missile" aria-label="Missile">✸</button>');
  pads.hidden = !coarse;
  const menu = el('div', 'boss-menu'); menu.hidden = true;
  root.append(ctlBar, pads, menu);
  root.classList.add('boss-on');
  document.activeElement?.blur?.();

  // ——— Son : branché sur la sortie analysée de la vue vocale (le visualiseur réagit au jeu) ———
  let ownCtx = null;
  if (!audio) { try { ownCtx = new (globalThis.AudioContext || globalThis.webkitAudioContext)(); } catch {} }
  const actx = audio?.ctx || ownCtx;
  actx?.resume?.().catch(() => {});
  const sfx = createSfx(actx, audio?.output || actx?.destination);
  const muteBtn = ctlBar.querySelector('[data-b=mute]');
  const syncMute = () => { muteBtn.textContent = sfx.muted ? '♪̸ son' : '♪ son'; muteBtn.setAttribute('aria-pressed', String(!sfx.muted)); muteBtn.setAttribute('aria-label', sfx.muted ? 'Activer le son (M)' : 'Couper le son (M)'); };
  syncMute();

  // ——— Monde ———
  let W = 0, H = 0, dpr = 1, fieldBottom = 0, zoneTop = 0, charW = CW;
  const bounds = { x0: 0, x1: 0, y0: 0, y1: 0 };
  const home = () => eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  const start = home();
  const ctl = eye.control({ cx: start.cx, cy: start.cy, scale: start.scale, rain: 1, rainA: 1, drop: 0, fade: 1, smile: 0, tint: 0, irr: 0 });
  const boss = { hp: BOSS.hp, x: 0, y: 0, cx: 0, cy: 0, scale: 0, recoil: 0, recoilDir: 0 };
  const motion = { tx: 0, ty: 0, next: 3000, tp: null };
  const player = { x: 0, y: 0, vx: 0, vy: 0, lean: 0, lives: PLAYER.lives, inv: 0, dashT: 0, dashCd: 0, dvx: 0, dvy: 0, fireCd: 0, missileCd: 0, shown: 0, ghostAt: 0, thrustAt: 0 };
  const ghosts = Array.from({ length: 8 }, () => ({ x: 0, y: 0, lean: 0, life: 0 }));
  let ghostI = 0;
  const stats = { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0, kills: 0 };
  const bullets = createPool(800, () => ({ x: 0, y: 0, vx: 0, vy: 0, ay: 0, r: 3, ch: '*' }));
  const shots = createPool(80, () => ({ x: 0, y: 0, vy: 0 }));
  const missiles = createPool(4, () => ({ x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, t: 0 }));
  const blasts = createPool(6, () => ({ x: 0, y: 0, t: 0 }));
  const walls = createPool(4, () => ({ y: 0, speed: 0, gaps: [{ x: 0, w: 0, vx: 0 }, { x: 0, w: 0, vx: 0 }], n: 0 }));
  const minis = createPool(3, () => ({ x: 0, y: 0, hp: 0, fire: 0, t: 0, flash: 0 }));
  const parts = createPool(500, () => ({ x: 0, y: 0, vx: 0, vy: 0, ay: 0, life: 0, max: 1, ch: '.', color: '' }));
  const floats = createPool(32, () => ({ x: 0, y: 0, life: 0, text: '', crit: false }));
  const laser = { y: 0, until: 0, at: 0 };
  const sweep = { until: 0, at: 0, from: 0, to: 0, ms: 1 };
  let attacks = [], pauseT = 1200, lastAttack = null, blackUntil = 0, nextBlink = 0, cracks = [];
  const keys = { left: false, right: false, up: false, down: false };
  const mouse = { x: 0, y: 0, in: false, fire: false };
  const touch = { id: null, active: false, ox: 0, oy: 0, tx: 0, ty: 0 };
  let state = 'idle', st = 0, paused = false, clock = 0, acc = 0, last = 0, frame = 0, introShort = false, waiting = false, shake = 0;
  let invincible = false, scoreShown = false, spoke = false, exited = false, logHits = { n: 0, dmg: 0, crit: 0, at: 0 };
  const flashes = [];   // éclats blancs sur l’iris : [x, y, ttl]
  const fighting = () => /^phase/.test(state);
  const phaseNow = () => state === 'phase3' ? 3 : state === 'phase2' || state === 'transition2' ? 2 : 1;
  const hostile = () => phaseNow() >= 2 && state !== 'outro';

  // Pupille (px CSS) telle qu’elle est dessinée, objets réutilisés.
  const P = { x: 0, y: 0 }, IP = { x: 0, y: 0 };
  function pupil() {
    const d = eye.drawn, sc = boss.scale;
    P.x = boss.cx + (d ? d.gaze[0] : 0) * 0.42 * sc; P.y = boss.cy - (d ? d.gaze[1] : 0) * 0.2 * sc; return P;
  }
  // Interface donnée aux attaques (un seul objet, mis à jour en place).
  const api = {
    W: 0, H: 0, eye: { cx: 0, cy: 0, scale: 0 }, player: { x: 0, y: 0 }, mul: 1, phase: 1, rand: Math.random, pupil,
    irisPoint() { const p = pupil(), a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 0.38 * boss.scale; IP.x = p.x + Math.cos(a) * r; IP.y = p.y + Math.sin(a) * r; return IP; },
    bullet(x, y, vx, vy, ch, ay = 0, r = 3) { bullets.spawn(b => { b.x = x; b.y = y; b.vx = vx; b.vy = vy; b.ay = ay; b.ch = ch; b.r = r; }); },
    laser(y, ms) { laser.y = y; laser.at = clock; laser.until = clock + ms; sfx.play('laser'); shake = Math.max(shake, 0.35); },
    wall({ y, speed, gaps }) { walls.spawn(w => { w.y = y; w.speed = speed; w.n = gaps.length; gaps.forEach((gp, i) => Object.assign(w.gaps[i], gp)); }); },
    blackout(ms) { blackUntil = clock + ms; eye.gaze.blink(); sfx.play('absorb'); },
    minis(n) {
      const alive = minis.count();
      for (let i = 0; i < n - alive; i++) {
        const side = i % 2 ? 1 : -1, x = side < 0 ? W * (0.08 + 0.06 * Math.random()) : W * (0.86 + 0.06 * Math.random());
        minis.spawn(m => Object.assign(m, { x, y: lerp(bounds.y0, bounds.y1 + 60, Math.random()), hp: ATTACKS.minis.hp, fire: 600 + Math.random() * ATTACKS.minis.fireMs, t: 0, flash: 0 }));
      }
      sfx.play('teleport');
    },
    sweep(from, to, ms) { Object.assign(sweep, { from, to, ms, at: clock, until: clock + ms }); sfx.play('laser'); },
  };

  function logLine(text, cls = '') {
    const li = el('li', 'vx-line vx-sys ' + cls); li.textContent = text; log.append(li);
    while (log.children.length > 6) log.firstChild.remove();
  }
  function go(next) {
    if (!canGo(state, next)) return false;
    state = next; st = 0; return true;
  }

  const hpY = () => W < 560 ? 58 : 18;   // écran étroit : sous les boutons pause / son
  function measure() {
    const w = root.clientWidth, h = root.clientHeight, d = Math.min(2, globalThis.devicePixelRatio || 1);
    if (w !== W || h !== H || d !== dpr) {
      W = w; H = h; dpr = d; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      g.font = FONT; charW = g.measureText('M').width || CW;
    }
    const stripTop = strip.getBoundingClientRect().top - root.getBoundingClientRect().top;
    fieldBottom = Math.max(H * 0.6, (stripTop > 0 ? stripTop : H) - 10);
    // Écran étroit : le combat log et les boutons tactiles occupent le bas, on vole au-dessus.
    if (root.classList.contains('vx-narrow')) fieldBottom = Math.max(H * 0.55, fieldBottom - (coarse ? 70 : 50));
    zoneTop = fieldBottom - H * PLAYER.zone;
    const sc = boss.scale = Math.min(home().scale * BOSS.scale, W / 2.6, H * 0.2);
    bounds.x0 = Math.min(W / 2, 1.1 * sc + 8); bounds.x1 = W - bounds.x0;
    bounds.y0 = hpY() + 16 + 0.75 * sc; bounds.y1 = Math.max(bounds.y0, Math.min(H * BOSS.roam, zoneTop - 0.7 * sc - 40));
    boss.x = clamp(boss.x, bounds.x0, bounds.x1); boss.y = clamp(boss.y, bounds.y0, bounds.y1);
    api.W = W; api.H = H; api.eye.cx = boss.cx; api.eye.cy = boss.cy; api.eye.scale = sc;
    api.player.x = player.x; api.player.y = player.y;
  }

  // ——— Partie ———
  function reset() {
    boss.hp = BOSS.hp; boss.recoil = 0; boss.x = W / 2; boss.y = clamp(H * BOSS.topMargin, bounds.y0, bounds.y1);
    boss.cx = boss.x; boss.cy = boss.y; motion.tx = boss.x; motion.ty = boss.y; motion.next = 3000; motion.tp = null;
    Object.assign(player, { vx: 0, vy: 0, lean: 0, lives: PLAYER.lives, inv: 0, dashT: 0, dashCd: 0, fireCd: 0, missileCd: 0, shown: 0 });
    Object.assign(stats, { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0, kills: 0 });
    for (const p of [bullets, shots, missiles, blasts, walls, minis, floats]) p.clear();
    laser.until = 0; sweep.until = 0; blackUntil = 0; cracks = []; attacks = []; pauseT = 1400; lastAttack = null;
    player.x = W / 2; player.y = fieldBottom - CH * 2;
    Object.assign(ctl, { smile: 0, gaze: undefined, open: undefined, openMul: 1, pupil: undefined, slit: undefined, fade: 1, tint: 0, irr: 0, glitch: undefined });
  }

  function hurt() {
    if (invincible || player.inv > 0 || player.dashT > 0 || !fighting()) return;
    player.lives--; player.inv = PLAYER.hitIframes; stats.taken++; stats.combo = 0;
    shake = 1; sfx.play('hurt'); logLine('[ DMG ] -1 vie', 'vx-warn');
    for (let i = 0; i < 14; i++) burst(player.x, player.y, pick('*+x.'), COLORS.hi, 180);
    if (player.lives <= 0) { go('defeat'); onDefeat(); }
  }
  function burst(x, y, ch, color, speed = 120, life = 600, ay = 200) {
    parts.spawn(p => { const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random()); Object.assign(p, { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, ay, life, max: life, ch, color }); });
  }
  const bossColor = (bright = true) => hostile() ? (bright ? COLORS.redHi : COLORS.red) : (bright ? COLORS.hi : COLORS.g);

  // Dégâts sur l’œil (tirs et missiles) ; enchaîne les transitions de phase.
  function damage(dmg, crit, x, y, fromShot) {
    boss.hp = Math.max(0, boss.hp - dmg);
    if (fromShot) stats.hits++;
    if (crit) stats.crits++;
    stats.combo = Math.min(SCORE.comboMax, stats.combo + 1); stats.comboT = SCORE.comboWindow;
    stats.score += dmg * SCORE.perDamage * Math.max(1, stats.combo);
    floats.spawn(f => Object.assign(f, { x: x + (Math.random() - 0.5) * 16, y: y - 6, life: 800, text: '-' + dmg, crit }));
    const p = pupil();
    for (let i = 0; i < 4; i++) flashes.push([p.x + (Math.random() - 0.5) * 0.7 * boss.scale, p.y + (Math.random() - 0.5) * 0.5 * boss.scale, 90]);
    boss.recoil = BOSS.recoilPx * (fromShot ? 1 : 3); boss.recoilDir = Math.sign(x - p.x) || 1;
    sfx.play(crit ? 'crit' : 'hit');
    logHits.n++; logHits.dmg += dmg; logHits.crit += crit ? 1 : 0;
    advance(afterHit(state, boss.hp));
  }
  function advance(next) {
    if (next === state || !go(next)) return;
    if (next === 'victory') onVictory(); else if (next === 'transition2') onTransition(); else if (next === 'phase3') onPhase3();
  }
  const bossHidden = () => motion.tp && motion.tp.mode !== 'in';

  // Tir arrivé dans l’amande : zone touchée selon la colonne, la pupille et la paupière.
  function strike(s, px) {
    if (bossHidden()) return false;
    const d = eye.drawn || { gaze: [0, 0], pupil: 0.4, open: 1, closure: 0 };
    const zone = motion.tp ? 'lid' : zoneAt(px, d);
    if (zone === 'miss') return false;
    const sc = boss.scale, p = pupil();
    const R = zone === 'pupil' ? (0.24 + 0.44 * d.pupil) * 0.4 * sc : 0.4 * sc, dx = s.x - p.x;
    const y = zone === 'pupil' || zone === 'iris' ? p.y + Math.sqrt(Math.max(0, R * R - dx * dx)) : s.y;
    const dmg = damageFor(zone, { invulnerable: !fighting() });
    if (dmg > 0) damage(dmg, zone === 'pupil', s.x, y, true);
    else if (zone === 'sclera') {
      for (let i = 0; i < 4; i++) parts.spawn(q => Object.assign(q, { x: s.x, y: s.y, vx: (Math.random() - 0.5) * 260, vy: 60 + Math.random() * 160, ay: 300, life: 450, max: 450, ch: pick('.,\'`'), color: COLORS.mid }));
      sfx.play('ricochet');
    } else {
      for (let i = 0; i < 2; i++) parts.spawn(q => Object.assign(q, { x: s.x, y: s.y, vx: (Math.random() - 0.5) * 80, vy: 40, ay: 0, life: 250, max: 250, ch: '-', color: COLORS.dim }));
      sfx.play('absorb');
    }
    return true;
  }

  // ——— Joueur : inertie courte, inclinaison, traînée, dash, tirs, missile ———
  function movePlayer(dt) {
    const max = PLAYER.speed, ix = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), iy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    let tvx = 0, tvy = 0, steering = false;
    if (touch.active) {
      tvx = clamp((touch.tx - player.x) * 14, -max * 1.3, max * 1.3); tvy = clamp((touch.ty - player.y) * 14, -max * 1.3, max * 1.3); steering = true;
    } else if (ix || iy) {
      const n = Math.hypot(ix, iy); tvx = ix / n * max; tvy = iy / n * max; steering = true;
    }
    const rate = steering ? PLAYER.accel : PLAYER.decel;
    player.vx = approach(player.vx, tvx, rate, dt); player.vy = approach(player.vy, tvy, rate, dt);
    let mx = player.vx * dt / 1000, my = player.vy * dt / 1000;
    if (player.dashT > 0) { const k = Math.min(dt, player.dashT) / PLAYER.dashMs; mx += player.dvx * PLAYER.dashPx * k; my += player.dvy * PLAYER.dashPx * k; }
    player.dashT = Math.max(0, player.dashT - dt); player.dashCd = Math.max(0, player.dashCd - dt);
    player.inv = Math.max(0, player.inv - dt); player.missileCd = Math.max(0, player.missileCd - dt);
    const nx = clamp(player.x + mx, 18, W - 18), ny = clamp(player.y + my, zoneTop, fieldBottom - CH * 1.5);
    if (nx !== player.x + mx) player.vx = 0;
    if (ny !== player.y + my) player.vy = 0;
    player.x = nx; player.y = ny;
    player.lean = approach(player.lean, clamp(player.vx / max, -1, 1), 14, dt);
    // Traînée : images fantômes quand on va vite ou qu’on dashe ; réacteur qui crache selon la poussée.
    const speed = Math.hypot(player.vx, player.vy);
    if ((player.dashT > 0 || speed > max * 0.55) && clock - player.ghostAt > (player.dashT > 0 ? 16 : 45)) {
      player.ghostAt = clock; const gh = ghosts[ghostI++ % ghosts.length];
      gh.x = player.x; gh.y = player.y; gh.lean = player.lean; gh.life = player.dashT > 0 ? 260 : 160;
    }
    if (player.shown >= 1 && clock - player.thrustAt > 40) {
      player.thrustAt = clock;
      const up = -player.vy / max;
      parts.spawn(p => Object.assign(p, { x: player.x + (Math.random() - 0.5) * 6, y: player.y + CH * 2.1, vx: -player.vx * 0.15 + (Math.random() - 0.5) * 30, vy: 90 + 160 * Math.max(0, up) + Math.random() * 40, ay: 0, life: 180 + 220 * Math.max(0, up), max: 400, ch: up > 0.3 ? pick('¦:|') : pick('.·\''), color: up > 0.3 ? COLORS.hi : COLORS.mid }));
    }
    for (const gh of ghosts) if (gh.life > 0) gh.life -= dt;
    api.player.x = player.x; api.player.y = player.y;
    // Tir : clic gauche maintenu (ou doigt posé).
    player.fireCd -= dt;
    if ((mouse.fire || touch.active) && player.fireCd <= 0 && player.shown >= 1) {
      player.fireCd = 1000 / PLAYER.fireRate; if (fighting()) stats.shots++;
      shots.spawn(s => { s.x = player.x; s.y = player.y - CH * 1.4; s.vy = -PLAYER.shotSpeed; }); sfx.play('shoot');
    }
  }
  function dash() {
    if (player.dashCd > 0 || player.shown < 1 || !(fighting() || waiting)) return;
    let dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), dy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (!dx && !dy) { const sp = Math.hypot(player.vx, player.vy); if (sp > 30) { dx = player.vx / sp; dy = player.vy / sp; } else dy = -1; }
    const n = Math.hypot(dx, dy); player.dvx = dx / n; player.dvy = dy / n;
    player.dashT = PLAYER.dashMs; player.dashCd = PLAYER.dashCooldown; player.inv = Math.max(player.inv, PLAYER.dashIframes);
    sfx.play('dash'); shake = Math.max(shake, 0.15);
  }
  function fireMissile(tx, ty) {
    if (player.shown < 1 || !(fighting() || waiting)) return;
    if (player.missileCd > 0) { sfx.play('absorb'); return; }
    if (tx == null) { const p = pupil(); tx = p.x; ty = p.y; }
    ty = Math.min(ty, player.y - 60);
    player.missileCd = PLAYER.missile.cooldown;
    missiles.spawn(m => Object.assign(m, { x: player.x, y: player.y - CH * 1.5, vx: player.vx * 0.3, vy: -260, tx, ty, t: 0 }));
    sfx.play('missile');
  }
  function explode(x, y) {
    const R = PLAYER.missile.radius;
    blasts.spawn(b => Object.assign(b, { x, y, t: 0 }));
    sfx.play('boom'); shake = Math.max(shake, 0.6);
    for (let i = 0; i < 26; i++) burst(x, y, pick('*#@%+'), i % 3 ? COLORS.hi : COLORS.white, 260, 500, 60);
    // Le souffle efface les balles ennemies proches.
    bullets.each(b => { if (Math.hypot(b.x - x, b.y - y) < R) { b.on = false; parts.spawn(q => Object.assign(q, { x: b.x, y: b.y, vx: (b.x - x) * 3, vy: (b.y - y) * 3, ay: 0, life: 260, max: 260, ch: '.', color: COLORS.mid })); } });
    minis.each(m => { if (Math.hypot(m.x - x, m.y - y) < R + 16) hitMini(m, PLAYER.missile.damage); });
    // L’œil : pupille dans le souffle → critique ; iris → normal ; fermé, caché ou en transition → rien.
    const d = eye.drawn;
    if (!d || !fighting() || motion.tp || (d.closure || 0) > 0.5) return;
    const p = pupil(), dist = Math.hypot(x - p.x, y - p.y), sc = boss.scale, pr = (0.24 + 0.44 * d.pupil) * 0.4 * sc;
    if (dist < pr + R * 0.35) damage(PLAYER.missile.damage * BOSS.critMul, true, x, y, false);
    else if (dist < 0.4 * sc + R * 0.5) damage(PLAYER.missile.damage, false, x, y, false);
  }
  function hitMini(m, dmg) {
    if (m.t < 300) return;
    m.hp -= dmg; m.flash = 120;
    if (m.hp <= 0) {
      m.on = false; stats.kills++; stats.score += SCORE.miniEye; sfx.play('kill'); logLine('[ KILL ] mini-eye.proc');
      for (let i = 0; i < 18; i++) burst(m.x, m.y, pick('()o-.\''), COLORS.redHi, 200, 700);
    }
  }

  // ——— L’œil : dérive, téléportation, attaques ———
  function roam(dt) {
    const mv = PHASES[phaseNow()].move;
    if (motion.tp) { teleportStep(dt); return; }
    motion.next -= dt;
    if (motion.next <= 0) {
      motion.next = between(mv.every);
      const spot = pickSpot({ W, bounds, range: mv.range, from: [boss.x, boss.y], low: phaseNow() === 1 ? 0.45 : 1 });
      const telegraphing = attacks.some(a => a.mode === 'tele') || clock < sweep.until || clock < laser.until;
      if (mv.teleport && Math.random() < mv.teleport && !telegraphing) startTeleport(spot);
      else { motion.tx = spot[0]; motion.ty = spot[1]; }
    }
    boss.x = approach(boss.x, motion.tx, mv.rate, dt); boss.y = approach(boss.y, motion.ty, mv.rate, dt);
  }
  // Téléportation : l’œil se ferme en glitchant, disparaît, un repère clignote à l’arrivée, il se rouvre.
  function startTeleport([x, y]) {
    motion.tp = { mode: 'out', t: 0, x, y };
    sfx.play('teleport'); logLine('[ WARN ] agent.eye: relocating…', 'vx-warn');
  }
  function teleportStep(dt) {
    const tp = motion.tp, T = BOSS.teleport; tp.t += dt;
    if (tp.mode === 'out') {
      const k = tp.t / T.outMs; ctl.openMul = 1 - k; ctl.glitch = 1; ctl.fade = 1 - 0.7 * k;
      if (k >= 1) {
        for (let i = 0; i < 24; i++) burst(boss.cx + (Math.random() - 0.5) * boss.scale * 1.6, boss.cy + (Math.random() - 0.5) * boss.scale * 0.6, pick('0123456789'), hostile() ? COLORS.red : COLORS.g, 90, 700, 160);
        tp.mode = 'hide'; tp.t = 0; ctl.fade = 0; boss.x = motion.tx = tp.x; boss.y = motion.ty = tp.y;
      }
    } else if (tp.mode === 'hide') {
      if (tp.t >= T.hideMs) { tp.mode = 'in'; tp.t = 0; sfx.play('teleport'); }
    } else {
      const k = tp.t / T.inMs; ctl.fade = k; ctl.openMul = k; ctl.glitch = 1 - k;
      if (k >= 1) { motion.tp = null; ctl.fade = 1; ctl.openMul = 1; ctl.glitch = undefined; }
    }
  }
  function startAttack(second = false) {
    const ph = phaseNow(), cfg = PHASES[ph], busy = attacks.map(a => a.name);
    const exclude = [...busy, ...(second ? [...SOLO] : []), ...(minis.count() >= 2 ? ['minis'] : [])];
    const name = pickPattern(ph, lastAttack, Math.random, exclude);
    if (second && (SOLO.has(name) || busy.includes(name))) return;
    const p = PATTERNS[name], a = { name, mode: 'tele', t: 0, s: {}, tele: Math.max(500, p.telegraph * cfg.tele) };
    p.setup(api, a.s); attacks.push(a); lastAttack = name;
    if (!second) { const [lx, ly] = a.s.look || [0, -1]; eye.gaze.look(lx, ly, a.tele + 150); ctl.pupil = 0.06; }
    logLine(`[ WARN ] ${p.warn}`, 'vx-warn'); sfx.play('warn');
  }
  function schedule(dt) {
    const cfg = PHASES[phaseNow()];
    api.mul = cfg.speed; api.phase = phaseNow();
    if (!attacks.length) {
      pauseT -= dt;
      if (pauseT <= 0 && !motion.tp) { startAttack(); if (Math.random() < cfg.pair && !SOLO.has(attacks[0]?.name)) startAttack(true); }
      return;
    }
    for (const a of attacks) {
      const p = PATTERNS[a.name]; a.t += dt;
      if (a.mode === 'tele') { if (a.t >= a.tele) { a.mode = 'fire'; a.t = 0; } }
      else { p.spawn(a.t, api, a.s); if (a.t >= p.duration) a.mode = 'done'; }
    }
    attacks = attacks.filter(a => a.mode !== 'done');
    if (!attacks.some(a => a.mode === 'tele')) ctl.pupil = undefined;
    if (!attacks.length) pauseT = between(cfg.pauseMs);
  }

  function hazards(dt) {
    const s = dt / 1000, hw = PLAYER.hitbox.w / 2, hh = PLAYER.hitbox.h / 2;
    if (clock < laser.until && Math.abs(player.y - laser.y) < (ATTACKS.laser.band + PLAYER.hitbox.h) / 2) hurt();
    // Laser balayant : distance du vaisseau au rayon issu de la pupille.
    if (clock < sweep.until) {
      const a = lerp(sweep.from, sweep.to, easeInOut((clock - sweep.at) / sweep.ms)), o = pupil();
      const dx = player.x - o.x, dy = player.y - o.y;
      if (dx * Math.cos(a) + dy * Math.sin(a) > 0 && Math.abs(dx * Math.sin(a) - dy * Math.cos(a)) < 7 + hh) hurt();
    }
    walls.each(w => {
      w.y += w.speed * s;
      for (let i = 0; i < w.n; i++) { const gp = w.gaps[i]; gp.x += gp.vx * s; if (gp.x < gp.w / 2 || gp.x > W - gp.w / 2) { gp.vx = -gp.vx; gp.x = clamp(gp.x, gp.w / 2, W - gp.w / 2); } }
      if (w.y > H + 20) { w.on = false; return; }
      if (Math.abs(player.y - w.y) < CH / 2 + hh) {
        let safe = false; for (let i = 0; i < w.n; i++) if (Math.abs(player.x - w.gaps[i].x) < w.gaps[i].w / 2 - hw) safe = true;
        if (!safe) hurt();
      }
    });
    minis.each(m => {
      m.t += dt; m.flash = Math.max(0, m.flash - dt); m.fire -= dt;
      m.y += Math.sin((clock + m.x) / 400) * 12 * s;
      if (m.fire <= 0 && m.t > 300) {
        m.fire = ATTACKS.minis.fireMs / api.mul;
        const a = Math.atan2(player.y - m.y, player.x - m.x), v = ATTACKS.minis.speed * api.mul;
        api.bullet(m.x, m.y + 4, Math.cos(a) * v, Math.sin(a) * v, '•', 0, 3);
      }
    });
    const bh = PLAYER.hitbox;
    bullets.each(b => { if (Math.abs(b.x - player.x) < bh.w / 2 + b.r && Math.abs(b.y - player.y) < bh.h / 2 + b.r) { b.on = false; hurt(); } });
  }

  function fight(dt) {
    stats.ms += dt;
    movePlayer(dt);
    stats.comboT -= dt; if (stats.comboT <= 0) stats.combo = 0;
    if (logHits.n && clock - logHits.at > 450) {
      logLine(`[ HIT ] ${logHits.crit ? 'crit ' : ''}-${logHits.dmg}${logHits.n > 1 ? ` (x${logHits.n})` : ''}`);
      logHits = { n: 0, dmg: 0, crit: 0, at: clock };
    }
    roam(dt);
    // Regard : il suit le vaisseau, sauf pendant qu’il fixe la zone d’une attaque.
    if (!attacks.some(a => a.mode === 'tele')) eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -clamp((player.y - boss.cy) / (H * 0.55), 0.4, 1));
    schedule(dt);
    // Phase 3 : il cligne plus souvent (fenêtres d’invulnérabilité… et de punition).
    if (state === 'phase3' && clock >= nextBlink) { eye.gaze.blink(); nextBlink = clock + between(PHASES[3].blinkEvery); }
    if (state === 'phase3' && Math.random() < dt / 2500) sfx.play('crack');
    hazards(dt);
  }

  function moveProjectiles(dt) {
    const s = dt / 1000;
    shots.each(o => {
      o.y += o.vy * s;
      if (o.y < -20) { o.on = false; return; }
      let used = false;
      minis.each(m => { if (!used && Math.abs(o.x - m.x) < 18 && Math.abs(o.y - m.y) < 16) { used = true; hitMini(m, BOSS.shotDamage); } });
      if (used) { o.on = false; return; }
      const px = (o.x - boss.cx) / boss.scale, py = (boss.cy - o.y) / boss.scale;
      if (Math.hypot(px / 1.02, (py - 0.08) / 0.56) < 1 && strike(o, px)) o.on = false;
    });
    missiles.each(m => {
      m.t += dt;
      const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy) || 1, v = Math.min(PLAYER.missile.speed, 260 + m.t * 1.6);
      m.vx = approach(m.vx, dx / d * v, 9, dt); m.vy = approach(m.vy, dy / d * v, 9, dt);
      m.x += m.vx * s; m.y += m.vy * s;
      parts.spawn(p => Object.assign(p, { x: m.x, y: m.y + 6, vx: (Math.random() - 0.5) * 30, vy: 20, ay: 0, life: 300, max: 300, ch: pick('░▒·'), color: COLORS.mid }));
      const px = (m.x - boss.cx) / boss.scale, py = (boss.cy - m.y) / boss.scale;
      let hit = d < 14 || m.t > 2600 || m.y < -10 || (!bossHidden() && Math.hypot(px / 1.02, (py - 0.08) / 0.56) < 0.9);
      minis.each(mi => { if (Math.abs(m.x - mi.x) < 18 && Math.abs(m.y - mi.y) < 16) hit = true; });
      if (hit) { m.on = false; explode(m.x, m.y); }
    });
    blasts.each(b => { b.t += dt; if (b.t > 380) b.on = false; });
    bullets.each(b => {
      b.vy += b.ay * s; b.x += b.vx * s; b.y += b.vy * s;
      if (b.y > H + 20 || b.x < -30 || b.x > W + 30 || b.y < -40) b.on = false;
    });
  }

  // ——— Séquences ———
  function intro(dt) {
    const T = introShort ? 1400 : INTRO_MS, h = home(), k = st;
    if (!introShort) {
      ctl.rain = k < 250 ? 1 : 0;                                     // la pluie s’arrête net…
      const fall = span(k, 250, 1050); ctl.drop = fall * fall * 1.4;   // … puis chaque colonne tombe d’un coup
      ctl.rainA = 1 - span(k, 850, 1100);
      ctl.openMul = lerp(1, 1.22, easeOut(span(k, 0, 500)));          // l’œil s’ouvre grand, pupille en fente
      ctl.slit = easeOut(span(k, 150, 700)); ctl.pupil = lerp(0.4, 0.05, span(k, 0, 500));
      const m = easeOut(span(k, 600, 1600));                          // il monte en rétrécissant
      ctl.cx = lerp(h.cx, boss.cx, m); ctl.cy = lerp(h.cy, boss.cy, m); ctl.scale = lerp(h.scale, boss.scale, m);
      if (st - dt < 650 && st >= 650) { logLine('[ WARN ] agent.eye: privilege escalation', 'vx-warn'); sfx.play('start'); }
    } else { ctl.rainA = 0; ctl.drop = 0; ctl.cx = boss.cx; ctl.cy = boss.cy; ctl.scale = boss.scale; }
    player.shown = span(k, T - (introShort ? 900 : 800), T - 100);
    if (st >= T && !waiting) {
      ctl.slit = undefined; ctl.pupil = undefined; ctl.openMul = 1;
      if (introShort) begin(); else waiting = true;   // premier combat : écran des commandes, on essaie le vaisseau
    }
    if (waiting) { movePlayer(dt); eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1); }
  }
  function begin() {
    if (state !== 'intro') return;
    waiting = false; go('phase1'); sfx.drone(1); logLine('[ INFO ] phase 1/3 — observation'); pauseT = 900;
  }
  // Transition vers la phase 2 : l’œil se ferme, tremble, se rouvre rouge, veines, pluie rouge sombre.
  function onTransition() {
    bullets.each(b => { b.on = false; parts.spawn(q => Object.assign(q, { x: b.x, y: b.y, vx: 0, vy: 40, ay: 200, life: 500, max: 500, ch: b.ch, color: COLORS.dim })); });
    walls.clear(); attacks = []; laser.until = 0; sweep.until = 0; motion.tp = null; ctl.fade = 1; ctl.openMul = 1; ctl.pupil = undefined;
    sfx.drone(0); sfx.play('rage'); logLine('[ WARN ] integrity 50% — switching to aggressive mode', 'vx-warn');
  }
  function transition(dt) {
    const k = st, T = BOSS.transitionMs;
    ctl.open = k < 1150 ? 1 - easeOut(span(k, 0, 260)) : k < 1550 ? easeOut(span(k, 1150, 1500)) * 1.15 : undefined;
    const tremble = reducedMotion ? 0 : k < 1150 ? 16 * span(k, 150, 400) : 5 * (1 - span(k, 1150, T));
    ctl.cx = boss.x + (Math.random() - 0.5) * tremble; ctl.cy = boss.y + (Math.random() - 0.5) * tremble * 0.6; ctl.scale = boss.scale;
    ctl.tint = span(k, 1100, 1350); ctl.irr = 0.85 * span(k, 1200, T);
    ctl.glitch = k > 1100 && k < 1500 ? 0.8 : undefined;
    ctl.drop = 0; ctl.rain = 0.7; ctl.rainA = 0.22 * span(k, 1200, T);
    if (st - dt < 1150 && st >= 1150) {
      shake = 1; sfx.play('crack');
      if (!reducedMotion) { root.classList.add('boss-aberr'); setTimeout(() => root.classList.remove('boss-aberr'), 650); }
    }
    movePlayer(dt);
    if (st >= T) { ctl.open = undefined; ctl.glitch = undefined; go('phase2'); sfx.drone(2); logLine('[ INFO ] phase 2/3 — colère'); pauseT = 600; motion.next = 1500; }
  }
  // Phase 3 : l’iris se fissure (lignes jaggées), clignements plus fréquents, plus de pause.
  function onPhase3() {
    cracks = Array.from({ length: 7 }, (_, i) => {
      let a = i / 7 * Math.PI * 2 + Math.random() * 0.6, r = 0.35; const pts = [];
      while (r < 1.02) { pts.push([Math.cos(a) * r, Math.sin(a) * r]); r += 0.09 + Math.random() * 0.08; a += (Math.random() - 0.5) * 0.5; }
      return pts;
    });
    shake = 1; sfx.play('crack'); sfx.drone(3); ctl.irr = 1; nextBlink = clock + 800;
    logLine('[ CRIT ] integrity 16% — iris fracture', 'vx-warn'); logLine('[ INFO ] phase 3/3 — fissures');
    if (!reducedMotion) { root.classList.add('boss-aberr'); setTimeout(() => root.classList.remove('boss-aberr'), 500); }
  }
  function clearHazards() {
    bullets.clear(); walls.clear(); missiles.clear(); laser.until = 0; sweep.until = 0; blackUntil = 0; attacks = [];
    minis.each(m => { m.on = false; for (let i = 0; i < 10; i++) burst(m.x, m.y, pick('()o-'), COLORS.redHi, 150, 600); });
    motion.tp = null; ctl.fade = 1; ctl.openMul = 1; ctl.glitch = undefined;
  }
  function onVictory() {
    const d = eye.drawn;
    ctl.gaze = d ? d.gaze.slice() : [0, -0.5]; eye.gaze.track(null);
    clearHazards();
    sfx.drone(0); sfx.play('win'); unlock();
    logLine('[ OK ] process agent.eye terminated (exit code 0)', 'vx-ok');
  }
  function victory() {
    ctl.cx = boss.x; ctl.cy = boss.y;
    ctl.pupil = lerp(0.4, 1, easeOut(span(st, 0, 400)));             // la pupille se dilate à fond
    ctl.fade = 1 - span(st, 500, 2100);
    if (st > 400 && st < 2000) {                                       // l’iris se désagrège en pluie verte
      const p = pupil(), sc = boss.scale;
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 0.4 * sc;
        parts.spawn(q => Object.assign(q, { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r * 0.9, vx: (Math.random() - 0.5) * 20, vy: Math.random() * 30, ay: 320, life: 1800, max: 1800, ch: Math.random() < 0.5 ? pick(RAMP) : pick('0123456789'), color: Math.random() < 0.3 ? COLORS.hi : COLORS.g }));
      }
    }
    if (st > 2300) scoreShown = true;
    if (scoreShown && st > 9000) finishVictory();
  }
  function finishVictory() { if (state === 'victory') { scoreShown = false; outroMode = 'reborn'; go('outro'); } }
  function onDefeat() {
    clearHazards(); sfx.drone(0); sfx.play('lose');
    for (let i = 0; i < 30; i++) burst(player.x, player.y, pick('/\\_|^█'), COLORS.g, 220, 1200);
    logLine('>> tu croyais vraiment ?', 'vx-warn');
  }
  function defeat() {
    // Il te regarde fixement et sourit (la paupière basse remonte).
    ctl.cx = boss.x; ctl.cy = boss.y;
    ctl.gaze = [clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1]; ctl.pupil = 0.18;
    ctl.smile = easeOut(span(st, 200, 1100)); ctl.openMul = lerp(1, 0.85, ctl.smile);
    if (st - STEP < 700 && st >= 700) logLine('[ FAIL ] player.exe not responding', 'vx-warn');
    if (st >= 1200 && menu.hidden) showMenu('defeat');
  }
  let outroMode = 'quit', outroFrom = null;
  function outro() {
    if (st <= STEP) {
      outroFrom = { cx: ctl.cx, cy: ctl.cy, scale: ctl.scale, smile: ctl.smile || 0, tint: ctl.tint || 0, irr: ctl.irr || 0 };
      root.classList.remove('boss-on', 'boss-aberr'); hud.remove(); log.remove(); ctlBar.remove(); pads.remove(); hideMenu();
      clearHazards(); shots.clear(); sfx.drone(0); waiting = false;
      ctl.gaze = undefined; ctl.pupil = undefined; ctl.slit = undefined; ctl.openMul = 1; ctl.drop = 0; ctl.rain = 1;
      if (outroMode === 'reborn') { eye.gaze.blink(); ctl.tint = 0; ctl.irr = 0; }
    }
    const h = home(), k = st / (outroMode === 'reborn' ? 1600 : OUTRO_MS);
    if (outroMode === 'reborn') {
      // L’œil renaît au centre, tout petit, cligne, puis reprend sa taille.
      ctl.cx = h.cx; ctl.cy = h.cy; ctl.fade = 1; ctl.scale = h.scale * lerp(0.05, 1, easeOut(span(k, 0.15, 1)));
      if (st > 500 && !spoke) { spoke = true; try { speak(pick(VICTORY_LINES)); } catch {} }
    } else {
      const m = easeOut(k);
      ctl.cx = lerp(outroFrom.cx, h.cx, m); ctl.cy = lerp(outroFrom.cy, h.cy, m); ctl.scale = lerp(outroFrom.scale, h.scale, m);
      ctl.fade = lerp(ctl.fade ?? 1, 1, 0.1); ctl.smile = outroFrom.smile * (1 - m);
      ctl.tint = outroFrom.tint * (1 - m); ctl.irr = outroFrom.irr * (1 - m);
    }
    ctl.rainA = span(k, 0.3, 1);
    if (k >= 1) exit();
  }

  function update(dt) {
    clock += dt; st += dt;
    measure();
    boss.recoil *= 0.82;
    boss.cx = boss.x + boss.recoil * boss.recoilDir; boss.cy = boss.y - boss.recoil * 0.6;
    if (fighting() || (state === 'intro' && waiting)) { ctl.cx = boss.cx; ctl.cy = boss.cy; ctl.scale = boss.scale; }
    if (state === 'intro') intro(dt);
    else if (fighting()) fight(dt);
    else if (state === 'transition2') transition(dt);
    else if (state === 'victory') victory(dt);
    else if (state === 'defeat') defeat(dt);
    else if (state === 'outro') { outro(); if (exited) return; }
    moveProjectiles(dt);
    const s = dt / 1000;
    parts.each(p => { p.life -= dt; if (p.life <= 0 || p.y > H + 20) { p.on = false; return; } p.vy += p.ay * s; p.x += p.vx * s; p.y += p.vy * s; });
    floats.each(f => { f.life -= dt; f.y -= 30 * s; if (f.life <= 0) f.on = false; });
    for (let i = flashes.length - 1; i >= 0; i--) if ((flashes[i][2] -= dt) <= 0) flashes.splice(i, 1);
    shake = Math.max(0, shake - dt / 300);
  }

  // ——— Rendu ———
  function text(str, x, y, color, align = 'center') { g.textAlign = align; g.fillStyle = color; g.fillText(str, x, y); }
  // Texte qui s’écrit caractère par caractère, avec des glitchs.
  function typed(str, x, y, k, color, align = 'center') {
    const n = Math.floor(str.length * clamp(k)); let out = '';
    for (let i = 0; i < str.length; i++) out += i < n ? (k < 1 && Math.random() < 0.04 && !reducedMotion ? pick(NOISE) : str[i]) : i < n + 3 && k > 0 && k < 1 ? pick(NOISE) : ' ';
    text(out, x, y, color, align);
  }
  function drawShip(x, y, lean, color, alpha = 1, thrust = true) {
    g.save(); g.globalAlpha = alpha; g.translate(x, y); g.rotate(lean * 0.22); g.scale(1 - 0.14 * Math.abs(lean), 1);
    const k = player.shown;
    SHIP.forEach((row, i) => {
      const r = clamp(k * 3 - i);
      if (r <= 0) return;
      const shown = r >= 1 ? row : [...row].map(c => (Math.random() < r ? c : pick('01'))).join('');
      text(shown, 0, (i - 1) * CH, color || (i === 1 ? COLORS.hi : COLORS.g));
    });
    if (thrust && k >= 1) {
      const up = clamp(-player.vy / PLAYER.speed, -1, 1);
      text(up > 0.3 ? pick(['‖', '║']) : up < -0.3 ? '·' : pick(["'", '"', '`']), 0, CH * 2 - 2, up > 0.3 ? COLORS.white : COLORS.hi);
      if (up > 0.3) text(pick(['¦', ':']), 0, CH * 3 - 4, COLORS.mid);
    }
    g.restore();
  }
  function controlsPanel(cy, title = 'commandes') {
    const rows = coarse ? CONTROLS_TOUCH : CONTROLS, inner = Math.max(...rows.map(([, v]) => v.length)) + 14, w = inner + 2;
    const lines = [`┌─ ${title} ${'─'.repeat(inner - title.length - 3)}┐`, ...rows.map(([k, v]) => `│ ${k.padEnd(12)} ${v.padEnd(inner - 14)}│`), `└${'─'.repeat(inner)}┘`];
    const left = W / 2 - (w * charW) / 2;
    g.fillStyle = 'rgba(0,0,0,.82)'; g.fillRect(left - 8, cy - 12, w * charW + 16, lines.length * 16 + 8);
    lines.forEach((l, i) => text(l, left, cy + i * 16, i === 0 || i === lines.length - 1 ? COLORS.mid : COLORS.hi, 'left'));
    return cy + lines.length * 16;
  }
  function render() {
    const sx = reducedMotion ? 0 : (Math.random() - 0.5) * 8 * shake, sy = reducedMotion ? 0 : (Math.random() - 0.5) * 8 * shake;
    g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr);
    g.clearRect(-20, -20, W + 40, H + 40);
    g.font = FONT; g.textBaseline = 'middle';
    const fight = fighting(), hot = hostile(), dark = clock < blackUntil;
    // Barre de vie du boss
    if (state !== 'outro' && state !== 'idle') {
      const k = state === 'intro' ? span(st, introShort ? 0 : 1600, introShort ? 400 : 2200) : 1;
      typed(hpBar(boss.hp, BOSS.hp, W < 560 ? 10 : 20), W / 2, hpY(), k, hot || boss.hp <= BOSS.hp / 2 ? COLORS.redHi : COLORS.hi);
    }
    // Zone de vol : pointillés discrets (plus visibles avant le combat).
    if (player.shown >= 1 && state !== 'outro' && state !== 'defeat') {
      g.globalAlpha = waiting ? 0.35 + 0.25 * Math.sin(clock / 200) : 0.16;
      text('·   '.repeat(Math.ceil(W / (charW * 4))), 0, zoneTop - 18, COLORS.g, 'left');
      if (waiting) text('zone de vol', 12, zoneTop - 32, COLORS.mid, 'left');
      g.globalAlpha = 1;
    }
    // Fissures de l’iris (phase 3)
    if (cracks.length && !bossHidden() && state !== 'outro') {
      const p = pupil(), R = 0.4 * boss.scale;
      for (const pts of cracks) for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], sl = (by - ay) / ((bx - ax) || 1e-3);
        text(Math.abs(sl) > 2.5 ? '|' : Math.abs(sl) < 0.4 ? '-' : sl > 0 ? '\\' : '/', p.x + (ax + bx) / 2 * R, p.y + (ay + by) / 2 * R, Math.random() < 0.15 ? COLORS.white : COLORS.redHi);
      }
    }
    // Téléportation : repère d’arrivée qui clignote.
    if (motion.tp && motion.tp.mode !== 'out' && Math.floor(clock / 70) % 2) {
      const r = boss.scale; text('[', motion.tp.x - r, motion.tp.y, COLORS.redHi); text(']', motion.tp.x + r, motion.tp.y, COLORS.redHi); text('+', motion.tp.x, motion.tp.y, bossColor());
    }
    // Télégraphie : caractères qui « chargent » vers la pupille, repères, lignes d’avertissement.
    if (fight) for (const a of attacks) {
      if (a.mode !== 'tele') continue;
      const k = a.t / a.tele, p = pupil(), sc = boss.scale;
      for (let i = 0; i < 10; i++) {
        const an = i / 10 * Math.PI * 2 + clock / 300, r = (1 - k) * 0.7 * sc + 6;
        text(pick('01*+#'), p.x + Math.cos(an) * r, p.y + Math.sin(an) * r * 0.6, i % 2 ? bossColor() : bossColor(false));
      }
      const blink = Math.floor(clock / ATTACKS.laser.warnBlink) % 2 === 0;
      if (!blink) continue;
      if (a.s.marks) for (const m of a.s.marks) text(m.ch, m.x, m.y, bossColor());
      if (a.s.line != null) { g.globalAlpha = 0.75; text('- '.repeat(Math.ceil(W / (charW * 2))), 0, a.s.line, bossColor(), 'left'); g.globalAlpha = 1; }
      if (a.s.ray != null) { const o = pupil(); g.globalAlpha = 0.7; for (let d = 30; d < W + H; d += 14) text('·', o.x + Math.cos(a.s.ray) * d, o.y + Math.sin(a.s.ray) * d, bossColor()); g.globalAlpha = 1; }
    }
    // Laser horizontal, laser balayant
    g.shadowColor = hot ? COLORS.red : COLORS.g;
    if (clock < laser.until) {
      const k = (clock - laser.at) / ATTACKS.laser.duration;
      g.shadowBlur = 14;
      text('═'.repeat(Math.ceil(W / charW) + 2), W / 2 + (Math.random() - 0.5) * 3, laser.y, k < 0.15 || Math.random() < 0.2 ? COLORS.white : bossColor());
      g.shadowBlur = 0;
    }
    if (clock < sweep.until) {
      const a = lerp(sweep.from, sweep.to, easeInOut((clock - sweep.at) / sweep.ms)), o = pupil();
      g.shadowBlur = 12;
      for (let d = 20; d < W + H; d += 8) text(Math.random() < 0.1 ? '▓' : '█', o.x + Math.cos(a) * d, o.y + Math.sin(a) * d, Math.random() < 0.25 ? COLORS.white : bossColor());
      g.shadowBlur = 0;
    }
    // Mini-yeux
    minis.each(m => {
      const appear = clamp(m.t / 300), col = m.flash > 0 ? COLORS.white : COLORS.redHi;
      g.globalAlpha = appear;
      MINI.forEach((row, i) => text(i === 1 && m.fire < 250 ? '(-@-)' : row, m.x + (appear < 1 ? (Math.random() - 0.5) * 8 : 0), m.y + (i - 1) * CH, col));
      g.globalAlpha = 1;
    });
    if (dark) { g.fillStyle = '#000'; g.fillRect(-20, -20, W + 40, H + 40); }   // clignement brutal : seules les balles restent
    // Murs de code
    walls.each(w => {
      let line = ''; const cols = Math.ceil(W / charW), tick = Math.floor(clock / 90);
      for (let i = 0; i < cols; i++) {
        const cx = (i + 0.5) * charW; let gap = false;
        for (let j = 0; j < w.n; j++) if (Math.abs(cx - w.gaps[j].x) < w.gaps[j].w / 2) gap = true;
        line += gap ? ' ' : '01#=%'[(i * 7 + tick) % 5];
      }
      text(line, 0, w.y, bossColor(), 'left');
    });
    // Balles (floues pendant la pause)
    if (paused && !reducedMotion) g.filter = 'blur(2px)';
    g.textAlign = 'center';
    g.fillStyle = hot ? COLORS.redHi : COLORS.hi; bullets.each(b => { if (b.ch !== 'o' && b.ch !== '•') g.fillText(b.ch, b.x, b.y); });
    g.fillStyle = hot ? COLORS.red : COLORS.g; bullets.each(b => { if (b.ch === 'o' || b.ch === '•') g.fillText(b.ch, b.x, b.y); });
    g.filter = 'none';
    if (dark) { text('·', player.x, player.y, COLORS.hi); }
    else {
      g.fillStyle = COLORS.hi; shots.each(s => g.fillText('|', s.x, s.y));
      missiles.each(m => { g.save(); g.translate(m.x, m.y); g.rotate(Math.atan2(m.vy, m.vx) + Math.PI / 2); text('▲', 0, 0, COLORS.white); g.restore(); });
      blasts.each(b => {
        const k = b.t / 380, r = PLAYER.missile.radius * easeOut(k * 1.4);
        g.globalAlpha = 1 - k;
        for (let i = 0; i < 18; i++) { const a = i / 18 * Math.PI * 2; text(pick('*#@%'), b.x + Math.cos(a) * r, b.y + Math.sin(a) * r * 0.8, i % 2 ? COLORS.white : COLORS.hi); }
        g.globalAlpha = 1;
      });
      parts.each(p => { g.globalAlpha = clamp(p.life / p.max * 1.5); g.fillStyle = p.color; g.fillText(p.ch, p.x, p.y); });
      g.globalAlpha = 1;
      for (const [x, y] of flashes) text(pick('#@%'), x, y, COLORS.white);
      floats.each(f => { g.globalAlpha = clamp(f.life / 500); text(f.text, f.x, f.y, f.crit ? COLORS.white : COLORS.hi); });
      g.globalAlpha = 1;
      // Vaisseau : fantômes, puis vaisseau incliné ; clignote quand il est invulnérable après un coup.
      const alive = state !== 'defeat' && state !== 'outro';
      if (alive && player.shown > 0) {
        for (const gh of ghosts) if (gh.life > 0) drawShip(gh.x, gh.y, gh.lean, COLORS.dim, clamp(gh.life / 260) * 0.6, false);
        if (!(player.inv > 0 && player.dashT <= 0 && Math.floor(clock / 80) % 2)) drawShip(player.x, player.y, player.lean, player.dashT > 0 ? COLORS.white : null);
      }
      // Réticule du missile (souris)
      if (mouse.in && !coarse && (fight || waiting)) {
        const ready = player.missileCd <= 0;
        text(ready ? '[+]' : ' + ', mouse.x, mouse.y, ready ? COLORS.hi : COLORS.dim);
      }
    }
    // Texte central de l’intro, puis commandes
    if (state === 'intro' && !introShort && !waiting) {
      const y = H * 0.48;
      typed('> PROCESS agent.eye HAS BECOME HOSTILE', W / 2, y, span(st, 700, 1700), COLORS.hi);
      typed('> SURVIVE.', W / 2, y + 22, span(st, 1800, 2200), COLORS.white);
    } else if (state === 'intro' && introShort) typed('> SURVIVE.', W / 2, H * 0.5, span(st, 100, 600), COLORS.white);
    if (waiting) {
      const end = controlsPanel(Math.max(bounds.y1 + boss.scale * 0.8, H * 0.32));
      if (Math.floor(clock / 450) % 2 === 0) text(coarse ? '[ touche l’écran pour combattre ]' : '[ Entrée ] ou [ clic ] : combattre', W / 2, end + 14, COLORS.white);
    }
    if (paused) {
      PAUSED.forEach((row, i) => text(row, W / 2, H * 0.3 + i * CH, COLORS.hi));
      controlsPanel(H * 0.3 + 44);
    }
    if (state === 'victory' && scoreShown) drawScore();
    if (state === 'defeat' && st > 600) text('[ GAME OVER ]', W / 2, H * 0.5, COLORS.redHi);
    if (debug) drawDebug();
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  function drawScore() {
    const accuracy = stats.shots ? stats.hits / stats.shots : 0;
    const rows = [
      '┌─ agent.eye :: rapport ──────────┐',
      `│ temps          ${mmss(stats.ms).padStart(16)} │`,
      `│ précision      ${(Math.round(accuracy * 100) + '%').padStart(16)} │`,
      `│ critiques      ${String(stats.crits).padStart(16)} │`,
      `│ mini-yeux      ${String(stats.kills).padStart(16)} │`,
      `│ dégâts reçus   ${String(stats.taken).padStart(16)} │`,
      `│ score          ${String(stats.score).padStart(6, '0').padStart(16)} │`,
      `│ rang           ${rankFor({ accuracy, hitsTaken: stats.taken }).padStart(16)} │`,
      '└─────────────────────────────────┘',
      '', '[Entrée] continuer',
    ];
    const left = W / 2 - 17 * charW;
    g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(left - 10, H * 0.36 - 14, 34 * charW + 20, rows.length * 16 + 12);
    rows.forEach((r, i) => typed(r, i < 9 ? left : W / 2, H * 0.36 + i * 16, span(st, 2300 + i * 80, 2600 + i * 80), i === 7 ? COLORS.white : COLORS.hi, i < 9 ? 'left' : 'center'));
  }
  function drawDebug() {
    g.strokeStyle = '#ff00ff'; g.lineWidth = 1;
    g.strokeRect(player.x - PLAYER.hitbox.w / 2, player.y - PLAYER.hitbox.h / 2, PLAYER.hitbox.w, PLAYER.hitbox.h);
    bullets.each(b => { g.beginPath(); g.arc(b.x, b.y, b.r, 0, Math.PI * 2); g.stroke(); });
    const d = eye.drawn; if (d) {
      const sc = boss.scale, p = pupil();
      g.beginPath(); g.ellipse(boss.cx, boss.cy - 0.08 * sc, 1.02 * sc, 0.56 * sc, 0, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ffff00'; g.beginPath(); g.arc(p.x, p.y, 0.4 * sc, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ff0000'; g.beginPath(); g.arc(p.x, p.y, (0.24 + 0.44 * d.pupil) * 0.4 * sc, 0, Math.PI * 2); g.stroke();
    }
    g.strokeStyle = '#00ffff'; g.strokeRect(bounds.x0, bounds.y0, bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    text(`debug ${state} hp=${boss.hp} balles=${bullets.count()} ${invincible ? 'INVINCIBLE' : ''} [1/2/3] phase [I] invincible`, W < 560 ? 8 : 190, hpY() + (W < 560 ? 40 : 22), '#ff00ff', 'left');
  }
  let hudAt = 0;
  function drawHud() {
    if (clock - hudAt < 100) return; hudAt = clock;
    const v = hudFields({ ...stats, lives: player.lives, phase: phaseNow(), ms: stats.ms, dash: player.dashCd, missile: player.missileCd });
    v.forEach(([, val], i) => { if (hudEls[i].textContent !== val) hudEls[i].textContent = val; });
  }

  // ——— Menus (pause, défaite) : boutons réels, pour le tactile et le clavier ———
  function showMenu(kind) {
    menu.innerHTML = kind === 'pause'
      ? '<button type="button" data-m="resume">[Échap] reprendre</button><button type="button" data-m="quit">[Q] quitter</button>'
      : '<button type="button" data-m="retry">[R] réessayer</button><button type="button" data-m="quit">[Échap] quitter</button>';
    menu.hidden = false; menu.dataset.kind = kind;
  }
  function hideMenu() { menu.hidden = true; menu.innerHTML = ''; }
  function releaseInputs() { for (const k in keys) keys[k] = false; mouse.fire = false; touch.active = false; }
  function setPaused(p) {
    if (paused === p || !['intro', 'phase1', 'phase2', 'phase3', 'transition2'].includes(state)) return;
    paused = p; if (p) { showMenu('pause'); sfx.drone(0); releaseInputs(); } else { hideMenu(); if (fighting()) sfx.drone(phaseNow()); }
  }
  function quit() { paused = false; hideMenu(); outroMode = 'quit'; go('outro'); }
  function retry() { hideMenu(); reset(); introShort = true; go('intro'); logLine('[ INFO ] respawn player.exe'); }
  // Saut de phase (?bossdebug) : état forcé, hors machine à états.
  function forcePhase(n) {
    clearHazards();
    if (n === 1) { boss.hp = BOSS.hp; Object.assign(ctl, { tint: 0, irr: 0, rainA: 0 }); cracks = []; state = 'phase1'; }
    if (n >= 2) { boss.hp = BOSS.phases[n - 2].until; Object.assign(ctl, { tint: 1, irr: 0.85, rainA: 0.22, rain: 0.7, drop: 0 }); state = 'phase' + n; if (n === 3) onPhase3(); else cracks = []; }
    st = 0; pauseT = 300; sfx.drone(n);
  }
  menu.addEventListener('click', e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'resume') setPaused(false); else if (m === 'quit') quit(); else if (m === 'retry') retry();
  });
  ctlBar.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b;
    if (b === 'pause') setPaused(!paused); else if (b === 'mute') { sfx.setMuted(!sfx.muted); syncMute(); }
  });
  pads.addEventListener('pointerdown', e => {
    const p = e.target.closest('[data-p]')?.dataset.p; if (!p) return;
    e.preventDefault(); e.stopPropagation();
    if (waiting) begin();
    if (p === 'dash') dash(); else fireMissile();
  });

  // ——— Entrées ———
  function onKey(e) {
    if (exited) return;
    const k = e.key.toLowerCase(), down = e.type === 'keydown';
    // Le jeu garde toutes les touches pour lui (Échap ne ferme plus la vue, Espace n’écrit pas dans le terminal).
    if (k === 'tab' || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.('.boss-menu, .boss-ctl') && (k === 'enter' || k === ' ') && down) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const dir = CODES[e.code];
    if (!down) { if (dir) keys[dir] = false; return; }
    if (k === 'escape') {
      if (state === 'defeat') quit(); else if (state === 'victory') finishVictory(); else if (state !== 'outro') setPaused(!paused);
      return;
    }
    if (paused) { if (k === 'q' || k === 'x') quit(); return; }
    if (dir) keys[dir] = true;
    if (e.repeat) return;
    if (waiting && k === 'enter') { begin(); return; }
    if (e.code === 'Space') { if (state === 'victory' && scoreShown) finishVictory(); else dash(); return; }
    if (k === 'm') { sfx.setMuted(!sfx.muted); syncMute(); return; }
    if (e.code === 'KeyE') { fireMissile(mouse.in ? mouse.x : null, mouse.in ? mouse.y : null); return; }
    if (state === 'defeat' && k === 'r' && !menu.hidden) { retry(); return; }
    if (state === 'victory' && scoreShown && k === 'enter') { finishVictory(); return; }
    if (debug) {
      if (k === 'i') invincible = !invincible;
      if ((k === '1' || k === '2' || k === '3') && (fighting() || state === 'transition2')) forcePhase(Number(k));
    }
  }
  const rel = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function onPointerDown(e) {
    const [x, y] = rel(e);
    if (state === 'victory' && scoreShown) { finishVictory(); return; }
    if (paused) return;
    if (e.pointerType === 'mouse') {
      mouse.x = x; mouse.y = y; mouse.in = true;
      if (waiting && e.button === 0) { begin(); return; }
      if (e.button === 0) { mouse.fire = true; try { canvas.setPointerCapture(e.pointerId); } catch {} }
      if (e.button === 2) fireMissile(x, y);
    } else {
      if (waiting) begin();
      touch.id = e.pointerId; touch.active = true; touch.ox = player.x - x; touch.oy = player.y - y; touch.tx = player.x; touch.ty = player.y;
      try { canvas.setPointerCapture(e.pointerId); } catch {}
    }
  }
  function onPointerMove(e) {
    const [x, y] = rel(e);
    if (e.pointerType === 'mouse') { mouse.x = x; mouse.y = y; mouse.in = true; mouse.fire = mouse.fire && (e.buttons & 1) === 1; }
    else if (touch.active && e.pointerId === touch.id) { touch.tx = x + touch.ox; touch.ty = y + touch.oy; }
  }
  function onPointerUp(e) {
    if (e.pointerType === 'mouse') { if (e.button === 0 || e.type === 'pointercancel') mouse.fire = false; }
    else if (e.pointerId === touch.id) touch.active = false;
  }
  const onContext = e => e.preventDefault();
  const onLeave = () => { mouse.in = false; };
  const onHidden = () => { if (document.hidden) setPaused(true); };
  const onBlur = () => releaseInputs();
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  globalThis.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown); canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp); canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('contextmenu', onContext);
  root.addEventListener('contextmenu', onContext);
  document.addEventListener('visibilitychange', onHidden);

  // ——— Boucle : mises à jour à pas fixe, rendu découplé ———
  function loop(t) {
    if (exited) return;
    frame = requestAnimationFrame(loop);
    const dt = Math.min(250, last ? t - last : STEP); last = t;
    if (!paused) { acc += dt; while (acc >= STEP && !exited) { update(STEP); acc -= STEP; } }
    if (exited) return;
    render(); drawHud();
  }

  function exit() {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame);
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    globalThis.removeEventListener('blur', onBlur);
    root.removeEventListener('contextmenu', onContext);
    document.removeEventListener('visibilitychange', onHidden);
    canvas.remove(); hud.remove(); log.remove(); ctlBar.remove(); pads.remove(); menu.remove();
    root.classList.remove('boss-on', 'boss-aberr');
    eye.control(null); sfx.stop();
    if (ownCtx) setTimeout(() => ownCtx.close().catch(() => {}), 1600);
    try { onExit({ victory: outroMode === 'reborn' }); } catch {}
  }

  measure(); reset(); measure(); go('intro');
  logLine('[ INFO ] agent.eye: anomalie détectée', 'vx-warn');
  frame = requestAnimationFrame(loop);
  return { stop: () => { if (state !== 'outro') { paused = false; outroMode = 'quit'; state = 'phase1'; go('outro'); } }, get state() { return state; } };
}
