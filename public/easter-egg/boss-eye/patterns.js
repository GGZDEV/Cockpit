// CO-100 : attaques du « Boss Eye », déclaratives et lisibles (CO-106 : enchaînées par des scripts générés).
// Chaque attaque : { telegraph, duration, warn, eye: { tele, fire }, setup(api, s), spawn(t, api, s) }.
//   eye.tele / eye.fire : attitude de l’œil pendant l’annonce et pendant le tir (ouverture, pupille, fente, rotation de
//   l’iris, tremblement, glitch) — chaque attaque a sa « tête », on la reconnaît avant qu’elle parte.
//   setup prépare l’attaque et ses repères à l’écran (s.look : où l’œil regarde ; s.lanes : couloirs verticaux ;
//   s.line : ligne horizontale ; s.paths : trajectoires ; s.ray / s.arc : rayon et balayage ; s.spots : apparitions ;
//   s.gap : brèche du mur ; CO-108 : s.rays, s.rows, s.cols) ; spawn est appelé à chaque pas de jeu une fois l’annonce passée (t = ms depuis le tir).
// Rien d’aléatoire : couloirs fixes, éventails réguliers, rotations constantes ; api.alt alterne d’une fois sur l’autre.
// api : { W, H, zone: { top, bottom }, eye: { cx, cy, scale }, player: { x, y }, mul, density, mods, alt, side, pupil(), irisPoint(k), grid(lines, tele, fire),
//         bullet(x, y, vx, vy, ch, ay, r), laser(y, ms), wall(opts), minis(spots), sweep(from, to, ms), bounds }.
import { ATTACKS } from './bossConfig.js';

// Glyphes des tirs ennemis : denses, lisibles en mouvement sur la pluie (jamais « . , ' ` - _ »).
export const GLYPHS = { standard: '●', rain: 'O0', fast: '✦', tear: '◉', shard: '■#', mini: '●' };
export const ENEMY_GLYPHS = '●◆■▲▼✦*@#O0¤※◉';
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const towards = (api, x) => clamp((x - api.eye.cx) / (api.W * 0.45), -1, 1);
const cadence = (api, every) => every / (api.mul * (api.density || 1));

// Trajectoire d’une goutte (aperçu en pointillés pendant l’annonce).
function arc(x, y, vx, vy, ay, H, step = 0.07) {
  const pts = [];
  for (let t = 0; t < 4 && y < H; t += step) { pts.push([x, y]); x += vx * step; vy += ay * step; y += vy * step; }
  return pts;
}

