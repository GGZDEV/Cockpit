// CO-100 : attaques du « Boss Eye », déclaratives et lisibles.
// Chaque attaque : { telegraph, duration, warn, eye: { tele, fire }, setup(api, s), spawn(t, api, s) }.
//   eye.tele / eye.fire : attitude de l’œil pendant l’annonce et pendant le tir (ouverture, pupille, fente, rotation de
//   l’iris, tremblement, glitch) — chaque attaque a sa « tête », on la reconnaît avant qu’elle parte.
//   setup prépare l’attaque et ses repères à l’écran (s.look : où l’œil regarde ; s.lanes : couloirs verticaux ;
//   s.line : ligne horizontale ; s.paths : trajectoires ; s.ray / s.arc : rayon et balayage ; s.spots : apparitions ;
//   s.gap : brèche du mur) ; spawn est appelé à chaque pas de jeu une fois l’annonce passée (t = ms depuis le tir).
// Rien d’aléatoire : couloirs fixes, éventails réguliers, rotations constantes ; api.alt alterne d’une fois sur l’autre.
// api : { W, H, zone: { top, bottom }, eye: { cx, cy, scale }, player: { x, y }, mul, density, phase, alt, side, pupil(), irisPoint(k), grid(lines, tele, fire),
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
      const n = api.phase >= 3 ? 5 : 4, off = api.alt ? 0.5 : 0;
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
    setup(api, s) { s.next = 0; s.dir = api.alt ? -1 : 1; s.a0 = Math.PI / 2; s.arms = ATTACKS.spiral.arms + (api.phase >= 3 ? 1 : 0); s.look = [0, -0.1]; s.spin = s.dir; },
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
      s.waves = (api.phase >= 3 ? GRID_WAVES_FINAL : GRID_WAVES).map(w => w.map(([axis, f]) => [axis, flip ? 1 - f : f]));
      s.period = api.phase >= 4 ? ATTACKS.grid.waveUltra : api.phase >= 3 ? ATTACKS.grid.waveFinal : ATTACKS.grid.wave;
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
// Forme finale : quadrillage plus serré (cases d’un cinquième), vagues plus rapprochées, puis une grille décalée.
export const GRID_WAVES_FINAL = [
  [['h', 0.5]],
  [['h', 0.25], ['h', 0.5], ['h', 0.75]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.5]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.25], ['v', 0.5], ['v', 0.75]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.2], ['v', 0.4], ['v', 0.6], ['v', 0.8]],
  [['h', 0.3], ['h', 0.5], ['h', 0.7], ['v', 0.3], ['v', 0.5], ['v', 0.7]],
  [['h', 0.2], ['h', 0.4], ['h', 0.6], ['h', 0.8], ['v', 0.2], ['v', 0.4], ['v', 0.6], ['v', 0.8]],
];

// Script de chaque phase : où l’œil se place (left, center, right, player), puis quelle(s) attaque(s) il lance.
// Tourne en boucle. Chaque phase apprend une ou deux attaques nouvelles, intercalées entre des attaques connues :
// 1 les bases (pluie, laser, larmes) ; 2 spirale, mur, mini-yeux puis quadrillage ; 3 éclats, balayage et premiers
// doublés ; 4 (forme ultime) presque tout en doublé, toujours lisible (une attaque qui place + une qui gêne).
export const SCRIPTS = {
  1: [
    { at: 'center', do: ['rain'] }, { at: 'player', do: ['laser'] }, { at: 'left', do: ['tears'] },
    { at: 'center', do: ['rain'] }, { at: 'right', do: ['tears'] }, { at: 'player', do: ['laser'] },
  ],
  2: [
    { at: 'center', do: ['spiral'] }, { at: 'left', do: ['wall'] }, { at: 'player', do: ['laser'] },
    { at: 'center', do: ['minis'] }, { at: 'right', do: ['tears'] }, { at: 'center', do: ['rain'] },
    { at: 'player', do: ['laser'] }, { at: 'center', do: ['spiral'] }, { at: 'right', do: ['wall'] },
    { at: 'center', do: ['grid'] },
  ],
  3: [
    { at: 'center', do: ['grid'] }, { at: 'left', do: ['shards'] }, { at: 'right', do: ['spiral'] },
    { at: 'center', do: ['sweep'] }, { at: 'player', do: ['laser', 'shards'] }, { at: 'center', do: ['wall'] },
    { at: 'center', do: ['grid'] }, { at: 'center', do: ['minis'] }, { at: 'right', do: ['sweep'] },
    { at: 'left', do: ['tears', 'shards'] }, { at: 'center', do: ['rain'] },
  ],
  4: [
    { at: 'center', do: ['grid'] }, { at: 'left', do: ['spiral', 'tears'] }, { at: 'player', do: ['laser', 'rain'] },
    { at: 'right', do: ['sweep', 'shards'] }, { at: 'center', do: ['minis'] }, { at: 'center', do: ['wall'] },
    { at: 'player', do: ['laser', 'shards'] }, { at: 'center', do: ['grid'] }, { at: 'left', do: ['sweep', 'tears'] },
    { at: 'right', do: ['spiral', 'shards'] }, { at: 'center', do: ['rain', 'tears'] },
  ],
};
export const scriptStep = (phase, i) => { const list = SCRIPTS[phase] || SCRIPTS[1]; return list[((i % list.length) + list.length) % list.length]; };
