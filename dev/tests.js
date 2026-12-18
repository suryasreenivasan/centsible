/*
 * tests.js: feeds synthetic signals through the SAME detector, tracker and game
 * rules the app uses, and checks the answers. No microphone needed.
 *
 * Strict suites must pass. Info suites measure harder conditions and are shown
 * for reference.
 */
import { PitchDetector } from '../js/pitch.js';
import { PitchTracker } from '../js/tracker.js';
import { scoreAnswer, makeRound, AnswerCapture, RANGES, INTERVALS } from '../js/train.js';
import { suggestVoiceType, parseNote, nearestString, INSTRUMENTS } from '../js/notes.js';
import { tone, noise, concat, mulberry32, gaussian, TIMBRES } from './synth.js';

export const TOLERANCE_CENTS = 5;
const MIN_CLARITY = new PitchTracker().minClarity; // what the app needs to show a note
const cents = (f, ref) => 1200 * Math.log2(f / ref);
const logSweep = (lo, hi, n) => Array.from({ length: n }, (_, i) => lo * (hi / lo) ** (i / (n - 1)));
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : String(v));
const midiFreq = (m, a4 = 440) => a4 * 2 ** ((m - 69) / 12);

/** Run one detection per frequency and collect errors. */
function sweep({ sr, timbres, freqs, snr = null, seed = 1, det = null, dc = 0, levels = [-40, -6] }) {
  det = det || new PitchDetector(sr);
  const rand = mulberry32(seed);
  const rows = [];
  for (const timbre of timbres) {
    freqs.forEach((f0, i) => {
      const db = levels[0] + rand() * (levels[1] - levels[0]);
      const x = tone({ sr, f0, n: det.length + Math.floor(rand() * 300), timbre, db, seed: seed * 1000 + i, snr, dc });
      const r = det.detect(x);
      const err = r.freq ? cents(r.freq, f0) : NaN;
      rows.push({ sr, timbre, f0, freq: r.freq, err, clarity: r.clarity, ok: r.freq != null && r.clarity >= MIN_CLARITY && Math.abs(err) <= TOLERANCE_CENTS });
    });
  }
  return rows;
}

function summarise(rows, tol = TOLERANCE_CENTS) {
  const errs = rows.filter((r) => Number.isFinite(r.err)).map((r) => Math.abs(r.err));
  const failures = rows.filter((r) => !(r.freq != null && r.clarity >= MIN_CLARITY && Math.abs(r.err) <= tol));
  const octave = rows.filter((r) => Number.isFinite(r.err) && Math.abs(r.err) > 600).length;
  return {
    cases: rows.length,
    failures,
    maxErr: errs.length ? Math.max(...errs) : NaN,
    meanErr: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : NaN,
    octave,
    missed: rows.filter((r) => r.freq == null || r.clarity < MIN_CLARITY).length,
  };
}

function byTimbre(rows) {
  const out = {};
  for (const r of rows) (out[r.timbre] ||= []).push(r);
  return Object.entries(out).map(([t, rs]) => {
    const s = summarise(rs);
    return `${t}: max ${fmt(s.maxErr)}¢, mean ${fmt(s.meanErr)}¢${s.failures.length ? `, ${s.failures.length} failed` : ''}`;
  });
}

function failureLines(fails, limit = 8) {
  return fails.slice(0, limit).map((r) => `FAIL ${r.timbre} @ ${fmt(r.f0, 2)} Hz (${r.sr} Hz): got ${r.freq ? fmt(r.freq, 2) + ' Hz, ' + fmt(r.err) + '¢' : 'nothing'}, clarity ${fmt(r.clarity)}`);
}

/** Slide a window along a signal, ~60 frames a second, like the app does. */
function stream(signal, sr, det, tracker, hopMs = 1000 / 60) {
  const hop = Math.round((sr * hopMs) / 1000);
  const frames = [];
  for (let end = det.length; end <= signal.length; end += hop) {
    const r = det.detect(signal.subarray(end - det.length, end));
    const t = (end / sr) * 1000;
    frames.push({ t, r, s: tracker.update(r, t) });
  }
  return frames;
}

