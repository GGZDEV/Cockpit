// CO-95 : lissage de la lecture TV en direct (tampon de gigue adaptatif), indépendant du lecteur (mpegts.js, hls.js, natif).
// Un flux IPTV médiocre arrive par à-coups : lu au bord du direct, la vidéo repart dès qu'un fragment arrive puis se fige
// aussitôt (micro-gels). Ici on lit volontairement quelques secondes en retard : au démarrage et après chaque panne, la
// lecture attend d'avoir `target` secondes d'avance ; chaque panne agrandit cette réserve, une longue période sans panne
// la réduit. Au lieu de sauter vers le direct, on accélère imperceptiblement (4 %) quand la réserve devient excessive.
// Pour mpegts.js et le lecteur natif, on enjambe aussi les trous du tampon et on débloque un décodeur figé ; hls.js le fait déjà.
// Module pur : `tick(instantané, maintenant)` renvoie l'action à appliquer à la vidéo ; aucune dépendance au DOM.

export const SMOOTH = { base: 2.5, step: 1.5, max: 10, relaxAfter: 90000, relax: 0.5, maxWait: 12000, stallMs: 450, stuckMs: 1500, gap: 3, catchUp: 6, rate: 1.04, hardLag: 30 };

// Fin du segment tamponné qui contient `t` (petite tolérance) et début du segment suivant.
export function around(t, ranges) {
  let end = null, next = null;
  for (const [s, e] of ranges) {
    if (t >= s - 0.1 && t <= e + 0.05) end = Math.max(end ?? e, e);
    else if (s > t && (next == null || s < next)) next = s;
  }
  return { ahead: end == null ? 0 : Math.max(0, end - t), inside: end != null, next, last: ranges.length ? ranges[ranges.length - 1][1] : null };
}

export function createSmoother({ target = SMOOTH.base, engine = 'ts', now = 0, opts = {} } = {}) {
  const o = { ...SMOOTH, ...opts };
  const m = { phase: 'buffering', target: Math.min(o.max, Math.max(o.base, Number(target) || o.base)), since: now, lastT: null, moved: now, calm: now, rate: 1, stalls: 0 };
  const deep = engine !== 'hls'; // hls.js enjambe déjà les trous et gère sa propre avance sur le direct
  return {
    get state() { return { ...m }; },
    // s = { t, ranges: [[début, fin]…], paused, held } ; held = la pause vient de nous (mise en tampon), pas de l'utilisateur.
    tick(s, at) {
      const { ahead, inside, next, last } = around(s.t, s.ranges);
      if (s.paused && !s.held) { m.lastT = s.t; m.moved = at; return { type: 'idle' }; } // pause choisie par l'utilisateur
      if (m.phase === 'buffering') {
        if (deep && !inside && next != null && next - s.t < o.gap) return { type: 'seek', to: next + 0.05 };
        const waited = at - m.since;
        if (ahead >= m.target || (waited > o.maxWait && ahead >= 0.5)) {
          m.phase = 'playing'; m.moved = at; m.lastT = s.t; m.calm = at;
          return { type: 'resume' };
        }
        return { type: 'hold', progress: Math.min(0.99, ahead / m.target) };
      }
      if (m.lastT == null || Math.abs(s.t - m.lastT) > 0.01) { m.lastT = s.t; m.moved = at; }
      const still = at - m.moved;
      if (deep && !inside && next != null && next - s.t < o.gap) { m.moved = at; return { type: 'seek', to: next + 0.05 }; }
      if (still > o.stallMs && ahead < 0.3) { // panne réelle : on recharge une réserve plus grande avant de repartir
        m.stalls++; m.target = Math.min(o.max, m.target + o.step);
        m.phase = 'buffering'; m.since = at; m.rate = 1;
        return { type: 'hold', progress: Math.min(0.99, ahead / m.target), grow: m.target };
      }
      if (deep && still > o.stuckMs && ahead >= 0.3) { m.moved = at; return { type: 'seek', to: s.t + 0.1 }; } // décodeur figé
      if (at - m.calm > o.relaxAfter && m.target > o.base) { m.target = Math.max(o.base, m.target - o.relax); m.calm = at; return { type: 'shrink', target: m.target }; }
      if (deep) {
        if (last != null && last - s.t > o.hardLag) return { type: 'seek', to: last - m.target };
        const want = ahead > m.target + o.catchUp ? o.rate : ahead <= m.target + 1 ? 1 : m.rate;
        if (want !== m.rate) { m.rate = want; return { type: 'rate', value: want }; }
      }
      return { type: 'none' };
    },
  };
}
