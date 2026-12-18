/*
 * game.js: the ear-training screen.
 *
 * Each round: play the prompt → listen (ignoring the app's own sound, which the
 * microphone can hear) → wait for a steady note → score it → next round.
 */
import { makeRound, scoreAnswer, AnswerCapture, INTERVALS, RANGES, TOLERANCES } from './train.js';
import { noteName, spokenNote } from './notes.js';

const $ = (s) => document.querySelector(s);
const RATING_TEXT = { perfect: 'Perfect!', great: 'Great!', good: 'Good', miss: 'Not quite' };
/** Extra time after a prompt ends before listening, for echoes in the room. */
const ECHO_MS = 350;

export class GameView {
  constructor({ engine, tracker, settings, save, ensureMic }) {
    Object.assign(this, { engine, tracker, settings, save, ensureMic });
    this.capture = new AnswerCapture();
    this.phase = 'idle';
    this.timer = 0;
    this.r = null;
    this.roundNo = 0;
    this.stats = { score: 0, streak: 0, hits: 0, total: 0, absCents: 0 };
    this.el = {
      card: $('#prompt'), step: $('#prompt-step'), big: $('#prompt-big'), sub: $('#prompt-sub'),
      mark: $('#rb-mark'), zone: $('#rb-zone'), level: $('#level-fill'), announcer: $('#game-announcer'),
      start: $('#game-start'), replay: $('#game-replay'), hint: $('#game-hint'), next: $('#game-next'), history: $('#history'),
    };
    this.buildControls();
    this.el.start.addEventListener('click', () => (this.phase === 'idle' ? this.start() : this.stop()));
    this.el.replay.addEventListener('click', () => this.replay());
    this.el.hint.addEventListener('click', () => this.hint());
    this.el.next.addEventListener('click', () => this.skip());
    this.renderScore();
    this.renderIdle();
  }

  get g() { return this.settings.game; }
  get flats() { return this.settings.accidentals === 'flats'; }
  get tolerance() { return (TOLERANCES.find((t) => t.id === this.g.tolerance) || TOLERANCES[1]).cents; }

