// CO-100 : easter egg « Boss Eye » — boss fight caché dans la vue vocale. Chargé à la demande (import dynamique)
// par public/voice/voice.js après 10 clics sur la pupille ; rien de ce fichier n’existe tant que le jeu n’est pas lancé.
// L’œil reste celui de <voice-eye> (shader, atlas, moteur de regard) piloté par eye.control() ; balles, vaisseau et
// textes sont dessinés sur un calque 2D au-dessus, dans la même grille de caractères (JetBrains Mono, cellules 7×12).
// Boucle à pas fixe (60 mises à jour/s), rendu par requestAnimationFrame, pools d’objets.
import { BOSS, PLAYER, INTRO_MS, OUTRO_MS, ATTACKS, COLORS, SCORE, VICTORY_LINES } from './bossConfig.js';
import { zoneAt, damageFor, afterHit, canGo, rankFor, hpBar, hudFields, mmss, phaseFor } from './rules.js';
import { createPool } from './pool.js';
import { PATTERNS, pickPattern } from './patterns.js';
import { createSfx } from './sfx.js';
import { unlock } from './trigger.js';

const CW = 7, CH = 12, STEP = 1000 / 60;
const FONT = 'bold 12px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const SHIP = ['^', '/█\\', '/_|_\\'];
const PAUSED = ['█▀█ ▄▀█ █ █ █▀ █▀▀ █▀▄', '█▀▀ █▀█ █▄█ ▄█ ██▄ █▄▀'];
const NOISE = '█▓▒░#@%&$?!<>/\\01';
const RAMP = '.:-=+*#%@';
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = k => 1 - (1 - clamp(k)) ** 3;
const span = (k, a, b) => clamp((k - a) / (b - a));
const pick = s => s[Math.floor(Math.random() * s.length)];

