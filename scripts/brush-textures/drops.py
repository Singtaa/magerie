"""The wet brushes' pictures, drawn drop by drop from seeded numbers. mix.py draws them."""

import os
import sys

import numpy as np
from scipy.signal import fftconvolve

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from noise import clamp01, plane, smoothstep, to_bytes  # noqa: E402


def ink():
    """A full wet drop: a clean edge that wanders a little, two thinner pools inside."""
    u, v = plane(1024)
    turn = np.arctan2(v - 0.5, u - 0.5)
    rand = np.random.Generator(np.random.PCG64(6140))
    wander = sum(np.cos(k * turn + 2 * np.pi * rand.random()) * 0.007 / (k - 1) ** 0.7 for k in range(2, 9))
    pools = sum(np.exp(-((((u - x) / a) ** 2 + ((v - y) / b) ** 2) ** 2)) for x, y, a, b in ((0.4, 0.37, 0.06, 0.035), (0.6, 0.6, 0.035, 0.07)))
    return to_bytes((1 - smoothstep(-0.003, 0.003, np.hypot(u - 0.5, v - 0.5) + wander - 0.39)) * (1 - 0.12 * pools))


def disc(radius):
    """A round drop on the doubled grid, its edge one pixel soft."""
    n = int(np.ceil(radius)) + 1
    y, x = np.mgrid[-n : n + 1, -n : n + 1]
    return clamp01(radius + 0.5 - np.hypot(x, y))


def spatter(seed, sizes, mist, size=1024):
    """Drops thrown at the centre. `sizes` lists (radius in pixels, how many,
    how far they spread); the finest go down as `mist`, (strength, spread)."""
    rand = np.random.Generator(np.random.PCG64(seed))
    full = size * 2
    bare = np.ones((full, full))
    for radius, count, spread in sizes:
        far, turn = spread * np.sqrt(-2 * np.log(1 - rand.random(count))), 2 * np.pi * rand.random(count)
        x, y = (0.5 + far * np.cos(turn)) * full, (0.5 + far * np.sin(turn)) * full
        on = (x >= 0) & (x < full) & (y >= 0) & (y < full)
        at = np.zeros((full, full))
        np.add.at(at, (y[on].astype(int), x[on].astype(int)), 1)
        bare *= 1 - clamp01(fftconvolve(at, disc(radius * 2), mode="same"))
    inked = 1 - bare.reshape(size, 2, size, 2).mean((1, 3))
    u, v = plane(size)
    d = np.hypot(u - 0.5, v - 0.5)
    inked = 1 - (1 - inked) * (1 - mist[0] * np.exp(-((d / mist[1]) ** 2) / 2))
    return to_bytes(inked * (1 - smoothstep(0.44, 0.495, np.maximum(np.abs(u - 0.5), np.abs(v - 0.5)))))


def spray_fine():
    """A fine can held close: dense dust, thinning out evenly."""
    return spatter(6156, [(0.6, 90000, 0.18), (0.9, 30000, 0.17), (1.4, 5200, 0.18), (2.1, 500, 0.2)], (0.5, 0.13))


def spray_medium():
    """A spluttering can: round drops of many sizes over the dust."""
    return spatter(6151, [(0.8, 26000, 0.17), (1.4, 13000, 0.165), (2.2, 5600, 0.165), (3.4, 1700, 0.17), (5.0, 420, 0.18), (7.0, 80, 0.18)], (0.5, 0.11))
