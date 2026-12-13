// CO-110 : easter egg « Brick Eye » — casse-briques ASCII caché dans la vue vocale (« ./breakout » dans le terminal).
// Chargé à la demande par public/voice/voice.js ; rien de ce fichier n’existe tant que le jeu n’est pas lancé.
// Même base que le « Boss Eye » : l’œil de <voice-eye> piloté par eye.control(), calque 2D par-dessus dans la même
// grille de caractères (JetBrains Mono), boucle à pas fixe (60/s) et rendu interpolé, pools d’objets, sons synthétisés,
// apparence du mode édition (look.js), en-tête et combat log du Boss Eye.
// L’œil se cache derrière un mur de briques : on le casse à la raquette, et chaque balle qui touche l’iris (×1) ou la
// pupille (×2) le blesse. Œil crevé = niveau suivant (nouvelle couleur, nouveau mur, balle plus rapide). Dès le
// niveau 2 il cligne (la paupière renvoie la balle sans dégât) et pleure des larmes qui assomment la raquette.
// Commandes : souris / Q D / flèches, Espace ou clic pour lancer, Échap pause, M son.
import { PALETTES, COLORS, EYE_NAMES, RAINBOW, RECORD_LINES } from '../boss-eye/bossConfig.js';
import { createPool } from '../boss-eye/pool.js';
import { createSfx, semitones } from '../boss-eye/sfx.js';
import { loadLook, cssVars } from '../boss-eye/look.js';
import { mmss } from '../boss-eye/rules.js';
import { BREAKOUT, STEEL, colorFor, levelLayout, breakable, ballSpeed, eyeHp, tearDelay, paddleBounce, keepAngle, hitRect, eyeZone, eyeDamage, brickPoints, clearBonus, canGo, pickDrop, best, saveBest, rng } from './rules.js';

