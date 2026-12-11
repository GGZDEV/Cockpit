// CO-104 : logique du blind test — store pur, sans DOM ni audio, testé sous Node.
// Le modal (game.js) affiche l'état, lance la musique et appelle les actions ; le store gère manches, chrono, points,
// série, indices et historique. Le chrono est un setInterval nettoyé à chaque changement de manche et par destroy().
import { check, cleanTitle, TYPO_TOLERANCE } from './match.js';

export const ROUNDS = 10, ROUND_SECONDS = 30, HINT_COST = 20, MAX_HINTS = 2, POINTS_PER_ITEM = 50;

// ×1 par défaut, ×1,5 à partir de 3 manches parfaites consécutives, ×2 à partir de 5.
export const multiplier = streak => streak >= 5 ? 2 : streak >= 3 ? 1.5 : 1;
// Gain d'une bonne réponse : (50 par élément nouvellement trouvé + secondes restantes × 2) × multiplicateur, arrondi.
export const gain = (items, secondsLeft, mult) => items ? Math.round((POINTS_PER_ITEM * items + secondsLeft * 2) * mult) : 0;
// « Pts en jeu » : ce que rapporterait maintenant tout ce qui reste à trouver — (100 + t × 2) × mult en début de manche.
export const atStake = (found, secondsLeft, mult) => gain(2 - !!found.artist - !!found.title, secondsLeft, mult);

// Indice 1 : initiale de chaque mot du titre, des « _ » pour le reste. Indice 2 : initiale de l'artiste (le premier crédité).
const mask = word => [...word].map((c, i) => i === 0 || !/[\p{L}\p{N}]/u.test(c) ? c : '_').join('');
export const titleHint = title => cleanTitle(title).split(' ').map(mask).join(' ');
export const artistHint = artist => (String(artist || '').split(/\s*,\s*/)[0].trim()[0] || '?').toUpperCase();

export const statusOf = found => found.artist && found.title ? 'full' : found.artist || found.title ? 'half' : 'miss';

export function verdict(score, total = ROUNDS) {
  const r = score / (Math.max(1, total) * 100);
  return r >= 1.5 ? 'Oreille absolue' : r >= 1 ? 'Belle oreille' : r >= 0.5 ? 'Pas mal' : 'Faut réviser';
}

// Record perso : une clé localStorage par playlist.
export const bestKey = playlistId => 'mb.blindtest.best.' + (playlistId || 'unknown');
export function readBest(storage, playlistId) {
  try { return Math.max(0, Number(storage?.getItem(bestKey(playlistId))) || 0); } catch { return 0; }
}
export function recordResult(storage, playlistId, score) {
  const previous = readBest(storage, playlistId), isRecord = score > previous;
  if (isRecord) try { storage?.setItem(bestKey(playlistId), String(score)); } catch {}
  return { previous, best: Math.max(previous, score), isRecord, delta: score - previous };
}

