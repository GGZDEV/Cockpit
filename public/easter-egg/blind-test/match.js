// CO-102/CO-104 : correspondance des réponses du blind test — pure, sans DOM, testée.
// Une seule zone de texte : la saisie peut contenir l'artiste, le titre, ou les deux (« daft punk get lucky »).

// Minuscules, sans accents ni ponctuation, « & » → « et », espaces simples.
export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' et ').replace(/['’`]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

const ARTICLE = /^(the|le|la|les|l|un|une|a|an|el|los|las|die|der|das) /;
const strip = s => s.replace(ARTICLE, '');

// Titre « propre » : sans « - Remastered 2011 », « (feat. X) », « [Radio Edit] »…
export const cleanTitle = title => String(title || '').replace(/\s*[([].*?[)\]]/g, ' ').replace(/\s+[-–—]\s+.*$/, '').replace(/\s+(feat|ft|featuring)\.?\s.*$/i, '').replace(/\s+/g, ' ').trim();
export function titleVariants(title) {
  return [...new Set([normalize(title), normalize(cleanTitle(title))].filter(Boolean))];
}

// Chaque artiste compte : « Daft Punk, Pharrell Williams » → l'un ou l'autre suffit.
export function artistVariants(artist) {
  const raw = String(artist || '');
  const parts = raw.split(/\s*(?:,|;|\/|\s&\s|\sx\s|\s(?:feat|ft|featuring)\.?\s)\s*/i);
  return [...new Set([raw, ...parts].map(normalize).filter(Boolean))];
}

export function distance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

// CO-104 : tolérance aux fautes de frappe — Levenshtein ≤ 2, seulement sur les mots de plus de 5 lettres.
// Passer à false pour n'accepter que l'orthographe exacte (après normalisation).
export const TYPO_TOLERANCE = true;
const TYPO_MIN_LENGTH = 6, TYPO_MAX = 2;
const sameWord = (w, t, typos) => w === t || typos && t.length >= TYPO_MIN_LENGTH && Math.abs(w.length - t.length) <= TYPO_MAX && distance(w, t) <= TYPO_MAX;

// La cible (normalisée) est-elle contenue dans la saisie ? On compare la cible, mot à mot, à chaque fenêtre de mots de la saisie.
function found(guess, target, typos) {
  const t = strip(target), words = guess.split(' ');
  if (!t) return false;
  const tw = t.split(' '), n = tw.length, joined = tw.join('');
  for (let size = Math.max(1, n - 1); size <= n + 1; size++) {
    for (let i = 0; i + size <= words.length; i++) {
      const w = strip(words.slice(i, i + size).join(' ')), ww = w.split(' ');
      if (ww.length === n && ww.every((x, k) => sameWord(x, tw[k], typos))) return true;
      // Mots collés ou espacés autrement (« acdc », « day tripper » / « daytripper »).
      if (joined.length >= 4 && ww.join('') === joined) return true;
    }
  }
  return false;
}

// Renvoie { artist, title } : ce que la saisie a trouvé. Artiste et titre sont jugés séparément.
export function check(guess, { artist, title }, { typos = TYPO_TOLERANCE } = {}) {
  const g = normalize(guess);
  if (!g) return { artist: false, title: false };
  return {
    artist: artistVariants(artist).some(v => found(g, v, typos)),
    title: titleVariants(title).some(v => found(g, v, typos)),
  };
}

// Mélange de Fisher-Yates (rand injectable pour les tests).
export function shuffle(list, rand = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Identifiant Spotify d'un titre, depuis une URI, un lien ou un identifiant de média Home Assistant.
export const trackId = s => (String(s || '').match(/track[:/]([A-Za-z0-9]{22})/) || [])[1] || '';
// Identifiant d'une playlist depuis un lien open.spotify.com ou une URI spotify:playlist:….
export const playlistId = s => (String(s || '').match(/playlist[:/]([A-Za-z0-9]{22})/) || [])[1] || '';
