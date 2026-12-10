// CO-100 : attaques du « Boss Eye », déclaratives : { telegraph, duration, warn, setup(api, s), spawn(t, api, s) }.
// setup prépare l’attaque (s.look : où l’œil fixe pendant la télégraphie ; repères affichés : s.marks, s.line, s.ray) ;
// spawn est appelé à chaque pas de jeu une fois la télégraphie passée, t = ms écoulées depuis le tir.
// api : { W, H, eye: { cx, cy, scale }, player: { x, y }, mul, phase, rand(), pupil(), irisPoint(),
//         bullet(x, y, vx, vy, ch, ay, r), laser(y, ms), wall({ y, speed, gaps }), blackout(ms), minis(n), sweep(from, to, ms) }.
// Les vitesses de base sont multipliées par api.mul (phase 2 et 3 : plus rapides).
import { ATTACKS } from './bossConfig.js';

const between = (api, [a, b]) => a + (b - a) * api.rand();
const DIGITS = '0123456789';
const towards = (api, x) => Math.max(-1, Math.min(1, (x - api.eye.cx) / (api.W * 0.45)));
const DEG = Math.PI / 180;

export const PATTERNS = {
  // Pluie ciblée : 3–5 colonnes de chiffres tombent de la hauteur de l’œil ; l’une vise le joueur, les trous restent.
  rain: {
    ...ATTACKS.rain, warn: 'rain incoming',
    setup(api, s) {
      const c = ATTACKS.rain, n = Math.round(between(api, c.columns)), w = c.width * 7, gap = Math.max(w * 4, api.W / (n + 1.5));
      const xs = [Math.max(w, Math.min(api.W - w, api.player.x))];
      for (let tries = 0; xs.length < n && tries < 60; tries++) {
        const x = w + api.rand() * (api.W - 2 * w);
        if (xs.every(o => Math.abs(o - x) >= gap)) xs.push(x);
      }
      s.cols = xs.map(x => ({ x, speed: between(api, c.speed) * api.mul }));
      s.y0 = api.eye.cy + api.eye.scale * 0.45; s.next = 0;
      s.look = [0, -1];
      s.marks = xs.map(x => ({ x, y: s.y0, ch: '▼' }));
    },
    spawn(t, api, s) {
      const c = ATTACKS.rain;
      while (s.next <= t) {
        for (const col of s.cols) for (let k = 0; k < c.width; k++) {
          api.bullet(col.x + (k - (c.width - 1) / 2) * 7, s.y0, 0, col.speed, DIGITS[Math.floor(api.rand() * 10)], 0, 3);
        }
        s.next += c.every / api.mul;
      }
    },
  },
  // Regard laser : l’œil fixe le joueur, une ligne de « - » clignote, puis un rayon ═══ traverse l’écran 0,6 s.
  laser: {
    ...ATTACKS.laser, warn: 'laser incoming',
    setup(api, s) { s.y = api.player.y; s.fired = false; s.look = [towards(api, api.player.x), -1]; s.line = s.y; },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.laser(s.y, ATTACKS.laser.duration); } },
  },
  // Larmes : gouttes « o » qui partent en arc du coin de l’œil vers le joueur.
  tears: {
    ...ATTACKS.tears, warn: 'tears incoming',
    setup(api, s) {
      s.side = api.player.x < api.eye.cx ? -1 : 1;
      if (api.rand() < 0.3) s.side = -s.side;
      s.x0 = api.eye.cx + s.side * 0.92 * api.eye.scale; s.y0 = api.eye.cy + 0.02 * api.eye.scale; s.next = 0;
      s.look = [s.side * 0.85, -0.25];
      s.marks = [{ x: s.x0, y: s.y0, ch: 'o' }];
    },
    spawn(t, api, s) {
      const c = ATTACKS.tears;
      while (s.next <= t) {
        const reach = (api.player.x - s.x0) * (0.5 + api.rand() * 0.6) + (api.rand() - 0.5) * 160;
        api.bullet(s.x0, s.y0, reach / 1.6 * api.mul, -between(api, c.speed) * 0.55 * api.mul, 'o', c.gravity * api.mul * api.mul, 4);
        s.next += c.every / api.mul;
      }
    },
  },
  // Spirale : salve de « * » en spirale depuis la pupille, bras réguliers pour rester lisible.
  spiral: {
    ...ATTACKS.spiral, warn: 'spiral incoming',
    setup(api, s) { s.next = 0; s.a = api.rand() * Math.PI * 2; s.dir = api.rand() < 0.5 ? -1 : 1; s.look = [0, -0.15]; },
    spawn(t, api, s) {
      const c = ATTACKS.spiral, o = api.pupil(), arms = c.arms + (api.phase >= 3 ? 1 : 0);
      while (s.next <= t) {
        for (let k = 0; k < arms; k++) {
          const a = s.a + s.dir * s.next * c.turn + k * Math.PI * 2 / arms, v = c.speed * api.mul;
          api.bullet(o.x, o.y, Math.cos(a) * v, Math.abs(Math.sin(a)) * v * 0.85 + 25, '*', 0, 3);
        }
        s.next += c.every;
      }
    },
  },
  // Mur de code : une ligne pleine descend, avec 1–2 brèches qui se déplacent.
  wall: {
    ...ATTACKS.wall, warn: 'wall incoming',
    setup(api, s) { s.y = api.eye.cy + api.eye.scale * 0.55; s.line = s.y; s.look = [0, -1]; s.fired = false; },
    spawn(t, api, s) {
      if (s.fired) return; s.fired = true;
      const c = ATTACKS.wall, n = api.rand() < 0.5 ? 1 : 2, w = c.gap * 7;
      const gaps = Array.from({ length: n }, (_, i) => ({ x: api.W * (n === 1 ? 0.2 + 0.6 * api.rand() : 0.15 + 0.35 * i + 0.3 * api.rand()), w, vx: (api.rand() < 0.5 ? -1 : 1) * between(api, c.gapSpeed) }));
      api.wall({ y: s.y, speed: c.speed * api.mul, gaps });
    },
  },
  // Clignement brutal : l’œil cligne, l’écran devient noir 0,3 s, seules les balles (un éventail vers toi) restent visibles.
  blink: {
    ...ATTACKS.blink, warn: 'blink',
    setup(api, s) { s.look = [towards(api, api.player.x), -1]; s.fired = false; },
    spawn(t, api, s) {
      if (s.fired) return; s.fired = true;
      const c = ATTACKS.blink, o = api.pupil(), base = Math.atan2(api.player.y - o.y, api.player.x - o.x);
      api.blackout(c.darkMs);
      for (let k = 0; k < c.fan; k++) { const a = base + (k - (c.fan - 1) / 2) * 0.16; api.bullet(o.x, o.y, Math.cos(a) * c.speed * api.mul, Math.sin(a) * c.speed * api.mul, '•', 0, 3); }
    },
  },
  // Mini-yeux : 2–3 petits yeux ASCII sur les côtés, qui tirent des balles simples (10 PV chacun).
  minis: {
    ...ATTACKS.minis, warn: 'spawning mini-eyes',
    setup(api, s) { s.look = [api.rand() < 0.5 ? -1 : 1, -0.4]; s.fired = false; },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.minis(Math.round(between(api, ATTACKS.minis.count))); } },
  },
  // Laser balayant : le rayon part de la pupille et tourne lentement comme un phare.
  sweep: {
    ...ATTACKS.sweep, warn: 'sweeping laser',
    setup(api, s) {
      const [a, b] = ATTACKS.sweep.arc, flip = api.player.x > api.eye.cx;
      s.from = (flip ? b : a) * DEG; s.to = (flip ? a : b) * DEG; s.ray = s.from; s.fired = false;
      s.look = [Math.cos(s.from), -Math.sin(s.from)];
    },
    spawn(t, api, s) { if (!s.fired) { s.fired = true; api.sweep(s.from, s.to, ATTACKS.sweep.duration); } },
  },
  // Éclats : l’iris fissuré perd des morceaux qui tombent et deviennent des projectiles.
  shards: {
    ...ATTACKS.shards, warn: 'iris fracture',
    setup(api, s) { s.next = 0; s.look = [0, -0.6]; },
    spawn(t, api, s) {
      const c = ATTACKS.shards;
      while (s.next <= t) {
        const p = api.irisPoint();
        api.bullet(p.x, p.y, (api.rand() - 0.5) * 140 * api.mul, between(api, c.speed) * api.mul, api.rand() < 0.5 ? '▓' : '#', c.gravity, 4);
        s.next += c.every / api.mul;
      }
    },
  },
};

export const PHASE_PATTERNS = {
  1: ['rain', 'laser', 'tears'],
  2: ['rain', 'laser', 'tears', 'spiral', 'wall', 'blink', 'minis'],
  3: ['rain', 'laser', 'tears', 'spiral', 'wall', 'blink', 'minis', 'sweep', 'shards', 'sweep', 'shards'],
};
// Attaques qu’on ne double pas (elles prennent déjà tout l’écran ou se gênent).
export const SOLO = new Set(['blink', 'sweep', 'minis']);

// Attaque suivante : jamais deux fois la même d’affilée, ni une attaque déjà en cours.
export function pickPattern(phase, last, rand = Math.random, exclude = []) {
  const list = PHASE_PATTERNS[phase] || PHASE_PATTERNS[1];
  let options = list.filter(n => n !== last && !exclude.includes(n));
  if (!options.length) options = list;
  return options[Math.floor(rand() * options.length)];
}
