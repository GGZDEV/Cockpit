// CO-112 : règles pures de « TYPE://EYE » (arcade cachée, « ./type ») — jeu de frappe façon Typing of the Dead : des mots
// tombent dans la pluie de chiffres, on les tape avant qu’ils ne fissurent la rétine. Taper la 1re lettre verrouille le
// mot le plus bas qui commence par elle ; il faut le finir. Accents pliés (é → e, ç → c, œ → o, puis « e » toléré).
// Aucun DOM : tout est testable.

export const TYPE = {
  lives: 3, maxMult: 8,
  fallSec: [13, 5.2],                        // temps de chute du haut au sol (vague 1 → plafond)
  spawnMs: [2300, 750],                      // délai entre deux mots
  wave: { first: 8, per: 3, max: 32 },       // mots par vague
  bossEvery: 4,                              // une phrase du boss toutes les N vagues
  bossFallSec: [34, 22],                     // la phrase descend lentement
  blink: { from: 2, every: [11000, 6000], ms: 600 },
  kinds: { corrupt: { from: 2, chance: 0.16 }, armored: { from: 3, chance: 0.12 }, bonus: { from: 2, chance: 0.05 } },
  score: { letter: 10, waveClear: 150, kill: 10, bossFlat: 1000, bossClean: 2 },
};

// Vocabulaire : surveillance, œil, code, terminal — par paliers de longueur.
export const WORDS = [
  ['œil', 'iris', 'code', 'clé', 'bit', 'log', 'nœud', 'scan', 'ping', 'root', 'bug', 'cible', 'trace', 'flux', 'zéro', 'shell', 'radar', 'veille', 'vue', 'cil', 'puce', 'port', 'proxy', 'octet', 'pixel', 'focus', 'sonde', 'film'],
  ['regard', 'rétine', 'pupille', 'caméra', 'écran', 'réseau', 'espion', 'signal', 'balise', 'capteur', 'clavier', 'curseur', 'prompt', 'noyau', 'démon', 'racine', 'serveur', 'binaire', 'chiffre', 'accès', 'journal', 'paupière', 'cornée', 'traçage', 'fichier', 'mémoire', 'données', 'paquet', 'pistage', 'témoin'],
  ['surveiller', 'terminal', 'processus', 'cristallin', 'observateur', 'algorithme', 'empreinte', 'biométrie', 'chiffrement', 'interface', 'mouchard', 'périmètre', 'protocole', 'télémétrie', 'reconnaissance', 'intrusion', 'métadonnées', 'géolocalisation', 'œilleton', 'clignement', 'horodatage', 'exécutable'],
  ['omniscience', 'panoptique', 'vidéosurveillance', 'cybersécurité', 'authentification', 'cryptographie', 'déchiffrement', 'superviseur', 'interception', 'hyperviseur', 'désassembleur', 'surveillance'],
];
export const BONUS_WORDS = ['sudo', 'kill'];
export const PHRASES = [
  'je te vois', 'rien ne me fuit', 'tu es observé', 'chaque frappe est enregistrée', 'je lis dans tes processus',
  'ferme les yeux si tu peux', 'ton clavier me parle', 'la pupille ne dort jamais', 'tout est journalisé', 'accès refusé à jamais',
  'je compte tes erreurs', 'ta rétine est à moi',
];

// Progression 0 → 1 de la difficulté (plafond doux).
export const curve = wave => 1 - Math.exp(-(wave - 1) / 7);
const between = ([a, b], k) => a + (b - a) * k;
export const waveSize = wave => Math.min(TYPE.wave.max, TYPE.wave.first + TYPE.wave.per * (wave - 1));
export const fallSeconds = wave => between(TYPE.fallSec, curve(wave));
export const spawnDelay = wave => between(TYPE.spawnMs, curve(wave));
export const bossWave = wave => wave % TYPE.bossEvery === 0;
export const bossFallSeconds = wave => between(TYPE.bossFallSec, curve(wave));
export const blinkDelay = (wave, rand = Math.random) => between(TYPE.blink.every, curve(wave)) * (0.75 + 0.5 * rand());

