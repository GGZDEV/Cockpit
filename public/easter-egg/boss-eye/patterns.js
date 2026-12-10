// CO-100 : attaques du « Boss Eye », déclaratives : { telegraph, duration, warn, setup(api, s), spawn(t, api, s) }.
// setup prépare l’attaque (s.look : où l’œil fixe pendant la télégraphie, s.marks : repères affichés) ;
// spawn est appelé à chaque pas de jeu une fois la télégraphie passée, t = ms écoulées depuis le tir.
// api : { W, H, eye: { cx, cy, scale }, player: { x, y }, rand(), bullet(x, y, vx, vy, ch, ay, r), laser(y, ms) }.
import { ATTACKS } from './bossConfig.js';

const between = (api, [a, b]) => a + (b - a) * api.rand();
const DIGITS = '0123456789';
const towards = (api, x) => Math.max(-1, Math.min(1, (x - api.eye.cx) / (api.W * 0.45)));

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
      s.cols = xs.map(x => ({ x, speed: between(api, c.speed) }));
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
        s.next += c.every;
      }
    },
  },
  // Regard laser : l’œil fixe le joueur, une ligne de « - » clignote, puis un rayon ═══ traverse l’écran 0,6 s.
  laser: {
    ...ATTACKS.laser, warn: 'laser incoming',
    setup(api, s) {
      s.y = api.player.y; s.fired = false;
      s.look = [towards(api, api.player.x), -1];
      s.line = s.y;   // ligne d’avertissement
    },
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
        api.bullet(s.x0, s.y0, reach / 1.6, -between(api, c.speed) * 0.55, 'o', c.gravity, 4);
        s.next += c.every;
      }
    },
  },
};

export const PHASE_PATTERNS = { 1: ['rain', 'laser', 'tears'] };

// Attaque suivante : jamais deux fois la même d’affilée.
export function pickPattern(phase, last, rand = Math.random) {
  const list = PHASE_PATTERNS[phase] || PHASE_PATTERNS[1];
  const options = list.length > 1 ? list.filter(n => n !== last) : list;
  return options[Math.floor(rand() * options.length)];
}
