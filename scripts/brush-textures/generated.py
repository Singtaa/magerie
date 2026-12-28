#!/usr/bin/env python3
"""Most of the set Magerie ships: pictures an image model made from words alone.
The other three come from mix.py.

    python3 -I scripts/brush-textures/generated.py <takes> [folder, default assets]

<takes> holds the model's own files and takes.json
(prompt, model, date and sha256 of each); neither is in this repository. Here a
take becomes a brush picture: one channel, the brush's size, a black ground for
a tip, no seam for a grain. Also writes each picture's origin into
assets/brush-pictures.json when it draws into assets.
"""

import hashlib
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.special import erfinv

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from noise import clamp01, level, plane, ranks, save, smoothstep, to_bytes  # noqa: E402

LIST = "assets/brush-pictures.json"
GRAIN = "brush-grains/"
SHAPE = "brush-shapes/"
FULL = 2048
takes = ""


def scaled(x, high, wide):
    return np.asarray(Image.fromarray((x * 255).astype(np.uint8)).resize((wide, high), Image.LANCZOS), float) / 255


def take(name, size):
    """The model's picture in grey, 0 to 1, shrunk to `size` pixels."""
    with Image.open(os.path.join(takes, name + ".jpg")) as image:
        return np.asarray(image.convert("L").resize((size, size), Image.LANCZOS), float) / 255


def tooth(name, across=1.0, reach=80, coats=1, size=1024, seam=128):
    """A take's relief that repeats with no seam: each far edge fades into what lies
    before the near one. `across` above 1 shrinks the tooth, below 1 enlarges
    it. Light and shade wider than `reach` pixels go. `coats` adds the grain to
    itself, a quarter turn each time, so no light from one side stays."""
    whole = size + seam
    x = take(name, max(whole, round(whole / across)))[:whole, :whole]
    x = erfinv(2 * ranks(x - gaussian_filter(x, reach, mode="mirror")) - 1)
    w = np.arange(seam) / seam
    norm = np.sqrt(w * w + (1 - w) ** 2)
    for _ in range(2):
        fade = (x[:seam] * w[:, None] + x[size:] * (1 - w[:, None])) / norm[:, None]
        x = np.concatenate([fade, x[seam:size]]).T
    return sum(np.rot90(x, k) for k in range(coats))


def grain(name, mean, contrast, power=1.0, **relief):
    return level(ranks(tooth(name, **relief)) ** power, mean, contrast)


def patchy(name, fine, wide, soft, smooth, much, start):
    """Fine tooth, softened by `soft` pixels, with slow patches of light and dark
    under it: the same take larger, blurred by `smooth`, `much` as strong and
    moved by `start` so the two never line up. `fine` and `wide` go to tooth()."""
    x = gaussian_filter(normal(tooth(name, coats=4, **fine)), soft, mode="wrap")
    y = normal(gaussian_filter(tooth(name, coats=4, **wide), smooth, mode="wrap"))
    return x / x.std() + much * np.roll(y, start, (0, 1))


def normal(x):
    """The same order of light and dark, spread as a bell curve of width 1."""
    return np.sqrt(2) * erfinv(2 * ranks(x) - 1)


def paper(name, mean, contrast, **patches):
    x = patchy(name, **patches)
    return level(0.5 + 0.2 * np.clip(x / x.std(), -2.6, 2.6), mean, contrast)


def crumbs(name, mean, contrast, power, **patches):
    """Mostly pale, with a soft step to a few dark crumbs."""
    return level(ranks(patchy(name, **patches)) ** power, mean, contrast)


def tip(name, size=1024, black=0.06, white=0.9, coats=1, shape=None, fill=0.86):
    """A tip on a black ground, centred, its mark `fill` of the picture. `coats` lays the picture over itself, a
    quarter turn each time; `shape` works on the mark and where it is."""
    x = clamp01((take(name, FULL) - black) / (white - black))
    x = 1 - np.prod([1 - np.rot90(x, k) for k in range(coats)], axis=0)
    mark = gaussian_filter(x, 6) > 0.08
    if shape:
        x = shape(x, mark)
    rows, cols = np.flatnonzero(mark.any(1)), np.flatnonzero(mark.any(0))
    high, wide = rows[-1] - rows[0] + 1, cols[-1] - cols[0] + 1
    side = round(max(high, wide) / fill)
    y, z = rows[0] + high // 2 + side // 2, cols[0] + wide // 2 + side // 2
    x = scaled(np.pad(x, side)[y : y + side, z : z + side], size, size)
    u, v = plane(size)
    return to_bytes(x * (1 - smoothstep(0.47, 0.495, np.maximum(np.abs(u - 0.5), np.abs(v - 0.5)))))