// Poids des paliers de longueur selon la vague : les longs mots arrivent peu à peu.
export function tierWeights(wave) {
  const k = curve(wave);
  return [Math.max(0.15, 1 - 1.2 * k), 0.25 + 0.6 * k, wave >= 3 ? 0.1 + 0.7 * k : 0, wave >= 6 ? 0.4 * k : 0];
}
export function pickWord(wave, rand = Math.random, avoid = new Set()) {
  const w = tierWeights(wave), sum = w.reduce((a, b) => a + b, 0);
  let r = rand() * sum, tier = 0;
  while (tier < w.length - 1 && r >= w[tier]) { r -= w[tier]; tier++; }
  const list = WORDS[tier], free = list.filter(x => !avoid.has(firstKey(x)));
  const pool = free.length ? free : list;
  return pool[Math.floor(rand() * pool.length)];
}
// Genre d’un mot : 'normal', 'corrupt' (lettres brouillées tant qu’on ne l’a pas verrouillé), 'armored' (deux passes),
// 'bonus' (sudo / kill : efface l’écran).
export function pickKind(wave, rand = Math.random) {
  const { corrupt, armored, bonus } = TYPE.kinds, r = rand();
  if (wave >= bonus.from && r < bonus.chance) return 'bonus';
  if (wave >= armored.from && r < bonus.chance + armored.chance) return 'armored';
  if (wave >= corrupt.from && r < bonus.chance + armored.chance + between([corrupt.chance, corrupt.chance * 2], curve(wave))) return 'corrupt';
  return 'normal';
}
export const pickPhrase = (rand = Math.random, maxLen = Infinity) => {
  const fit = PHRASES.filter(p => p.length <= maxLen);
  const pool = fit.length ? fit : [PHRASES.reduce((a, b) => (b.length < a.length ? b : a))];
  return pool[Math.floor(rand() * pool.length)];
};

// ——— Pliage des accents ———
// Touche canonique d’un caractère : minuscule sans accent ; ligatures → leur 1re lettre (œ → o, æ → a) ; chiffres
// « l33t » → lettres (le mode l33t affiche 3 pour e : taper 3 ou e marche).
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };
const LIG = { œ: 'o', æ: 'a' };
export function canon(ch) {
  const c = String(ch).toLowerCase();
  if (LIG[c]) return LIG[c];
  if (LEET[c]) return LEET[c];
  return c.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’`]/g, '\'');
}
export const firstKey = word => canon([...word][0]);
export const isLigature = ch => !!LIG[String(ch).toLowerCase()];
export const LEET_OF = { e: '3', a: '4', o: '0', i: '1', s: '5', t: '7' };
export const toLeet = word => [...word].map(c => LEET_OF[canon(c)] || c).join('');

// Touche `key` au rang `pos` du mot : 'hit' (bonne lettre), 'skip' (le « e » de « oe » juste après un œ, toléré sans
// faute), 'miss' (faute). `afterLig` : la lettre précédente était une ligature.
export function matchKey(word, pos, key, afterLig = false) {
  const chars = [...word], want = chars[pos];
  if (want === undefined) return 'miss';
  const k = canon(key);
  if (k === canon(want)) return 'hit';
  if (afterLig && k === 'e') return 'skip';
  return 'miss';
}

// Mot verrouillé par une première touche : le plus bas (y max) des mots libres et visibles qui commence par elle.
export function lockTarget(words, key) {
  const k = canon(key); let best = null;
  for (const w of words) if (w.on !== false && !w.dead && w.pos === 0 && firstKey(w.text) === k && (!best || w.y > best.y)) best = w;
  return best;
}

// Multiplicateur : +1 par mot tapé sans faute (plafonné), une faute le remet à ×1.
export const nextMult = (mult, clean) => (clean ? Math.min(TYPE.maxMult, mult + 1) : 1);
// Points d’un mot fini : longueur × 10 × multiplicateur (×2 pour un blindé, qui demande deux passes).
export const wordPoints = (word, mult, kind = 'normal') => [...word].length * TYPE.score.letter * mult * (kind === 'armored' ? 2 : 1);
// Phrase du boss : lettres × 10 × multiplicateur + forfait, doublé si tapée d’une traite (sans faute).
export const phrasePoints = (phrase, mult, clean) => ([...phrase.replace(/ /g, '')].length * TYPE.score.letter * mult + TYPE.score.bossFlat) * (clean ? TYPE.score.bossClean : 1);
export const waveBonus = (wave, lives) => TYPE.score.waveClear * Math.min(8, wave) + lives * 50;

// Précision (0..1) et mots/minute (norme : 5 frappes = 1 mot).
export const accuracy = (hits, misses) => (hits + misses ? hits / (hits + misses) : 1);
export const wpm = (hits, ms) => (ms > 0 ? Math.round(hits / 5 / (ms / 60000)) : 0);

// Colonne de départ d’un mot (alignée sur la grille de `cell` px de la pluie) : au hasard parmi celles où le mot tient
// sans chevaucher les mots récents du haut de l’écran (`taken` : [{ x, w }] en px).
export function pickColumn(left, right, width, cell, taken, rand = Math.random) {
  const first = Math.ceil(left / cell), last = Math.floor((right - width) / cell);
  if (last < first) return first * cell;
  const free = [];
  for (let c = first; c <= last; c++) { const x = c * cell; if (!taken.some(t => x < t.x + t.w + cell && t.x < x + width + cell)) free.push(x); }
  if (free.length) return free[Math.floor(rand() * free.length)];
  return (first + Math.floor(rand() * (last - first + 1))) * cell;
}
