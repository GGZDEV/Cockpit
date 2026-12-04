// CO-56 : capture micro → PCM 16 bits mono au débit demandé (16 kHz pour Gemini), par paquets d’environ 40 ms.
class MicCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.rate = options.processorOptions?.rate || 16000;
    this.step = sampleRate / this.rate; this.pos = 0;
    this.size = Math.round(this.rate * 0.04); this.out = new Int16Array(this.size); this.n = 0; this.energy = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    // Rééchantillonnage linéaire, suffisant pour la voix.
    while (this.pos < input.length - 1) {
      const i = Math.floor(this.pos), f = this.pos - i, v = input[i] * (1 - f) + input[i + 1] * f;
      this.energy += v * v;
      this.out[this.n++] = Math.max(-1, Math.min(1, v)) * 0x7fff;
      if (this.n === this.size) {
        // Le tampon est transféré (détaché) : le suivant reprend la taille mémorisée, pas this.out.length (devenu 0).
        this.port.postMessage({ pcm: this.out.buffer, level: Math.sqrt(this.energy / this.n) }, [this.out.buffer]);
        this.out = new Int16Array(this.size); this.n = 0; this.energy = 0;
      }
      this.pos += this.step;
    }
    this.pos -= input.length;
    return true;
  }
}
registerProcessor('cockpit-mic', MicCapture);
