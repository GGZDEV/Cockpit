// CO-112 : règles pures de « PANOPTIQUE » (arcade cachée, « ./panoptique ») — Pac-Man d’infiltration : labyrinthe
// symétrique sans cul-de-sac, gardiens-yeux avec cône de vision, paupières qui les ferment. Aucun DOM : tout est testable.
// Grille de tuiles : (2·cw + 1) × (2·ch + 1), cellules aux coordonnées impaires, murs d’une tuile d’épaisseur.

export const PANO = {
  maxW: 27, maxH: 27, maxHTall: 35,          // tuiles (largeur ≡ 3 mod 4 : colonne centrale sur l’axe de symétrie)
  loops: 0.08,                                // part des murs intérieurs ouverts en plus (boucles, façon Pac-Man)
  speed: { player: 7.2, patrol: 4.4, chase: 6.3, search: 5, scared: 3.4, eaten: 15, perLevel: 0.07, max: 1.45 },
  cone: { range: 6, perLevel: 0.5, max: 10 },
  lidMs: [6000, 2600], blinkMs: 1600,        // paupière : durée (niveau 1 → plancher), clignement avant réouverture
  searchMs: 3200, alarmMs: 900,               // fouille après avoir perdu le joueur ; durée du « ! »
  sweep: { everyMs: [22000, 10000], warnMs: 1700, passMs: 3200, band: 3 },
  score: { data: 10, lid: 50, guard: 200, guardMax: 1600, level: 500 },
  guards: ['traqueur', 'embusqueur', 'errant', 'veilleur'],
};
export const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];   // haut, droite, bas, gauche
export const reverse = d => (d + 2) % 4;
const curve = level => 1 - Math.exp(-(level - 1) / 5);
const lerpK = ([a, b], k) => a + (b - a) * k;

// Taille du labyrinthe pour une zone (px) et une cellule de texte (charW × CH) : une tuile = 2 caractères de large.
// → { cw, ch, w, h, k } (k : échelle d’affichage pour remplir la zone).
export function fitMaze(areaW, areaH, charW, lineH) {
  const tw = 2 * charW, th = lineH;
  let w = Math.min(PANO.maxW, Math.floor(areaW / tw));
  while (w > 7 && w % 4 !== 3) w--;
  const cap = areaH > areaW * 1.3 ? PANO.maxHTall : PANO.maxH;
  let h = Math.min(cap, Math.floor(areaH / th));
  if (h % 2 === 0) h--;
  w = Math.max(7, w); h = Math.max(9, h);
  const k = Math.min(1.8, Math.max(0.5, Math.min(areaW / (w * tw), areaH / (h * th))));
  return { cw: (w - 1) / 2, ch: (h - 1) / 2, w, h, k };
}

// Labyrinthe : arbre couvrant (parcours en profondeur) sur la moitié gauche, miroir à droite, nid central ouvert,
// culs-de-sac supprimés (on ouvre un mur), quelques boucles en plus. Reproductible à `rand` égal.
export function genMaze(cw, ch, rand = Math.random, loops = PANO.loops) {
  const w = 2 * cw + 1, h = 2 * ch + 1, wall = new Uint8Array(w * h).fill(1), hw = (cw + 1) / 2;
  const carve = (x, y) => { wall[y * w + x] = 0; wall[y * w + (w - 1 - x)] = 0; };
  const cell = (i, j) => [2 * i + 1, 2 * j + 1];
  for (let j = 0; j < ch; j++) for (let i = 0; i < hw; i++) carve(...cell(i, j));
  const seen = new Uint8Array(hw * ch), stack = [[hw - 1, ch >> 1]];
  seen[(ch >> 1) * hw + hw - 1] = 1;
  while (stack.length) {
    const [i, j] = stack[stack.length - 1];
    const next = DIRS.map(([dx, dy]) => [i + dx, j + dy]).filter(([a, b]) => a >= 0 && a < hw && b >= 0 && b < ch && !seen[b * hw + a]);
    if (!next.length) { stack.pop(); continue; }
    const [a, b] = next[Math.floor(rand() * next.length)];
    seen[b * hw + a] = 1; carve(i + a + 1, j + b + 1); stack.push([a, b]);
  }
  // Nid des gardiens : trois cellules au centre, reliées.
  const cm = ch >> 1;
  if (cw >= 3) carve(2 * (hw - 1), 2 * cm + 1);
  const m = { w, h, cw, ch, wall };
  // Culs-de-sac → on ouvre vers un voisin (de préférence lui-même en cul-de-sac). Puis quelques boucles.
  const walls = (i, j) => DIRS.map(([dx, dy], d) => ({ d, x: 2 * i + 1 + dx, y: 2 * j + 1 + dy, ni: i + dx, nj: j + dy }))
    .filter(o => o.ni >= 0 && o.ni < cw && o.nj >= 0 && o.nj < ch && wall[o.y * w + o.x]);
  const exits = (i, j) => DIRS.filter(([dx, dy]) => open(m, 2 * i + 1 + dx, 2 * j + 1 + dy)).length;
  for (let pass = 0; pass < 2; pass++) for (let j = 0; j < ch; j++) for (let i = 0; i < hw; i++) {
    if (exits(i, j) !== 1) continue;
    const opts = walls(i, j); if (!opts.length) continue;
    const dead = opts.filter(o => exits(o.ni, o.nj) === 1), pick = dead.length ? dead : opts;
    const o = pick[Math.floor(rand() * pick.length)]; carve(o.x, o.y);
  }
  for (let j = 0; j < ch; j++) for (let i = 0; i < hw; i++) for (const o of walls(i, j)) if (o.x > 0 && o.y > 0 && o.x < w - 1 && o.y < h - 1 && rand() < loops) carve(o.x, o.y);
  return m;
}

