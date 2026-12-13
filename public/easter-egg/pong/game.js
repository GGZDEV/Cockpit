// CO-112 : « PING-ŒIL » — arcade cachée de la vue vocale (« ./pong »). Pong vertical : ta raquette en bas, en haut la
// paupière de l’œil, qu’il pilote (l’œil glisse avec elle). Il prédit parfaitement les trajectoires droites, rebonds
// compris (il plisse les yeux quand il calcule, sa cible s’affiche) : pour marquer, donne de l’effet (vitesse de la
// raquette au contact → la balle se courbe), multiplie les rebonds, charge ta frappe (maintenir puis relâcher juste avant
// le contact), ou profite de ses clignements (paupière figée, annoncés par un tremblement). Manches en 5 points ; chaque
// manche gagnée fait monter l’œil d’un niveau (vitesse, prédiction, effets, attaques : raquette qui rétrécit, balle
// fantôme, balle dédoublée). Deux manches perdues : fin de partie.
import { launchArcadeGame, COLORS, createPool, clamp, lerp, approach } from '../arcade/kit.js';
import { PONG, eyeLevel, attackFor, predict, paddleBounce, chargeLevel, chargedSpeed, ballSpeed, rallyMult, goalPoints, setBonus, setWinner } from './rules.js';

const SKINS = { barre: n => '╞' + '═'.repeat(n - 2) + '╡', bloc: n => '▄'.repeat(n), crochets: n => '[' + '='.repeat(n - 2) + ']', onde: n => '≈~'.repeat(n).slice(0, n) };
const BALLS = { rond: '●', 'œil': 'ʘ', 'étoile': '✱', 'carré': '■' };
const TRAILS = ['glyphes', 'points', 'code', 'aucune'];
const NETS = { tirets: '- ', points: '· ', cils: '╵╷', aucun: '' };
const LEVEL_PAL = ['green', 'cyan', 'violet', 'magenta', 'amber', 'red', 'gold'];
const ATTACK_TXT = { shrink: 'RAQUETTE RÉTRÉCIE', ghost: 'BALLE FANTÔME', split: 'BALLE DÉDOUBLÉE' };

export const PONG_DEF = {
  id: 'pong', title: 'PING-ŒIL', tag: 'pong', palette: 'green', lives: PONG.lives, maxLives: PONG.lives,
  intro: '[ WARN ] l’œil a déjà calculé ta trajectoire',
  controls: [['souris / ← →  Q D', 'raquette'], ['Espace / clic maintenu', 'charger, relâcher juste avant le contact'], ['vitesse au contact', 'effet : la balle se courbe'], ['clignement', 'paupière figée : vise-le'], ['Échap', 'pause   V apparence   M son']],
  controlsTouch: [['glisser', 'raquette (vitesse = effet)'], ['doigt immobile', 'charger, puis glisser au contact'], ['lever le doigt', 'service']],
  keys: { ArrowLeft: 'left', KeyA: 'left', KeyQ: 'left', ArrowRight: 'right', KeyD: 'right' },
  custom: [
    { key: 'skin', group: 'perso', label: 'raquette', type: 'select', options: Object.keys(SKINS), def: 'barre' },
    { key: 'ball', group: 'perso', label: 'balle', type: 'select', options: Object.keys(BALLS), def: 'rond' },
    { key: 'trail', group: 'perso', label: 'traînée', type: 'select', options: TRAILS, def: 'glyphes' },
    { key: 'net', group: 'perso', label: 'filet', type: 'select', options: Object.keys(NETS), def: 'tirets' },
  ],
  presets: { 'néon': { accent: 'magenta', glow: 1.9, persist: 0.55, ball: 'œil', trail: 'code', net: 'cils' } },
  create,
};

