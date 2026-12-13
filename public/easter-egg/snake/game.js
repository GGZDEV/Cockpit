// CO-112 : « NERF.OPTIQUE » — arcade cachée de la vue vocale (« ./nerf »). Snake qui fuit le regard : le serpent est
// un câble de caractères qui mange des données ◆ ; le regard du grand œil est une zone éclairée qui balaie le terrain
// (l’œil regarde vraiment là). Tête dans la lumière : la jauge de brûlure monte, pleine elle grille la queue. Hors du
// regard, le multiplicateur de discrétion grimpe. Bonus : donnée dorée, lentille (invisible), bombe de pixels (œil
// aveuglé). Obstacles avec les niveaux ; le regard accélère puis se dédouble. Mort : un mur, soi-même, ou trop court.
import { launchArcadeGame, COLORS, clamp } from '../arcade/kit.js';
import { SNAKE, DIRS, fitGrid, queueTurn, relTurn, collision, inGaze, burnStep, burnTail, stealthMult, dataPoints, levelFor, stepMs, gazeCount, gazeSpeed, gazeRadius, obstacleCount, rollBonus, freeCell, obstacle, moveGaze, curve } from './rules.js';

// Corps : glyphe selon les voisins (bits : 1 haut, 2 droite, 4 bas, 8 gauche) ou suite de caractères, et liaison
// horizontale entre deux cases.
const BODY = {
  'câble': { joint: '▪║═╚║║╔╠═╝═╩╗╣╦╬', link: '═' },
  binaire: { seq: '0110100111', link: '' },
  perles: { seq: 'o', link: '-' },
  ADN: { seq: 'ATGC', link: '≡', colors: ['#ff6b8f', '#3bd5ff', '#ffd23f', '#3dff8f'] },
};
const HEADS = { 'œil': () => '◉', '@': () => '@', 'flèche': d => '▲▶▼◀'[d], 'tête': () => '☻' };
const ITEM = { data: ['◆', null], gold: ['◆', '#ffd23f'], lens: ['◎', '#9be9ff'], bomb: ['✸', '#ff8fe0'] };
const PAD = { arrowup: 0, z: 0, w: 0, arrowright: 1, d: 1, arrowdown: 2, s: 2, arrowleft: 3, q: 3, a: 3 };