const std = (a) => {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
};

function check(list, cond, okText, failText) {
  list.push({ ok: !!cond, text: cond ? okText : failText });
  return !!cond;
}

// ---------------------------------------------------------------- suites

const STRICT_TIMBRES = Object.keys(TIMBRES);
const RANGE = [40, 1500];

function suiteAccuracy() {
  const rows = [];
  for (const sr of [44100, 48000]) rows.push(...sweep({ sr, timbres: STRICT_TIMBRES, freqs: logSweep(...RANGE, 64), seed: sr }));
  rows.push(...sweep({ sr: 96000, timbres: ['sine', 'sawtooth', 'string', 'voiceAh'], freqs: logSweep(...RANGE, 24), seed: 96 }));
  const s = summarise(rows);
  return {
    name: `Accuracy, ${RANGE[0]}–${RANGE[1]} Hz, clean tones`,
    strict: true,
    pass: s.failures.length === 0,
    summary: `${s.cases} tones, ${STRICT_TIMBRES.length} timbres, 44.1/48/96 kHz: max error ${fmt(s.maxErr)}¢, mean ${fmt(s.meanErr, 3)}¢, octave errors ${s.octave}, missed ${s.missed}`,
    details: [...byTimbre(rows), ...failureLines(s.failures)],
    rows,
  };
}

function suiteNoise20() {
  const rows = [];
  for (const sr of [44100, 48000]) {
    rows.push(...sweep({ sr, timbres: ['sine', 'sawtooth', 'string', 'voiceAh', 'voiceEe', 'phoneBass'], freqs: logSweep(...RANGE, 40), snr: 20, seed: sr + 20 }));
  }
  const s = summarise(rows);
  return {
    name: 'Accuracy with background noise (20 dB SNR)',
    strict: true,
    pass: s.failures.length === 0,
    summary: `${s.cases} tones: max error ${fmt(s.maxErr)}¢, mean ${fmt(s.meanErr, 3)}¢, octave errors ${s.octave}, missed ${s.missed}`,
    details: [...byTimbre(rows), ...failureLines(s.failures)],
    rows,
  };
}

function suiteLevelsDc() {
  const rows = [];
  rows.push(...sweep({ sr: 48000, timbres: ['sine', 'sawtooth'], freqs: logSweep(...RANGE, 16), seed: 5, levels: [-60, -55] }));
  rows.push(...sweep({ sr: 48000, timbres: ['sine', 'string'], freqs: logSweep(...RANGE, 16), seed: 6, dc: 0.25, levels: [-30, -20] }));
  rows.push(...sweep({ sr: 48000, timbres: ['sawtooth', 'square'], freqs: logSweep(...RANGE, 16), seed: 8, levels: [-3, -1] }));
  const s = summarise(rows);
  return {
    name: 'Very quiet (−60 dBFS), very loud (−1 dBFS) and DC offset',
    strict: true,
    pass: s.failures.length === 0,
    summary: `${s.cases} tones: max error ${fmt(s.maxErr)}¢, missed ${s.missed}`,
    details: failureLines(s.failures),
    rows,
  };
}

