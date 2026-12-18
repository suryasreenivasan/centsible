/* settings.js: preferences, saved in this browser only (localStorage). */

const KEY = 'centsible.settings';

const DEFAULTS = {
  theme: 'system', // 'system' | 'light' | 'dark'
  accidentals: 'sharps', // 'sharps' | 'flats'
  transpose: 'C',
  zone: 5, // cents counted as "in tune"
  sensitivity: 'normal', // 'high' | 'normal' | 'low'
  a4: 440,
  instrument: 'chromatic',
  tunings: {}, // instrument id -> tuning id
  viz: 'trace',
  game: { mode: 'echo', range: 'mid', tolerance: 'normal', intervals: ['M3', 'P4', 'P5', 'P8'], direction: 'up', anyOctave: true, live: false },
  best: 0,
};

/** Level (dBFS) a sound must reach to count, per sensitivity setting. */
export const GATES = { high: -72, normal: -60, low: -46 };

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; }
  return { ...DEFAULTS, ...saved, game: { ...DEFAULTS.game, ...(saved.game || {}) }, tunings: { ...(saved.tunings || {}) } };
}

export const settings = load();

export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* private mode: keep in memory */ }
}
