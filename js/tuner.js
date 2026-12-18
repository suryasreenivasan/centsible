/*
 * tuner.js: the tuner screen. Note name, frequency, cents and needle, the
 * string buttons for instruments, the voice-range finder, and short spoken
 * updates for screen readers.
 */
import { noteParts, noteName, spokenNote, INSTRUMENTS, VOICE_RANGES, TRANSPOSITIONS, nearestString, suggestVoiceType } from './notes.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const ARC = 60; // the dial spans ±60° for ±50 cents
const CX = 200, CY = 200, R = 172;
const $ = (s) => document.querySelector(s);

function svgEl(tag, attrs, parent) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.append(el);
  return el;
}

const polar = (cents, r) => {
  const a = ((cents / 50) * ARC * Math.PI) / 180;
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
};

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

export class TunerView {
  constructor({ settings, onPlay }) {
    this.settings = settings;
    this.onPlay = onPlay;
    this.dial = $('#dial');
    this.letter = $('#note .letter');
    this.acc = $('#note .acc');
    this.oct = $('#note .oct');
    this.freq = $('#freq');
    this.cents = $('#cents');
    this.modeLine = $('#mode-line');
    this.statusIcon = $('#status .status-icon');
    this.statusText = $('#status .status-text');
    this.needle = $('#needle');
    this.announcer = $('#announcer');
    this.locked = null; // string index the player picked, or null for auto
    this.autoString = null;
    this.inTuneSince = null;
    this.done = new Set();
    this.range = { low: null, high: null };
    this.rangeHold = null;
    this.lastAnnounce = { t: -1e9, key: '', msg: '' };
    this.angle = 0;
    this.icon = '';
    this.demo = false;
    this.stopped = false;

    $('#auto-btn').addEventListener('click', () => this.setLocked(null));
    $('#range-reset').addEventListener('click', () => {
      this.range = { low: null, high: null };
      this.renderRange(null);
    });
    this.buildGauge();
    this.setInstrument();
  }

  get instrument() {
    return INSTRUMENTS.find((i) => i.id === this.settings.instrument) || INSTRUMENTS[0];
  }

  get tuning() {
    const inst = this.instrument;
    if (!inst.tunings.length) return null;
    return inst.tunings.find((t) => t.id === this.settings.tunings[inst.id]) || inst.tunings[0];
  }

  get flats() { return this.settings.accidentals === 'flats'; }

  /** Notes the demo should "tune": the current strings, or a guitar's. */
  demoNotes() {
    return this.tuning ? this.tuning.notes : INSTRUMENTS[1].tunings[0].notes;
  }

  buildGauge() {
    const ticks = $('#gauge-ticks');
    ticks.replaceChildren();
    for (let c = -50; c <= 50; c += 5) {
      const major = c % 25 === 0;
      const [x1, y1] = polar(c, R), [x2, y2] = polar(c, R - (major ? 18 : 10));
      svgEl('line', { x1, y1, x2, y2, class: major ? 'tick major' : 'tick' }, ticks);
      if (major) {
        const [x, y] = polar(c, R - 34);
        const t = svgEl('text', { x, y: y + 4, class: 'tick-label' }, ticks);
        t.textContent = c === 0 ? '0' : (c > 0 ? '+' : '−') + Math.abs(c);
      }
    }
    this.setZone(this.settings.zone);
  }

  setZone(zone) {
    const z = Math.min(50, zone), rOut = R + 6, rIn = R - 24;
    const [ax, ay] = polar(-z, rOut), [bx, by] = polar(z, rOut), [cx, cy] = polar(z, rIn), [dx, dy] = polar(-z, rIn);
    $('#gauge-zone').setAttribute('d', `M${ax} ${ay} A${rOut} ${rOut} 0 0 1 ${bx} ${by} L${cx} ${cy} A${rIn} ${rIn} 0 0 0 ${dx} ${dy}Z`);
  }

