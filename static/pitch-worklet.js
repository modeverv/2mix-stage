// Real-time pitch shifter (key change without tempo change) as an AudioWorklet.
// Phase-vocoder pitch shifting (bin remapping with phase propagation), FFT 2048, 4x overlap.
// Parameter "semitones" (−12…+12). At 0 the signal passes through with the same latency,
// so switching keys never jumps in time.
const N = 2048, OSAMP = 4, HOP = N / OSAMP, HALF = N / 2;

function makeFFT(n) {
  const levels = Math.log2(n) | 0, rev = new Uint32Array(n), cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1); rev[i] = r; }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  // in-place radix-2; sign = -1 forward, +1 inverse (unscaled)
  return (re, im, sign) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = cos[k], s = sign * sin[k];
          const xr = re[i + j + half], xi = im[i + j + half];
          const tr = xr * c - xi * s, ti = xr * s + xi * c;
          re[i + j + half] = re[i + j] - tr; im[i + j + half] = im[i + j] - ti;
          re[i + j] += tr; im[i + j] += ti;
        }
      }
    }
  };
}

class Channel {
  constructor() {
    this.inFifo = new Float32Array(N); this.outFifo = new Float32Array(N);
    this.acc = new Float32Array(2 * N);
    this.lastPhase = new Float32Array(HALF + 1); this.sumPhase = new Float32Array(HALF + 1);
    this.re = new Float32Array(N); this.im = new Float32Array(N);
    this.anaMag = new Float32Array(HALF + 1); this.anaFreq = new Float32Array(HALF + 1);
    this.synMag = new Float32Array(HALF + 1); this.synFreq = new Float32Array(HALF + 1);
    this.rover = N - HOP;
  }
}

class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: "semitones", defaultValue: 0, minValue: -12, maxValue: 12, automationRate: "k-rate" }]; }
  constructor() {
    super();
    this.fft = makeFFT(N);
    this.win = new Float32Array(N);
    for (let k = 0; k < N; k++) this.win[k] = -0.5 * Math.cos((2 * Math.PI * k) / N) + 0.5;
    this.ch = [];
    this.expct = (2 * Math.PI * HOP) / N;
  }

  frame(c, ratio) {
    const { re, im, win } = { re: c.re, im: c.im, win: this.win };
    for (let k = 0; k < N; k++) { re[k] = c.inFifo[k] * win[k]; im[k] = 0; }
    this.fft(re, im, -1);
    const freqPerBin = sampleRate / N, expct = this.expct;
    // analysis
    for (let k = 0; k <= HALF; k++) {
      const mag = 2 * Math.hypot(re[k], im[k]), phase = Math.atan2(im[k], re[k]);
      let tmp = phase - c.lastPhase[k]; c.lastPhase[k] = phase;
      tmp -= k * expct;
      let qpd = (tmp / Math.PI) | 0;
      qpd += qpd >= 0 ? (qpd & 1) : -(qpd & 1);
      tmp -= Math.PI * qpd;
      tmp = (OSAMP * tmp) / (2 * Math.PI);
      c.anaMag[k] = mag; c.anaFreq[k] = k * freqPerBin + tmp * freqPerBin;
    }
    // pitch shift: move bins
    c.synMag.fill(0); c.synFreq.fill(0);
    for (let k = 0; k <= HALF; k++) {
      const idx = Math.round(k * ratio);
      if (idx <= HALF) { c.synMag[idx] += c.anaMag[k]; c.synFreq[idx] = c.anaFreq[k] * ratio; }
    }
    // synthesis
    for (let k = 0; k <= HALF; k++) {
      let tmp = c.synFreq[k] - k * freqPerBin;
      tmp /= freqPerBin; tmp = (2 * Math.PI * tmp) / OSAMP; tmp += k * expct;
      c.sumPhase[k] += tmp;
      const ph = c.sumPhase[k], mag = c.synMag[k];
      re[k] = mag * Math.cos(ph); im[k] = mag * Math.sin(ph);
    }
    for (let k = HALF + 1; k < N; k++) { re[k] = 0; im[k] = 0; }
    this.fft(re, im, 1);
    const scale = 2 / (HALF * OSAMP);
    for (let k = 0; k < N; k++) c.acc[k] += (win[k] * re[k] * scale);
  }

  process(inputs, outputs, params) {
    const input = inputs[0], output = outputs[0];
    if (!input || !input.length) return true;
    const semis = params.semitones[0];
    const ratio = Math.pow(2, semis / 12);
    const shifting = Math.abs(semis) > 0.001;
    for (let chn = 0; chn < output.length; chn++) {
      const inp = input[chn] || input[0], out = output[chn];
      const c = this.ch[chn] || (this.ch[chn] = new Channel());
      for (let i = 0; i < inp.length; i++) {
        c.inFifo[c.rover] = inp[i];
        // latency compensation: output lags input by N - HOP samples in both modes
        out[i] = shifting ? c.outFifo[c.rover - (N - HOP)] : c.inFifo[c.rover - (N - HOP)];
        c.rover++;
        if (c.rover >= N) {
          c.rover = N - HOP;
          if (shifting) this.frame(c, ratio); else c.acc.fill(0, 0, N);
          for (let k = 0; k < HOP; k++) c.outFifo[k] = c.acc[k];
          c.acc.copyWithin(0, HOP, HOP + N); c.acc.fill(0, N, N + HOP);
          c.inFifo.copyWithin(0, HOP, N);
        }
      }
    }
    return true;
  }
}

registerProcessor("pitch-shifter", PitchShifter);
