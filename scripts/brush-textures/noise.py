"""Seeded noise, levels and the picture writer the brush texture sets share."""

import os

import numpy as np
from PIL import Image


class Rand:
    """mulberry32: the same seed gives the same numbers on every machine."""

    def __init__(self, seed):
        self.a = seed & 0xFFFFFFFF

    def __call__(self):
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        a = self.a
        t = ((a ^ (a >> 15)) * (a | 1)) & 0xFFFFFFFF
        t = ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF) ^ t
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    def many(self, n):
        return np.fromiter((self() for _ in range(n)), float, n)


def clamp01(x):
    return np.clip(x, 0.0, 1.0)


def smoothstep(e0, e1, x):
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3 - 2 * t)


def ranks(x):
    """Each value's place in the order, 0 to 1: every level as common as the next."""
    out = np.empty(x.size)
    out[np.argsort(x, axis=None, kind="stable")] = (np.arange(x.size) + 0.5) / x.size
    return out.reshape(x.shape)


def band(size, finest, coarsest, seed, turn=0.0, stretch=1.0):
    """Noise with bumps between two widths in pixels, as ranks. It repeats with
    no seam and has no lattice. `stretch` draws the bumps out along `turn`."""
    white = np.random.Generator(np.random.PCG64(seed)).random((size, size)) - 0.5
    fy, fx = np.meshgrid(np.fft.fftfreq(size), np.fft.rfftfreq(size), indexing="ij")
    along = (fx * np.cos(turn) + fy * np.sin(turn)) * stretch
    across = fy * np.cos(turn) - fx * np.sin(turn)
    f = np.hypot(along, across)
    keep = np.exp(-((f * finest) ** 2)) * (1 - np.exp(-((f * coarsest) ** 2)))
    return ranks(np.fft.irfft2(np.fft.rfft2(white) * keep, s=(size, size)))


def plane(size):
    ramp = np.arange(size) / size
    return np.meshgrid(ramp, ramp)


def to_bytes(field):
    return np.floor(clamp01(field) * 255 + 0.5).astype(np.uint8)


def level(field, mean, contrast):
    """Shift and stretch a grain to a mean and a standard deviation, 0-1."""
    x = to_bytes(field).astype(float)
    for _ in range(4):
        m, s = x.mean() / 255, x.std() / 255
        x = np.floor(clamp01((x / 255 - m) * (contrast / s) + mean) * 255 + 0.5)
    return x.astype(np.uint8)


def save(folder, name, pixels):
    """8-bit gray, no metadata; the name's extension picks the format."""
    path = os.path.join(folder, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image = Image.fromarray(pixels)
    if name.endswith(".jpg"):
        image.save(path, quality=95, optimize=True)
    else:
        image.save(path, optimize=True)
    print(f"  {name:36s} {pixels.shape[0]}  mean {pixels.mean() / 255:.3f}  contrast {pixels.std() / 255:.3f}")