function suiteSilenceNoise() {
  const out = [];
  const sr = 48000;
  const det = new PitchDetector(sr);
  check(out, det.detect(new Float64Array(det.length)).freq === null, 'Digital silence: no pitch', 'Digital silence produced a pitch');

  for (const color of ['white', 'pink', 'brown']) {
    for (const db of [-50, -30, -12]) {
      const tracker = new PitchTracker();
      const frames = stream(noise({ n: sr * 4, db, color, seed: 3 + db }), sr, det, tracker);
      const shown = frames.filter((f) => f.s.state !== 'idle').length;
      const pitchy = frames.filter((f) => f.r.freq && f.r.clarity >= MIN_CLARITY).length;
      check(out, shown === 0, `${color} noise at ${db} dBFS: no note shown in ${frames.length} frames (detector alone: ${pitchy} pitch-like frames)`, `${color} noise at ${db} dBFS: a note was shown in ${shown} of ${frames.length} frames`);
    }
  }
  {
    const tracker = new PitchTracker();
    const frames = stream(tone({ sr, f0: 220, n: sr * 2, timbre: 'sawtooth', db: -75 }), sr, det, tracker);
    const shown = frames.filter((f) => f.s.state !== 'idle').length;
    check(out, shown === 0, 'A faint tone at −75 dBFS (below the gate): ignored', `Faint −75 dBFS tone was shown in ${shown} frames`);
  }
  {
    // hum from mains power plus a little hiss, quiet: should not show a note
    const tracker = new PitchTracker();
    const hum = tone({ sr, f0: 60, n: sr * 3, timbre: (k) => (k <= 5 ? 1 / k : 0), db: -68, snr: 6 });
    const shown = stream(hum, sr, det, tracker).filter((f) => f.s.state !== 'idle').length;
    check(out, shown === 0, 'Quiet 60 Hz mains hum (−68 dBFS): ignored', `Mains hum was shown in ${shown} frames`);
  }
  return { name: 'Silence and noise', strict: true, pass: out.every((c) => c.ok), summary: `${out.filter((c) => c.ok).length}/${out.length} checks passed`, details: out.map((c) => (c.ok ? '' : 'FAIL ') + c.text) };
}