export const open = (m, x, y) => x >= 0 && y >= 0 && x < m.w && y < m.h && !m.wall[y * m.w + x];
export const canGo = (m, x, y, d) => open(m, x + DIRS[d][0], y + DIRS[d][1]);
// Voisins murés (bits : 1 haut, 2 droite, 4 bas, 8 gauche) — choix du glyphe de mur.
export function wallMask(m, x, y) {
  let b = 0;
  DIRS.forEach(([dx, dy], d) => { const a = x + dx, c = y + dy; if (a >= 0 && c >= 0 && a < m.w && c < m.h && m.wall[c * m.w + a]) b |= 1 << d; });
  return b;
}
export const openTiles = m => { const out = []; for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (open(m, x, y)) out.push([x, y]); return out; };
export const deadEnds = m => openTiles(m).filter(([x, y]) => DIRS.filter((_, d) => canGo(m, x, y, d)).length < 2);

// Distances (en tuiles) depuis une tuile, parcours en largeur ; -1 : mur ou inaccessible.
export function distances(m, x0, y0) {
  const dist = new Int16Array(m.w * m.h).fill(-1), q = [y0 * m.w + x0];
  dist[q[0]] = 0;
  for (let k = 0; k < q.length; k++) {
    const i = q[k], x = i % m.w, y = (i / m.w) | 0;
    for (const [dx, dy] of DIRS) { const a = x + dx, b = y + dy, j = b * m.w + a; if (open(m, a, b) && dist[j] < 0) { dist[j] = dist[i] + 1; q.push(j); } }
  }
  return dist;
}

// Ligne de vue entre deux tuiles (échantillonnage du segment ; un mur coupe la vue).
export function sight(m, x0, y0, x1, y1) {
  const n = 2 * Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let s = 1; s < n; s++) { const x = Math.round(x0 + (x1 - x0) * s / n), y = Math.round(y0 + (y1 - y0) * s / n); if (!open(m, x, y)) return false; }
  return true;
}
// Cône de vision d’un gardien en (x, y) regardant vers d : tuiles visibles (index), s’élargit d’une tuile toutes les deux.
export function visionCone(m, x, y, d, range) {
  const [dx, dy] = DIRS[d], out = [];
  for (let k = 1; k <= range; k++) {
    const wide = Math.min(3, k >> 1);
    for (let l = -wide; l <= wide; l++) {
      const a = x + dx * k + dy * l, b = y + dy * k + dx * l;
      if (open(m, a, b) && sight(m, x, y, a, b)) out.push(b * m.w + a);
    }
  }
  return out;
}
export const coneRange = level => Math.min(PANO.cone.max, Math.round(PANO.cone.range + PANO.cone.perLevel * (level - 1)));

// Choix de direction à une intersection (jamais demi-tour sauf impasse) : vers une cible (distance à vol d’oiseau,
// façon Pac-Man), ou au hasard si cible nulle.
export function chooseDir(m, x, y, d, target, rand = Math.random) {
  let opts = [0, 1, 2, 3].filter(k => k !== reverse(d) && canGo(m, x, y, k));
  if (!opts.length) opts = [0, 1, 2, 3].filter(k => canGo(m, x, y, k));
  if (!opts.length) return d;
  if (!target) return opts[Math.floor(rand() * opts.length)];
  let best = opts[0], bd = Infinity;
  for (const k of opts) { const e = (x + DIRS[k][0] - target[0]) ** 2 + (y + DIRS[k][1] - target[1]) ** 2; if (e < bd) { bd = e; best = k; } }
  return best;
}
// Direction qui descend une carte de distances (retour au nid).
export function downhill(m, dist, x, y, d) {
  let best = d, bd = Infinity;
  DIRS.forEach(([dx, dy], k) => { const v = open(m, x + dx, y + dy) ? dist[(y + dy) * m.w + x + dx] : -1; if (v >= 0 && v < bd) { bd = v; best = k; } });
  return best;
}

// Cible de chasse selon le caractère du gardien : traqueur → le joueur ; embusqueur → 4 tuiles devant lui ;
// errant → le joueur s’il est près, sinon au hasard (null) ; veilleur → le joueur (lent mais voit loin).
export function chaseTarget(kind, px, py, pd, gx, gy) {
  if (kind === 'embusqueur') return [px + DIRS[pd][0] * 4, py + DIRS[pd][1] * 4];
  if (kind === 'errant' && (px - gx) ** 2 + (py - gy) ** 2 > 64) return null;
  return [px, py];
}

export function speeds(level) {
  const s = PANO.speed, k = Math.min(s.max, 1 + s.perLevel * (level - 1));
  return { player: s.player * Math.min(1.25, 1 + 0.03 * (level - 1)), patrol: s.patrol * k, chase: Math.min(s.player * 1.02, s.chase * k), search: s.search * k, scared: s.scared, eaten: s.eaten };
}
export const guardCount = level => level >= 3 ? 4 : 3;
export const lidMs = level => Math.round(lerpK(PANO.lidMs, curve(level)));
export const sweepEvery = level => Math.round(lerpK(PANO.sweep.everyMs, curve(level)));
// Points d’un gardien effacé pendant une paupière : 200, 400, 800, 1600 (n = 0, 1, 2…).
export const guardPoints = n => Math.min(PANO.score.guardMax, PANO.score.guard * 2 ** n);
// Bonus de fin de niveau, doublé si l’on n’a jamais été vu.
export const levelBonus = (level, unseen) => PANO.score.level * level * (unseen ? 2 : 1);
// Le joueur est-il dans la bande du balayage ? (axe 'x' : bande verticale qui parcourt les colonnes)
export const inBand = (axis, pos, band, x, y) => Math.abs((axis === 'x' ? x : y) - pos) <= band / 2;
