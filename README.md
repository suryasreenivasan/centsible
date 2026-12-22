# Centsible

**A pitch tuner and ear trainer that runs in your browser.** Tune a guitar, bass, ukulele, violin, viola, cello or your voice to the cent, then train your ear by singing notes and intervals back. It works on phones, installs as an app, and runs offline.

**Try it:** https://suryasreenivasan.github.io/centsible/

[![Centsible in 23 seconds: a guitar string tuned to the cent, a steady violin, a singer's range and an ear-training round](docs/trailer-preview.webp)](https://suryasreenivasan.github.io/#trailer-centsible)

**[▶ Watch the trailer with sound](https://suryasreenivasan.github.io/#trailer-centsible)** (23 seconds)

*Everything on the phone is the real app reacting to synthetic test sounds.*

> **Privacy:** the microphone is only used while the tuner or game is running. The sound is analysed on your device, in your browser, and is never recorded, saved or sent anywhere. Only your settings and best score are kept, in your browser's local storage.

<p>
  <img src="docs/screenshots/tuner-guitar.png" width="240" alt="Guitar tuner on a phone: the A string is selected, the needle points 18 cents flat and the status says Flat: tune up">
  <img src="docs/screenshots/tuner-violin-dark.png" width="240" alt="Violin tuner in dark mode showing E5 in tune with a green needle">
  <img src="docs/screenshots/ear-training.png" width="240" alt="Ear-training round: the answer was 12 cents sharp and rated Great">
</p>

## Features

- **Chromatic tuner:** note name, octave and a cents needle with a green "in tune" zone (±5¢ by default). The display is smoothed so it stays steady, but it jumps straight to a new note instead of sweeping across the dial.
- **Instrument presets:** guitar (standard, drop D, half step down, DADGAD, open G), bass (4- and 5-string, drop D), ukulele (standard, low G, baritone), violin, viola, cello and voice. The tuner picks the nearest string, ticks strings off once they're in tune, and plays a reference tone if you tap one.
- **Voice mode:** a range finder that tracks your lowest and highest steady notes and suggests the closest choir part.
- **Reference pitch** from A4 = 400 to 480 Hz (orchestras often use 442). Transposition for B♭, E♭ and F instruments.
- **Live views:** a pitch trace, the waveform, the spectrum, and a "How it works" view that shows the detector's own curve and the dip it picked.
- **Ear training:** *Echo* plays a note for you to sing or play back. *Intervals* names an interval up or down from a note. Answers are scored in cents, with streaks, hints and a best score. An answer an octave away counts if you like, so low and high voices can both play.
- Phone-first layout, light and dark themes, keyboard shortcuts, screen-reader labels and announcements, and an installable PWA that works offline.

## How it works

The microphone feeds Web Audio (with echo cancellation, noise suppression and auto-gain turned off, because those distort pitch). About 60 times a second the app takes the newest ~77 ms of sound and runs the **YIN** pitch detector ([de Cheveigné & Kawahara, 2002](http://audition.ens.fr/adc/pdf/2002_JASA_YIN.pdf)), written from scratch in [`js/pitch.js`](js/pitch.js):

1. **Clean up:** remove DC offset and apply a gentle 5 kHz low-pass filter.
2. **Difference function:** for every possible period τ, measure how different the signal is from itself shifted by τ. It's computed with an FFT, so one analysis takes about 1 ms.
3. **Normalise** (the "cumulative mean normalized difference"), so the true period shows up as a deep dip near 0 while its multiples stay higher.
4. **Pick the dip:** take the lowest point of the first region that falls below a threshold (0.12). Classic YIN takes the first local minimum, which noise ripples can fool.
5. **Refine** to a fraction of a sample by fitting a parabola to the whole valley around the dip, not just 3 points.

Then [`js/tracker.js`](js/tracker.js) makes the readout calm: it ignores frames that are too quiet or not periodic enough (the gate follows the room's noise floor), only starts a note once 3 estimates agree, takes the median of the last 5, and holds the last reading briefly after you stop.

<p>
  <img src="docs/screenshots/view-yin.png" width="400" alt="How it works view: the YIN curve with a deep dip at the period of the guitar's A string, below the threshold line">
  <img src="docs/screenshots/view-spectrum.png" width="400" alt="Spectrum view showing the harmonics of a plucked string">
</p>

**Why each step is there** (ablation on 144 tones at 48 kHz, worst error in cents):

| Variant | Clean | 20 dB SNR | 10 dB SNR |
|---|---|---|---|
| **Shipped** | **0.2** | **1.2** | **3.3** |
| Whole samples only (no refinement) | 21.6 | | |
| 3-point parabola instead of valley fit | | | 14.8 |
| Classic first-dip rule | | | 22.7 |
| No low-pass filter | 1.6 | | 1,200 (octave error) |

## Accuracy

There's no real microphone in the test setup, so the tests synthesise sounds and run them through the same detector the app uses. Each sound has a known pitch, and there are 11 timbres: sine, saw, square, triangle, pulse, plucked string, brass, clarinet, a bass through a phone-sized speaker (weak fundamental), and sung "ah" and "ee" vowels.

![Pitch error against frequency for 1,504 test tones, all within ±1.5 cents](docs/screenshots/accuracy.png)

| Test | Result |
|---|---|
| 1,504 clean tones, 40 Hz to 1.5 kHz, 44.1 and 48 kHz | all within ±5¢; worst 1.44¢, mean 0.08¢, no octave errors |
| 480 tones with noise at 20 dB SNR | worst 0.95¢ |
| Very quiet, very loud and DC-offset input | worst 0.38¢ |
| 10 dB SNR (very noisy), info only | 128/128 within ±5¢ |
| 27.5 to 40 Hz and 1.5 to 4.2 kHz, info only | 64/64 within ±5¢ |
| White, pink and brown noise at 3 levels, quiet tones, 60 Hz hum | no note shown |
| Tuner display | settles in ~33 ms, needle jitter ±0.01¢, no flicker on note changes or vibrato |

End-to-end, [`dev/e2e.py`](dev/e2e.py) drives the real app in headless Edge with WAV files as a pretend microphone: a guitar A string 18¢ flat, a 41 Hz bass, a violin with vibrato, a singer's scale (range finder), a B♭ clarinet at A4 = 442, room noise, full ear-training rounds, the accessibility tree, and loading offline from the service worker.

## Try it with a real instrument

The tests use synthetic sound, so here's what to check by ear:

1. **Guitar or ukulele:** tune each string, then compare with a clip-on tuner or tuning app. The two should agree within a couple of cents. Pluck one string at a time: it's a single-note tuner.
2. **Bass:** low E (41 Hz) and low B (31 Hz) are hard for phone mics. Play near the mic, or use the octave harmonic at the 12th fret.
3. **Voice:** pick *Voice*, sing a comfortable scale and watch the range finder. Then hold one note with and without vibrato: the needle should stay steady on the note's centre.
4. **Noise:** leave the tuner listening in a quiet room, then talk, clap or tap the table. Speech will show notes (it has pitch), but taps and room noise shouldn't.
5. **Ear training:** turn the volume up and play a few Echo rounds. If it ever takes the prompt itself as your answer, tell me which phone and browser.
6. **Install** it from the browser menu ("Add to Home Screen" / "Install app"), turn on airplane mode, and open it again.

## Run locally

No build step and no dependencies. Serve the folder over HTTP: microphones need `localhost` or HTTPS.

```sh
python dev/serve.py          # http://127.0.0.1:8840
```

Add `?fake` to the URL for a virtual microphone (handy without a mic), or press **No mic handy? Hear a demo** on the start card to hear a simulated guitar being tuned.

## Tests

```sh
python dev/run_tests.py      # synthetic-tone accuracy and logic tests in headless Edge/Chrome (~3.5 min)
python dev/e2e.py            # the real app with a fake microphone (~2.5 min)
```

You can also open `dev/test.html` in a browser to run the accuracy suite and see the chart. Running these needs Python 3 and Edge or Chrome (`e2e.py` also needs numpy).

## Project layout

```
index.html, css/, icons/     the app
js/pitch.js                  YIN pitch detector (FFT-based)
js/tracker.js                turns raw estimates into a steady readout
js/notes.js                  note names, instruments, tunings, voice ranges
js/train.js, js/game.js      ear-training rounds, scoring and UI
js/audio.js                  microphone, Web Audio, reference tones
js/tuner.js, js/visual.js    tuner dial, strings, live views
sw.js, manifest.webmanifest  offline support and install
dev/                         test harness, synthetic sounds, screenshots
```

## License

[MIT](LICENSE) © 2026 suryasreenivasan