export const PATTERNS = {
  // Pluie : 4–5 couloirs de chiffres à intervalles réguliers ; les couloirs se décalent d’une demi-case une fois sur deux.
  rain: {
    ...ATTACKS.rain, warn: 'rain incoming',
    eye: { tele: { openMul: 0.7, pupil: 0.1 }, fire: { openMul: 0.78, pupil: 0.14 } },
    setup(api, s) {
      const n = api.mods?.lanes ?? 4, off = api.alt ? 0.5 : 0;
      s.lanes = Array.from({ length: n }, (_, i) => api.W * (i + 0.5 + off) / (n + 0.5));
      s.y0 = api.eye.cy + api.eye.scale * 0.45; s.next = 0; s.k = 0;
      s.look = [0, -1];
    },
    spawn(t, api, s) {
      const c = ATTACKS.rain;
      while (s.next <= t) {
        for (const x of s.lanes) for (let k = 0; k < c.width; k++) api.bullet(x + (k - (c.width - 1) / 2) * 9, s.y0, 0, c.speed * api.mul, GLYPHS.rain[(s.k + k) % 2], 0, 3);
        s.k++; s.next += cadence(api, c.every);
      }
    },
  },
  // Regard laser : l’œil s’écarquille, pupille en fente, une ligne clignote sur ta hauteur, puis le rayon ═══ part.
  laser: {
    ...ATTACKS.laser, warn: 'laser incoming',
    eye: { tele: { openMul: 1.2, slit: 1, pupil: 0.05 }, fire: { openMul: 1.25, slit: 1, glitch: 0.35 } },
    setup(api, s) { s.y = api.player.y; s.fired = false; s.look = [towards(api, api.player.x), -1]; s.line = s.y; },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.laser(s.y, ATTACKS.laser.duration); } },
  },
  // Larmes : l’œil plisse (il « pleure »), deux vagues de gouttes en éventail régulier depuis son coin.
  tears: {
    ...ATTACKS.tears, warn: 'tears incoming',
    eye: { tele: { openMul: 0.5, pupil: 0.55 }, fire: { openMul: 0.55, pupil: 0.5 } },
    setup(api, s) {
      const c = ATTACKS.tears;
      s.side = api.side || (api.player.x < api.eye.cx ? -1 : 1);
      s.x0 = api.eye.cx + s.side * 0.92 * api.eye.scale; s.y0 = api.eye.cy + 0.04 * api.eye.scale;
      const dir = s.x0 > api.W / 2 ? -1 : 1;   // vers le centre de l’écran
      s.drops = Array.from({ length: c.drops }, (_, k) => [dir * (c.spread[0] + (c.spread[1] - c.spread[0]) * k / (c.drops - 1)) * api.mul, -c.lift * api.mul]);
      s.ay = c.gravity * api.mul * api.mul;
      s.paths = [0, Math.floor(c.drops / 2), c.drops - 1].map(k => arc(s.x0, s.y0, s.drops[k][0], s.drops[k][1], s.ay, api.H));
      s.wave = 0; s.look = [s.side * 0.85, -0.25];
      s.marks = [{ x: s.x0, y: s.y0, ch: GLYPHS.tear }];
    },
    spawn(t, api, s) {
      const c = ATTACKS.tears;
      while (s.wave < 2 && t >= s.wave * c.waveMs) {
        // Deuxième vague décalée d’une demi-largeur : les trous de la première deviennent pleins, et inversement.
        for (let k = 0; k < s.drops.length; k++) { const [vx, vy] = s.drops[k]; api.bullet(s.x0, s.y0, vx * (s.wave ? 0.85 : 1), vy, GLYPHS.tear, s.ay, 5); }
        s.wave++;
      }
    },
  },
  // Spirale : l’iris tourne sur lui-même, puis 3 bras d’étoiles réguliers partent de la pupille (sens alterné).
  spiral: {
    ...ATTACKS.spiral, warn: 'spiral incoming',
    eye: { tele: { spin: 1, pupil: 0.14 }, fire: { spin: 1.4, pupil: 0.2 } },
    setup(api, s) { s.next = 0; s.dir = api.alt ? -1 : 1; s.a0 = Math.PI / 2; s.arms = api.mods?.arms ?? ATTACKS.spiral.arms; s.look = [0, -0.1]; s.spin = s.dir; },
    spawn(t, api, s) {
      const c = ATTACKS.spiral, o = api.pupil();
      while (s.next <= t) {
        for (let k = 0; k < s.arms; k++) {
          const a = s.a0 + s.dir * s.next * c.turn + k * Math.PI * 2 / s.arms, v = c.speed * api.mul;
          api.bullet(o.x, o.y, Math.cos(a) * v, Math.sin(a) * v, GLYPHS.fast, 0, 3);
        }
        s.next += cadence(api, c.every);
      }
    },
  },
  // Mur de code : une ligne pleine descend ; une seule brèche qui oscille doucement (on peut la suivre des yeux).
  wall: {
    ...ATTACKS.wall, warn: 'wall incoming',
    eye: { tele: { openMul: 0.85, pupil: 0.3 }, fire: { openMul: 0.9 } },
    setup(api, s) {
      const c = ATTACKS.wall;
      s.y = api.eye.cy + api.eye.scale * 0.6; s.line = s.y; s.look = [0, -1]; s.fired = false;
      s.phase0 = api.alt ? Math.PI : 0;
      s.gap = { x: api.W / 2 + Math.sin(s.phase0) * api.W * c.amp, w: c.gap * 7, dir: Math.cos(s.phase0) >= 0 ? 1 : -1 };
    },
    spawn(t, api, s) {
      if (s.fired) return; s.fired = true;
      const c = ATTACKS.wall;
      api.wall({ y: s.y, speed: c.speed * api.mul, base: api.W / 2, amp: api.W * c.amp, period: c.period, phase: s.phase0, w: c.gap * 7 });
    },
  },
  // Mini-yeux : l’œil se dédouble — deux clones apparaissent sur les côtés, à des places annoncées.
  minis: {
    ...ATTACKS.minis, warn: 'spawning mini-eyes',
    eye: { tele: { openMul: 1.1, glitch: 0.45, pupil: 0.1 }, fire: { openMul: 1 } },
    setup(api, s) {
      const b = api.bounds, y = Math.min(b.y1 + 40, api.H * 0.45);
      s.spots = [[Math.max(64, api.W * 0.12), y], [Math.min(api.W - 64, api.W * 0.88), y]];
      s.look = [api.alt ? 1 : -1, -0.3]; s.fired = false;
    },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.minis(s.spots); } },
  },
  // Laser balayant : pupille en fente, un rayon part de la pupille et tourne comme un phare ; sens alterné, arc annoncé.
  sweep: {
    ...ATTACKS.sweep, warn: 'sweeping laser',
    eye: { tele: { slit: 1, pupil: 0.05, openMul: 1.15 }, fire: { slit: 1, openMul: 1.2, glitch: 0.2 } },
    setup(api, s) {
      const [a, b] = ATTACKS.sweep.arc;
      s.from = (api.alt ? b : a) * DEG; s.to = (api.alt ? a : b) * DEG; s.ray = s.from; s.arc = [s.from, s.to]; s.fired = false;
      s.look = [Math.cos(s.from), -Math.sin(s.from)];
    },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.sweep(s.from, s.to, ATTACKS.sweep.duration); } },
  },
  // Éclats : l’œil tremble, l’iris fissuré lâche des morceaux en rythme, alternés gauche / droite.
  shards: {
    ...ATTACKS.shards, warn: 'iris fracture',
    eye: { tele: { shake: 5, openMul: 0.9 }, fire: { shake: 2.5, openMul: 0.95 } },
    setup(api, s) { s.next = 0; s.k = 0; s.look = [0, -0.6]; },
    spawn(t, api, s) {
      const c = ATTACKS.shards, offsets = [-2, 1, -1, 2, 0];
      while (s.next <= t) {
        const o = offsets[s.k % offsets.length], p = api.irisPoint(o / 2.5);
        api.bullet(p.x, p.y, o * 40 * api.mul, c.speed * api.mul, GLYPHS.shard[s.k % 2], c.gravity, 4);
        s.k++; s.next += cadence(api, c.every);
      }
    },
  },
  // Quadrillage (forme finale) : traits horizontaux qui se multiplient, puis verticaux, jusqu’à une grille complète ;
  // chaque vague s’annonce en pointillés puis tire brièvement. Seul à l’écran : les balles sont annulées avant.
  grid: {
    ...ATTACKS.grid, telegraph: 600, warn: 'grid lock', solo: true,
    eye: { tele: { openMul: 1.2, slit: 1, pupil: 0.05 }, fire: { openMul: 1.15, slit: 1, fire: 1.4 } },
    setup(api, s) {
      const flip = api.alt;
      s.waves = (api.mods?.gridFinal ? GRID_WAVES_FINAL : GRID_WAVES).map(w => w.map(([axis, f]) => [axis, flip ? 1 - f : f]));
      s.period = api.mods?.gridUltra ? ATTACKS.grid.waveUltra : api.mods?.gridFinal ? ATTACKS.grid.waveFinal : ATTACKS.grid.wave;
      s.i = 0; s.look = [0, -1];
      s.line = null;
    },
    spawn(t, api, s) {
      const c = ATTACKS.grid, z = api.zone;
      while (s.i < s.waves.length && t >= s.i * s.period) {
        api.grid(s.waves[s.i].map(([axis, f]) => ({ axis, pos: axis === 'h' ? z.top + f * (z.bottom - z.top) : f * api.W })), c.telegraph, c.fire);
        s.i++;
      }
    },
  },
};