function suiteTracker() {
  const out = [];
  const sr = 48000;
  const det = new PitchDetector(sr);

  { // steady tone, 13 cents sharp, with noise
    const f0 = 440 * 2 ** (13 / 1200);
    const frames = stream(tone({ sr, f0, n: sr * 2, timbre: 'sawtooth', db: -24, snr: 25 }), sr, det, new PitchTracker());
    const first = frames.find((f) => f.s.state === 'active' && f.s.note === 69 && Math.abs(f.s.cents - 13) < 3);
    const late = frames.filter((f) => f.t >= 500);
    const wrong = late.filter((f) => f.s.state !== 'active' || f.s.note !== 69).length;
    const cs = late.map((f) => f.s.cents);
    const meanC = cs.reduce((a, b) => a + b, 0) / cs.length;
    check(out, first && first.t - frames[0].t <= 120, `Steady A4 +13¢ settles in ${first ? fmt(first.t - frames[0].t, 0) : '?'} ms of signal`, `Steady tone too slow to settle (${first ? fmt(first.t - frames[0].t, 0) : 'never'} ms)`);
    check(out, wrong === 0 && Math.abs(meanC - 13) < 1 && std(cs) < 0.5, `…reads ${fmt(meanC)}¢ with needle jitter ±${fmt(std(cs))}¢ (std)`, `Steady tone: ${wrong} wrong frames, mean ${fmt(meanC)}¢, jitter ${fmt(std(cs))}¢`);
  }
  { // note change A3 → E4
    const a = tone({ sr, f0: 220 * 2 ** (-12 / 1200), n: sr, timbre: 'string', db: -18, seed: 2 });
    const b = tone({ sr, f0: 329.628 * 2 ** (7 / 1200), n: sr, timbre: 'string', db: -18, seed: 3 });
    const frames = stream(concat(a, b), sr, det, new PitchTracker());
    const wrong = frames.filter((f) => f.s.state !== 'idle' && f.s.note !== 57 && f.s.note !== 64).length;
    const sw = frames.find((f) => f.t >= 1000 && f.s.note === 64);
    const back = frames.filter((f) => sw && f.t > sw.t && f.s.note !== 64).length;
    check(out, wrong === 0 && back === 0, 'Note change A3 → E4: no wrong or flickering notes in between', `Note change: ${wrong} wrong-note frames, ${back} flickers back`);
    check(out, sw && sw.t - 1000 <= 200, `…display switches ${sw ? fmt(sw.t - 1000, 0) : '?'} ms after the new note starts`, `Note change too slow (${sw ? fmt(sw.t - 1000, 0) : 'never'} ms)`);
  }
  { // vibrato voice
    const frames = stream(tone({ sr, f0: midiFreq(67), n: sr * 3, timbre: 'voiceAh', db: -20, vibrato: { rate: 5.5, cents: 35 }, snr: 30 }), sr, det, new PitchTracker());
    const late = frames.filter((f) => f.t >= 300);
    const wrong = late.filter((f) => f.s.note !== 67).length;
    const meanC = late.reduce((s, f) => s + f.s.cents, 0) / late.length;
    check(out, wrong === 0 && Math.abs(meanC) < 5, `Sung G4 with ±35¢ vibrato: note stays G4, average ${fmt(meanC)}¢`, `Vibrato: ${wrong} frames off G4, mean ${fmt(meanC)}¢`);
  }
  { // plucked low E that fades into the noise
    const sig = tone({ sr, f0: 82.407, n: sr * 6, timbre: 'string', db: -10, decay: 0.7, seed: 4 });
    const bg = noise({ n: sig.length, db: -80, seed: 11 });
    for (let i = 0; i < sig.length; i++) sig[i] += bg[i];
    const frames = stream(sig, sr, det, new PitchTracker());
    const wrong = frames.filter((f) => f.s.state !== 'idle' && f.s.note !== 40).length;
    const active = frames.filter((f) => f.s.state === 'active').length;
    const last = frames[frames.length - 1].s.state;
    check(out, wrong === 0 && active > 60 && last === 'idle', `Plucked E2 fading out: only E2 shown (${active} frames), then cleared`, `Pluck: ${wrong} wrong-note frames, ${active} active, ends ${last}`);
  }
  { // glitches that look periodic but jump around (a different pitch every frame) must not start a note
    const rnd = mulberry32(21);
    const tr = new PitchTracker();
    let shown = 0;
    for (let i = 0; i < 120; i++) {
      const s = tr.update({ freq: 80 * 2 ** (rnd() * 3.6), clarity: 0.85 + 0.1 * rnd(), db: -30, rms: 0.03 }, i * 16.7);
      if (s.state !== 'idle') shown++;
    }
    check(out, shown === 0, 'Pitch-like glitches that jump around (2 s, new pitch every frame): no note shown', `Jumping glitches showed a note in ${shown} frames`);
  }
  { // hold then clear
    const tr = new PitchTracker();
    const frames = stream(concat(tone({ sr, f0: 196, n: sr, timbre: 'triangle', db: -20 }), new Float64Array(sr * 2)), sr, det, tr);
    const held = frames.filter((f) => f.t > 1000 + 120 && f.t < 1000 + tr.holdMs - 50);
    const later = frames.filter((f) => f.t > 1000 + 80 + tr.holdMs + 100);
    check(out, held.every((f) => f.s.state === 'held' && f.s.note === 55) && later.every((f) => f.s.state === 'idle'), `After the sound stops: reading held ${tr.holdMs} ms, then cleared`, 'Hold/clear timing wrong');
  }
  { // A4 = 442
    const frames = stream(tone({ sr, f0: 442, n: sr, timbre: 'sawtooth', db: -20 }), sr, det, new PitchTracker({ a4: 442 }));
    const late = frames.filter((f) => f.t > 400);
    const ok = late.every((f) => f.s.note === 69 && Math.abs(f.s.cents) < 1);
    check(out, ok, 'Reference A4 = 442 Hz: a 442 Hz tone reads A4 ±0¢', 'A4 = 442 reference not applied');
  }
  { // string mode picks the right string, even when it is far off
    const std6 = INSTRUMENTS.find((i) => i.id === 'guitar').tunings[0].notes;
    const a = nearestString(parseNote('A2') - 0.4, std6), b = nearestString(parseNote('G3') + 0.3, std6);
    check(out, a.index === 1 && Math.round(a.cents) === -40 && b.index === 3 && Math.round(b.cents) === 30, 'Guitar mode: picks the nearest string and its offset (A −40¢, G +30¢)', 'nearestString is wrong');
  }
  return { name: 'Tuner display: steady, calm and responsive', strict: true, pass: out.every((c) => c.ok), summary: `${out.filter((c) => c.ok).length}/${out.length} checks passed`, details: out.map((c) => (c.ok ? '' : 'FAIL ') + c.text) };
}

