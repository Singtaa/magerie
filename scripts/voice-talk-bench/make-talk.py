"""talk.json into a wav (16 kHz mono) and its truth, with a local voice (Kokoro v1.0):

  python make-talk.py <kokoro dir> <out.wav> [voice] [seed] [talk.json]

The truth: each thought's words and when it starts and ends, ms. Breaths, keys and a cough are made noise."""
import json, os, sys, wave
import numpy as np
from kokoro_onnx import Kokoro

RATE = 16000
home, out = sys.argv[1], sys.argv[2]
voice = sys.argv[3] if len(sys.argv) > 3 else "am_michael"
rng = np.random.default_rng(int(sys.argv[4]) if len(sys.argv) > 4 else 7)
tts = Kokoro(os.path.join(home, "kokoro-v1.0.onnx"), os.path.join(home, "voices-v1.0.bin"))
talk = json.load(open(sys.argv[5] if len(sys.argv) > 5 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "talk.json")))


def speech(text):
    s, rate = tts.create(text, voice=voice, speed=1.0, lang="en-gb" if voice.startswith("b") else "en-us")
    n = int(len(s) * RATE / rate)
    s = np.interp(np.arange(n) * rate / RATE, np.arange(len(s)), s)
    loud = np.nonzero(np.abs(s) > 0.01)[0]
    return s[loud[0] : loud[-1] + 1] * 0.6


def band(n, smooth):
    x = rng.normal(0, 1, n + smooth)
    return np.convolve(x, np.ones(smooth) / smooth, "valid")[:n] * smooth ** 0.5


def sound(kind, ms):
    """A quiet of `ms` with a breath, keys or a cough in it."""
    x = np.zeros(int(ms * RATE / 1000))
    if kind == "breath":
        n = int(0.38 * RATE)
        at = int(0.35 * RATE)
        x[at : at + n] += band(n, 6) * np.hanning(n) * 0.018
    elif kind == "typing":
        t = 0.5
        while t < ms / 1000 - 0.3:
            n = int(0.03 * RATE)
            at = int(t * RATE)
            x[at : at + n] += band(n, 2) * np.exp(-np.arange(n) / 90) * rng.uniform(0.05, 0.16)
            t += rng.uniform(0.09, 0.28) if rng.random() > 0.15 else rng.uniform(0.4, 0.9)
    elif kind == "cough":
        n = int(0.22 * RATE)
        at = int(0.8 * RATE)
        x[at : at + n] += band(n, 8) * np.exp(-np.arange(n) / 1200) * 0.2
    return x


parts, truth, at = [np.zeros(RATE // 2)], [], RATE // 2
for thought in talk["thoughts"]:
    start, words = at, []
    for piece in thought["say"]:
        x = np.zeros(int(piece * RATE / 1000)) if isinstance(piece, (int, float)) else speech(piece)
        if isinstance(piece, str):
            words.append(piece)
        parts.append(x)
        at += len(x)
    truth.append({"text": " ".join(words), "t0": start * 1000 / RATE, "t1": at * 1000 / RATE})
    gap = sound(thought.get("in"), thought["gap"])
    parts.append(gap)
    at += len(gap)
x = np.concatenate(parts)
x += rng.normal(0, 10 ** (-62 / 20), len(x))
with wave.open(out, "wb") as w:
    w.setparams((1, 2, RATE, 0, "NONE", ""))
    w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
json.dump({"thoughts": truth}, open(out[:-4] + ".truth.json", "w"), indent=1)
print(f"{out}: {len(x) / RATE:.1f} s, {len(truth)} thoughts")