// ——— CO-108 : bibliothèque de 50 attaques. Aux neuf attaques d’origine s’ajoutent 41 variantes construites par
// familles (anneaux, éventails, spirales, pluies, tirs latéraux, traits, gouttes, murs, mini-yeux, balayages, feux
// d’artifice). Toujours régulières : seules la position du vaisseau au moment de l’annonce et api.alt les font varier,
// et chacune montre son repère à l’écran (s.rays : rayons ; s.rows / s.cols : lignes et colonnes ; s.lanes, s.paths,
// s.arc, s.spots comme avant). Chaque œil en reçoit trois au hasard, un élite cinq (procgen.js).
const TAU = Math.PI * 2;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const aimAt = (o, p) => Math.atan2(p.y - o.y, p.x - o.x);
// Durée de tir : les vagues s’espacent selon la vitesse et la densité de la phase (cadence), avec un peu de marge.
const span = (waves, every) => Math.round((waves - 1) * every * 1.1) + 150;
const EYE = {
  burst: { tele: { openMul: 1.1, pupil: 0.1 }, fire: { openMul: 1.15, pupil: 0.22 } },
  aim: { tele: { slit: 1, pupil: 0.05, openMul: 1.1 }, fire: { slit: 0.6, openMul: 1.12 } },
  rain: { tele: { openMul: 0.7, pupil: 0.1 }, fire: { openMul: 0.78, pupil: 0.14 } },
  spin: { tele: { spin: 1, pupil: 0.14 }, fire: { spin: 1.4, pupil: 0.2 } },
  side: { tele: { openMul: 0.8, pupil: 0.3 }, fire: { openMul: 0.85, pupil: 0.25 } },
  lines: { tele: { openMul: 1.2, slit: 1, pupil: 0.05 }, fire: { openMul: 1.15, slit: 1, glitch: 0.3 } },
  cry: { tele: { openMul: 0.5, pupil: 0.55 }, fire: { openMul: 0.55, pupil: 0.5 } },
  boom: { tele: { openMul: 0.9, pupil: 0.5, shake: 2 }, fire: { openMul: 1.2, pupil: 0.15 } },
};

// Anneaux depuis la pupille : n balles par vague, décalées d’une demi-case une vague sur deux. gap : trou (en degrés de
// part et d’autre) ouvert vers le vaisseau ; petals : vitesse qui varie avec l’angle (rosace) ; twin : un second anneau
// plus lent ; ay : les balles retombent.
function ring({ warn, n, waves = 3, every = 300, speed = 120, ay = 0, gap = 0, petals = 0, twin = false, ch = '●', telegraph = 650, r = 3 }) {
  const angle = (s, i, k) => s.a0 + TAU * (i + (gap ? 0 : ((k + (s.off ? 1 : 0)) % 2) * 0.5)) / n;
  const skip = (s, a) => gap && Math.abs(wrap(a - s.aim)) < gap * DEG;
  return {
    telegraph, duration: span(waves, every), warn, eye: EYE.burst,
    setup(api, s) {
      const o = api.pupil();
      s.o = { x: o.x, y: o.y }; s.k = 0; s.off = api.alt;
      s.aim = aimAt(o, api.player); s.a0 = gap ? s.aim + Math.PI / n : Math.PI / 2;
      s.look = [0, -0.2];
      s.rays = [];
      for (let i = 0; i < n; i++) { const a = angle(s, i, 0); if (!skip(s, a)) s.rays.push([o.x, o.y, a, 46 + (petals ? 24 * Math.cos(petals * (a - s.a0)) : 0)]); }
    },
    spawn(t, api, s) {
      while (s.k < waves && t >= s.k * cadence(api, every)) {
        for (let i = 0; i < n; i++) {
          const a = angle(s, i, s.k);
          if (skip(s, a)) continue;
          const v = speed * api.mul * (1 + (petals ? 0.4 * Math.cos(petals * (a - s.a0)) : 0));
          api.bullet(s.o.x, s.o.y, Math.cos(a) * v, Math.sin(a) * v, ch, ay, r);
          if (twin) { const b = a + Math.PI / n, w = v * 0.6; api.bullet(s.o.x, s.o.y, Math.cos(b) * w, Math.sin(b) * w, '◆', ay, r); }
        }
        s.k++;
      }
    },
  };
}

