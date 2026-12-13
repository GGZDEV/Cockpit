// CO-112 : « IRIS-TRIS » — arcade cachée de la vue vocale (« ./iristris »). Un tetris dans un puits carré, sous le regard
// de l’œil : il suit la pièce, cligne (la pièce fantôme disparaît le temps du clignement), se fâche quand le tas monte.
// Toutes les ~40 s il fait tourner la gravité : regard qui tourne, compte à rebours 3-2-1, le puits pivote de 90°, le tas
// devient un mur latéral et ses blocs retombent (cascade). Pendant l’onde de choc qui suit (7 pièces), chaque ligne
// effacée laisse retomber les blocs : les lignes complétées en chaîne multiplient les points (× profondeur).
import { launchArcadeGame, COLORS, clamp, easeOut, approach } from '../arcade/kit.js';
import {
  TETRIS, PIECES, emptyBoard, cellsOf, shapeOf, spawn, tryMove, tryRotate, dropDistance, lock, fullRows, isEmpty, collapse, wipe,
  rotateGrid, gravityStep, cascade, createBag, levelFor, fallMs, gravityEvery, clearScore, stackHeight,
} from './rules.js';

const SKINS = { crochets: '[]', plein: '██', trame: '▓▓', biseaux: '◢◣', dièse: '##' };
const SETS = {
  'arc-en-ciel': { I: '#3bd5ff', O: '#ffe83b', T: '#c13bff', S: '#3dff8f', Z: '#ff3b3b', J: '#6b7bff', L: '#ff9f3b' },
  'néon': { I: '#00fff0', O: '#fff200', T: '#ff00ff', S: '#39ff14', Z: '#ff073a', J: '#3d5cff', L: '#ff9900' },
};
const CLEAR_MS = 280, TURN_MS = 950, STEP_MS = 42;

