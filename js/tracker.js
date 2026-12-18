/*
 * tracker.js: turns a stream of raw pitch estimates (about 60 a second) into a
 * calm, readable tuner display.
 *
 *  - Gate: ignore frames that are too quiet or not periodic enough (noise, breath,
 *    the decaying tail of a note). The gate follows the room's noise floor.
 *  - A new note only appears once 3 estimates in a row agree, so a stray click or
 *    glitch that happens to look periodic never flashes up a note.
 *  - Median of the last 5 estimates: a single octave slip or glitch never shows.
 *  - The note name only changes once the pitch is clearly past the halfway point
 *    between two notes (hysteresis), so it does not flicker at ±50 cents.
 *  - The needle is smoothed with a short time constant, but jumps straight to a
 *    new note instead of sweeping across the dial.
 *  - When the sound stops, the last reading is held for a moment, then cleared.
 */

export function median(values) {
  const s = Array.from(values).sort((a, b) => a - b);
  const n = s.length;
  if (!n) return NaN;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

export class PitchTracker {
  constructor(options = {}) {
    this.a4 = options.a4 ?? 440;
    this.minClarity = options.minClarity ?? 0.8;
    this.gateDb = options.gateDb ?? -60;
    this.medianSize = options.medianSize ?? 5;
    this.minFrames = options.minFrames ?? 3;
    this.holdMs = options.holdMs ?? 900;
    this.smoothMs = options.smoothMs ?? 90;
    this.hysteresis = options.hysteresis ?? 0.12;
    this.reset();
  }

  reset() {
    this.history = [];
    this.lastAccepted = -Infinity;
    this.lastT = null;
    this.note = null;
    this.pitch = null;
    this.smooth = null;
    this.noiseDb = -80;
    this.state = 'idle';
    this.level = -Infinity;
    this.clarity = 0;
  }

  /** The level a pitched sound must reach to count. */
  get gate() {
    return Math.max(this.gateDb, Math.min(this.noiseDb + 9, -30));
  }

  /**
   * @param {{freq:number|null, clarity:number, db:number}|null} det  output of PitchDetector.detect
   * @param {number} t  time in milliseconds
   * @returns the display state (see snapshot())
   */
  update(det, t) {
    const dt = this.lastT == null ? 16 : Math.min(250, Math.max(0, t - this.lastT));
    this.lastT = t;
    this.level = det ? det.db : -Infinity;
    this.clarity = det ? det.clarity : 0;

    const ok = !!det && det.freq != null && det.clarity >= this.minClarity && det.db >= this.gate;

    if (!ok && det && Number.isFinite(det.db) && (det.freq == null || det.clarity < 0.5)) {
      // Clearly unpitched: learn the noise floor (falls fast, rises slowly).
      const k = det.db < this.noiseDb ? 0.25 : 0.01;
      this.noiseDb += (det.db - this.noiseDb) * k;
    }

    if (ok) {
      const p = 69 + 12 * Math.log2(det.freq / this.a4);
      if (t - this.lastAccepted > 150) this.history.length = 0; // after a gap, start fresh
      this.history.push(p);
      if (this.history.length > this.medianSize) this.history.shift();
      this.lastAccepted = t;

      if (this.note != null || (this.history.length >= this.minFrames && this.agrees())) {
        const med = median(this.history);
        this.pitch = med;
        if (this.note == null || Math.abs(med - this.note) > 0.5 + this.hysteresis) {
          const next = Math.round(med);
          if (next !== this.note) {
            this.note = next;
            this.smooth = med; // jump to the new note, don't sweep
          }
        }
        if (this.smooth == null || Math.abs(med - this.smooth) > 0.5) this.smooth = med;
        else this.smooth += (med - this.smooth) * (1 - Math.exp(-dt / this.smoothMs));
        this.state = 'active';
      }
    } else if (this.note != null) {
      if (t - this.lastAccepted <= this.holdMs) {
        this.state = 'held';
      } else {
        this.state = 'idle';
        this.note = this.pitch = this.smooth = null;
        this.history.length = 0;
      }
    } else {
      this.state = 'idle';
    }
    return this.snapshot();
  }

  /** Do the newest estimates agree (all within 0.35 semitone of their median)? */
  agrees() {
    const recent = this.history.slice(-this.minFrames);
    const m = median(recent);
    return recent.every((p) => Math.abs(p - m) <= 0.35);
  }

  snapshot() {
    const has = this.note != null;
    return {
      state: this.state, // 'active' (hearing a note), 'held' (just stopped), 'idle'
      note: this.note, // nearest note (MIDI number) with hysteresis
      pitch: this.smooth, // smoothed pitch, fractional MIDI number
      rawPitch: this.pitch, // median of the last few estimates
      cents: has ? (this.smooth - this.note) * 100 : null,
      freq: has ? this.a4 * 2 ** ((this.smooth - 69) / 12) : null,
      level: this.level,
      clarity: this.clarity,
      gate: this.gate,
    };
  }
}
