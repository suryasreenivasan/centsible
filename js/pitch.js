/*
 * pitch.js: real-time pitch detection with the YIN algorithm.
 *
 * YIN (de Cheveigné & Kawahara, 2002) asks one question: "if I slide this sound
 * against a delayed copy of itself, at what delay do the two line up best?"
 * That delay is the period of the wave, and 1 / period is the pitch.
 *
 *   1. Clean up: remove any DC offset and gently low-pass the signal.
 *   2. Difference function  d(τ) = Σ (x[t] − x[t+τ])²  for every delay τ,
 *      computed with FFTs in O(N log N) instead of O(N²).
 *   3. Cumulative mean normalised difference  d'(τ) = d(τ) / mean(d(1..τ)),
 *      so the trivial match at τ = 0 no longer wins.
 *   4. Absolute threshold: take the FIRST dip of d' below the threshold, not the
 *      deepest. Every multiple of the period is also a dip, so "deepest" would
 *      often answer an octave too low. Within that first dip, take its lowest
 *      point (the classic "first local minimum" can stop on a ripple that noise
 *      makes in the flat-bottomed dip of a pure tone).
 *   5. Sub-sample refinement: the true period is rarely a whole number of samples.
 *      Fit a parabola (least squares) to the floor of the valley in d(τ). The fit
 *      is 3 points wide for sharp valleys and wider for flat, noisy ones. At
 *      1500 Hz a period is only 32 samples long: without this step the error
 *      would be up to 27 cents, with it it is under one.
 *
 * No DOM, no Web Audio: the app and the test harness feed it the same way.
 */

/** In-place iterative radix-2 complex FFT (forward transform, no scaling). */
export class FFT {
  constructor(n) {
    if (!Number.isInteger(Math.log2(n))) throw new Error('FFT size must be a power of two');
    this.n = n;
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
  }

