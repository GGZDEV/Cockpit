// CO-112 : registre de l’arcade cachée de la vue vocale (« ./arcade » dans le terminal) — liste des jeux, commandes,
// records, découverte (un jeu se révèle dans le hub quand on l’a lancé une fois ou qu’on a rempli sa condition),
// indice d’omniscience (score global) et défi du jour (même graine pour tout le monde ce jour-là).
// Pur et testable : aucun DOM ; le stockage (localStorage) est passé en paramètre.
import { best as readBest, saveBest as writeBest } from '../boss-eye/trigger.js';

// par : score « très bon » (100 points d’omniscience) ; unlock : condition de révélation dans le hub
// ({ game, score } : record sur un autre jeu ; { index } : indice global ; { flag } : clé du navigateur) ; hint : indice
// affiché tant que le jeu est caché. Les commandes marchent toujours, même pour un jeu caché (on peut le deviner).
export const GAMES = [
  { id: 'breakout', title: 'IRIS.BREAKER', cmds: ['./breakout', './casse-brique', './iris'], bestKey: 'breakoutBest', par: 30000, blurb: 'casse-briques contre l’œil', touch: true },
  { id: 'retina', title: 'RÉTINE', cmds: ['./retine', './rétine', './retina'], par: 25000, blurb: 'défends la rétine du code qui tombe', touch: true },
  { id: 'pong', title: 'PING-ŒIL', cmds: ['./pong', './ping'], par: 12000, blurb: 'pong contre un œil qui prévoit tout', touch: true },
  { id: 'type', title: 'TYPE://EYE', cmds: ['./type', './typeeye'], par: 25000, blurb: 'tape les mots avant qu’ils touchent le sol', touch: false,
    unlock: { game: 'breakout', score: 3000 }, hint: '3 000 pts sur IRIS.BREAKER' },
  { id: 'floaters', title: 'CORPS.FLOTTANTS', cmds: ['./flottants', './floaters'], par: 30000, blurb: 'asteroids dans un globe oculaire', touch: true,
    unlock: { game: 'retina', score: 3000 }, hint: '3 000 pts sur RÉTINE' },
  { id: 'snake', title: 'NERF.OPTIQUE', cmds: ['./nerf', './snake'], par: 10000, blurb: 'snake qui fuit le regard', touch: true,
    unlock: { game: 'pong', score: 1500 }, hint: '1 500 pts sur PING-ŒIL' },
  { id: 'panoptique', title: 'PANOPTIQUE', cmds: ['./panoptique', './pano'], par: 20000, blurb: 'labyrinthe gardé par des yeux', touch: true,
    unlock: { game: 'snake', score: 1500 }, hint: '1 500 pts sur NERF.OPTIQUE' },
  { id: 'simon', title: 'HYPNOSE', cmds: ['./hypnose', './simon'], par: 6000, blurb: 'répète ce que l’œil te montre', touch: true,
    unlock: { index: 120 }, hint: 'indice d’omniscience 120' },
  { id: 'tetris', title: 'IRIS-TRIS', cmds: ['./iristris', './tetris'], par: 25000, blurb: 'tetris dont la gravité tourne', touch: true,
    unlock: { any: ['floaters', 'type'], score: 5000 }, hint: '5 000 pts sur CORPS.FLOTTANTS ou TYPE://EYE' },
  { id: 'boss', title: 'BOSS.EYE', cmds: ['./boss'], bestKey: 'bossEyeBest', par: 60000, blurb: 'le boss : shoot’em up infini', touch: true, legacy: true,
    unlock: { flag: 'bossEyeUnlocked' }, hint: 'dix clics sur la pupille' },
];
export const byId = id => GAMES.find(g => g.id === id) || null;

// Commande du terminal → { id, edit } (« ./type edit », « ./type --edit ») ; null si inconnue.
export function parseCommand(text) {
  const t = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const [cmd, arg] = t.split(' ');
  const edit = arg === 'edit' || arg === '--edit';
  const daily = arg === 'daily' || arg === '--daily' || arg === 'jour';
  if (arg && !edit && !daily) return null;
  if (cmd === './arcade' || cmd === './games' || cmd === './jeux') return { id: 'arcade', edit: false, daily: false };
  const g = GAMES.find(x => x.cmds.includes(cmd));
  return g ? { id: g.id, edit, daily } : null;
}

