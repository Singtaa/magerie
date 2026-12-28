"""The short voice clips, said by Kokoro v1.0 am_michael (Apache 2.0 weights), 16 kHz mono:

    python make-clips.py <kokoro dir> [folder, default this one]

<kokoro dir> holds kokoro-v1.0.onnx and voices-v1.0.bin; needs kokoro_onnx and numpy."""
import os, sys, wave
import numpy as np
from kokoro_onnx import Kokoro

RATE = 16000
CLIPS = {
    # name: speed; quiet before, ms; the words, a number a pause of that many ms; quiet after
    "this-one-brighter": (1.0, 760, ["Make this one brighter."], 800),
    # Mageery: the voice then stresses the second syllable. Spelt Magerie it stresses the first,
    # and the transcriber that knows the names misses it.
    "magerie-names": (0.9, 40, ["Can you make Mageery open faster?", 250, "The Mageery board looks wrong.", 250, "Put it in O J Play."], 100),
    "magerie-first-syllable": (1.0, 40, ["Can you make Magerie open faster?", 350, "The Magerie board looks wrong."], 500),
}

home = sys.argv[1]
out = sys.argv[2] if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))
tts = Kokoro(os.path.join(home, "kokoro-v1.0.onnx"), os.path.join(home, "voices-v1.0.bin"))


def quiet(ms):
    return np.zeros(int(ms * RATE / 1000))


def speech(text, speed):
    s, rate = tts.create(text, voice="am_michael", speed=speed, lang="en-us")
    n = int(len(s) * RATE / rate)
    s = np.interp(np.arange(n) * rate / RATE, np.arange(len(s)), s)
    loud = np.nonzero(np.abs(s) > 0.01)[0]
    s = s[loud[0] : loud[-1] + 1]
    return s * 0.7 / np.abs(s).max()


for name, (speed, before, said, after) in CLIPS.items():
    x = np.concatenate([quiet(before), *(quiet(p) if isinstance(p, int) else speech(p, speed) for p in said), quiet(after)])
    with wave.open(os.path.join(out, name + ".wav"), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes((x * 32767).astype("<i2").tobytes())
    print(f"{name}: {len(x) / RATE:.2f} s")
