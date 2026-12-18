/*
 * train.js: the rules of the ear-training game, kept apart from the screen so
 * they can be tested.
 *
 * Echo:     the app plays a note, you sing or play it back.
 * Interval: the app plays a starting note and names an interval ("a perfect 5th
 *           up"); you sing or play the note that interval away. It never plays
 *           the answer unless you ask for a hint.
 */
import { median } from './tracker.js';
import { parseNote } from './notes.js';

export const INTERVALS = [
  { id: 'm2', semis: 1, name: 'minor 2nd' },
  { id: 'M2', semis: 2, name: 'major 2nd' },
  { id: 'm3', semis: 3, name: 'minor 3rd' },
  { id: 'M3', semis: 4, name: 'major 3rd' },
  { id: 'P4', semis: 5, name: 'perfect 4th' },
  { id: 'TT', semis: 6, name: 'tritone' },
  { id: 'P5', semis: 7, name: 'perfect 5th' },
  { id: 'm6', semis: 8, name: 'minor 6th' },
  { id: 'M6', semis: 9, name: 'major 6th' },
  { id: 'm7', semis: 10, name: 'minor 7th' },
  { id: 'M7', semis: 11, name: 'major 7th' },
  { id: 'P8', semis: 12, name: 'octave' },
];

/** Note pools for the prompts. "Any octave counts" lets anyone answer any pool. */
export const RANGES = [
  { id: 'low', label: 'Low voice (bass, baritone)', low: parseNote('G2'), high: parseNote('C4') },
  { id: 'mid', label: 'Middle voice (tenor, alto)', low: parseNote('E3'), high: parseNote('G4') },
  { id: 'high', label: 'High voice (soprano, alto)', low: parseNote('C4'), high: parseNote('E5') },
  { id: 'wide', label: 'Instrument (E2 to C6)', low: parseNote('E2'), high: parseNote('C6') },
];

/** How close counts as a hit, in cents. */
export const TOLERANCES = [
  { id: 'easy', label: 'Easy: within 50¢ (the right note)', cents: 50 },
  { id: 'normal', label: 'Normal: within 25¢', cents: 25 },
  { id: 'hard', label: 'Hard: within 10¢', cents: 10 },
];

/**
 * Pick the next prompt.
 * @param {{mode:'echo'|'interval', range:{low:number,high:number}, intervals:string[], direction:'up'|'down'|'both'}} s
 * @param {() => number} rand  uniform [0, 1)
 * @param {{target:number}|null} prev  the previous round, so the same note isn't asked twice in a row
 */
export function makeRound(s, rand = Math.random, prev = null) {
  const { low, high } = s.range;
  const pick = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  if (s.mode === 'echo') {
    let target;
    for (let i = 0; i < 20; i++) {
      target = pick(low, high);
      if (!prev || target !== prev.target) break;
    }
    return { mode: 'echo', root: null, target, interval: null, direction: null };
  }
  const pool = INTERVALS.filter((iv) => s.intervals.includes(iv.id));
  const usable = pool.length ? pool : INTERVALS.filter((iv) => ['M3', 'P4', 'P5', 'P8'].includes(iv.id));
  for (let i = 0; i < 50; i++) {
    const iv = usable[Math.floor(rand() * usable.length)];
    const dir = s.direction === 'both' ? (rand() < 0.5 ? 'up' : 'down') : s.direction;
    const step = dir === 'up' ? iv.semis : -iv.semis;
    // the root and the answer must both lie in the range
    const lo = Math.max(low, low - step), hi = Math.min(high, high - step);
    if (lo > hi) continue;
    const root = pick(lo, hi);
    const target = root + step;
    if (prev && target === prev.target && i < 49) continue;
    return { mode: 'interval', root, target, interval: iv, direction: dir };
  }
  // The range is too narrow for every selected interval: fall back to echo.
  return makeRound({ ...s, mode: 'echo' }, rand, prev);
}

/**
 * Score a sung or played answer.
 * @param {number} answer  fractional MIDI number
 * @param {number} target  MIDI number
 * @param {{tolerance:number, anyOctave:boolean}} opts
 */
export function scoreAnswer(answer, target, { tolerance = 25, anyOctave = true } = {}) {
  let diff = answer - target;
  let octaves = 0;
  if (anyOctave) {
    octaves = Math.round(diff / 12);
    diff -= 12 * octaves;
  }
  const cents = diff * 100;
  const off = Math.abs(cents);
  const hit = off <= tolerance;
  let rating = 'miss';
  if (off <= Math.max(5, tolerance * 0.3)) rating = 'perfect';
  else if (off <= tolerance * 0.6) rating = 'great';
  else if (hit) rating = 'good';
  const points = { perfect: 100, great: 70, good: 40, miss: 0 }[rating];
  return { cents, hit, rating, points, octaves };
}

/**
 * Waits for the singer to settle on a note, then reports it.
 * Feed it the tracker's pitch every frame (null when there is no pitch).
 * The first moments of a note are skipped (singers often scoop up to it),
 * then it needs `stableMs` of pitch that neither wobbles nor drifts.
 */
export class AnswerCapture {
  constructor({ stableMs = 450, onsetMs = 120, maxWobble = 30, maxDrift = 20 } = {}) {
    Object.assign(this, { stableMs, onsetMs, maxWobble, maxDrift });
    this.reset();
  }

  reset() {
    this.seg = [];
    this.lastT = null;
  }

  /** @returns {{pitch:number, wobble:number, duration:number}|null} */
  push(pitch, t) {
    if (pitch == null || !Number.isFinite(pitch)) {
      if (this.lastT != null && t - this.lastT > 160) this.seg = [];
      return null;
    }
    this.lastT = t;
    if (this.seg.length) {
      const recent = median(this.seg.slice(-8).map((s) => s.p));
      if (Math.abs(pitch - recent) > 0.6) this.seg = []; // moved to another note
    }
    this.seg.push({ t, p: pitch });
    const start = this.seg[0].t;
    if (t - start < this.onsetMs + this.stableMs) return null;
    while (this.seg.length && this.seg[0].t < t - this.stableMs - this.onsetMs) this.seg.shift();
    const win = this.seg.filter((s) => s.t >= t - this.stableMs).map((s) => s.p);
    if (win.length < 6) return null;
    const med = median(win);
    const wobble = median(win.map((p) => Math.abs(p - med))) * 100;
    const half = win.length >> 1;
    const drift = Math.abs(median(win.slice(0, half)) - median(win.slice(half))) * 100;
    if (wobble <= this.maxWobble && drift <= this.maxDrift) {
      // A steady note: the median ignores the tail of a scoop. A vibrato (wide
      // spread): the median leans toward whichever side the window caught more
      // of, so use halfway between the 15th and 85th percentiles instead.
      const centre = wobble < 5 ? med : (quantile(win, 0.15) + quantile(win, 0.85)) / 2;
      return { pitch: centre, wobble, duration: t - start };
    }
    return null;
  }
}

function quantile(values, q) {
  const s = Array.from(values).sort((a, b) => a - b);
  const pos = (s.length - 1) * q, i = Math.floor(pos);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (pos - i) : s[i];
}
