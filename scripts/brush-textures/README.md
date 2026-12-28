# Brush textures

The finished tips and grains are in `assets/brush-shapes` and
`assets/brush-grains`. You can build Magerie without Python or any of the
source images. These scripts make a subset of the pictures and update
the brush library in `assets/mal/library.mage`.

| File | What it does |
|---|---|
| `generated.py` | Processes nine model outputs and records their origins |
| `mix.py` | The set made by code: picks each picture from the two below, or draws its own, and writes the sources. Three of them ship (`SHIPPED`): the round Charcoal, Acrylic and Watercolor tips |
| `set_a.py` | Draws the textured tips and grains from seeded noise |
| `set_b.py` | Cuts them from CC0 scans of paper, plaster, rust and paint |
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
- `python3 -I scripts/brush-textures/generated.py <takes>` needs the original
  JPEGs and a `takes.json` array in that directory. Each entry has `file`,
  `sha256`, `modelReported`, `madeAt` and `prompt`. Neither the originals nor
  that file are included. The prompts in `assets/brush-pictures.json` alone
  cannot reproduce the images.

## Change a picture

1. Edit its function and run the corresponding command above with your input directory, if needed.
   The radius of `hard.png` is also in `js/tests/brush-textured-stamp-aa.test.tsx`.
2. `python3 scripts/brush-textures/swap_library.py`, for a picture the library holds.
3. `./make-fixture.sh bake-mal-thumbnails`, then `sqlite3 assets/mal/library.mage "VACUUM;"`.

Record each new picture's `source` and `licence` in `assets/brush-pictures.json`.
Use `own`, `CC0-1.0` with a link, or `generated` for an image made from words
alone. For a generated image, include `model`, `at` (YYYY-MM-DD), `prompt`
and the original's `sha256` under `made`. Use only material you may distribute.
