// CO-110 / CO-112 : « IRIS.BREAKER » — casse-briques ASCII caché de la vue vocale (« ./breakout », « ./casse-brique »,
// « ./iris »), sur le moteur commun de l’arcade. L’œil se cache derrière un mur de briques-glyphes : on le casse à la
// raquette, et chaque balle qui touche l’iris (×1) ou la pupille (×2) le blesse. Œil crevé = niveau suivant (nouvelle
// couleur, nouveau mur, balle plus rapide). Briques à rôles : @ explose en chaîne, # acier, 0/1 binaire (s’inverse à chaque
// rebond sur la raquette, cassable à 1), ? surprise, % se divise. Certaines lâchent des lettres : E-Y-E (laser), O-M-N-I
// (aimant), S-C-A-N (une rangée s’efface). L’œil suit la balle, cligne (le mur devient invisible un instant), pleure des
// larmes qui assomment la raquette et la fixe pour la faire fondre au rayon. Combo : ×2, ×3… tant que la balle ne retouche
// pas la raquette. Tous les 5 niveaux, un boss : l’iris est un anneau de briques qui tourne autour de la pupille.
import { launchArcadeGame, COLORS, RAINBOW, createPool, semitones, clamp, lerp, easeOut, approach, mmss } from '../arcade/kit.js';
import { EYE_NAMES } from '../boss-eye/bossConfig.js';
import { BREAKOUT, colorFor, levelLayout, decorate, isBreakable, solidNow, splitBrick, blastNeighbours, scanRow, ballSpeed, eyeHp, tearDelay, paddleBounce, keepAngle, hitRect, eyeZone, eyeDamage, brickPoints, comboMul, clearBonus, pickDrop, rng, addLetter, wordShown, WORDS, isBoss, bossHp, bossNumber, ringLayout, stareDelay, beamSpeed, beamStep, meltedChars } from './rules.js';

const R = BREAKOUT.ball.r, CLEAR_MS = 2600;
const PADDLES = { '<=====>': ['<', '=', '>'], '[#####]': ['[', '#', ']'], '(-----)': ['(', '-', ')'], '▐█████▌': ['▐', '█', '▌'] };
const STYLES = { '[==]': ['[', ']', '-=#'], '▐██▌': ['▐', '▌', '░▓█'], '{##}': ['{', '}', '-=#'], '<-->': ['<', '>', '-=#'] };
const KIND = { steel: ['##', '#9aa4a0'], bomb: ['@@', '#ff5a3b'], gift: ['??', '#ffd23f'], split: ['%%', '#ff8fe0'] };
const DROP_INFO = { W: ['LARGE', '#3bd5ff'], M: ['MULTI', '#ffd23f'], S: ['LENT', '#a56bff'], F: ['FEU', '#ff9f3b'], '+': ['+1 VIE', '#3dff8f'] };
const COMBO_COLORS = ['#9dffc4', '#3bd5ff', '#ffd23f', '#ff9f3b', '#ff3bc8', '#ff3b3b', '#ffffff'];
const FIRE = ['#ffd23f', '#ff9f3b', '#ff3b3b'];

