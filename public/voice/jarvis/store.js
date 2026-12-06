// CO-65 : état unique de l’agent JARVIS (page « Agent vocal »).
// phase : 'boot' (connexion en cours) → 'done' (≤ 700 ms) → 'ready' ; ou 'error'.
// s : 'idle' | 'listen' | 'think' | 'talk' | 'sleep' | 'error'.
export function createAgentStore(initial = {}) {
  let state = { phase: 'boot', s: 'idle', ...initial };
  const subs = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
      if (Object.keys(next).every(k => next[k] === state[k])) return;
      const prev = state; state = next;
      for (const fn of subs) fn(state, prev);
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

// Statut affiché sous le logo (◢ … ◣).
export function statusOf({ phase, s }) {
  if (phase === 'boot') return 'CONNEXION À L’AGENT';
  if (phase === 'done') return 'INITIALISATION TERMINÉE';
  if (phase === 'error') return 'AGENT INDISPONIBLE';
  return { idle: 'EN LIGNE', listen: 'ÉCOUTE', think: 'ANALYSE', talk: 'RÉPONSE', sleep: 'VEILLE', error: 'ERREUR' }[s] || 'EN LIGNE';
}
