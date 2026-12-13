// CO-112 : « PANOPTIQUE » — arcade cachée de la vue vocale (« ./panoptique »). Pac-Man d’infiltration : on ramasse les
// données d’un labyrinthe gardé par de petits yeux qui patrouillent, chacun avec son cône de vision. Vu : l’œil s’alarme
// et poursuit ; perdu de vue : il fouille, puis reprend sa ronde. Une paupière ◉ ferme tous les yeux quelques secondes :
// on les efface en passant dessus. Le grand œil, au fond, balaie parfois le labyrinthe : être dans la bande, c’est être
// vu de tous. Bonus de niveau doublé si personne ne nous a vus.
import { launchArcadeGame, COLORS, clamp } from '../arcade/kit.js';
import { PANO, DIRS, reverse, fitMaze, genMaze, open, canGo, wallMask, distances, visionCone, coneRange, chooseDir, downhill, chaseTarget, speeds, guardCount, lidMs, sweepEvery, guardPoints, levelBonus, inBand } from './rules.js';

// Glyphes de murs par voisins murés (bits : 1 haut, 2 droite, 4 bas, 8 gauche) et liaison horizontale entre deux tuiles.
const WALLS = {
  double: ['▪║═╚║║╔╠═╝═╩╗╣╦╬', '═'],
  simple: ['▪│─└││┌├─┘─┴┐┤┬┼', '─'],
  blocs: ['▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓', '▓'],
  'pointillés': ['+┊┈+┊┊++┈+┈+++++', '┈'],
};
const GUARD = {
  traqueur: { color: '#ff5a5a', rgb: '255,90,90' }, embusqueur: { color: '#ff8fe0', rgb: '255,143,224' },
  errant: { color: '#3bd5ff', rgb: '59,213,255' }, veilleur: { color: '#ffa21f', rgb: '255,162,31' },
};
const PAD = { arrowup: 0, z: 0, w: 0, arrowright: 1, d: 1, arrowdown: 2, s: 2, arrowleft: 3, q: 3, a: 3 };