// Éventails visés : l’angle vers le vaisseau est figé à l’annonce. sweep : l’éventail pivote d’une vague à l’autre
// (sens alterné) ; stagger : vagues décalées d’une demi-case ; twin : deux jets parallèles qui l’encadrent.
function fan({ warn, n, spread = 0, waves = 3, every = 320, speed = 170, sweep = 0, stagger = false, twin = 0, ch = '●', telegraph = 600, r = 3 }) {
  const step = n > 1 ? spread * DEG / (n - 1) : 0;
  const angle = (s, aim, i, k) => aim + (sweep ? (k / Math.max(1, waves - 1) - 0.5) * sweep * DEG * s.dir : 0) + (n > 1 ? (i - (n - 1) / 2) * step : 0) + (stagger && k % 2 ? step / 2 : 0);
  return {
    telegraph, duration: span(waves, every), warn, eye: EYE.aim, aimed: true,
    setup(api, s) {
      const o = api.pupil(), p = api.player;
      s.o = { x: o.x, y: o.y }; s.k = 0; s.dir = api.alt ? -1 : 1;
      s.aims = twin ? [aimAt(o, { x: p.x - twin, y: p.y }), aimAt(o, { x: p.x + twin, y: p.y })] : [aimAt(o, p)];
      s.look = [towards(api, p.x), -1];
      s.rays = [];
      for (const aim of s.aims) for (let i = 0; i < n; i++) s.rays.push([o.x, o.y, angle(s, aim, i, 0), n === 1 ? 220 : 90]);
    },
    spawn(t, api, s) {
      while (s.k < waves && t >= s.k * cadence(api, every)) {
        for (const aim of s.aims) for (let i = 0; i < n; i++) { const a = angle(s, aim, i, s.k), v = speed * api.mul; api.bullet(s.o.x, s.o.y, Math.cos(a) * v, Math.sin(a) * v, ch, 0, r); }
        s.k++;
      }
    },
  };
}

// Spirales : bras réguliers depuis la pupille. counter : deux spirales en sens contraires ; wobble : les bras
// oscillent (essuie-glace) au lieu de tourner ; aimed : départ vers le vaisseau.
function spiralOf({ warn, arms, turn = 0, every = 120, speed = 135, counter = false, wobble = 0, period = 600, aimed = false, duration = 2000, ch = '✦', telegraph = 700 }) {
  const angle = (s, t, k, d) => s.a0 + d * s.dir * (t * turn + wobble * Math.sin(TAU * t / period)) + k * TAU / arms;
  return {
    telegraph, duration, warn, eye: EYE.spin,
    setup(api, s) {
      const o = api.pupil();
      s.next = 0; s.dir = api.alt ? -1 : 1; s.spin = s.dir; s.look = [0, -0.1];
      s.a0 = aimed ? aimAt(o, api.player) : Math.PI / 2;
      s.rays = [];
      for (const d of counter ? [1, -1] : [1]) for (let k = 0; k < arms; k++) s.rays.push([o.x, o.y, angle(s, 0, k, d), 80]);
    },
    spawn(t, api, s) {
      const o = api.pupil();
      while (s.next <= t) {
        for (const d of counter ? [1, -1] : [1]) for (let k = 0; k < arms; k++) {
          const a = angle(s, s.next, k, d), v = speed * api.mul;
          api.bullet(o.x, o.y, Math.cos(a) * v, Math.sin(a) * v, ch, 0, 3);
        }
        s.next += cadence(api, every);
      }
    },
  };
}

// Pluies : couloirs réguliers depuis l’œil. vx : pluie en biais (sens alterné) ; checker : un couloir sur deux,
// en damier d’une rangée à l’autre ; ay : chute accélérée.
function rainOf({ warn, lanes, every = 160, speed = 190, vx = 0, checker = false, ay = 0, ch = 'O0', r = 3, telegraph = 700, duration = 2000 }) {
  return {
    telegraph, duration, warn, eye: EYE.rain,
    setup(api, s) {
      const off = api.alt ? 0.5 : 0, dx = vx * (api.alt ? -1 : 1), drift = dx * 1.6;   // décalés pour couvrir l’écran malgré le biais
      s.xs = Array.from({ length: lanes }, (_, i) => api.W * (i + 0.5 + off) / (lanes + 0.5) - drift / 2);
      s.y0 = api.eye.cy + api.eye.scale * 0.45; s.vx = dx; s.next = 0; s.k = 0; s.look = [0, -1];
      if (dx) s.paths = s.xs.map(x => Array.from({ length: 14 }, (_, j) => [x + dx * j * 0.18, s.y0 + speed * j * 0.18]));
      else s.lanes = s.xs;
    },
    spawn(t, api, s) {
      while (s.next <= t) {
        s.xs.forEach((x, i) => { if (!checker || (i + s.k) % 2 === 0) api.bullet(x, s.y0, s.vx * api.mul, speed * api.mul, ch[s.k % ch.length], ay, r); });
        s.k++; s.next += cadence(api, every);
      }
    },
  };
}