  /** Rebuild the strings or voice-range card after the instrument or tuning changes. */
  setInstrument() {
    this.locked = null;
    this.autoString = null;
    this.done.clear();
    const tuning = this.tuning, isVoice = this.instrument.id === 'voice';
    $('#strings-card').hidden = !tuning;
    $('#ranges-card').hidden = !isVoice;
    if (tuning) this.buildStrings(tuning.notes);
    if (isVoice) this.buildRanges();
    $('#auto-btn').setAttribute('aria-pressed', 'true');
  }

  buildStrings(notes) {
    const row = $('#string-row');
    row.replaceChildren();
    $('#strings-title').textContent = `${this.instrument.label.replace(/ \(.*\)$/, '')} strings`;
    notes.forEach((m, i) => {
      const p = noteParts(m, this.flats);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'string';
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', `String ${notes.length - i}, ${spokenNote(m, this.flats)}`);
      const big = document.createElement('b');
      big.textContent = p.letter + p.accidental;
      const small = document.createElement('small');
      small.textContent = p.octave;
      b.append(big, small);
      b.addEventListener('click', () => {
        this.setLocked(i);
        this.onPlay(m);
      });
      row.append(b);
    });
  }

  setLocked(i) {
    this.locked = i;
    const buttons = document.querySelectorAll('#string-row .string');
    buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
    $('#auto-btn').setAttribute('aria-pressed', String(i === null));
  }

  buildRanges() {
    const svg = $('#range-svg');
    svg.replaceChildren();
    const lo = 36, hi = 84, x0 = 98, x1 = 472;
    this.rangeX = (m) => x0 + ((Math.max(lo, Math.min(hi, m)) - lo) / (hi - lo)) * (x1 - x0);
    for (let m = lo; m <= hi; m += 12) {
      svgEl('line', { x1: this.rangeX(m), x2: this.rangeX(m), y1: 2, y2: 124, class: 'r-grid' }, svg);
      svgEl('text', { x: this.rangeX(m), y: 142, class: 'r-axis' }, svg).textContent = noteName(m, this.flats);
    }
    this.rangeBars = VOICE_RANGES.map((v, i) => {
      const y = 4 + i * 17;
      svgEl('text', { x: 4, y: y + 10, class: 'r-label' }, svg).textContent = v.label;
      return svgEl('rect', { x: this.rangeX(v.low), y, width: this.rangeX(v.high) - this.rangeX(v.low), height: 12, rx: 6, class: 'r-bar' }, svg);
    });
    svgEl('text', { x: 4, y: 4 + 6 * 17 + 10, class: 'r-label' }, svg).textContent = 'You';
    this.youBar = svgEl('rect', { x: 0, y: 4 + 6 * 17, width: 0, height: 12, rx: 6, class: 'r-you' }, svg);
    this.nowLine = svgEl('line', { x1: 0, x2: 0, y1: 1, y2: 122, class: 'r-now', visibility: 'hidden' }, svg);
    this.renderRange(null);
  }

  renderRange(pitch) {
    if (!this.nowLine) return;
    if (pitch == null) this.nowLine.setAttribute('visibility', 'hidden');
    else {
      const x = this.rangeX(pitch);
      this.nowLine.setAttribute('x1', x);
      this.nowLine.setAttribute('x2', x);
      this.nowLine.setAttribute('visibility', 'visible');
    }
    const { low, high } = this.range;
    const best = suggestVoiceType(low, high);
    this.rangeBars.forEach((bar, i) => bar.classList.toggle('best', best === VOICE_RANGES[i]));
    if (low == null) {
      this.youBar.setAttribute('width', 0);
      setText($('#range-summary'), 'Find your range: sing your lowest comfortable note, then your highest, holding each for a moment.');
      return;
    }
    this.youBar.setAttribute('x', this.rangeX(low) - 4);
    this.youBar.setAttribute('width', Math.max(8, this.rangeX(high) - this.rangeX(low) + 8));
    const span = high - low;
    const words = span >= 12 ? `${Math.floor(span / 12)} octave${span >= 24 ? 's' : ''}${span % 12 ? ` and ${span % 12} semitones` : ''}` : `${span} semitones`;
    setText($('#range-summary'), `Your range so far: ${noteName(low, this.flats)} to ${noteName(high, this.flats)} (${words}).` +
      (best ? ` Closest choir part: ${best.label}.` : ' Sing a wider range for a voice-part suggestion.'));
  }

