"""The dry brushes' pictures, cut from CC0 scans of paper, plaster and cloth.

mix.py draws them; `set_b.scans` names the folder the scans lie in. Nothing is
measured from any other brush picture.
"""

import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.special import erfinv

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from noise import level, plane, ranks, smoothstep, to_bytes  # noqa: E402
from set_b import whole  # noqa: E402


def normal(x):
    """The same order of high and low, spread as a bell curve of width 1."""
    return np.sqrt(2) * erfinv(2 * ranks(x) - 1)


def resized(x, high, wide):
    return np.asarray(Image.fromarray(x.astype(np.float32)).resize((wide, high), Image.LANCZOS), float)


def tooth(name, zoom=1.0, reach=24, coats=4, size=1024, seam=128):
    """A scan's relief that repeats with no seam: each far edge fades into what
    lies before the near one. `zoom` above 1 enlarges the tooth. Slopes wider
    than `reach` pixels go. `coats` adds the relief to itself, a quarter turn
    and a shift each time, so the grain runs no single way and has no centre."""
    x = whole(name)
    x = resized(x, round(x.shape[0] * zoom), round(x.shape[1] * zoom))
    need = size + seam
    x = np.pad(x, [(0, max(0, need - n)) for n in x.shape], mode="wrap")[:need, :need]
    x = normal(x - gaussian_filter(x, reach, mode="mirror"))
    w = np.arange(seam) / seam
    norm = np.sqrt(w * w + (1 - w) ** 2)
    for _ in range(2):
        fade = (x[:seam] * w[:, None] + x[size:] * (1 - w[:, None])) / norm[:, None]
        x = np.concatenate([fade, x[seam:size]]).T
    return sum(np.roll(np.rot90(x, k), (271 * k, 397 * k), (0, 1)) for k in range(coats))


def patchy(fine, wide, soft, smooth, much, start):
    """Fine tooth, softened by `soft` pixels, with slow patches under it: another
    relief blurred by `smooth`, `much` as strong, moved by `start`. `fine` and
    `wide` go to tooth()."""
    x = normal(gaussian_filter(normal(tooth(**fine)), soft, mode="wrap"))
    y = normal(gaussian_filter(tooth(**wide), smooth, mode="wrap"))
    return normal(x + much * np.roll(y, start, (0, 1)))


def graphite(zoom=1.0, soft=0.55, much=0.5, contrast=0.18):
    """Drawing paper's tooth with slow, soft patches and no direction."""
    x = patchy({"name": "Paper001", "zoom": zoom}, {"name": "Plaster002", "reach": 160}, soft=soft, smooth=14, much=much, start=(77, 650))
    return level(0.5 + 0.2 * np.clip(x, -2.6, 2.6), 0.61, contrast)


def coarse_grain(zoom=0.8, soft=0.45, much=0.4):
    """Coarse paper, mostly pale, with a soft step to a few dark crumbs."""
    x = patchy({"name": "Paper001", "zoom": zoom, "reach": 9}, {"name": "PaintedPlaster017", "reach": 30}, soft=soft, smooth=2, much=much, start=(211, 433))
    return level(ranks(x) ** 1.8, 0.3, 0.15)


def chalk_grain(zoom=0.8, soft=0.3, much=0.45):
    """Rough paper a chalk catches on, with worn patches."""
    x = patchy({"name": "Paper001", "zoom": zoom, "reach": 14}, {"name": "PaintedPlaster017", "reach": 30}, soft=soft, smooth=2, much=much, start=(433, 120))
    return level(ranks(x), 0.6, 0.27)


def block(u, v, half_u, half_v, corner):
    """Distance outside a block with round corners; below 0 inside."""
    a, b = np.abs(u - 0.5) - half_u + corner, np.abs(v - 0.5) - half_v + corner
    return np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - corner


def lead(fray=0.012, pit=0.55):
    """A flat pencil lead: a block with worn corners, a dusty edge, fine pits."""
    u, v = plane(1024)
    paper = ranks(gaussian_filter(tooth("Paper001"), 0.8, mode="wrap"))
    edge = block(u, v, 0.262, 0.4, 0.045) + fray * (paper - 0.5)
    pits = pit * smoothstep(0.965, 1.0, paper) + 0.05 * paper
    return to_bytes((1 - smoothstep(-0.006, 0.004, edge)) * (1 - pits))


def charcoal_stick(zoom=3.2, soft=1.8, eaten=0.024):
    """The worn end of a stick pressed on rough paper: grit, eaten at the rim."""
    u, v = plane(1024)
    lumps = normal(gaussian_filter(tooth("PaintedPlaster017", zoom=2.5, reach=120, coats=1), 7, mode="wrap"))
    paper = tooth("Paper001", zoom=zoom, reach=12 * zoom, coats=1)
    grit = normal(gaussian_filter(paper + np.roll(paper.T, (310, 95), (0, 1)), soft, mode="wrap"))
    d = np.hypot((u - 0.5) / 1.03, (v - 0.5) / 0.97) + eaten * lumps
    press = 0.62 * (1 - smoothstep(0.27, 0.43, d))
    at = ranks(grit + 0.45 * lumps)
    return to_bytes(smoothstep(1 - press, 1.09 - press, at) * (1 - smoothstep(0.36, 0.45, d)))


def cloth(n=300, step=0.25):
    """Chalk dragged on cloth: the threads' tops, in worn patches."""
    weave = whole("Fabric030")[300 : 300 + n, 300 : 300 + n]
    weave = normal(resized(weave - gaussian_filter(weave, 14), 2048, 2048))
    worn = normal(gaussian_filter(resized(whole("Plaster002")[:1024, :1024], 2048, 2048), 40))
    u, v = plane(2048)
    d = np.hypot(u - 0.5, v - 0.5) + 0.035 * worn
    press = 0.56 * (1 - smoothstep(0.12, 0.52, d))
    return to_bytes(smoothstep(1 - press, 1 + step - press, ranks(weave + 0.5 * worn)) * (1 - smoothstep(0.42, 0.48, np.hypot(u - 0.5, v - 0.5))))