// Tirs latéraux : des rangées de balles traversent la zone de vol depuis les bords (rangées annoncées).
function sideOf({ warn, rows, every = 150, count = 10, speed = 230, ch = '■', telegraph = 700 }) {
  return {
    telegraph, duration: span(count, every), warn, eye: EYE.side,
    setup(api, s) {
      const z = api.zone, flip = api.alt;
      s.rows = rows.map(([f, dir]) => ({ y: z.top + (flip ? 1 - f : f) * (z.bottom - z.top), dir: flip ? -dir : dir }));
      s.k = 0; s.look = [s.rows[0].dir > 0 ? -1 : 1, -0.6];
    },
    spawn(t, api, s) {
      while (s.k < count && t >= s.k * cadence(api, every)) {
        for (const row of s.rows) api.bullet(row.dir > 0 ? -8 : api.W + 8, row.y, row.dir * speed * api.mul, 0, ch, 0, 3);
        s.k++;
      }
    },
  };
}

// Traits (rayons du quadrillage, mais quelques-uns seulement et sans vider l’écran) : chaque vague est calculée au
// moment où elle part (elle peut viser le vaisseau), s’annonce en pointillés puis tire brièvement.
function linesOf({ warn, waves, every = 700, tele = 480, fire = 380, telegraph = 520 }) {
  const lay = (api, list) => list.map(([axis, pos]) => ({ axis, pos: axis === 'h' ? clamp(pos, api.zone.top, api.zone.bottom) : clamp(pos, 12, api.W - 12) }));
  return {
    telegraph, duration: span(waves.length, every) + tele, warn, eye: EYE.lines,
    setup(api, s) {
      s.i = 0; s.alt = api.alt; s.look = [towards(api, api.player.x), -1];
      const first = lay(api, waves[0](api, s));
      s.rows = first.filter(l => l.axis === 'h').map(l => ({ y: l.pos, dir: 0 })); s.cols = first.filter(l => l.axis === 'v').map(l => l.pos);
    },
    spawn(t, api, s) {
      while (s.i < waves.length && t >= s.i * cadence(api, every)) { api.grid(lay(api, waves[s.i](api, s)), tele, fire); s.i++; }
    },
  };
}
const zoneAt = (api, f) => api.zone.top + f * (api.zone.bottom - api.zone.top);

// Gouttes en cloche (larmes, fontaine, geyser) : trajectoires annoncées en pointillés.
function dropsOf({ warn, origins, n, vx: [v0, v1], vy, ay, waves = 2, every = 650, ch = '◉', r = 5, telegraph = 700, eye = EYE.cry }) {
  return {
    telegraph, duration: span(waves, every), warn, eye,
    setup(api, s) {
      s.o = origins(api); s.k = 0; s.ay = ay * api.mul * api.mul; s.look = [0, -0.3];
      s.v = k => Array.from({ length: n }, (_, i) => [(v0 + (v1 - v0) * (i + (k % 2 ? 0.5 : 0)) / Math.max(1, n - (k % 2 ? 0 : 1))) * api.mul, vy * api.mul]);
      s.paths = [];
      for (const [x, y, dir] of s.o) { const v = s.v(0); for (const i of [0, n - 1]) s.paths.push(arc(x, y, v[i][0] * dir, v[i][1], s.ay, api.H)); }
    },
    spawn(t, api, s) {
      while (s.k < waves && t >= s.k * cadence(api, every)) {
        for (const [x, y, dir] of s.o) for (const [vx, vy] of s.v(s.k)) api.bullet(x, y, vx * dir, vy, ch, s.ay, r);
        s.k++;
      }
    },
  };
}

