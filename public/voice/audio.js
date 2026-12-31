// CO-56 : audio de l’assistant — micro (PCM 16 bits) et lecture des réponses (PCM 16 bits, 24 kHz).
// Un seul AudioContext, créé lors du geste qui ouvre la vue (exigence iOS).

export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(text) {
  const s = atob(text), bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

// Message lisible pour un refus ou une absence de micro.
export function micError(error) {
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) return 'Le micro exige une connexion HTTPS : ouvrez Cockpit par son adresse sécurisée.';
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'Micro refusé. Autorisez-le dans les réglages du navigateur pour parler ; en attendant, vous pouvez écrire.';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'Aucun micro détecté sur cet appareil. Vous pouvez écrire.';
  if (error?.name === 'NotReadableError') return 'Le micro est déjà utilisé par une autre application.';
  return 'Micro indisponible : ' + (error?.message || 'erreur inconnue') + '.';
}

export function createAudio() {
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  const ctx = new Ctx();
  const out = ctx.createGain(), analyser = ctx.createAnalyser();
  analyser.fftSize = 512; out.connect(analyser); analyser.connect(ctx.destination);
  const samples = new Float32Array(analyser.fftSize), spectrum = new Uint8Array(analyser.frequencyBinCount);
  let micAnalyser = null;
  let next = 0, playing = new Set(), mic = null, micLevel = 0;

  return {
    resume: () => ctx.state === 'suspended' ? ctx.resume() : Promise.resolve(),
    async startMic(rate, onChunk) {
      if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('insecure'), { name: 'SecurityError' });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      try {
        await ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
        if (ctx.state === 'closed') throw new Error('vue refermée');
        const source = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, 'cockpit-mic', { processorOptions: { rate } });
        // Le nœud doit être relié à la sortie pour être cadencé ; gain nul pour ne rien entendre.
        const mute = ctx.createGain(); mute.gain.value = 0;
        source.connect(node); node.connect(mute); mute.connect(ctx.destination);
        // Analyseur du micro (sans sortie) pour le visualiseur de la vue vocale.
        micAnalyser = ctx.createAnalyser(); micAnalyser.fftSize = 512; micAnalyser.smoothingTimeConstant = 0.6; source.connect(micAnalyser);
        mic = { stream, node, source, mute, enabled: true };
        node.port.onmessage = ({ data }) => { micLevel = mic?.enabled ? data.level : 0; if (mic?.enabled) onChunk(data.pcm); };
      } catch (error) { for (const t of stream.getTracks()) t.stop(); throw error; } // CO-163 : vue refermée avant la réponse du micro : il ne reste pas allumé
    },
    setMic(enabled) { if (mic) { mic.enabled = enabled; for (const t of mic.stream.getAudioTracks()) t.enabled = enabled; } },
    hasMic: () => !!mic,
    // Morceau de réponse : PCM 16 bits little-endian.
    play(buffer, rate) {
      const pcm = new Int16Array(buffer), audio = ctx.createBuffer(1, pcm.length, rate), data = audio.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) data[i] = pcm[i] / 0x8000;
      const node = ctx.createBufferSource(); node.buffer = audio; node.connect(out);
      next = Math.max(next, ctx.currentTime + 0.03); node.start(next); next += audio.duration;
      playing.add(node);
      node.onended = () => playing.delete(node);
    },
    // Réponse audio encodée (WAV, MP3…) d’un service de synthèse vocale.
    async playEncoded(buffer) {
      const decoded = await ctx.decodeAudioData(buffer.slice(0));
      const node = ctx.createBufferSource(); node.buffer = decoded; node.connect(out);
      next = Math.max(next, ctx.currentTime + 0.03); node.start(next); next += decoded.duration;
      playing.add(node); node.onended = () => playing.delete(node);
    },
    // Interruption : on coupe immédiatement tout ce qui reste à dire.
    flush() { for (const node of playing) { node.onended = null; try { node.stop(); } catch {} } playing.clear(); next = 0; },
    speaking: () => playing.size > 0,
    levels() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0; for (const v of samples) sum += v * v;
      return { mic: micLevel, out: Math.sqrt(sum / samples.length) };
    },
    // Spectre en n bandes (0..1, échelle logarithmique ~80 Hz–8 kHz) de la voix de l’agent ou du micro.
    bands(n, which = 'out') {
      const a = which === 'mic' ? (mic?.enabled ? micAnalyser : null) : analyser;
      const out = new Float32Array(n); if (!a) return out;
      a.getByteFrequencyData(spectrum);
      const hz = ctx.sampleRate / a.fftSize, lo = 80, hi = 8000;
      for (let i = 0; i < n; i++) {
        const f0 = lo * (hi / lo) ** (i / n), f1 = lo * (hi / lo) ** ((i + 1) / n);
        const b0 = Math.max(1, Math.floor(f0 / hz)), b1 = Math.min(spectrum.length, Math.max(b0 + 1, Math.ceil(f1 / hz)));
        let m = 0; for (let b = b0; b < b1; b++) m = Math.max(m, spectrum[b]);
        out[i] = m / 255;
      }
      return out;
    },
    close() {
      this.flush();
      if (mic) { mic.node.port.onmessage = null; mic.source.disconnect(); micAnalyser = null; mic.node.disconnect(); for (const t of mic.stream.getTracks()) t.stop(); mic = null; }
      ctx.close().catch(() => {});
    },
  };
}