export const BREAKOUT_DEF = {
  id: 'breakout', title: 'IRIS.BREAKER', tag: 'iris.breaker', palette: 'green', lives: BREAKOUT.lives,
  intro: '[ WARN ] agent.eye : mur de briques détecté',
  controls: [['souris, Q D ←→', 'déplacer la raquette'], ['Espace, clic', 'lancer / relâcher la balle'], ['@ # 0/1 ? %', 'bombe, acier, binaire, surprise, scission'], ['E-Y-E O-M-N-I S-C-A-N', 'lettres : laser, aimant, scan'], ['il te fixe', 'bouge, son rayon fait fondre'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['glisser', 'déplacer la raquette'], ['lever le doigt', 'lancer / relâcher la balle'], ['lettres', 'E-Y-E  O-M-N-I  S-C-A-N'], ['il te fixe', 'bouge !']],
  keys: { KeyA: 'left', KeyQ: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' },
  custom: [
    { key: 'paddle', group: 'perso', label: 'raquette', type: 'select', options: Object.keys(PADDLES), def: '<=====>' },
    { key: 'ball', group: 'perso', label: 'balle', type: 'select', options: ['O', '●', '@', '◉', '*'], def: 'O' },
    { key: 'trail', group: 'perso', label: 'traînée', type: 'select', options: ['points', 'glyphes', 'feu', 'aucune'], def: 'points' },
    { key: 'bricks', group: 'perso', label: 'briques', type: 'select', options: Object.keys(STYLES), def: '[==]' },
  ],
  presets: { 'néon': { glow: 1.8, persist: 0.6, paddle: '▐█████▌', ball: '◉', trail: 'feu', bricks: '▐██▌' } },
  create,
};

function create(api) {
  const { g, sfx, ctl, pal, vis, area, eye } = api;
  const box = { left: 0, right: 0, ceil: 0, brickTop: 0, bw: 28, bh: BREAKOUT.brick.h, cols: 12, rows: 6, paddleY: 0, eyeX: 0, eyeY: 0, eyeS: 60, rx: [0, 0], ry: [0, 0] };
  const paddle = { x: 0, px: 0, vx: 0, chars: BREAKOUT.paddle.chars, stun: 0, wide: 0, squash: 0, melt: 0 };
  const balls = createPool(16, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, tr: [], stuck: false, off: 0, hold: 0 }));
  const drops = createPool(12, () => ({ x: 0, y: 0, py: 0, kind: 'W', letter: '', t: 0 }));
  const tears = createPool(16, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0 }));
  const power = { slow: 0, fire: 0, laser: 0, magnet: 0 };
  const eyeSt = { hp: 1, max: 1, chip: 1, cool: 0, recoil: 0, hitAt: -1e9, name: 'ARGUS', nextBlink: 0, nextTear: 0, hide: 0 };
  const stare = { phase: 'idle', t: 0, next: 0, x: 0 };
  const stats = { bricks: 0, maxCombo: 0, eyeHits: 0, crits: 0, words: 0, bosses: 0, chain: 0 };
  let bricks = [], booms = [], level = 1, seed = 0, phase = 'play', phaseT = 0, serving = true, wallBroken = false, boss = false;
  let combo = 0, comboPts = 0, pop = 0, comboFade = 0, lastMul = 1, wordIdx = 0, got = 0, slowT = 0, zoom = null, scanFx = null;
  let spin = [0, 0], regrowT = 0, fwT = 0, usePointer = false, aimX = 0, help = true;

  // ——— Géométrie : mur en cellules de caractères, œil au-dessus (ou au centre de l’anneau pour un boss) ———
  const half = () => paddle.chars * api.charW / 2;
  function geometry() {
    box.bw = BREAKOUT.brick.chars * api.charW; box.bh = Math.round(api.CH * 1.15);
    const width = box.cols * box.bw;
    box.left = Math.round(area.cx - width / 2); box.right = box.left + width;
    box.ceil = area.top + 2; box.paddleY = area.bottom - api.CH * 0.6;
    if (boss) {
      box.eyeS = clamp(Math.min(width * 0.2, area.h * 0.15), 34, 100);
      box.rx[0] = box.eyeS * 1.12 + box.bw * 0.5; box.ry[0] = box.eyeS * 0.62 + box.bh * 0.5;
      box.rx[1] = box.rx[0] + box.bw * 1.2; box.ry[1] = box.ry[0] + box.bh * 2;
      box.eyeY = box.ceil + box.ry[1] + box.bh + 6; box.brickTop = box.eyeY + box.ry[1] + box.bh;
    } else {
      const room = box.paddleY - box.ceil - box.rows * box.bh - 150;
      box.eyeS = clamp(Math.min(width * 0.24, room / 1.25), 26, 110);
      box.eyeY = box.ceil + 0.55 * box.eyeS + 6; box.brickTop = box.eyeY + 0.55 * box.eyeS + 14;
    }
    paddle.x = clamp(paddle.x || area.cx, box.left + half(), box.right - half());
  }
  const ringCount = ring => Math.max(8, Math.floor(Math.PI * 2 / Math.max(box.bw * 1.12 / box.rx[ring], box.bh * 1.25 / box.ry[ring])));
  function rectOf(b) {
    if (b.ring != null) {
      const e = api.eyePos, k = e.s / box.eyeS || 1, a = b.a + spin[b.ring];
      const x = e.x + Math.cos(a) * box.rx[b.ring] * k, y = e.y + Math.sin(a) * box.ry[b.ring] * k;
      return { x: x - box.bw / 2, y: y - box.bh / 2, w: box.bw, h: box.bh };
    }
    return { x: box.left + (b.c + b.off) * box.bw, y: box.brickTop + b.r * box.bh, w: box.bw * b.w, h: box.bh };
  }
  const center = b => { const r = rectOf(b); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; };
  const rowColor = b => b.ring != null ? RAINBOW[(b.slot + b.ring * 3) % RAINBOW.length] : RAINBOW[b.r % RAINBOW.length];
  const eyeX = () => (box.left + box.right) / 2 + (level > 1 && !boss ? Math.sin(api.clock / 1700) * (box.right - box.left) * 0.16 * clamp((level - 1) / 4) : 0);

  // ——— Niveaux ———
  function startLevel(n) {
    level = n; boss = isBoss(level);
    box.cols = clamp(Math.floor(area.w / (BREAKOUT.brick.chars * api.charW)), BREAKOUT.brick.minCols, BREAKOUT.brick.maxCols);
    box.rows = BREAKOUT.brick.rows + Math.min(3, Math.floor((level - 1) / 3));
    geometry();
    const r = rng(seed ^ Math.imul(level, 2654435761));
    bricks = boss ? ringLayout(level, ringCount(0), ringCount(1), r) : decorate(levelLayout(level, box.cols, box.rows, r), level, r);
    for (const b of bricks) { b.hp0 = b.hp; b.flash = 0; }
    booms = []; spin = [0, 0]; regrowT = 0; wallBroken = false;
    eyeSt.hp = eyeSt.max = eyeSt.chip = boss ? bossHp(level) : eyeHp(level); eyeSt.cool = 0; eyeSt.hide = 0;
    eyeSt.name = boss ? `OMNI-${EYE_NAMES[(bossNumber(level) - 1) % EYE_NAMES.length]}` : EYE_NAMES[(level - 1) % EYE_NAMES.length];
    eyeSt.nextBlink = api.clock + api.between(BREAKOUT.eye.blinkMs); eyeSt.nextTear = api.clock + (boss ? 3000 : tearDelay(level));
    stare.phase = 'idle'; stare.next = api.clock + stareDelay(level) * 0.6;
    api.setPalette(boss ? 'red' : colorFor(level));
    Object.assign(ctl, { irr: boss ? 1 : clamp((level - 1) * 0.15), spin: boss ? 1 : undefined, red: 0, openMul: 1, smile: 0, fire: 0, pupil: undefined });
    if (boss) { api.log(`[ WARN ] ${eyeSt.name.toLowerCase()}.proc — BOSS, l’iris tourne`, 'vx-warn'); sfx.play('rage'); api.shockwave(box.eyeX, box.eyeY); }
    else api.log(`[ INFO ] spawn ${eyeSt.name.toLowerCase()}.proc — niveau ${level} · ${bricks.filter(isBreakable).length} briques`, level > 1 ? 'vx-warn' : '');
  }
  function reset() {
    seed = Math.floor(api.rand() * 0xffffffff);
    Object.assign(stats, { bricks: 0, maxCombo: 0, eyeHits: 0, crits: 0, words: 0, bosses: 0 });
    Object.assign(power, { slow: 0, fire: 0, laser: 0, magnet: 0 });
    Object.assign(paddle, { wide: 0, stun: 0, melt: 0, chars: BREAKOUT.paddle.chars, x: area.cx, px: area.cx });
    for (const p of [balls, drops, tears]) p.clear();
    combo = comboPts = 0; wordIdx = got = 0; slowT = 0; api.timeScale = 1; help = true;
    startLevel(1); serve();
  }
  function serve() {
    balls.clear(); tears.clear(); drops.clear();
    power.slow = power.fire = power.laser = 0; paddle.melt = 0; stare.phase = 'idle';
    cashCombo(); phase = 'play'; serving = true;
    spawnBall(paddle.x, box.paddleY - 4 - R, 0, 0, true).off = (api.rand() < 0.5 ? -1 : 1) * half() * 0.3;
  }
  function spawnBall(x, y, vx, vy, stuck = false) {
    return balls.spawn(b => { Object.assign(b, { x, y, px: x, py: y, vx, vy, stuck, off: x - paddle.x, hold: stuck ? Infinity : 0 }); b.tr.length = 0; });
  }
  // Lancer (ou relâcher une balle aimantée) : elle part selon l’endroit de la raquette où elle est posée.
  function launch() {
    let any = false;
    balls.each(b => { if (!b.stuck) return; const v = paddleBounce(b.off / half(), ballSpeed(level)); Object.assign(b, { vx: v.vx, vy: v.vy, stuck: false }); any = true; });
    if (!any) return;
    if (serving) { serving = false; help = false; sfx.play('ready'); sfx.drone(Math.min(3, 1 + Math.floor((level - 1) / 2))); } else sfx.play('shoot', 1.2);
  }

  // ——— Combo : ×2, ×3… tant que la balle ne retouche pas la raquette ———
  function addCombo(pts) {
    combo++; stats.maxCombo = Math.max(stats.maxCombo, combo); comboPts += pts;
    const mul = comboMul(combo);
    if (mul > lastMul) {
      lastMul = mul; pop = 1; api.kick(Math.min(1, 0.2 + mul * 0.07)); sfx.play('superReady');
      if (mul >= 5 && mul % 5 === 0) api.log(`[ OK ] combo ×${mul}`, 'vx-ok');
    }
  }
  function cashCombo() {
    if (comboMul(combo) >= 2) { api.float(paddle.x, box.paddleY - 30, `×${comboMul(combo)} · ${combo} briques · +${comboPts}`, COMBO_COLORS[Math.min(6, comboMul(combo) - 2)], true); comboFade = 600; }
    combo = 0; comboPts = 0; lastMul = 1;
  }

  // ——— Briques ———
  function hitBrick(b) {
    if (solidNow(b)) { b.flash = 90; sfx.play('ricochet', b.kind === 'bin' ? 1.4 : 1); const c = center(b); api.spark(c.x, c.y, 0, -40, 0, 180, b.kind === 'bin' ? '0' : '#', COLORS.white); return; }
    if (--b.hp > 0) { b.flash = 110; sfx.play('hit', semitones(Math.min(12, combo)) * 0.8); const c = center(b); api.spark(c.x, c.y, 0, -30, 0, 200, '*', COLORS.white); return; }
    breakBrick(b);
  }
  function breakBrick(b, whole = false) {
    b.hp = 0;
    const c = center(b), color = KIND[b.kind]?.[1] || rowColor(b), pts = brickPoints(b.hp0, combo + 1) * (boss ? 2 : 1);
    api.score += pts; addCombo(pts); stats.bricks++;
    sfx.play('hit', semitones(Math.min(16, combo)));
    for (const ch of glyph(b)) api.burst(c.x, c.y, ch, color, 150, 650, 320);
    api.blast(c.x, c.y, color, 8, 120, 220);
    api.float(c.x, c.y - 6, comboMul(combo) > 1 ? `+${pts} ×${comboMul(combo)}` : '+' + pts, color);
    if (b.kind === 'bomb') booms.push({ b, t: 90 });
    else if (b.kind === 'split' && !whole) { bricks.push(...splitBrick(b).map(h => ({ ...h, flash: 160 }))); sfx.play('crack'); }
    else if (b.kind === 'gift') drop(c.x, c.y, api.rand() < 0.35 ? 'L' : pickDrop(api.rand));
    if (b.letter) drop(c.x, c.y, 'L');
    else if (b.kind === 'n' && api.rand() < BREAKOUT.drops.chance) drop(c.x, c.y, pickDrop(api.rand));
    if (!boss && !wallBroken && !bricks.some(isBreakable)) wallDown(c.x, c.y);
  }
  function explode(bomb) {
    const c = center(bomb); stats.chain++;
    api.blast(c.x, c.y, i => FIRE[i % 3], 18, 240, 380); api.kick(0.45); sfx.play('boom'); api.flash(60);
    api.burstN(10, c.x, c.y, '@#*', '#ff9f3b', 220, 600, 120);
    for (const nb of blastNeighbours(bricks, bomb, center, box.bw, box.bh)) {
      if (nb.kind === 'steel') { nb.flash = 120; continue; }
      if (--nb.hp <= 0) breakBrick(nb); else nb.flash = 140;
    }
    if (stats.chain >= 3) api.float(c.x, c.y + 14, `CHAÎNE ×${stats.chain}`, '#ff9f3b', true);
  }
  function wallDown(x, y) {
    wallBroken = true; api.score += BREAKOUT.score.clear;
    slowT = BREAKOUT.slowMs; zoom = { x, y }; api.flash(160); api.kick(0.8); sfx.play('massive');
    for (let i = 0; i < api.pCount(80); i++) api.spark(area.left + Math.random() * area.w, area.top - Math.random() * 120, 0, 80 + Math.random() * 200, 260, 1600 + Math.random() * 900, Math.random() < 0.5 ? '0' : '1', Math.random() < 0.2 ? COLORS.white : pal.hi);
    api.float(area.cx, box.brickTop + 20, `MUR DÉTRUIT +${BREAKOUT.score.clear}`, COLORS.white, true);
    api.log('[ OK ] mur détruit — l’œil est à découvert', 'vx-ok');
  }
  function brickCollide(b) {
    let best = null, hit = null;
    for (const br of bricks) {
      if (br.hp <= 0) continue;
      const h = hitRect(b.x, b.y, R, rectOf(br)); if (!h) continue;
      // Laser (E-Y-E) : traverse tout, casse le cassable ; feu : traverse et casse, sauf l’acier et le binaire à 0.
      if (power.laser > 0) { if (isBreakable(br)) breakBrick(br); continue; }
      if (power.fire > 0 && !solidNow(br)) { breakBrick(br); continue; }
      if (!best || h.depth > best.depth) { best = h; hit = br; }
    }
    if (!best) return;
    if (best.axis === 'x') { if (best.dir * b.vx < 0) b.vx = -b.vx; b.x += best.dir * best.depth; }
    else { if (best.dir * b.vy < 0) b.vy = -b.vy; b.y += best.dir * best.depth; }
    hitBrick(hit);
  }

  // ——— Bonus et lettres ———
  function drop(x, y, kind) {
    const letter = kind === 'L' ? WORDS[wordIdx].word[got] : '';
    drops.spawn(d => Object.assign(d, { x, y, py: y, kind, letter, t: 0 }));
  }
  function collect(d) {
    sfx.play('pickup');
    if (d.kind === 'L') {
      const r = addLetter(wordIdx, got, d.letter);
      api.float(paddle.x, box.paddleY - 26, r.done ? r.done.word : d.letter, COLORS.white, true); sfx.play('ding', 1 + got * 0.2);
      wordIdx = r.wordIdx; got = r.got;
      if (r.done) wordPower(r.done);
      return;
    }
    const [label, color] = DROP_INFO[d.kind];
    if (d.kind === 'W') paddle.wide = BREAKOUT.drops.wideMs;
    else if (d.kind === 'M') multiBall();
    else if (d.kind === 'S') power.slow = BREAKOUT.drops.slowMs;
    else if (d.kind === 'F') power.fire = BREAKOUT.drops.fireMs;
    else api.lives++;
    api.float(paddle.x, box.paddleY - 24, label, color, true);
    api.burstN(10, d.x, d.y, '+', color, 140, 500, 0);
    api.log(`[ PWR ] ${label.toLowerCase()}`);
  }
  function wordPower(w) {
    stats.words++; api.score += BREAKOUT.score.word; sfx.play('super'); api.flash(120); api.kick(0.5);
    api.float(area.cx, area.cy, `${w.word.split('').join('-')} · ${w.info}`, COLORS.white, true);
    api.log(`[ PWR ] ${w.word} — ${w.info}`, 'vx-ok');
    if (w.power === 'laser') { power.laser = BREAKOUT.laserMs; sfx.play('laser'); }
    else if (w.power === 'magnet') power.magnet = BREAKOUT.magnetUses;
    else scan();
  }
  // S-C-A-N : la rangée la plus remplie s’efface (l’anneau intérieur pour un boss).
  function scan() {
    const row = boss ? null : scanRow(bricks);
    const hit = bricks.filter(b => isBreakable(b) && (boss ? b.ring === 0 : b.r === row));
    if (!hit.length) return;
    scanFx = { y: center(hit[0]).y, t: 500 }; sfx.play('grid');
    for (const b of hit) breakBrick(b, true);
  }
  function multiBall() {
    if (serving) launch();
    const src = []; balls.each(b => { if (src.length < 3 && !b.stuck) src.push(b); });
    for (const b of src) for (const a of [-0.45, 0.45]) {
      if (balls.count() >= 12) return;
      const c = Math.cos(a), s = Math.sin(a), v = keepAngle(b.vx * c - b.vy * s, b.vx * s + b.vy * c);
      spawnBall(b.x, b.y, v.vx, v.vy);
    }
  }

  // ——— L’œil : collisions (iris ×1, pupille ×2), regard, clignement, larmes, rayon ———
  function eyeCollide(b) {
    const e = api.eyePos, d = eye.drawn, open = d ? d.open : 1, s = e.s;
    const a = 0.95 * s + R, bb = Math.max(0.12, 0.46 * open) * s + R;
    const ex = (b.x - e.x) / a, ey = (b.y - e.y) / bb, k = ex * ex + ey * ey;
    if (k >= 1) return;
    let nx = ex / a, ny = ey / bb; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const dot = b.vx * nx + b.vy * ny;
    if (dot < 0) { b.vx -= 2 * dot * nx; b.vy -= 2 * dot * ny; }
    const sq = Math.sqrt(k) || 1; b.x = e.x + ex / sq * a * 1.01; b.y = e.y + ey / sq * bb * 1.01;
    if (api.clock < eyeSt.cool) return;
    eyeSt.cool = api.clock + BREAKOUT.eye.hitCooldownMs;
    const disc = eye.pupilDisc?.();
    const zone = eyeZone(b.x - nx * R, b.y - ny * R, { pupil: disc || { x: e.x, y: e.y, r: 0.15 * s }, irisR: 0.4 * s + R, open, closure: d?.closure || 0 });
    const dmg = eyeDamage(zone);
    if (!dmg) { sfx.play(zone === 'lid' ? 'absorb' : 'ricochet'); if (zone === 'lid') api.float(b.x, b.y + 14, 'bloqué', pal.dim); return; }
    const crit = zone === 'pupil';
    eyeSt.hp = Math.max(0, eyeSt.hp - dmg); eyeSt.hitAt = api.clock; eyeSt.recoil = 6; stats.eyeHits++; if (crit) stats.crits++;
    const pts = BREAKOUT.score.eye * dmg * comboMul(combo) * (boss ? 2 : 1); api.score += pts;
    api.flash(140); api.kick(crit ? 0.6 : 0.3); sfx.play(crit ? 'crit' : 'hit', crit ? 1 : 0.7); sfx.duck(0.3, 180);
    api.float(b.x, b.y + 16, crit ? `CRITIQUE −${dmg} +${pts}` : `−${dmg} +${pts}`, crit ? COLORS.white : pal.hi, crit);
    api.blast(b.x, b.y, crit ? COLORS.white : pal.hi, crit ? 18 : 10, 200, 300);
    if (crit) api.shockwave(b.x, b.y);
    api.log(`[ HIT ] ${crit ? 'pupille' : 'iris'} −${dmg} · œil ${eyeSt.hp}/${eyeSt.max}`, crit ? 'vx-ok' : '');
    if (eyeSt.hp <= 0) clearLevel();
  }
  function clearLevel() {
    phase = 'clear'; phaseT = 0; fwT = 0;
    const bonus = clearBonus(level, api.lives) + (boss ? BREAKOUT.score.boss * bossNumber(level) : 0); api.score += bonus;
    if (boss) { stats.bosses++; slowT = BREAKOUT.slowMs; zoom = { x: api.eyePos.x, y: api.eyePos.y }; }
    sfx.play('crack'); sfx.play('win'); sfx.drone(0); api.kick(1); api.shockwave(api.eyePos.x, api.eyePos.y);
    api.blast(api.eyePos.x, api.eyePos.y, i => RAINBOW[i % RAINBOW.length], 32, 320, 600);
    balls.each(b => { api.blast(b.x, b.y, COLORS.white, 6, 100, 200); b.on = false; }); tears.clear(); stare.phase = 'idle';
    cashCombo();
    api.float(api.eyePos.x, api.eyePos.y + api.eyePos.s * 0.8, `${boss ? 'BOSS VAINCU' : 'ŒIL CREVÉ'} +${bonus}`, COLORS.white, true);
    api.log(`[ OK ] ${eyeSt.name.toLowerCase()}.proc terminé — niveau ${level} +${bonus}`, 'vx-ok');
  }
  function eyeLife(dt) {
    const e = api.eyePos, w = (box.right - box.left) * 0.5;
    let low = null; balls.each(b => { if (!low || b.y > low.y) low = b; });
    const tx = stare.phase !== 'idle' || !low ? paddle.x : low.x, ty = stare.phase !== 'idle' || !low ? box.paddleY : low.y;
    ctl.gaze = [clamp((tx - e.x) / w, -1, 1), -clamp((ty - e.y) / (area.h * 0.55), -1, 1)];
    if (serving) return;
    // Clignement : le mur devient invisible un instant (contours seuls) — il faut s’en souvenir.
    if ((level >= 2 || boss) && api.clock >= eyeSt.nextBlink) {
      eye.gaze?.blink?.(); eyeSt.hide = BREAKOUT.blink.hideMs; sfx.play('teleport', 0.6);
      eyeSt.nextBlink = api.clock + api.between(BREAKOUT.eye.blinkMs) / Math.min(2, 1 + (level - 2) * 0.12);
    }
    if (api.clock >= eyeSt.nextTear) {
      eyeSt.nextTear = api.clock + (boss ? 2600 : tearDelay(level));
      const p = eye.pupilDisc?.() || { x: e.x, y: e.y }, v = BREAKOUT.tears.speed + BREAKOUT.tears.perLevel * (level - 2);
      for (const k of level >= 5 ? [-1, 0, 1] : [0]) tears.spawn(t => Object.assign(t, { x: p.x, y: p.y + 6, px: p.x, py: p.y + 6, vx: k * 55, vy: v }));
      sfx.play('teleport');
    }
    // Le regard : il fixe la raquette (annonce : regard + rougissement), puis son rayon la fait fondre si l’on reste dessous.
    stare.t += dt;
    if (stare.phase === 'idle' && api.clock >= stare.next) {
      stare.phase = 'aim'; stare.t = 0; stare.x = paddle.x; sfx.play('warn');
      api.float(paddle.x, box.paddleY - 40, '!! IL TE FIXE', COLORS.redHi, true); api.log('[ WARN ] regard verrouillé sur la raquette', 'vx-warn');
    } else if (stare.phase === 'aim') {
      stare.x = beamStep(stare.x, paddle.x, beamSpeed(level) * 1.5, dt);
      if (stare.t >= BREAKOUT.stare.aimMs) { stare.phase = 'beam'; stare.t = 0; sfx.play('laser', 0.6); api.kick(0.3); }
    } else if (stare.phase === 'beam') {
      stare.x = beamStep(stare.x, paddle.x, beamSpeed(level), dt);
      if (Math.abs(stare.x - paddle.x) < half() && !api.invincible) {
        paddle.melt += dt;
        if (Math.random() < 0.3) api.spark(paddle.x + (Math.random() - 0.5) * half() * 2, box.paddleY + 4, 0, 60, 300, 500, Math.random() < 0.5 ? '·' : '\'', FIRE[Math.floor(Math.random() * 3)]);
        if (Math.floor(paddle.melt / BREAKOUT.stare.meltMs) !== Math.floor((paddle.melt - dt) / BREAKOUT.stare.meltMs)) sfx.play('graze');
      }
      if (stare.t >= BREAKOUT.stare.beamMs) { stare.phase = 'idle'; stare.next = api.clock + stareDelay(level); }
    }
    ctl.red = stare.phase === 'aim' ? easeOut(stare.t / BREAKOUT.stare.aimMs) * 0.9 : stare.phase === 'beam' ? 0.9 : 0;
    ctl.pupil = stare.phase === 'beam' ? 0.12 : undefined; ctl.fire = stare.phase === 'beam' ? 0.35 : 0;
  }

  // ——— Pas de logique ———
  function movePaddle(dt) {
    paddle.px = paddle.x;
    paddle.wide = Math.max(0, paddle.wide - dt); paddle.stun = Math.max(0, paddle.stun - dt); paddle.squash = Math.max(0, paddle.squash - dt);
    if (stare.phase !== 'beam') paddle.melt = Math.max(0, paddle.melt - dt * BREAKOUT.stare.meltMs / BREAKOUT.stare.regenMs);
    paddle.chars = approach(paddle.chars, meltedChars(paddle.wide > 0 ? BREAKOUT.paddle.wide : BREAKOUT.paddle.chars, paddle.melt), 10, dt);
    const lo = box.left + half(), hi = box.right - half(), keys = api.keys;
    if (paddle.stun > 0) { paddle.vx = 0; paddle.x = clamp(paddle.x, lo, hi); return; }
    const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0), s = dt / 1000;
    if (dir) { usePointer = false; paddle.vx = approach(paddle.vx, dir * BREAKOUT.paddle.speed, 22, dt); paddle.x += paddle.vx * s; }
    else if (usePointer) { const nx = approach(paddle.x, aimX, 30, dt); paddle.vx = (nx - paddle.x) / s; paddle.x = nx; }
    else { paddle.vx = approach(paddle.vx, 0, 22, dt); paddle.x += paddle.vx * s; }
    paddle.x = clamp(paddle.x, lo, hi);
  }
  function moveBalls(dt) {
    const target = ballSpeed(level, power.slow > 0) * (boss ? 0.92 : 1);
    balls.each(b => {
      b.px = b.x; b.py = b.y;
      b.tr.unshift(b.x, b.y); if (b.tr.length > 12) b.tr.length = 12;
      if (b.stuck) {
        b.x = paddle.x + clamp(b.off, -half() + R, half() - R); b.y = box.paddleY - 4 - R;
        if ((b.hold -= dt) <= 0) launch();
        return;
      }
      const sp = Math.hypot(b.vx, b.vy) || 1, k = target / sp; b.vx *= k; b.vy *= k;
      const n = Math.max(1, Math.ceil(target * dt / 1000 / 4));
      for (let i = 0; i < n && b.on && !b.stuck; i++) {
        b.x += b.vx * dt / 1000 / n; b.y += b.vy * dt / 1000 / n;
        if (b.x - R < box.left) { b.x = box.left + R; b.vx = Math.abs(b.vx); }
        else if (b.x + R > box.right) { b.x = box.right - R; b.vx = -Math.abs(b.vx); }
        if (b.y - R < box.ceil) { b.y = box.ceil + R; b.vy = Math.abs(b.vy); }
        eyeCollide(b); if (phase !== 'play') return;
        brickCollide(b);
        const hp = half(), py = box.paddleY;
        if (b.vy > 0 && b.y + R >= py - 4 && b.y - R <= py + 5 && b.x >= paddle.x - hp - R && b.x <= paddle.x + hp + R) paddleHit(b, target);
        if (b.y - R > area.bottom + 6) {
          if (api.invincible) { b.y = area.bottom - R; b.vy = -Math.abs(b.vy); }
          else { b.on = false; api.burstN(8, b.x, area.bottom, '·', COLORS.redHi, 120, 500, -60); }
        }
      }
      if (b.on && !b.stuck) { const v = keepAngle(b.vx, b.vy); b.vx = v.vx; b.vy = v.vy; }
    });
    if (phase === 'play' && balls.count() === 0) loseBall();
  }
  function paddleHit(b, speed) {
    const v = paddleBounce((b.x - paddle.x) / half() + paddle.vx / 6000, speed);
    b.vx = v.vx; b.vy = v.vy; b.y = box.paddleY - 4 - R; paddle.squash = 120;
    sfx.play('ding', 0.5 + 0.03 * Math.min(10, combo));
    cashCombo(); stats.chain = 0;
    // Binaire : chaque rebond sur la raquette inverse tous les 0/1.
    let flipped = false; for (const br of bricks) if (br.kind === 'bin' && br.hp > 0) { br.bit ^= 1; br.flash = 80; flipped = true; }
    if (flipped) sfx.play('grid');
    if (power.magnet > 0) { power.magnet--; Object.assign(b, { stuck: true, off: b.x - paddle.x, hold: BREAKOUT.magnetHoldMs }); sfx.play('absorb'); }
  }
  function loseBall() {
    api.lives--; cashCombo(); sfx.play('hurt'); sfx.duck(0.4, 300); api.kick(0.7);
    if (api.lives <= 0) {
      api.burstN(30, paddle.x, box.paddleY, '<=>', pal.hi, 220, 1200);
      api.log('[ FAIL ] raquette.exe not responding', 'vx-warn'); api.gameOver('>> trop lent.'); return;
    }
    api.log(`[ DMG ] balle perdue — ${api.lives} vie${api.lives > 1 ? 's' : ''}`, 'vx-warn');
    paddle.wide = 0; power.magnet = 0; serve();
  }
  function moveDrops(dt) {
    const s = dt / 1000, hp = half();
    drops.each(d => {
      d.py = d.y; d.y += BREAKOUT.drops.fall * (d.kind === 'L' ? 0.85 : 1) * s; d.t += dt;
      if (d.y >= box.paddleY - 8 && d.y <= box.paddleY + 6 && Math.abs(d.x - paddle.x) <= hp + api.charW * 1.5) { d.on = false; collect(d); }
      else if (d.y > area.bottom + 10) d.on = false;
    });
  }
  function moveTears(dt) {
    const s = dt / 1000, hp = half();
    tears.each(t => {
      t.px = t.x; t.py = t.y; t.x += t.vx * s; t.y += t.vy * s;
      if (t.y >= box.paddleY - 4 && t.y <= box.paddleY + 6 && Math.abs(t.x - paddle.x) <= hp) {
        t.on = false; if (api.invincible) return;
        paddle.stun = BREAKOUT.paddle.stunMs; sfx.play('shieldBreak'); api.kick(0.5);
        api.burstN(12, t.x, box.paddleY, '~', pal.hi, 160, 500, 100); api.float(paddle.x, box.paddleY - 22, 'ÉBLOUI', pal.hi);
      } else if (t.y > area.bottom + 10) t.on = false;
    });
  }
  function update(dt) {
    phaseT += dt; eyeSt.recoil *= 0.85;
    slowT = Math.max(0, slowT - dt); api.timeScale = slowT > 0 ? BREAKOUT.slowScale : 1;
    pop = Math.max(0, pop - dt / 350); comboFade = Math.max(0, comboFade - dt); eyeSt.hide = Math.max(0, eyeSt.hide - dt);
    if (scanFx && (scanFx.t -= dt) <= 0) scanFx = null;
    for (const b of bricks) if (b.flash > 0) b.flash -= dt;
    for (let i = booms.length - 1; i >= 0; i--) if ((booms[i].t -= dt) <= 0) explode(booms.splice(i, 1)[0].b);
    if (boss) {
      const k = bossNumber(level), [s0, s1] = BREAKOUT.boss.spin;
      spin[0] += s0 * (1 + 0.2 * (k - 1)) * dt / 1000; spin[1] -= s1 * (1 + 0.2 * (k - 1)) * dt / 1000;
      // L’iris se referme : une brique repousse de temps en temps.
      if (phase === 'play' && !serving && (regrowT += dt) >= BREAKOUT.boss.regrowMs) {
        regrowT = 0; const dead = bricks.filter(b => b.hp <= 0 && b.kind !== 'half');
        if (dead.length) { const b = api.pick(dead); b.hp = 1; b.flash = 400; const c = center(b); api.burstN(6, c.x, c.y, '+', pal.hi, 60, 300, 0); }
      }
    }
    movePaddle(dt);
    if (phase === 'play') {
      for (const k of ['slow', 'fire', 'laser']) power[k] = Math.max(0, power[k] - dt);
      eyeLife(dt); moveBalls(dt); moveDrops(dt); moveTears(dt);
    } else if (phase === 'clear') {
      ctl.red = 0; ctl.fire = 0; ctl.pupil = undefined;
      // Feu d’artifice de glyphes, l’œil se ferme, change de couleur paupière close, rouvre sur le niveau suivant.
      if (phaseT < CLEAR_MS * 0.75 && (fwT -= dt) <= 0) {
        fwT = 160; const x = area.left + area.w * (0.15 + 0.7 * Math.random()), y = area.top + area.h * (0.15 + 0.45 * Math.random()), col = RAINBOW[Math.floor(Math.random() * RAINBOW.length)];
        api.blast(x, y, col, 16, 180, 520); api.burstN(14, x, y, '*+✦01@#%', col, 240, 1000, 140); sfx.play('boom', 1.5 + Math.random());
      }
      ctl.openMul = phaseT < CLEAR_MS / 2 ? lerp(1, 0.05, easeOut(phaseT / 700)) : lerp(0.05, 1, easeOut((phaseT - CLEAR_MS / 2) / 600));
      if (phaseT >= CLEAR_MS / 2 && phaseT - dt < CLEAR_MS / 2) { startLevel(level + 1); ctl.openMul = 0.05; }
      if (phaseT >= CLEAR_MS) { ctl.openMul = 1; serve(); }
    }
    if (api.clock - eyeSt.hitAt > 400) eyeSt.chip = Math.max(eyeSt.hp, eyeSt.chip - eyeSt.max * 0.8 * dt / 1000); else eyeSt.chip = Math.max(eyeSt.chip, eyeSt.hp);
  }

  // ——— Rendu ———
  function glyph(b) {
    const [l, r, fills] = STYLES[vis.bricks] || STYLES['[==]'];
    if (b.kind === 'half') return b.off ? '%' + r : l + '%';
    if (b.kind === 'bin') return l + (b.bit ? '11' : '00') + r;
    if (b.letter) return l + '  ' + r;
    if (KIND[b.kind]) return l + KIND[b.kind][0] + r;
    return l + fills[clamp((b.hp || b.hp0) - 1, 0, 2)].repeat(2) + r;
  }
  function drawBricks(fade) {
    const hideK = eyeSt.hide > 0 ? clamp((BREAKOUT.blink.hideMs - eyeSt.hide) / 120) * clamp(eyeSt.hide / 200) : 0;
    for (const b of bricks) {
      if (b.hp <= 0) continue;
      const rc = rectOf(b), y = rc.y + rc.h / 2, str = glyph(b);
      let col = b.flash > 0 ? COLORS.white : KIND[b.kind]?.[1] || rowColor(b);
      if (b.kind === 'bin') col = b.flash > 0 ? COLORS.white : b.bit ? '#3dff8f' : '#2f5a40';
      if (b.kind === 'gift') col = RAINBOW[Math.floor(api.clock / 120 + (b.c ?? b.slot)) % RAINBOW.length];
      if (b.kind === 'bomb' && Math.floor(api.clock / 260) % 2) col = '#ffd23f';
      // Clignement : seuls les points des contours restent.
      if (hideK > 0) { g.globalAlpha = fade * 0.4 * hideK; api.cells('·' + ' '.repeat(str.length - 2) + '·', rc.x, y, pal.dim); g.globalAlpha = fade * (1 - hideK); if (hideK >= 1) continue; }
      else g.globalAlpha = fade * (b.kind === 'n' ? [0, 0.55, 0.8, 1][Math.min(3, b.hp)] : 1);
      if (b.kind === 'bomb' || b.kind === 'gift' || b.letter) api.glow(col, 6);
      api.cells(str, rc.x, y, col);
      if (b.letter) { api.text(WORDS[wordIdx].word[got], rc.x + rc.w / 2, y, Math.floor(api.clock / 300) % 2 ? COLORS.white : '#ffd23f'); }
      api.noGlow();
    }
    g.globalAlpha = fade;
  }
  function drawField(fade) {
    const n = Math.ceil((box.right - box.left) / api.charW), top = box.brickTop - 6;
    g.globalAlpha = fade; g.fillStyle = 'rgba(0,0,0,.62)';
    g.fillRect(box.left - api.charW, top, box.right - box.left + 2 * api.charW, area.bottom - top + 6);
    g.globalAlpha = 0.55 * fade;
    api.text('┌' + '─'.repeat(n) + '┐', box.left - api.charW, box.ceil - 4, pal.dim, 'left');
    for (let y = box.ceil + api.CH - 4; y < area.bottom; y += api.CH) { api.text('│', box.left - api.charW / 2, y, pal.dim); api.text('│', box.right + api.charW / 2, y, pal.dim); }
    g.globalAlpha = fade;
  }
  function drawCombo(fade) {
    const mul = comboMul(combo), show = mul >= 2 ? mul : comboFade > 0 ? lastMul : 0;
    if (show < 2) return;
    const cy = boss ? (box.brickTop + box.paddleY) / 2 : (box.brickTop + box.rows * box.bh + box.paddleY) / 2;
    const col = COMBO_COLORS[Math.min(COMBO_COLORS.length - 1, show - 2)], sh = (2 + show) * (0.3 + pop);
    const sc = 1 + 0.07 * Math.min(show, 12) + 0.4 * pop;
    g.save(); g.translate(area.cx + (Math.random() - 0.5) * sh, cy + (Math.random() - 0.5) * sh); g.scale(sc, sc);
    g.globalAlpha = fade * (mul >= 2 ? 0.5 + 0.4 * pop : comboFade / 600 * 0.5);
    g.font = api.HUGE; api.glow(col, 16); api.text(`×${show}`, 0, 0, col);
    g.font = api.SMALL; api.noGlow(); api.text(`COMBO ${combo || ''}`, 0, api.CH * 2.2, col);
    g.restore(); g.font = api.FONT;
  }
  function drawBeam() {
    if (stare.phase === 'idle' || phase !== 'play') return;
    const p = eye.pupilDisc?.() || { x: api.eyePos.x, y: api.eyePos.y }, aim = stare.phase === 'aim';
    if (aim && Math.floor(api.clock / 90) % 2) return;
    api.glow(COLORS.red, aim ? 4 : 14);
    for (let y = p.y + 10, i = 0; y < box.paddleY - 4; y += api.CH * 0.8, i++) {
      const x = lerp(p.x, stare.x, (y - p.y) / (box.paddleY - p.y));
      g.globalAlpha = aim ? 0.6 : 0.65 + 0.35 * Math.random();
      api.text(aim ? '·' : '║|¦!'[(i + Math.floor(api.clock / 50)) % 4], x + (aim ? 0 : (Math.random() - 0.5) * 3), y, aim ? COLORS.redHi : (i % 2 ? COLORS.red : '#ffd0d0'));
    }
    if (!aim) api.text('▼', stare.x, box.paddleY - 10, COLORS.white);
    g.globalAlpha = 1; api.noGlow();
  }
  function drawPaddle() {
    const x = api.ix(paddle), n = Math.max(3, Math.round(paddle.chars)), stunned = paddle.stun > 0, [l, f, r] = PADDLES[vis.paddle] || PADDLES['<=====>'];
    const body = l + (stunned ? '·' : f).repeat(n - 2) + r, sq = paddle.squash / 120, melting = paddle.melt > 0;
    g.save(); g.translate(x, box.paddleY + sq * 2); g.scale(1 + 0.06 * sq, 1 - 0.25 * sq);
    api.glow(melting ? COLORS.red : pal.c, stunned ? 0 : 8);
    api.cells(body, -n * api.charW / 2, 0, stunned ? (Math.floor(api.clock / 80) % 2 ? pal.dim : COLORS.white) : melting ? FIRE[Math.floor(api.clock / 90) % 3] : paddle.wide > 0 ? COLORS.white : pal.hi);
    g.restore();
    if (power.magnet > 0) api.text('∪'.repeat(power.magnet), x, box.paddleY + api.CH * 0.9, '#3bd5ff');
  }
  function drawBalls() {
    const fire = power.fire > 0, laser = power.laser > 0, style = vis.trail || 'points';
    balls.each(b => {
      const len = laser ? 6 : 3;
      if (style !== 'aucune' || laser) for (let i = 1; i < Math.min(len, b.tr.length / 2); i++) {
        const k = i / len, x = b.tr[i * 2], y = b.tr[i * 2 + 1];
        g.globalAlpha = 0.7 * (1 - k);
        if (laser) api.text('◆', x, y, i % 2 ? '#ff3bc8' : COLORS.white);
        else if (style === 'feu' || fire) api.text('*+·'[i - 1] || '·', x, y, FIRE[(i - 1) % 3]);
        else if (style === 'glyphes') api.text((i + Math.floor(x / 9)) % 2 ? '1' : '0', x, y, pal.c);
        else api.text('o°·'[i - 1] || '·', x, y, pal.hi);
      }
      g.globalAlpha = 1;
      const col = laser ? '#ff3bc8' : fire ? FIRE[Math.floor(api.clock / 60) % 3] : COLORS.white;
      api.glow(col, laser ? 16 : 10); api.text(fire ? '@' : vis.ball || 'O', api.ix(b), api.iy(b), col); api.noGlow();
    });
  }
  function render() {
    const fade = api.fade;
    if (slowT > 0 && zoom) { const z = 1 + 0.05 * Math.sin(Math.PI * slowT / BREAKOUT.slowMs); g.translate(zoom.x, zoom.y); g.scale(z, z); g.translate(-zoom.x, -zoom.y); }
    drawField(fade); drawBricks(fade);
    if (scanFx) { g.globalAlpha = scanFx.t / 500; api.glow(COLORS.white, 14); api.text('═'.repeat(Math.ceil((box.right - box.left) / api.charW)), box.left, scanFx.y, COLORS.white, 'left'); api.noGlow(); }
    g.globalAlpha = fade; drawCombo(fade); drawBeam();
    g.globalAlpha = fade; if (api.state !== 'over') drawPaddle();
    tears.each(t => { api.glow(pal.c, 8); api.text('¦', api.ix(t), api.iy(t), pal.hi); api.text('·', api.ix(t), api.iy(t) - 9, pal.dim); api.noGlow(); });
    drawBalls();
    drops.each(d => {
      if (d.kind === 'L') { g.font = api.BIG; api.glow('#ffd23f', 12); api.text(d.letter, d.x, api.iy(d), Math.floor(d.t / 150) % 2 ? '#ffd23f' : COLORS.white); api.noGlow(); g.font = api.FONT; api.text('‹ ›', d.x, api.iy(d), pal.dim); }
      else api.text(`[${d.kind}]`, d.x, api.iy(d), Math.floor(d.t / 150) % 2 ? DROP_INFO[d.kind][1] : COLORS.white);
    });
    g.globalAlpha = 1;
  }
  function overlay() {
    const midY = boss ? (box.brickTop + box.paddleY) / 2 : box.brickTop + box.rows * box.bh + (box.paddleY - box.brickTop - box.rows * box.bh) * 0.4;
    if (phase === 'play' && serving) {
      api.title(level === 1 && stats.bricks === 0 ? 'IRIS.BREAKER' : boss ? `BOSS · ${eyeSt.name}` : `NIVEAU ${level}`, midY - 28, boss ? COLORS.redHi : pal.hi);
      if (Math.floor(api.clock / 500) % 2 || api.coarse) api.text(api.coarse ? 'glisse puis lève le doigt : lancer' : '[Espace] ou clic : lancer', api.W / 2, midY, COLORS.white);
      if (boss) api.text('ouvre une brèche dans l’anneau, vise la pupille', api.W / 2, midY + api.CH * 1.6, pal.hi);
      else if (help && level === 1) api.panel(api.coarse ? BREAKOUT_DEF.controlsTouch : BREAKOUT_DEF.controls, midY + 34, 'commandes');
    }
    if (phase === 'clear' && phaseT > 300) api.title(phaseT < CLEAR_MS / 2 ? (isBoss(level) ? 'BOSS VAINCU' : 'ŒIL CREVÉ') : isBoss(level) ? `BOSS · ${eyeSt.name}` : `NIVEAU ${level}`, midY, COLORS.white, 'huge');
  }

  const powerText = () => {
    const w = WORDS[wordIdx], on = [power.laser > 0 && `LASER ${(power.laser / 1000).toFixed(1)}s`, power.magnet > 0 && `aimant ×${power.magnet}`, power.fire > 0 && 'feu', power.slow > 0 && 'lent', paddle.wide > 0 && 'large', paddle.stun > 0 && 'ébloui', paddle.melt > 0 && 'fond !'];
    return [`[${wordShown(wordIdx, got)}] ${w.power === 'magnet' ? 'aimant' : w.power}`, ...on.filter(Boolean)].join(' · ');
  };
  return {
    reset, update, render, overlay,
    resize: geometry,
    eye: () => {
      if (boss) return { x: (box.left + box.right) / 2, y: box.eyeY + Math.sin(api.clock / 900) * 2, s: box.eyeS };
      return { x: eyeX(), y: box.eyeY - eyeSt.recoil + Math.sin(api.clock / 900) * 2, s: box.eyeS };
    },
    level: () => level,
    top: () => ({
      name: `${boss ? 'BOSS' : 'NIVEAU ' + level} · ${eyeSt.name}`, short: `${boss ? 'BOSS ' + bossNumber(level) : 'N' + level} · ${EYE_NAMES[(boss ? bossNumber(level) : level) - 1 & 15]}`,
      color: boss ? COLORS.red : undefined, flash: api.clock - eyeSt.hitAt < 120,
      bar: eyeSt.hp / eyeSt.max, lag: Math.max(eyeSt.hp, eyeSt.chip) / eyeSt.max,
      num: `${eyeSt.hp} / ${eyeSt.max} · ${bricks.filter(isBreakable).length} briques`, power: powerText(),
      sub: `combo ×${comboMul(combo)} · ${mmss(api.ms)}`,
    }),
    report: () => [['niveau atteint', String(level)], ['briques', String(stats.bricks)], ['meilleur combo', `${stats.maxCombo} (×${comboMul(stats.maxCombo)})`], ['coups à l’œil', `${stats.eyeHits} (${stats.crits} crit.)`], ['mots formés', String(stats.words)], ['boss vaincus', String(stats.bosses)]],
    over() {
      ctl.gaze = [clamp((paddle.x - api.eyePos.x) / ((box.right - box.left) * 0.5), -1, 1), -1]; ctl.pupil = 0.18; ctl.red = 0; ctl.fire = 0;
      ctl.smile = easeOut(api.st / 1100); ctl.openMul = lerp(1, 0.85, ctl.smile);
    },
    key(e, k, down, code) { if (down && !e.repeat && (code === 'Space' || k === 'enter' || code === 'ArrowUp' || code === 'KeyW')) launch(); },
    pointer(type, x, y, e) {
      const touch = e.pointerType !== 'mouse';
      if (type === 'move' && (!touch || api.pointer.down)) { usePointer = true; aimX = x; }
      if (type === 'down') { usePointer = true; aimX = x; if (!touch && e.button === 0) launch(); }
      if (type === 'up' && touch) launch();
    },
    tools: [
      { id: 'wall', label: 'casser le mur', title: 'Casser toutes les briques', run() { for (const b of bricks) if (isBreakable(b)) breakBrick(b, true); } },
      { id: 'multi', label: 'multi-balle', title: 'Multi-balle', run() { multiBall(); } },
      { id: 'boss', label: 'boss', title: 'Aller au prochain boss', run() { startLevel(Math.ceil((level + 1) / BREAKOUT.boss.every) * BREAKOUT.boss.every); serve(); } },
      { id: 'eye', label: 'lettres EYE', title: 'Former E-Y-E (balle laser)', run() { wordIdx = 0; got = 0; for (const letter of 'EYE') collect({ kind: 'L', letter, x: paddle.x, y: box.paddleY }); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(BREAKOUT_DEF, opts); }
