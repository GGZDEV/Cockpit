// CO-112 : règles pures de « PING-ŒIL » (arcade cachée, « ./pong ») — pong vertical contre l’œil. L’adversaire, en haut,
// est sa paupière : il prédit parfaitement les trajectoires droites (rebonds compris) ; pour marquer il faut de l’effet
// (la vitesse de la raquette au contact courbe la balle), des rebonds multiples, une frappe chargée, ou viser ses
// clignements. Manches en 5 points ; chaque manche gagnée fait monter l’œil d’un niveau. Aucun DOM.

export const PONG = {
  toWin: 5, lives: 2,                                       // vies : manches perdues avant la fin
  ball: { speed: 0.6, up: 1.04, max: 1.55, min: 0.45 },     // vitesse en hauteurs de terrain / s ; up : × à chaque frappe
  angle: 55,                                                // angle max (°) au bord de la raquette
  spin: { k: 1.15, max: 560, tauMs: 1000, wall: -0.7, min: 140 },   // spin : accélération latérale (px/s²) ; min : « effet » au score
  charge: { fullMs: 900, speed: 0.75, perfectMs: 180, perfect: 0.2, keepMs: 220 },
  paddle: { cells: 9, shrink: 0.62 },
  score: { goal: 100, spin: 60, bounce: 40, charged: 80, perfect: 60, blink: 250, set: 1000, clean: 150 },
};

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Niveau de l’œil (1, 2, 3…) : vitesse de la paupière (largeurs / s), délai de réflexion, erreur par rebond prévu,
// part de l’effet qu’il sait anticiper, rythme des clignements, attaques disponibles.
export function eyeLevel(level) {
  const n = Math.max(1, level), k = 1 - Math.exp(-(n - 1) / 3);
  return {
    speed: 0.5 + 0.55 * k, thinkMs: 520 - 340 * k, bounceErr: 0.09 - 0.06 * k, spinAware: 0.6 * k,
    blinkMs: [7000 + 3000 * k, 11000 + 4000 * k], warnMs: 650 - 200 * k, shutMs: 600 - 150 * k,
    aim: 0.6 * k, spinUse: n >= 2 ? 0.2 + 0.4 * k : 0,
    attacks: ['shrink', 'ghost', 'split'].slice(0, Math.max(0, n - 1)), attackChance: n >= 2 ? 0.18 + 0.12 * k : 0,
  };
}
export const attackFor = (level, rand = Math.random) => { const e = eyeLevel(level); return e.attacks.length && rand() < e.attackChance ? e.attacks[Math.floor(rand() * e.attacks.length)] : null; };

// Trajectoire jusqu’à la ligne y = targetY, rebonds sur les murs [left, right] compris, avec une part `aware` de l’effet
// (0 : ligne droite — la prédiction de l’œil). → { x, t (s), bounces } ; null si la balle s’éloigne.
export function predict(b, targetY, left, right, aware = 0, { tauMs, wall } = PONG.spin) {
  if (!b.vy || Math.sign(targetY - b.y) !== Math.sign(b.vy)) return null;
  let { x, y, vx } = b, spin = (b.spin || 0) * aware, t = 0, bounces = 0;
  const dt = 1 / 240, decay = Math.exp(-dt * 1000 / tauMs);
  for (let i = 0; i < 4000; i++) {
    const ny = y + b.vy * dt;
    if ((ny - targetY) * (y - targetY) <= 0) { const f = (targetY - y) / (ny - y || 1); return { x: x + vx * dt * f, t: t + dt * f, bounces }; }
    vx += spin * dt; spin *= decay; x += vx * dt; y = ny; t += dt;
    if (x < left) { x = 2 * left - x; vx = -vx; spin *= wall; bounces++; }
    else if (x > right) { x = 2 * right - x; vx = -vx; spin *= wall; bounces++; }
  }
  return null;
}

// Renvoi par une raquette : `offset` -1..1 (point de contact), `dir` -1 (vers le haut) / 1 (vers le bas), vitesse
// `speed`, vitesse latérale de la raquette `padVx` (px/s) → { vx, vy, spin }. La balle garde toujours assez de vertical.
export function paddleBounce(offset, speed, dir, padVx = 0) {
  const a = clamp(offset, -1, 1) * PONG.angle * Math.PI / 180;
  let vx = Math.sin(a) * speed + padVx * 0.25, vy = Math.cos(a) * speed;
  const n = Math.hypot(vx, vy) || 1; vx = vx / n * speed; vy = vy / n * speed;
  const minVy = speed * Math.cos(PONG.angle * Math.PI / 180);
  if (vy < minVy) { vy = minVy; vx = Math.sign(vx || 1) * Math.sqrt(Math.max(0, speed * speed - vy * vy)); }
  return { vx, vy: vy * dir, spin: clamp(padVx * PONG.spin.k, -PONG.spin.max, PONG.spin.max) };
}

// Frappe chargée : niveau 0..1 selon la durée de maintien ; vitesse × (1 + 0.75·charge [+ parfait]).
export const chargeLevel = heldMs => clamp(heldMs / PONG.charge.fullMs, 0, 1);
export const chargedSpeed = (speed, charge, perfect = false) => speed * (1 + PONG.charge.speed * charge + (perfect ? PONG.charge.perfect : 0));
export const ballSpeed = (level, hits = 0) => Math.min(PONG.ball.max, PONG.ball.speed * (1 + 0.06 * (level - 1)) * PONG.ball.up ** hits);

// Multiplicateur d’échange : ×1, puis +1 toutes les 3 frappes (plafond ×6).
export const rallyMult = hits => Math.min(6, 1 + Math.floor(hits / 3));
// Points d’un but : 100 × manche × multiplicateur d’échange + bonus de coup. → { total, parts: [[libellé, pts]] }
export function goalPoints({ set = 1, hits = 0, spin = 0, bounces = 0, charged = false, perfect = false, blink = false }) {
  const S = PONG.score, parts = [['but', S.goal * set * rallyMult(hits)]];
  if (Math.abs(spin) >= PONG.spin.min) parts.push(['effet', S.spin * set]);
  if (bounces > 0) parts.push([bounces > 1 ? `${bounces} rebonds` : 'rebond', S.bounce * bounces * set]);
  if (charged) parts.push([perfect ? 'frappe parfaite' : 'frappe chargée', (S.charged + (perfect ? S.perfect : 0)) * set]);
  if (blink) parts.push(['dans le clignement', S.blink * set]);
  return { total: parts.reduce((a, [, p]) => a + p, 0), parts };
}
// Bonus de manche gagnée : selon la manche et les points encaissés.
export const setBonus = (set, conceded) => PONG.score.set * set + PONG.score.clean * Math.max(0, PONG.toWin - 1 - conceded) * set;

// Manche : { me, eye } → 'me' / 'eye' / null.
export const setWinner = ({ me, eye }) => me >= PONG.toWin ? 'me' : eye >= PONG.toWin ? 'eye' : null;
