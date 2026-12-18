/*
 * visual.js: the picture under the tuner, drawn on a <canvas>.
 *   trace    - your pitch over the last few seconds, on a grid of notes
 *   wave     - the sound wave, locked to its own period so it stands still
 *   spectrum - loudness by frequency, with the harmonics of the note marked
 *   yin      - the detector's own curve: where the sound best matches itself
 */
import { noteName } from './notes.js';

const TRACE_MS = 6000;

export const CAPTIONS = {
  trace: 'Your pitch over the last 6 seconds. Each line is a note; the shaded band is the "in tune" zone. Great for holding long notes steady.',
  wave: 'The sound wave itself, lined up on its own period so it stands still. Brighter sounds have more wiggles in each cycle.',
  spectrum: 'How loud each frequency is. Ticks mark the harmonics: whole-number multiples of the note. The tallest peak isn\'t always the note, which is why Centsible looks for the repeating pattern instead.',
  yin: 'How Centsible finds the pitch (the YIN algorithm): it compares the sound with delayed copies of itself. The first dip below the dashed line is where the wave repeats, and one over that delay is the frequency.',
};

export class Visualizer {
  constructor(canvas) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.mode = 'trace';
    this.trace = [];
    this.center = null;
    this.colors = null;
    this.resize();
    if ('ResizeObserver' in window) new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const r = this.cv.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.cv.width = Math.round(this.w * this.dpr);
    this.cv.height = Math.round(this.h * this.dpr);
  }

  refreshColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      ink: v('--ink'), muted: v('--muted'), line: v('--line'), accent: v('--accent'), accentSoft: v('--accent-soft'),
      good: v('--good'), goodSoft: v('--good-soft'), near: v('--near'), off: v('--off'), surface2: v('--surface-2'),
    };
  }

  /** Record the smoothed pitch (fractional MIDI number, or null) for the trace. */
  push(pitch, t) {
    this.trace.push({ t, p: pitch });
    while (this.trace.length && this.trace[0].t < t - TRACE_MS - 500) this.trace.shift();
  }

  clearTrace() {
    this.trace.length = 0;
    this.center = null;
  }

  /** @param {{now:number, engine:object, det:object|null, flats:boolean, zone:number, running:boolean}} info */
  draw(info) {
    if (!this.colors) this.refreshColors();
    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    g.font = '600 11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    if (!info.running && this.mode !== 'trace') return this.message('Start the tuner to see this picture');
    if (this.mode === 'trace') this.drawTrace(info);
    else if (this.mode === 'wave') this.drawWave(info);
    else if (this.mode === 'spectrum') this.drawSpectrum(info);
    else this.drawYin(info);
  }

  message(text) {
    const g = this.g;
    g.fillStyle = this.colors.muted;
    g.font = '600 14px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, this.w / 2, this.h / 2);
  }

  drawTrace({ now, flats, zone }) {
    const { g, w, h } = this, c = this.colors;
    let latest = null;
    for (let i = this.trace.length - 1; i >= 0; i--) if (this.trace[i].p != null) { latest = this.trace[i]; break; }
    if (latest && now - latest.t < TRACE_MS) {
      this.center = this.center == null || Math.abs(latest.p - this.center) > 4 ? latest.p : this.center + (latest.p - this.center) * 0.06;
    }
    if (this.center == null) return this.message('Play or sing to see your pitch line');
    const span = 6, top = this.center + span / 2, bottom = this.center - span / 2;
    const padL = 42, padR = 10;
    const Y = (p) => ((top - p) / span) * h;
    const X = (t) => padL + (1 - (now - t) / TRACE_MS) * (w - padL - padR);
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    for (let n = Math.ceil(bottom); n <= Math.floor(top); n++) {
      g.fillStyle = c.goodSoft;
      g.fillRect(padL, Y(n + zone / 100), w - padL - padR, Y(n - zone / 100) - Y(n + zone / 100));
      g.strokeStyle = c.line;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(padL, Y(n));
      g.lineTo(w - padR, Y(n));
      g.stroke();
      g.fillStyle = c.muted;
      g.fillText(noteName(n, flats), 8, Y(n));
    }
    g.lineWidth = 3;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    let prev = null, color = null;
    g.beginPath();
    for (const pt of this.trace) {
      if (pt.p == null || now - pt.t > TRACE_MS) { prev = null; continue; }
      if (prev && pt.t - prev.t < 120) {
        const dev = Math.abs(pt.p - Math.round(pt.p)) * 100;
        const col = dev <= zone ? c.good : dev <= Math.max(15, 2 * zone) ? c.near : c.off;
        if (col !== color) {
          if (color) g.stroke();
          g.strokeStyle = color = col;
          g.beginPath();
          g.moveTo(X(prev.t), Y(prev.p));
        }
        g.lineTo(X(pt.t), Y(pt.p));
      }
      prev = pt;
    }
    if (color) g.stroke();
  }

  drawWave({ engine, det }) {
    const { g, w, h } = this, c = this.colors;
    const buf = engine.buf, sr = engine.sampleRate, n = buf.length;
    let span = Math.round(0.025 * sr), start = n - span, label = '25 ms of sound';
    if (det && det.freq) {
      const P = sr / det.freq;
      const periods = Math.max(2, Math.min(8, Math.round((0.025 * sr) / P)));
      span = Math.min(n - 4, Math.round(periods * P));
      // Lock onto the same point of the wave each frame: the steepest upward zero crossing.
      const s0 = Math.max(1, n - span - Math.ceil(P) - 2);
      let best = -1, slope = 0;
      for (let i = s0; i < s0 + P && i < n - span; i++) {
        if (buf[i - 1] < 0 && buf[i] >= 0 && buf[i] - buf[i - 1] > slope) { slope = buf[i] - buf[i - 1]; best = i; }
      }
      if (best > 0) start = best;
      label = `${periods} cycles, ${(1000 / det.freq).toFixed(2)} ms each`;
    }
    let peak = 0;
    for (let i = 0; i < span; i++) peak = Math.max(peak, Math.abs(buf[start + i]));
    const gain = (0.4 * h) / Math.max(peak, 0.003);
    g.strokeStyle = c.line;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
    g.strokeStyle = c.accent;
    g.lineWidth = 2.5;
    g.lineJoin = 'round';
    g.beginPath();
    const step = Math.max(1, Math.floor(span / (w * 2)));
    for (let i = 0; i < span; i += step) {
      const x = (i / (span - 1)) * w, y = h / 2 - buf[start + i] * gain;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
    g.fillStyle = c.muted;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText(label, 8, 8);
  }

  drawSpectrum({ engine, det, flats, a4 }) {
    const { g, w, h } = this, c = this.colors;
    const spec = engine.getSpectrum(), sr = engine.sampleRate, binHz = sr / (2 * spec.length);
    const fmin = 30, fmax = 5000, padB = 20, padT = 22;
    const minDb = -100, maxDb = -15;
    const X = (f) => (Math.log(f / fmin) / Math.log(fmax / fmin)) * w;
    const F = (x) => fmin * (fmax / fmin) ** (x / w);
    const Y = (db) => h - padB - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * (h - padB - padT);
    g.beginPath();
    g.moveTo(0, h - padB);
    for (let x = 0; x <= w; x += 1.5) {
      const lo = F(x) / binHz, hi = F(x + 1.5) / binHz;
      let db = -Infinity;
      if (hi - lo < 1) {
        const i = Math.floor(lo), f = lo - i;
        db = (spec[i] ?? minDb) * (1 - f) + (spec[i + 1] ?? minDb) * f;
      } else {
        for (let i = Math.floor(lo); i <= Math.ceil(hi) && i < spec.length; i++) db = Math.max(db, spec[i]);
      }
      g.lineTo(x, Y(db));
    }
    g.lineTo(w, h - padB);
    g.closePath();
    g.fillStyle = c.accentSoft;
    g.fill();
    g.strokeStyle = c.accent;
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = c.muted;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    for (const f of [50, 100, 200, 500, 1000, 2000]) g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), X(f), h - 3);
    if (det && det.freq) {
      g.textBaseline = 'top';
      for (let k = 1; k * det.freq < fmax && k <= 16; k++) {
        const x = X(k * det.freq);
        g.strokeStyle = k === 1 ? c.good : c.muted;
        g.lineWidth = k === 1 ? 2 : 1;
        g.beginPath();
        g.moveTo(x, padT - 4);
        g.lineTo(x, padT + 6);
        g.stroke();
        if (k <= 6) {
          g.fillStyle = k === 1 ? c.good : c.muted;
          g.fillText(k === 1 ? noteName(69 + 12 * Math.log2(det.freq / a4), flats) : `${k}×`, x, 2);
        }
      }
    }
  }

  drawYin({ engine, det }) {
    const { g, w, h } = this, c = this.colors;
    const d = engine.detector, cm = d.cmndf, sr = engine.sampleRate;
    if (!det || det.rms < 1e-5) return this.message('Silence: nothing to compare yet');
    const padL = 8, padR = 10, padT = 24, padB = 20;
    const maxTau = d.lastTau ? Math.min(d.tauMax, Math.max(Math.round(sr * 0.006), Math.round(d.lastTau * 3.3))) : d.tauMax;
    let top = 1.2;
    for (let tau = 1; tau <= maxTau; tau++) if (cm[tau] > top) top = cm[tau];
    top = Math.min(3, top * 1.05);
    const X = (tau) => padL + (tau / maxTau) * (w - padL - padR);
    const Y = (v) => padT + (1 - Math.min(v, top) / top) * (h - padT - padB);
    g.setLineDash([5, 4]);
    g.strokeStyle = c.muted;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padL, Y(d.threshold));
    g.lineTo(w - padR, Y(d.threshold));
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = c.accent;
    g.lineWidth = 2;
    g.beginPath();
    const step = Math.max(1, Math.floor(maxTau / (w * 1.5)));
    for (let tau = 1; tau <= maxTau; tau += step) {
      if (tau === 1) g.moveTo(X(tau), Y(cm[tau])); else g.lineTo(X(tau), Y(cm[tau]));
    }
    g.stroke();
    g.fillStyle = c.muted;
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    const msMax = (maxTau / sr) * 1000;
    const tickMs = msMax > 20 ? 10 : msMax > 8 ? 2 : msMax > 3 ? 1 : 0.5;
    g.textAlign = 'center';
    for (let ms = tickMs; ms < msMax; ms += tickMs) g.fillText(`${ms} ms`, X((ms / 1000) * sr), h - 3);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText('match with a delayed copy (lower = better)', padL + 2, 4);
    if (det.freq && d.lastTau) {
      const x = X(d.lastTau), y = Y(cm[Math.round(d.lastTau)]);
      g.strokeStyle = c.good;
      g.fillStyle = c.good;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 5, 0, 2 * Math.PI);
      g.fill();
      const text = `repeats every ${((d.lastTau / sr) * 1000).toFixed(2)} ms → ${det.freq.toFixed(1)} Hz`;
      g.font = '700 12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      const tw = g.measureText(text).width;
      const tx = Math.min(Math.max(padL, x - tw / 2), w - padR - tw), ty = Math.max(padT + 22, y - 16);
      g.fillStyle = this.colors.surface2;
      g.globalAlpha = 0.85;
      g.fillRect(tx - 4, ty - 15, tw + 8, 19);
      g.globalAlpha = 1;
      g.fillStyle = c.good;
      g.textBaseline = 'bottom';
      g.fillText(text, tx, ty);
    }
  }
}
