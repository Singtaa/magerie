#!/usr/bin/env python3
"""The plain round brush tips, one short formula each.

    python3 scripts/brush-textures/round_tips.py [folder, default assets]

r is the distance from the centre, 1 at the tile's edge.
"""

import sys

import numpy as np

from noise import clamp01, save, smoothstep, to_bytes

SIZE = 1024
_axis = (np.arange(SIZE) + 0.5) / SIZE * 2 - 1
X, Y = np.meshgrid(_axis, _axis)
r = np.hypot(X, Y)


def hard():
    """A disc with a one-pixel edge."""
    return clamp01((0.8 - r) * SIZE / 2 + 0.5)


def halftone():
    """A square grid of dots, 24 across, that shrink toward the rim."""
    pitch = 2 / 24
    cx, cy = (np.round(X / pitch) * pitch, np.round(Y / pitch) * pitch)
    out = np.zeros_like(r)
    # A large dot reaches into the next cell, so look at the neighbours too.
    for dx in (-pitch, 0, pitch):
        for dy in (-pitch, 0, pitch):
            radius = 0.75 * pitch * clamp01(1 - np.hypot(cx + dx, cy + dy))
            edge = clamp01((radius - np.hypot(X - cx - dx, Y - cy - dy)) * SIZE / 2 + 0.5)
            out = np.maximum(out, np.where(radius > 0, edge, 0))
    return out


PICTURES = {
    "hard.png": hard,
    "medium-hard.png": lambda: 1 - smoothstep(0.6, 0.9, r),
    "medium.png": lambda: 1 - smoothstep(0.3, 1, r),
    "point.png": lambda: 1 - smoothstep(0.1, 0.4, r),
    "soft.png": lambda: (1 + np.cos(np.pi * np.minimum(r, 1))) / 2,
    # Never more than 0.4 opaque: this tip is meant to build up slowly.
    "ultra-soft.png": lambda: 0.4 * clamp01(1 - r * r) ** 2,
    "glow.png": lambda: np.maximum(1 - smoothstep(0.05, 0.2, r), 0.2 * clamp01(1 - r) ** 3),
    "halftone.png": halftone,
}


if __name__ == "__main__":
    folder = sys.argv[1] if len(sys.argv) > 1 else "assets"
    for name, make in PICTURES.items():
        save(folder, "brush-shapes/" + name, to_bytes(make()))