export function createBlindTest({ tracks, rounds = ROUNDS, seconds = ROUND_SECONDS, typos = TYPO_TOLERANCE, onChange = () => {},
  timers = { setInterval: (f, ms) => setInterval(f, ms), clearInterval: id => clearInterval(id) } } = {}) {
  const total = Math.min(rounds, tracks.length);
  const state = { phase: 'round', index: -1, total, score: 0, streak: 0, bestStreak: 0, hintsUsed: 0, history: [], cur: null };
  let timer = null, destroyed = false;
  const emit = () => { if (!destroyed) onChange(state); };
  const stop = () => { if (timer != null) timers.clearInterval(timer); timer = null; };

  function startRound() {
    stop();
    state.index++;
    const track = tracks[state.index];
    state.phase = 'round';
    state.cur = {
      track, left: seconds, mult: multiplier(state.streak), live: false, failure: '',
      found: { artist: false, title: false }, gains: [], hints: [], penalty: 0, foundAt: null,
      feedback: { kind: 'idle', text: 'Lancement du titre…' }, error: false,
    };
  }

  // La musique joue : le chrono démarre.
  function begin() {
    const r = state.cur;
    if (destroyed || state.phase !== 'round' || !r || r.live) return;
    r.live = true; r.failure = '';
    r.feedback = { kind: 'idle', text: 'Entrée pour valider · plusieurs essais possibles' };
    stop();
    timer = timers.setInterval(tick, 1000);
    emit();
  }

  function tick() {
    const r = state.cur;
    if (destroyed || state.phase !== 'round' || !r?.live) return stop();
    r.left = Math.max(0, r.left - 1);
    if (r.left <= 0) reveal(); else emit();
  }

  function fail(message) {
    const r = state.cur; if (!r || state.phase !== 'round') return;
    stop(); r.live = false; r.failure = message;
    r.feedback = { kind: 'miss', text: message };
    emit();
  }

  function guess(text) {
    const r = state.cur;
    if (state.phase !== 'round' || !r?.live || !String(text || '').trim()) return null;
    const hit = check(text, r.track, { typos });
    const fresh = ['artist', 'title'].filter(k => hit[k] && !r.found[k]);
    if (!fresh.length) {
      r.error = true;
      r.feedback = { kind: 'miss', text: 'Raté — essaie encore' };
      emit();
      return { fresh, points: 0 };
    }
    const points = gain(fresh.length, r.left, r.mult);
    for (const k of fresh) r.found[k] = true;
    r.gains.push({ items: fresh, left: r.left, points });
    state.score += points;
    r.error = false;
    r.foundAt = seconds - r.left;
    const label = fresh.length === 2 ? 'Artiste et titre' : fresh[0] === 'artist' ? 'Artiste' : 'Titre';
    r.feedback = { kind: 'ok', text: `${label} trouvé${fresh.length === 2 ? 's' : ''} ! +${points}` };
    if (r.found.artist && r.found.title) reveal(); else emit();
    return { fresh, points };
  }

  function hint() {
    const r = state.cur;
    if (state.phase !== 'round' || !r?.live || r.hints.length >= MAX_HINTS) return null;
    const text = r.hints.length === 0 ? titleHint(r.track.title) : artistHint(r.track.artist);
    const cost = Math.min(HINT_COST, state.score);
    state.score -= cost; r.penalty += cost; state.hintsUsed++;
    r.hints.push(text);
    r.feedback = { kind: 'idle', text: `Indice : −${HINT_COST} points` };
    emit();
    return text;
  }

  function reveal() {
    const r = state.cur;
    if (state.phase !== 'round' || !r) return;
    stop();
    state.phase = 'reveal';
    r.live = false;
    const status = statusOf(r.found);
    state.streak = status === 'full' ? state.streak + 1 : 0;
    state.bestStreak = Math.max(state.bestStreak, state.streak);
    const earned = r.gains.reduce((s, g) => s + g.points, 0);
    r.result = {
      status, earned, net: earned - r.penalty,
      breakdown: {
        artist: r.found.artist ? POINTS_PER_ITEM : 0, title: r.found.title ? POINTS_PER_ITEM : 0,
        speed: r.gains.reduce((s, g) => s + g.left * 2, 0), hints: r.penalty, mult: r.mult,
      },
    };
    state.history.push({ track: r.track, status, points: r.result.net, time: r.foundAt, hints: r.hints.length });
    emit();
  }

  // « Passer » : révèle la réponse ; un second appel passe à la manche suivante.
  function skip() { if (state.phase === 'round') reveal(); else if (state.phase === 'reveal') next(); }

  function next() {
    if (destroyed || state.phase === 'end') return;
    if (state.phase === 'round') reveal();
    stop();
    if (state.index + 1 >= total) { state.phase = 'end'; emit(); return; }
    startRound();
    emit();
  }

  // La lecture a échoué : on retente la même manche, chrono remis à zéro.
  function retry() {
    if (state.phase !== 'round') return;
    state.index--; startRound(); emit();
  }

  function summary() {
    const h = state.history, timed = h.filter(x => x.time != null);
    return {
      score: state.score, total, full: h.filter(x => x.status === 'full').length,
      avgTime: timed.length ? timed.reduce((s, x) => s + x.time, 0) / timed.length : null,
      bestStreak: state.bestStreak, hintsUsed: state.hintsUsed, rounds: h,
    };
  }

  function destroy() { stop(); destroyed = true; }

  if (total) startRound(); else state.phase = 'end';
  return { state, begin, guess, hint, reveal, skip, next, retry, fail, summary, destroy, get running() { return timer != null; } };
}