function create(api) {
  const { g, area, sfx, ctl, pal, vis } = api;
  const F = { left: 0, right: 0, top: 0, bot: 0, h: 1, w: 1 };            // terrain : murs, ligne de la paupière, ligne du joueur
  const me = { x: 0, px: 0, vx: 0, target: null, shrink: false };
  const lid = { x: 0, px: 0, vx: 0, target: 0, think: 0, err: 0, aimOff: 0, pred: null };
  const balls = createPool(4, () => ({ x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, spin: 0, spin0: 0, bounces: 0, charged: false, perfect: false, ghost: false, split: false, from: 'me', trail: [] }));
  const blink = { state: 'idle', t: 0, next: 8000, after: 0 };   // after : grâce juste après la réouverture
  const hold = { on: false, ms: 0, relAt: -1e9, rel: 0, touch: false, still: 0, fx: 0 };
  let glitchT = 0, level = 1, set = 1, pts = { me: 0, eye: 0 }, phase = 'serve', phaseT = 0, server = 'me', hits = 0, squint = 0, smile = 0, hurt = 0, banner = '';
  const stats = { goals: 0, setsWon: 0, longest: 0, spinGoals: 0, blinkGoals: 0, charged: 0 };
  const L = () => eyeLevel(level);
  const half = () => (PONG.paddle.cells * (me.shrink ? PONG.paddle.shrink : 1)) * api.charW / 2;
  const lidHalf = () => PONG.paddle.cells * api.charW / 2;
  const R = () => api.charW * 0.5;
  const eyeS = () => clamp(area.h * 0.11, 34, 78);
  const eyeY = () => area.top + eyeS() * 0.62;

  function layout() {
    F.left = area.left + api.charW * 1.5; F.right = area.right - api.charW * 1.5;
    F.top = eyeY() + eyeS() * 0.5 + api.CH * 0.8; F.bot = area.bottom - api.CH * 1.6;
    F.h = Math.max(100, F.bot - F.top); F.w = F.right - F.left;
    me.x = clamp(me.x || area.cx, F.left + half(), F.right - half()); lid.x = clamp(lid.x || area.cx, F.left + lidHalf(), F.right - lidHalf());
  }
  function reset() {
    level = 1; set = 1; Object.assign(stats, { goals: 0, setsWon: 0, longest: 0, spinGoals: 0, blinkGoals: 0, charged: 0 });
    me.x = lid.x = 0; layout(); startSet();
  }
  function startSet() {
    pts = { me: 0, eye: 0 }; balls.clear(); me.shrink = false;
    api.setPalette(LEVEL_PAL[(level - 1) % LEVEL_PAL.length]);
    ctl.irr = clamp((level - 1) * 0.15);
    blink.state = 'idle'; blink.next = api.between(L().blinkMs);
    serve('me');
    api.log(`[ INFO ] manche ${set} — œil niveau ${level}${level > 1 ? ' · ' + L().attacks.map(a => ATTACK_TXT[a].toLowerCase()).join(', ') : ''}`, level > 1 ? 'vx-warn' : '');
  }
  function serve(who) { phase = 'serve'; phaseT = 0; server = who; hits = 0; balls.clear(); me.shrink = me.shrink && who === 'eye'; }

  // ——— Balle ———
  function spawnBall(x, y, v, from, extra = {}) {
    return balls.spawn(b => { Object.assign(b, { x, y, px: x, py: y, vx: v.vx, vy: v.vy, spin: v.spin, spin0: v.spin, bounces: 0, charged: false, perfect: false, ghost: false, split: false, from, ...extra }); b.trail.length = 0; });
  }
  // Charge consommée au contact : maintenue, ou relâchée juste avant (« parfaite » dans la fenêtre courte).
  function takeCharge() {
    if (hold.on && hold.ms > 120) { const c = chargeLevel(hold.ms); hold.ms = 0; return { c, perfect: false }; }
    const since = api.clock - hold.relAt;
    if (since <= PONG.charge.keepMs) { hold.relAt = -1e9; return { c: hold.rel, perfect: since <= PONG.charge.perfectMs }; }
    return { c: 0, perfect: false };
  }
  function launchMine() {
    const { c } = takeCharge(), perfect = false, sp = chargedSpeed(ballSpeed(level, 0) * F.h, c);
    const b = spawnBall(me.x, F.bot - api.CH, paddleBounce((api.rand() - 0.5) * 0.3, sp, -1, me.vx), 'me', { charged: c > 0.3 });
    phase = 'rally'; phaseT = 0; sfx.play('shoot', 1 + c * 0.5); aiThink(b, true);
    if (c > 0.3) chargeFx(b, perfect);
  }
  function launchEye() {
    const off = (me.x < area.cx ? 1 : -1) * (0.2 + 0.5 * api.rand());
    spawnBall(lid.x, F.top + api.CH, paddleBounce(off, ballSpeed(level, 0) * F.h, 1, 0), 'eye');
    phase = 'rally'; phaseT = 0; sfx.play('laser', 0.8);
  }
  function chargeFx(b, perfect) {
    stats.charged++; api.kick(perfect ? 0.5 : 0.3); sfx.play(perfect ? 'super' : 'dash');
    api.float(b.x, b.y - 20, perfect ? 'FRAPPE PARFAITE' : 'FRAPPE CHARGÉE', perfect ? COLORS.white : '#ffd23f', perfect);
    api.burstN(12, b.x, b.y, '*+', '#ffd23f', 200, 400, 0);
  }
  // L’œil calcule la trajectoire (ligne droite + une part de l’effet selon son niveau) et choisit où frapper.
  function aiThink(b, fresh) {
    const lv = L();
    if (fresh) { lid.err = api.rand() * 2 - 1; lid.aimOff = clamp(lv.aim * (me.x < area.cx ? 1 : -1) + (api.rand() - 0.5) * 0.3, -0.75, 0.75); lid.think = lv.thinkMs * 0.5; squint = 450; return; }
    const p = predict(b, F.top + api.CH * 0.5, F.left + R(), F.right - R(), lv.spinAware);
    if (!p) return;
    lid.pred = p.x; lid.target = p.x + lid.err * p.bounces * lv.bounceErr * F.w - lid.aimOff * lidHalf() * 0.8;
  }
  function hitByMe(b) {
    const off = (b.x - me.x) / (half() + R()), { c, perfect } = takeCharge();
    hits++; stats.longest = Math.max(stats.longest, hits);
    const sp = chargedSpeed(ballSpeed(level, hits) * F.h, c, perfect), v = paddleBounce(off, sp, -1, me.vx);
    Object.assign(b, { y: F.bot - api.CH * 0.5 - R(), vx: v.vx, vy: v.vy, spin: v.spin, spin0: v.spin, bounces: 0, charged: c > 0.3, perfect: perfect && c > 0.3, ghost: false, from: 'me' });
    sfx.play('hit', 1 + Math.min(1, hits * 0.05)); api.burstN(6, b.x, b.y, '·*', pal.hi, 120, 300, 0);
    if (Math.abs(v.spin) >= PONG.spin.min) { api.float(b.x, b.y - 18, v.spin > 0 ? 'EFFET ↷' : '↶ EFFET', '#ff8fe0'); sfx.play('graze', 1.3); }
    if (b.charged) chargeFx(b, b.perfect);
    if (hits % 3 === 0) api.float(area.cx, F.top + F.h * 0.55, `ÉCHANGE ×${rallyMult(hits)}`, pal.hi);
    aiThink(b, true);
  }
  function hitByEye(b) {
    const lv = L(), off = clamp((b.x - lid.x) / (lidHalf() + R()), -1, 1);
    hits++; stats.longest = Math.max(stats.longest, hits);
    const v = paddleBounce(off, ballSpeed(level, hits) * F.h, 1, lid.vx);
    v.spin = api.rand() < lv.spinUse ? (me.x < area.cx ? 1 : -1) * api.between([180, 260 + 60 * level]) : 0;
    Object.assign(b, { y: F.top + api.CH * 0.5 + R(), vx: v.vx, vy: v.vy, spin: v.spin, spin0: v.spin, bounces: 0, charged: false, perfect: false, from: 'eye' });
    sfx.play('ricochet', 0.8); api.burstN(5, b.x, b.y, '·', pal.c, 100, 280, 0); lid.pred = null;
    const atk = hits > 1 && attackFor(level, api.rand);
    if (atk) {
      if (atk === 'shrink') me.shrink = true; else if (atk === 'ghost') b.ghost = true; else b.split = true;
      api.float(area.cx, F.top + F.h * 0.3, ATTACK_TXT[atk], COLORS.redHi, true); sfx.play('warn'); glitchT = 220;
      api.log(`[ WARN ] l’œil : ${ATTACK_TXT[atk].toLowerCase()}`, 'vx-warn');
    }
  }

  // ——— Points ———
  function goal(winner, b) {
    phase = 'point'; phaseT = 0; balls.clear();
    if (winner === 'me') {
      const inBlink = blink.state === 'shut' || blink.after > 0;
      const r = goalPoints({ set, hits, spin: b.spin0, bounces: b.bounces, charged: b.charged, perfect: b.perfect, blink: inBlink });
      api.score += r.total; pts.me++; stats.goals++;
      if (Math.abs(b.spin0) >= PONG.spin.min) stats.spinGoals++; if (inBlink) stats.blinkGoals++;
      const ey = eyeY();
      api.float(lid.x, ey + 40, `BUT +${r.total}`, COLORS.white, true);
      r.parts.slice(1).forEach(([k, p], i) => api.float(lid.x + (i % 2 ? 90 : -90), ey + 70 + i * 16, `${k} +${p}`, '#ffd23f'));
      hurt = 1; api.flash(120); api.kick(0.8); api.shockwave(lid.x, ey); sfx.play('crit'); sfx.play('crack');
      api.blast(b.x, F.top, COLORS.white, 18, 240, 380);
      api.log(`[ OK ] but ! +${r.total}${r.parts.length > 1 ? ' (' + r.parts.slice(1).map(p => p[0]).join(', ') + ')' : ''}`, 'vx-ok');
    } else {
      pts.eye++; smile = 1300; api.kick(0.5); sfx.play('hurt');
      api.blast(b.x, area.bottom, COLORS.redHi, 14, 200, 360);
      api.float(area.cx, F.bot - 40, 'L’ŒIL MARQUE', COLORS.redHi, true);
    }
    const w = setWinner(pts);
    if (w === 'me') {
      const bonus = setBonus(set, pts.eye); api.score += bonus; stats.setsWon++;
      banner = `MANCHE GAGNÉE +${bonus}`; phase = 'set'; level++; set++;
      sfx.play('win'); api.log(`[ OK ] manche gagnée — l’œil passe au niveau ${level}`, 'vx-ok');
    } else if (w === 'eye') {
      api.lives -= 1; set++;
      if (api.lives <= 0) { api.gameOver('>> l’œil avait tout prévu.'); return; }
      banner = 'MANCHE PERDUE'; phase = 'set'; sfx.play('lose');
      api.log(`[ DMG ] manche perdue — ${api.lives} restante${api.lives > 1 ? 's' : ''}`, 'vx-warn');
    }
    server = winner === 'me' ? 'eye' : 'me';
  }

  // ——— Entrées : charge ———
  function press() { if (!hold.on) { hold.on = true; hold.ms = 0; } }
  function release() {
    if (hold.on && hold.ms > 120) { hold.rel = chargeLevel(hold.ms); hold.relAt = api.clock; }
    hold.on = false; hold.ms = 0;
    if (phase === 'serve' && server === 'me' && phaseT > 250) launchMine();
  }

  // ——— Pas de logique ———
  function update(dt) {
    const s = dt / 1000, lv = L();
    layout(); phaseT += dt;
    squint = Math.max(0, squint - dt); glitchT = Math.max(0, glitchT - dt); smile = Math.max(0, smile - dt); hurt = Math.max(0, hurt - dt / 900);
    // Raquette du joueur : souris / doigt (cible), ou clavier.
    const kb = api.keys, maxV = F.w * (hold.on ? 2 : 3.2);
    me.px = me.x;
    if (kb.left || kb.right) { me.target = null; me.x += ((kb.right ? 1 : 0) - (kb.left ? 1 : 0)) * F.w * 1.25 * (hold.on ? 0.7 : 1) * s; }
    else if (me.target != null) me.x += clamp(me.target - me.x, -maxV * s, maxV * s);
    me.x = clamp(me.x, F.left + half(), F.right - half());
    me.vx = approach(me.vx, (me.x - me.px) / s, 25, dt);
    // Tactile : doigt immobile = charge ; il repart vite = relâché.
    if (hold.touch) {
      const fv = Math.abs(me.vx);
      hold.still = fv < 80 ? hold.still + dt : 0;
      if (!hold.on && hold.still > 140) press(); else if (hold.on && fv > 260) release();
    }
    if (hold.on) hold.ms += dt;
    // Clignements : annonce (tremblement), paupière fermée et figée, réouverture.
    blink.t += dt; blink.after = Math.max(0, blink.after - dt);
    if (blink.state === 'idle' && phase === 'rally' && blink.t > blink.next) { blink.state = 'warn'; blink.t = 0; sfx.play('grid', 0.7); }
    else if (blink.state === 'warn' && blink.t > lv.warnMs) { blink.state = 'shut'; blink.t = 0; }
    else if (blink.state === 'shut' && blink.t > lv.shutMs) { blink.state = 'idle'; blink.t = 0; blink.after = 250; blink.next = api.between(lv.blinkMs); }
    // Paupière : vers sa cible (réflexion par à-coups), figée pendant le clignement.
    lid.px = lid.x;
    const up = balls.items.filter(b => b.on && b.vy < 0).sort((a, b) => a.y - b.y)[0];
    if (up) { lid.think -= dt; if (lid.think <= 0) { lid.think = lv.thinkMs; aiThink(up, false); squint = Math.max(squint, 200); } }
    else lid.target = lerp(area.cx, me.x, 0.3);
    if (blink.state !== 'shut') { const v = lv.speed * F.w * (blink.state === 'warn' ? 0.5 : 1); lid.x += clamp(lid.target - lid.x, -v * s, v * s); }
    lid.x = clamp(lid.x, F.left + lidHalf(), F.right - lidHalf());
    lid.vx = (lid.x - lid.px) / s;
    // Service.
    if (phase === 'serve') {
      if (server === 'eye' && phaseT > 900) launchEye();
      else if (server === 'me' && phaseT > 5000 && !hold.on) launchMine();
    } else if ((phase === 'point' && phaseT > 1100) || (phase === 'set' && phaseT > 2600)) { if (phase === 'set') startSet(); else serve(server); }
    // Balles.
    balls.each(b => {
      b.px = b.x; b.py = b.y;
      b.vx += b.spin * s; b.spin *= Math.exp(-dt / PONG.spin.tauMs);
      const capX = Math.abs(b.vy) * 2.2; b.vx = clamp(b.vx, -capX, capX);
      b.x += b.vx * s; b.y += b.vy * s;
      if (b.x < F.left + R() || b.x > F.right - R()) {
        const left = b.x < F.left + R(); b.x = left ? F.left + R() : F.right - R(); b.vx = (left ? 1 : -1) * Math.abs(b.vx); b.spin *= PONG.spin.wall; b.bounces++;
        sfx.play('ricochet', 1.2 + 0.1 * b.bounces); api.burstN(4, b.x, b.y, '│', pal.dim, 80, 250, 0);
      }
      if (vis.trail !== 'aucune' && api.clock % 32 < dt) { b.trail.push(b.x, b.y); if (b.trail.length > 20) b.trail.splice(0, 2); }
      // Balle dédoublée : au milieu du terrain, une jumelle part en miroir.
      if (b.split && b.vy > 0 && b.y > F.top + F.h * 0.4) { b.split = false; spawnBall(b.x, b.y, { vx: -b.vx, vy: b.vy * 1.05, spin: -b.spin }, 'eye'); api.burstN(8, b.x, b.y, '◌', COLORS.redHi, 100, 300, 0); sfx.play('teleport'); }
      const lineMe = F.bot - api.CH * 0.5, lineEye = F.top + api.CH * 0.5;
      if (b.vy > 0 && b.py + R() <= lineMe && b.y + R() >= lineMe && Math.abs(b.x - me.x) <= half() + R()) hitByMe(b);
      else if (b.vy < 0 && b.py - R() >= lineEye && b.y - R() <= lineEye && Math.abs(b.x - lid.x) <= lidHalf() + R()) hitByEye(b);
      else if (b.y > area.bottom + 8) goal('eye', b);
      else if (b.y < eyeY()) goal('me', b);
    });
    // L’œil : il suit la balle, plisse quand il calcule, se ferme quand il cligne, sourit quand il marque.
    const tb = up || balls.items.find(b => b.on);
    ctl.gaze = tb ? [clamp((tb.x - lid.x) / (F.w * 0.5), -1, 1), clamp(-(tb.y - eyeY()) / F.h * 1.4, -1, 0.2)] : [clamp((me.x - lid.x) / F.w, -1, 1), -0.6];
    ctl.openMul = blink.state === 'shut' ? 0.03 : blink.state === 'warn' ? 0.8 + 0.15 * Math.sin(api.clock / 25) : squint > 0 ? 0.5 : hurt > 0.5 ? 0.3 : 1;
    ctl.pupil = squint > 0 ? 0.2 : 0.45; ctl.glitch = glitchT > 0 ? glitchT / 220 : undefined; ctl.smile = smile > 0 ? 0.7 : 0; ctl.red = hurt * 0.8;
  }

  // ——— Rendu ———
  const drawPaddle = (x, y, str, color) => api.cells(str, x - [...str].length * api.charW / 2, y, color);
  function drawBall(b) {
    const x = api.ix(b), y = api.iy(b), mid = (b.y - F.top) / F.h, hidden = b.ghost && mid > 0.3 && mid < 0.75;
    const glyph = BALLS[vis.ball] || BALLS.rond, col = b.charged ? '#ffd23f' : b.from === 'eye' ? pal.hi : COLORS.white;
    if (!hidden && vis.trail !== 'aucune') for (let i = 0; i < b.trail.length; i += 2) {
      g.globalAlpha = api.fade * (0.1 + 0.5 * i / b.trail.length);
      const ch = vis.trail === 'points' ? '·' : vis.trail === 'code' ? '01'[(i / 2 + Math.floor(api.clock / 120)) % 2] : glyph;
      api.text(ch, b.trail[i], b.trail[i + 1], Math.abs(b.spin) > PONG.spin.min * 0.5 ? '#ff8fe0' : col);
    }
    g.globalAlpha = api.fade * (hidden ? (Math.random() < 0.08 ? 0.5 : 0.04) : 1);
    api.glow(col, b.charged ? 16 : 10); g.font = api.BIG; api.text(glyph, x, y, col); g.font = api.FONT; api.noGlow();
    g.globalAlpha = api.fade;
  }
  function render() {
    g.globalAlpha = api.fade;
    const n = Math.round((F.bot - F.top + api.CH * 2) / api.CH);
    for (let i = 0; i < n; i++) { const y = F.top - api.CH + i * api.CH; api.text('┊', F.left - api.charW, y, pal.dim); api.text('┊', F.right + api.charW, y, pal.dim); }
    const net = NETS[vis.net] ?? NETS.tirets;
    if (net) { const ny = F.top + F.h / 2, cells = Math.floor(F.w / api.charW); g.globalAlpha = api.fade * 0.5; api.cells(net.repeat(Math.ceil(cells / 2)).slice(0, cells), F.left, ny, pal.dim); g.globalAlpha = api.fade; }
    // Score de la manche, en grand et discret.
    g.font = api.HUGE; g.globalAlpha = api.fade * 0.22;
    api.text(String(pts.eye), F.left + F.w * 0.12, F.top + F.h * 0.25, pal.c); api.text(String(pts.me), F.left + F.w * 0.12, F.top + F.h * 0.75, COLORS.white);
    g.font = api.FONT; g.globalAlpha = api.fade;
    // Paupière : bord épais + cils ; fermée pendant le clignement, tremblante quand il va cligner.
    const lc = PONG.paddle.cells, ly = F.top, jit = blink.state === 'warn' ? Math.sin(api.clock / 20) * 1.5 : 0;
    if (blink.state === 'shut') { drawPaddle(lid.x, ly, '‿'.repeat(lc), pal.dim); api.text('— figée —', lid.x, ly - api.CH, pal.dim); }
    else {
      api.glow(pal.c, 8); drawPaddle(lid.x + jit, ly, '▀'.repeat(lc), blink.state === 'warn' ? '#ffd23f' : pal.c); api.noGlow();
      drawPaddle(lid.x + jit, ly + api.CH * 0.8, ' ╵'.repeat(Math.floor(lc / 2)) + ' ', pal.dim);
    }
    // Ce que l’œil a calculé : sa cible sur sa ligne.
    if (lid.pred != null && squint > 0 && phase === 'rally') { g.globalAlpha = api.fade * 0.6; api.text('⌖', lid.pred, ly + api.CH * 1.6, COLORS.redHi); g.globalAlpha = api.fade; }
    // Raquette du joueur, avec la charge.
    const cells = me.shrink ? Math.round(PONG.paddle.cells * PONG.paddle.shrink) : PONG.paddle.cells, ch = hold.on ? chargeLevel(hold.ms) : 0;
    const shake = ch >= 1 ? (Math.random() - 0.5) * 2 : 0, pc = ch >= 1 ? COLORS.white : ch > 0.3 ? '#ffd23f' : pal.hi;
    api.glow(pc, 6 + ch * 14); drawPaddle(me.x + shake, F.bot, (SKINS[vis.skin] || SKINS.barre)(cells), pc); api.noGlow();
    if (ch > 0) { const m = 6, k = Math.round(ch * m); api.text('▮'.repeat(k) + '▯'.repeat(m - k), me.x, F.bot + api.CH, ch >= 1 ? COLORS.white : '#ffd23f'); }
    if (phase === 'serve' && server === 'me') { const bx = me.x, by = F.bot - api.CH; g.font = api.BIG; api.text(BALLS[vis.ball] || BALLS.rond, bx, by, COLORS.white); g.font = api.FONT; if (api.state === 'play') api.text(api.coarse ? 'lève le doigt pour servir' : 'clic / Espace : servir (maintenir = charger)', area.cx, F.bot - api.CH * 3, pal.dim); }
    balls.each(drawBall);
    if (api.state === 'play') {
      if (phase === 'set') { api.title(banner, F.top + F.h * 0.42, banner.startsWith('MANCHE G') ? COLORS.white : COLORS.redHi); api.text(`manche ${set} · œil niveau ${level}`, area.cx, F.top + F.h * 0.42 + 30, pal.hi); }
      else if (set === 1 && phase === 'serve' && pts.me + pts.eye === 0) api.title('PING-ŒIL', F.top + F.h * 0.42, pal.hi);
    }
    g.globalAlpha = 1;
  }

  return {
    reset, update, render,
    resize: layout,
    begin: () => sfx.drone(1),
    eye: () => ({ x: lerp(area.cx, lid.x || area.cx, 0.85), y: eyeY(), s: eyeS() }),
    level: () => level,
    top: () => ({
      name: `MANCHE ${set} · ŒIL NIV. ${level}`, short: `M${set} · N${level}`, bar: pts.me / PONG.toWin, lag: pts.me / PONG.toWin,
      num: `toi ${pts.me} — ${pts.eye} œil`, power: hold.on ? `charge ${Math.round(chargeLevel(hold.ms) * 100)} %` : me.shrink ? 'raquette rétrécie' : blink.state !== 'idle' ? 'clignement !' : '',
      sub: `échange ×${rallyMult(hits)}`,
    }),
    report: () => [['niveau de l’œil', String(level)], ['manches gagnées', String(stats.setsWon)], ['buts marqués', String(stats.goals)], ['plus long échange', String(stats.longest)], ['buts à effet', String(stats.spinGoals)], ['buts au clignement', String(stats.blinkGoals)], ['frappes chargées', String(stats.charged)]],
    key(e, k, down, code) { if (code === 'Space' && !e.repeat) { if (down) press(); else release(); } return true; },
    pointer(type, x, y, e) {
      const touch = api.coarse || e.pointerType === 'touch';
      if (type === 'down' || type === 'move') { if (!touch || api.pointer.down) me.target = x; }
      if (touch) { if (type === 'down') { hold.touch = true; hold.still = 0; } else if (type === 'up') { hold.touch = false; if (hold.on) release(); else if (phase === 'serve' && server === 'me' && phaseT > 250) launchMine(); } }
      else if (e.button === 0 || type === 'up') { if (type === 'down') press(); else if (type === 'up') release(); }
    },
    release() { hold.on = false; hold.ms = 0; hold.touch = false; },
    tools: [
      { id: 'blink', label: 'clignement', title: 'L’œil cligne maintenant', run() { blink.state = 'warn'; blink.t = 0; } },
      { id: 'attack', label: 'attaque', title: 'Balle dédoublée et fantôme sur la balle en jeu', run() { balls.each(b => { b.split = true; b.ghost = true; }); } },
      { id: 'goal', label: 'but', title: 'Marquer un point', run() { const b = balls.items.find(x => x.on) || { x: lid.x, spin0: 300, bounces: 2, charged: true, perfect: false }; goal('me', b); } },
      { id: 'level', label: 'niveau +1', title: 'L’œil monte d’un niveau', run() { level++; set++; startSet(); } },
    ],
  };
}

export function launch(opts) { return launchArcadeGame(PONG_DEF, opts); }