const EXTRA = {
  // Anneaux
  ring: ring({ warn: 'ring burst', n: 12, waves: 3, every: 380, speed: 115 }),
  ringDense: ring({ warn: 'dense rings', n: 20, waves: 4, every: 340, speed: 110 }),
  ringGap: ring({ warn: 'closing ring', n: 28, waves: 4, every: 300, speed: 120, gap: 16 }),
  ringTwin: ring({ warn: 'double ring', n: 14, waves: 3, every: 420, speed: 140, twin: true }),
  rose: ring({ warn: 'bloom pattern', n: 24, waves: 3, every: 420, speed: 115, petals: 4, ch: '✦' }),
  ringFall: ring({ warn: 'falling ring', n: 14, waves: 3, every: 450, speed: 120, ay: 90, ch: '◆' }),
  // Éventails visés
  fan3: fan({ warn: 'triple shot', n: 3, spread: 30, waves: 4, every: 300, speed: 180 }),
  fan5: fan({ warn: 'spread shot', n: 5, spread: 56, waves: 3, every: 380, speed: 165, stagger: true }),
  fanWide: fan({ warn: 'wide spread', n: 9, spread: 120, waves: 3, every: 420, speed: 150, stagger: true, ch: '◆' }),
  stream: fan({ warn: 'locked stream', n: 1, waves: 14, every: 70, speed: 260, ch: '▼' }),
  streamTwin: fan({ warn: 'twin streams', n: 1, waves: 12, every: 80, speed: 240, twin: 44, ch: '▼' }),
  fanSweep: fan({ warn: 'sweeping fan', n: 4, spread: 36, waves: 6, every: 240, speed: 175, sweep: 90 }),
  // Spirales
  spiralDouble: spiralOf({ warn: 'double helix', arms: 3, turn: 0.0024, every: 150, speed: 125, counter: true }),
  spiralFast: spiralOf({ warn: 'fast spiral', arms: 2, turn: 0.005, every: 90, speed: 150 }),
  spiralWide: spiralOf({ warn: 'wide spiral', arms: 6, turn: 0.0014, every: 170, speed: 110, ch: '●' }),
  pinwheel: spiralOf({ warn: 'pinwheel', arms: 4, wobble: 0.7, period: 1100, every: 110, speed: 140, ch: '◆' }),
  snake: spiralOf({ warn: 'serpent stream', arms: 1, wobble: 0.55, period: 900, every: 65, speed: 200, aimed: true, duration: 1800, ch: '●' }),
  // Pluies
  rainDiag: rainOf({ warn: 'slanted rain', lanes: 5, every: 150, speed: 185, vx: 70 }),
  rainZigzag: rainOf({ warn: 'checker rain', lanes: 8, every: 340, speed: 170, checker: true, ch: '■' }),
  meteor: rainOf({ warn: 'meteor shower', lanes: 5, every: 480, speed: 90, ay: 160, ch: '◉', r: 5, duration: 1900 }),
  curtain: {
    telegraph: 750, duration: span(4, 420), warn: 'curtain drop', eye: EYE.rain,
    setup(api, s) {
      const gx = clamp(api.player.x, 70, api.W - 70), gw = 120;
      s.xs = []; for (let x = 15; x < api.W; x += 32) if (Math.abs(x - gx) > gw / 2) s.xs.push(x);
      s.cols = [gx - gw / 2, gx + gw / 2]; s.k = 0; s.y0 = api.bounds.y0 - 40; s.look = [towards(api, gx), -1];
    },
    spawn(t, api, s) {
      while (s.k < 4 && t >= s.k * cadence(api, 420)) { for (const x of s.xs) api.bullet(x, s.y0, 0, 150 * api.mul, s.k % 2 ? '■' : '●', 0, 3); s.k++; }
    },
  },
  // Tirs latéraux
  sidewind: sideOf({ warn: 'side wind', rows: [[0.25, 1], [0.7, 1]], every: 170, count: 9 }),
  crossfire: sideOf({ warn: 'crossfire', rows: [[0.15, 1], [0.5, -1], [0.85, 1]], every: 190, count: 8, ch: '◆' }),
  pincer: {
    telegraph: 650, duration: span(8, 110), warn: 'pincer', eye: EYE.aim,
    setup(api, s) {
      const y = api.bounds.y0, p = api.player;
      s.o = [[24, y], [api.W - 24, y]].map(([x, oy]) => ({ x, y: oy, a: aimAt({ x, y: oy }, p) }));
      s.rays = s.o.map(o => [o.x, o.y, o.a, 240]); s.k = 0; s.look = [towards(api, p.x), -1];
    },
    spawn(t, api, s) {
      while (s.k < 8 && t >= s.k * cadence(api, 110)) { for (const o of s.o) { const v = 230 * api.mul; api.bullet(o.x, o.y, Math.cos(o.a) * v, Math.sin(o.a) * v, '▼', 0, 3); } s.k++; }
    },
  },
  // Traits
  pillars: linesOf({ warn: 'pillars', waves: [api => [['v', api.player.x], ['v', api.player.x - api.W * 0.25], ['v', api.player.x + api.W * 0.25]], api => [['v', api.player.x]]], every: 800 }),
  crosshair: linesOf({ warn: 'crosshair', waves: [api => [['h', api.player.y], ['v', api.player.x]], api => [['h', api.player.y], ['v', api.player.x]]], every: 850 }),
  scanner: linesOf({ warn: 'scanner', waves: Array.from({ length: 9 }, (_, i) => (api, s) => [['v', api.W * (s.alt ? 0.9 - 0.1 * i : 0.1 + 0.1 * i)]]), every: 240, tele: 420, fire: 260 }),
  bars: linesOf({ warn: 'bar lock', waves: [(api, s) => (s.alt ? [0.3, 0.7] : [0.5]).map(f => ['h', zoneAt(api, f)]), (api, s) => (s.alt ? [0.5] : [0.25, 0.75]).map(f => ['h', zoneAt(api, f)])], every: 900 }),
  bracket: linesOf({ warn: 'bracket', waves: [api => [['h', api.player.y - 46], ['h', api.player.y + 46]], api => [['v', api.player.x]]], every: 700 }),
  laserDouble: linesOf({ warn: 'double laser', waves: [api => [['h', api.player.y]], api => [['h', api.player.y]]], every: 720 }),
  // Gouttes
  tearsDouble: dropsOf({ warn: 'twin tears', n: 5, vx: [50, 260], vy: -120, ay: 260, origins: api => [[api.eye.cx - 0.92 * api.eye.scale, api.eye.cy, 1], [api.eye.cx + 0.92 * api.eye.scale, api.eye.cy, -1]] }),
  fountain: dropsOf({ warn: 'fountain', n: 9, vx: [-220, 220], vy: -200, ay: 300, every: 600, ch: '●', r: 3, eye: EYE.boom, origins: api => { const o = api.pupil(); return [[o.x, o.y, 1]]; } }),
  geyser: {
    telegraph: 750, duration: span(5, 110) + 200, warn: 'geyser', eye: EYE.side,
    setup(api, s) {
      s.cols = (api.alt ? [0.35, 0.65] : [0.18, 0.5, 0.82]).map(f => api.W * f);
      const h = api.H - api.zone.top + 60; s.ay = 420; s.vy = -Math.sqrt(2 * s.ay * h); s.k = 0; s.look = [0, 1];
    },
    spawn(t, api, s) {
      while (s.k < 5 && t >= s.k * 110) { for (const x of s.cols) api.bullet(x, api.H + 8, 0, s.vy, '▲', s.ay, 3); s.k++; }
    },
  },
  // Murs
  wallDouble: {
    ...ATTACKS.wall, duration: 1000, warn: 'double wall', eye: PATTERNS.wall.eye,
    setup(api, s) { PATTERNS.wall.setup(api, s); s.n = 0; },
    spawn(t, api, s) {
      const c = ATTACKS.wall;
      while (s.n < 2 && t >= s.n * 900) { api.wall({ y: s.y, speed: c.speed * api.mul, base: api.W / 2, amp: api.W * c.amp, period: c.period, phase: s.phase0 + s.n * Math.PI, w: c.gap * 7 }); s.n++; }
    },
  },
  wallFast: {
    ...ATTACKS.wall, telegraph: 700, warn: 'fast wall', eye: PATTERNS.wall.eye,
    setup(api, s) { PATTERNS.wall.setup(api, s); s.gap.x = api.W / 2 + Math.sin(s.phase0) * api.W * 0.2; },
    spawn(t, api, s) { if (s.fired) return; s.fired = true; api.wall({ y: s.y, speed: 115 * api.mul, base: api.W / 2, amp: api.W * 0.2, period: 2400, phase: s.phase0, w: ATTACKS.wall.gap * 8 }); },
  },
  // Mini-yeux
  minisTrio: {
    ...ATTACKS.minis, warn: 'mini-eye swarm', eye: PATTERNS.minis.eye,
    setup(api, s) {
      PATTERNS.minis.setup(api, s);
      const y = s.spots[0][1]; s.spots = [s.spots[0], [api.W / 2, Math.min(y + 70, api.H * 0.5)], s.spots[1]];
    },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.minis(s.spots); } },
  },
  // Balayages
  sweepBack: {
    ...ATTACKS.sweep, duration: 3300, warn: 'lighthouse', eye: PATTERNS.sweep.eye,
    setup(api, s) { PATTERNS.sweep.setup(api, s); s.n = 0; },
    spawn(t, api, s) {
      if (s.n === 0) { s.n = 1; api.sweep(s.from, s.to, 1500); }
      else if (s.n === 1 && t >= 1700) { s.n = 2; api.sweep(s.to, s.from, 1500); }
    },
  },
  sweepShort: {
    telegraph: 650, duration: 1200, warn: 'quick sweep', eye: PATTERNS.sweep.eye,
    setup(api, s) {
      const a = aimAt(api.pupil(), api.player), d = (api.alt ? -1 : 1) * 40 * DEG;
      s.from = a - d; s.to = a + d; s.arc = [s.from, s.to]; s.ray = s.from; s.fired = false; s.look = [Math.cos(a), -Math.sin(a)];
    },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.sweep(s.from, s.to, 1100); } },
  },
  // Feux d’artifice : des obus filent vers des points annoncés et éclatent en anneaux.
  fireworks: {
    telegraph: 700, duration: 2000, warn: 'fireworks', eye: EYE.boom,
    setup(api, s) {
      const o = api.pupil(), y = zoneAt(api, 0.3), fuse = 650;
      s.shells = (api.alt ? [0.25, 0.75] : [0.15, 0.5, 0.85]).map((f, i) => ({ x: api.W * f, y, at: i * 260, fuse, shot: false, burst: false }));
      s.o = { x: o.x, y: o.y }; s.spots = s.shells.map(sh => [sh.x, sh.y]); s.look = [0, -0.4];
    },
    spawn(t, api, s) {
      for (const sh of s.shells) {
        if (!sh.shot && t >= sh.at) { sh.shot = true; sh.b = api.bullet(s.o.x, s.o.y, (sh.x - s.o.x) / sh.fuse * 1000, (sh.y - s.o.y) / sh.fuse * 1000, '◉', 0, 5); }
        if (!sh.burst && t >= sh.at + sh.fuse) {
          sh.burst = true;
          // L’obus éclate là où il est arrivé ; détruit en route (missile, annulation), il n’éclate pas.
          const b = sh.b, alive = b && b.on && !b.cancelAt && Math.hypot(b.x - sh.x, b.y - sh.y) < 40;
          if (b && !alive) continue;
          if (alive) b.on = false;
          for (let i = 0; i < 10; i++) { const a = TAU * i / 10 + (api.alt ? 0.31 : 0), v = 120 * api.mul; api.bullet(sh.x, sh.y, Math.cos(a) * v, Math.sin(a) * v, '✦', 0, 3); }
        }
      }
    },
  },
  // Orbite : des balles naissent en cercle autour de la pupille et partent en tourbillon (galaxie).
  orbit: {
    telegraph: 650, duration: span(3, 400), warn: 'orbit', eye: EYE.spin,
    setup(api, s) {
      s.k = 0; s.dir = api.alt ? -1 : 1; s.spin = s.dir; s.look = [0, -0.1];
      const o = api.pupil(), R = 0.45 * api.eye.scale;
      s.rays = Array.from({ length: 6 }, (_, i) => { const a = TAU * i / 6; return [o.x + Math.cos(a) * R, o.y + Math.sin(a) * R, a + s.dir * 1.1, 50]; });
    },
    spawn(t, api, s) {
      const o = api.pupil(), R = 0.45 * api.eye.scale;
      while (s.k < 3 && t >= s.k * cadence(api, 400)) {
        for (let i = 0; i < 14; i++) {
          const a = TAU * (i + s.k * 0.5) / 14, rx = Math.cos(a), ry = Math.sin(a), m = api.mul;
          api.bullet(o.x + rx * R, o.y + ry * R, (rx * 60 - ry * 120 * s.dir) * m, (ry * 60 + rx * 120 * s.dir) * m, '●', 0, 3);
        }
        s.k++;
      }
    },
  },
  // Éclosion : anneaux de 8 qui tournent d’un cran à chaque vague (une fleur qui s’ouvre).
  bloom: {
    telegraph: 700, duration: span(7, 150), warn: 'bloom', eye: EYE.burst,
    setup(api, s) { s.k = 0; s.dir = api.alt ? -1 : 1; const o = api.pupil(); s.rays = Array.from({ length: 8 }, (_, i) => [o.x, o.y, TAU * i / 8, 60]); s.look = [0, -0.2]; },
    spawn(t, api, s) {
      const o = api.pupil();
      while (s.k < 7 && t >= s.k * cadence(api, 150)) {
        for (let i = 0; i < 8; i++) { const a = TAU * i / 8 + s.dir * s.k * 11 * DEG, v = 150 * api.mul; api.bullet(o.x, o.y, Math.cos(a) * v, Math.sin(a) * v, '✦', 0, 3); }
        s.k++;
      }
    },
  },
};
Object.assign(PATTERNS, EXTRA);

