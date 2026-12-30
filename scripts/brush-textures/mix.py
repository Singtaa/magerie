#!/usr/bin/env python3
"""The textured pictures Magerie ships: cut from CC0 scans, or drawn from seeded
numbers. No image model made any of them.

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
import cuts  # noqa: E402
import drops  # noqa: E402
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


PICTURES = {
    GRAIN + "graphite.jpg": cuts.graphite,
    GRAIN + "charcoal.jpg": cuts.chalk_grain,
    GRAIN + "charcoal_coarse.jpg": cuts.coarse_grain,
    SHAPE + "brick-1.png": cuts.lead,
    SHAPE + "charcoal_1.png": cuts.charcoal_stick,
    SHAPE + "chalk-dots.png": cuts.cloth,
    SHAPE + "ink.jpg": drops.ink,
    SHAPE + "spray-fine.jpg": drops.spray_fine,
    SHAPE + "spray-medium.jpg": drops.spray_medium,
    SHAPE + "charcoal.jpg": charcoal,
    SHAPE + "acrylic-smear.jpg": set_b.acrylic,
    SHAPE + "water-blotch-1.jpg": set_b.water,
}


def source(make):
    """Its script and function, then its seeds or the pages of its scans."""
    text = inspect.getsource(make)
    where = f"scripts/brush-textures/{os.path.basename(inspect.getsourcefile(make))}, {make.__name__}"
    pages = [f"https://ambientcg.com/a/{n}" for n in set_b.SCANS if f'"{n}"' in text]
    if pages:
        return "CC0-1.0", f"{where}: cut from " + ", ".join(pages)
    seeds = sorted({int(n) for n in re.findall(r"\b6[01]\d\d\b", text)})
    return "own", f"{where}: drawn from seeded numbers, seed{'s' * (len(seeds) > 1)} " + ", ".join(map(str, seeds))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    set_b.scans = sys.argv[1]
    folder = sys.argv[2] if len(sys.argv) > 2 else "assets"
    for name, make in PICTURES.items():
        save(folder, name, make())
    if folder == "assets":
        with open(LIST) as f:
            known = json.load(f)
        for name, make in PICTURES.items():
            entry = known["pictures"].setdefault("assets/" + name, {})
            entry["licence"], entry["source"] = source(make)
            entry.pop("made", None)
        with open(LIST, "w") as f:
            f.write(json.dumps(known, indent=4, ensure_ascii=False) + "\n")
