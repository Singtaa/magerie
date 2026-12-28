#!/usr/bin/env python3
"""Set A: the brush textures drawn from seeded noise, no source pictures.

    python3 scripts/brush-textures/set_a.py [folder, default assets]

A grain is levelled to a round mean and contrast: its mean scales a stroke's
opacity, so this keeps the brushes' settings in range. Each picture is judged
by the strokes it makes.
"""

import os
import sys

import numpy as np

from noise import Rand, band, clamp01, level, plane, ranks, save, smoothstep, to_bytes

GRAIN = "brush-grains/"
SHAPE = "brush-shapes/"


def graphite():
    """Drawing paper: a fine even tooth, with a slower rise and fall under it."""
    tooth = 0.6 * band(1024, 5, 14, 6081) + 0.3 * band(1024, 14, 34, 6082) + 0.1 * band(1024, 2, 5, 6083)
    return level(tooth, 0.6, 0.2)


def chalk_grain():
    """Rough board: a gritty tooth with worn patches a chalk skips over."""
    grit = 0.5 * band(1024, 3, 9, 6084) + 0.5 * (1 - np.abs(2 * band(1024, 6, 22, 6085) - 1))
    return level(ranks(0.62 * ranks(grit) + 0.38 * band(1024, 30, 140, 6086)), 0.6, 0.27)


def coarse_grain():
    """Coarse paper with few high points: a light touch leaves crumbs, and
    pressure fills them in."""
    x = 0.45 * band(1024, 3, 9, 6110) + 0.35 * band(1024, 9, 30, 6111) + 0.2 * band(1024, 40, 160, 6112)
    return level(ranks(x) ** 2.2, 0.3, 0.2)


def ink():
    """A wet blot: a rim that ran into the paper, thin patches where it dried."""
    u, v = plane(1024)
    d = np.hypot(u - 0.5, v - 0.5)
    ran = 0.6 * band(1024, 70, 260, 6090) + 0.4 * band(1024, 24, 80, 6091)
    dry = smoothstep(0.45, 0.95, 0.7 * band(1024, 60, 240, 6092) + 0.3 * band(1024, 20, 70, 6093))
    return to_bytes((1 - smoothstep(-0.01, 0.01, d + 0.2 * (ran - 0.5) - 0.34)) * (0.98 - 0.75 * dry))


def acrylic():
    """A flat bristle brush full of paint: fine hairs, ragged where it lifts."""
    size = 2048
    u, v = plane(size)
    hairs = 0.65 * band(size, 9, 40, 6094, stretch=40) + 0.35 * band(size, 4, 10, 6095, stretch=30)
    ends = 0.7 * band(size, 14, 60, 6096, stretch=9) + 0.3 * band(size, 80, 300, 6097)
    along = 1 - smoothstep(0, 0.03, np.abs(u - 0.5) + 0.16 * (ends - 0.5) - 0.32)
    across = 1 - smoothstep(0, 0.02, np.abs(v - 0.5) + 0.05 * (ends - 0.5) - 0.3)
    gaps = smoothstep(0.72, 0.9, hairs) * (0.35 + 0.65 * smoothstep(0.1, 0.36, np.abs(u - 0.5)))
    return to_bytes(along * across * (1 - 0.9 * gaps))


def weave():
    """Chalk pressed through a cloth: its threads' tops, broken by powder."""
    size = 2048
    u, v = plane(size)
    slack = 0.6 * (band(size, 60, 200, 6098) - 0.5)
    threads = 0.5 + 0.25 * (np.cos(2 * np.pi * (u * 64 + slack)) + np.cos(2 * np.pi * (v * 64 - slack)))
    tooth = 0.25 * threads + 0.25 * band(size, 16, 60, 6099) + 0.5 * band(size, 90, 400, 6100)
    d = np.hypot(u - 0.5, v - 0.5) + 0.1 * (band(size, 80, 400, 6101) - 0.5)
    press = 0.62 * (1 - smoothstep(0.2, 0.46, d))
    return to_bytes(smoothstep(1 - press, 1.08 - press, ranks(tooth)))


def charcoal():
    """A stick's press: crumbs with bare paper between them, fewer at the rim."""
    u, v = plane(1024)
    crumbs = ranks(0.65 * band(1024, 36, 150, 6104) + 0.35 * band(1024, 9, 36, 6105))
    d = np.hypot(u - 0.5, v - 0.5) + 0.1 * (band(1024, 60, 260, 6106) - 0.5)
    press = 0.6 * (1 - smoothstep(0.26, 0.45, d))
    return to_bytes(smoothstep(1 - press, 1.05 - press, crumbs))


def brick():
    """A flat pencil lead: a worn block, pitted, frayed along its edges."""
    u, v = plane(1024)
    fray = 0.6 * band(1024, 20, 90, 6107) + 0.4 * band(1024, 4, 14, 6108, stretch=3)
    edge = np.maximum(np.abs(u - 0.5) - 0.24, np.abs(v - 0.5) - 0.4) + 0.05 * (fray - 0.5)
    pits = smoothstep(0.93, 0.97, ranks(0.7 * band(1024, 4, 12, 6109) + 0.3 * band(1024, 40, 160, 6111)))
    return to_bytes((1 - smoothstep(-0.005, 0.005, edge)) * (1 - pits))


def water():
    """A drop of wash: soft clouds of pigment, a loose edge, fine settling."""
    u, v = plane(1024)
    loose = 0.7 * band(1024, 50, 220, 6112) + 0.3 * band(1024, 9, 40, 6113)
    d = np.hypot(u - 0.5, v - 0.5) + 0.13 * (loose - 0.5)
    inside = 1 - smoothstep(0.29, 0.4, d)
    clouds = 0.65 * band(1024, 60, 260, 6114) + 0.35 * band(1024, 18, 70, 6115)
    return to_bytes(inside * (0.42 + 0.4 * clouds + 0.14 * band(1024, 4, 12, 6116)))


def spray(seed, drops, spread, smallest, largest, haze):
    """Paint from a can: round drops around the centre, over a soft haze."""
    size, r = 1024, Rand(seed)
    u, v = plane(size)
    d = np.hypot(u - 0.5, v - 0.5)
    dry = 1 - haze * np.exp(-((d / spread) ** 2))
    for a, b, c, e in r.many(drops * 4).reshape(-1, 4):
        # Box-Muller: most drops near the centre, a few far out.
        reach, turn = spread * np.sqrt(-np.log(1 - a)), 2 * np.pi * b
        if reach > 0.46:
            continue
        x, y = (0.5 + reach * np.cos(turn)) * size, (0.5 + reach * np.sin(turn)) * size
        radius = smallest + (largest - smallest) * c ** 6
        x0, y0, n = int(x - radius) - 1, int(y - radius) - 1, int(2 * radius) + 4
        yy, xx = np.mgrid[y0:y0 + n, x0:x0 + n]
        dry[y0:y0 + n, x0:x0 + n] *= 1 - (0.4 + 0.6 * e) * clamp01(radius + 0.5 - np.hypot(xx - x, yy - y))
    return to_bytes((1 - dry) * (1 - smoothstep(0.42, 0.49, d)))


def spray_fine():
    return spray(6102, drops=16000, spread=0.2, smallest=0.6, largest=4, haze=0.35)


def spray_medium():
    return spray(6103, drops=5000, spread=0.22, smallest=1.2, largest=11, haze=0.45)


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
    folder = sys.argv[1] if len(sys.argv) > 1 else "assets"
    for name, make in PICTURES.items():
        save(folder, name, make())
