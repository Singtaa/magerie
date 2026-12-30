# Brush textures

The finished tips and grains are in `assets/brush-shapes` and
`assets/brush-grains`. You can build Magerie without Python or any of the
source images. These scripts make a subset of the pictures and update
the brush library in `assets/mal/library.mage`.

| File | What it does |
|---|---|
| `mix.py` | Draws the twelve textured pictures Magerie ships and records their origins, the round Charcoal tip among them |
| `cuts.py` | The dry brushes' pictures, from CC0 scans: Pencil, Charcoal and Chalk |
| `drops.py` | The wet brushes' pictures, from seeded numbers: Ink and both Sprays |
| `set_b.py` | An earlier set cut from CC0 scans; its Acrylic and Watercolor tips ship |
| `set_a.py` | An earlier set drawn from seeded noise; none of it ships |
| `round_tips.py` | Draws the eight round tips, each from one formula of the distance to its centre |
| `noise.py` | Seeded noise, levels and the picture writer they share |
| `swap_library.py` | Replaces the mapped pictures in the brush library, keeping each brush's settings |

`assets/brush-pictures.json`, beside the pictures, says where each one comes
from (script and seeds, or the scans' pages), with its licence, sha256 and
fingerprint.

## Inputs

Use Python 3 with NumPy, SciPy and Pillow. Run commands from the repository root.

- `python3 scripts/brush-textures/round_tips.py` needs no source pictures.
- `python3 -I scripts/brush-textures/mix.py <scans>` needs external scans.
  Download the 2K JPG archive from each page in the manifest's `scans`
  section, check its SHA-256 and unzip it into `<scans>/<name>/`.

## Change a picture

1. Edit its function and run the corresponding command above.
   The radius of `hard.png` is also in `js/tests/brush-textured-stamp-aa.test.tsx`.
2. `python3 scripts/brush-textures/swap_library.py`, for a picture the library holds.
3. `./make-fixture.sh bake-mal-thumbnails`, then `sqlite3 assets/mal/library.mage "VACUUM;"`.

Record each new picture's `source` and `licence` in `assets/brush-pictures.json`:
`own`, or `CC0-1.0` with a link. Use only material you may distribute, and never
trace, filter or measure another app's pictures.
