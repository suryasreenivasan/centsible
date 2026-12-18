"""End-to-end checks of the real app in headless Edge or Chrome.

Chromium can use a WAV file as a pretend microphone, so these tests go through the
whole path a phone would: permission, getUserMedia, Web Audio, the detector, the
tracker and what ends up on screen.

    python dev/e2e.py            # run the checks (exit code 0 = all passed)
    python dev/e2e.py --shots    # also save README screenshots to docs/screenshots/
"""
import argparse
import base64
import math
import os
import sys
import tempfile
import time
import wave

import numpy as np

from cdp import ROOT, Browser, serve

SR = 48000
RESULTS = []


def check(ok, text):
    RESULTS.append((bool(ok), text))
    print(("  PASS " if ok else "  FAIL ") + text, flush=True)
    return ok


# ---------------------------------------------------------------- test sounds

def formant(f, c, b):
    return c * c / math.sqrt((c * c - f * f) ** 2 + (b * f) ** 2)


TIMBRES = {
    "string": lambda k, fk: abs(math.sin(math.pi * k / 7)) / k ** 1.1,
    "bowed": lambda k, fk: 1 / k,
    "phoneBass": lambda k, fk: abs(math.sin(math.pi * k / 5)) / k / (1 + (150 / fk) ** 2),
    "voiceAh": lambda k, fk: (1 / k) * formant(fk, 730, 90) * formant(fk, 1090, 110) * formant(fk, 2440, 160),
}


def midi_freq(m, a4=440.0):
    return a4 * 2 ** ((m - 69) / 12)


def tone(f0, seconds, timbre, vibrato=None, pluck=None, rng=None):
    """f0 may be an array (one value per sample) for melodies."""
    n = int(SR * seconds)
    t = np.arange(n) / SR
    f = np.full(n, f0, dtype=float) if np.isscalar(f0) else f0
    if vibrato:
        f = f * 2 ** (vibrato[1] / 1200 * np.sin(2 * np.pi * vibrato[0] * t))
    phase = 2 * np.pi * np.cumsum(f) / SR
    x = np.zeros(n)
    k = 1
    fmin = float(np.min(f))
    while k * float(np.max(f)) < 0.45 * SR and k < 400:
        a = TIMBRES[timbre](k, k * fmin)
        if a > 1e-4:
            x += a * np.sin(k * phase + rng.uniform(0, 2 * np.pi))
        k += 1
    if pluck:
        period, decay = pluck
        tt = t % period
        x *= np.exp(-tt / decay) * np.minimum(1, tt / 0.004)
    return x