function suiteGame() {
  const out = [];
  // scoring
  const s1 = scoreAnswer(60.05, 60, { tolerance: 25 });
  const s2 = scoreAnswer(48.1, 60, { tolerance: 25, anyOctave: true });
  const s3 = scoreAnswer(48.1, 60, { tolerance: 25, anyOctave: false });
  const s4 = scoreAnswer(61, 60, { tolerance: 50 });
  const s5 = scoreAnswer(59.8, 60, { tolerance: 25 });
  check(out, s1.hit && s1.rating === 'perfect' && Math.round(s1.cents) === 5, 'Score: +5¢ is a perfect hit', `Score +5¢ wrong: ${JSON.stringify(s1)}`);
  check(out, s2.hit && Math.round(s2.cents) === 10 && s2.octaves === -1, 'Score: an octave lower counts when "any octave" is on', `Any octave wrong: ${JSON.stringify(s2)}`);
  check(out, !s3.hit && Math.round(s3.cents) === -1190, '…and does not count when it is off', `Strict octave wrong: ${JSON.stringify(s3)}`);
  check(out, !s4.hit && s4.rating === 'miss', 'Score: a semitone off misses, even on Easy', `Semitone wrong: ${JSON.stringify(s4)}`);
  check(out, s5.hit && s5.rating === 'good' && Math.round(s5.cents) === -20, 'Score: −20¢ on Normal is a "good" hit', `−20¢ wrong: ${JSON.stringify(s5)}`);

  // prompts stay in range and match the chosen intervals
  const rand = mulberry32(42);
  let bad = 0, repeats = 0, n = 0;
  for (const range of RANGES) {
    for (const direction of ['up', 'down', 'both']) {
      for (const set of [['P5'], ['m3', 'M3'], INTERVALS.map((i) => i.id)]) {
        let prev = null;
        for (let i = 0; i < 200; i++) {
          const r = makeRound({ mode: 'interval', range, intervals: set, direction }, rand, prev);
          n++;
          const step = r.target - r.root;
          if (r.target < range.low || r.target > range.high || r.root < range.low || r.root > range.high) bad++;
          if (!set.includes(r.interval.id) || Math.abs(step) !== r.interval.semis) bad++;
          if (direction !== 'both' && (direction === 'up') !== step > 0) bad++;
          if (prev && prev.target === r.target) repeats++;
          prev = r;
        }
      }
    }
    let prev = null;
    for (let i = 0; i < 200; i++) {
      const r = makeRound({ mode: 'echo', range }, rand, prev);
      n++;
      if (r.target < range.low || r.target > range.high) bad++;
      if (prev && prev.target === r.target) repeats++;
      prev = r;
    }
  }
  check(out, bad === 0 && repeats === 0, `Prompts: ${n} rounds, all in range, right interval and direction, no immediate repeats`, `Prompts: ${bad} bad rounds, ${repeats} repeats`);

  // answer capture
  const run = (fn, ms = 4000) => {
    const cap = new AnswerCapture();
    for (let t = 0; t <= ms; t += 1000 / 60) {
      const got = cap.push(fn(t), t);
      if (got) return { ...got, t };
    }
    return null;
  };
  const g = mulberry32(5);
  const steady = run(() => 60.07 + 0.03 * gaussian(g));
  check(out, steady && Math.abs(steady.pitch - 60.07) < 0.02 && steady.t < 800, `Answer: a steady note is captured after ${steady ? fmt(steady.t, 0) : '?'} ms (${steady ? fmt((steady.pitch - 60) * 100, 1) : '?'}¢ vs 7¢ sung)`, `Steady capture wrong: ${JSON.stringify(steady)}`);
  const slide = run((t) => (t < 1000 ? 58 + (2 * t) / 1000 : 60) + 0.02 * gaussian(g));
  check(out, slide && slide.t >= 1000 && Math.abs(slide.pitch - 60) < 0.05, 'Answer: a scoop up into the note is not captured until it settles', `Slide capture wrong: ${JSON.stringify(slide)}`);
  const vib = run((t) => 62 + 0.3 * Math.sin((2 * Math.PI * 5.5 * t) / 1000));
  check(out, vib && Math.abs(vib.pitch - 62) < 0.05, `Answer: vibrato ±30¢ is captured at its centre (${vib ? fmt((vib.pitch - 62) * 100, 1) : '?'}¢)`, `Vibrato capture wrong: ${JSON.stringify(vib)}`);
  const gappy = run(() => (g() < 0.3 ? null : 55.1 + 0.02 * gaussian(g)));
  check(out, gappy && Math.abs(gappy.pitch - 55.1) < 0.03, 'Answer: still works when 30% of frames have no pitch', `Gappy capture wrong: ${JSON.stringify(gappy)}`);
  let walk = 60;
  const wander = run(() => (walk += 0.08 * gaussian(g)));
  check(out, !wander || wander.wobble <= 30, 'Answer: a wandering pitch is only captured if it holds still', `Wandering capture wrong: ${JSON.stringify(wander)}`);

  // end to end: a sung answer 18 cents sharp goes through detector + tracker + capture + score
  {
    const sr = 44100, det = new PitchDetector(sr), tr = new PitchTracker(), cap = new AnswerCapture();
    const target = parseNote('G3');
    const sig = tone({ sr, f0: midiFreq(target + 0.18), n: sr * 2, timbre: 'voiceEe', db: -26, snr: 25, vibrato: { rate: 5, cents: 15 } });
    let got = null;
    for (const f of stream(sig, sr, det, tr)) {
      got = cap.push(f.s.state === 'active' ? f.s.rawPitch : null, f.t);
      if (got) break;
    }
    const sc = got && scoreAnswer(got.pitch, target, { tolerance: 25 });
    check(out, sc && sc.hit && Math.abs(sc.cents - 18) < 3, `End to end: a sung G3 +18¢ scores ${sc ? fmt(sc.cents, 1) : '?'}¢, ${sc ? sc.rating : '?'}`, `End to end failed: ${JSON.stringify(sc)}`);
  }
  // voice type
  const vt = suggestVoiceType(parseNote('A2'), parseNote('E4'));
  const vt2 = suggestVoiceType(parseNote('C4'), parseNote('G5'));
  check(out, vt && vt.id === 'baritone' && vt2 && vt2.id === 'soprano' && suggestVoiceType(60, 64) === null, 'Range finder: A2–E4 → baritone, C4–G5 → soprano, too narrow → no guess', `Voice type wrong: ${vt && vt.id}, ${vt2 && vt2.id}`);
  return { name: 'Ear-training game rules', strict: true, pass: out.every((c) => c.ok), summary: `${out.filter((c) => c.ok).length}/${out.length} checks passed`, details: out.map((c) => (c.ok ? '' : 'FAIL ') + c.text) };
}