  /** X[k] = Σ x[j]·e^(−2πijk/n), computed in place on separate real/imaginary arrays. */
  forward(re, im) {
    const n = this.n, rev = this.rev, cs = this.cos, sn = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = start + k, b = a + half;
          const tr = cs[w], ti = sn[w];
          const xr = re[b] * tr - im[b] * ti;
          const xi = re[b] * ti + im[b] * tr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

const nextPow2 = (n) => 2 ** Math.ceil(Math.log2(n));

export class PitchDetector {
  /**
   * @param {number} sampleRate  samples per second of the input
   * @param {object} [options]
   * @param {number} [options.minFreq=27.5]   lowest pitch to look for (A0)
   * @param {number} [options.maxFreq=4200]   highest pitch to look for (just above C8)
   * @param {number} [options.threshold=0.12] YIN absolute threshold (lower = stricter)
   * @param {number} [options.lowpassHz=5000] pre-filter cutoff, 0 to turn off
   * @param {'none'|'parabolic'|'fit'} [options.refine='fit']  sub-sample refinement:
   *        whole samples only, a 3-point parabola, or the adaptive least-squares fit
   * @param {'first'|'region'} [options.dip='region']  classic YIN "first local minimum"
   *        or the lowest point of the first region below the threshold
   * @param {number} [options.windowFactor=1]  integration window, in units of the longest period
   */
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate;
    this.minFreq = options.minFreq ?? 27.5;
    this.maxFreq = options.maxFreq ?? 4200;
    this.threshold = options.threshold ?? 0.12;
    this.lowpassHz = options.lowpassHz ?? 5000;
    this.refine = options.refine ?? 'fit';
    this.dip = options.dip ?? 'region';

    this.tauMin = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    this.tauMax = Math.ceil(sampleRate / this.minFreq);
    // integration window: at least one period of the lowest note
    this.W = Math.round(this.tauMax * (options.windowFactor ?? 1));
    this.R = Math.ceil(this.tauMax / 8) + 2; // extra lags for the valley fit
    this.maxLag = this.tauMax + this.R + 2;
    /** Number of most recent samples each call to detect() looks at. */
    this.length = this.W + this.maxLag;
    this.N = nextPow2(this.length);
    this.fft = new FFT(this.N);

    this.x = new Float64Array(this.length); // filtered, oldest first
    this.y = new Float64Array(this.length); // same, newest first
    this.re = new Float64Array(this.N);
    this.im = new Float64Array(this.N);
    this.pr = new Float64Array(this.N);
    this.pi = new Float64Array(this.N);
    this.energy = new Float64Array(this.length + 1);
    this.d = new Float64Array(this.maxLag + 1);
    this.cum = new Float64Array(this.maxLag + 1); // running sums of d, for d'
    /** d'(τ) from the last call, kept for the "how it works" view. */
    this.cmndf = new Float64Array(this.maxLag + 1);
    this.lastTau = 0;

    // RBJ biquad low-pass, Butterworth Q. Only used if the cutoff is well below Nyquist.
    this.useLowpass = this.lowpassHz > 0 && this.lowpassHz < sampleRate * 0.4;
    if (this.useLowpass) {
      const w0 = (2 * Math.PI * this.lowpassHz) / sampleRate;
      const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
      const c = Math.cos(w0), a0 = 1 + alpha;
      this.b0 = (1 - c) / 2 / a0;
      this.b1 = (1 - c) / a0;
      this.b2 = (1 - c) / 2 / a0;
      this.a1 = (-2 * c) / a0;
      this.a2 = (1 - alpha) / a0;
    }
  }

  /**
   * Estimate the pitch of the most recent `this.length` samples of `input`.
   * @param {Float32Array|Float64Array|number[]} input  at least `this.length` samples, oldest first
   * @returns {{freq: number|null, clarity: number, rms: number, db: number, peak: number}}
   *   freq is null when nothing periodic was found. clarity is 1 − d'(τ) at the chosen dip
   *   (1 = perfectly periodic). rms/db/peak describe the most recent window.
   */
  detect(input) {
    const L = this.length, W = this.W, maxLag = this.maxLag;
    if (input.length < L) throw new Error(`need at least ${L} samples, got ${input.length}`);
    const off = input.length - L;
    const { x, y, d, cmndf, energy } = this;

    // 1a. Remove DC.
    let mean = 0;
    for (let i = 0; i < L; i++) mean += input[off + i];
    mean /= L;

    // Level of the most recent window (before filtering, so it is the real level).
    let sum2 = 0, peak = 0;
    for (let i = L - W; i < L; i++) {
      const v = input[off + i] - mean;
      sum2 += v * v;
      const a = Math.abs(input[off + i]);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum2 / W);
    const db = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    const result = { freq: null, clarity: 0, rms, db, peak };
    if (rms < 1e-6) { this.lastTau = 0; return result; } // digital silence

    // 1b. Gentle low-pass (forward in time, so the start-up transient lands on the oldest samples).
    if (this.useLowpass) {
      const { b0, b1, b2, a1, a2 } = this;
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < L; i++) {
        const v = input[off + i] - mean;
        const out = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = out;
        x[i] = out;
      }
    } else {
      for (let i = 0; i < L; i++) x[i] = input[off + i] - mean;
    }
    // Newest first, so the reference window is the most recent W samples and the
    // delayed copy reaches back into the past.
    for (let i = 0; i < L; i++) y[i] = x[L - 1 - i];

    // 2. Difference function via FFT cross-correlation:
    //    d(τ) = Σ_{t<W} y[t]² + Σ_{t<W} y[t+τ]² − 2 Σ_{t<W} y[t]·y[t+τ]
    const N = this.N, re = this.re, im = this.im, pr = this.pr, pi = this.pi;
    re.fill(0); im.fill(0);
    for (let i = 0; i < W; i++) re[i] = y[i]; // a = reference window
    for (let i = 0; i < L; i++) im[i] = y[i]; // b = whole buffer
    this.fft.forward(re, im); // one complex FFT transforms both real signals
    for (let k = 0; k < N; k++) {
      const nk = (N - k) & (N - 1);
      const zr = re[k], zi = im[k], cr = re[nk], ci = -im[nk]; // cr + i·ci = conj(Z[N−k])
      const ar = (zr + cr) / 2, ai = (zi + ci) / 2; // A = FFT(a)
      const br = (zi - ci) / 2, bi = -(zr - cr) / 2; // B = FFT(b)
      // conj(A)·B, conjugated again so a forward FFT acts as the inverse
      pr[k] = ar * br + ai * bi;
      pi[k] = -(ar * bi - ai * br);
    }
    this.fft.forward(pr, pi); // pr[τ]·(1/N) = cross-correlation at lag τ

    energy[0] = 0;
    for (let i = 0; i < L; i++) energy[i + 1] = energy[i] + y[i] * y[i];
    const e0 = energy[W];
    for (let tau = 0; tau <= maxLag; tau++) {
      const v = e0 + (energy[tau + W] - energy[tau]) - (2 * pr[tau]) / N;
      d[tau] = v > 0 ? v : 0;
    }

    // 3. Cumulative mean normalised difference.
    const cum = this.cum;
    cmndf[0] = 1;
    cum[0] = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      cum[tau] = cum[tau - 1] + d[tau];
      cmndf[tau] = cum[tau] > 0 ? (d[tau] * tau) / cum[tau] : 1;
    }