def write_wav(path, x, db=-20):
    x = x / (np.sqrt(np.mean(x ** 2)) + 1e-12) * 10 ** (db / 20)
    x += np.random.default_rng(3).normal(0, 10 ** (-75 / 20), len(x))  # a quiet room
    pcm = np.clip(x * 32767, -32768, 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def make_sounds(folder):
    rng = np.random.default_rng(1)
    s = {}
    s["guitar"] = os.path.join(folder, "guitar_A2_minus18.wav")
    write_wav(s["guitar"], tone(110 * 2 ** (-18 / 1200), 6, "string", pluck=(1.5, 1.0), rng=rng), db=-16)
    s["bass"] = os.path.join(folder, "bass_E1_plus6.wav")
    write_wav(s["bass"], tone(41.2034 * 2 ** (6 / 1200), 6, "phoneBass", pluck=(2.0, 1.4), rng=rng), db=-16)
    s["violin"] = os.path.join(folder, "violin_E5_minus4.wav")
    write_wav(s["violin"], tone(659.255 * 2 ** (-4 / 1200), 6, "bowed", vibrato=(5.5, 6), rng=rng), db=-22)
    # a singer warming up: A2 C3 E3 G3 C4 E4, 1.2 s each, with vibrato
    notes = [45, 48, 52, 55, 60, 64]
    f = np.concatenate([np.full(int(SR * 1.2), midi_freq(m)) for m in notes])
    s["voice"] = os.path.join(folder, "voice_scale.wav")
    write_wav(s["voice"], tone(f, len(f) / SR, "voiceAh", vibrato=(5.5, 20), rng=rng), db=-22)
    s["bflat"] = os.path.join(folder, "concert_Bb3_at_442.wav")
    write_wav(s["bflat"], tone(midi_freq(58, 442), 6, "bowed", rng=rng), db=-22)
    s["noise"] = os.path.join(folder, "room_noise.wav")
    noise = np.cumsum(rng.normal(0, 1, SR * 6)) * 0.02 + rng.normal(0, 1, SR * 6)  # hiss plus rumble
    write_wav(s["noise"], noise - np.convolve(noise, np.ones(400) / 400, mode="same"), db=-40)
    return s


# ---------------------------------------------------------------- helpers

READOUT = """(() => {
  const q = (s) => document.querySelector(s);
  const strings = [...document.querySelectorAll('#string-row .string')];
  return {
    state: q('#dial').dataset.state, tune: q('#dial').dataset.tune || null,
    note: q('#note .letter').textContent + q('#note .acc').textContent + q('#note .oct').textContent,
    cents: q('#cents').textContent, freq: q('#freq').textContent,
    status: q('#status .status-text').textContent, mode: q('#mode-line').textContent,
    string: strings.findIndex((b) => b.classList.contains('current')),
  };
})()"""

SAMPLE = """new Promise((res) => {
  const out = [], t0 = performance.now();
  const f = () => {
    const c = document.querySelector('#cents').textContent.replace('−', '-').replace('±', '');
    out.push({ cents: parseFloat(c), note: document.querySelector('#note').textContent, state: document.querySelector('#dial').dataset.state });
    if (performance.now() - t0 < %d) requestAnimationFrame(f); else res(out);
  };
  requestAnimationFrame(f);
})"""


def median(v):
    v = sorted(v)
    return v[len(v) // 2] if v else float("nan")


def fake_mic(wav):
    return ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={wav.replace(os.sep, '/')}"]


def open_app(browser, url, dark=False, phone=True):
    p = browser.page()
    if phone:
        p.viewport(390, 844, mobile=True, scale=2, dark=dark)
    else:
        p.viewport(1100, 900, mobile=False, scale=1, dark=dark)
    p.goto(url)
    return p


def errors(p):
    return [c for c in p.console if c[0] in ("error", "exception")]


# ---------------------------------------------------------------- scenarios

def tuner_scenario(base, wav, name, query, expect, shots=None, dark=False, wait=3.0, before_start=None):
    print(f"\n{name}", flush=True)
    with Browser(extra_args=fake_mic(wav)) as b:
        p = open_app(b, f"{base}/?mute&dev&{query}", dark=dark)
        if before_start:
            before_start(p)
        p.click("#start-btn")
        try:
            p.wait_for("document.querySelector('#dial').dataset.state === 'active'", timeout=10)
        except TimeoutError:
            check(False, f"{name}: no note detected from the fake microphone ({p.eval(READOUT)})")
            return
        time.sleep(wait)
        frames = p.eval(SAMPLE % 1500)
        r = p.eval(READOUT)
        expect(p, r, frames)
        if shots:
            p.screenshot(shots)
        check(not errors(p), f"{name}: no console errors {errors(p) or ''}")


def game_scenario(base, shots_dir=None):
    print("\nEar training (virtual microphone, tones injected through Web Audio)", flush=True)
    with Browser() as b:
        p = open_app(b, f"{base}/?fake&mute&dev#train")
        g = "window.centsibleTest.game"
        p.eval("(() => { const s = document.querySelector('#game-range'); s.value = 'mid'; s.dispatchEvent(new Event('change')); })()")
        p.eval("document.querySelector('input[name=game-mode][value=echo]').click()")
        p.click("#game-start")

        def wait_phase(phase, timeout=8):
            p.wait_for(f"{g}.phase === '{phase}'", timeout=timeout)

        def answer(offset, ms=1400, vibrato=0):
            target = p.eval(f"{g}.r.target")
            p.eval(f"window.centsibleTest.inject({target + offset}, {ms}, {{ vibrato: {vibrato} }})")
            return target

        # round 1: 12 cents sharp, with a little vibrato
        wait_phase("listen")
        target = answer(0.12, vibrato=10)
        wait_phase("result", timeout=4)
        rating = p.eval(f"{g}.el.card.dataset.rating")
        hist = p.eval("document.querySelector('#history li').lastElementChild.textContent")  # e.g. "+12¢ · Great"
        cents = float(hist.split("·")[0].strip().replace("−", "-").replace("¢", "").replace("+", "").replace("±", ""))
        check(rating in ("perfect", "great") and abs(cents - 12) <= 3, f"Echo: answer sung 12¢ sharp scored {cents:+.0f}¢, '{rating}'")
        if shots_dir:
            p.eval("window.scrollTo(0, document.querySelector('#prompt').getBoundingClientRect().top + scrollY - 70)")
            time.sleep(0.3)
            p.screenshot(os.path.join(shots_dir, "ear-training.png"))

        # round 2: a semitone and a half off
        wait_phase("listen", timeout=8)
        answer(1.5)
        wait_phase("result", timeout=4)
        check(p.eval(f"{g}.el.card.dataset.rating") == "miss" and p.eval(f"{g}.stats.streak") == 0, "Echo: answer 1.5 semitones off is a miss and resets the streak")

        # round 3: the app's own prompt leaks into the mic; it must not count as the answer
        wait_phase("prompt", timeout=8)
        answer(0, ms=1000)
        wait_phase("listen", timeout=4)
        time.sleep(1.2)
        check(p.eval(f"{g}.phase") == "listen", "Echo: the prompt itself, heard by the mic, is not taken as the answer")
        answer(-0.03)
        wait_phase("result", timeout=4)
        check(p.eval(f"{g}.el.card.dataset.rating") in ("perfect", "great"), "Echo: …and the real answer afterwards still scores")

        # octave below counts when "any octave" is on
        wait_phase("listen", timeout=8)
        answer(-12 + 0.04)
        wait_phase("result", timeout=4)
        check(p.eval(f"{g}.el.card.dataset.rating") in ("perfect", "great") and "lower" in p.eval(f"{g}.el.sub.textContent"),
              "Echo: an octave lower counts, and says so")

        # interval mode
        p.eval("document.querySelector('input[name=game-mode][value=interval]').click()")
        wait_phase("listen", timeout=8)
        r = p.eval(f"({{ mode: {g}.r.mode, root: {g}.r.root, target: {g}.r.target, name: {g}.r.interval.name, big: {g}.el.big.textContent }})")
        check(r["mode"] == "interval" and r["name"] in r["big"], f"Interval: prompt reads '{r['big']}'")
        answer(-0.05)
        wait_phase("result", timeout=4)
        check(p.eval(f"{g}.el.card.dataset.rating") in ("perfect", "great"), "Interval: the right note scores")

        # keyboard: R replays, N skips (and resets the streak)
        wait_phase("listen", timeout=8)
        p.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "r", "code": "KeyR", "text": "r"})
        check(p.eval(f"{g}.phase") == "prompt", "Keyboard: R plays the prompt again")
        streak_round = p.eval(f"{g}.roundNo")
        p.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "n", "code": "KeyN", "text": "n"})
        check(p.eval(f"{g}.roundNo") == streak_round + 1 and p.eval(f"{g}.stats.streak") == 0, "Keyboard: N skips to a new round")
        sc = p.eval("document.querySelector('#sc-hits').textContent")
        check(sc == "4/5", f"Scoreboard counts 4 hits out of 5 answers ({sc})")

        # accessibility tree, on both tabs: every control has a name, radios are named by their labels
        def controls():
            named, unnamed = {}, []
            for n in p.call("Accessibility.getFullAXTree")["nodes"]:
                role = n.get("role", {}).get("value")
                name = (n.get("name") or {}).get("value", "")
                if role in ("button", "radio", "checkbox", "combobox", "tab", "link", "spinbutton") and not n.get("ignored"):
                    named.setdefault(role, []).append(name)
                    if not name.strip():
                        unnamed.append(role)
            return named, unnamed

        named, unnamed = controls()
        radios = named.get("radio", [])
        check(not unnamed and {"Echo a note", "Sing an interval", "Up", "Down"} <= set(radios),
              f"Accessibility (training tab): all {sum(len(v) for v in named.values())} controls have names, e.g. {', '.join(radios[:4])} {unnamed or ''}")
        check(not errors(p), f"Ear training: no console errors {errors(p) or ''}")
        p.click("#tab-tuner")
        time.sleep(0.3)
        named, unnamed = controls()
        radios = named.get("radio", [])
        check(not unnamed and {"Pitch", "Wave", "Spectrum", "How it works"} <= set(radios),
              f"Accessibility (tuner tab): all {sum(len(v) for v in named.values())} controls have names, e.g. {', '.join(radios)} {unnamed or ''}")


