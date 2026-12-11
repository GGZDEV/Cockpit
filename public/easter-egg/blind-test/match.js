// CO-102 : correspondance des réponses du blind test — pure, sans DOM, testée.
// Une seule zone de texte : la saisie peut contenir l'artiste, le titre, ou les deux (« daft punk get lucky »).

// Minuscules, sans accents ni ponctuation, « & » → « et », espaces simples.
export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' et ').replace(/['’`]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

const ARTICLE = /^(the|le|la|les|l|un|une|a|an|el|los|las|die|der|das) /;
const strip = s => s.replace(ARTICLE, '');

// Titre « propre » : sans « - Remastered 2011 », « (feat. X) », « [Radio Edit] »…
export function titleVariants(title) {
  const raw = String(title || '');
  const cut = raw.replace(/\s*[([].*?[)\]]/g, ' ').replace(/\s+[-–—]\s+.*$/, '').replace(/\s+(feat|ft|featuring)\.?\s.*$/i, '');
  return [...new Set([normalize(raw), normalize(cut)].filter(Boolean))];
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

// Fautes tolérées selon la longueur : aucune sous 4 lettres, puis environ une sur cinq.
const tolerance = n => n < 4 ? 0 : n < 7 ? 1 : n < 11 ? 2 : Math.floor(n / 5);

// La cible (normalisée) est-elle dans la saisie ? On compare la cible à chaque fenêtre de mots de la saisie.
function found(guess, target) {
  const t = strip(target), words = guess.split(' ');
  if (!t) return false;
  const n = t.split(' ').length, tol = tolerance(t.replace(/ /g, '').length);
  for (let size = Math.max(1, n - 1); size <= n + 1; size++) {
    for (let i = 0; i + size <= words.length; i++) {
      const w = strip(words.slice(i, i + size).join(' '));
      if (w === t || tol && Math.abs(w.length - t.length) <= tol && distance(w, t) <= tol) return true;
      // Mots collés ou espacés autrement (« acdc », « day tripper » / « daytripper »).
      if (t.length >= 4 && w.replace(/ /g, '') === t.replace(/ /g, '')) return true;
    }
  }
  return false;
}

// Renvoie { artist, title } : ce que la saisie a trouvé.
export function check(guess, { artist, title }) {
  const g = normalize(guess);
  if (!g) return { artist: false, title: false };
  return {
    artist: artistVariants(artist).some(v => found(g, v)),
    title: titleVariants(title).some(v => found(g, v)),
  };
}

// Points d'une manche : 1 pour l'artiste, 1 pour le titre, 1 de bonus pour le carton plein.
export const roundPoints = ({ artist, title }) => (artist ? 1 : 0) + (title ? 1 : 0) + (artist && title ? 1 : 0);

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