export const bestKey = id => byId(id)?.bestKey || `arcade:${id}:best`;
export function best(id, store = globalThis.localStorage) { const b = readBest(store, bestKey(id)); return { score: b.score, level: b.phase }; }
export function saveBest(id, { score, level = 0 }, store = globalThis.localStorage) {
  const r = writeBest({ score, phase: level }, store, bestKey(id));
  return { record: r.record, best: { score: r.best.score, level: r.best.phase } };
}

// Points d’omniscience d’un jeu (0 → 100) : progression rapide au début (racine carrée), plafonnée au score « par ».
export function points(id, score) {
  const g = byId(id); if (!g || !(score > 0)) return 0;
  return Math.round(100 * Math.sqrt(Math.min(1, score / g.par)));
}
export const RANKS = [
  { at: 0, name: 'AVEUGLE', color: 'green' }, { at: 60, name: 'MYOPE', color: 'teal' }, { at: 160, name: 'LUCIDE', color: 'cyan' },
  { at: 320, name: 'VOYANT', color: 'violet' }, { at: 520, name: 'CLAIRVOYANT', color: 'magenta' }, { at: 760, name: 'OMNISCIENT', color: 'gold' },
];
export function rankFor(index) { let r = RANKS[0]; for (const x of RANKS) if (index >= x.at) r = x; return r; }
export function omniscience(store = globalThis.localStorage) {
  const per = Object.fromEntries(GAMES.map(g => [g.id, points(g.id, best(g.id, store).score)]));
  const index = Object.values(per).reduce((a, b) => a + b, 0);
  const rank = rankFor(index), next = RANKS[RANKS.indexOf(rank) + 1] || null;
  return { index, max: GAMES.length * 100, per, rank, next };
}

// Méta de l’arcade (parties lancées par jeu, jeux annoncés comme débloqués) : une seule clé.
export const META_KEY = 'arcade:meta';
export function readMeta(store = globalThis.localStorage) {
  try { const m = JSON.parse(store?.getItem(META_KEY) || 'null'); return { played: { ...(m?.played || {}) }, seen: [...(m?.seen || [])] }; } catch { return { played: {}, seen: [] }; }
}
function writeMeta(m, store) { try { store?.setItem(META_KEY, JSON.stringify(m)); } catch {} }
export function markPlayed(id, store = globalThis.localStorage) { const m = readMeta(store); m.played[id] = (m.played[id] || 0) + 1; writeMeta(m, store); return m; }

function flag(store, key) { try { return store?.getItem(key) === 'true'; } catch { return false; } }
// Le jeu est-il révélé dans le hub ?
export function revealed(id, store = globalThis.localStorage) {
  const g = byId(id); if (!g) return false;
  if (readMeta(store).played[id] > 0 || !g.unlock) return true;
  const u = g.unlock;
  if (u.flag) return flag(store, u.flag);
  if (u.game) return best(u.game, store).score >= u.score;
  if (u.any) return u.any.some(x => best(x, store).score >= u.score);
  if (u.index != null) return omniscience(store).index >= u.index;
  return false;
}
// Jeux nouvellement révélés depuis la dernière annonce (pour l’écrire dans le journal en fin de partie) ; les mémorise.
export function newlyRevealed(store = globalThis.localStorage) {
  const m = readMeta(store), out = [];
  for (const g of GAMES) if (!m.seen.includes(g.id) && revealed(g.id, store)) { m.seen.push(g.id); if (g.unlock && !(m.played[g.id] > 0)) out.push(g); }
  writeMeta(m, store);
  return out;
}

// ——— Défi du jour ———
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Graine du défi : même jour + même jeu → même graine (FNV-1a).
export function dailySeed(id, day = dayKey()) {
  let h = 0x811c9dc5;
  for (const ch of `${day}:${id}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export const DAILY_KEY = 'arcade:daily';
export function dailyBest(id, store = globalThis.localStorage, day = dayKey()) {
  try { const d = JSON.parse(store?.getItem(DAILY_KEY) || 'null'); return d?.day === day ? (d.scores?.[id] || 0) : 0; } catch { return 0; }
}
export function saveDaily(id, score, store = globalThis.localStorage, day = dayKey()) {
  let d; try { d = JSON.parse(store?.getItem(DAILY_KEY) || 'null'); } catch { d = null; }
  if (!d || d.day !== day) d = { day, scores: {} };
  const prev = d.scores[id] || 0;
  if (score <= prev) return { record: false, best: prev };
  d.scores[id] = score; try { store?.setItem(DAILY_KEY, JSON.stringify(d)); } catch {}
  return { record: true, best: score };
}

// Générateur pseudo-aléatoire reproductible (mulberry32), pour le défi du jour.
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