const CH = 12, STEP = 1000 / 60;
const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
const FONT = `bold 12px ${MONO}`, BIG = `bold 22px ${MONO}`;
const BRICKS = { 1: '[--]', 2: '[==]', 3: '[##]', [STEEL]: '[▓▓]' };
const EXPLODE = '@#*+:', TRAIL = 'o°·', NOISE = '█▓▒░#@%&$?!<>/\\01';
const CODES = { KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
const DROP_INFO = { W: ['LARGE', '#3bd5ff'], M: ['MULTI', '#ffd23f'], S: ['LENT', '#a56bff'], F: ['FEU', '#ff9f3b'], '+': ['+1 VIE', '#3dff8f'] };
const CONTROLS = [['souris, Q D', 'déplacer la raquette'], ['Espace, clic', 'lancer la balle'], ['iris, pupille', 'blessent l’œil (×1, ×2)'], ['Échap', 'pause          M  son']];
const CONTROLS_TOUCH = [['glisser', 'déplacer la raquette'], ['toucher', 'lancer la balle'], ['iris, pupille', 'blessent l’œil (×1, ×2)']];
const MAX_LIVES = 5, INTRO_MS = 1100, OUTRO_MS = 1100, CLEAR_MS = 2400;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeOut = k => 1 - (1 - clamp(k)) ** 3;
const span = (k, a, b) => clamp((k - a) / (b - a));
const approach = (v, t, rate, dtMs) => v + (t - v) * (1 - Math.exp(-rate * dtMs / 1000));
const pick = s => s[Math.floor(Math.random() * s.length)];
const between = ([a, b]) => a + (b - a) * Math.random();

export function launchBreakout({ root, eye, term, strip, audio = null, reducedMotion = false, debug = false, speak = () => {}, onExit = () => {} }) {
  // ——— DOM : calque de jeu, en-tête (même habillage que le Boss Eye), combat log dans le terminal, menu ———
  const el = (tag, cls, html = '') => Object.assign(document.createElement(tag), { className: cls, innerHTML: html });
  const coarse = !!globalThis.matchMedia?.('(pointer: coarse)').matches;
  const canvas = el('canvas', 'boss-layer'); canvas.setAttribute('aria-label', 'Casse-briques contre l’œil'); canvas.tabIndex = -1;
  eye.after(canvas);
  const g = canvas.getContext('2d');
  const log = el('ol', 'vx-log boss-log'); log.setAttribute('aria-live', 'polite');
  (term.querySelector('.vx-log') || term).after(log);
  const HEART_SVG = '<svg viewBox="0 0 9 8" aria-hidden="true"><path d="M1 0H4V1H5V0H8V1H9V4H8V5H7V6H6V7H5V8H4V7H3V6H2V5H1V4H0V1H1Z"/></svg>';
  const top = el('div', 'boss-top bk-top', `
    <div class="bt-me"><div class="bt-hearts">${HEART_SVG.repeat(MAX_LIVES)}<b class="bt-lives"></b></div><div class="bk-power"></div></div>
    <div class="bt-boss"><div class="bt-name"></div><div class="bt-bar"><s class="bt-lag"></s><s class="bt-hp"></s></div><div class="bt-num"></div></div>
    <div class="bt-side"><div class="bt-score"><b></b><small></small></div><div class="boss-ctl"><button type="button" data-b="pause" aria-label="Pause (Échap)" title="Pause (Échap)"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1h2v8H2zM6 1h2v8H6z"/></svg></button><button type="button" data-b="mute"></button></div></div>`);
  const $ = q => top.querySelector(q), ctlBar = $('.boss-ctl');
  const T = { hearts: [...top.querySelectorAll('.bt-hearts svg')], lives: $('.bt-lives'), power: $('.bk-power'), me: $('.bt-me'), boss: $('.bt-boss'), name: $('.bt-name'), hp: $('.bt-hp'), lag: $('.bt-lag'), num: $('.bt-num'), score: $('.bt-score b'), sub: $('.bt-score small') };
  const menu = el('div', 'boss-menu'); menu.hidden = true;
  root.append(top, menu);
  root.classList.add('boss-on');
  document.activeElement?.blur?.();
  // Apparence du mode édition du Boss Eye (CRT, lueur, filtres) : mêmes réglages, lus ici sans panneau.
  const vis = loadLook(); vis.burst = 0;
  eye.look = vis;
  const crt = !!vis.crt && !reducedMotion;
  root.classList.toggle('boss-crt', crt);
  for (const [k, v] of Object.entries(cssVars(vis, { crt }))) root.style.setProperty(k, v);

  // ——— Son ———
  let ownCtx = null;
  if (!audio) { try { ownCtx = new (globalThis.AudioContext || globalThis.webkitAudioContext)(); } catch {} }
  const actx = audio?.ctx || ownCtx;
  actx?.resume?.().catch(() => {});
  const sfx = createSfx(actx, audio?.output || actx?.destination);
  const muteBtn = ctlBar.querySelector('[data-b=mute]');
  const SPEAKER = '<svg viewBox="0 0 12 10" aria-hidden="true"><path d="M0 3h2l3-3v10L2 7H0z"/>';
  const syncMute = () => { muteBtn.innerHTML = SPEAKER + (sfx.muted ? '<path d="M7 3l4 4M11 3L7 7" stroke="currentColor" stroke-width="1.3" fill="none"/></svg>' : '<path d="M7 3.2q1.3 1.8 0 3.6M9 1.6q2.6 3.4 0 6.8" stroke="currentColor" stroke-width="1.1" fill="none"/></svg>'); muteBtn.setAttribute('aria-pressed', String(!sfx.muted)); muteBtn.setAttribute('aria-label', sfx.muted ? 'Activer le son (M)' : 'Couper le son (M)'); };
  syncMute();

  // ——— Monde ———
  let W = 0, H = 0, dpr = 1, charW = 7, topH = 80, fieldBottom = 0, dirty = true;
  const box = { left: 0, right: 0, ceil: 0, brickTop: 0, bw: 28, bh: BREAKOUT.brick.h, cols: 12, rows: BREAKOUT.brick.rows, paddleY: 0, eyeY: 0, eyeS: 60 };
  const home = () => eye.home || { cx: root.clientWidth / 2, cy: root.clientHeight / 2, scale: 160 };
  const start = home();
  const ctl = eye.control({ cx: start.cx, cy: start.cy, scale: start.scale, rain: 1, rainA: 1, drop: 0, fade: 1, smile: 0, tint: 0, irr: 0 });
  // Œil : position voulue par la logique (x, y, s) et à l’image précédente (interpolation du rendu).
  const ev = { x: start.cx, y: start.cy, s: start.scale, px: start.cx, py: start.cy, ps: start.scale };
  const eyeSt = { hp: 1, max: 1, chip: 1, cool: 0, recoil: 0, nextBlink: 0, nextTear: 0, name: 'ARGUS', hitAt: -1e9 };
  const paddle = { x: 0, px: 0, vx: 0, chars: BREAKOUT.paddle.chars, stun: 0, wide: 0, squash: 0 };
  const pal = { ...PALETTES.green };
  let bricks = [], grid = [], level = 1, lives = BREAKOUT.lives, wallBroken = false;
  const balls = createPool(16, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, tx: [0, 0, 0], ty: [0, 0, 0], ti: 0 }));
  const drops = createPool(8, () => ({ x: 0, y: 0, py: 0, kind: 'W', t: 0 }));
  const tears = createPool(12, () => ({ x: 0, y: 0, py: 0, vx: 0, vy: 0 }));
  const parts = createPool(500, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, ay: 0, life: 0, max: 1, ch: '.', color: '', ramp: '' }));
  const floats = createPool(24, () => ({ x: 0, y: 0, life: 0, text: '', color: '', big: false }));
  const stats = { score: 0, combo: 0, maxCombo: 0, bricks: 0, eyeHits: 0, crits: 0, ms: 0 };
  const power = { slow: 0, fire: 0 };
  const keys = { left: false, right: false };
  const pointer = { x: 0, on: false, at: -1e9 };
  let state = 'intro', st = 0, paused = false, clock = 0, acc = 0, last = 0, frame = 0, alpha = 0, shake = 0, flashT = 0;
  let exited = false, spoke = false, invincible = false, serveOffset = 0, sinceServe = 0, helpShown = true, record = { record: false, best: best() };
  const seed = Math.floor(Math.random() * 0xffffffff);

  function logLine(text, cls = '') {
    const li = el('li', 'vx-line vx-sys ' + cls); li.textContent = text; log.append(li);
    while (log.children.length > 6) log.firstChild.remove();
  }
  function go(next) { if (!canGo(state, next)) return false; state = next; st = 0; return true; }

  // ——— Mesures (seulement quand la taille change) et géométrie du terrain ———
  const ro = new ResizeObserver(() => { dirty = true; });
  ro.observe(root); ro.observe(strip); ro.observe(top);
  function measure() {
    if (!dirty) return; dirty = false;
    const w = root.clientWidth, h = root.clientHeight, d = Math.min(2, globalThis.devicePixelRatio || 1);
    if (w !== W || h !== H || d !== dpr) {
      W = w; H = h; dpr = d; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      g.font = FONT; charW = g.measureText('M').width || 7;
    }
    const rootTop = root.getBoundingClientRect().top, stripTop = strip.getBoundingClientRect().top - rootTop;
    topH = Math.max(0, top.getBoundingClientRect().bottom - rootTop);
    fieldBottom = Math.max(H * 0.6, (stripTop > 0 ? stripTop : H) - 10);
    if (coarse) fieldBottom = Math.max(H * 0.6, fieldBottom - 40);
    geometry();
  }
  // Colonnes figées pour un niveau (le mur ne se recompose pas au redimensionnement), le reste suit la fenêtre.
  const colsFor = () => clamp(Math.floor((W - 24) / (BREAKOUT.brick.chars * charW)), BREAKOUT.brick.minCols, BREAKOUT.brick.maxCols);
  function geometry() {
    box.bw = BREAKOUT.brick.chars * charW;
    const width = box.cols * box.bw;
    box.left = Math.round(W / 2 - width / 2); box.right = box.left + width;
    box.ceil = topH + 10; box.paddleY = fieldBottom - CH;
    const room = box.paddleY - box.ceil - box.rows * box.bh - 150;   // place laissée sous le mur pour jouer
    box.eyeS = clamp(Math.min(home().scale * 0.45, width * 0.26, room / 1.25), 26, 120);
    box.eyeY = box.ceil + 0.55 * box.eyeS + 6;
    box.brickTop = box.eyeY + 0.55 * box.eyeS + 14;
    paddle.x = clamp(paddle.x, box.left + halfPaddle(), box.right - halfPaddle());
  }
  const halfPaddle = () => paddle.chars * charW / 2;
  const brickRect = b => ({ x: box.left + b.c * box.bw, y: box.brickTop + b.r * box.bh, w: box.bw, h: box.bh });
  const eyeX = () => (box.left + box.right) / 2 + (level > 1 ? Math.sin(clock / 1700) * (box.right - box.left) * 0.16 * clamp((level - 1) / 4) : 0);

  // ——— Partie ———
  function applyLevelLook() {
    const color = colorFor(level), p = PALETTES[color];
    Object.assign(pal, p);
    Object.assign(ctl, { tint: level === 1 ? 0 : 1, tintColor: p.rgb || undefined, irr: clamp((level - 1) * 0.2), rain: 1, rainA: 1, red: 0, openMul: 1, smile: 0, gaze: undefined, pupil: undefined });
    eyeSt.name = EYE_NAMES[(level - 1) % EYE_NAMES.length];
  }
  function startLevel(n) {
    level = n; box.cols = colsFor(); box.rows = BREAKOUT.brick.rows + Math.min(3, Math.floor((level - 1) / 3));
    bricks = levelLayout(level, box.cols, box.rows, rng(seed ^ (level * 2654435761))).map(b => ({ ...b, hp0: b.hp, flash: 0 }));
    grid = new Array(box.cols * box.rows).fill(null);
    for (const b of bricks) grid[b.r * box.cols + b.c] = b;
    eyeSt.hp = eyeSt.max = eyeSt.chip = eyeHp(level); eyeSt.cool = 0;
    eyeSt.nextBlink = clock + between(BREAKOUT.eye.blinkMs); eyeSt.nextTear = clock + tearDelay(level);
    wallBroken = false; applyLevelLook(); geometry();
    logLine(`[ INFO ] spawn ${eyeSt.name.toLowerCase()}.proc — niveau ${level}`, level > 1 ? 'vx-warn' : '');
    logLine(`[ INFO ] mur : ${breakable(bricks)} briques${bricks.some(b => b.hp === STEEL) ? ' · acier' : ''}`);
  }
  function reset() {
    Object.assign(stats, { score: 0, combo: 0, maxCombo: 0, bricks: 0, eyeHits: 0, crits: 0, ms: 0 });
    lives = BREAKOUT.lives; power.slow = power.fire = 0; paddle.wide = 0; paddle.stun = 0; paddle.chars = BREAKOUT.paddle.chars;
    record = { record: false, best: best() }; spoke = false;
    for (const p of [balls, drops, tears, parts, floats]) p.clear();
    paddle.x = paddle.px = W / 2;
    startLevel(1); helpShown = true;
  }
  function serve() {
    balls.clear(); drops.clear(); tears.clear();
    power.slow = power.fire = 0; serveOffset = (Math.random() < 0.5 ? -1 : 1) * halfPaddle() * 0.3; sinceServe = 0;
    stats.combo = 0; go('serve');
  }
  function launch() {
    if (state !== 'serve' || paused) return;
    const v = paddleBounce(serveOffset / halfPaddle(), ballSpeed(level));
    const x = paddle.x + serveOffset, y = box.paddleY - 4 - BREAKOUT.ball.r;
    spawnBall(x, y, v.vx, v.vy);
    helpShown = false; sfx.play('ready'); sfx.drone(tier()); go('play');
  }
  const tier = () => Math.min(3, 1 + Math.floor((level - 1) / 2));
  function spawnBall(x, y, vx, vy) {
    return balls.spawn(b => { Object.assign(b, { x, y, px: x, py: y, vx, vy, ti: 0 }); b.tx.fill(x); b.ty.fill(y); });
  }

  // Effets : particules, textes flottants, éclats.
  function spark(x, y, vx, vy, ay, life, ch, color, ramp = '') { parts.spawn(p => Object.assign(p, { x, y, px: x, py: y, vx, vy, ay, life, max: life, ch, color, ramp })); }
  function burst(x, y, ch, color, speed = 140, life = 600, ay = 260, ramp = '') {
    const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
    spark(x, y, Math.cos(a) * v, Math.sin(a) * v, ay, life, ch, color, ramp);
  }
  function blast(x, y, color, n = 16, speed = 220, life = 320) {
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; spark(x, y, Math.cos(a) * speed, Math.sin(a) * speed, 0, life, '@', typeof color === 'function' ? color(i) : color, EXPLODE); }
  }
  function float(x, y, text, color, big = false) { floats.spawn(f => Object.assign(f, { x, y, text, color, big, life: big ? 1400 : 800 })); }
  const kick = v => { shake = Math.min(1.2, Math.max(shake, v)); };
  function shockwave(x, y) { if (reducedMotion) return; ctl.shockX = x; ctl.shockY = y; ctl.shockAt = globalThis.performance?.now() ?? 0; }
  const rowColor = r => RAINBOW[r % RAINBOW.length];

  // ——— Briques ———
  function hitBrick(b) {
    if (b.hp === STEEL) { b.flash = 90; sfx.play('ricochet'); return; }
    b.hp--; b.flash = 110;
    const rc = brickRect(b), cx = rc.x + rc.w / 2, cy = rc.y + rc.h / 2;
    if (b.hp > 0) { sfx.play('hit', semitones(Math.min(12, stats.combo)) * 0.8); spark(cx, cy, 0, -30, 0, 200, '*', COLORS.white); return; }
    grid[b.r * box.cols + b.c] = null;
    stats.combo++; stats.maxCombo = Math.max(stats.maxCombo, stats.combo); stats.bricks++; sinceServe++;
    const pts = brickPoints(b.hp0, stats.combo); stats.score += pts;
    sfx.play('hit', semitones(Math.min(14, stats.combo)));
    const color = rowColor(b.r);
    for (const ch of BRICKS[b.hp0]) burst(cx, cy, ch, color, 150, 650, 320);
    blast(cx, cy, color, 8, 120, 220);
    if (stats.combo >= 5 && stats.combo % 5 === 0) float(cx, cy - 8, `combo ×${stats.combo}`, COLORS.white);
    else float(cx, cy - 6, '+' + pts, color);
    if (Math.random() < BREAKOUT.drops.chance) drops.spawn(d => Object.assign(d, { x: cx, y: cy, py: cy, kind: pickDrop(), t: 0 }));
    if (!wallBroken && breakable(bricks) === 0) {
      wallBroken = true; stats.score += BREAKOUT.score.clear; sfx.play('pickup');
      float((box.left + box.right) / 2, box.brickTop + 20, `MUR DÉTRUIT +${BREAKOUT.score.clear}`, COLORS.white, true);
      logLine('[ OK ] mur détruit — l’œil est à découvert', 'vx-ok');
    }
  }
  function brickCollide(b) {
    const r = BREAKOUT.ball.r, c0 = Math.floor((b.x - r - box.left) / box.bw), c1 = Math.floor((b.x + r - box.left) / box.bw);
    const r0 = Math.floor((b.y - r - box.brickTop) / box.bh), r1 = Math.floor((b.y + r - box.brickTop) / box.bh);
    let best = null, bestBrick = null;
    for (let rr = Math.max(0, r0); rr <= Math.min(box.rows - 1, r1); rr++) for (let cc = Math.max(0, c0); cc <= Math.min(box.cols - 1, c1); cc++) {
      const br = grid[rr * box.cols + cc]; if (!br || br.hp <= 0) continue;
      const h = hitRect(b.x, b.y, r, brickRect(br)); if (!h) continue;
      // Balle de feu : traverse et casse tout (sauf l’acier, qui la renvoie).
      if (power.fire > 0 && br.hp !== STEEL) { br.hp = 1; hitBrick(br); continue; }
      if (!best || h.depth > best.depth) { best = h; bestBrick = br; }
    }
    if (!best) return;
    if (best.axis === 'x') { if (best.dir * b.vx < 0) b.vx = -b.vx; b.x += best.dir * best.depth; }
    else { if (best.dir * b.vy < 0) b.vy = -b.vy; b.y += best.dir * best.depth; }
    hitBrick(bestBrick);
  }

  // ——— Œil ———
  function eyeCollide(b) {
    if (state !== 'play') return;
    const r = BREAKOUT.ball.r, d = eye.drawn, open = d ? d.open : 1, s = ev.s;
    const a = 0.95 * s + r, bb = Math.max(0.12, 0.46 * open) * s + r, cx = ev.x, cy = ev.y;
    const ex = (b.x - cx) / a, ey = (b.y - cy) / bb, k = ex * ex + ey * ey;
    if (k >= 1) return;
    let nx = ex / a, ny = ey / bb; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const dot = b.vx * nx + b.vy * ny;
    if (dot < 0) { b.vx -= 2 * dot * nx; b.vy -= 2 * dot * ny; }
    const sq = Math.sqrt(k) || 1; b.x = cx + ex / sq * a * 1.01; b.y = cy + ey / sq * bb * 1.01;
    if (clock < eyeSt.cool) return;
    eyeSt.cool = clock + BREAKOUT.eye.hitCooldownMs;
    const disc = eye.pupilDisc?.();
    const zone = eyeZone(b.x - nx * r, b.y - ny * r, { pupil: disc || { x: cx, y: cy, r: 0.15 * s }, irisR: 0.4 * s + r, open, closure: d?.closure || 0 });
    const dmg = eyeDamage(zone);
    if (!dmg) {
      sfx.play(zone === 'lid' ? 'absorb' : 'ricochet');
      if (zone === 'lid') float(b.x, b.y + 14, 'bloqué', pal.dim);
      return;
    }
    eyeSt.hp = Math.max(0, eyeSt.hp - dmg); eyeSt.hitAt = clock; eyeSt.recoil = 6;
    stats.eyeHits++; if (zone === 'pupil') stats.crits++;
    const pts = BREAKOUT.score.eye * dmg * (1 + Math.floor(stats.combo / 10)); stats.score += pts;
    flashT = 140; kick(zone === 'pupil' ? 0.6 : 0.3);
    sfx.play(zone === 'pupil' ? 'crit' : 'hit', zone === 'pupil' ? 1 : 0.7); sfx.duck(0.3, 180);
    float(b.x, b.y + 16, zone === 'pupil' ? `CRITIQUE −${dmg}` : `−${dmg}`, zone === 'pupil' ? COLORS.white : pal.hi, zone === 'pupil');
    blast(b.x, b.y, zone === 'pupil' ? COLORS.white : pal.hi, zone === 'pupil' ? 18 : 10, 200, 300);
    if (zone === 'pupil') shockwave(b.x, b.y);
    logLine(`[ HIT ] ${zone === 'pupil' ? 'pupille' : 'iris'} −${dmg} · œil ${eyeSt.hp}/${eyeSt.max}`, zone === 'pupil' ? 'vx-ok' : '');
    if (eyeSt.hp <= 0) clearLevel();
  }
  function clearLevel() {
    if (!go('clear')) return;
    const bonus = clearBonus(level, lives); stats.score += bonus;
    sfx.play('crack'); sfx.play('win'); sfx.drone(0); kick(1);
    shockwave(ev.x, ev.y); blast(ev.x, ev.y, i => RAINBOW[i % RAINBOW.length], 32, 320, 600);
    for (let i = 0; i < 40; i++) burst(ev.x, ev.y, pick('01#*+'), pal.hi, 260, 1000, 200);
    balls.each(b => { blast(b.x, b.y, COLORS.white, 6, 100, 200); b.on = false; }); tears.clear();
    float(ev.x, ev.y + ev.s * 0.8, `ŒIL CREVÉ +${bonus}`, COLORS.white, true);
    logLine(`[ OK ] ${eyeSt.name.toLowerCase()}.proc terminé — niveau ${level} +${bonus}`, 'vx-ok');
    eye.gaze.track(null);
  }
  function eyeLife(dt) {
    // Il suit la balle la plus basse (la plus menaçante pour la raquette).
    let low = null; balls.each(b => { if (!low || b.y > low.y) low = b; });
    if (low) eye.gaze.track(clamp((low.x - ev.x) / ((box.right - box.left) * 0.5), -1, 1), -clamp((low.y - ev.y) / (H * 0.55), -1, 1));
    else eye.gaze.track(clamp((paddle.x - ev.x) / ((box.right - box.left) * 0.5), -1, 1), -1);
    if (state !== 'play') return;
    if (level >= 2 && clock >= eyeSt.nextBlink) { eye.gaze.blink(); eyeSt.nextBlink = clock + between(BREAKOUT.eye.blinkMs) / Math.min(2, 1 + (level - 2) * 0.15); }
    if (clock >= eyeSt.nextTear) {
      eyeSt.nextTear = clock + tearDelay(level);
      const p = eye.pupilDisc?.() || { x: ev.x, y: ev.y }, v = BREAKOUT.tears.speed + BREAKOUT.tears.perLevel * (level - 2);
      const spread = level >= 5 ? [-1, 0, 1] : [0];
      for (const k of spread) tears.spawn(t => Object.assign(t, { x: p.x, y: p.y + 6, py: p.y + 6, vx: k * 55, vy: v }));
      sfx.play('teleport');
    }
  }

  // ——— Raquette, balles, bonus, larmes ———
  function movePaddle(dt) {
    paddle.px = paddle.x;
    paddle.wide = Math.max(0, paddle.wide - dt); paddle.stun = Math.max(0, paddle.stun - dt);
    paddle.chars = approach(paddle.chars, paddle.wide > 0 ? BREAKOUT.paddle.wide : BREAKOUT.paddle.chars, 10, dt);
    paddle.squash = Math.max(0, paddle.squash - dt);
    const lo = box.left + halfPaddle(), hi = box.right - halfPaddle();
    if (paddle.stun > 0) { paddle.vx = 0; paddle.x = clamp(paddle.x, lo, hi); return; }
    const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), s = dt / 1000;
    if (dir) { pointer.on = false; paddle.vx = approach(paddle.vx, dir * BREAKOUT.paddle.speed, 22, dt); paddle.x += paddle.vx * s; }
    else if (pointer.on) { const nx = approach(paddle.x, pointer.x, 30, dt); paddle.vx = (nx - paddle.x) / s; paddle.x = nx; }
    else { paddle.vx = approach(paddle.vx, 0, 22, dt); paddle.x += paddle.vx * s; }
    paddle.x = clamp(paddle.x, lo, hi);
  }
  function moveBalls(dt) {
    const r = BREAKOUT.ball.r, target = ballSpeed(level, power.slow > 0) * (1 + Math.min(0.2, sinceServe * 0.004));
    balls.each(b => {
      b.px = b.x; b.py = b.y;
      b.tx[b.ti] = b.x; b.ty[b.ti] = b.y; b.ti = (b.ti + 1) % b.tx.length;
      const sp = Math.hypot(b.vx, b.vy) || 1, k = target / sp; b.vx *= k; b.vy *= k;
      const dist = target * dt / 1000, n = Math.max(1, Math.ceil(dist / 4));
      for (let i = 0; i < n && b.on; i++) {
        b.x += b.vx * dt / 1000 / n; b.y += b.vy * dt / 1000 / n;
        if (b.x - r < box.left) { b.x = box.left + r; b.vx = Math.abs(b.vx); }
        else if (b.x + r > box.right) { b.x = box.right - r; b.vx = -Math.abs(b.vx); }
        if (b.y - r < box.ceil) { b.y = box.ceil + r; b.vy = Math.abs(b.vy); }
        eyeCollide(b); if (!b.on || state !== 'play') return;
        brickCollide(b);
        const hp = halfPaddle(), py = box.paddleY;
        if (b.vy > 0 && b.y + r >= py - 4 && b.y - r <= py + 5 && b.x >= paddle.x - hp - r && b.x <= paddle.x + hp + r) {
          const v = paddleBounce((b.x - paddle.x) / hp + paddle.vx / 6000, target);
          b.vx = v.vx; b.vy = v.vy; b.y = py - 4 - r; paddle.squash = 120;
          sfx.play('ding', 0.5 + 0.02 * Math.min(10, stats.combo)); stats.combo = 0;
        }
        if (b.y - r > fieldBottom + 6) {
          if (invincible) { b.y = fieldBottom - r; b.vy = -Math.abs(b.vy); }
          else { b.on = false; for (let j = 0; j < 8; j++) burst(b.x, fieldBottom, '·', COLORS.redHi, 120, 500, -60); }
        }
      }
      if (b.on) { const v = keepAngle(b.vx, b.vy); b.vx = v.vx; b.vy = v.vy; }
    });
    if (state === 'play' && balls.count() === 0) loseBall();
  }
  function loseBall() {
    lives--; stats.combo = 0; sfx.play('hurt'); sfx.duck(0.4, 300); kick(0.7); flashT = 0;
    logLine(lives > 0 ? `[ DMG ] balle perdue — ${lives} vie${lives > 1 ? 's' : ''}` : '[ FAIL ] raquette.exe not responding', 'vx-warn');
    if (lives <= 0) { defeat(); return; }
    paddle.wide = 0; serve();
  }
  function multiBall() {
    const src = []; balls.each(b => { if (src.length < 3) src.push(b); });
    for (const b of src) for (const a of [-0.45, 0.45]) {
      if (balls.count() >= 12) return;
      const c = Math.cos(a), s = Math.sin(a), v = keepAngle(b.vx * c - b.vy * s, b.vx * s + b.vy * c);
      spawnBall(b.x, b.y, v.vx, v.vy);
    }
  }
  function moveDrops(dt) {
    const s = dt / 1000, hp = halfPaddle();
    drops.each(d => {
      d.py = d.y; d.y += BREAKOUT.drops.fall * s; d.t += dt;
      if (d.y >= box.paddleY - 6 && d.y <= box.paddleY + 6 && Math.abs(d.x - paddle.x) <= hp + charW * 1.5) {
        d.on = false; sfx.play('pickup');
        const [label, color] = DROP_INFO[d.kind];
        if (d.kind === 'W') paddle.wide = BREAKOUT.drops.wideMs;
        else if (d.kind === 'M') multiBall();
        else if (d.kind === 'S') power.slow = BREAKOUT.drops.slowMs;
        else if (d.kind === 'F') power.fire = BREAKOUT.drops.fireMs;
        else lives = Math.min(MAX_LIVES, lives + 1);
        float(paddle.x, box.paddleY - 24, label, color, true);
        for (let i = 0; i < 10; i++) burst(d.x, d.y, '+', color, 140, 500, 0);
        logLine(`[ PWR ] ${label.toLowerCase()}`);
      } else if (d.y > fieldBottom + 10) d.on = false;
    });
  }
  function moveTears(dt) {
    const s = dt / 1000, hp = halfPaddle();
    tears.each(t => {
      t.py = t.y; t.x += t.vx * s; t.y += t.vy * s;
      if (t.y >= box.paddleY - 4 && t.y <= box.paddleY + 6 && Math.abs(t.x - paddle.x) <= hp) {
        t.on = false;
        if (invincible) return;
        paddle.stun = BREAKOUT.paddle.stunMs; stats.combo = 0; sfx.play('shieldBreak'); kick(0.5);
        for (let i = 0; i < 12; i++) burst(t.x, box.paddleY, '~', pal.hi, 160, 500, 100);
        float(paddle.x, box.paddleY - 22, 'ÉBLOUI', pal.hi);
        logLine('[ WARN ] raquette éblouie', 'vx-warn');
      } else if (t.y > fieldBottom + 10) t.on = false;
    });
  }

  // ——— Fin de partie, sortie ———
  function defeat() {
    if (!go('defeat')) return;
    balls.clear(); drops.clear(); tears.clear();
    sfx.drone(0); sfx.play('lose');
    record = saveBest({ score: stats.score, level });
    if (record.record) logLine(`[ OK ] nouveau record : ${stats.score}`, 'vx-ok');
    for (let i = 0; i < 30; i++) burst(paddle.x, box.paddleY, '<=>'[i % 3], pal.hi, 220, 1200);
    logLine('>> trop lent.', 'vx-warn');
  }
  function retry() { hideMenu(); reset(); serve(); logLine('[ INFO ] respawn raquette.exe'); }
  function quit() { paused = false; hideMenu(); go('outro'); }
  let outroFrom = null;
  function outro() {
    if (st <= STEP) {
      outroFrom = { cx: ev.x, cy: ev.y, scale: ev.s, tint: ctl.tint || 0, irr: ctl.irr || 0, smile: ctl.smile || 0 };
      root.classList.remove('boss-on', 'boss-crt'); log.remove(); top.remove(); hideMenu();
      balls.clear(); drops.clear(); tears.clear(); sfx.drone(0); eye.gaze.track(null);
      ctl.gaze = undefined; ctl.pupil = undefined; ctl.openMul = 1;
    }
    const h = home(), k = st / OUTRO_MS, m = easeOut(k);
    ev.x = lerp(outroFrom.cx, h.cx, m); ev.y = lerp(outroFrom.cy, h.cy, m); ev.s = lerp(outroFrom.scale, h.scale, m);
    ctl.tint = outroFrom.tint * (1 - m); ctl.irr = outroFrom.irr * (1 - m); ctl.smile = outroFrom.smile * (1 - m);
    if (record.record && st > 500 && !spoke) { spoke = true; try { speak(pick(RECORD_LINES)); } catch {} }
    if (k >= 1) exit();
  }

  // ——— Pas de logique ———
  function update(dt) {
    clock += dt; st += dt;
    measure();
    ev.px = ev.x; ev.py = ev.y; ev.ps = ev.s;
    eyeSt.recoil *= 0.85;
    if (state === 'outro') { outro(); if (exited) return; }
    else if (state === 'intro') {
      const k = easeOut(st / INTRO_MS);
      ev.x = lerp(start.cx, eyeX(), k); ev.y = lerp(start.cy, box.eyeY, k); ev.s = lerp(start.scale, box.eyeS, k);
      if (st >= INTRO_MS) { sfx.play('start'); serve(); }
    } else {
      ev.x = eyeX(); ev.y = box.eyeY - eyeSt.recoil + Math.sin(clock / 900) * 2; ev.s = box.eyeS;
    }
    if (state === 'serve' || state === 'play') { stats.ms += dt; movePaddle(dt); }
    if (state === 'serve') {
      eyeLife(dt);
      if (st > 6000 && !helpShown && !coarse) helpShown = true;   // rappel des commandes si l’on tarde à relancer
    }
    if (state === 'play') {
      power.slow = Math.max(0, power.slow - dt); power.fire = Math.max(0, power.fire - dt);
      eyeLife(dt); moveBalls(dt); moveDrops(dt); moveTears(dt);
    }
    if (state === 'clear') {
      // L’œil se ferme, change de couleur paupière close, puis rouvre sur le niveau suivant.
      ctl.openMul = st < CLEAR_MS / 2 ? lerp(1, 0.05, easeOut(st / 700)) : lerp(0.05, 1, easeOut((st - CLEAR_MS / 2) / 600));
      if (st >= CLEAR_MS / 2 && st - dt < CLEAR_MS / 2) { startLevel(level + 1); ctl.openMul = 0.05; }
      if (st >= CLEAR_MS) { ctl.openMul = 1; serve(); }
    }
    if (state === 'defeat') {
      // Il te regarde fixement et sourit.
      ctl.gaze = [clamp((paddle.x - ev.x) / ((box.right - box.left) * 0.5), -1, 1), -1]; ctl.pupil = 0.18;
      ctl.smile = easeOut(span(st, 200, 1100)); ctl.openMul = lerp(1, 0.85, ctl.smile);
      if (st >= 1600 && menu.hidden) showMenu('end');
    }
    const s = dt / 1000;
    parts.each(p => { p.life -= dt; if (p.life <= 0 || p.y > H + 20) { p.on = false; return; } p.px = p.x; p.py = p.y; p.vy += p.ay * s; p.x += p.vx * s; p.y += p.vy * s; });
    floats.each(f => { f.life -= dt; f.y -= 28 * s; if (f.life <= 0) f.on = false; });
    for (const b of bricks) if (b.flash > 0) b.flash -= dt;
    if (clock - eyeSt.hitAt > 400) eyeSt.chip = Math.max(eyeSt.hp, eyeSt.chip - eyeSt.max * 0.8 * s); else eyeSt.chip = Math.max(eyeSt.chip, eyeSt.hp);
    shake = Math.max(0, shake - dt / 350);
    flashT = Math.max(0, flashT - dt); ctl.flash = flashT > 0 ? 0.35 : 0;
  }

  // ——— Rendu (interpolé) ———
  const ix = o => o.px + (o.x - o.px) * alpha, iy = o => o.py + (o.y - o.py) * alpha;
  function text(str, x, y, color, align = 'center') { g.textAlign = align; g.fillStyle = color; g.fillText(str, x, y); }
  // Un caractère par cellule : les cadres restent alignés même avec des glyphes de police de secours.
  function cells(str, x, y, color) { g.textAlign = 'center'; g.fillStyle = color; let i = 0; for (const ch of str) { if (ch !== ' ') g.fillText(ch, x + (i + 0.5) * charW, y); i++; } }
  function typed(str, x, y, k, color) {
    if (k >= 1) { cells(str, x, y, color); return; }
    const chars = [...str], n = Math.floor(chars.length * clamp(k)); let out = '';
    for (let i = 0; i < chars.length; i++) out += i < n ? chars[i] : i < n + 3 && k > 0 ? NOISE[(i * 7 + Math.floor(clock / 50)) % NOISE.length] : ' ';
    cells(out, x, y, color);
  }
  function panel(rows, cy, title, color = COLORS.hi) {
    const inner = Math.max(...rows.map(([, v]) => v.length)) + 16, w = inner + 2;
    const lines = [`┌─ ${title} ${'─'.repeat(Math.max(0, inner - title.length - 3))}┐`, ...rows.map(([k, v]) => `│ ${k.padEnd(14)} ${v.padEnd(inner - 16)}│`), `└${'─'.repeat(inner)}┘`];
    const left = W / 2 - (w * charW) / 2;
    g.fillStyle = 'rgba(0,0,0,.82)'; g.fillRect(left - 8, cy - 12, w * charW + 16, lines.length * 16 + 8);
    lines.forEach((l, i) => cells(l, left, cy + i * 16, i === 0 || i === lines.length - 1 ? COLORS.mid : color));
  }
  function drawBox(base) {
    const n = Math.ceil((box.right - box.left) / charW);
    // Terrain assombri sous l’œil : la pluie de chiffres reste visible autour, la balle se lit mieux.
    g.globalAlpha = base; g.fillStyle = 'rgba(0,0,0,.62)';
    g.fillRect(box.left - charW, box.brickTop - 6, box.right - box.left + 2 * charW, fieldBottom - box.brickTop + 6);
    g.globalAlpha = 0.55 * base;
    text('┌' + '─'.repeat(n) + '┐', box.left - charW, box.ceil - 4, pal.dim, 'left');
    for (let y = box.ceil + CH - 4; y < fieldBottom; y += CH) { text('│', box.left - charW / 2, y, pal.dim); text('│', box.right + charW / 2, y, pal.dim); }
    g.globalAlpha = 1;
  }
  function drawBricks(base) {
    g.textAlign = 'left';
    for (const b of bricks) {
      if (b.hp <= 0) continue;
      const x = box.left + b.c * box.bw, y = box.brickTop + b.r * box.bh + box.bh / 2;
      g.globalAlpha = base * (b.hp === STEEL ? 0.9 : [0, 0.5, 0.78, 1][b.hp]);
      g.fillStyle = b.flash > 0 ? COLORS.white : b.hp === STEEL ? '#9aa4a0' : rowColor(b.r);
      g.fillText(BRICKS[b.hp], x, y);
    }
    g.globalAlpha = 1;
  }
  function drawPaddle() {
    const x = ix(paddle), n = Math.max(3, Math.round(paddle.chars)), stunned = paddle.stun > 0;
    const body = stunned ? '<' + '·'.repeat(n - 2) + '>' : '<' + '='.repeat(n - 2) + '>';
    const sq = paddle.squash / 120;
    g.save(); g.translate(x, box.paddleY + sq * 2); g.scale(1 + 0.06 * sq, 1 - 0.25 * sq);
    g.shadowColor = pal.c; g.shadowBlur = stunned ? 0 : 8 * vis.glow;
    cells(body, -n * charW / 2, 0, stunned ? (Math.floor(clock / 80) % 2 ? pal.dim : COLORS.white) : paddle.wide > 0 ? COLORS.white : pal.hi);
    g.restore();
    if (state === 'serve') {
      const bx = x + serveOffset, by = box.paddleY - 4 - BREAKOUT.ball.r;
      text('O', bx, by, COLORS.white);
      if (Math.floor(clock / 400) % 2) text('·', bx + serveOffset * 0.25, by - 14, pal.dim);
    }
  }
  function drawBalls() {
    const fire = power.fire > 0;
    balls.each(b => {
      for (let i = 0; i < b.tx.length; i++) {
        const j = (b.ti + b.tx.length - 1 - i) % b.tx.length;
        g.globalAlpha = 0.6 - i * 0.18; text(TRAIL[i], b.tx[j], b.ty[j], fire ? RAINBOW[(i + 1) % 3] : pal.hi);
      }
      g.globalAlpha = 1; g.shadowColor = fire ? '#ff9f3b' : COLORS.white; g.shadowBlur = 10 * vis.glow;
      text(fire ? '@' : 'O', ix(b), iy(b), fire ? RAINBOW[Math.floor(clock / 60) % 3] : COLORS.white);
      g.shadowBlur = 0;
    });
  }
  function drawReport() {
    const rec = record.record ? '★ NOUVEAU' : String(record.best.score).padStart(6, '0') + ` (niv. ${record.best.level})`;
    const rows = [
      '┌─ brick.eye :: GAME OVER ─────────┐',
      `│ niveau atteint ${String(level).padStart(17)} │`,
      `│ temps          ${mmss(stats.ms).padStart(17)} │`,
      `│ briques        ${String(stats.bricks).padStart(17)} │`,
      `│ meilleur combo ${('×' + stats.maxCombo).padStart(17)} │`,
      `│ coups à l’œil  ${`${stats.eyeHits} (${stats.crits} crit.)`.padStart(17)} │`,
      `│ score          ${String(stats.score).padStart(6, '0').padStart(17)} │`,
      `│ record         ${rec.padStart(17)} │`,
      '└──────────────────────────────────┘',
    ];
    const left = W / 2 - 18 * charW, y0 = H * 0.6 - rows.length * 16 - 20;
    g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(left - 10, y0 - 14, 36 * charW + 20, rows.length * 16 + 12);
    rows.forEach((r, i) => typed(r, left, y0 + i * 16, span(st, 500 + i * 80, 800 + i * 80), i === 6 || (i === 7 && record.record) ? COLORS.white : i === 0 ? COLORS.redHi : COLORS.hi));
  }
  // En-tête (DOM) : n’écrit que ce qui change.
  const shown = {};
  const put = (k, v, fn) => { if (shown[k] !== v) { shown[k] = v; fn(v); } };
  function drawTop() {
    if (state === 'outro') return;
    put('name', root.classList.contains('vx-narrow') ? `N${level} · ${eyeSt.name}` : `NIVEAU ${level} · ${eyeSt.name}`, v => { T.name.textContent = v; });
    put('color', pal.c, v => T.boss.style.setProperty('--bt-c', v));
    put('flash', clock - eyeSt.hitAt < 120, v => T.boss.classList.toggle('is-flash', v));
    put('hp', (eyeSt.hp / eyeSt.max).toFixed(3), v => { T.hp.style.transform = `scaleX(${v})`; });
    put('lag', (Math.max(eyeSt.hp, eyeSt.chip) / eyeSt.max).toFixed(3), v => { T.lag.style.transform = `scaleX(${v})`; });
    put('num', `${eyeSt.hp} / ${eyeSt.max} · ${breakable(bricks)} briques`, v => { T.num.textContent = v; });
    put('lives', lives, v => { T.hearts.forEach((h, i) => { h.classList.toggle('is-empty', i >= v); h.style.display = i < Math.max(BREAKOUT.lives, v) ? '' : 'none'; }); T.lives.textContent = String(Math.max(0, v)); });
    put('last', lives === 1 && (state === 'play' || state === 'serve'), v => T.me.classList.toggle('is-last', v));
    const pw = [paddle.wide > 0 && 'large', power.slow > 0 && 'lent', power.fire > 0 && 'feu', paddle.stun > 0 && 'ébloui'].filter(Boolean).join(' · ');
    put('power', pw, v => { T.power.textContent = v; });
    put('score', String(stats.score).padStart(6, '0').replace(/(\d{3})$/, ' $1'), v => { T.score.textContent = v; });
    put('sub', `combo ×${stats.combo} · ${mmss(stats.ms)}`, v => { T.sub.textContent = v; });
  }
  function render() {
    const amp = reducedMotion ? 0 : 5 * shake * vis.shake;
    const sx = amp * (Math.sin(clock * 0.071) + 0.6 * Math.sin(clock * 0.193 + 1)) / 1.6, sy = amp * (Math.cos(clock * 0.083) + 0.6 * Math.sin(clock * 0.151 + 2)) / 1.6;
    if (crt && vis.persist > 0) {
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out';
      g.fillStyle = `rgba(0,0,0,${(1 - vis.persist).toFixed(3)})`; g.fillRect(0, 0, canvas.width, canvas.height); g.globalCompositeOperation = 'source-over';
      g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr);
    } else { g.setTransform(dpr, 0, 0, dpr, sx * dpr, sy * dpr); g.clearRect(-20, -20, W + 40, H + 40); }
    g.font = FONT; g.textBaseline = 'middle';
    ctl.cx = lerp(ev.px, ev.x, alpha); ctl.cy = lerp(ev.py, ev.y, alpha); ctl.scale = lerp(ev.ps, ev.s, alpha);
    drawTop();
    // Terrain : apparaît avec l’intro, s’efface au début de la sortie.
    const base = state === 'intro' ? easeOut(st / INTRO_MS) : state === 'outro' ? 1 - clamp(st / 400) : 1;
    if (base > 0) {
      drawBox(base); drawBricks(base);
      g.globalAlpha = base; if (state !== 'defeat') drawPaddle();
      g.globalAlpha = 1;
    }
    tears.each(t => { g.shadowColor = pal.c; g.shadowBlur = 8 * vis.glow; text('¦', ix(t), iy(t), pal.hi); text('·', ix(t), iy(t) - 9, pal.dim); g.shadowBlur = 0; });
    drawBalls();
    drops.each(d => {
      const [, color] = DROP_INFO[d.kind];
      text(`[${d.kind}]`, d.x, iy(d), Math.floor(d.t / 150) % 2 ? color : COLORS.white);
    });
    parts.each(p => {
      const k = p.life / p.max, ch = p.ramp ? p.ramp[Math.min(p.ramp.length - 1, Math.floor((1 - k) * p.ramp.length))] : p.ch;
      g.globalAlpha = clamp(k * 1.4); text(ch, ix(p), iy(p), p.color);
    });
    g.globalAlpha = 1;
    floats.each(f => {
      g.globalAlpha = clamp(f.life / 300); if (f.big) g.font = BIG;
      text(f.text, f.x, f.y, f.color); g.font = FONT;
    });
    g.globalAlpha = 1;
    const midY = box.brickTop + box.rows * box.bh + (box.paddleY - box.brickTop - box.rows * box.bh) * 0.45;
    if (state === 'serve' && !paused) {
      g.font = BIG; text(level === 1 && stats.bricks === 0 ? 'BRICK.EYE' : `NIVEAU ${level}`, W / 2, midY - 28, pal.hi); g.font = FONT;
      if (Math.floor(clock / 500) % 2 || coarse) text(coarse ? 'touche l’écran pour lancer' : '[Espace] ou clic : lancer', W / 2, midY, COLORS.hi);
      if (helpShown) panel(coarse ? CONTROLS_TOUCH : CONTROLS, midY + 30, 'commandes');
    }
    if (state === 'clear' && st > 300) { g.font = BIG; text(st < CLEAR_MS / 2 ? 'ŒIL CREVÉ' : `NIVEAU ${level}`, W / 2, midY, COLORS.white); g.font = FONT; }
    if (state === 'defeat') drawReport();
    if (paused) {
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 0, W, H);
      g.font = BIG; text('PAUSE', W / 2, H * 0.4, pal.hi); g.font = FONT;
      panel(coarse ? CONTROLS_TOUCH : CONTROLS, H * 0.4 + 30, 'commandes');
    }
    if (debug) {
      g.strokeStyle = '#ff00ff'; g.lineWidth = 1; g.beginPath();
      g.ellipse(ev.x, ev.y, 0.95 * ev.s, 0.46 * (eye.drawn?.open ?? 1) * ev.s, 0, 0, Math.PI * 2); g.stroke();
      text(`niv ${level} · balles ${balls.count()} · ${state}${invincible ? ' · INV' : ''}`, 8, H - 40, '#ff00ff', 'left');
    }
  }

  // ——— Menus (pause, fin) : vrais boutons, pour le tactile et le clavier ———
  function showMenu(kind) {
    menu.innerHTML = kind === 'pause'
      ? '<button type="button" data-m="resume">[Échap] reprendre</button><button type="button" data-m="quit">[Q] quitter</button>'
      : '<button type="button" data-m="retry">[R] rejouer</button><button type="button" data-m="quit">[Échap] quitter</button>';
    menu.hidden = false; menu.dataset.kind = kind;
  }
  function hideMenu() { menu.hidden = true; menu.innerHTML = ''; }
  function releaseInputs() { keys.left = keys.right = false; }
  function setPaused(p) {
    if (paused === p || !['intro', 'serve', 'play', 'clear'].includes(state)) return;
    paused = p;
    if (p) { showMenu('pause'); sfx.drone(0); releaseInputs(); } else { hideMenu(); if (state === 'play') sfx.drone(tier()); last = 0; }
  }
  menu.addEventListener('click', e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'resume') setPaused(false); else if (m === 'quit') quit(); else if (m === 'retry') retry();
  });
  ctlBar.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b;
    if (b === 'pause') setPaused(!paused); else if (b === 'mute') { sfx.setMuted(!sfx.muted); syncMute(); }
  });

  // ——— Entrées ———
  function onKey(e) {
    if (exited) return;
    const k = e.key.toLowerCase(), down = e.type === 'keydown';
    if (k === 'tab' || e.ctrlKey || e.metaKey) return;
    if (e.target?.closest?.('.boss-menu, .boss-ctl') && (k === 'enter' || k === ' ') && down) return;
    // Le jeu garde toutes les touches (Échap ne ferme pas la vue vocale, Espace n’écrit pas dans le terminal).
    e.preventDefault(); e.stopImmediatePropagation();
    const dir = CODES[e.code];
    if (!down) { if (dir) keys[dir] = false; return; }
    if (k === 'escape') { if (state === 'defeat') quit(); else if (state !== 'outro') setPaused(!paused); return; }
    if (paused) { if (k === 'q' || k === 'x') quit(); return; }
    if (dir) keys[dir] = true;
    if (e.repeat) return;
    if (e.code === 'Space' || k === 'enter' || e.code === 'ArrowUp' || e.code === 'KeyW') { launch(); return; }
    if (k === 'm') { sfx.setMuted(!sfx.muted); syncMute(); return; }
    if (state === 'defeat' && k === 'r' && !menu.hidden) { retry(); return; }
    if (debug) {
      if (k === 'i') invincible = !invincible;
      if (k === 'k' && state === 'play') { eyeSt.hp = 0; clearLevel(); }   // crever l’œil (niveau suivant)
      if (k === 'n') for (const b of bricks) if (b.hp > 0 && b.hp !== STEEL) { b.hp = 1; hitBrick(b); }   // casser tout le mur
      if (k === 'b' && state === 'play') multiBall();
      if (k === 'o' && state === 'play') { balls.clear(); lives = 1; loseBall(); }   // fin de partie
    }
  }
  const rel = e => { const r = canvas.getBoundingClientRect(); return e.clientX - r.left; };
  function onPointerDown(e) {
    if (paused || exited) return;
    pointer.x = rel(e); pointer.on = true; pointer.at = clock;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    if (e.button === 0 || e.pointerType !== 'mouse') launch();
  }
  function onPointerMove(e) {
    if (e.pointerType !== 'mouse' && !(e.buttons & 1)) return;
    pointer.x = rel(e); pointer.on = true; pointer.at = clock;
  }
  const onContext = e => e.preventDefault();
  const onHidden = () => { if (document.hidden) setPaused(true); };
  const onBlur = () => releaseInputs();
  globalThis.addEventListener('keydown', onKey, true); globalThis.addEventListener('keyup', onKey, true);
  globalThis.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown); canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('contextmenu', onContext); root.addEventListener('contextmenu', onContext);
  document.addEventListener('visibilitychange', onHidden);

  // ——— Boucle : logique à pas fixe (60/s), rendu interpolé à chaque image ———
  function loop(t) {
    if (exited) return;
    frame = requestAnimationFrame(loop);
    const dt = Math.min(100, last ? t - last : STEP); last = t;
    if (!paused) {
      acc += dt * vis.speed;
      let n = 0;
      while (acc >= STEP && !exited && n++ < 5) { update(STEP); acc -= STEP; }
      if (n >= 5) acc = 0;   // onglet ralenti : pas de rattrapage sans fin
    }
    if (exited) return;
    alpha = paused ? 1 : clamp(acc / STEP);
    render();
  }

  function exit() {
    if (exited) return; exited = true;
    cancelAnimationFrame(frame); ro.disconnect();
    globalThis.removeEventListener('keydown', onKey, true); globalThis.removeEventListener('keyup', onKey, true);
    globalThis.removeEventListener('blur', onBlur);
    root.removeEventListener('contextmenu', onContext);
    document.removeEventListener('visibilitychange', onHidden);
    canvas.remove(); log.remove(); top.remove(); menu.remove();
    for (const k of Object.keys(cssVars(vis))) root.style.removeProperty(k);
    root.classList.remove('boss-on', 'boss-crt');
    eye.gaze.track(null); eye.control(null); sfx.stop();
    if (ownCtx) setTimeout(() => ownCtx.close().catch(() => {}), 1600);
    try { onExit({ score: stats.score, level, record: record.record }); } catch {}
  }

  if (debug) globalThis.__breakout = { get state() { return state; }, get level() { return level; }, get balls() { return balls.count(); }, get bricks() { return breakable(bricks); }, get eye() { return { ...eyeSt }; }, get score() { return stats.score; } };   // ?breakoutdebug : inspection
  measure(); reset(); paddle.x = paddle.px = W / 2; geometry();
  logLine('[ INFO ] agent.eye: mur de briques détecté', 'vx-warn');
  frame = requestAnimationFrame(loop);
  return { stop: () => { if (state !== 'outro') { paused = false; state = 'serve'; go('outro'); } }, get state() { return state; } };
}
