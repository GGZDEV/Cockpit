// CO-112 : « RÉTINE » — arcade cachée de la vue vocale (« ./retine »). Façon Missile Command : l’œil, en haut, fait
// pleuvoir du code malveillant sur la rétine (six amas de cellules et trois silos). Clic / toucher : une interception
// part du silo le plus proche et éclate là où l’on a visé ; son souffle détruit le code, et chaque code détruit éclate
// à son tour (réaction en chaîne : ×2, ×3…). Un souffle qui atteint l’œil l’aveugle un instant (+500).
// Fin de vague : bonus des cellules et munitions restantes. Plus de cellule : la rétine est grillée, fin de partie.
import { launchArcadeGame, COLORS, RAINBOW, createPool, clamp, lerp } from '../arcade/kit.js';
import { RETINA, waveSize, codeSpeed, burstDelay, codeKind, blastRadius, blastDone, aim, pickSilo, pickTarget, codePoints, waveBonus, cellsEarned, curve } from './rules.js';

const GLYPHS = { binaire: '01', hexa: '0123456789ABCDEF', runes: 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾ', katakana: 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿ', symboles: '<>{}[]/\\;$#' };
const CROSS = { plus: ['+'], cible: ['⊕'], crochets: ['[', ']'], viseur: ['─┼─'] };
const CELL = ['▗▟█▙▖', '▝▜█▛▘'], CELL_DEAD = ['  ░  ', ' ░▒░ '];