def pressed(x, mark, relief, bare, down=1.0, across=1.0):
    """A lit surface as a print: light and shade wider than `relief` pixels go,
    and the lowest `bare` part leaves no paint. The middle is enlarged (`down`,
    `across`) inside the same outline, so its tooth shows on a small brush."""
    high, wide, mid = round(FULL / down / 2), round(FULL / across / 2), FULL // 2
    x = scaled(x[mid - high : mid + high, mid - wide : mid + wide], FULL, FULL)
    fine = x - gaussian_filter(x, relief)
    place = np.searchsorted(np.sort(fine[mark]), fine) / mark.sum()
    inside = clamp01(gaussian_filter(mark.astype(float), 8) * 1.6 - 0.3)
    return inside * smoothstep(bare - 0.06, bare + 0.06, place)


def bites(x, mark, reach):
    """The mark's own light and dark, in pieces up to `reach` pixels; 1 is one
    standard deviation."""
    inside = mark.astype(float)
    mean = lambda r: gaussian_filter(x * inside, r) / (gaussian_filter(inside, r) + 1e-3)  # noqa: E731
    b = mean(reach / 8) - mean(reach)
    return b / b[mark].std()


def crumbled(x, mark, soft, eaten):
    """The rim fades over about `soft` pixels, and the mark's own light and dark
    bite into it."""
    rim = gaussian_filter(mark.astype(float), soft)
    fade = smoothstep(0.52, 0.85, rim)
    rim += eaten * 2 * rim * (1 - rim) * bites(x, mark, 70)
    return x * mark * smoothstep(0.45, 0.9, rim) * fade


def torn(x, mark, soft, by, reach):
    """The mark's own light and dark decide where the outline runs, so a round
    mark is round no more."""
    rim = gaussian_filter(mark.astype(float), soft)
    return x * mark * smoothstep(0.0, 0.3, rim - 0.72 + by * bites(x, mark, reach))


# Each picture: the take, then what makes it.
PICTURES = {
    GRAIN + "graphite.jpg": ("graphite-2", lambda t: paper(t, 0.61, 0.18, fine={"across": 1.25}, wide={"across": 0.3, "reach": 200}, soft=0.5, smooth=14, much=0.5, start=(77, 650))),
    GRAIN + "charcoal.jpg": ("charcoal-coarse-3", lambda t: grain(t, 0.6, 0.27, across=1.4, reach=14, coats=4)),
    GRAIN + "charcoal_coarse.jpg": ("charcoal-coarse-2", lambda t: crumbs(t, 0.3, 0.15, 1.8, fine={"across": 1.25, "reach": 9}, wide={"across": 0.8, "reach": 30}, soft=0.45, smooth=2, much=0.4, start=(211, 433))),
    SHAPE + "brick-1.png": ("pencil-tip-2", lambda t: tip(t, white=0.8, fill=0.8)),
    SHAPE + "charcoal_1.png": ("charcoal-tip-1", lambda t: tip(t, fill=0.95, shape=lambda x, m: crumbled(pressed(x, m, 90, 0.38, 2.4, 2.4), m, 170, 0.8))),
    SHAPE + "ink.jpg": ("ink-tip-1", lambda t: tip(t, fill=0.8)),
    SHAPE + "spray-fine.jpg": ("spray-fine-tip-2", lambda t: tip(t, black=0.02, white=0.55, fill=0.95)),
    SHAPE + "spray-medium.jpg": ("spray-coarse-tip-2", lambda t: tip(t, black=0.02, white=0.32, coats=4, fill=1.15)),
    SHAPE + "chalk-dots.png": ("chalk-tip-3", lambda t: tip(t, size=2048, fill=1.0, shape=lambda x, m: torn(pressed(x, m, 200, 0.38, 6, 6), m, 300, 0.13, 110))),
}


def main():
    global takes
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    takes = sys.argv[1]
    folder = sys.argv[2] if len(sys.argv) > 2 else "assets"
    with open(os.path.join(takes, "takes.json")) as f:
        origin = {t["file"]: t for t in json.load(f)}
    with open(LIST) as f:
        known = json.load(f)
    for name, (picked, make) in PICTURES.items():
        file = picked + ".jpg"
        with open(os.path.join(takes, file), "rb") as f:
            if hashlib.sha256(f.read()).hexdigest() != origin[file]["sha256"]:
                sys.exit(f"{file} is not the file the model made")
        save(folder, name, make(picked))
        entry = known["pictures"].setdefault("assets/" + name, {})
        entry["licence"] = "generated"
        entry["source"] = f"scripts/brush-textures/generated.py, from the take {picked}: words only, no picture given to the model"
        entry["made"] = {"model": origin[file]["modelReported"], "at": origin[file]["madeAt"][:10], "prompt": origin[file]["prompt"], "sha256": origin[file]["sha256"]}
    if folder == "assets":
        with open(LIST, "w") as f:
            f.write(json.dumps(known, indent=4, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
