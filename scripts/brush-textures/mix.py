#!/usr/bin/env python3
"""The set made by code: the best of the drawn and the scanned pictures. Into
assets it draws only the ones Magerie ships, SHIPPED; elsewhere all of them.

    python3 -I scripts/brush-textures/mix.py <scans> [folder, default assets]

<scans> as for set_b.py. Also writes each picture's source into
assets/brush-pictures.json when it draws into assets.
"""

import inspect
import json
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import set_a  # noqa: E402
import set_b  # noqa: E402
from noise import band, plane, ranks, save, smoothstep, to_bytes  # noqa: E402
from set_a import GRAIN, SHAPE  # noqa: E402

LIST = "assets/brush-pictures.json"


def charcoal():
    """Loose dust pressed by a round tip: dense in the middle, thinning out to nothing."""
    u, v = plane(1024)
    d = np.hypot(u - 0.5, v - 0.5)
    ragged = d + 0.08 * (band(1024, 70, 300, 6160) - 0.5)
    uneven = 0.35 * (1 - smoothstep(0.1, 0.42, ragged)) * (band(1024, 60, 260, 6161) - 0.5)
    press = 1.05 * (1 - smoothstep(0.0, 0.48, ragged)) + uneven
    dust = ranks(0.6 * band(1024, 7, 28, 6162) + 0.4 * band(1024, 14, 63, 6163))
    return to_bytes(smoothstep(1 - press, 1.25 - press, dust) * (1 - smoothstep(0.45, 0.49, d)))


def ink():
    """A full wet drop: a clean edge that wanders a little, a thinner pool inside."""
    u, v = plane(1024)
    d = np.hypot(u - 0.5, v - 0.5) + 0.13 * (band(1024, 110, 420, 6140) - 0.5)
    pool = smoothstep(0.35, 0.95, band(1024, 140, 420, 6141))
    return to_bytes((1 - smoothstep(-0.012, 0.012, d - 0.36)) * (1 - 0.4 * pool))


def charcoal_stick():
    """The worn end of a stick: a chipped, rounded slab full of grit."""
    u, v = plane(1024)
    slab = ((np.abs(u - 0.5) / 0.38) ** 4 + (np.abs(v - 0.5) / 0.32) ** 4) ** 0.25
    chips = 0.45 * (band(1024, 50, 260, 6154) - 0.5) + 0.12 * (band(1024, 14, 60, 6155) - 0.5)
    press = 0.85 * (1 - smoothstep(0.8, 1.02, slab + chips))
    grit = ranks(0.5 * band(1024, 8, 30, 6156) + 0.35 * band(1024, 40, 160, 6157))
    return to_bytes(smoothstep(1 - press, 1.05 - press, grit))


# The three that ship; generated.py makes the rest.
SHIPPED = {SHAPE + n for n in ("charcoal.jpg", "acrylic-smear.jpg", "water-blotch-1.jpg")}
# Ready to replace the Charcoal brush's tip; never drawn into assets.
SPARE = {SHAPE + "charcoal_1.png": charcoal_stick}
PICTURES = {
    GRAIN + "graphite.jpg": set_b.graphite,
    GRAIN + "charcoal.jpg": set_a.chalk_grain,
    GRAIN + "charcoal_coarse.jpg": set_a.coarse_grain,
    SHAPE + "brick-1.png": set_b.brick,
    SHAPE + "ink.jpg": ink,
    SHAPE + "acrylic-smear.jpg": set_b.acrylic,
    SHAPE + "chalk-dots.png": set_a.weave,
    SHAPE + "charcoal.jpg": charcoal,
    SHAPE + "water-blotch-1.jpg": set_b.water,
    SHAPE + "spray-fine.jpg": set_b.spray_fine,
    SHAPE + "spray-medium.jpg": set_b.spray_medium,
}


def source(make):
    """Its script and function, then its seeds or the pages of its scans."""
    text = inspect.getsource(make)
    where = f"scripts/brush-textures/{os.path.basename(inspect.getsourcefile(make))}, {make.__name__}"
    pages = [f"https://ambientcg.com/a/{n}" for n in set_b.SCANS if f'"{n}"' in text]
    if pages:
        return "CC0-1.0", f"{where}: cut from " + ", ".join(pages)
    seeds = sorted({int(n) for n in re.findall(r"\b6[01]\d\d\b", text)})
    return "own", f"{where}: drawn from noise, seeds " + ", ".join(map(str, seeds))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    set_b.scans = sys.argv[1]
    folder = sys.argv[2] if len(sys.argv) > 2 else "assets"
    if folder == "assets":
        PICTURES = {name: make for name, make in PICTURES.items() if name in SHIPPED}
    for name, make in PICTURES.items():
        save(folder, name, make())
    if folder != "assets":
        for name, make in SPARE.items():
            save(os.path.join(folder, "spare"), name, make())
    else:
        with open(LIST) as f:
            known = json.load(f)
        for name, make in PICTURES.items():
            entry = known["pictures"].setdefault("assets/" + name, {})
            entry["licence"], entry["source"] = source(make)
            entry.pop("made", None)
        with open(LIST, "w") as f:
            f.write(json.dumps(known, indent=4) + "\n")
