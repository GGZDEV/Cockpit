// CO-100 : sons du « Boss Eye » — synthèse Web Audio (bips 8 bits, drone), aucun fichier.
import { AUDIO } from './bossConfig.js';

// Son coupé par défaut le soir et la nuit (21 h – 8 h).
export const quietHours = (date = new Date(), { quietFrom = AUDIO.quietFrom, quietTo = AUDIO.quietTo } = {}) => date.getHours() >= quietFrom || date.getHours() < quietTo;

export function createSfx(ctx, dest, { muted = quietHours() } = {}) {
  if (!ctx) return { muted: true, setMuted() {}, play() {}, drone() {}, stop() {} };
  const master = ctx.createGain(); master.gain.value = muted ? 0 : AUDIO.volume; master.connect(dest || ctx.destination);
  const noise = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate);
  { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  let droneNodes = null, state = { muted };

  function blip(type, f0, f1, dur, vol = 0.5, when = 0) {
    const t = ctx.currentTime + when, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  function hiss(dur, vol = 0.5, freq = 1200) {
    const t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = 'lowpass'; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur);
  }
  const SOUNDS = {
    shoot: () => blip('square', 1400, 700, 0.05, 0.12),
    hit: () => blip('square', 520, 260, 0.07, 0.25),
    crit: () => { blip('square', 880, 440, 0.08, 0.3); blip('triangle', 1320, 990, 0.1, 0.2, 0.03); },
    ricochet: () => blip('triangle', 2200, 1600, 0.04, 0.12),
    absorb: () => blip('triangle', 180, 120, 0.06, 0.2),
    warn: () => { blip('square', 330, 330, 0.08, 0.18); blip('square', 330, 330, 0.08, 0.18, 0.14); },
    laser: () => { blip('sawtooth', 90, 60, 0.6, 0.35); hiss(0.6, 0.25, 3000); },
    hurt: () => { hiss(0.35, 0.7, 900); blip('square', 200, 50, 0.3, 0.3); },
    dash: () => { hiss(0.12, 0.35, 4000); blip('triangle', 300, 900, 0.1, 0.15); },
    missile: () => { blip('sawtooth', 160, 520, 0.25, 0.2); hiss(0.25, 0.2, 2500); },
    boom: () => { hiss(0.5, 0.9, 700); blip('square', 120, 35, 0.4, 0.35); },
    teleport: () => { blip('sine', 1800, 200, 0.22, 0.25); blip('square', 90, 900, 0.18, 0.12, 0.05); },
    kill: () => { blip('square', 660, 1320, 0.08, 0.25); blip('square', 990, 1980, 0.1, 0.2, 0.07); },
    crack: () => { hiss(0.6, 0.8, 1800); blip('sawtooth', 70, 40, 0.6, 0.35); },
    rage: () => { blip('sawtooth', 55, 110, 1.2, 0.35); hiss(0.9, 0.5, 600); },
    pickup: () => [0, 7, 12].forEach((n, i) => blip('triangle', 660 * 2 ** (n / 12), 660 * 2 ** (n / 12), 0.09, 0.22, i * 0.06)),
    shieldBreak: () => { blip('triangle', 1400, 300, 0.25, 0.3); hiss(0.25, 0.4, 5000); },
    ready: () => { blip('square', 990, 990, 0.05, 0.12); blip('square', 1320, 1320, 0.07, 0.12, 0.07); },
    graze: () => blip('sine', 2600, 3200, 0.03, 0.05),
    phase: () => [0, 3, 6, 9].forEach((n, i) => blip('sawtooth', 110 * 2 ** (n / 12), 110 * 2 ** (n / 12), 0.18, 0.2, i * 0.12)),
    start: () => [0, 0.12, 0.24, 0.36].forEach((w, i) => blip('square', 220 * 2 ** (i / 4), 220 * 2 ** (i / 4), 0.1, 0.2, w)),
    win: () => [0, 4, 7, 12, 16].forEach((n, i) => blip('square', 440 * 2 ** (n / 12), 440 * 2 ** (n / 12), 0.16, 0.22, i * 0.1)),
    lose: () => [12, 8, 5, 0].forEach((n, i) => blip('triangle', 220 * 2 ** (n / 12), 200 * 2 ** (n / 12), 0.25, 0.3, i * 0.18)),
  };
  return {
    get muted() { return state.muted; },
    setMuted(m) { state.muted = m; master.gain.setTargetAtTime(m ? 0 : AUDIO.volume, ctx.currentTime, 0.03); },
    play(name) { if (!state.muted) try { SOUNDS[name]?.(); } catch {} },
    // Drone grave qui monte avec la phase ; drone(0) l’arrête.
    drone(phase) {
      const t = ctx.currentTime;
      if (!phase) { if (droneNodes) { droneNodes.g.gain.setTargetAtTime(0, t, 0.2); const n = droneNodes; setTimeout(() => n.o.forEach(o => o.stop()), 1200); droneNodes = null; } return; }
      if (!droneNodes) {
        const g = ctx.createGain(), f = ctx.createBiquadFilter(); g.gain.value = 0; f.type = 'lowpass'; f.frequency.value = 260;
        const o = [ctx.createOscillator(), ctx.createOscillator()]; o.forEach((x, i) => { x.type = 'sawtooth'; x.detune.value = i ? 7 : -7; x.connect(f); x.start(); });
        f.connect(g); g.connect(master); droneNodes = { g, o };
        g.gain.setTargetAtTime(0.22, t, 0.5);
      }
      droneNodes.o.forEach(o => o.frequency.setTargetAtTime(55 * 2 ** ((phase - 1) * 3 / 12), t, 0.4));
    },
    stop() { this.drone(0); setTimeout(() => { try { master.disconnect(); } catch {} }, 1500); },
  };
}
