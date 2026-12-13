// CO-100 : sons du « Boss Eye » — synthèse Web Audio, aucun fichier.
// Effets 8 bits (hauteur variable : tir ±5 %, impacts qui montent d’un demi-ton par coup consécutif, « ding » des bonus),
// musique en couches (une couche de plus par phase, pas de changement de piste), ducking sur les gros impacts,
// filtre passe-bas à la dernière vie (la musique perd ses aigus), battement de cœur, accélération quand l’œil faiblit.
import { AUDIO } from './bossConfig.js';

// Son coupé par défaut le soir et la nuit (21 h – 8 h).
export const quietHours = (date = new Date(), { quietFrom = AUDIO.quietFrom, quietTo = AUDIO.quietTo } = {}) => date.getHours() >= quietFrom || date.getHours() < quietTo;
// Rapport de fréquence pour n demi-tons.
export const semitones = n => 2 ** (n / 12);

const NOOP = { muted: true, setMuted() {}, setVolume() {}, note() {}, sweep() {}, noise() {}, play() {}, drone() {}, stop() {}, layers() {}, tempo() {}, tension() {}, duck() {}, silence() {}, heartbeat() {} };

export function createSfx(ctx, dest, { muted = quietHours() } = {}) {
  if (!ctx) return NOOP;
  const master = ctx.createGain(); master.gain.value = muted ? 0 : AUDIO.volume; master.connect(dest || ctx.destination);
  // Bus musique : couches → duck → passe-bas (tension) → master.
  const musicLow = ctx.createBiquadFilter(); musicLow.type = 'lowpass'; musicLow.frequency.value = 16000; musicLow.connect(master);
  const musicDuck = ctx.createGain(); musicDuck.gain.value = 1; musicDuck.connect(musicLow);
  const fxBus = ctx.createGain(); fxBus.connect(master);
  const noise = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate);
  { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  let droneNodes = null, state = { muted, volume: 1 };   // volume : multiplicateur (CO-112, réglage « perso »)

  function blip(type, f0, f1, dur, vol = 0.5, when = 0, out = fxBus) {
    const t = ctx.currentTime + when, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02);
  }
  function hiss(dur, vol = 0.5, freq = 1200, when = 0, type = 'lowpass', out = fxBus) {
    const t = ctx.currentTime + when, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + dur);
  }
  // r : rapport de hauteur (1 = normal).
  const SOUNDS = {
    shoot: r => blip('square', 1400 * r, 700 * r, 0.05, 0.1),
    hit: r => blip('square', 520 * r, 300 * r, 0.06, 0.22),
    crit: r => { blip('square', 880 * r, 520 * r, 0.08, 0.28); blip('triangle', 1320 * r, 990 * r, 0.1, 0.18, 0.03); },
    ricochet: () => blip('triangle', 2200, 1600, 0.04, 0.1),
    absorb: () => blip('triangle', 180, 120, 0.06, 0.18),
    warn: () => { blip('square', 330, 330, 0.08, 0.16); blip('square', 330, 330, 0.08, 0.16, 0.14); },
    laser: () => { blip('sawtooth', 90, 60, 0.6, 0.32); hiss(0.6, 0.22, 3000); },
    hurt: () => { hiss(0.35, 0.7, 900); blip('square', 200, 50, 0.3, 0.3); },
    dash: () => { hiss(0.12, 0.35, 4000); blip('triangle', 300, 900, 0.1, 0.15); },
    missile: () => { blip('sawtooth', 160, 520, 0.25, 0.2); hiss(0.25, 0.2, 2500); },
    boom: () => { hiss(0.5, 0.9, 700); blip('square', 120, 35, 0.4, 0.35); },
    massive: () => { hiss(1.6, 1, 500); blip('sawtooth', 90, 25, 1.4, 0.5); blip('square', 60, 20, 1.6, 0.4, 0.05); hiss(1.2, 0.6, 3000, 0.1, 'highpass'); },
    teleport: () => { blip('sine', 1800, 200, 0.22, 0.25); blip('square', 90, 900, 0.18, 0.12, 0.05); },
    kill: () => { blip('square', 660, 1320, 0.08, 0.25); blip('square', 990, 1980, 0.1, 0.2, 0.07); },
    crack: () => { hiss(0.6, 0.8, 1800); blip('sawtooth', 70, 40, 0.6, 0.35); },
    rage: () => { blip('sawtooth', 55, 110, 1.2, 0.35); hiss(0.9, 0.5, 600); },
    pickup: () => [0, 7, 12].forEach((n, i) => blip('triangle', 660 * semitones(n), 660 * semitones(n), 0.09, 0.22, i * 0.06)),
    ding: r => blip('sine', 1760 * r, 1760 * r, 0.09, 0.18),
    shieldBreak: () => { blip('triangle', 1400, 300, 0.25, 0.3); hiss(0.25, 0.4, 5000); },
    ready: () => { blip('square', 990, 990, 0.05, 0.12); blip('square', 1320, 1320, 0.07, 0.12, 0.07); },
    graze: () => { blip('sine', 2900, 3400, 0.05, 0.08); blip('sine', 4350, 4350, 0.06, 0.04, 0.02); },   // cristallin
    super: () => { blip('sawtooth', 220, 1760, 0.5, 0.3); hiss(0.8, 0.5, 6000, 0, 'highpass'); [0, 4, 7, 12].forEach((n, i) => blip('square', 440 * semitones(n), 440 * semitones(n), 0.12, 0.16, 0.1 + i * 0.06)); },
    superReady: () => [0, 5, 12].forEach((n, i) => blip('triangle', 880 * semitones(n), 880 * semitones(n), 0.1, 0.18, i * 0.07)),
    grid: () => { blip('square', 110, 110, 0.12, 0.2); blip('square', 165, 165, 0.12, 0.16, 0.12); },
    start: () => [0, 0.12, 0.24, 0.36].forEach((w, i) => blip('square', 220 * semitones(i * 3), 220 * semitones(i * 3), 0.1, 0.2, w)),
    win: () => [0, 4, 7, 12, 16].forEach((n, i) => blip('square', 440 * semitones(n), 440 * semitones(n), 0.16, 0.22, i * 0.1)),
    lose: () => [12, 8, 5, 0].forEach((n, i) => blip('triangle', 220 * semitones(n), 200 * semitones(n), 0.25, 0.3, i * 0.18)),
    heart: () => { blip('sine', 70, 40, 0.14, 0.6); blip('sine', 62, 36, 0.16, 0.45, 0.2); },   // battement sourd (double)
  };

  // ——— Musique en couches ———
  // Séquenceur à double croche, programmé en avance (horloge audio). Couches : 1 pulsation grave, 2 basse arpégée,
  // 3 charleston + lead. Chaque couche a son gain : elles entrent en fondu, la piste ne change jamais.
  const layerGain = [0, 1, 2].map(() => { const gn = ctx.createGain(); gn.gain.value = 0; gn.connect(musicDuck); return gn; });
  const BASS = [0, 0, 12, 0, 3, 0, 10, 0, 0, 0, 12, 0, 7, 0, 5, 0];
  const LEAD = [12, -1, -1, 15, -1, -1, 19, -1, 17, -1, 15, -1, 12, -1, 10, -1];
  let bpm = 112, stepI = 0, nextT = 0, timer = 0, root = 55;
  function schedule() {
    const ahead = ctx.currentTime + 0.12;
    if (nextT < ctx.currentTime) nextT = ctx.currentTime + 0.02;
    while (nextT < ahead) {
      const s = stepI % 16, w = nextT - ctx.currentTime;
      if (s % 4 === 0) blip('sine', 110, 45, 0.18, 0.5, w, layerGain[0]);                         // pulsation
      if (s % 2 === 0) blip('square', root * 2 * semitones(BASS[s]), root * 2 * semitones(BASS[s]), 0.11, 0.18, w, layerGain[1]);
      if (s % 2 === 1) hiss(0.04, 0.12, 7000, w, 'highpass', layerGain[2]);                       // charleston
      if (LEAD[s] >= 0) blip('triangle', root * 8 * semitones(LEAD[s]), root * 8 * semitones(LEAD[s]), 0.14, 0.08, w, layerGain[2]);
      nextT += 60 / bpm / 4; stepI++;
    }
  }
  function startMusic() { if (!timer) { nextT = ctx.currentTime + 0.05; timer = setInterval(schedule, 30); } }

  return {
    get muted() { return state.muted; },
    setMuted(m) { state.muted = m; master.gain.setTargetAtTime(m ? 0 : AUDIO.volume * state.volume, ctx.currentTime, 0.03); },
    setVolume(v) { state.volume = Math.max(0, +v || 0); if (!state.muted) master.gain.setTargetAtTime(AUDIO.volume * state.volume, ctx.currentTime, 0.03); },
    // Note brève (jeux de l’arcade) : fréquence (Hz), durée (s), forme d’onde, volume.
    note(freq, dur = 0.12, type = 'square', vol = 0.2) { if (!state.muted) try { blip(type, freq, freq, dur, vol); } catch {} },
    sweep(f0, f1, dur = 0.2, type = 'square', vol = 0.2) { if (!state.muted) try { blip(type, f0, f1, dur, vol); } catch {} },
    noise(dur = 0.2, vol = 0.4, freq = 1200) { if (!state.muted) try { hiss(dur, vol, freq); } catch {} },
    play(name, rate = 1) { if (!state.muted) try { SOUNDS[name]?.(rate); } catch {} },
    // Nombre de couches musicales actives (0 = silence) ; ajoute une couche par phase.
    layers(n) {
      if (n > 0) startMusic();
      layerGain.forEach((gn, i) => gn.gain.setTargetAtTime(i < n ? [0.5, 0.45, 0.4][i] : 0, ctx.currentTime, 0.6));
    },
    tempo(next) { bpm = next; },
    // Dernière vie : la musique perd ses aigus.
    tension(on) { musicLow.frequency.setTargetAtTime(on ? 520 : 16000, ctx.currentTime, 0.25); },
    // Ducking : −30 % pendant 200 ms pour que les gros impacts claquent.
    duck(amount = 0.3, ms = 200) {
      const t = ctx.currentTime; musicDuck.gain.cancelScheduledValues(t);
      musicDuck.gain.setTargetAtTime(1 - amount, t, 0.01); musicDuck.gain.setTargetAtTime(1, t + ms / 1000, 0.08);
    },
    // Silence total (coup final), puis retour.
    silence(ms) {
      const t = ctx.currentTime; fxBus.gain.cancelScheduledValues(t); musicDuck.gain.cancelScheduledValues(t);
      fxBus.gain.setTargetAtTime(0, t, 0.02); musicDuck.gain.setTargetAtTime(0, t, 0.02);
      fxBus.gain.setTargetAtTime(1, t + ms / 1000, 0.01);
    },
    heartbeat() { this.play('heart'); },
    // Drone grave qui monte avec la phase ; drone(0) l’arrête (et coupe la musique).
    drone(phase) {
      const t = ctx.currentTime;
      if (!phase) {
        this.layers(0);
        if (droneNodes) { droneNodes.g.gain.setTargetAtTime(0, t, 0.2); const n = droneNodes; setTimeout(() => n.o.forEach(o => o.stop()), 1200); droneNodes = null; }
        return;
      }
      musicDuck.gain.setTargetAtTime(1, t, 0.05);
      if (!droneNodes) {
        const gn = ctx.createGain(), f = ctx.createBiquadFilter(); gn.gain.value = 0; f.type = 'lowpass'; f.frequency.value = 260;
        const o = [ctx.createOscillator(), ctx.createOscillator()]; o.forEach((x, i) => { x.type = 'sawtooth'; x.detune.value = i ? 7 : -7; x.connect(f); x.start(); });
        f.connect(gn); gn.connect(musicDuck); droneNodes = { g: gn, o };
        gn.gain.setTargetAtTime(0.2, t, 0.5);
      }
      root = 55 * semitones((phase - 1) * 3);
      droneNodes.o.forEach(o => o.frequency.setTargetAtTime(root, t, 0.4));
      this.layers(phase);
    },
    stop() { this.drone(0); clearInterval(timer); timer = 0; setTimeout(() => { try { master.disconnect(); } catch {} }, 1500); },
  };
}