function suiteInfoNoise10() {
  const rows = [];
  for (const sr of [48000]) rows.push(...sweep({ sr, timbres: ['sine', 'sawtooth', 'string', 'voiceAh'], freqs: logSweep(...RANGE, 32), snr: 10, seed: 10 }));
  const s = summarise(rows);
  const within10 = rows.filter((r) => Math.abs(r.err) <= 10).length;
  return { name: 'Info: heavy noise (10 dB SNR)', strict: false, pass: true, summary: `${s.cases} tones: ${rows.length - s.failures.length} within ±5¢, ${within10} within ±10¢, max ${fmt(s.maxErr)}¢, octave errors ${s.octave}, missed ${s.missed}`, details: byTimbre(rows), rows };
}

function suiteInfoExtended() {
  const rows = sweep({ sr: 48000, timbres: ['sine', 'sawtooth', 'string', 'voiceAh'], freqs: [...logSweep(27.5, 40, 6), ...logSweep(1500, 4186, 10)], seed: 27 });
  const s = summarise(rows);
  return { name: 'Info: beyond the target range (27.5–40 Hz and 1.5–4.2 kHz)', strict: false, pass: true, summary: `${s.cases} tones: ${s.cases - s.failures.length} within ±5¢, max ${fmt(s.maxErr)}¢, missed ${s.missed}`, details: [...byTimbre(rows), ...failureLines(s.failures, 6)], rows };
}

