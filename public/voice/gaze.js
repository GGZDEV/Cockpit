// CO-97 : moteur de regard de l’œil vocal — sans DOM ni horloge propre : le temps (ms) et le hasard sont fournis,
// ce qui le rend entièrement testable. Aucun suivi du curseur : saccades, fixations, micro-tremblements, clignements,
// respiration de la paupière et attitudes selon l’état de l’agent.
//
//   const gaze = createGaze({ now: performance.now() });
//   gaze.setState('speaking'); gaze.setAmplitude(0.4); gaze.wake(); gaze.glance(0.9, -0.1);
//   const s = gaze.update(performance.now());   // { x, y, pupil, open, glow, phase, … }

export const TIMING = {
  saccadeMs: 80, slowSaccadeMs: 260,          // durée d’une saccade (réfléchit : plus lente)
  fixMin: 450, fixMax: 3000,                  // fixation entre deux saccades
  centerReturn: 0.35, near: 0.6,              // retour au centre ; sinon 60 % près du centre, 40 % plus loin
  blinkMin: 2400, blinkMax: 6600, doubleBlink: 0.2,
  closeMs: 90, openMs: 150,                   // fermeture / ouverture d’un clignement
  breathMs: 4800, breath: 0.05,               // respiration de la paupière (±5 %)
  idleAfter: 60000,                           // veille après une minute sans activité
  errorMs: 700, wakeMs: 900, glanceMs: 520,
  startleMs: 750, stareMs: 2200,             // clic sur l’œil : sursaut, pupille serrée, puis il fixe le point
  irritateMs: 1800,                           // clics répétés : nystagmus, veines qui battent
  oddityMin: 45000, oddityMax: 120000,        // bizarrerie spontanée, rare : pupille en fente ou glitch
  slitMs: 2000, glitchMs: 280,
};

// Attitude de chaque état : ouverture des paupières et pupille au repos (0..1).
export const LOOKS = {
  connecting: { open: 0.65, pupil: 0.4 },
  listening: { open: 1, pupil: 0.46 },
  speaking: { open: 0.95, pupil: 0.24 },
  thinking: { open: 0.82, pupil: 0.3 },
  idle: { open: 0.5, pupil: 0.42 },
  error: { open: 0.85, pupil: 0.34 },
  ended: { open: 0.28, pupil: 0.45 },
};
export const lookFor = state => LOOKS[state] || LOOKS.listening;

// Fermeture pendant un clignement (0 ouvert … 1 fermé).
export function blinkClosure(elapsed, closeMs = TIMING.closeMs, openMs = TIMING.openMs) {
  if (!(elapsed >= 0) || elapsed >= closeMs + openMs) return 0;
  return elapsed < closeMs ? Math.sin((elapsed / closeMs) * Math.PI / 2) : Math.cos(((elapsed - closeMs) / openMs) * Math.PI / 2);
}

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const approach = (v, target, rate, dt) => v + (target - v) * (1 - Math.exp(-rate * dt));
const easeOut = k => 1 - (1 - k) ** 3;

