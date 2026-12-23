/*
 * app.js: wires the pieces together.
 *
 *   AudioEngine (mic) → PitchDetector → PitchTracker → TunerView / GameView
 *                                                     → Visualizer
 */
import { AudioEngine } from './audio.js';
import { PitchTracker } from './tracker.js';
import { Visualizer, CAPTIONS } from './visual.js';
import { TunerView } from './tuner.js';
import { GameView } from './game.js';
import { settings, save, GATES } from './settings.js';
import { INSTRUMENTS, TRANSPOSITIONS } from './notes.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
/** Test mode: no microphone; tones are fed in with centsibleTest.inject(). */
const FAKE = params.has('fake');

// Optional links like ?i=guitar&t=dropd&a4=442 (handy for sharing a setup).
if (params.has('i') && INSTRUMENTS.some((x) => x.id === params.get('i'))) settings.instrument = params.get('i');
if (params.has('t')) settings.tunings[settings.instrument] = params.get('t');
if (params.has('a4')) {
  const v = Number(params.get('a4'));
  if (v >= 400 && v <= 480) settings.a4 = Math.round(v);
}

const tracker = new PitchTracker({ a4: settings.a4, gateDb: GATES[settings.sensitivity] });
let lastDet = null;
let activeTab = 'tuner';

const engine = new AudioEngine({ onFrame });
engine.muted = params.has('mute'); // for automated tests: analyse sounds without playing them aloud
const viz = new Visualizer($('#viz'));
const tuner = new TunerView({ settings, onPlay: (m) => engine.playNote(m, { a4: settings.a4, duration: 1.6, level: 0.32 }) });
const game = new GameView({ engine, tracker, settings, save, ensureMic: () => startAudio('mic') });
engine.onStateChange = (state) => {
  if (engine.running && state !== 'running') setStatusNote('Audio was paused by the system. Tap Start to listen again.');
};

function onFrame(det, t) {
  lastDet = det;
  const snap = tracker.update(det, t);
  if (activeTab === 'tuner') {
    tuner.render(snap, det, true, t);
    viz.push(snap.state === 'active' ? snap.pitch : null, t);
    drawViz(t, det);
  } else {
    game.onFrame(snap, det, t);
  }
}

function drawViz(t = performance.now(), det = lastDet) {
  viz.draw({ now: t, engine, det, flats: settings.accidentals === 'flats', zone: settings.zone, a4: settings.a4, running: engine.running });
}

function idleRender() {
  tuner.render(tracker.reset() || tracker.snapshot(), null, false, performance.now());
  drawViz();
}

// ------------------------------------------------------------ starting and stopping

const MIC_ERRORS = {
  NotAllowedError: 'Microphone access was blocked, so Centsible can\'t hear you. Allow the microphone for this site in your browser\'s settings, then tap Start again.',
  SecurityError: 'Microphone access was blocked, so Centsible can\'t hear you. Allow the microphone for this site in your browser\'s settings, then tap Start again.',
  NotFoundError: 'No microphone was found. Plug one in, or try on your phone.',
  OverconstrainedError: 'No suitable microphone was found. Plug one in, or try on your phone.',
  NotReadableError: 'The microphone is busy in another app. Close that app and try again.',
  InsecureContext: 'The microphone only works on a secure (https) page. Open Centsible from its https address.',
  NotSupportedError: 'This browser can\'t use the microphone here. Try a recent Chrome, Safari, Firefox or Edge.',
  NoWebAudio: 'This browser can\'t process audio. Try a recent Chrome, Safari, Firefox or Edge.',
};

/** @param {'mic'|'demo'} kind  @returns {Promise<boolean>} */
async function startAudio(kind) {
  const real = kind === 'mic' && FAKE ? 'virtual' : kind;
  if (engine.kind === real) return true;
  const err = $('#mic-error');
  err.hidden = true;
  try {
    await engine.start(real, { notes: tuner.demoNotes(), a4: settings.a4 });
  } catch (e) {
    engine.stop();
    err.textContent = MIC_ERRORS[e.name] || `Couldn't start the microphone (${e.message || e.name}).`;
    err.hidden = false;
    updateRunning();
    return false;
  }
  tracker.reset();
  tuner.demo = real === 'demo';
  tuner.stopped = false;
  updateRunning();
  return true;
}

function stopAudio(note) {
  game.stop();
  engine.stop();
  tuner.demo = false;
  tuner.stopped = true;
  updateRunning();
  idleRender();
  if (note) setStatusNote(note);
}

function setStatusNote(text) {
  $('#status .status-text').textContent = text;
}

function updateRunning() {
  const on = engine.running;
  $('#start-card').hidden = on;
  const toggle = $('#mic-toggle');
  toggle.hidden = !on;
  toggle.querySelector('span').textContent = engine.kind === 'demo' ? 'Stop demo' : 'Stop';
  if (!on) $('#dial').dataset.state = 'off';
}

$('#start-btn').addEventListener('click', () => startAudio('mic'));
$('#demo-btn').addEventListener('click', () => startAudio('demo'));
$('#mic-toggle').addEventListener('click', () => stopAudio());

// Privacy and battery: let go of the microphone when the app is in the background.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && engine.running) stopAudio('Paused while Centsible was in the background. Tap Start to listen again.');
});

// ------------------------------------------------------------ instrument and tuning

const instSelect = $('#instrument'), tuningSelect = $('#tuning');
instSelect.length = 0; // the "Loading…" line from the page
for (const inst of INSTRUMENTS) instSelect.add(new Option(inst.label, inst.id));
instSelect.value = settings.instrument;