def offline_scenario():
    print("\nOffline (service worker)", flush=True)
    server, base = serve()
    with Browser() as b:
        p = b.page()
        p.goto(f"{base}/")
        p.eval("navigator.serviceWorker.ready.then(() => true)")
        p.wait_for("!!navigator.serviceWorker.controller", timeout=10)
        server.shutdown()
        server.server_close()
        p.goto(f"{base}/")
        ok = p.eval("document.title.startsWith('Centsible') && document.querySelectorAll('#instrument option').length === 8")
        check(ok, "With the server switched off, the app still loads and runs from the service worker cache")


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", action="store_true", help="save README screenshots to docs/screenshots")
    ap.add_argument("--only", default="", help="comma-separated: guitar,bass,violin,voice,bflat,noise,game,offline")
    args = ap.parse_args()
    only = set(filter(None, args.only.split(",")))

    def want(name):
        return not only or name in only

    shots = os.path.join(ROOT, "docs", "screenshots") if args.shots else None
    if shots:
        os.makedirs(shots, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="centsible-sounds-")
    sounds = make_sounds(tmp)
    server, base = serve()
    t0 = time.time()
    try:
        def guitar(p, r, frames):
            c = median([f["cents"] for f in frames if f["state"] == "active"])
            check(r["string"] == 1 and r["note"].startswith("A") and abs(c + 18) <= 3, f"Guitar: A string found, reads {c:+.0f}¢ (played −18¢)")
            check("Flat" in r["status"] and "tune up" in r["status"], f"Guitar: says '{r['status']}'")
        if want("guitar"):
            tuner_scenario(base, sounds["guitar"], "Guitar, A string 18 cents flat (plucked)", "i=guitar&t=standard", guitar,
                           shots and os.path.join(shots, "tuner-guitar.png"))

        def bass(p, r, frames):
            c = median([f["cents"] for f in frames if f["state"] == "active"])
            check(r["string"] == 0 and abs(c - 6) <= 3, f"Bass through a phone-like mic: low E found, reads {c:+.0f}¢ (played +6¢)")
        if want("bass"):
            tuner_scenario(base, sounds["bass"], "Bass, low E (41 Hz) 6 cents sharp, weak fundamental", "i=bass&t=standard", bass)

        def violin(p, r, frames):
            c = median([f["cents"] for f in frames if f["state"] == "active"])
            check(r["string"] == 3 and r["tune"] == "in" and r["status"] == "In tune" and abs(c + 4) <= 2, f"Violin: E string, {c:+.0f}¢ (played −4¢), shows '{r['status']}'")
        if want("violin"):
            tuner_scenario(base, sounds["violin"], "Violin, E string 4 cents flat (bowed, vibrato)", "i=violin", violin,
                           shots and os.path.join(shots, "tuner-violin-dark.png"), dark=True)

        def voice(p, r, frames):
            summary = p.eval("document.querySelector('#range-summary').textContent")
            check("A2 to E4" in summary and "Baritone" in summary, f"Voice: range finder says '{summary}'")
            p.eval("document.querySelector('input[name=viz][value=trace]').click()")
            p.eval("document.querySelector('#ranges-card').scrollIntoView({block: 'start'}); window.scrollBy(0, -70)")
            time.sleep(0.5)
        if want("voice"):
            tuner_scenario(base, sounds["voice"], "Voice warming up: A2 C3 E3 G3 C4 E4 with vibrato", "i=voice", voice,
                           shots and os.path.join(shots, "voice-range.png"), wait=8.0)

        def set_bflat(p):
            p.click("#settings-btn")
            p.eval("(() => { const s = document.querySelector('#transpose'); s.value = 'Bb'; s.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('#settings').close(); })()")

        def transposed(p, r, frames):
            c = median([f["cents"] for f in frames if f["state"] == "active"])
            check(r["note"] == "C4" and abs(c) <= 2 and "442" in p.eval("document.querySelector('#a4-value').textContent"),
                  f"Clarinet (B♭) at A4 = 442: concert B♭3 shows written {r['note']}, {c:+.0f}¢")
        if want("bflat"):
            tuner_scenario(base, sounds["bflat"], "B♭ clarinet, A4 = 442 Hz", "i=chromatic&a4=442", transposed, before_start=set_bflat)

        if want("noise"):
            noise_scenario(base, sounds["noise"])

        if want("game"):
            game_scenario(base, shots)

        if shots and not only:
            view_shots(base, sounds["guitar"], shots)
    finally:
        server.shutdown()
    if want("offline"):
        offline_scenario()

    failed = [t for ok, t in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed in {time.time() - t0:.0f} s")
    return 1 if failed else 0


def noise_scenario(base, wav):
    print("\nRoom noise only", flush=True)
    with Browser(extra_args=fake_mic(wav)) as b:
        p = open_app(b, f"{base}/?mute&dev&i=chromatic&a4=440")
        p.click("#start-btn")
        p.wait_for("window.centsibleTest.engine.running", timeout=10)
        time.sleep(1)
        frames = p.eval(SAMPLE % 4000)
        states = {}
        for f in frames:
            states[f["state"]] = states.get(f["state"], 0) + 1
        shown = states.get("active", 0) + states.get("held", 0)
        check(frames and shown == 0 and states.get("idle", 0) == len(frames),
              f"Noise: listening for 4 s, no note shown in {len(frames)} frames {states}")


def view_shots(base, wav, folder):
    """Close-ups of the three explanatory views, for the README."""
    print("\nScreenshots of the views", flush=True)
    with Browser(extra_args=fake_mic(wav)) as b:
        p = open_app(b, f"{base}/?mute&dev&i=guitar&t=standard", phone=False)
        p.click("#start-btn")
        for mode in ("yin", "spectrum", "wave"):
            p.eval(f"document.querySelector('input[name=viz][value={mode}]').click()")
            time.sleep(1.2)
            rect = p.eval("(() => { const r = document.querySelector('.viz').getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, w: r.width, h: r.height }; })()")
            p.eval(f"window.scrollTo(0, {rect['y'] - 20})")
            time.sleep(0.2)
            data = p.call("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": True,
                          "clip": {"x": rect["x"], "y": rect["y"], "width": rect["w"], "height": rect["h"], "scale": 1.5}})["data"]
            with open(os.path.join(folder, f"view-{mode}.png"), "wb") as f:
                f.write(base64.b64decode(data))
    print(f"  saved to {folder}")


if __name__ == "__main__":
    sys.exit(main())