export function createGaze({ random = Math.random, now = 0, tremor = 0.007 } = {}) {
  let clock = now, state = 'listening', amplitude = 0, lastActivity = now, errorAt = -Infinity, wakeAt = -Infinity;
  let startleAt = -Infinity, irritateAt = -Infinity, oddity = { kind: null, at: -Infinity }, nextOddity = now + TIMING.oddityMin + random() * (TIMING.oddityMax - TIMING.oddityMin);
  // Regard
  let nextIsCenter = false;
  let base = [0, 0], from = [0, 0], to = [0, 0], shake = [0, 0];
  let phase = 'fixation', sacStart = now, sacDur = TIMING.saccadeMs, fixStart = now, fixUntil = now + fixDuration(), saccades = 0, forced = null;
  // Paupières et pupille
  let blinkStart = -Infinity, blinkSlow = 1, nextBlink = now + blinkDelay(), pendingDouble = false, blinks = 0;
  let open = lookFor(state).open, pupil = lookFor(state).pupil, glow = 0.45;
  // Poursuite (CO-100, easter egg) : le regard suit en douceur une cible mobile entre deux saccades.
  let pursuit = null;

  function idle() { return !['speaking', 'thinking', 'error', 'ended', 'connecting'].includes(state) && clock - lastActivity >= TIMING.idleAfter; }
  function mode() { return idle() ? 'idle' : state; }
  function fixDuration() {
    const m = mode();
    if (m === 'thinking') return 1200 + random() * 2300;
    if (m === 'idle') return 1500 + random() * 3500;
    return TIMING.fixMin + random() * (TIMING.fixMax - TIMING.fixMin);
  }
  function blinkDelay() { return (TIMING.blinkMin + random() * (TIMING.blinkMax - TIMING.blinkMin)) * (idle() ? 1.6 : 1); }
  function pickTarget() {
    if (mode() === 'thinking') return [-0.5 + (random() - 0.5) * 0.3, 0.45 + (random() - 0.5) * 0.2];   // en haut à gauche
    if (random() < TIMING.centerReturn) return [0, 0];
    const far = random() >= TIMING.near, r = far ? 0.32 + random() * 0.4 : random() * 0.22, a = random() * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r * 0.7];
  }
  function startSaccade(target, dur, hold) {
    from = base.slice(); to = target; sacStart = clock; sacDur = dur; phase = 'saccade'; saccades++; forced = hold ?? null;
  }

  const api = {
    setState(next) {
      if (!next || next === state) return;
      state = next; lastActivity = clock;
      if (next === 'error') { errorAt = clock; oddity = { kind: 'glitch', at: clock }; }
      if (next === 'thinking') fixUntil = Math.min(fixUntil, clock + 120);   // lever les yeux sans attendre
    },
    setAmplitude(value) {
      amplitude = Number.isFinite(value) ? clamp(value) : 0;
      if (amplitude > 0.06) lastActivity = clock;
    },
    // Mot d’activation entendu : ouverture large et sursaut de pupille.
    wake() { wakeAt = clock; lastActivity = clock; },
    // Coup d’œil rapide (par défaut vers la droite, là où s’affiche le terminal).
    glance(x = 0.9, y = -0.1) { lastActivity = clock; startSaccade([clamp(x, -1, 1), clamp(y, -1, 1)], TIMING.saccadeMs, TIMING.glanceMs); },
    activity() { lastActivity = clock; },
    // Regarder un point (unités du regard) et le fixer un moment.
    look(x, y, hold = 1400) { lastActivity = clock; startSaccade([clamp(x, -1, 1), clamp(y, -1, 1)], TIMING.saccadeMs, hold); },
    // Clic sur l’œil : clignement réflexe, pupille qui se serre, puis il fixe l’endroit touché.
    startle(x = 0, y = 0) {
      lastActivity = clock; startleAt = clock; blinkStart = clock; blinkSlow = 0.7; blinks++;
      startSaccade([clamp(x, -1, 1), clamp(y, -1, 1)], 60, TIMING.stareMs);
    },
    // Clics répétés : l’œil s’agace (tremblement horizontal, veines, regard plissé).
    irritate() { lastActivity = clock; irritateAt = clock; oddity = { kind: 'glitch', at: clock }; },
    // Poursuite douce d’une cible (unités du regard) ; null pour revenir aux saccades spontanées.
    track(x, y) { pursuit = x == null ? null : [clamp(x, -1, 1), clamp(y, -1, 1)]; if (pursuit) lastActivity = clock; },
    // Clignement simple, à la demande.
    blink() { blinkStart = clock; blinkSlow = 1; blinks++; },
    glitch() { oddity = { kind: 'glitch', at: clock }; },
    slit() { oddity = { kind: 'slit', at: clock }; },
    get state() { return state; },

    update(t = clock) {
      const dt = clamp((t - clock) / 1000, 0, 0.25); clock = t;
      const m = mode();

      // Saccades et fixations.
      if (pursuit && phase === 'fixation' && !nextIsCenter) { base = base.map((b, i) => approach(b, pursuit[i], 9, dt)); fixUntil = t + 400; }
      if (phase === 'fixation' && t >= fixUntil) startSaccade(pickTarget(), m === 'thinking' ? TIMING.slowSaccadeMs : TIMING.saccadeMs);
      if (phase === 'saccade') {
        const k = clamp((t - sacStart) / sacDur);
        base = [from[0] + (to[0] - from[0]) * easeOut(k), from[1] + (to[1] - from[1]) * easeOut(k)];
        if (k >= 1) {
          phase = 'fixation'; fixStart = t;
          // Après un coup d’œil : bref arrêt puis retour au centre.
          if (forced) { fixUntil = t + forced; forced = null; to = [0, 0]; nextIsCenter = true; } else fixUntil = t + fixDuration();
        }
      }
      if (phase === 'fixation' && nextIsCenter && t >= fixUntil) { nextIsCenter = false; startSaccade(pursuit ? pursuit.slice() : [0, 0], TIMING.saccadeMs); }
      // Micro-tremblements permanents, filtrés pour rester doux (±1–2 px à l’écran).
      shake = shake.map(s => s * 0.6 + (random() * 2 - 1) * tremor);

      // Clignements, plus lents en veille ; 20 % de doubles.
      if (t >= nextBlink) {
        if (m !== 'ended') { blinkStart = t; blinkSlow = m === 'idle' ? 1.6 : 1; blinks++; }
        if (!pendingDouble && random() < TIMING.doubleBlink) { pendingDouble = true; nextBlink = t + (TIMING.closeMs + TIMING.openMs) * blinkSlow + 90 + random() * 130; }
        else { pendingDouble = false; nextBlink = t + (TIMING.closeMs + TIMING.openMs) * blinkSlow + blinkDelay(); }
      }
      // Bizarrerie spontanée, rare, seulement quand l’œil attend.
      if (t >= nextOddity) {
        if (m === 'listening' || m === 'idle') oddity = { kind: random() < 0.55 ? 'slit' : 'glitch', at: t };
        nextOddity = t + TIMING.oddityMin + random() * (TIMING.oddityMax - TIMING.oddityMin);
      }
      const oddAge = t - oddity.at;
      const slit = oddity.kind === 'slit' && oddAge < TIMING.slitMs ? Math.sin(Math.PI * oddAge / TIMING.slitMs) ** 0.5 : 0;
      const glitch = oddity.kind === 'glitch' && oddAge < TIMING.glitchMs ? 1 - oddAge / TIMING.glitchMs : 0;
      const startle = t - startleAt < TIMING.startleMs ? 1 - (t - startleAt) / TIMING.startleMs : 0;
      const irritation = t - irritateAt < TIMING.irritateMs ? Math.min(1, (TIMING.irritateMs - (t - irritateAt)) / 400) : 0;

      const closure = blinkClosure(t - blinkStart, TIMING.closeMs * blinkSlow, TIMING.openMs * blinkSlow);

      // Paupière : attitude, plissement d’erreur, ouverture du réveil, respiration.
      const look = lookFor(m);
      let lid = look.open;
      if (t - errorAt < TIMING.errorMs) lid = 0.4;
      if (t - wakeAt < TIMING.wakeMs) lid = 1.12;
      if (irritation) lid = Math.min(lid, 0.62);
      else if (startle) lid = Math.max(lid, 1.08);
      open = approach(open, lid, t - errorAt < TIMING.errorMs ? 18 : 9, dt);
      const breath = 1 + TIMING.breath * Math.sin((t / TIMING.breathMs) * Math.PI * 2);

      // Pupille : dilatée et stable à l’écoute, pilotée par la voix quand l’agent parle, sursaut au réveil.
      const surge = t - wakeAt < TIMING.wakeMs ? 0.32 * (1 - (t - wakeAt) / TIMING.wakeMs) : 0;
      let target = clamp(look.pupil + (m === 'speaking' ? amplitude * 0.55 : 0) + surge);
      if (startle || irritation) target = startle ? 0.04 : 0.12;   // réflexe : la pupille se serre d’un coup
      pupil = approach(pupil, target, m === 'speaking' ? (target > pupil ? 25 : 8) : surge || startle || irritation ? 30 : 5, dt);
      glow = approach(glow, 0.45 + (m === 'speaking' ? amplitude * 0.9 : 0) + surge, 14, dt);

      return {
        x: base[0] + shake[0] + irritation * 0.07 * Math.sin(t / 1000 * Math.PI * 2 * 8), y: base[1] + shake[1], pupil, open: Math.max(0, open * breath * (1 - closure)), glow,
        phase, fixationMs: phase === 'fixation' ? t - fixStart : 0, saccades, blinks, nextBlinkMs: Math.max(0, nextBlink - t),
        closure, state, mode: m, amplitude, startle, irritation, slit, glitch,
      };
    },
  };
  return api;
}