export const VARIANTS = [
  ['Centsible (as shipped)', {}],
  ['whole samples only (no refinement)', { refine: 'none' }],
  ['3-point parabola instead of the valley fit', { refine: 'parabolic' }],
  ['classic YIN dip choice (first local minimum)', { dip: 'first', refine: 'parabolic' }],
  ['no low-pass pre-filter', { lowpassHz: 0 }],
];

function suiteInfoAblation() {
  const lines = [];
  const freqs = logSweep(...RANGE, 48);
  const conditions = [
    ['clean saw/string/voice', { timbres: ['sawtooth', 'string', 'voiceAh'] }],
    ['20 dB noise, sine/string/voice', { timbres: ['sine', 'string', 'voiceAh'], snr: 20 }],
    ['10 dB noise, sine/saw/voice', { timbres: ['sine', 'sawtooth', 'voiceAh'], snr: 10 }],
  ];
  for (const [label, opts] of VARIANTS) {
    const parts = conditions.map(([cname, c]) => {
      const det = new PitchDetector(48000, opts);
      const s = summarise(sweep({ sr: 48000, freqs, seed: 77, det, ...c }));
      return `${cname}: max ${fmt(s.maxErr, 1)}¢, ${s.cases - s.failures.length}/${s.cases} within ±5¢`;
    });
    lines.push(`${label}. ${parts.join('; ')}`);
  }
  return { name: 'Info: what each step of the detector buys (48 kHz)', strict: false, pass: true, summary: 'Same tones, one detector option changed at a time', details: lines };
}

function perf() {
  const out = {};
  for (const sr of [44100, 48000]) {
    const det = new PitchDetector(sr);
    const x = tone({ sr, f0: 196, n: det.length, timbre: 'string', db: -20 });
    for (let i = 0; i < 20; i++) det.detect(x);
    const n = 200, t0 = performance.now();
    for (let i = 0; i < n; i++) det.detect(x);
    out[sr] = { ms: (performance.now() - t0) / n, window: det.length, fft: det.N };
  }
  return out;
}

export async function runAll({ onProgress = () => {}, only = null } = {}) {
  let plan = [suiteAccuracy, suiteNoise20, suiteLevelsDc, suiteSilenceNoise, suiteTracker, suiteGame, suiteInfoNoise10, suiteInfoExtended, suiteInfoAblation];
  if (only) plan = plan.filter((fn) => fn.name.toLowerCase().includes(only.toLowerCase()));
  const suites = [];
  const t0 = performance.now();
  for (const fn of plan) {
    onProgress(fn.name.replace('suite', ''));
    await new Promise((r) => setTimeout(r, 0)); // let the page repaint
    suites.push(fn());
  }
  const p = perf();
  const pass = suites.filter((s) => s.strict).every((s) => s.pass);
  return { pass, suites, perf: p, seconds: (performance.now() - t0) / 1000, tolerance: TOLERANCE_CENTS, range: RANGE };
}