export const PANOPTIQUE_DEF = {
  id: 'panoptique', title: 'PANOPTIQUE', tag: 'panoptique', palette: 'blue', lives: 3,
  intro: '[ WARN ] labyrinthe sous surveillance — ne te fais pas voir',
  controls: [['flèches / ZQSD', 'se déplacer (virage mémorisé)'], ['·  ◉', 'données (10) · paupière (50)'], ['paupière', 'les yeux se ferment : efface-les'], ['jamais vu', 'bonus de niveau ×2'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['glisser', 'changer de direction'], ['◉ paupière', 'les yeux se ferment : efface-les'], ['jamais vu', 'bonus de niveau ×2']],
  custom: [
    { key: 'hero', group: 'perso', label: 'glyphe du joueur', type: 'select', options: ['@', '☺', 'ᗧ', '✚', '¤'], def: '@' },
    { key: 'walls', group: 'perso', label: 'murs', type: 'select', options: Object.keys(WALLS), def: 'double' },
    { key: 'cones', group: 'perso', label: 'cônes de vision', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
    { key: 'dots', group: 'perso', label: 'glyphe des données', type: 'select', options: ['·', '•', '∘', 'binaire'], def: '·' },
  ],
  presets: { 'infiltration': { accent: 'violet', walls: 'simple', cones: 1.6, glow: 1.4, hero: '☺' } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  let m = null, level = 1, dots = null, left = 0, total = 0, lids = [], guards = [], nestDist = null, sp = speeds(1);
  let me = null, want = -1, phase = 'ready', phaseT = 0, lidT = 0, chain = 0, everSeen = false, alarm = 0, waka = 0;
  let sweep = { phase: 'idle', t: 0, next: 0, axis: 'x', pos: 0, from: 0, to: 0, caught: false };
  let geo = { k: 1, tw: 14, th: 12, ox: 0, oy: 0 }, cache = null, cacheKey = '';
  const stats = { eaten: 0, erased: 0, stealth: 0, seen: 0 };
  const swipe = { x: 0, y: 0, on: false };

  // ——— Géométrie ———
  function place() {
    if (!m) return;
    const k = Math.min(1.8, Math.max(0.5, Math.min(area.w / (m.w * 2 * api.charW), area.h / (m.h * api.CH))));
    const tw = 2 * api.charW * k, th = api.CH * k;
    geo = { k, tw, th, ox: area.cx - m.w * tw / 2, oy: area.cy - m.h * th / 2, font: api.FONT.replace(/\d+px/, Math.round(api.CH * k) + 'px') };
  }
  const tx = x => geo.ox + (x + 0.5) * geo.tw, ty = y => geo.oy + (y + 0.5) * geo.th;
  const fpos = e => [e.x + DIRS[e.d][0] * e.t, e.y + DIRS[e.d][1] * e.t];
  const tileOf = e => e.t < 0.5 ? [e.x, e.y] : [e.x + DIRS[e.d][0], e.y + DIRS[e.d][1]];

  // ——— Niveau ———
  function reset() { level = 1; everSeen = false; Object.assign(stats, { eaten: 0, erased: 0, stealth: 0, seen: 0 }); api.setPalette('blue'); newLevel(); }
  function newLevel() {
    const f = fitMaze(area.w, area.h, api.charW, api.CH);
    m = genMaze(f.cw, f.ch, api.rand); place();
    sp = speeds(level); everSeen = false; lidT = 0;
    const hw = (m.cw + 1) / 2, cm = m.ch >> 1;
    m.nest = [2 * hw - 1, 2 * cm + 1]; m.start = [2 * hw - 1, 2 * Math.max(cm + 2, m.ch - 3) + 1];
    nestDist = distances(m, ...m.nest);
    dots = new Uint8Array(m.w * m.h); total = 0;
    const corners = [[0, 1], [m.cw - 1, 1], [0, m.ch - 2], [m.cw - 1, m.ch - 2]].map(([i, j]) => [2 * i + 1, 2 * j + 1]);
    lids = corners.map(([x, y]) => ({ x, y, on: true }));
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      const nest = y === m.nest[1] && Math.abs(x - m.nest[0]) <= 2, start = x === m.start[0] && y === m.start[1];
      if (open(m, x, y) && !nest && !start && !corners.some(c => c[0] === x && c[1] === y)) { dots[y * m.w + x] = 1; total++; }
    }
    left = total;
    guards = PANO.guards.slice(0, guardCount(level)).map((kind, i) => ({ kind, ...GUARD[kind], i }));
    sweep = { phase: 'idle', t: 0, next: sweepEvery(level) * (0.6 + 0.4 * api.rand()), axis: 'x', pos: 0, caught: false };
    cache = null; respawn();
    api.log(`[ INFO ] niveau ${level} — ${total} données, ${guards.length} gardiens`, level > 1 ? 'vx-warn' : '');
  }
  function respawn() {
    me = { x: m.start[0], y: m.start[1], d: 3, t: 0 }; want = -1;
    guards.forEach((gd, i) => Object.assign(gd, { x: m.nest[0] + [0, -2, 2, 0][i], y: m.nest[1], d: i % 2 ? 1 : 3, t: 0, mode: 'nest', release: 900 + i * 2600, closed: false, alarm: 0, lost: 0, timer: 0, last: null, wp: null, cone: [], coneKey: '' }));
    phase = 'ready'; phaseT = 0; lidT = 0;
  }

  // ——— Déplacements en grille ———
  function advance(e, dist, decide, arrive) {
    for (let n = 0; dist > 1e-6 && n < 8; n++) {
      if (e.t === 0) { const d = decide(e); if (d < 0) return; e.d = d; }
      const s = Math.min(dist, 1 - e.t); e.t += s; dist -= s;
      if (e.t >= 1 - 1e-6) { e.x += DIRS[e.d][0]; e.y += DIRS[e.d][1]; e.t = 0; arrive?.(e); }
    }
  }
  const decideMe = e => want >= 0 && canGo(m, e.x, e.y, want) ? want : canGo(m, e.x, e.y, e.d) ? e.d : -1;
  function eat(e) {
    const i = e.y * m.w + e.x;
    if (dots[i]) {
      dots[i] = 0; left--; stats.eaten++; api.score += PANO.score.data;
      sfx.note(waka++ % 2 ? 520 : 390, 0.05, 'triangle', 0.08);
      if (left <= 0) clearLevel();
    }
    const lid = lids.find(l => l.on && l.x === e.x && l.y === e.y);
    if (lid) closeEyes(lid);
  }
  function closeEyes(lid) {
    if (lid) { lid.on = false; api.score += PANO.score.lid; api.float(tx(lid.x), ty(lid.y) - 14, '+50', COLORS.white); }
    lidT = lidMs(level); chain = 0;
    for (const gd of guards) if (gd.mode !== 'eaten') { gd.closed = true; gd.alarm = 0; if (gd.t > 0 && gd.mode !== 'nest') { gd.x += DIRS[gd.d][0]; gd.y += DIRS[gd.d][1]; gd.t = 1 - gd.t; gd.d = reverse(gd.d); } }
    sfx.play('super'); api.shockwave(api.eyePos.x, api.eyePos.y); api.kick(0.3);
    api.float(area.cx, geo.oy + geo.th * 4, 'PAUPIÈRES CLOSES', pal.hi, true);
  }

  // ——— Gardiens ———
  function decideGuard(gd) {
    if (gd.mode === 'nest') return -1;
    if (gd.mode === 'eaten') return downhill(m, nestDist, gd.x, gd.y, gd.d);
    if (gd.closed) return chooseDir(m, gd.x, gd.y, gd.d, null, api.rand);
    const [px, py] = tileOf(me);
    if (gd.mode === 'chase') return chooseDir(m, gd.x, gd.y, gd.d, gd.lost < 400 ? chaseTarget(gd.kind, px, py, me.d, gd.x, gd.y) : gd.last, api.rand);
    if (gd.mode === 'search') return chooseDir(m, gd.x, gd.y, gd.d, gd.last && (gd.x !== gd.last[0] || gd.y !== gd.last[1]) ? gd.last : null, api.rand);
    if (gd.kind === 'errant') return chooseDir(m, gd.x, gd.y, gd.d, null, api.rand);
    if (!gd.wp || Math.abs(gd.x - gd.wp[0]) + Math.abs(gd.y - gd.wp[1]) < 3) gd.wp = [Math.floor(api.rand() * m.w), Math.floor(api.rand() * m.h)];
    return chooseDir(m, gd.x, gd.y, gd.d, gd.wp, api.rand);
  }
  function guardArrive(gd) {
    if (gd.mode === 'eaten' && nestDist[gd.y * m.w + gd.x] === 0) { gd.mode = 'patrol'; gd.closed = false; gd.wp = null; api.burstN(6, tx(gd.x), ty(gd.y), '°', gd.color, 60, 400, 0); }
  }
  const watching = gd => !gd.closed && gd.mode !== 'eaten' && gd.mode !== 'nest';
  function spotted(gd, [px, py], why) {
    if (gd.mode !== 'chase') {
      gd.alarm = PANO.alarmMs; alarm = 1;
      if (why !== 'sweep') { sfx.play('warn'); api.log(`[ WARN ] repéré par le ${gd.kind}`, 'vx-warn'); api.float(tx(gd.x), ty(gd.y) - geo.th * 1.6, '!', COLORS.redHi, true); }
      if (why !== 'sweep') { everSeen = true; stats.seen++; }
    }
    gd.mode = 'chase'; gd.lost = 0; gd.last = [px, py];
  }
  function updateGuards(dt) {
    const pt = tileOf(me), pi = pt[1] * m.w + pt[0], range = coneRange(level);
    for (const gd of guards) {
      gd.alarm = Math.max(0, gd.alarm - dt);
      if (gd.mode === 'nest') { gd.release -= dt; if (gd.release <= 0 && phase === 'play') { gd.mode = 'patrol'; gd.wp = null; } continue; }
      const speed = gd.mode === 'eaten' ? sp.eaten : gd.closed ? sp.scared : gd.mode === 'chase' ? sp.chase * (gd.kind === 'veilleur' ? 0.85 : 1) : gd.mode === 'search' ? sp.search : sp.patrol;
      advance(gd, speed * dt / 1000, decideGuard, guardArrive);
      if (!watching(gd)) { gd.cone = []; gd.coneKey = ''; continue; }
      const key = gd.x + ',' + gd.y + ',' + gd.d;
      if (key !== gd.coneKey) { gd.coneKey = key; gd.cone = visionCone(m, gd.x, gd.y, gd.d, range + (gd.kind === 'veilleur' ? 3 : 0)); }
      const near = Math.abs(gd.x - pt[0]) + Math.abs(gd.y - pt[1]) <= 1;
      if (gd.cone.includes(pi) || near) spotted(gd, pt, 'cone');
      else if (gd.mode === 'chase') { gd.lost += dt; if (gd.lost > 1600) { gd.mode = 'search'; gd.timer = PANO.searchMs; api.float(tx(gd.x), ty(gd.y) - geo.th * 1.6, '?', '#ffd23f'); } }
      else if (gd.mode === 'search') { gd.timer -= dt; if (gd.timer <= 0) { gd.mode = 'patrol'; gd.wp = null; } }
    }
  }
  function collide() {
    const [px, py] = fpos(me);
    for (const gd of guards) {
      if (gd.mode === 'eaten') continue;
      const [gx, gy] = fpos(gd);
      if (Math.abs(gx - px) + Math.abs(gy - py) > 0.75) continue;
      if (gd.closed) {
        const pts = guardPoints(chain++); api.score += pts; stats.erased++;
        gd.mode = 'eaten'; gd.closed = false; gd.cone = [];
        api.float(tx(gx), ty(gy) - 12, '+' + pts, COLORS.white, pts >= 800); api.blast(tx(gx), ty(gy), gd.color, 14, 160, 300);
        sfx.play('kill', 1 + chain * 0.15); api.kick(0.25);
      } else if (!api.invincible) return die(gd);
    }
  }
  function die(gd) {
    phase = 'dead'; phaseT = 0; api.lives -= 1;
    const x = tx(fpos(me)[0]), y = ty(fpos(me)[1]);
    api.blast(x, y, COLORS.redHi, 22, 220, 600); api.burstN(16, x, y, '@#%*', COLORS.white, 180, 900, 120);
    api.kick(1); api.flash(140); sfx.play('hurt'); ctl.smile = 1;
    api.log(`[ DMG ] intercepté par le ${gd.kind} — ${api.lives} vie${api.lives > 1 ? 's' : ''}`, 'vx-warn');
  }
  function clearLevel() {
    const bonus = levelBonus(level, !everSeen);
    api.score += bonus; phase = 'clear'; phaseT = 0; if (!everSeen) stats.stealth++;
    sfx.play('win'); api.flash(100);
    api.float(area.cx, area.cy - 20, `NIVEAU ${level} · +${bonus}`, COLORS.white, true);
    if (!everSeen) api.float(area.cx, area.cy + 14, 'DISCRÉTION ×2', '#ffd23f', true);
    api.log(`[ OK ] niveau ${level} vidé — bonus ${bonus}${everSeen ? '' : ' (jamais vu ×2)'}`, 'vx-ok');
  }

  // ——— Balayage du grand œil ———
  function startSweep() {
    const axis = api.rand() < 0.5 ? 'x' : 'y', n = axis === 'x' ? m.w : m.h, fwd = api.rand() < 0.5;
    sweep = { ...sweep, phase: 'warn', t: 0, axis, from: fwd ? -2 : n + 1, to: fwd ? n + 1 : -2, pos: fwd ? -2 : n + 1, caught: false };
    sfx.play('warn', 0.6); api.log('[ WARN ] le grand œil balaie le labyrinthe', 'vx-warn');
  }
  function updateSweep(dt) {
    const s = sweep; s.t += dt;
    if (s.phase === 'idle') { s.next -= dt; if (s.next <= 0) startSweep(); return; }
    if (s.phase === 'warn') { if (s.t >= PANO.sweep.warnMs) { s.phase = 'pass'; s.t = 0; sfx.sweep(200, 900, PANO.sweep.passMs / 1000, 'sine', 0.06); } return; }
    s.pos = s.from + (s.to - s.from) * clamp(s.t / PANO.sweep.passMs);
    const pt = tileOf(me);
    if (!s.caught && inBand(s.axis, s.pos, PANO.sweep.band, ...pt)) {
      s.caught = true; api.flash(110); sfx.play('laser'); api.kick(0.4);
      api.float(tx(pt[0]), ty(pt[1]) - 16, 'VU !', COLORS.redHi, true); api.log('[ WARN ] pris dans le regard — tous les gardiens savent', 'vx-warn');
      for (const gd of guards) if (watching(gd)) spotted(gd, pt, 'sweep');
      everSeen = true; stats.seen++;
    }
    if (s.t >= PANO.sweep.passMs) { s.phase = 'idle'; s.next = sweepEvery(level) * (0.8 + 0.4 * api.rand()); }
  }

  // ——— Pas de logique ———
  function update(dt) {
    phaseT += dt; alarm = Math.max(0, alarm - dt / 1200);
    if (phase === 'ready') { if (phaseT > 1300) { phase = 'play'; phaseT = 0; } }
    else if (phase === 'dead') { if (phaseT > 1500) { ctl.smile = 0; if (api.lives <= 0) return api.gameOver('>> intercepté. le panoptique voit tout.'); respawn(); } }
    else if (phase === 'clear') { if (phaseT > 2400) { level++; newLevel(); } }
    else {
      if (lidT > 0) { lidT -= dt; if (lidT <= 0) { for (const gd of guards) { gd.closed = false; if (gd.mode === 'chase') gd.mode = 'patrol'; } sfx.play('ready'); } }
      advance(me, sp.player * dt / 1000, decideMe, eat);
      if (phase === 'play') { updateGuards(dt); collide(); updateSweep(dt); }
    }
    if (phase === 'ready') for (const gd of guards) gd.alarm = Math.max(0, gd.alarm - dt);
    eyeActor();
  }
  function eyeActor() {
    const [px, py] = fpos(me), chasing = guards.some(gd => gd.mode === 'chase' && !gd.closed);
    const look = sweep.phase === 'pass' ? (sweep.axis === 'x' ? [tx(sweep.pos), area.cy] : [area.cx, ty(sweep.pos)]) : [tx(px), ty(py)];
    ctl.gaze = [clamp((look[0] - area.cx) / (area.w / 2), -1, 1), clamp((look[1] - area.cy) / (area.h / 2), -1, 1)];
    const blink = lidT > 0 && lidT < PANO.blinkMs && Math.floor(lidT / 160) % 2;
    ctl.openMul = phase === 'clear' ? 0.5 : lidT > 0 && !blink ? 0.12 : 1;
    ctl.red = Math.max(alarm * 0.8, chasing ? 0.35 : 0, sweep.phase !== 'idle' ? 0.5 : 0);
    ctl.pupil = sweep.phase === 'pass' ? 0.15 : chasing ? 0.25 : 0.45;
    ctl.irr = clamp((level - 1) * 0.1);
  }

  // ——— Rendu ———
  function buildCache() {
    const style = WALLS[vis.walls] || WALLS.double, dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const key = [vis.walls, pal.c, geo.k, geo.tw, m.w, m.h, level, dpr, vis.glow].join('|');
    if (cache && key === cacheKey) return cache;
    cacheKey = key; cache = cache || document.createElement('canvas');
    cache.width = Math.ceil(m.w * geo.tw * dpr) + 4; cache.height = Math.ceil(m.h * geo.th * dpr) + 4;
    const c = cache.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.font = geo.font; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = pal.c; c.shadowColor = pal.c; c.shadowBlur = 6 * (vis.glow ?? 1);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      if (open(m, x, y)) continue;
      const b = wallMask(m, x, y), cx = (x + 0.5) * geo.tw, cy = (y + 0.5) * geo.th;
      c.fillText(style[0][b], cx, cy);
      if (b & 2) c.fillText(style[1], cx + geo.tw / 2, cy);
    }
    return cache;
  }
  function render() {
    if (!m) return;
    const fade = api.fade, { tw, th } = geo;
    g.globalAlpha = fade;
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(geo.ox - 6, geo.oy - 6, m.w * tw + 12, m.h * th + 12);
    // Balayage : annonce (bord pointillé qui clignote), puis bande lumineuse.
    if (sweep.phase !== 'idle') {
      const b = PANO.sweep.band, warn = sweep.phase === 'warn', p = warn ? sweep.from + Math.sign(sweep.to - sweep.from) * 2 : sweep.pos;
      g.fillStyle = warn ? `rgba(255,80,80,${Math.floor(sweep.t / 180) % 2 ? 0.16 : 0.06})` : 'rgba(255,240,210,.2)';
      if (sweep.axis === 'x') g.fillRect(geo.ox + (p - b / 2) * tw, geo.oy, b * tw, m.h * th);
      else g.fillRect(geo.ox, geo.oy + (p - b / 2) * th, m.w * tw, b * th);
      if (warn) api.title('BALAYAGE', geo.oy - 14, COLORS.redHi);
    }
    // Cônes de vision.
    const cv = vis.cones ?? 1;
    if (cv > 0) for (const gd of guards) {
      g.fillStyle = gd.mode === 'chase' ? `rgba(255,59,59,${0.28 * cv})` : `rgba(${gd.rgb},${0.2 * cv})`;
      for (const i of gd.cone) g.fillRect(geo.ox + (i % m.w) * tw, geo.oy + ((i / m.w) | 0) * th, tw, th);
    }
    g.drawImage(buildCache(), geo.ox, geo.oy, cache.width / Math.min(2, globalThis.devicePixelRatio || 1), cache.height / Math.min(2, globalThis.devicePixelRatio || 1));
    g.font = geo.font;
    // Données et paupières.
    const dg = vis.dots || '·';
    for (let i = 0; i < dots.length; i++) if (dots[i]) api.text(dg === 'binaire' ? String((i * 7 + (i >> 3)) % 2) : dg, geo.ox + (i % m.w + 0.5) * tw, geo.oy + (((i / m.w) | 0) + 0.5) * th, dg === 'binaire' ? pal.dim : pal.hi);
    const pulse = 0.6 + 0.4 * Math.sin(api.clock / 160);
    g.font = geo.font.replace(/\d+px/, Math.round(geo.th * 1.35) + 'px');
    for (const l of lids) if (l.on) { g.globalAlpha = fade * pulse; api.glow('#ffd23f', 12); api.text('◉', tx(l.x), ty(l.y), '#ffe89a'); api.noGlow(); }
    g.font = geo.font;
    g.globalAlpha = fade;
    // Gardiens.
    for (const gd of guards) {
      const [fx, fy] = fpos(gd), x = tx(fx), y = ty(fy);
      if (gd.mode === 'eaten') { api.text('˘ ˘', x, y, pal.dim); continue; }
      const blink = gd.closed && lidT < PANO.blinkMs && Math.floor(lidT / 160) % 2;
      const glyph = gd.closed && !blink ? '(-)' : gd.mode === 'chase' ? '(◉)' : '(o)';
      const color = gd.closed ? (blink ? COLORS.white : '#6b7bff') : gd.mode === 'chase' ? COLORS.redHi : gd.color;
      if (!gd.closed) api.glow(color, gd.mode === 'chase' ? 12 : 6);
      api.text(glyph, x, y, color); api.noGlow();
      if (gd.alarm > 0 || (gd.mode === 'chase' && Math.floor(api.clock / 300) % 2)) api.text('!', x, y - th, COLORS.red);
      else if (gd.mode === 'search') api.text('?', x, y - th, '#ffd23f');
    }
    // Joueur.
    if (phase !== 'dead') {
      const [fx, fy] = fpos(me);
      api.glow(COLORS.white, 10); api.text(vis.hero || '@', tx(fx), ty(fy), phase === 'ready' && Math.floor(api.clock / 200) % 2 ? pal.hi : COLORS.white); api.noGlow();
    }
    g.font = api.FONT;
    if (phase === 'ready' && api.state === 'play') api.title(level === 1 && stats.eaten === 0 ? 'PANOPTIQUE' : 'PRÊT', area.cy, pal.hi);
    if (phase === 'clear') api.title(`NIVEAU ${level + 1}`, area.cy + 50, pal.hi);
    g.globalAlpha = 1;
  }

  function steer(d) { want = d; if (me && me.t > 0 && d === reverse(me.d)) { me.x += DIRS[me.d][0]; me.y += DIRS[me.d][1]; me.t = 1 - me.t; me.d = d; } }
  return {
    reset, update, render,
    resize() { place(); },
    eye: () => ({ x: area.cx, y: area.cy, s: clamp(Math.min(area.w, area.h) * 0.4, 90, 260) }),
    level: () => level,
    top: () => ({
      name: phase === 'clear' ? 'NIVEAU VIDÉ' : `NIVEAU ${level} · ${everSeen ? 'REPÉRÉ' : 'INVISIBLE'}`, short: `N${level}`,
      color: everSeen ? COLORS.redHi : undefined, flash: alarm > 0.5,
      bar: total ? left / total : 0, num: `${left} données`,
      power: lidT > 0 && phase === 'play' ? `paupières ${(lidT / 1000).toFixed(1)} s` : everSeen ? '' : 'discrétion ×2',
    }),
    report: () => [['niveau atteint', String(level)], ['données', String(stats.eaten)], ['gardiens effacés', String(stats.erased)], ['niveaux discrets', String(stats.stealth)], ['repéré', stats.seen + ' fois']],
    key(e, k) { const d = PAD[k]; if (d === undefined) return false; steer(d); return true; },
    pointer(type, x, y) {
      if (type === 'down') Object.assign(swipe, { x, y, on: true });
      else if (type === 'up') swipe.on = false;
      else if (swipe.on) {
        const dx = x - swipe.x, dy = y - swipe.y;
        if (Math.hypot(dx, dy) > 18) { steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0)); Object.assign(swipe, { x, y }); }
      }
    },
    tools: [
      { id: 'lid', label: 'paupière', title: 'Fermer tous les yeux', run() { if (m) closeEyes(null); } },
      { id: 'sweep', label: 'balayage', title: 'Le grand œil balaie maintenant', run() { if (m && sweep.phase === 'idle') startSweep(); } },
      { id: 'next', label: 'niveau +1', title: 'Vider le niveau', run() { if (m && phase === 'play') { left = 0; dots.fill(0); clearLevel(); } } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(PANOPTIQUE_DEF, opts); }
