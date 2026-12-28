#!/usr/bin/env python3
"""Set B: the brush textures cut from scanned real surfaces.

    python3 -I scripts/brush-textures/set_b.py <scans> [folder, default assets]

<scans> holds one unzipped 2K-JPG folder per name in SCANS, from
https://ambientcg.com/a/<name>, all CC0 1.0 (https://docs.ambientcg.com/license/).
Nothing is measured from any other brush picture.
"""

import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.special import erfinv

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from noise import clamp01, level, plane, ranks, save, smoothstep, to_bytes  # noqa: E402

GRAIN = "brush-grains/"
SHAPE = "brush-shapes/"
SCANS = {
    "Paper001": "Displacement",
    "PaintedPlaster017": "Displacement",
    "Plaster001": "Displacement",
    "Plaster002": "Displacement",
    "Rust004": "Displacement",
    "Fabric030": "Displacement",
    "SurfaceImperfections001": "Opacity",
    "Smear001": "Roughness",
}
scans = ""


def whole(name):
    path = os.path.join(scans, name, f"{name}_2K-JPG_{SCANS[name]}.jpg")
    with Image.open(path) as image:
        return np.asarray(image.convert("L"), float)


def scan(name, size=1024):
    """A square of the scan, shrunk by a whole number so its tooth stays crisp."""
    x = whole(name)
    k = min(x.shape) // size
    return x[: size * k, : size * k].reshape(size, k, size, k).mean((1, 3))


def tile(name, reach, left=0, size=1024, seam=128):
    """A square of the scan's tooth, as a bell curve, that repeats with no seam:
    each far edge fades into what lies before the near one. Dividing by the
    weights' length keeps the tooth as strong in the fade as beside it. A scan
    exactly `size` long on one side already repeats that way."""
    x = bell(whole(name), reach)[: size + seam, left : left + size + seam]
    w = np.arange(seam) / seam
    norm = np.sqrt(w * w + (1 - w) ** 2)
    for _ in range(2):
        if x.shape[0] > size:
            fade = (x[:seam] * w[:, None] + x[size:] * (1 - w[:, None])) / norm[:, None]
            x = np.concatenate([fade, x[seam:size]])
        x = x.T
    return x


def even(x, reach=0):
    """The surface's heights as ranks, 0 to 1, each as common as the next.
    `reach` first drops every slope wider than that many pixels. The edges
    wrap, so a scan that tiles still does."""
    if reach:
        x = x - gaussian_filter(x, reach, mode="wrap")
    return ranks(x)


def loose(name, reach, left, turn=512):
    """The scan's tooth laid over itself a quarter turn round, so its grain
    runs no single way."""
    x = tile(name, reach, left)
    return x + np.roll(x.T[::-1], turn, axis=(0, 1))


def bell(x, reach=0):
    """Ranks spread as a bell curve: most of the surface at mid height."""
    return erfinv(2 * even(x, reach) - 1)


def far(size=1024, bend=None, amount=0.0):
    """Distance from the centre, 0.5 at the edge, bent by a scan."""
    u, v = plane(size)
    d = np.hypot(u - 0.5, v - 0.5)
    return d if bend is None else d + amount * (bend - 0.5)


def graphite():
    """Drawing paper's own tooth."""
    return level(0.5 + tile("Paper001", 24) / 8, 0.6, 0.2)


def chalk_grain():
    """Rough painted plaster: grit a chalk catches on, with worn patches."""
    x = 0.7 * ranks(loose("PaintedPlaster017", 5, 850)) + 0.3 * ranks(loose("Paper001", 60, 600))
    return level(ranks(x), 0.6, 0.27)


def coarse_grain():
    """Coarse paper with few high points: a light touch leaves crumbs."""
    x = 0.65 * ranks(loose("Paper001", 7, 880)) + 0.35 * ranks(loose("PaintedPlaster017", 20, 200))
    return level(ranks(x) ** 2.2, 0.3, 0.2)


def charcoal():
    """A stick pressed on rust: only the high lumps mark, fewer at the rim."""
    lumps = even(gaussian_filter(scan("Rust004"), 9, mode="wrap"), 60)
    tooth = even(0.7 * lumps + 0.3 * even(gaussian_filter(scan("PaintedPlaster017"), 2, mode="wrap"), 20))
    press = 0.6 * (1 - smoothstep(0.26, 0.45, far(bend=lumps, amount=0.08)))
    return to_bytes(smoothstep(1 - press, 1.05 - press, tooth))