export function launchBossEye({ root, eye, term, strip, audio = null, reducedMotion = false, debug = false, speak = () => {}, onExit = () => {} }) {
  // ——— DOM : calque de jeu, HUD dans le bandeau, combat log dans le terminal, boutons pause / son ———
  const el = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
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
  const menu = el('div', 'boss-menu'); menu.hidden = true;
  root.append(ctlBar, menu);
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
  let W = 0, H = 0, dpr = 1, fieldBottom = 0, zoneTop = 0;
  const home = () => eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  const start = home();
  const ctl = eye.control({ cx: start.cx, cy: start.cy, scale: start.scale, rain: 1, rainA: 1, drop: 0, fade: 1, smile: 0 });
  const boss = { hp: BOSS.hp, cx: 0, cy: 0, scale: 0, recoil: 0, recoilDir: 0 };
  const player = { x: 0, y: 0, lives: PLAYER.lives, inv: 0, dashT: 0, dashCd: 0, dashDir: 1, fireCd: 0, shown: 0 };
  const stats = { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0 };
  const bullets = createPool(700, () => ({ x: 0, y: 0, vx: 0, vy: 0, ay: 0, r: 3, ch: '*' }));
  const shots = createPool(64, () => ({ x: 0, y: 0, vy: 0 }));
  const parts = createPool(400, () => ({ x: 0, y: 0, vx: 0, vy: 0, ay: 0, life: 0, max: 1, ch: '.', color: '' }));
  const floats = createPool(32, () => ({ x: 0, y: 0, life: 0, text: '', crit: false }));
  const laser = { y: 0, until: 0, at: 0 };
  const attack = { mode: 'pause', t: 1200, name: null, last: null, s: {} };
  const keys = { left: false, right: false, up: false, down: false, fire: false };
  const pointer = { on: false, x: 0 };
  let state = 'idle', st = 0, paused = false, now = 0, clock = 0, acc = 0, last = 0, frame = 0, introShort = false, shake = 0;
  let invincible = false, scoreShown = false, spoke = false, exited = false, logHits = { n: 0, dmg: 0, crit: 0, at: 0 };
  const flashes = [];   // éclats blancs sur l’iris : [x, y, ttl]

  // Interface donnée aux attaques (un seul objet, mis à jour en place).
  const api = {
    W: 0, H: 0, eye: { cx: 0, cy: 0, scale: 0 }, player: { x: 0, y: 0 }, rand: Math.random,
    bullet(x, y, vx, vy, ch, ay = 0, r = 3) { bullets.spawn(b => { b.x = x; b.y = y; b.vx = vx; b.vy = vy; b.ay = ay; b.ch = ch; b.r = r; }); },
    laser(y, ms) { laser.y = y; laser.at = clock; laser.until = clock + ms; sfx.play('laser'); shake = Math.max(shake, 0.35); },
  };

  function logLine(text, cls = '') {
    const li = el('li', 'vx-line vx-sys ' + cls); li.textContent = text; log.append(li);
    while (log.children.length > 6) log.firstChild.remove();
  }
  function go(next) {
    if (!canGo(state, next)) return false;
    state = next; st = 0; return true;
  }

  function measure() {
    const w = root.clientWidth, h = root.clientHeight, d = Math.min(2, globalThis.devicePixelRatio || 1);
    if (w !== W || h !== H || d !== dpr) {
      W = w; H = h; dpr = d; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    }
    const stripTop = strip.getBoundingClientRect().top - root.getBoundingClientRect().top;
    fieldBottom = Math.max(H * 0.6, (stripTop > 0 ? stripTop : H) - 10);
    zoneTop = fieldBottom - H * PLAYER.zone;
    const hs = home().scale, sc = Math.min(hs * BOSS.scale, W / 2.6, H * 0.2);
    boss.scale = sc; boss.cy = Math.max(H * BOSS.topMargin, hpY() + 16 + 0.75 * sc); boss.cx = W / 2;
    api.W = W; api.H = H;
  }

  const hpY = () => W < 560 ? 58 : 18;   // écran étroit : sous les boutons pause / son

  // ——— Partie ———
  function reset() {
    boss.hp = BOSS.hp; boss.recoil = 0;
    Object.assign(player, { lives: PLAYER.lives, inv: 0, dashT: 0, dashCd: 0, fireCd: 0, shown: 0 });
    Object.assign(stats, { shots: 0, hits: 0, crits: 0, taken: 0, score: 0, combo: 0, comboT: 0, ms: 0 });
    bullets.clear(); shots.clear(); floats.clear(); laser.until = 0;
    Object.assign(attack, { mode: 'pause', t: 1400, name: null, last: null, s: {} });
    player.x = W / 2; player.y = fieldBottom - CH * 2;
    Object.assign(ctl, { smile: 0, gaze: undefined, open: undefined, openMul: 1, pupil: undefined, slit: undefined, fade: 1 });
  }

  function hurt() {
    if (invincible || player.inv > 0 || player.dashT > 0 || !/^phase/.test(state)) return;
    player.lives--; player.inv = PLAYER.hitIframes; stats.taken++; stats.combo = 0;
    shake = 1; sfx.play('hurt'); logLine('[ DMG ] -1 vie', 'vx-warn');
    for (let i = 0; i < 14; i++) burst(player.x, player.y, pick('*+x.'), COLORS.hi, 180);
    if (player.lives <= 0) { go('defeat'); onDefeat(); }
  }
  function burst(x, y, ch, color, speed = 120, life = 600) {
    parts.spawn(p => { const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random()); Object.assign(p, { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, ay: 200, life, max: life, ch, color }); });
  }

  // Tir arrivé dans l’amande : zone touchée selon la colonne, la pupille et la paupière.
  function strike(s, px) {
    const d = eye.drawn || { gaze: [0, 0], pupil: 0.4, open: 1, closure: 0 };
    const zone = zoneAt(px, d);
    if (zone === 'miss') return false;
    const sc = boss.scale, pcx = boss.cx + d.gaze[0] * 0.42 * sc, pcy = boss.cy - d.gaze[1] * 0.2 * sc;
    const R = zone === 'pupil' ? (0.24 + 0.44 * d.pupil) * 0.4 * sc : 0.4 * sc, dx = s.x - pcx;
    const y = zone === 'pupil' || zone === 'iris' ? pcy + Math.sqrt(Math.max(0, R * R - dx * dx)) : s.y;
    const dmg = damageFor(zone, { invulnerable: !/^phase/.test(state) });
    if (dmg > 0) {
      const crit = zone === 'pupil';
      boss.hp = Math.max(0, boss.hp - dmg); stats.hits++; if (crit) stats.crits++;
      stats.combo = Math.min(SCORE.comboMax, stats.combo + 1); stats.comboT = SCORE.comboWindow;
      stats.score += dmg * SCORE.perDamage * Math.max(1, stats.combo);
      floats.spawn(f => Object.assign(f, { x: s.x + (Math.random() - 0.5) * 16, y: y - 6, life: 800, text: '-' + dmg, crit }));
      for (let i = 0; i < 4; i++) flashes.push([pcx + (Math.random() - 0.5) * 0.7 * sc, pcy + (Math.random() - 0.5) * 0.5 * sc, 90]);
      boss.recoil = BOSS.recoilPx; boss.recoilDir = Math.sign(dx) || 1;
      sfx.play(crit ? 'crit' : 'hit');
      logHits.n++; logHits.dmg += dmg; logHits.crit += crit ? 1 : 0;
      const next = afterHit(state, boss.hp);
      if (next !== state && go(next) && next === 'victory') onVictory();
    } else if (zone === 'sclera') {
      for (let i = 0; i < 4; i++) parts.spawn(p => Object.assign(p, { x: s.x, y: s.y, vx: (Math.random() - 0.5) * 260, vy: 60 + Math.random() * 160, ay: 300, life: 450, max: 450, ch: pick('.,\'`'), color: COLORS.mid }));
      sfx.play('ricochet');
    } else {
      for (let i = 0; i < 2; i++) parts.spawn(p => Object.assign(p, { x: s.x, y: s.y, vx: (Math.random() - 0.5) * 80, vy: 40, ay: 0, life: 250, max: 250, ch: '-', color: COLORS.dim }));
      sfx.play('absorb');
    }
    return true;
  }

  function startAttack() {
    const name = pickPattern(phaseFor(boss.hp), attack.last), p = PATTERNS[name];
    attack.name = name; attack.last = name; attack.mode = 'tele'; attack.t = 0; attack.s = {};
    p.setup(api, attack.s);
    const [lx, ly] = attack.s.look || [0, -1];
    eye.gaze.look(lx, ly, p.telegraph + 150);
    ctl.pupil = 0.06;   // la pupille se serre : il vise
    logLine(`[ WARN ] ${p.warn}`, 'vx-warn'); sfx.play('warn');
  }

  function fight(dt) {
    stats.ms += dt;
    // Joueur
    let dx = 0, dy = 0;
    if (pointer.on) dx = clamp((pointer.x - player.x) * 12, -PLAYER.speed * 1.6, PLAYER.speed * 1.6) * dt / 1000;
    else dx = ((keys.right ? 1 : 0) - (keys.left ? 1 : 0)) * PLAYER.speed * dt / 1000;
    dy = ((keys.down ? 1 : 0) - (keys.up ? 1 : 0)) * PLAYER.vspeed * dt / 1000;
    if (dx) player.dashDir = Math.sign(dx);
    if (player.dashT > 0) { const k = Math.min(dt, player.dashT); dx += player.dashDir * PLAYER.dashPx * k / PLAYER.dashMs; }
    player.dashT = Math.max(0, player.dashT - dt); player.dashCd = Math.max(0, player.dashCd - dt); player.inv = Math.max(0, player.inv - dt);
    player.x = clamp(player.x + dx, 18, W - 18); player.y = clamp(player.y + dy, zoneTop, fieldBottom - CH * 1.5);
    api.player.x = player.x; api.player.y = player.y;
    player.fireCd -= dt;
    if ((keys.fire || pointer.on) && player.fireCd <= 0) {
      player.fireCd = 1000 / PLAYER.fireRate; stats.shots++;
      shots.spawn(s => { s.x = player.x; s.y = player.y - CH * 1.4; s.vy = -PLAYER.shotSpeed; }); sfx.play('shoot');
    }
    stats.comboT -= dt; if (stats.comboT <= 0) stats.combo = 0;
    if (logHits.n && clock - logHits.at > 450) {
      logLine(`[ HIT ] ${logHits.crit ? 'crit ' : ''}-${logHits.dmg}${logHits.n > 1 ? ` (x${logHits.n})` : ''}`);
      logHits = { n: 0, dmg: 0, crit: 0, at: clock };
    }
    // Regard : il suit le vaisseau, sauf pendant qu’il fixe la zone d’une attaque.
    if (attack.mode !== 'tele') eye.gaze.track(clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -clamp((player.y - boss.cy) / (H * 0.55), 0.4, 1));
    // Attaques : pause → télégraphie → tir.
    if (attack.mode === 'pause') { attack.t -= dt; if (attack.t <= 0) startAttack(); }
    else if (attack.mode === 'tele') { attack.t += dt; if (attack.t >= PATTERNS[attack.name].telegraph) { attack.mode = 'fire'; attack.t = 0; ctl.pupil = undefined; } }
    else {
      attack.t += dt; const p = PATTERNS[attack.name];
      p.spawn(attack.t, api, attack.s);
      if (attack.t >= p.duration) { attack.mode = 'pause'; const [a, b] = ATTACKS.pauseMs; attack.t = a + Math.random() * (b - a); }
    }
    if (clock < laser.until && Math.abs(player.y - laser.y) < (ATTACKS.laser.band + PLAYER.hitbox.h) / 2) hurt();
    collide();
  }

  function moveShots(dt) {
    const s = dt / 1000;
    shots.each(o => {
      o.y += o.vy * s;
      if (o.y < -20) { o.on = false; return; }
      const px = (o.x - boss.cx) / boss.scale, py = (boss.cy - o.y) / boss.scale;
      if (Math.hypot(px / 1.02, (py - 0.08) / 0.56) < 1 && strike(o, px)) o.on = false;
    });
    bullets.each(b => {
      b.vy += b.ay * s; b.x += b.vx * s; b.y += b.vy * s;
      if (b.y > H + 20 || b.x < -30 || b.x > W + 30 || b.y < -40) b.on = false;
    });
  }
  function collide() {
    const hw = PLAYER.hitbox.w / 2, hh = PLAYER.hitbox.h / 2;
    bullets.each(b => { if (Math.abs(b.x - player.x) < hw + b.r && Math.abs(b.y - player.y) < hh + b.r) { b.on = false; hurt(); } });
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
    } else { ctl.rainA = 0; ctl.cx = boss.cx; ctl.cy = boss.cy; ctl.scale = boss.scale; }
    player.shown = span(k, T - (introShort ? 900 : 800), T - 100);
    if (st >= T) {
      ctl.slit = undefined; ctl.pupil = undefined; ctl.openMul = 1;
      go('phase1'); sfx.drone(1); logLine('[ INFO ] phase 1/3 — observation');
    }
  }
  function onVictory() {
    const d = eye.drawn;
    ctl.gaze = d ? d.gaze.slice() : [0, -0.5]; eye.gaze.track(null);
    bullets.clear(); laser.until = 0; attack.mode = 'pause';
    sfx.drone(0); sfx.play('win'); unlock();
    logLine('[ OK ] process agent.eye terminated (exit code 0)', 'vx-ok');
  }
  function victory(dt) {
    ctl.pupil = lerp(0.4, 1, easeOut(span(st, 0, 400)));             // la pupille se dilate à fond
    ctl.fade = 1 - span(st, 500, 2100);
    if (st > 400 && st < 2000) {                                       // l’iris se désagrège en pluie verte
      const d = eye.drawn, sc = boss.scale, pcx = boss.cx + (d?.gaze[0] || 0) * 0.42 * sc, pcy = boss.cy - (d?.gaze[1] || 0) * 0.2 * sc;
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 0.4 * sc;
        parts.spawn(p => Object.assign(p, { x: pcx + Math.cos(a) * r, y: pcy + Math.sin(a) * r * 0.9, vx: (Math.random() - 0.5) * 20, vy: Math.random() * 30, ay: 320, life: 1800, max: 1800, ch: Math.random() < 0.5 ? pick(RAMP) : pick('0123456789'), color: Math.random() < 0.3 ? COLORS.hi : COLORS.g }));
      }
    }
    if (st > 2300) scoreShown = true;
    if (scoreShown && st > 9000) finishVictory();
  }
  function finishVictory() { if (state === 'victory') { scoreShown = false; outroMode = 'reborn'; go('outro'); } }
  function onDefeat() {
    bullets.clear(); laser.until = 0; attack.mode = 'pause'; sfx.drone(0); sfx.play('lose');
    for (let i = 0; i < 30; i++) burst(player.x, player.y, pick('/\\_|^█'), COLORS.g, 220, 1200);
    logLine('>> tu croyais vraiment ?', 'vx-warn');
  }
  function defeat() {
    // Il te regarde fixement et sourit (la paupière basse remonte).
    ctl.gaze = [clamp((player.x - boss.cx) / (W * 0.45), -1, 1), -1]; ctl.pupil = 0.18;
    ctl.smile = easeOut(span(st, 200, 1100)); ctl.openMul = lerp(1, 0.85, ctl.smile);
    if (st - STEP < 700 && st >= 700) logLine('[ FAIL ] player.exe not responding', 'vx-warn');
    if (st >= 1200 && menu.hidden) showMenu('defeat');
  }
  let outroMode = 'quit', outroFrom = null;
  function outro() {
    if (st <= STEP) {
      outroFrom = { cx: ctl.cx, cy: ctl.cy, scale: ctl.scale, smile: ctl.smile || 0 };
      root.classList.remove('boss-on'); hud.remove(); log.remove(); ctlBar.remove(); hideMenu();
      bullets.clear(); shots.clear(); laser.until = 0; sfx.drone(0);
      ctl.gaze = undefined; ctl.pupil = undefined; ctl.slit = undefined; ctl.openMul = 1; ctl.drop = 0; ctl.rain = 1;
      if (outroMode === 'reborn') eye.gaze.blink();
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
    }
    ctl.rainA = span(k, 0.3, 1);
    if (k >= 1) exit();
  }

  function update(dt) {
    clock += dt; st += dt;
    measure();
    boss.recoil *= 0.82;
    if (/^phase/.test(state)) { ctl.cx = boss.cx + boss.recoil * boss.recoilDir; ctl.cy = boss.cy - boss.recoil * 0.6; ctl.scale = boss.scale; }
    if (state === 'intro') intro(dt);
    else if (/^phase/.test(state)) fight(dt);
    else if (state === 'victory') victory(dt);
    else if (state === 'defeat') defeat(dt);
    else if (state === 'outro') { outro(); if (exited) return; }
    moveShots(dt);
    const s = dt / 1000;
    parts.each(p => { p.life -= dt; if (p.life <= 0 || p.y > H + 20) { p.on = false; return; } p.vy += p.ay * s; p.x += p.vx * s; p.y += p.vy * s; });
    floats.each(f => { f.life -= dt; f.y -= 30 * s; if (f.life <= 0) f.on = false; });
    for (let i = flashes.length - 1; i >= 0; i--) if ((flashes[i][2] -= dt) <= 0) flashes.splice(i, 1);
    shake = Math.max(0, shake - dt / 300);
  }

  // ——— Rendu ———
  function text(str, x, y, color, align = 'center') { g.textAlign = align; g.fillStyle = color; g.fillText(str, x, y); }
  // Texte qui s’écrit caractère par caractère, avec des glitchs.
  function typed(str, x, y, k, color) {
    const n = Math.floor(str.length * clamp(k)); let out = '';
    for (let i = 0; i < str.length; i++) out += i < n ? (k < 1 && Math.random() < 0.04 && !reducedMotion ? pick(NOISE) : str[i]) : i < n + 3 && k > 0 && k < 1 ? pick(NOISE) : ' ';
    text(out, x, y, color);
  }
  function render() {
    const sx = reducedMotion ? 0 : (Math.random() - 0.5) * 8 * shake, sy = reducedMotion ? 0 : (Math.random() - 0.5) * 8 * shake;
    g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr);
    g.clearRect(-20, -20, W + 40, H + 40);
    g.font = FONT; g.textBaseline = 'middle';
    const fighting = /^phase/.test(state);
    const red = COLORS;
    // Barre de vie du boss
    if (state !== 'outro' && state !== 'idle') {
      const k = state === 'intro' ? span(st, introShort ? 0 : 1600, introShort ? 400 : 2200) : 1;
      typed(hpBar(boss.hp, BOSS.hp, W < 560 ? 10 : 20), W / 2, hpY(), k, boss.hp > BOSS.hp / 2 ? COLORS.hi : red.redHi);
    }
    // Télégraphie : caractères qui « chargent » vers la pupille, repères, ligne d’avertissement.
    if (fighting && attack.mode === 'tele') {
      const p = PATTERNS[attack.name], k = attack.t / p.telegraph, d = eye.drawn, sc = boss.scale;
      const pcx = boss.cx + (d?.gaze[0] || 0) * 0.42 * sc, pcy = boss.cy - (d?.gaze[1] || 0) * 0.2 * sc;
      for (let i = 0; i < 10; i++) {
        const a = i / 10 * Math.PI * 2 + clock / 300, r = (1 - k) * 0.7 * sc + 6;
        text(pick('01*+#'), pcx + Math.cos(a) * r, pcy + Math.sin(a) * r * 0.6, i % 2 ? COLORS.hi : COLORS.g);
      }
      const blink = Math.floor(clock / ATTACKS.laser.warnBlink) % 2 === 0;
      if (attack.s.marks && blink) for (const m of attack.s.marks) text(m.ch, m.x, m.y, COLORS.hi);
      if (attack.s.line != null && blink) { g.globalAlpha = 0.75; text('- '.repeat(Math.ceil(W / (CW * 2))), W / 2, attack.s.line, COLORS.hi); g.globalAlpha = 1; }
    }
    // Laser
    if (clock < laser.until) {
      const k = (clock - laser.at) / ATTACKS.laser.duration;
      g.shadowColor = COLORS.g; g.shadowBlur = 14;
      text('═'.repeat(Math.ceil(W / CW) + 2), W / 2 + (Math.random() - 0.5) * 3, laser.y, k < 0.15 || Math.random() < 0.2 ? COLORS.white : COLORS.hi);
      g.shadowBlur = 0;
    }
    // Balles (floues pendant la pause)
    if (paused && !reducedMotion) g.filter = 'blur(2px)';
    g.textAlign = 'center';
    g.fillStyle = COLORS.hi; bullets.each(b => { if (b.ch === 'o') return; g.fillText(b.ch, b.x, b.y); });
    g.fillStyle = COLORS.g; bullets.each(b => { if (b.ch === 'o') g.fillText(b.ch, b.x, b.y); });
    g.filter = 'none';
    g.fillStyle = COLORS.hi; shots.each(s => g.fillText('|', s.x, s.y));
    parts.each(p => { g.globalAlpha = clamp(p.life / p.max * 1.5); g.fillStyle = p.color; g.fillText(p.ch, p.x, p.y); });
    g.globalAlpha = 1;
    for (const [x, y] of flashes) text(pick('#@%'), x, y, COLORS.white);
    floats.each(f => { g.globalAlpha = clamp(f.life / 500); text(f.text, f.x, f.y, f.crit ? COLORS.white : COLORS.hi); });
    g.globalAlpha = 1;
    // Vaisseau : se compile ligne par ligne, clignote quand il est invulnérable.
    const alive = state !== 'defeat' && state !== 'outro';
    if (alive && player.shown > 0 && !(player.inv > 0 && Math.floor(clock / 80) % 2)) {
      SHIP.forEach((row, i) => {
        const k = clamp(player.shown * 3 - i);
        if (k <= 0) return;
        const shown = k >= 1 ? row : [...row].map(c => (Math.random() < k ? c : pick('01'))).join('');
        text(shown, player.x, player.y + (i - 1) * CH, player.dashT > 0 ? COLORS.white : i === 1 ? COLORS.hi : COLORS.g);
      });
    }
    // Texte central de l’intro
    if (state === 'intro' && !introShort) {
      const y = H * 0.48;
      typed('> PROCESS agent.eye HAS BECOME HOSTILE', W / 2, y, span(st, 700, 1700), COLORS.hi);
      typed('> SURVIVE.', W / 2, y + 22, span(st, 1800, 2200), COLORS.white);
    } else if (state === 'intro') typed('> SURVIVE.', W / 2, H * 0.5, span(st, 100, 600), COLORS.white);
    if (paused) {
      PAUSED.forEach((row, i) => text(row, W / 2, H * 0.45 + i * CH, COLORS.hi));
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
      `│ dégâts reçus   ${String(stats.taken).padStart(16)} │`,
      `│ score          ${String(stats.score).padStart(6, '0').padStart(16)} │`,
      `│ rang           ${rankFor({ accuracy, hitsTaken: stats.taken }).padStart(16)} │`,
      '└─────────────────────────────────┘',
      '', '[Entrée] continuer',
    ];
    g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(W / 2 - 130, H * 0.38 - 14, 260, rows.length * 16 + 12);
    rows.forEach((r, i) => typed(r, W / 2, H * 0.38 + i * 16, span(st, 2300 + i * 80, 2600 + i * 80), i === 6 ? COLORS.white : COLORS.hi));
  }
  function drawDebug() {
    g.strokeStyle = '#ff00ff'; g.lineWidth = 1;
    g.strokeRect(player.x - PLAYER.hitbox.w / 2, player.y - PLAYER.hitbox.h / 2, PLAYER.hitbox.w, PLAYER.hitbox.h);
    bullets.each(b => { g.beginPath(); g.arc(b.x, b.y, b.r, 0, Math.PI * 2); g.stroke(); });
    const d = eye.drawn; if (d) {
      const sc = boss.scale, x = boss.cx + d.gaze[0] * 0.42 * sc, y = boss.cy - d.gaze[1] * 0.2 * sc;
      g.beginPath(); g.ellipse(boss.cx, boss.cy - 0.08 * sc, 1.02 * sc, 0.56 * sc, 0, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ffff00'; g.beginPath(); g.arc(x, y, 0.4 * sc, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#ff0000'; g.beginPath(); g.arc(x, y, (0.24 + 0.44 * d.pupil) * 0.4 * sc, 0, Math.PI * 2); g.stroke();
    }
    text(`debug ${state} hp=${boss.hp} balles=${bullets.count()} ${invincible ? 'INVINCIBLE' : ''} [1/2/3] phase [I] invincible`, 8, hpY() + 22, '#ff00ff', 'left');
  }
  let hudAt = 0;
  function drawHud() {
    if (clock - hudAt < 100) return; hudAt = clock;
    const v = hudFields({ ...stats, lives: player.lives, phase: phaseFor(boss.hp), ms: stats.ms });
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
  function setPaused(p) {
    if (paused === p || !['intro', 'phase1', 'phase2', 'phase3', 'transition2'].includes(state)) return;
    paused = p; if (p) { showMenu('pause'); sfx.drone(0); for (const k in keys) keys[k] = false; } else { hideMenu(); if (state !== 'intro') sfx.drone(phaseFor(boss.hp)); }
  }
  function quit() { paused = false; hideMenu(); outroMode = 'quit'; go('outro'); }
  function retry() { hideMenu(); reset(); introShort = true; go('intro'); logLine('[ INFO ] respawn player.exe'); }
  menu.addEventListener('click', e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'resume') setPaused(false); else if (m === 'quit') quit(); else if (m === 'retry') retry();
  });
  ctlBar.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b;
    if (b === 'pause') setPaused(!paused); else if (b === 'mute') { sfx.setMuted(!sfx.muted); syncMute(); }
  });

  // ——— Entrées ———
  const MAP = { arrowleft: 'left', a: 'left', q: 'left', arrowright: 'right', d: 'right', arrowup: 'up', w: 'up', z: 'up', arrowdown: 'down', s: 'down', ' ': 'fire' };
  function onKey(e) {
    if (exited) return;
    const k = e.key.toLowerCase(), down = e.type === 'keydown';
    // Le jeu garde toutes les touches pour lui (Échap ne ferme plus la vue, Espace n’écrit pas dans le terminal).
    if (k === 'tab' || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.('.boss-menu, .boss-ctl') && (k === 'enter' || k === ' ') && down) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (!down) { if (MAP[k]) keys[MAP[k]] = false; return; }
    if (k === 'escape') {
      if (state === 'defeat') quit(); else if (state === 'victory') finishVictory(); else if (state !== 'outro') setPaused(!paused);
      return;
    }
    if (paused) { if (k === 'q' || k === 'x') quit(); return; }
    if (k === 'm') { sfx.setMuted(!sfx.muted); syncMute(); return; }
    if (state === 'defeat' && k === 'r' && !menu.hidden) { retry(); return; }
    if (state === 'victory' && scoreShown && (k === 'enter' || k === ' ')) { finishVictory(); return; }
    if (k === 'shift' && player.dashCd <= 0 && /^phase/.test(state)) { player.dashT = PLAYER.dashMs; player.dashCd = PLAYER.dashCooldown; player.inv = Math.max(player.inv, PLAYER.dashIframes); }
    if (debug) {
      if (k === 'i') invincible = !invincible;
      if (k === '1' || k === '2' || k === '3') { boss.hp = Number(k) === 1 ? BOSS.hp : BOSS.phases[Number(k) - 2].until; const n = afterHit(state, boss.hp); if (n !== state) go(n); }
    }
    if (MAP[k]) { keys[MAP[k]] = true; pointer.on = false; }
  }
  const onPointer = e => {
    const r = canvas.getBoundingClientRect();
    if (e.type === 'pointerdown') { if (state === 'victory' && scoreShown) { finishVictory(); return; } }
    if (e.pointerType !== 'mouse' && e.type === 'pointermove' && !e.buttons) return;
    pointer.on = true; pointer.x = e.clientX - r.left;
  };
  const onLeave = e => { if (e.pointerType !== 'mouse') pointer.on = false; };
  const onHidden = () => { if (document.hidden) setPaused(true); };
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  canvas.addEventListener('pointerdown', onPointer); canvas.addEventListener('pointermove', onPointer);
  canvas.addEventListener('pointerup', onLeave); canvas.addEventListener('pointercancel', onLeave);
  document.addEventListener('visibilitychange', onHidden);

  // ——— Boucle : mises à jour à pas fixe, rendu découplé ———
  function loop(t) {
    if (exited) return;
    frame = requestAnimationFrame(loop);
    now = t; const dt = Math.min(250, last ? t - last : STEP); last = t;
    if (!paused) { acc += dt; while (acc >= STEP && !exited) { update(STEP); acc -= STEP; } }
    if (exited) return;
    render(); drawHud();
  }

  function exit() {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame);
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    document.removeEventListener('visibilitychange', onHidden);
    canvas.remove(); hud.remove(); log.remove(); ctlBar.remove(); menu.remove();
    root.classList.remove('boss-on');
    eye.control(null); sfx.stop();
    if (ownCtx) setTimeout(() => ownCtx.close().catch(() => {}), 1600);
    try { onExit({ victory: outroMode === 'reborn' }); } catch {}
  }

  measure(); reset(); go('intro');
  logLine('[ INFO ] agent.eye: anomalie détectée', 'vx-warn');
  frame = requestAnimationFrame(loop);
  return { stop: () => { if (state !== 'outro') { paused = false; outroMode = 'quit'; state = 'phase1'; go('outro'); } }, get state() { return state; } };
}