// Fiche de chaque attaque, lue par procgen.js : tier (1 simple → 3 dure, débloqué avec la difficulté), at (où l’œil se
// place : center, side, player, any), et ses règles d’équité — solo : seule à l’écran (balles annulées avant) ;
// alone : jamais accompagnée ; beam : rayon de l’œil (jamais deux ensemble) ; lines : traits (pas avec un rayon) ;
// light : assez légère pour accompagner une autre attaque.
const META = {
  rain: [1, 'any', 'light'], laser: [1, 'player', 'beam'], tears: [1, 'side', 'light'], spiral: [2, 'center'], wall: [2, 'any', 'alone'],
  minis: [2, 'center', 'alone'], sweep: [2, 'any', 'beam'], shards: [2, 'any', 'light'], grid: [3, 'center', 'solo alone'],
  ring: [1, 'center', 'light'], ringDense: [2, 'center'], ringGap: [2, 'center'], ringTwin: [2, 'center'], rose: [2, 'center'], ringFall: [2, 'center', 'light'],
  fan3: [1, 'any', 'light'], fan5: [1, 'any'], fanWide: [2, 'any'], stream: [1, 'any', 'light'], streamTwin: [2, 'any'], fanSweep: [2, 'center'],
  spiralDouble: [3, 'center'], spiralFast: [2, 'center'], spiralWide: [2, 'center'], pinwheel: [3, 'center'], snake: [2, 'any', 'light'],
  rainDiag: [2, 'any'], rainZigzag: [1, 'any', 'light'], meteor: [1, 'any', 'light'], curtain: [2, 'center'],
  sidewind: [1, 'any', 'light'], crossfire: [2, 'any'], pincer: [2, 'center'],
  pillars: [2, 'any', 'lines'], crosshair: [2, 'any', 'lines'], scanner: [2, 'center', 'lines'], bars: [1, 'any', 'lines'], bracket: [2, 'any', 'lines'], laserDouble: [2, 'player', 'lines'],
  tearsDouble: [2, 'center'], fountain: [1, 'center', 'light'], geyser: [2, 'any'],
  wallDouble: [3, 'any', 'alone'], wallFast: [2, 'any', 'alone'], minisTrio: [3, 'center', 'alone'],
  sweepBack: [3, 'any', 'beam'], sweepShort: [2, 'player', 'beam'],
  fireworks: [2, 'center'], orbit: [2, 'center'], bloom: [3, 'center'],
};
for (const [name, [tier, at, tags = '']] of Object.entries(META)) {
  Object.assign(PATTERNS[name], { tier, at }, Object.fromEntries(tags.split(' ').filter(Boolean).map(t => [t, true])));
}
export const PATTERN_NAMES = Object.keys(PATTERNS);