function fillTunings() {
  const inst = INSTRUMENTS.find((i) => i.id === settings.instrument) || INSTRUMENTS[0];
  tuningSelect.replaceChildren(...inst.tunings.map((t) => new Option(t.label, t.id)));
  $('#tuning-field').hidden = inst.tunings.length === 0;
  if (inst.tunings.length) tuningSelect.value = tuner.tuning.id;
  $('#dial').closest('section').querySelector('.pickers').classList.toggle('single', !inst.tunings.length);
}

instSelect.addEventListener('change', () => {
  settings.instrument = instSelect.value;
  save();
  fillTunings();
  tuner.setInstrument();
  engine.setDemoNotes(tuner.demoNotes(), settings.a4);
  if (!engine.running) idleRender();
});
tuningSelect.addEventListener('change', () => {
  settings.tunings[settings.instrument] = tuningSelect.value;
  save();
  tuner.setInstrument();
  engine.setDemoNotes(tuner.demoNotes(), settings.a4);
});
fillTunings();

// ------------------------------------------------------------ A4 reference

function setA4(v) {
  settings.a4 = Math.max(400, Math.min(480, Math.round(v)));
  tracker.a4 = settings.a4;
  tracker.reset();
  $('#a4-value').textContent = settings.a4;
  engine.setDemoNotes(tuner.demoNotes(), settings.a4);
  save();
}
setA4(settings.a4);
for (const [id, step] of [['#a4-down', -1], ['#a4-up', 1]]) {
  const btn = $(id);
  let hold = 0, repeat = 0;
  btn.addEventListener('click', () => setA4(settings.a4 + step));
  // hold to keep stepping
  btn.addEventListener('pointerdown', () => {
    hold = setTimeout(() => (repeat = setInterval(() => setA4(settings.a4 + step), 90)), 450);
  });
  const end = () => { clearTimeout(hold); clearInterval(repeat); };
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointerleave', end);
  btn.addEventListener('pointercancel', end);
}

// ------------------------------------------------------------ picture

document.querySelectorAll('input[name="viz"]').forEach((input) => {
  input.checked = input.value === settings.viz;
  input.addEventListener('change', () => {
    settings.viz = input.value;
    save();
    setViz();
  });
});
function setViz() {
  viz.mode = settings.viz;
  $('#viz-caption').textContent = CAPTIONS[settings.viz];
  if (!engine.running) drawViz();
}
setViz();

// ------------------------------------------------------------ tabs

const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab, focus = false) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  activeTab = tab.id === 'tab-train' ? 'train' : 'tuner';
  if (activeTab === 'tuner') game.stop();
  tracker.reset();
  if (focus) tab.focus();
  if (activeTab === 'tuner' && !engine.running) idleRender();
  history.replaceState(null, '', activeTab === 'train' ? '#train' : location.pathname + location.search);
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (e) => {
    const k = e.key;
    let j = null;
    if (k === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (k === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (k === 'Home') j = 0;
    else if (k === 'End') j = tabs.length - 1;
    if (j !== null) { e.preventDefault(); selectTab(tabs[j], true); }
  });
});
if (location.hash === '#train') selectTab(tabs[1]);

document.addEventListener('keydown', (e) => {
  if (activeTab !== 'train' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, select, textarea, dialog')) return;
  const k = e.key.toLowerCase();
  if (k === 'r') game.replay();
  else if (k === 'h') game.hint();
  else if (k === 'n') game.skip();
});

// ------------------------------------------------------------ settings dialog

const dialog = $('#settings');
const transpose = $('#transpose');
for (const t of TRANSPOSITIONS) transpose.add(new Option(t.label, t.id));

function applyTheme() {
  const t = settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#101218' : '#f6f4ee'));
  viz.refreshColors();
  if (!engine.running) drawViz();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

$('#settings-btn').addEventListener('click', () => {
  dialog.querySelectorAll('input[name="theme"]').forEach((i) => (i.checked = i.value === settings.theme));
  dialog.querySelectorAll('input[name="accidentals"]').forEach((i) => (i.checked = i.value === settings.accidentals));
  transpose.value = settings.transpose;
  $('#zone').value = String(settings.zone);
  $('#sensitivity').value = settings.sensitivity;
  dialog.showModal();
});
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener('change', (e) => {
  const el = e.target;
  if (el.name === 'theme') { settings.theme = el.value; applyTheme(); }
  else if (el.name === 'accidentals') { settings.accidentals = el.value; tuner.setInstrument(); }
  else if (el.id === 'transpose') settings.transpose = el.value;
  else if (el.id === 'zone') { settings.zone = Number(el.value); tuner.setZone(settings.zone); }
  else if (el.id === 'sensitivity') { settings.sensitivity = el.value; tracker.gateDb = GATES[el.value]; }
  save();
  if (!engine.running) idleRender();
});

// ------------------------------------------------------------ offline support

if ('serviceWorker' in navigator && !params.has('nosw') && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode is a bonus */ });
}

// ------------------------------------------------------------ test hook

if (FAKE || params.has('dev')) {
  window.centsibleTest = {
    engine, tracker, game, tuner, settings,
    /** Sing into the virtual microphone: a MIDI number (< 128) or a frequency in Hz. */
    inject: (pitch, ms = 1500, opts = {}) => engine.inject(pitch < 128 ? settings.a4 * 2 ** ((pitch - 69) / 12) : pitch, ms, opts),
  };
}

idleRender();
