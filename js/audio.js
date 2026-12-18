/*
 * audio.js: the microphone, the demo tone, reference notes and the analysis loop.
 *
 * Sound sources feed `input`, which goes through a gentle high-pass filter into
 * an AnalyserNode. That branch is NOT connected to the speakers (no feedback);
 * every animation frame the newest samples are copied out and handed to the
 * pitch detector. Notes the app plays go straight to the speakers instead.
 *
 * Echo cancellation, noise suppression and automatic gain are switched off:
 * they are tuned for phone calls and smear the pitch of music.
 */
import { PitchDetector } from './pitch.js';

const AC = window.AudioContext || window.webkitAudioContext;

/** A soft, slightly reedy tone; the overtones help phone speakers that can't play low notes. */
function makeWave(ctx, partials) {
  const real = new Float32Array(partials.length + 1);
  const imag = new Float32Array(partials.length + 1);
  partials.forEach((a, i) => (imag[i + 1] = a));
  return ctx.createPeriodicWave(real, imag);
}

export class AudioEngine {
  /** @param {{onFrame: (det: object, t: number) => void}} opts */
  constructor({ onFrame }) {
    this.onFrame = onFrame;
    this.ctx = null;
    this.kind = null; // 'mic' | 'demo' | 'virtual' while running
    this.stream = null;
    this.src = null;
    this.demo = null;
    this.raf = 0;
  }

  get running() { return this.kind !== null; }
  get sampleRate() { return this.ctx ? this.ctx.sampleRate : 48000; }

  _ensureContext() {
    if (this.ctx) return;
    if (!AC) throw Object.assign(new Error('This browser has no Web Audio support.'), { name: 'NoWebAudio' });
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.input = ctx.createGain();
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 18;
    this.detector = new PitchDetector(ctx.sampleRate);
    this.analyser = ctx.createAnalyser();
    let size = 2048;
    while (size < this.detector.length) size *= 2;
    this.analyser.fftSize = Math.min(32768, size);
    this.analyser.smoothingTimeConstant = 0.55;
    this.analyser.minDecibels = -100;
    this.analyser.maxDecibels = -10;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.spectrum = new Float32Array(this.analyser.frequencyBinCount);
    const silent = ctx.createGain();
    silent.gain.value = 0; // keeps the analysis branch running without making a sound
    this.input.connect(highpass).connect(this.analyser).connect(silent).connect(ctx.destination);
    this.out = ctx.createGain();
    this.out.gain.value = this.muted ? 0 : 0.9; // muted: automated tests stay silent
    this.out.connect(ctx.destination);
    this.toneWave = makeWave(ctx, [1, 0.62, 0.42, 0.28, 0.18, 0.12, 0.08, 0.05, 0.03]);
    this.pluckWave = makeWave(ctx, [1, 0.55, 0.42, 0.3, 0.22, 0.15, 0.1, 0.07, 0.05, 0.035, 0.025]);
    this.voiceWave = makeWave(ctx, [1, 0.8, 0.5, 0.45, 0.3, 0.12, 0.08, 0.06, 0.04]);
    ctx.addEventListener('statechange', () => this.onStateChange && this.onStateChange(ctx.state));
  }