// Vagues du quadrillage : [axe, position relative] — h dans la zone de vol, v sur la largeur. Toujours des cases
// libres d’au moins un tiers de la zone : on lit la grille, on se place, on attend.
export const GRID_WAVES = [
  [['h', 0.5]],
  [['h', 0.25], ['h', 0.75]],
  [['h', 0.25], ['h', 0.75], ['v', 0.5]],
  [['h', 0.2], ['h', 0.5], ['h', 0.8], ['v', 0.3], ['v', 0.7]],
  [['h', 0.2], ['h', 0.5], ['h', 0.8], ['v', 0.17], ['v', 0.5], ['v', 0.83]],
  [['h', 0.35], ['h', 0.65], ['v', 0.33], ['v', 0.67]],
];
// Élite et phases avancées : quadrillage plus serré (cases d’un cinquième), vagues plus rapprochées, puis une grille décalée.
export const GRID_WAVES_FINAL = [
  [['h', 0.5]],
  [['h', 0.25], ['h', 0.5], ['h', 0.75]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.5]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.25], ['v', 0.5], ['v', 0.75]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.2], ['v', 0.4], ['v', 0.6], ['v', 0.8]],
  [['h', 0.3], ['h', 0.5], ['h', 0.7], ['v', 0.3], ['v', 0.5], ['v', 0.7]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.2], ['v', 0.4], ['v', 0.6], ['v', 0.8]],
];

// Script d’une phase (généré par procgen.js) : où l’œil se place (left, center, right, player), puis quelle(s)
// attaque(s) il lance. Tourne en boucle le temps de la phase : un rythme qu’on apprend, renouvelé à chaque phase.
export const scriptStep = (script, i) => script[((i % script.length) + script.length) % script.length];