export const SNAKE_DEF = {
  id: 'snake', title: 'NERF.OPTIQUE', tag: 'nerf', palette: 'teal', lives: 0,
  intro: '[ WARN ] nerf optique exposé — fuis le regard',
  controls: [['flèches / ZQSD', 'diriger (2 virages d’avance)'], ['◆', 'donnée × multiplicateur de discrétion'], ['regard', 'la tête y brûle ; pleine jauge : la queue grille'], ['◆ ◎ ✸', 'dorée · lentille (invisible) · bombe (aveugle l’œil)'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['glisser', 'changer de direction'], ['⟲ ⟳', 'tourner à gauche / à droite'], ['regard', 'la tête y brûle : fuis la lumière']],
  pads: [{ id: 'left', label: '⟲', title: 'Tourner à gauche' }, { id: 'right', label: '⟳', title: 'Tourner à droite' }],
  custom: [
    { key: 'body', group: 'perso', label: 'corps', type: 'select', options: Object.keys(BODY), def: 'câble' },
    { key: 'head', group: 'perso', label: 'tête', type: 'select', options: Object.keys(HEADS), def: 'œil' },
    { key: 'food', group: 'perso', label: 'glyphe des données', type: 'select', options: ['◆', '◇', '¤', '$', '#'], def: '◆' },
    { key: 'fade', group: 'perso', label: 'fondu de la traîne', min: 0, max: 1, step: 0.05, def: 0.6 },
  ],
  presets: { 'ADN': { accent: 'rose', body: 'ADN', head: 'tête', fade: 0.2, glow: 1.5 } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  let cols = 30, rows = 22, geo = { k: 1, tw: 14, th: 12, ox: 0, oy: 0, font: '' };
  let body = [], dir = 1, queue = [], grow = 0, stepT = 0, level = 1, eaten = 0, burn = 0, outMs = 0, mult = 1;
  let blocked = new Set(), items = [], gazes = [], lens = 0, blind = 0, phase = 'ready', phaseT = 0, lit = false, hitT = 0;
  const stats = { maxLen: 0, maxMult: 1, burnt: 0, gold: 0 };
  const swipe = { x: 0, y: 0, on: false };

  // ——— Géométrie ———
  const field = () => ({ w: area.w, h: area.h - (api.coarse ? 80 : 0) });
  function place() {
    const f = field(), k = Math.min(1.7, Math.max(0.5, Math.min(f.w / (cols * 2 * api.charW), f.h / (rows * api.CH))));
    const tw = 2 * api.charW * k, th = api.CH * k;
    geo = { k, tw, th, ox: area.cx - cols * tw / 2, oy: area.top + (f.h - rows * th) / 2, font: api.FONT.replace(/\d+px/, Math.round(api.CH * k) + 'px') };
  }
  const tx = x => geo.ox + (x + 0.5) * geo.tw, ty = y => geo.oy + (y + 0.5) * geo.th;
  const aspect = () => geo.tw / geo.th;
  const taken = () => { const s = new Set(blocked); for (const [x, y] of body) s.add(y * cols + x); for (const it of items) s.add(it.y * cols + it.x); return s; };

  // ——— Partie ———
  function reset() {
    const f = fitGrid(field().w, field().h, api.charW, api.CH); cols = f.cols; rows = f.rows; place();
    const y = rows >> 1, x = Math.max(SNAKE.start + 1, cols >> 2);
    body = Array.from({ length: SNAKE.start }, (_, i) => [x - i, y]); dir = 1; queue = []; grow = 0; stepT = 0;
    level = 1; eaten = 0; burn = 0; outMs = 0; mult = 1; lens = 0; blind = 0; hitT = 0;
    blocked = new Set(); items = []; gazes = [];
    Object.assign(stats, { maxLen: SNAKE.start, maxMult: 1, burnt: 0, gold: 0 });
    phase = 'ready'; phaseT = 0; api.setPalette('teal');
    spawnItem('data'); syncGazes();
  }
  function spawnItem(kind) {
    const c = freeCell(cols, rows, taken(), api.rand, body[0], kind === 'data' ? 3 : 6); if (!c) return;
    items.push({ kind, x: c[0], y: c[1], life: kind === 'data' ? Infinity : kind === 'gold' ? SNAKE.bonus.goldMs : SNAKE.bonus.lifeMs, born: api.clock });
  }
  function syncGazes() {
    while (gazes.length < gazeCount(level)) {
      const x = api.rand() * cols, y = api.rand() * rows;
      gazes.push({ x, y, tx: x, ty: y, r: gazeRadius(level), t: 0 });
      if (gazes.length > 1) { api.log('[ WARN ] le regard se dédouble', 'vx-warn'); api.float(area.cx, area.cy, 'REGARD ×2', COLORS.redHi, true); sfx.play('rage'); api.shockwave(api.eyePos.x, api.eyePos.y); }
    }
    for (const gz of gazes) gz.r = gazeRadius(level);
  }
  function levelUp() {
    level++; syncGazes(); sfx.play('win'); api.flash(80);
    api.float(area.cx, area.cy - 30, `NIVEAU ${level}`, COLORS.white, true);
    api.log(`[ OK ] niveau ${level} — le regard accélère`, 'vx-ok');
    const want = obstacleCount(level), have = () => blocked.size;
    for (let n = 0; n < 12 && have() < want * 3; n++) {
      const cells = obstacle(cols, rows, taken(), api.rand, body[0]); if (!cells) break;
      for (const c of cells) { blocked.add(c); api.burstN(3, tx(c % cols), ty(Math.floor(c / cols)), '▓▒░', pal.dim, 70, 500, 0); }
    }
  }

  // ——— Le serpent ———
  function step() {
    if (queue.length) dir = queue.shift();
    const [hx, hy] = body[0], nx = hx + DIRS[dir][0], ny = hy + DIRS[dir][1];
    const hit = collision(nx, ny, body, cols, rows, blocked, grow > 0);
    if (hit && !api.invincible) return die(hit === 'self' ? '>> le câble s’est mordu. court-circuit.' : '>> le câble a heurté un mur. signal perdu.');
    if (hit) return;
    body.unshift([nx, ny]);
    if (grow > 0) grow--; else body.pop();
    stats.maxLen = Math.max(stats.maxLen, body.length);
    const it = items.findIndex(o => o.x === nx && o.y === ny);
    if (it >= 0) eat(items.splice(it, 1)[0]);
  }
  function eat(o) {
    const pts = dataPoints(o.kind, mult), x = tx(o.x), y = ty(o.y);
    api.score += pts; api.float(x, y - 12, mult > 1 ? `+${pts} ×${mult}` : '+' + pts, o.kind === 'gold' ? '#ffd23f' : COLORS.white, o.kind === 'gold');
    api.burstN(o.kind === 'data' ? 6 : 12, x, y, '◆·*', ITEM[o.kind][1] || pal.hi, 110, 500, 0);
    if (o.kind === 'data') {
      eaten++; grow += 1; sfx.play('pickup', 1 + Math.min(1, (mult - 1) * 0.2));
      spawnItem('data');
      const b = rollBonus(api.rand); if (b && !items.some(i => i.kind === b)) spawnItem(b);
      if (levelFor(eaten) > level) levelUp();
    } else if (o.kind === 'gold') { grow += 3; stats.gold++; sfx.play('super'); api.kick(0.3); }
    else if (o.kind === 'lens') { lens = SNAKE.bonus.lensMs; sfx.play('teleport'); api.log('[ OK ] lentille — invisible au regard', 'vx-ok'); }
    else { blind = SNAKE.bonus.bombMs; sfx.play('massive'); api.flash(160); api.kick(0.7); api.shockwave(api.eyePos.x, api.eyePos.y); api.log('[ OK ] bombe de pixels — l’œil est aveuglé', 'vx-ok'); for (const gz of gazes) api.burstN(20, tx(gz.x), ty(gz.y), '█▓▒░', i => ['#ff8fe0', '#3bd5ff', '#ffd23f'][i % 3], 200, 700, 0); }
  }
  function die(message) {
    const [hx, hy] = body[0];
    api.blast(tx(hx), ty(hy), COLORS.redHi, 24, 240, 600);
    body.forEach(([x, y], i) => i % 2 || api.burst(tx(x), ty(y), '░', pal.c, 90, 700, 80));
    api.kick(1); api.flash(150); ctl.smile = 1; phase = 'dead';
    api.gameOver(message);
  }
  function scorch() {
    const res = burnTail(body.length);
    const lost = body.splice(Math.max(1, res.len));
    stats.burnt += lost.length; burn = SNAKE.burn.after; hitT = 400;
    for (const [x, y] of lost) { api.burstN(5, tx(x), ty(y), '▓▒░*', i => i % 2 ? COLORS.redHi : '#ffd23f', 120, 700, -40); }
    sfx.play('hurt'); api.kick(0.6); api.flash(90);
    api.float(tx(body[0][0]), ty(body[0][1]) - 14, `BRÛLÉ −${lost.length}`, COLORS.redHi, true);
    if (res.dead && !api.invincible) die('>> le câble a fondu dans le regard.');
  }

  // ——— Le regard ———
  function updateGazes(dt) {
    const [hx, hy] = body[0], hunt = 1 - 0.6 * curve(level);
    gazes.forEach((gz, i) => {
      gz.t -= dt;
      const arrived = moveGaze(gz, dt, gazeSpeed(level) * (blind > 0 ? 0.3 : 1) * (i ? 0.85 : 1));
      if (gz.t <= 0 || arrived) {
        gz.t = api.between(SNAKE.gaze.retargetMs);
        // Le premier regard traque la tête, le second guette où elle va ; sous lentille, ils cherchent au hasard.
        const lead = i ? 6 : 1, spread = 7 * hunt;
        const [bx, by] = lens > 0 ? [api.rand() * cols, api.rand() * rows] : [hx + DIRS[dir][0] * lead, hy + DIRS[dir][1] * lead];
        gz.tx = clamp(bx + (api.rand() - 0.5) * spread, 0, cols - 1); gz.ty = clamp(by + (api.rand() - 0.5) * spread, 0, rows - 1);
      }
    });
  }

  // ——— Pas de logique ———
  function update(dt) {
    phaseT += dt; hitT = Math.max(0, hitT - dt);
    if (phase === 'ready') { if (phaseT > 1100) { phase = 'play'; api.sfx.drone(1); } eyeActor(); return; }
    if (phase !== 'play') return;
    lens = Math.max(0, lens - dt); blind = Math.max(0, blind - dt);
    updateGazes(dt);
    stepT += dt;
    const ms = stepMs(level);
    while (stepT >= ms && phase === 'play') { stepT -= ms; step(); }
    if (phase !== 'play') return;
    for (const o of items) { o.life -= dt; if (o.life <= 0) { o.gone = true; api.burstN(4, tx(o.x), ty(o.y), '·', pal.dim, 40, 300, 0); } }
    items = items.filter(o => !o.gone);
    // Lumière sur la tête : brûlure ; dehors : discrétion.
    const [hx, hy] = body[0];
    lit = lens <= 0 && blind <= 0 && gazes.some(gz => inGaze(hx, hy, gz, aspect()));
    const b = burnStep(burn, lit, dt); burn = b.burn;
    if (lit) { if (mult > 1) { api.float(tx(hx), ty(hy) - 14, 'VU', COLORS.redHi); sfx.play('warn'); } outMs = 0; if (Math.random() < 0.5) api.spark(tx(hx) + (Math.random() - 0.5) * 8, ty(hy), (Math.random() - 0.5) * 40, -60, 0, 400, '*', '#ffd23f'); }
    else outMs += dt;
    const m = lit ? 1 : stealthMult(outMs);
    if (m > mult) { api.float(tx(hx), ty(hy) - 14, `×${m}`, '#ffd23f'); sfx.play('ding', 0.8 + m * 0.1); }
    mult = m; stats.maxMult = Math.max(stats.maxMult, mult);
    if (b.full) scorch();
    eyeActor();
  }
  function eyeActor() {
    const gz = gazes[0], e = api.eyePos;
    if (gz) ctl.gaze = [clamp((tx(gz.x) - e.x) / (area.w / 2), -1, 1), clamp((ty(gz.y) - e.y) / (area.h / 2), -1, 1)];
    ctl.red = Math.max(burn * 0.9, hitT > 0 ? 0.8 : 0);
    ctl.pupil = lens > 0 ? 0.85 : lit ? 0.12 : 0.3;
    ctl.openMul = blind > 0 ? (Math.floor(blind / 120) % 3 ? 0.08 : 0.4) : 1;
    ctl.irr = clamp((level - 1) * 0.1);
  }

  // ——— Rendu ———
  function drawGaze(gz) {
    const r = gz.r, x0 = Math.floor(gz.x - r / aspect()), x1 = Math.ceil(gz.x + r / aspect()), y0 = Math.floor(gz.y - r), y1 = Math.ceil(gz.y + r);
    const cx = tx(gz.x), cy = ty(gz.y), pupil = api.eye.pupilDisc?.();
    if (blind > 0) { // aveuglé : neige de pixels à la place du regard
      for (let i = 0; i < 18; i++) api.text('█▓▒░'[i % 4], cx + (Math.random() - 0.5) * r * geo.tw, cy + (Math.random() - 0.5) * r * geo.th * 1.6, ['#ff8fe0', '#3bd5ff', '#ffd23f'][i % 3]);
      return;
    }
    // Projecteur : faisceau depuis la pupille jusqu’au disque.
    if (pupil) {
      const a = Math.atan2(cy - pupil.y, cx - pupil.x) + Math.PI / 2, rp = r * geo.th;
      g.fillStyle = `rgba(255,236,190,${lens > 0 ? 0.02 : 0.05})`; g.beginPath(); g.moveTo(pupil.x, pupil.y);
      g.lineTo(cx + Math.cos(a) * rp, cy + Math.sin(a) * rp); g.lineTo(cx - Math.cos(a) * rp, cy - Math.sin(a) * rp); g.fill();
    }
    for (let y = Math.max(0, y0); y <= Math.min(rows - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(cols - 1, x1); x++) {
      const d = Math.hypot((x - gz.x) * aspect(), y - gz.y) / r; if (d > 1) continue;
      g.fillStyle = `rgba(255,236,190,${(lens > 0 ? 0.05 : 0.14 + 0.26 * (1 - d)) * (0.85 + 0.15 * Math.sin(api.clock / 90))})`;
      g.fillRect(geo.ox + x * geo.tw, geo.oy + y * geo.th, geo.tw, geo.th);
    }
    g.strokeStyle = lens > 0 ? 'rgba(255,236,190,.15)' : 'rgba(255,236,190,.45)'; g.setLineDash([3, 5]); g.beginPath();
    g.arc(cx, cy, r * geo.th, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
  }
  function drawBody() {
    const style = BODY[vis.body] || BODY['câble'], n = body.length, fade = vis.fade ?? 0.6, fa = api.fade;
    const nb = (i, j) => { const [ax, ay] = body[i], [bx, by] = body[j]; return bx > ax ? 2 : bx < ax ? 8 : by > ay ? 4 : 1; };
    for (let i = n - 1; i >= 0; i--) {
      const [x, y] = body[i], k = n > 1 ? i / (n - 1) : 0;
      let mask = 0; if (i > 0) mask |= nb(i, i - 1); if (i < n - 1) mask |= nb(i, i + 1);
      const hot = burn > 0.5 && i > n - 1 - SNAKE.burn.cut && Math.floor(api.clock / 90) % 2;
      const color = hot ? COLORS.redHi : style.colors ? style.colors[i % 4] : i === 0 ? COLORS.white : pal.c;
      g.globalAlpha = fa * (lens > 0 ? 0.45 : 1) * (1 - fade * k);
      if (i === 0) {
        api.glow(lit ? COLORS.redHi : COLORS.white, 12);
        api.text((HEADS[vis.head] || HEADS['œil'])(dir), tx(x), ty(y), lit ? '#ffd0a0' : COLORS.white); api.noGlow();
      } else { api.glow(color, 5); api.text(style.joint ? style.joint[mask] : style.seq[i % style.seq.length], tx(x), ty(y), color); }
      if (style.link && mask & 2) api.text(style.link, tx(x) + geo.tw / 2, ty(y), color);
      api.noGlow();
    }
    g.globalAlpha = fa;
  }
  function render() {
    const fa = api.fade, { tw, th } = geo;
    g.globalAlpha = fa;
    g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(geo.ox, geo.oy, cols * tw, rows * th);
    for (const gz of gazes) drawGaze(gz);
    g.font = geo.font;
    // Cadre (les murs) et obstacles.
    g.strokeStyle = pal.dim; g.lineWidth = 2; g.strokeRect(geo.ox - 3, geo.oy - 3, cols * tw + 6, rows * th + 6); g.lineWidth = 1;
    for (const c of blocked) api.text('▓▓', tx(c % cols), ty(Math.floor(c / cols)), pal.dim);
    for (const o of items) {
      const [ch, color] = ITEM[o.kind], blink = o.life < 1500 && Math.floor(o.life / 120) % 2;
      if (blink) continue;
      const glyph = o.kind === 'data' || o.kind === 'gold' ? vis.food || ch : ch, col = color || pal.hi;
      api.glow(col, o.kind === 'data' ? 6 : 14); api.text(glyph, tx(o.x), ty(o.y) + (o.kind === 'data' ? 0 : Math.sin(api.clock / 150) * 2), col); api.noGlow();
    }
    drawBody();
    g.font = api.FONT;
    if (phase === 'ready' && api.state === 'play') api.title('NERF.OPTIQUE', area.cy - 40, pal.hi);
    // Jauge de brûlure, sous la tête quand elle chauffe.
    if (burn > 0.02 && body[0]) {
      const n = 8, f = Math.round(burn * n), [hx, hy] = body[0];
      api.text('▕' + '█'.repeat(f) + '░'.repeat(n - f) + '▏', tx(hx), ty(hy) + th * 1.2, burn > 0.7 ? COLORS.redHi : '#ffd23f');
    }
    g.globalAlpha = 1;
  }

  function steer(d) { queue = queueTurn(queue, d, dir); }
  return {
    reset, update, render,
    resize() { place(); },
    eye: () => ({ x: area.cx, y: area.top + field().h / 2, s: clamp(Math.min(area.w, field().h) * 0.42, 90, 260) }),
    level: () => level,
    top: () => ({
      name: `NIVEAU ${level} · ${lit ? 'DANS LE REGARD' : '×' + mult}`, short: `N${level} ×${mult}`,
      color: lit || burn > 0.5 ? COLORS.redHi : undefined, flash: hitT > 0,
      bar: burn, num: `${body.length} segments`,
      power: lens > 0 ? `lentille ${(lens / 1000).toFixed(1)} s` : blind > 0 ? `œil aveuglé ${(blind / 1000).toFixed(1)} s` : `discrétion ×${mult}`,
    }),
    report: () => [['niveau atteint', String(level)], ['données', String(eaten)], ['longueur max', String(stats.maxLen)], ['multiplicateur max', '×' + stats.maxMult], ['segments brûlés', String(stats.burnt)], ['données dorées', String(stats.gold)]],
    key(e, k) { const d = PAD[k]; if (d === undefined) return false; steer(d); return true; },
    pad(id, down) { if (down) steer(relTurn(queue, dir, id)); },
    pointer(type, x, y) {
      if (type === 'down') Object.assign(swipe, { x, y, on: true });
      else if (type === 'up') swipe.on = false;
      else if (swipe.on) {
        const dx = x - swipe.x, dy = y - swipe.y;
        if (Math.hypot(dx, dy) > 22) { steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0)); Object.assign(swipe, { x, y }); }
      }
    },
    tools: [
      { id: 'grow', label: 'longueur +5', title: 'Allonger le serpent de 5', run() { grow += 5; } },
      { id: 'lens', label: 'lentille', title: 'Lentille (invisible 5 s)', run() { lens = SNAKE.bonus.lensMs; } },
      { id: 'bomb', label: 'bombe', title: 'Bombe de pixels (œil aveuglé)', run() { if (body.length) eat({ kind: 'bomb', x: body[0][0], y: body[0][1] }); } },
      { id: 'next', label: 'niveau +1', title: 'Passer au niveau suivant', run() { eaten = level * SNAKE.perLevel; levelUp(); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(SNAKE_DEF, opts); }