  /**
   * Start listening. Must be called from a click or tap (browsers only allow audio after one).
   * @param {'mic'|'demo'|'virtual'} kind
   * @param {{notes?: number[], a4?: number}} [opts] notes/a4 for the demo
   */
  async start(kind = 'mic', opts = {}) {
    this._ensureContext();
    const resumed = this.ctx.resume(); // start this inside the user's gesture (iOS)
    this._stopSource();
    await resumed;
    if (kind === 'mic') {
      if (!window.isSecureContext) throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('no getUserMedia'), { name: 'NotSupportedError' });
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      this.src = this.ctx.createMediaStreamSource(this.stream);
      this.src.connect(this.input);
    } else if (kind === 'demo') {
      this._startDemo(opts.notes, opts.a4 ?? 440);
    }
    this.kind = kind;
    this._loop();
  }

  /** Stop listening and release the microphone. */
  stop() {
    this._stopSource();
    this.kind = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend();
  }

  _stopSource() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.src) this.src.disconnect();
    this.src = null;
    if (this.demo) {
      clearInterval(this.demo.timer);
      try { this.demo.osc.stop(); } catch (e) { /* already stopped */ }
      this.demo.env.disconnect();
      this.demo = null;
    }
  }

  _loop() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      this.analyser.getFloatTimeDomainData(this.buf);
      this.onFrame(this.detector.detect(this.buf), performance.now());
    };
    this.raf = requestAnimationFrame(tick);
  }

  /** Loudness per frequency (dB) for the spectrum picture. */
  getSpectrum() {
    this.analyser.getFloatFrequencyData(this.spectrum);
    return this.spectrum;
  }

  /** Convert an AudioContext time to a performance.now() time, including output delay. */
  ctxToPerf(t) {
    const latency = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return performance.now() + (t - this.ctx.currentTime + latency) * 1000;
  }

  /**
   * Play a note on the speakers. Returns {start, end} in performance.now() milliseconds.
   * @param {number} midi
   */
  playNote(midi, { a4 = 440, duration = 1.0, delay = 0, level = 0.3 } = {}) {
    this._ensureContext();
    const ctx = this.ctx;
    if (ctx.state !== 'running') ctx.resume();
    const t0 = ctx.currentTime + 0.04 + delay;
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.toneWave);
    osc.frequency.value = a4 * 2 ** ((midi - 69) / 12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(level, t0 + 0.015);
    g.gain.setTargetAtTime(level * 0.6, t0 + 0.02, 0.3);
    g.gain.setTargetAtTime(0, t0 + duration - 0.1, 0.04);
    osc.connect(g).connect(this.out);
    osc.start(t0);
    osc.stop(t0 + duration + 0.3);
    osc.onended = () => { osc.disconnect(); g.disconnect(); };
    return { start: this.ctxToPerf(t0), end: this.ctxToPerf(t0 + duration) };
  }

  /** The demo: a plucked string that starts out of tune and is "tuned up" while you watch. */
  _startDemo(notes, a4) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.pluckWave);
    const env = ctx.createGain();
    env.gain.value = 0;
    const speaker = ctx.createGain();
    speaker.gain.value = 0.35;
    osc.connect(env);
    env.connect(this.input);
    env.connect(speaker).connect(this.out);
    osc.start();
    const offsets = [-38, 24, -15, 42, -9, 17, -27, 6];
    const d = { osc, env, notes: notes && notes.length ? notes : [40, 45, 50, 55, 59, 64], a4, i: 0, next: ctx.currentTime + 0.15 };
    const schedule = () => {
      while (d.next < ctx.currentTime + 0.5) {
        const t = d.next;
        const target = d.a4 * 2 ** ((d.notes[d.i % d.notes.length] - 69) / 12);
        osc.frequency.setValueAtTime(target * 2 ** (offsets[d.i % offsets.length] / 1200), t);
        osc.frequency.setTargetAtTime(target, t + 0.6, 0.3); // turning the peg
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(0.9, t + 0.008);
        env.gain.setTargetAtTime(0, t + 0.01, 1.2);
        d.i++;
        d.next = t + 3.4;
      }
    };
    schedule();
    d.timer = setInterval(schedule, 150);
    this.demo = d;
  }

  setDemoNotes(notes, a4) {
    if (!this.demo) return;
    if (notes && notes.length) this.demo.notes = notes;
    this.demo.a4 = a4;
  }

  /**
   * Testing aid: feed a sung-sounding tone straight into the analyser (not the speakers),
   * as if someone sang it into the microphone.
   */
  inject(freq, ms = 1500, { level = 0.2, vibrato = 0 } = {}) {
    this._ensureContext();
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.02, t1 = t0 + ms / 1000;
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.voiceWave);
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(level, t0 + 0.04);
    g.gain.setValueAtTime(level, t1 - 0.04);
    g.gain.linearRampToValueAtTime(0, t1);
    if (vibrato) {
      const lfo = ctx.createOscillator(), depth = ctx.createGain();
      lfo.frequency.value = 5.5;
      depth.gain.value = freq * (2 ** (vibrato / 1200) - 1);
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t0);
      lfo.stop(t1 + 0.05);
    }
    osc.connect(g).connect(this.input);
    osc.start(t0);
    osc.stop(t1 + 0.05);
  }
}