    // 4. The first dip below the threshold.
    const { tauMin, tauMax, threshold } = this;
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmndf[t] < threshold) {
        if (this.dip === 'first') {
          while (t + 1 <= tauMax + 1 && cmndf[t + 1] < cmndf[t]) t++; // classic YIN
          tau = t;
        } else {
          let best = t; // lowest point of the whole region under the threshold
          while (t + 1 <= tauMax + 1 && cmndf[t + 1] < threshold) {
            t++;
            if (cmndf[t] < cmndf[best]) best = t;
          }
          tau = best;
        }
        break;
      }
    }
    if (tau < 0) {
      // Nothing under the threshold: use the deepest dip, reported with low clarity.
      let best = tauMin;
      for (let t = tauMin + 1; t <= tauMax; t++) if (cmndf[t] < cmndf[best]) best = t;
      tau = best;
    }
    // A dip sitting on the edge of the search range belongs to a pitch outside it.
    if (tau <= tauMin && cmndf[tau - 1] < cmndf[tau]) { this.lastTau = 0; return result; }
    if (tau > tauMax) { this.lastTau = 0; return result; }

    // 5. Sub-sample refinement on the raw difference function.
    let period = tau;
    if (this.refine === 'parabolic') period = tau + parabolaVertex(d[tau - 1], d[tau], d[tau + 1]);
    else if (this.refine === 'fit') period = this._fitValley(tau);

    this.lastTau = period;
    result.freq = this.sampleRate / period;
    result.clarity = Math.max(0, Math.min(1, 1 - cmndf[tau]));
    return result;
  }

  /**
   * Least-squares parabola through the floor of the valley around `tau`.
   * The width is where the valley has climbed 5% of the way from its floor to the
   * average level of d: a few samples for a sharp valley (bright, harmonic-rich
   * sounds), many for a broad one (a pure tone), so noise ripples average out.
   */
  _fitValley(tau) {
    const d = this.d;
    const floor = d[tau];
    const level = floor + 0.05 * (this.cum[tau] / tau - floor);
    const hMax = Math.max(1, Math.min(this.R, tau - 1, Math.floor(tau / 8)));
    let h = 1;
    while (h < hMax && d[tau - h - 1] < level && d[tau + h + 1] < level) h++;
    if (h === 1) return tau + parabolaVertex(d[tau - 1], floor, d[tau + 1]);
    // y = A + Bx + Cx² over x = −h..h (symmetric, so the odd sums vanish)
    let n = 0, sx2 = 0, sx4 = 0, sy = 0, sxy = 0, sx2y = 0;
    for (let x = -h; x <= h; x++) {
      const y = d[tau + x], x2 = x * x;
      n++; sx2 += x2; sx4 += x2 * x2; sy += y; sxy += x * y; sx2y += x2 * y;
    }
    const B = sxy / sx2;
    const C = (n * sx2y - sx2 * sy) / (n * sx4 - sx2 * sx2);
    if (!(C > 0)) return tau + parabolaVertex(d[tau - 1], floor, d[tau + 1]);
    const shift = -B / (2 * C);
    return tau + Math.max(-h, Math.min(h, shift));
  }
}

/** Offset (−1..1) of the vertex of the parabola through (−1, a), (0, b), (1, c). */
function parabolaVertex(a, b, c) {
  const den = a - 2 * b + c;
  const shift = den > 0 ? (0.5 * (a - c)) / den : 0;
  return Math.abs(shift) <= 1 ? shift : 0;
}
