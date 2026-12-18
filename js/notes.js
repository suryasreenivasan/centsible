/*
 * notes.js: note names, frequencies, instrument tunings, voice ranges and
 * transposing instruments. Pure data and math, no DOM.
 *
 * Pitches are "MIDI numbers": A4 = 69, one step = one semitone, so a fraction
 * of a step is a fraction of a semitone (0.01 = 1 cent).
 */

export const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export const freqToMidi = (f, a4 = 440) => 69 + 12 * Math.log2(f / a4);
export const midiToFreq = (m, a4 = 440) => a4 * 2 ** ((m - 69) / 12);

/** Split a pitch into the parts of its nearest note name, e.g. 61 → C♯4 or D♭4. */
export function noteParts(midi, flats = false) {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const name = (flats ? FLAT_NAMES : SHARP_NAMES)[pc];
  return { letter: name[0], accidental: name.slice(1), octave: Math.floor(m / 12) - 1, pc, midi: m };
}

export function noteName(midi, flats = false, withOctave = true) {
  const p = noteParts(midi, flats);
  return p.letter + p.accidental + (withOctave ? p.octave : '');
}

/** Words a screen reader says well: "C sharp 4", "B flat 3". */
export function spokenNote(midi, flats = false) {
  const p = noteParts(midi, flats);
  const acc = p.accidental === '♯' ? ' sharp' : p.accidental === '♭' ? ' flat' : '';
  return `${p.letter}${acc} ${p.octave}`;
}

/** 'E2', 'Eb2', 'F#3', 'B♭3' → MIDI number. */
export function parseNote(text) {
  const m = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(String(text).trim());
  if (!m) throw new Error(`not a note: ${text}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()];
  const acc = m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0;
  return 12 * (Number(m[3]) + 1) + base + acc;
}

const strings = (text) => text.split(' ').map(parseNote);

/**
 * Instruments and their tunings, low string first. "Chromatic" means: show the
 * nearest note, whatever it is. Voice shows choir ranges instead of strings.
 */
export const INSTRUMENTS = [
  { id: 'chromatic', label: 'Chromatic (any instrument)', tunings: [] },
  {
    id: 'guitar', label: 'Guitar', tunings: [
      { id: 'standard', label: 'Standard (E A D G B E)', notes: strings('E2 A2 D3 G3 B3 E4') },
      { id: 'dropd', label: 'Drop D (D A D G B E)', notes: strings('D2 A2 D3 G3 B3 E4') },
      { id: 'halfdown', label: 'Half step down (E♭)', notes: strings('Eb2 Ab2 Db3 Gb3 Bb3 Eb4') },
      { id: 'dadgad', label: 'DADGAD', notes: strings('D2 A2 D3 G3 A3 D4') },
      { id: 'openg', label: 'Open G (D G D G B D)', notes: strings('D2 G2 D3 G3 B3 D4') },
    ],
  },
  {
    id: 'bass', label: 'Bass (electric or double)', tunings: [
      { id: 'standard', label: '4-string (E A D G)', notes: strings('E1 A1 D2 G2') },
      { id: 'five', label: '5-string (B E A D G)', notes: strings('B0 E1 A1 D2 G2') },
      { id: 'dropd', label: 'Drop D (D A D G)', notes: strings('D1 A1 D2 G2') },
    ],
  },
  {
    id: 'ukulele', label: 'Ukulele', tunings: [
      { id: 'standard', label: 'Standard (G C E A)', notes: strings('G4 C4 E4 A4') },
      { id: 'lowg', label: 'Low G (G C E A)', notes: strings('G3 C4 E4 A4') },
      { id: 'baritone', label: 'Baritone (D G B E)', notes: strings('D3 G3 B3 E4') },
    ],
  },
  { id: 'violin', label: 'Violin', tunings: [{ id: 'standard', label: 'Standard (G D A E)', notes: strings('G3 D4 A4 E5') }] },
  { id: 'viola', label: 'Viola', tunings: [{ id: 'standard', label: 'Standard (C G D A)', notes: strings('C3 G3 D4 A4') }] },
  { id: 'cello', label: 'Cello', tunings: [{ id: 'standard', label: 'Standard (C G D A)', notes: strings('C2 G2 D3 A3') }] },
  { id: 'voice', label: 'Voice', tunings: [] },
];

/** Typical choir ranges. Every voice is different: these are guides, not rules. */
export const VOICE_RANGES = [
  { id: 'bass', label: 'Bass', low: parseNote('E2'), high: parseNote('E4') },
  { id: 'baritone', label: 'Baritone', low: parseNote('A2'), high: parseNote('F4') },
  { id: 'tenor', label: 'Tenor', low: parseNote('C3'), high: parseNote('A4') },
  { id: 'alto', label: 'Alto', low: parseNote('F3'), high: parseNote('D5') },
  { id: 'mezzo', label: 'Mezzo-soprano', low: parseNote('A3'), high: parseNote('F5') },
  { id: 'soprano', label: 'Soprano', low: parseNote('C4'), high: parseNote('A5') },
];

/**
 * Which choir part fits a sung range best (most overlap, least outside), or null
 * if the range is too narrow (less than a fifth) to say.
 */
export function suggestVoiceType(low, high) {
  if (low == null || high == null || high - low < 7) return null;
  let best = null, bestScore = -Infinity;
  for (const v of VOICE_RANGES) {
    const overlap = Math.max(0, Math.min(high, v.high) - Math.max(low, v.low));
    const union = Math.max(high, v.high) - Math.min(low, v.low);
    const score = overlap / union;
    if (score > bestScore) { bestScore = score; best = v; }
  }
  return best;
}

/**
 * Transposing instruments: a written C sounds as a different concert pitch.
 * semis = how far the written note is above the sounding (concert) note.
 */
export const TRANSPOSITIONS = [
  { id: 'C', label: 'Concert pitch (C)', semis: 0 },
  { id: 'Bb', label: 'B♭: trumpet, clarinet', semis: 2 },
  { id: 'Bb-tenor', label: 'B♭: tenor sax', semis: 14 },
  { id: 'Eb', label: 'E♭: alto sax', semis: 9 },
  { id: 'Eb-bari', label: 'E♭: bari sax', semis: 21 },
  { id: 'F', label: 'F: French horn', semis: 7 },
];

/** For string instruments: the string nearest to a pitch, and how far off it is. */
export function nearestString(pitch, notes) {
  let best = 0;
  for (let i = 1; i < notes.length; i++) {
    if (Math.abs(pitch - notes[i]) < Math.abs(pitch - notes[best])) best = i;
  }
  return { index: best, target: notes[best], cents: (pitch - notes[best]) * 100 };
}