  trackRange(snap, t) {
    if (snap.state !== 'active' || snap.note == null || snap.note < 36 || snap.note > 84) { this.rangeHold = null; return; }
    if (!this.rangeHold || this.rangeHold.note !== snap.note) { this.rangeHold = { note: snap.note, since: t }; return; }
    if (t - this.rangeHold.since > 450 && Math.abs(snap.cents) < 40) {
      const n = snap.note;
      if (this.range.low == null || n < this.range.low) this.range.low = n;
      if (this.range.high == null || n > this.range.high) this.range.high = n;
    }
  }

  /** Average the cents over ~0.3 s for the same note/string; restarts on a new one. */
  slowCents(cents, key, t) {
    const s = this.slow;
    if (!s || s.key !== key || t - s.t > 250) {
      this.slow = { key, t, v: cents };
    } else {
      s.v += (cents - s.v) * (1 - Math.exp(-(t - s.t) / 300));
      s.t = t;
    }
    return this.slow.v;
  }

  setIcon(name) {
    if (this.icon === name) return;
    this.icon = name;
    this.statusIcon.innerHTML = name ? `<svg><use href="#i-${name}"/></svg>` : '';
  }

  /**
   * Draw one frame.
   * @param {object} snap  PitchTracker snapshot
   * @param {object|null} det  raw detector output (for the loudness warning)
   * @param {boolean} running
   */
  render(snap, det, running, t) {
    const dial = this.dial, zone = this.settings.zone;
    const state = running ? snap.state : 'off';
    if (dial.dataset.state !== state) dial.dataset.state = state;
    const tuning = this.tuning, isVoice = this.instrument.id === 'voice';
    const strings = document.querySelectorAll('#string-row .string');

    const empty = snap.note == null || !running;
    if (this.letter.classList.contains('empty') !== empty) this.letter.classList.toggle('empty', empty);
    if (empty) {
      setText(this.letter, '–'); setText(this.acc, ''); setText(this.oct, '');
      setText(this.freq, '– Hz'); setText(this.cents, '–¢');
      this.setNeedle(0);
      delete dial.dataset.tune;
      this.setIcon(running ? 'mic' : '');
      setText(this.statusText, running ? (tuning ? 'Listening… pluck or bow a string' : isVoice ? 'Listening… sing a note' : 'Listening… play or sing a note')
        : this.stopped ? 'Stopped. Tap Start to listen again' : 'Tap Start to use your microphone');
      setText(this.modeLine, this.demo && running ? 'Demo: a synthesized guitar being tuned' : this.modeText());
      strings.forEach((b) => b.classList.remove('current', 'in'));
      this.autoString = null;
      this.slow = null;
      if (isVoice) this.renderRange(null);
      return;
    }

    let cents, slow, label, spoken, parts;
    if (tuning) {
      const notes = tuning.notes;
      let idx = this.locked;
      if (idx == null) {
        const near = nearestString(snap.pitch, notes).index;
        // stay on the current string unless another is clearly closer
        if (this.autoString == null || Math.abs(snap.pitch - notes[near]) + 0.3 < Math.abs(snap.pitch - notes[this.autoString])) this.autoString = near;
        idx = this.autoString;
      }
      cents = (snap.pitch - notes[idx]) * 100;
      slow = this.slowCents(cents, `s${idx}`, t);
      parts = noteParts(notes[idx], this.flats);
      label = `String ${notes.length - idx}`;
      spoken = `${spokenNote(notes[idx], this.flats)} string`;
      strings.forEach((b, j) => {
        b.classList.toggle('current', j === idx);
        b.classList.toggle('in', j === idx && Math.abs(slow) <= zone);
        b.classList.toggle('done', this.done.has(j));
      });
      if (Math.abs(slow) <= zone && snap.state === 'active') {
        if (this.inTuneSince == null) this.inTuneSince = t;
        else if (t - this.inTuneSince > 1000) this.done.add(idx);
      } else this.inTuneSince = null;
      setText(this.modeLine, this.demo ? `Demo · ${label} · ${noteName(notes[idx], this.flats)}` : `${label} · ${noteName(notes[idx], this.flats)}${this.locked != null ? ' (picked)' : ''}`);
    } else {
      cents = snap.cents;
      slow = this.slowCents(cents, `n${snap.note}`, t);
      const tr = TRANSPOSITIONS.find((x) => x.id === this.settings.transpose) || TRANSPOSITIONS[0];
      parts = noteParts(snap.note + tr.semis, this.flats);
      spoken = spokenNote(snap.note + tr.semis, this.flats);
      setText(this.modeLine, this.demo ? 'Demo: a synthesized guitar being tuned' : this.modeText());
      if (isVoice) {
        this.trackRange(snap, t);
        this.renderRange(snap.pitch);
      }
    }

    setText(this.letter, parts.letter);
    setText(this.acc, parts.accidental);
    setText(this.oct, String(parts.octave));
    setText(this.freq, `${snap.freq.toFixed(snap.freq < 100 ? 2 : 1)} Hz`);
    const rc = Math.round(cents);
    setText(this.cents, `${rc > 0 ? '+' : rc < 0 ? '−' : '±'}${Math.abs(rc)}¢`);
    this.setNeedle(Math.max(-50, Math.min(50, cents)));

    // In tune / flat / sharp is judged on a ~0.3 s average, so vibrato centred in the
    // zone reads "In tune" instead of flickering. The needle itself stays responsive.
    const off = Math.abs(slow);
    const tune = off <= zone ? 'in' : off <= Math.max(15, 2 * zone) ? 'near' : 'off';
    if (dial.dataset.tune !== tune) dial.dataset.tune = tune;
    const loud = det && det.peak >= 0.99;
    if (loud) {
      this.setIcon('');
      setText(this.statusText, 'Very loud: move back from the mic a little');
    } else if (tune === 'in') {
      this.setIcon('check');
      setText(this.statusText, 'In tune');
    } else {
      const flat = slow < 0;
      this.setIcon(flat ? 'up' : 'down');
      const far = off > 50 ? `${flat ? 'Very flat' : 'Very sharp'} (${(off / 100).toFixed(1)} semitones)` : flat ? 'Flat' : 'Sharp';
      const action = isVoice ? (flat ? 'sing a little higher' : 'sing a little lower') : flat ? 'tune up' : 'tune down';
      setText(this.statusText, `${far}: ${action}`);
    }
    if (snap.state === 'active') this.announce(t, spoken, slow, tune, zone);
  }

