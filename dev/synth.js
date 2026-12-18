/*
 * synth.js: test signals whose pitch is known exactly, for the accuracy tests.
 *
 * Every tone is built by additive synthesis: a sum of harmonics k·f0 with
 * amplitudes from a "timbre" recipe and random phases. Harmonics stop at 45% of
 * the sample rate, like a real microphone's anti-alias filter.
 */

/** Small seeded random generator, so every test run is identical. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Magnitude of a vocal-tract style resonance (formant) at frequency f. */
function formant(f, center, bandwidth) {
  const c2 = center * center;
  return c2 / Math.sqrt((c2 - f * f) ** 2 + (bandwidth * f) ** 2);
}

const vowel = (formants) => (k, fk) => (1 / k) * formants.reduce((g, [c, b]) => g * formant(fk, c, b), 1);

/**
 * Harmonic amplitude recipes: (harmonic number k, its frequency in Hz) → amplitude.
 * The level is normalised afterwards, so only the shape matters.
 */
export const TIMBRES = {
  sine: (k) => (k === 1 ? 1 : 0),
  sawtooth: (k) => 1 / k,
  square: (k) => (k % 2 ? 1 / k : 0),
  triangle: (k) => (k % 2 ? 1 / (k * k) : 0),
  pulse: (k) => Math.abs(Math.sin(Math.PI * k * 0.2)) / k, // 20% duty cycle
  // plucked near the bridge: bright, with a few harmonics missing
  string: (k) => Math.abs(Math.sin((Math.PI * k) / 7)) / k ** 1.1,
  // brass-like: weak fundamental, strongest around the 4th harmonic
  brass: (k) => (k / 4) * Math.exp(1 - k / 4) * (k === 1 ? 0.5 : 1),
  // clarinet-like: odd harmonics strong, even ones nearly missing
  clarinet: (k) => (k % 2 ? 1 / k : 0.06 / k),
  // a low string heard through a phone mic: the mic cuts the bass (roll-off below ~150 Hz)
  phoneBass: (k, fk) => (Math.abs(Math.sin((Math.PI * k) / 5)) / k) * (1 / (1 + (150 / fk) ** 2)),
  // sung vowels: a buzzy source shaped by formants
  voiceAh: vowel([[730, 90], [1090, 110], [2440, 160]]),
  voiceEe: vowel([[300, 60], [2290, 140], [3010, 200]]),
};

/**
 * Additive tone.
 * @param {object} o
 * @param {number} o.sr        sample rate
 * @param {number} o.f0        fundamental in Hz
 * @param {number} o.n         number of samples
 * @param {string|Function} [o.timbre='sine']
 * @param {number} [o.db=-20]  RMS level of the tone in dBFS
 * @param {number} [o.seed=1]
 * @param {{rate:number, cents:number}} [o.vibrato]  sinusoidal pitch wobble
 * @param {number} [o.snr]     add white noise this many dB below the tone
 * @param {number} [o.dc=0]    DC offset
 * @param {number} [o.decay]   amplitude time constant in seconds (plucked notes)
 */
export function tone({ sr, f0, n, timbre = 'sine', db = -20, seed = 1, vibrato = null, snr = null, dc = 0, decay = null }) {
  const rand = mulberry32(seed);
  const shape = typeof timbre === 'function' ? timbre : TIMBRES[timbre];
  const maxF = Math.min(0.45 * sr, 20000);
  const top = vibrato ? f0 * 2 ** (vibrato.cents / 1200) : f0;
  const amps = [], cosP = [], sinP = [];
  for (let k = 1; k * top < maxF; k++) {
    const a = shape(k, k * f0);
    if (!a) continue;
    const ph = rand() * 2 * Math.PI;
    amps.push([k, a]);
    cosP.push(Math.cos(ph));
    sinP.push(Math.sin(ph));
  }
  const out = new Float64Array(n);
  const vPhase = rand() * 2 * Math.PI;
  let theta = rand() * 2 * Math.PI;
  for (let t = 0; t < n; t++) {
    const f = vibrato ? f0 * 2 ** ((vibrato.cents / 1200) * Math.sin((2 * Math.PI * vibrato.rate * t) / sr + vPhase)) : f0;
    // e^{ikθ} by repeated multiplication: much faster than calling sin() per harmonic
    const c1 = Math.cos(theta), s1 = Math.sin(theta);
    let cr = 1, ci = 0, kPrev = 0, v = 0;
    for (let h = 0; h < amps.length; h++) {
      const [k, a] = amps[h];
      while (kPrev < k) { const r = cr * c1 - ci * s1; ci = cr * s1 + ci * c1; cr = r; kPrev++; }
      v += a * (ci * cosP[h] + cr * sinP[h]); // sin(kθ + φ)
    }
    out[t] = v;
    theta += (2 * Math.PI * f) / sr;
    if (theta > 1e6) theta %= 2 * Math.PI;
  }
  if (decay) for (let t = 0; t < n; t++) out[t] *= Math.exp(-t / (decay * sr));
  scaleTo(out, db, decay ? Math.min(n, Math.round(0.05 * sr)) : n);
  if (snr != null) addNoise(out, rms(out, decay ? Math.min(n, Math.round(0.05 * sr)) : n) / 10 ** (snr / 20), rand);
  if (dc) for (let t = 0; t < n; t++) out[t] += dc;
  return out;
}

export function rms(x, n = x.length) {
  let s = 0;
  for (let i = 0; i < n; i++) s += x[i] * x[i];
  return Math.sqrt(s / n);
}

/** Scale so the RMS of the first `n` samples is `db` dBFS. */
export function scaleTo(x, db, n = x.length) {
  const r = rms(x, n);
  if (r > 0) {
    const g = 10 ** (db / 20) / r;
    for (let i = 0; i < x.length; i++) x[i] *= g;
  }
  return x;
}

export function addNoise(x, sigma, rand = mulberry32(99)) {
  for (let i = 0; i < x.length; i++) x[i] += sigma * gaussian(rand);
  return x;
}

/** Background noise: 'white', 'pink' (more bass, like a fan) or 'brown' (rumble). */
export function noise({ n, db = -30, color = 'white', seed = 7 }) {
  const rand = mulberry32(seed);
  const out = new Float64Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, brown = 0;
  for (let i = 0; i < n; i++) {
    const w = gaussian(rand);
    if (color === 'white') out[i] = w;
    else if (color === 'pink') {
      // Paul Kellet's pink-noise filter
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      brown = 0.995 * brown + w * 0.1;
      out[i] = brown;
    }
  }
  return scaleTo(out, db);
}

/** Join signals end to end. */
export function concat(...parts) {
  const out = new Float64Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Mix b into a (same length or shorter). */
export function mix(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) a[i] += b[i];
  return a;
}