  buildControls() {
    const g = this.g;
    const range = $('#game-range');
    for (const r of RANGES) range.add(new Option(r.label, r.id));
    range.value = g.range;
    range.addEventListener('change', () => { g.range = range.value; this.save(); });
    const tol = $('#game-tolerance');
    for (const t of TOLERANCES) tol.add(new Option(t.label, t.id));
    tol.value = g.tolerance;
    tol.addEventListener('change', () => { g.tolerance = tol.value; this.save(); });

    const chips = $('#interval-chips');
    for (const iv of INTERVALS) {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: iv.id, checked: g.intervals.includes(iv.id) });
      input.setAttribute('aria-label', iv.name);
      const span = document.createElement('span');
      span.textContent = iv.id;
      span.title = iv.name;
      label.append(input, span);
      chips.append(label);
      input.addEventListener('change', () => {
        g.intervals = [...chips.querySelectorAll('input:checked')].map((i) => i.value);
        this.save();
      });
    }
    document.querySelectorAll('input[name="game-mode"]').forEach((input) => {
      input.checked = input.value === g.mode;
      input.addEventListener('change', () => { g.mode = input.value; this.save(); this.syncMode(); if (this.phase !== 'idle') this.next(); });
    });
    document.querySelectorAll('input[name="game-dir"]').forEach((input) => {
      input.checked = input.value === g.direction;
      input.addEventListener('change', () => { g.direction = input.value; this.save(); });
    });
    const octave = $('#game-octave'), live = $('#game-live');
    octave.checked = g.anyOctave;
    live.checked = g.live;
    octave.addEventListener('change', () => { g.anyOctave = octave.checked; this.save(); });
    live.addEventListener('change', () => { g.live = live.checked; this.save(); this.el.card.classList.toggle('live', g.live && this.phase === 'listen'); });
    this.syncMode();
  }

  syncMode() {
    const interval = this.g.mode === 'interval';
    $('#interval-opts').hidden = !interval;
    this.el.hint.hidden = !interval;
    $('#mode-help').textContent = interval
      ? 'Centsible plays a starting note and names an interval. Sing or play the note that far away. It does not play the answer unless you ask for a hint.'
      : 'Centsible plays a note. Sing or play it back and hold it steady for a moment.';
  }

  async start() {
    const ok = await this.ensureMic();
    if (!ok) {
      this.setText('Microphone needed', 'Ear training listens to you sing or play. Allow the microphone and press Start again.', 'Can\'t hear you yet');
      return;
    }
    this.el.start.querySelector('span').textContent = 'Stop';
    this.el.start.querySelector('use').setAttribute('href', '#i-stop');
    this.el.start.classList.remove('primary');
    this.next();
  }

  stop() {
    clearTimeout(this.timer);
    this.phase = 'idle';
    this.r = null;
    this.el.start.querySelector('span').textContent = 'Start';
    this.el.start.querySelector('use').setAttribute('href', '#i-play');
    this.el.start.classList.add('primary');
    this.renderIdle();
  }

  next() {
    clearTimeout(this.timer);
    const g = this.g;
    const range = RANGES.find((r) => r.id === g.range) || RANGES[1];
    this.r = makeRound({ mode: g.mode, range, intervals: g.intervals, direction: g.direction }, Math.random, this.r);
    this.r.hinted = false;
    this.roundNo++;
    this.playPrompt();
  }

  playPrompt() {
    clearTimeout(this.timer);
    const r = this.r, a4 = this.settings.a4;
    this.phase = 'prompt';
    this.el.card.dataset.phase = 'prompt';
    delete this.el.card.dataset.rating;
    this.el.card.classList.remove('live');
    const played = this.engine.playNote(r.mode === 'echo' ? r.target : r.root, { a4, duration: 1.2 });
    this.ignoreUntil = played.end + ECHO_MS;
    if (r.mode === 'echo') {
      this.setText('Listen…', 'Centsible is playing a note. Get ready to sing or play it back.', `Round ${this.roundNo}`);
    } else {
      this.setText(`${cap(r.interval.name)} ${r.direction === 'up' ? 'up ↑' : 'down ↓'}`, `Here is your starting note: ${noteName(r.root, this.flats)}.`, `Round ${this.roundNo} · listen`);
    }
    this.setButtons(true);
    this.timer = setTimeout(() => this.listen(), Math.max(0, this.ignoreUntil - performance.now()));
  }

  listen() {
    const r = this.r;
    this.phase = 'listen';
    this.el.card.dataset.phase = 'listen';
    this.el.card.classList.toggle('live', this.g.live);
    this.tracker.reset();
    this.capture.reset();
    this.listenStart = performance.now();
    if (r.mode === 'echo') {
      this.setText('Sing it back', 'Hold the note steady for about half a second.', 'Your turn');
      this.say('Your turn. Sing or play the note back.');
    } else {
      const dir = r.direction === 'up' ? 'up' : 'down';
      const what = `${/^[aeiou]/i.test(r.interval.name) ? 'an' : 'a'} ${r.interval.name} ${dir}`; // "an octave up"
      this.setText(`Sing ${what}`, `from ${noteName(r.root, this.flats)}. Hold it steady for about half a second.`, 'Your turn');
      this.say(`Your turn. Sing ${what} from ${spokenNote(r.root, this.flats)}.`);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.phase === 'listen') this.el.sub.textContent = 'Still listening. Try one long, steady note, or press "Hear it again".';
    }, 7000);
  }

  /** Called every animation frame while the ear-training screen is open. */
  onFrame(snap, det, t) {
    if (this.phase !== 'listen') return;
    const level = det && Number.isFinite(det.db) ? Math.max(0, Math.min(1, (det.db + 70) / 50)) : 0;
    this.el.level.style.width = `${(level * 100).toFixed(0)}%`;
    const usable = t >= this.ignoreUntil && snap.state === 'active' ? snap.rawPitch : null;
    if (this.g.live && usable != null) this.placeMark(this.fold(usable - this.r.target) * 100);
    const got = this.capture.push(usable, t);
    if (got) this.finish(got);
  }

  fold(diff) {
    return this.g.anyOctave ? diff - 12 * Math.round(diff / 12) : diff;
  }

  finish(got) {
    clearTimeout(this.timer);
    const r = this.r, tol = this.tolerance;
    const s = scoreAnswer(got.pitch, r.target, { tolerance: tol, anyOctave: this.g.anyOctave });
    const st = this.stats;
    st.total++;
    st.absCents += Math.min(Math.abs(s.cents), 600);
    if (s.hit) {
      st.hits++;
      st.score += r.hinted ? Math.round(s.points / 2) : s.points + 10 * Math.min(st.streak, 10);
      if (!r.hinted) st.streak++;
    } else st.streak = 0;
    if (st.streak > this.settings.best) { this.settings.best = st.streak; this.save(); }
    this.phase = 'result';
    this.el.card.dataset.phase = 'result';
    this.el.card.dataset.rating = s.rating;
    this.el.card.classList.remove('live');
    this.placeMark(s.cents);
    const sung = noteName(Math.round(got.pitch), this.flats);
    const c = Math.round(s.cents);
    const centsText = `${c > 0 ? '+' : c < 0 ? '−' : '±'}${Math.abs(c)}¢`;
    const octaveNote = s.octaves && s.hit ? ` (${Math.abs(s.octaves)} octave${Math.abs(s.octaves) > 1 ? 's' : ''} ${s.octaves < 0 ? 'lower' : 'higher'}: that counts)` : '';
    const target = noteName(r.target, this.flats);
    const detail = s.hit
      ? `Target ${target}. You sang ${centsText}${octaveNote}.`
      : `Target ${target}. You sang ${sung} (${Math.abs(c) >= 100 ? (c / 100).toFixed(1) + ' semitones' : centsText}). Here's the target…`;
    this.setText(RATING_TEXT[s.rating], detail, `Round ${this.roundNo}${r.hinted ? ' · with hint' : ''}`);
    this.say(`${RATING_TEXT[s.rating]} Target ${spokenNote(r.target, this.flats)}. You were ${Math.abs(c)} cents ${c < 0 ? 'flat' : 'sharp'}.`);
    this.addHistory(target, centsText, s);
    this.renderScore();
    this.setButtons(true, 'Next');
    if (!s.hit) this.engine.playNote(r.target, { a4: this.settings.a4, duration: 1.0, delay: 0.5 });
    this.timer = setTimeout(() => this.next(), s.hit ? 2300 : 3800);
  }

  replay() {
    if (this.phase === 'idle' || !this.r) return;
    this.playPrompt();
  }

  hint() {
    if (this.phase === 'idle' || !this.r || this.r.mode !== 'interval') return;
    clearTimeout(this.timer);
    this.r.hinted = true;
    const played = this.engine.playNote(this.r.target, { a4: this.settings.a4, duration: 1.0 });
    this.ignoreUntil = played.end + ECHO_MS;
    this.phase = 'prompt';
    this.el.card.dataset.phase = 'prompt';
    this.setText(`That's ${noteName(this.r.target, this.flats)}`, 'Hint played (half points, the streak is paused). Now sing it.', `Round ${this.roundNo} · hint`);
    this.timer = setTimeout(() => this.listen(), Math.max(0, this.ignoreUntil - performance.now()));
  }

  skip() {
    if (this.phase === 'idle') return;
    if (this.phase !== 'result') {
      this.stats.streak = 0;
      this.renderScore();
    }
    this.next();
  }

  placeMark(cents) {
    const c = Math.max(-50, Math.min(50, cents));
    this.el.mark.style.left = `${50 + c}%`;
    const tol = Math.min(50, this.tolerance);
    this.el.zone.style.left = `${50 - tol}%`;
    this.el.zone.style.width = `${2 * tol}%`;
  }

  setText(big, sub, step) {
    this.el.big.textContent = big;
    this.el.sub.textContent = sub;
    if (step != null) this.el.step.textContent = step;
  }

  say(text) { this.el.announcer.textContent = text; }

  setButtons(active, nextLabel = 'Skip') {
    this.el.replay.disabled = !active;
    this.el.hint.disabled = !active || this.g.mode !== 'interval';
    this.el.next.disabled = !active;
    this.el.next.firstChild.textContent = `${nextLabel} `;
  }

  renderIdle() {
    this.el.card.dataset.phase = 'idle';
    delete this.el.card.dataset.rating;
    this.el.card.classList.remove('live');
    this.setText('Ear training', 'Press Start. You\'ll need your microphone; headphones help.', this.stats.total ? 'Paused' : 'Ready when you are');
    this.setButtons(false);
  }

  renderScore() {
    const st = this.stats;
    $('#sc-score').textContent = st.score;
    $('#sc-streak').textContent = st.streak;
    $('#sc-best').textContent = this.settings.best;
    $('#sc-hits').textContent = `${st.hits}/${st.total}`;
    $('#sc-avg').textContent = st.total ? `${Math.round(st.absCents / st.total)}¢` : '–';
  }

  addHistory(target, centsText, s) {
    const li = document.createElement('li');
    const a = document.createElement('span');
    a.textContent = `${this.r.mode === 'interval' ? `${this.r.interval.id} ${this.r.direction === 'up' ? '↑' : '↓'} → ` : ''}${target}`;
    const b = document.createElement('span');
    b.textContent = `${centsText} · ${RATING_TEXT[s.rating].replace('!', '')}`;
    b.className = s.hit ? 'h-hit' : 'h-miss';
    li.append(a, ' ', b); // the space keeps the two parts apart for screen readers
    this.el.history.prepend(li);
    while (this.el.history.children.length > 6) this.el.history.lastChild.remove();
  }
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);