  modeText() {
    if (this.instrument.id === 'voice') return 'Voice';
    if (this.tuning) return this.tuning.label;
    const tr = TRANSPOSITIONS.find((x) => x.id === this.settings.transpose);
    return tr && tr.semis ? `${tr.label}: showing written notes` : 'Chromatic';
  }

  setNeedle(cents) {
    const angle = (cents / 50) * ARC;
    if (Math.abs(angle - this.angle) < 0.05) return;
    this.angle = angle;
    this.needle.setAttribute('transform', `rotate(${angle.toFixed(2)} ${CX} ${CY})`);
  }

  /** Short, rate-limited updates for screen readers. */
  announce(t, spoken, cents, tune, zone) {
    const off = Math.round(Math.abs(cents));
    const msg = tune === 'in' ? `${spoken}, in tune` : `${spoken}, ${off} cents ${cents < 0 ? 'flat' : 'sharp'}`;
    const key = `${spoken}|${tune === 'in' ? 'in' : cents < 0 ? 'flat' : 'sharp'}`;
    const a = this.lastAnnounce;
    const changed = key !== a.key && t - a.t > 1200;
    const reminder = t - a.t > 4000 && msg !== a.msg && Math.abs(cents) > zone;
    if (changed || reminder) {
      this.announcer.textContent = msg;
      this.lastAnnounce = { t, key, msg };
    }
  }
}