def brick():
    """A flat pencil lead: a block frayed and pitted by plaster."""
    u, v = plane(1024)
    fray = even(gaussian_filter(scan("Plaster002"), 3, mode="wrap"), 50)
    edge = np.maximum(np.abs(u - 0.5) - 0.24, np.abs(v - 0.5) - 0.4) + 0.05 * (fray - 0.5)
    pits = smoothstep(0.93, 0.97, even(scan("Rust004"), 12))
    return to_bytes((1 - smoothstep(-0.005, 0.005, edge)) * (1 - pits))


def ink():
    """A blot on plaster: a rim that ran into the hollows, thin where it dried."""
    run = even(gaussian_filter(scan("Plaster002"), 9, mode="wrap"), 80)
    dry = smoothstep(0.5, 0.95, even(gaussian_filter(scan("Plaster001"), 9, mode="wrap"), 60))
    d = far(bend=run, amount=0.16)
    return to_bytes((1 - smoothstep(0.325, 0.345, d)) * (0.98 - 0.65 * dry))


def acrylic():
    """One real swipe of thick paint, bristle marks and all."""
    swipe = whole("Smear001")
    x = np.zeros((2048, 2048))
    top = (2048 - swipe.shape[0]) // 2
    x[top : top + swipe.shape[0], : swipe.shape[1]] = swipe
    x = (x - np.percentile(x, 1)) / (np.percentile(x, 99) - np.percentile(x, 1))
    return to_bytes(smoothstep(0.08, 0.6, x))


def weave():
    """Chalk dragged on cloth: the threads' tops, and lumps between them."""
    cloth = even(scan("Fabric030", 2048), 24)
    lumps = even(np.kron(gaussian_filter(scan("Rust004"), 8, mode="wrap"), np.ones((2, 2))), 160)
    press = 0.75 * (1 - smoothstep(0.22, 0.44, far(2048, lumps, 0.1)))
    return to_bytes(smoothstep(1.05 - press, 1.15 - press, 0.75 * cloth + 0.3 * lumps))


def water():
    """A wash that dried on plaster: soft blooms and a little settled pigment."""
    blooms = even(gaussian_filter(scan("Plaster002"), 6, mode="wrap"), 80)
    d = far(bend=even(gaussian_filter(scan("Plaster002"), 10, mode="wrap"), 120), amount=0.13)
    inside = 1 - smoothstep(0.29, 0.4, d)
    return to_bytes(inside * (0.4 + 0.42 * blooms + 0.14 * even(scan("Paper001"), 6)))


def spray(name, reach, spread, haze):
    """Spatter: a scan's highest specks, let through less and less outward."""
    specks = even(scan(name), reach)
    d = far()
    fall = np.exp(-((d / spread) ** 2))
    dots = smoothstep(0, 0.05, specks - (1 - 0.8 * fall))
    return to_bytes((1 - (1 - dots) * (1 - haze * fall)) * (1 - smoothstep(0.42, 0.49, d)))


def spray_fine():
    return spray("Paper001", 3, 0.24, 0.4)


def spray_medium():
    return spray("SurfaceImperfections001", 12, 0.26, 0.45)


PICTURES = {
    GRAIN + "graphite.jpg": graphite,
    GRAIN + "charcoal.jpg": chalk_grain,
    GRAIN + "charcoal_coarse.jpg": coarse_grain,
    SHAPE + "brick-1.png": brick,
    SHAPE + "ink.jpg": ink,
    SHAPE + "acrylic-smear.jpg": acrylic,
    SHAPE + "chalk-dots.png": weave,
    SHAPE + "charcoal.jpg": charcoal,
    SHAPE + "water-blotch-1.jpg": water,
    SHAPE + "spray-fine.jpg": spray_fine,
    SHAPE + "spray-medium.jpg": spray_medium,
}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    scans = sys.argv[1]
    folder = sys.argv[2] if len(sys.argv) > 2 else "assets"
    for name, make in PICTURES.items():
        save(folder, name, make())