export const TETRIS_DEF = {
  id: 'tetris', title: 'IRIS-TRIS', tag: 'iristris', palette: 'violet', lives: 0,
  intro: '[ WARN ] gravité instable — l’œil décide où est le bas',
  controls: [['← →', 'déplacer'], ['↑ / X', 'rotation horaire'], ['Z / W', 'rotation inverse'], ['↓', 'chute douce'], ['Espace', 'chute instantanée'], ['C / Maj', 'réserve'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['toucher', 'rotation'], ['glisser ← →', 'déplacer'], ['glisser ↓ vif', 'chute instantanée'], ['◄ ► ↻ ▼ ⤓ ⇄', 'boutons']],
  pads: [{ id: 'left', label: '◄', title: 'Gauche' }, { id: 'right', label: '►', title: 'Droite' }, { id: 'rot', label: '↻', title: 'Rotation' }, { id: 'soft', label: '▼', title: 'Chute douce' }, { id: 'drop', label: '⤓', title: 'Chute instantanée' }, { id: 'hold', label: '⇄', title: 'Réserve' }],
  custom: [
    { key: 'skin', group: 'perso', label: 'blocs', type: 'select', options: Object.keys(SKINS), def: 'crochets' },
    { key: 'colors', group: 'perso', label: 'couleurs des pièces', type: 'select', options: ['arc-en-ciel', 'monochrome', 'néon', 'palette du jeu'], def: 'arc-en-ciel' },
    { key: 'ghost', group: 'perso', label: 'pièce fantôme', type: 'select', options: ['contour', 'points', 'voile', 'aucune'], def: 'contour' },
    { key: 'grid', group: 'perso', label: 'grille visible', type: 'bool', def: true },
  ],
  presets: { 'néon': { accent: 'magenta', glow: 1.8, skin: 'biseaux', colors: 'néon', ghost: 'voile' } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  let N = 14, S = 24, wx = 0, wy = 0, narrow = false, bf = 20, blockFont = '', miniFont = '', eyeY = 0, eyeS = 60;
  let board, bag, cur, hold, holdUsed, phase, lines, level, combo, lastTetris, pieces, tetrises, turns, chainBest, comboBest;
  let fallAcc, lockT, lockResets, soft, dir, dasT, arrT, gravClock, period, turnDir, turnT, aftershock, clearRows, clearT, clearMode, depth, stepT, lastSec;
  let blinkIn = 3000, blinkT = 0, mood = 0, fx = [];
  // Six boutons tactiles : on les resserre pour qu’ils tiennent sur un téléphone (390 px).
  const padBar = api.root.querySelector('.ar-pads');
  if (padBar) { padBar.style.gap = '6px'; for (const b of padBar.children) Object.assign(b.style, { minWidth: '0', flex: '1 1 0', maxWidth: '64px', padding: '0' }); }
  const held = { left: false, right: false }, touch = { on: false, x: 0, y: 0, t: 0, mx: 0, my: 0, moved: false };

  // ——— Mise en page : puits carré centré, l’œil au-dessus ; réserve et aperçu sur les côtés (ou au-dessus, sur téléphone) ———
  function layout() {
    narrow = area.w < 560;
    let bottom = area.bottom;
    const pads = api.coarse && api.root.querySelector('.ar-pads:not([hidden])');
    if (pads) bottom = Math.min(bottom, pads.getBoundingClientRect().top - api.root.getBoundingClientRect().top - 8);
    const h = bottom - area.top;
    S = Math.floor(narrow ? Math.min((area.w - 8) / N, (h * 0.74) / (N + 2.2)) : Math.min(area.w / (N + 12), (h * 0.76) / N));
    wx = Math.round(area.cx - (N * S) / 2); wy = Math.round(bottom - N * S - 4);
    const roof = narrow ? wy - S * 2.6 : wy;
    eyeY = (area.top + roof) / 2; eyeS = clamp((roof - area.top) * 0.42, 26, 150);
    const ratio = api.charW / api.CH;
    bf = S / (2 * ratio) * 0.98;
    blockFont = api.FONT.replace(/[\d.]+px/, `${bf.toFixed(1)}px`); miniFont = api.FONT.replace(/[\d.]+px/, `${(bf * 0.55).toFixed(1)}px`);
  }
  function reset() {
    N = area.w < 560 ? 12 : 14; layout();
    board = emptyBoard(N); bag = createBag(api.rand); cur = null; hold = ''; holdUsed = false; phase = 'play';
    lines = 0; level = 1; combo = -1; lastTetris = false; pieces = 0; tetrises = 0; turns = 0; chainBest = 0; comboBest = 0;
    fallAcc = 0; lockT = 0; lockResets = 0; soft = false; dir = 0; dasT = 0; arrT = 0; aftershock = 0; depth = 0; stepT = 0; fx = [];
    period = gravityEvery(1); gravClock = period; lastSec = 99; turnDir = api.rand() < 0.5 ? 1 : -1;
    held.left = held.right = false;
    api.setPalette('violet');
  }
  const px = x => wx + x * S + S / 2, py = y => wy + y * S + S / 2;
  const colorOf = t => {
    if (vis.colors === 'monochrome') return pal.c;
    if (vis.colors === 'palette du jeu') return [pal.c, pal.hi, COLORS.white][PIECES.indexOf(t) % 3];
    return (SETS[vis.colors] || SETS['arc-en-ciel'])[t];
  };

  // ——— Pièces ———
  function spawnNext(t = bag.next()) {
    const p = spawn(board, t);
    if (!p) { cur = null; api.blast(area.cx, wy, COLORS.redHi, 30, 260, 700); api.gameOver('>> le puits déborde. l’œil a vu assez.'); return false; }
    cur = p; lockT = 0; lockResets = 0; fallAcc = 0;
    return true;
  }
  function touched() { if (cur && !tryMove(board, cur, 0, 1) && lockResets < TETRIS.lockResets) { lockT = 0; lockResets++; } }
  function shift(dx) {
    const q = cur && phase === 'play' && tryMove(board, cur, dx, 0);
    if (!q) return false;
    cur = q; touched(); sfx.note(320, 0.025, 'square', 0.04); return true;
  }
  function rotate(d) {
    if (!cur || phase !== 'play') return;
    const q = tryRotate(board, cur, d);
    if (!q) { sfx.note(140, 0.05, 'square', 0.05); return; }
    const { kick, ...p } = q; cur = p; touched();
    sfx.note(d > 0 ? 620 : 520, 0.045, 'triangle', 0.08);
    if (kick) for (const [x, y] of cellsOf(cur)) api.spark(px(x), py(y), (Math.random() - 0.5) * 80, -40, 0, 260, '·', COLORS.white);
  }
  function hardDrop() {
    if (!cur || phase !== 'play') return;
    const d = dropDistance(board, cur), col = colorOf(cur.t);
    for (const [x, y] of cellsOf(cur)) for (let k = 0; k < d; k += 2) api.spark(px(x), py(y + k), 0, 30, 0, 120 + k * 12, '│', col);
    cur = { ...cur, y: cur.y + d }; api.score += d * TETRIS.score.hard;
    api.kick(0.15 + d / N * 0.3); sfx.play('dash', 0.8);
    lockPiece();
  }
  function holdPiece() {
    if (!cur || phase !== 'play' || holdUsed) { if (holdUsed) sfx.note(140, 0.05, 'square', 0.05); return; }
    const t = cur.t; holdUsed = true; sfx.play('teleport', 1.4);
    if (hold) { const h = hold; hold = t; spawnNext(h); } else { hold = t; spawnNext(); }
  }
  function lockPiece() {
    const r = lock(board, cur), col = colorOf(cur.t);
    board = r.board;
    for (const [x, y] of cellsOf(cur)) if (y >= 0) api.spark(px(x), py(y) + S / 2, (Math.random() - 0.5) * 60, -30, 200, 300, '·', col);
    cur = null; holdUsed = false; pieces++;
    if (r.out) { api.blast(area.cx, wy, COLORS.redHi, 30, 260, 700); api.gameOver('>> le tas sort du puits. l’œil a vu assez.'); return; }
    sfx.play('hit', 0.5);
    const shock = aftershock > 0; if (shock) aftershock--;
    const rows = fullRows(board);
    if (rows.length) { combo++; comboBest = Math.max(comboBest, combo); startClear(rows, 1, shock ? 'cascade' : 'classic', Math.max(0, combo)); }
    else combo = -1;
  }

  // ——— Lignes, cascades ———
  function startClear(rows, d, mode, comboNow) {
    phase = 'clear'; clearRows = rows; clearT = 0; clearMode = mode; depth = d;
    const n = rows.length, after = mode === 'classic' ? collapse(board, rows) : cascade(wipe(board, rows)).board;
    const fromPiece = comboNow >= 0;
    const b2b = fromPiece && n >= 4 && lastTetris;
    if (fromPiece) lastTetris = n >= 4;
    const sc = clearScore({ lines: n, level, combo: Math.max(0, comboNow), b2b, depth: d, perfect: isEmpty(after) });
    api.score += sc.points; lines += n; chainBest = Math.max(chainBest, d);
    if (n >= 4) tetrises++;
    const midY = py(rows.reduce((a, b) => a + b, 0) / n);
    const label = (n >= 4 ? (b2b ? 'B2B TÉTRIS' : 'TÉTRIS') : ['', 'SIMPLE', 'DOUBLE', 'TRIPLE'][n]) + (d > 1 ? ` · CASCADE ×${d}` : '') + (comboNow > 0 ? ` · COMBO ${comboNow}` : '');
    api.float(area.cx, midY - S, `${label} +${sc.points}`, n >= 4 || d > 1 ? COLORS.white : pal.hi, n >= 3 || d > 1);
    if (isEmpty(after)) { api.float(area.cx, midY - S * 3, 'PUITS VIDE !', '#ffe83b', true); api.flash(160); sfx.play('win'); }
    for (const y of rows) for (let x = 0; x < N; x++) api.burstN(1, px(x), py(y), SKINS[vis.skin] || '[]', colorOf(board[y][x]) || pal.hi, 120 + 40 * d, 700, 200);
    sfx.play(n >= 4 ? 'super' : d > 1 ? 'kill' : 'ding', 1 + 0.15 * (d - 1)); api.kick(0.2 + 0.15 * n + 0.2 * (d - 1));
    const p = api.eye.pupilDisc?.();
    if ((n >= 4 || d >= 2) && p) { api.shockwave(p.x, p.y); api.flash(110); }
    if (d >= 2) api.log(`[ OK ] cascade ×${d} — ${n} ligne${n > 1 ? 's' : ''}`, 'vx-ok');
    else if (n >= 4) api.log(`[ OK ] ${b2b ? 'back-to-back ' : ''}tétris`, 'vx-ok');
    mood = -0.6;   // l’œil grimace
    const lv = levelFor(lines);
    if (lv > level) {
      level = lv; period = gravityEvery(level); api.setPalette(['violet', 'cyan', 'magenta', 'gold', 'rose', 'red'][(level - 1) % 6]);
      api.float(area.cx, wy - S, `NIVEAU ${level}`, COLORS.white, true); sfx.play('superReady'); sfx.drone(Math.min(3, 1 + Math.floor((level - 1) / 3)));
      api.log(`[ INFO ] niveau ${level} — la gravité tourne toutes les ${Math.round(period / 1000)} s`, 'vx-warn');
    }
  }
  function finishClear() {
    if (clearMode === 'classic') { board = collapse(board, clearRows); phase = 'play'; return; }
    board = wipe(board, clearRows); phase = 'fall'; stepT = 0;
  }

  // ——— Rotation de gravité ———
  function startTurn() {
    if (cur) board = lock(board, cur).board;
    cur = null; phase = 'turn'; turnT = 0; turns++; depth = 0;
    sfx.play('massive'); sfx.duck(0.5, 600); api.kick(0.9);
    const p = api.eye.pupilDisc?.(); if (p) api.shockwave(p.x, p.y);
    api.log(`[ WARN ] gravité pivotée ${turnDir > 0 ? '↻' : '↺'} — onde de choc : ${TETRIS.aftershock} pièces`, 'vx-warn');
  }
  function endTurn() {
    board = rotateGrid(board, turnDir); phase = 'fall'; stepT = 0;
    aftershock = TETRIS.aftershock; gravClock = period; lastSec = 99; turnDir = api.rand() < 0.5 ? 1 : -1;
  }

  // ——— Pas de logique ———
  function update(dt) {
    if (phase === 'play') {
      gravClock -= dt;
      const sec = Math.ceil(gravClock / 1000);
      if (gravClock <= TETRIS.gravity.warn && sec !== lastSec) {
        lastSec = sec;
        if (sec > 0) { sfx.play('warn', 0.8 + 0.2 * (3 - sec)); api.kick(0.15); if (sec === 3) api.log('[ WARN ] l’œil va faire tourner le puits…', 'vx-warn'); }
      }
      if (gravClock <= 0) { startTurn(); return; }
      if (!cur && !spawnNext()) return;
      if (dir) {
        dasT += dt;
        if (dasT >= TETRIS.das) { arrT += dt; while (arrT >= TETRIS.arr) { arrT -= TETRIS.arr; if (!shift(dir)) { arrT = 0; break; } } }
      }
      fallAcc += dt;
      const step = soft ? Math.min(TETRIS.softMs, fallMs(level)) : fallMs(level);
      while (fallAcc >= step) {
        fallAcc -= step;
        const q = tryMove(board, cur, 0, 1);
        if (!q) { fallAcc = 0; break; }
        cur = q; lockT = 0; if (soft) api.score += TETRIS.score.soft;
      }
      if (!tryMove(board, cur, 0, 1)) { lockT += dt; if (lockT >= TETRIS.lockMs) lockPiece(); }
    } else if (phase === 'clear') { clearT += dt; if (clearT >= CLEAR_MS) finishClear(); }
    else if (phase === 'turn') { turnT += dt; if (turnT >= TURN_MS) endTurn(); }
    else if (phase === 'fall') {
      stepT += dt;
      while (stepT >= STEP_MS && phase === 'fall') {
        stepT -= STEP_MS;
        // Les blocs retombent d’une case ; une ligne complétée en pleine chute s’efface aussitôt (étage suivant de la chaîne).
        const r = gravityStep(board), rows = fullRows(r.board); board = r.board;
        if (rows.length) startClear(rows, depth + 1, 'cascade', -1);
        else if (r.moved) { if (Math.random() < 0.5) sfx.noise(0.03, 0.05, 900 + Math.random() * 600); }
        else { api.kick(0.25); sfx.play('hit', 0.35); phase = 'play'; depth = 0; }
      }
    }
    eyeAct(dt);
  }
  // L’œil : suit la pièce, cligne, se fâche quand le tas monte, fait tourner son regard avant la rotation.
  function eyeAct(dt) {
    blinkIn -= dt; blinkT = Math.max(0, blinkT - dt);
    if (blinkIn <= 0) { blinkT = 180; blinkIn = 2500 + Math.random() * 5000; }
    mood = approach(mood, 0, 2, dt);
    const h = stackHeight(board), warn = phase === 'play' && gravClock <= TETRIS.gravity.warn, ex = wx + (N * S) / 2;
    ctl.irr = clamp((h - 0.35) / 0.4); ctl.red = Math.max(clamp((h - 0.6) / 0.3) * 0.6, warn ? 0.35 : 0);
    if (warn || phase === 'turn') {
      const a = api.clock / 180 * turnDir;
      ctl.gaze = [Math.cos(a) * 0.8, Math.sin(a) * 0.8]; ctl.spin = 3 * turnDir; ctl.pupil = 0.25;
    } else {
      const c = cur ? cellsOf(cur) : null, tx = c ? px(c.reduce((a, [x]) => a + x, 0) / 4) : ex, ty = c ? py(c.reduce((a, [, y]) => a + y, 0) / 4) : wy + N * S;
      ctl.gaze = [clamp((tx - ex) / (N * S * 0.55), -1, 1), clamp(-(ty - eyeY) / (N * S * 0.8), -1, 0.2)];
      ctl.spin = phase === 'fall' ? 1.5 * turnDir : undefined; ctl.pupil = clamp(0.55 - h * 0.4 + mood * 0.3, 0.1, 0.9);
    }
    ctl.openMul = blinkT > 0 ? 0.04 : mood < -0.2 ? 0.6 : 1;
  }

  // ——— Rendu ———
  function cell(x, y, t, alpha = 1, glyph = SKINS[vis.skin] || '[]', color = colorOf(t)) {
    g.globalAlpha = api.fade * alpha; g.fillStyle = color; g.fillText(glyph, px(x), py(y));
  }
  function mini(t, cx, cy, k, dim) {
    if (!t) return;
    const cells = shapeOf(t, 0), s = S * k, w = Math.max(...cells.map(c => c[0])) + 1, h = Math.max(...cells.map(c => c[1])) + 1, minY = Math.min(...cells.map(c => c[1]));
    g.font = miniFont; g.fillStyle = dim ? pal.dim : colorOf(t); g.globalAlpha = api.fade;
    for (const [x, y] of cells) g.fillText(SKINS[vis.skin] || '[]', cx + (x - w / 2 + 0.5) * s, cy + (y - minY - (h - minY) / 2 + 0.5) * s);
  }
  function drawSide() {
    const k = 0.55, lab = (s, x, y) => { g.font = api.SMALL; g.globalAlpha = api.fade; g.fillStyle = pal.dim; g.textAlign = 'center'; g.fillText(s, x, y); };
    const nexts = bag.peek(3), box = (x, y, w, h) => { g.globalAlpha = api.fade; g.fillStyle = 'rgba(0,0,0,.62)'; g.fillRect(x, y, w, h); g.strokeStyle = pal.dim; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); };
    if (narrow) {
      box(wx, wy - S * 2.55, S * 3.4, S * 2.3); box(wx + N * S - S * 7.9, wy - S * 2.55, S * 7.9, S * 2.3);
      const y = wy - S * 1.25;
      lab('RÉSERVE', wx + S * 1.6, y - S * 1.05); mini(hold, wx + S * 1.6, y, k, holdUsed);
      lab('SUIVANTES', wx + N * S - S * 4.2, y - S * 1.05);
      nexts.forEach((t, i) => mini(t, wx + N * S - S * (6.6 - i * 2.4), y, k * (i ? 0.85 : 1)));
    } else {
      const lx = wx - S * 3.2, rx = wx + N * S + S * 3.2;
      box(lx - S * 2.6, wy - S * 0.3, S * 5.2, S * 8.2); box(rx - S * 2.6, wy - S * 0.3, S * 5.2, S * 8.6);
      lab('RÉSERVE', lx, wy + S * 0.4); mini(hold, lx, wy + S * 2, k * 1.2, holdUsed);
      lab('SUIVANTES', rx, wy + S * 0.4);
      nexts.forEach((t, i) => mini(t, rx, wy + S * (2 + i * 2.6), k * (i ? 1 : 1.2)));
      lab(`NIV. ${level}`, lx, wy + S * 5); lab(`${lines} lignes`, lx, wy + S * 6);
      if (aftershock > 0) lab(`onde ×${aftershock}`, lx, wy + S * 7.2);
    }
    g.textAlign = 'center';
  }
  function render() {
    const fade = api.fade, side = N * S, cx = wx + side / 2, cy = wy + side / 2;
    g.save();
    if (phase === 'turn') {
      const k = easeOut(turnT / TURN_MS), a = turnDir * Math.PI / 2 * (turnT < 120 ? 0 : easeOut((turnT - 120) / (TURN_MS - 120)));
      g.translate(cx, cy); g.rotate(a); const sc = 1 - 0.29 * Math.sin(Math.PI * k); g.scale(sc, sc); g.translate(-cx, -cy);
    }
    // Le puits : fond sombre, grille, murs.
    g.globalAlpha = fade; g.fillStyle = 'rgba(0,0,0,.62)'; g.fillRect(wx, wy, side, side);
    g.font = blockFont; g.textAlign = 'center';
    if (vis.grid) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!board[y][x]) cell(x, y, '', 0.35, '·', pal.dim);
    const warn = phase === 'play' && gravClock <= TETRIS.gravity.warn, wall = warn && Math.floor(api.clock / 120) % 2 ? COLORS.redHi : pal.c;
    g.globalAlpha = fade; g.strokeStyle = wall; g.lineWidth = 2; api.glow(wall, 8);
    g.beginPath(); g.moveTo(wx - 2, wy - S * 0.3); g.lineTo(wx - 2, wy + side + 2); g.lineTo(wx + side + 2, wy + side + 2); g.lineTo(wx + side + 2, wy - S * 0.3); g.stroke();
    g.globalAlpha = fade * 0.35; g.setLineDash([3, 5]); g.beginPath(); g.moveTo(wx, wy - 1); g.lineTo(wx + side, wy - 1); g.stroke(); g.setLineDash([]); api.noGlow();
    // Le tas.
    if (vis.colors === 'néon') api.glow(pal.c, 6);
    const flashOn = phase === 'clear' && Math.floor(clearT / 60) % 2 === 0;
    for (let y = 0; y < N; y++) {
      const clearing = phase === 'clear' && clearRows.includes(y);
      for (let x = 0; x < N; x++) if (board[y][x]) {
        if (clearing) cell(x, y, '', 1 - clearT / CLEAR_MS * 0.6, flashOn ? '██' : '▓▓', COLORS.white);
        else cell(x, y, board[y][x], 0.92);
      }
    }
    if (cur) {
      // Fantôme (sauf pendant que l’œil cligne).
      const d = dropDistance(board, cur), ghost = vis.ghost || 'contour';
      if (d > 0 && blinkT <= 0 && ghost !== 'aucune') {
        const col = colorOf(cur.t);
        for (const [x, y] of cellsOf({ ...cur, y: cur.y + d })) {
          if (ghost === 'voile') { g.globalAlpha = fade * 0.2; g.fillStyle = col; g.fillRect(wx + x * S + 1, wy + (y) * S + 1, S - 2, S - 2); }
          else cell(x, y, cur.t, ghost === 'points' ? 0.6 : 0.32, ghost === 'points' ? '::' : '[]');
        }
      }
      api.glow(colorOf(cur.t), 10);
      const lockFade = lockT > 0 ? 0.65 + 0.35 * Math.cos(lockT / 40) : 1;
      for (const [x, y] of cellsOf(cur)) cell(x, y, cur.t, lockFade);
    }
    api.noGlow(); g.restore();
    g.font = api.FONT; g.globalAlpha = fade; g.textAlign = 'center';
    drawSide();
    // Compte à rebours de la rotation de gravité.
    if (warn && api.state === 'play') {
      const s = Math.ceil(gravClock / 1000), f = (gravClock % 1000) / 1000;
      g.globalAlpha = fade * (0.25 + 0.5 * f); g.font = api.FONT.replace(/[\d.]+px/, `${Math.round(S * (4 + 2 * f))}px`);
      api.glow(COLORS.redHi, 16); api.text(String(s), cx, cy - S, COLORS.redHi); api.noGlow(); g.font = api.FONT;
      g.globalAlpha = fade; api.title(turnDir > 0 ? '↻ GRAVITÉ' : 'GRAVITÉ ↺', cy + S * 2, COLORS.white);
    }
    if (phase === 'turn') { g.globalAlpha = fade; api.title(turnDir > 0 ? '↻' : '↺', cy, COLORS.white, 'huge'); }
    if (pieces === 0 && !warn && api.state === 'play' && api.ms < 3000) { g.globalAlpha = fade * 0.8; api.title('IRIS-TRIS', cy - S * 2, pal.hi); }
    g.globalAlpha = 1;
  }

  // ——— Entrées ———
  function press(id, down) {
    if (id === 'left' || id === 'right') {
      held[id] = down;
      if (down) { dir = id === 'left' ? -1 : 1; dasT = 0; arrT = 0; shift(dir); } else dir = held.left ? -1 : held.right ? 1 : 0;
      if (!down && dir) { dasT = 0; arrT = 0; }
      return;
    }
    if (id === 'soft') { soft = down; return; }
    if (!down) return;
    if (id === 'rot') rotate(1); else if (id === 'ccw') rotate(-1); else if (id === 'drop') hardDrop(); else if (id === 'hold') holdPiece();
  }
  const KEYMAP = { arrowleft: 'left', arrowright: 'right', arrowdown: 'soft', arrowup: 'rot', x: 'rot', z: 'ccw', w: 'ccw', ' ': 'drop', c: 'hold', shift: 'hold' };
  function pointer(type, x, y, e) {
    if (type === 'down') { Object.assign(touch, { on: true, x, y, t: api.clock, mx: x, my: y, moved: false }); return; }
    if (!touch.on) return;
    if (type === 'move') {
      // Glisser : une colonne par case parcourue ; vers le bas, chute douce.
      while (x - touch.mx > S * 0.9) { touch.mx += S * 0.9; shift(1); touch.moved = true; }
      while (touch.mx - x > S * 0.9) { touch.mx -= S * 0.9; shift(-1); touch.moved = true; }
      if (y - touch.my > S && cur && phase === 'play') { touch.my += S; const q = tryMove(board, cur, 0, 1); if (q) { cur = q; api.score += TETRIS.score.soft; } touch.moved = true; }
      return;
    }
    touch.on = false;
    const dy = y - touch.y, dt = Math.max(1, api.clock - touch.t);
    if (dy > S * 2 && dy / dt > 0.7) hardDrop();
    else if (!touch.moved && Math.hypot(x - touch.x, dy) < 12 && dt < 300 && (e.button === 0 || e.pointerType !== 'mouse')) rotate(1);
  }

  return {
    reset, update, render,
    resize: layout,
    begin() { sfx.drone(1); },
    eye: () => ({ x: wx + (N * S) / 2, y: eyeY, s: eyeS }),
    level: () => level,
    top: () => {
      const s = Math.max(0, Math.ceil(gravClock / 1000));
      return {
        name: `NIVEAU ${level} · ${phase === 'turn' || phase === 'fall' && aftershock ? 'LA GRAVITÉ TOURNE' : 'IRIS'}`, short: `N${level}`,
        bar: clamp(gravClock / period), color: gravClock <= TETRIS.gravity.warn ? COLORS.redHi : undefined,
        num: narrow ? `${lines} l. · ${turnDir > 0 ? '↻' : '↺'} ${s} s` : `${lines} lignes · rotation ${turnDir > 0 ? '↻' : '↺'} dans ${s} s`,
        power: aftershock > 0 ? `onde de choc ×${aftershock}` : combo > 0 ? `combo ×${combo}` : chainBest > 1 ? `cascade max ×${chainBest}` : '',
      };
    },
    report: () => [['niveau', String(level)], ['lignes', String(lines)], ['tétris', String(tetrises)], ['rotations de gravité', String(turns)], ['cascade max', '×' + chainBest], ['combo max', String(comboBest)], ['pièces', String(pieces)]],
    key(e, k, down) {
      const id = KEYMAP[k]; if (!id) return false;
      if (down && e.repeat) return true;
      press(id, down); return true;
    },
    pad: press,
    pointer,
    release() { held.left = held.right = false; dir = 0; soft = false; touch.on = false; },
    over(dt) { ctl.smile = approach(ctl.smile || 0, 1, 3, dt); ctl.irr = approach(ctl.irr || 0, 0, 3, dt); ctl.red = 0; ctl.gaze = [0, -0.2]; ctl.spin = undefined; ctl.openMul = 1; },
    tools: [
      { id: 'turn', label: 'gravité', title: 'Rotation de gravité dans 3 s', run() { gravClock = Math.min(gravClock, TETRIS.gravity.warn); } },
      { id: 'heap', label: 'tas', title: 'Ajouter 5 rangées trouées à droite (prêtes pour un tétris)', run() { for (let i = 0; i < 5; i++) { board.shift(); board.push(Array.from({ length: N }, (_, x) => (x === N - 1 ? '' : PIECES[(x + i) % 7]))); } } },
      { id: 'level', label: 'niveau +1', title: 'Passer au niveau suivant', run() { lines = level * TETRIS.linesPerLevel; level++; period = gravityEvery(level); } },
      { id: 'tetris', label: 'barre I', title: 'La prochaine pièce est une barre', run() { if (cur) cur = spawn(board, 'I') || cur; } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(TETRIS_DEF, opts); }