export const RETINA_DEF = {
  id: 'retina', title: 'RÉTINE', tag: 'retina', palette: 'cyan', lives: 0,
  intro: '[ WARN ] flux de code entrant — protège la rétine',
  controls: [['clic', 'interception (silo le plus proche)'], ['1 2 3', 'tirer depuis un silo précis'], ['chaîne', 'chaque code détruit éclate'], ['souffle → œil', 'l’aveugle (+500)'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['toucher', 'interception'], ['chaîne', 'chaque code détruit éclate'], ['souffle → œil', 'l’aveugle (+500)']],
  cursor: 'crosshair',
  custom: [
    { key: 'glyphs', group: 'perso', label: 'glyphes du code', type: 'select', options: Object.keys(GLYPHS), def: 'binaire' },
    { key: 'cross', group: 'perso', label: 'viseur', type: 'select', options: Object.keys(CROSS), def: 'plus' },
    { key: 'blastStyle', group: 'perso', label: 'explosions', type: 'select', options: ['anneau', 'plein', 'arc-en-ciel'], def: 'anneau' },
    { key: 'trails', group: 'perso', label: 'traînées', min: 0, max: 2, step: 0.05, def: 1, unit: '×' },
  ],
  presets: { 'défense': { accent: 'cyan', glow: 1.8, persist: 0.7, blastStyle: 'plein' } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  const codes = createPool(120, () => ({ x: 0, y: 0, px: 0, py: 0, x0: 0, y0: 0, vx: 0, vy: 0, kind: 'code', t: 0, target: null, split: 0, seedCh: 0, trail: [] }));
  const shots = createPool(30, () => ({ x: 0, y: 0, px: 0, py: 0, x0: 0, y0: 0, tx: 0, ty: 0, vx: 0, vy: 0, ms: 0, t: 0 }));
  const blasts = createPool(80, () => ({ x: 0, y: 0, t: 0, r: 0, chain: 1, own: true, hitEye: false }));
  let cells = [], silos = [], wave = 1, toLaunch = 0, nextBurst = 0, phase = 'wave', phaseT = 0, chainBest = 0, killed = 0, eyeHits = 0, blind = 0, gazeTarget = null;
  const stats = { shots: 0 };

  function layout() {
    const y = area.bottom - api.CH * 1.5, n = RETINA.cells + RETINA.silos, w = area.w / (n + 1);
    const slots = Array.from({ length: n }, (_, i) => area.left + w * (i + 1));
    const siloIdx = [0, Math.floor(n / 2), n - 1];
    let ci = 0, si = 0;
    slots.forEach((x, i) => {
      if (siloIdx.includes(i)) { const s = silos[si++]; if (s) { s.x = x; s.y = y; } }
      else { const c = cells[ci++]; if (c) { c.x = x; c.y = y; } }
    });
  }
  function reset() {
    cells = Array.from({ length: RETINA.cells }, () => ({ x: 0, y: 0, alive: true, flash: 0 }));
    silos = Array.from({ length: RETINA.silos }, () => ({ x: 0, y: 0, ammo: RETINA.ammo, alive: true, flash: 0 }));
    codes.clear(); shots.clear(); blasts.clear();
    wave = 1; chainBest = 0; killed = 0; eyeHits = 0; blind = 0; stats.shots = 0;
    api.setPalette('cyan'); layout(); startWave();
  }
  function startWave() {
    toLaunch = waveSize(wave); nextBurst = 1400; phase = 'wave'; phaseT = 0;
    for (const s of silos) { s.alive = true; s.ammo = RETINA.ammo; }
    ctl.irr = clamp((wave - 1) * 0.12);
    api.log(`[ INFO ] vague ${wave} — ${toLaunch} paquets entrants`, wave > 1 ? 'vx-warn' : '');
  }
  const eyeX = () => area.cx + Math.sin(api.clock / 2300) * area.w * 0.18 * curve(wave + 2);
  const eyeY = () => area.top + Math.max(36, area.h * 0.11);
  const eyeS = () => clamp(area.h * 0.16, 36, 90);

  // ——— Le code ———
  function spawnCode(kind, x, y, target, speed) {
    const t = target || pickTarget(cells, silos, api.rand); if (!t) return;
    const v = aim(x, y, t.x, t.y - 4, speed);
    codes.spawn(c => {
      Object.assign(c, { x, y, px: x, py: y, x0: x, y0: y, vx: v.vx, vy: v.vy, kind, t: 0, target: t, split: kind === 'split' ? api.between(RETINA.code.split.at) : 0, seedCh: Math.floor(api.rand() * 1000) });
      c.trail.length = 0;
    });
  }
  function launchBurst() {
    const n = Math.min(toLaunch, 1 + Math.floor(api.rand() * (2 + wave / 3)));
    const pupil = api.eye.pupilDisc?.() || { x: eyeX(), y: eyeY() };
    for (let i = 0; i < n; i++) {
      const kind = codeKind(wave, api.rand), fromEye = api.rand() < 0.5;
      const x = fromEye ? pupil.x + (api.rand() - 0.5) * 30 : area.left + api.rand() * area.w, y = fromEye ? pupil.y : area.top + 2;
      spawnCode(kind, x, y, null, codeSpeed(wave, api.rand) * (kind === 'bomb' ? 0.7 : 1));
      gazeTarget = codes.items.find(c => c.on && c.t === 0)?.target || gazeTarget;
    }
    toLaunch -= n; if (n) sfx.play('shoot', 0.6);
    nextBurst = burstDelay(wave) * (0.7 + 0.6 * api.rand());
  }
  function destroyCode(c, chain) {
    c.on = false; killed++;
    const pts = codePoints(c.kind, chain), before = api.score; api.score += pts;
    chainBest = Math.max(chainBest, chain);
    const color = c.kind === 'bomb' ? COLORS.redHi : c.kind === 'worm' ? '#ffd23f' : pal.hi;
    api.float(c.x, c.y - 10, chain > 1 ? `×${chain} +${pts}` : '+' + pts, chain > 2 ? COLORS.white : color, chain >= 5);
    sfx.play('hit', Math.min(2.5, 0.8 + 0.12 * chain));
    blasts.spawn(b => Object.assign(b, { x: c.x, y: c.y, t: 0, r: RETINA.blast.r * (c.kind === 'bomb' ? 1.1 : RETINA.blast.chainR), chain: chain + 1, own: false, hitEye: false }));
    if (chain >= 4 && chain % 2 === 0) { api.kick(0.3); api.log(`[ OK ] réaction en chaîne ×${chain}`, 'vx-ok'); }
    const earned = cellsEarned(before, api.score);
    for (let i = 0; i < earned; i++) { const dead = cells.find(x => !x.alive); if (dead) { dead.alive = true; dead.flash = 600; api.float(dead.x, dead.y - 30, 'CELLULE +1', COLORS.white, true); sfx.play('pickup'); } }
  }
  function hitGround(c) {
    c.on = false;
    const t = c.target;
    api.blast(c.x, c.y, COLORS.redHi, 14, 160, 360); api.kick(c.kind === 'bomb' ? 0.9 : 0.5); sfx.play('hurt');
    if (t && t.alive) {
      t.alive = false; if (silos.includes(t)) t.ammo = 0;
      api.burstN(18, t.x, t.y, '▓▒░', COLORS.redHi, 160, 900, 260);
      api.log(silos.includes(t) ? '[ DMG ] silo détruit' : `[ DMG ] cellule grillée — ${cells.filter(x => x.alive).length} restantes`, 'vx-warn');
    }
    if (!cells.some(x => x.alive)) { api.blast(area.cx, area.bottom, COLORS.red, 40, 300, 900); api.gameOver('>> rétine grillée. tu ne verras plus rien.'); }
  }

  // ——— Tirs ———
  function fire(x, y, silo = -1) {
    if (phase !== 'wave') return;
    y = Math.min(y, area.bottom - api.CH * 4); x = clamp(x, area.left, area.right);
    const i = silo >= 0 && silos[silo]?.ammo > 0 && silos[silo].alive ? silo : pickSilo(silos, x);
    if (i < 0) { sfx.play('absorb'); api.float(x, y, 'À SEC', COLORS.redHi); return; }
    const s = silos[i]; s.ammo--; s.flash = 120; stats.shots++;
    const v = aim(s.x, s.y - api.CH, x, y, RETINA.shot.speed);
    shots.spawn(o => Object.assign(o, { x: s.x, y: s.y - api.CH, px: s.x, py: s.y - api.CH, x0: s.x, y0: s.y - api.CH, tx: x, ty: y, vx: v.vx, vy: v.vy, ms: v.ms, t: 0 }));
    sfx.play('shoot', 1.1);
  }

  // ——— Pas de logique ———
  function update(dt) {
    const s = dt / 1000;
    layout();
    phaseT += dt;
    blind = Math.max(0, blind - dt);
    for (const x of [...cells, ...silos]) x.flash = Math.max(0, x.flash - dt);
    if (phase === 'wave') {
      if (blind <= 0 && toLaunch > 0) { nextBurst -= dt; if (nextBurst <= 0) launchBurst(); }
      if (toLaunch <= 0 && codes.count() === 0 && blasts.count() === 0) endWave();
    } else if (phase === 'bonus' && phaseT > 2600) { wave++; startWave(); }
    codes.each(c => {
      c.px = c.x; c.py = c.y; c.t += dt;
      const wob = c.kind === 'worm' ? Math.cos(c.t / 260) * 90 : 0;
      c.x += (c.vx + wob * Math.sign(c.vy || 1) * 0.6) * s; c.y += c.vy * s;
      if (c.t % 60 < dt) { c.trail.push(c.x, c.y); if (c.trail.length > 2 * Math.round(14 * (vis.trails ?? 1))) c.trail.splice(0, 2); }
      // Division : à une hauteur donnée, le paquet se scinde en trois.
      if (c.kind === 'split' && c.split > 0 && (c.y - area.top) / area.h > c.split) {
        c.split = 0; c.kind = 'code';
        for (let k = 0; k < 2; k++) spawnCode('code', c.x, c.y, null, Math.hypot(c.vx, c.vy));
        api.burstN(6, c.x, c.y, '*', pal.hi, 80, 300, 0);
      }
      if (c.y >= (c.target?.y ?? area.bottom) - 6) hitGround(c);
    });
    shots.each(o => {
      o.px = o.x; o.py = o.y; o.t += dt;
      o.x += o.vx * s; o.y += o.vy * s;
      if (o.t >= o.ms) { o.on = false; blasts.spawn(b => Object.assign(b, { x: o.tx, y: o.ty, t: 0, r: RETINA.blast.r, chain: 1, own: true, hitEye: false })); sfx.play('boom'); }
    });
    const pupil = api.eye.pupilDisc?.();
    blasts.each(b => {
      b.t += dt;
      const r = blastRadius(b.t, b.r);
      if (blastDone(b.t)) { b.on = false; return; }
      codes.each(c => { if (Math.hypot(c.x - b.x, c.y - b.y) <= r + 3) destroyCode(c, b.chain); });
      // Le souffle atteint l’œil : il est aveuglé un instant (plus de tirs), gros bonus.
      if (!b.hitEye && pupil && Math.hypot(pupil.x - b.x, pupil.y - b.y) <= r + pupil.r) {
        b.hitEye = true; eyeHits++; blind = 1600; api.score += RETINA.score.eyeHit;
        api.float(pupil.x, pupil.y + 30, `ŒIL AVEUGLÉ +${RETINA.score.eyeHit}`, COLORS.white, true);
        api.flash(120); api.kick(0.6); api.shockwave(pupil.x, pupil.y); sfx.play('crit');
        api.log('[ OK ] œil aveuglé', 'vx-ok');
      }
    });
    // L’œil : il regarde sa prochaine cible, se plisse quand il tire, se ferme quand il est aveuglé.
    const tg = gazeTarget && (gazeTarget.alive !== false) ? gazeTarget : null;
    ctl.gaze = tg ? [clamp((tg.x - eyeX()) / (area.w * 0.5), -1, 1), -1] : undefined;
    ctl.openMul = blind > 0 ? 0.08 : 1; ctl.red = blind > 0 ? 0.5 : 0;
    ctl.pupil = phase === 'bonus' ? 0.2 : 0.5 + 0.3 * Math.sin(api.clock / 600);
  }
  function endWave() {
    phase = 'bonus'; phaseT = 0;
    const alive = cells.filter(c => c.alive).length, ammo = silos.reduce((a, s) => a + s.ammo, 0);
    const bonus = waveBonus(wave, alive, ammo);
    api.score += bonus; sfx.play('win');
    api.float(area.cx, area.cy, `VAGUE ${wave} · +${bonus}`, COLORS.white, true);
    api.log(`[ OK ] vague ${wave} contenue — bonus ${bonus}`, 'vx-ok');
  }

  // ——— Rendu ———
  function drawBlast(b) {
    const r = blastRadius(b.t, b.r); if (r <= 1) return;
    const style = vis.blastStyle, n = Math.max(8, Math.round(r / 3.2));
    api.glow(b.own ? pal.c : COLORS.white, 10);
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + b.t / 400, ch = '*+·@#'[(i + Math.floor(b.t / 70)) % 5];
      const color = style === 'arc-en-ciel' ? RAINBOW[(i + b.chain) % RAINBOW.length] : b.chain > 1 ? (i % 2 ? COLORS.white : pal.hi) : pal.c;
      api.text(ch, b.x + Math.cos(a) * r, b.y + Math.sin(a) * r, color);
      if (style === 'plein' && r > 14) api.text('░', b.x + Math.cos(a) * r * 0.5, b.y + Math.sin(a) * r * 0.5, pal.dim);
    }
    api.noGlow();
  }
  function render() {
    const fade = api.fade, glyphs = GLYPHS[vis.glyphs] || GLYPHS.binaire;
    g.globalAlpha = fade;
    // Sol : la rétine (cellules) et les silos.
    g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(area.left, area.bottom - api.CH * 3, area.w, api.CH * 3);
    api.text('▁'.repeat(Math.ceil(area.w / api.charW)), area.left, area.bottom - api.CH * 0.2, pal.dim, 'left');
    for (const c of cells) {
      const art = c.alive ? CELL : CELL_DEAD, col = c.flash > 0 && Math.floor(c.flash / 80) % 2 ? COLORS.white : c.alive ? pal.c : COLORS.redDim;
      art.forEach((l, i) => api.cells(l, c.x - 2.5 * api.charW, c.y - api.CH * (1 - i), col));
    }
    silos.forEach((s, i) => {
      const col = !s.alive ? COLORS.redDim : s.flash > 0 ? COLORS.white : s.ammo ? pal.hi : pal.dim;
      api.cells(s.alive ? '/▲\\' : '/x\\', s.x - 1.5 * api.charW, s.y - api.CH, col);
      api.text(s.alive ? '▮'.repeat(Math.ceil(s.ammo / 2)) || '·' : '', s.x, s.y + api.CH * 0.2, pal.dim);
      if (!api.coarse) api.text(String(i + 1), s.x, s.y - api.CH * 2.2, pal.dim);
    });
    // Code qui tombe : une traînée de glyphes, une tête blanche.
    codes.each(c => {
      const color = c.kind === 'bomb' ? COLORS.redHi : c.kind === 'worm' ? '#ffd23f' : c.kind === 'split' ? '#ff8fe0' : pal.hi;
      for (let i = 0; i < c.trail.length; i += 2) {
        g.globalAlpha = fade * (0.15 + 0.6 * i / c.trail.length);
        api.text(glyphs[(c.seedCh + i / 2) % glyphs.length], c.trail[i], c.trail[i + 1], color);
      }
      g.globalAlpha = fade; api.glow(color, 8);
      api.text(c.kind === 'bomb' ? '◉' : c.kind === 'split' ? '◆' : glyphs[(c.seedCh + Math.floor(api.clock / 90)) % glyphs.length], api.ix(c), api.iy(c), COLORS.white);
      api.noGlow();
    });
    shots.each(o => {
      g.globalAlpha = fade * 0.5; g.strokeStyle = pal.dim; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(o.x0, o.y0); g.lineTo(api.ix(o), api.iy(o)); g.stroke(); g.setLineDash([]);
      g.globalAlpha = fade; api.text('×', o.tx, o.ty, pal.dim); api.glow(COLORS.white, 8); api.text('•', api.ix(o), api.iy(o), COLORS.white); api.noGlow();
    });
    blasts.each(drawBlast);
    // Viseur.
    const p = api.pointer;
    if (p.on && !api.coarse && api.state === 'play') {
      const cr = CROSS[vis.cross] || CROSS.plus;
      if (cr.length === 2) { api.text(cr[0], p.x - 7, p.y, COLORS.white); api.text(cr[1], p.x + 7, p.y, COLORS.white); } else api.text(cr[0], p.x, p.y, COLORS.white);
    }
    if (phase === 'bonus' && api.state === 'play') api.title(`VAGUE ${wave + 1}`, area.cy + 40, pal.hi);
    if (wave === 1 && phaseT < 4000 && api.state === 'play' && killed === 0) api.title('RÉTINE', area.cy - 20, pal.hi);
    g.globalAlpha = 1;
  }

  return {
    reset, update, render,
    resize: layout,
    eye: () => ({ x: eyeX(), y: eyeY(), s: eyeS() }),
    level: () => wave,
    top: () => {
      const left = toLaunch + codes.count(), total = waveSize(wave);
      return { name: `VAGUE ${wave} · ${blind > 0 ? 'AVEUGLÉ' : 'ARGUS'}`, short: `V${wave}`, bar: total ? left / total : 0, num: `${left} paquets · ${cells.filter(c => c.alive).length}/${RETINA.cells} cellules`, power: chainBest > 1 ? `chaîne max ×${chainBest}` : '', sub: `munitions ${silos.reduce((a, s) => a + s.ammo, 0)}` };
    },
    report: () => [['vague atteinte', String(wave)], ['code détruit', String(killed)], ['chaîne max', '×' + chainBest], ['œil aveuglé', String(eyeHits)], ['tirs', String(stats.shots)]],
    pointer(type, x, y, e) { if (type === 'down' && (e.button === 0 || e.pointerType !== 'mouse')) fire(x, y); },
    key(e, k) { if (k === '1' || k === '2' || k === '3') fire(api.pointer.x || area.cx, api.pointer.y || area.cy, +k - 1); else if (k === ' ' && api.pointer.on) fire(api.pointer.x, api.pointer.y); },
    tools: [
      { id: 'rain', label: 'averse', title: 'Lâcher 12 paquets', run() { for (let i = 0; i < 12; i++) spawnCode(codeKind(wave + 6), area.left + Math.random() * area.w, area.top, null, 90); } },
      { id: 'chain', label: 'chaîne', title: 'Explosion au centre (chaîne)', run() { blasts.spawn(b => Object.assign(b, { x: area.cx, y: area.cy, t: 0, r: RETINA.blast.r * 1.5, chain: 1, own: true, hitEye: false })); } },
      { id: 'next', label: 'vague +1', title: 'Passer à la vague suivante', run() { codes.clear(); toLaunch = 0; wave++; startWave(); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(RETINA_DEF, opts); }
