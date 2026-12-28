# Brush textures

The brush tips and grains Magerie ships, made here, and the list of where each
picture in `assets/brush-shapes`, `assets/brush-grains` and
`assets/mal/library.mage` comes from.

| File | What it does |
|---|---|
| `generated.py` | Most of the set we ship: makes a picture from one an image model drew from words alone, and writes its origin |
| `mix.py` | The set made by code: picks each picture from the two below, or draws its own, and writes the sources. Three of them ship (`SHIPPED`): the round Charcoal, Acrylic and Watercolor tips |
| `set_a.py` | Draws the textured tips and grains from seeded noise |
| `set_b.py` | Cuts them from CC0 scans of paper, plaster, rust and paint |
| `round_tips.py` | Draws the eight round tips, each from one formula of the distance to its centre |
| `noise.py` | Seeded noise, levels and the picture writer they share |
| `swap_library.py` | Puts today's pictures into the brush library, keeping every brush's settings |

`assets/brush-pictures.json`, beside the pictures, says where each one comes
from (script and seeds, or the scans' pages), with its licence, sha256 and
fingerprint.

Needs Python 3 with numpy, scipy and Pillow. The same script gives the same picture.

The scans are not in the repo. Get each `scans` entry of `assets/brush-pictures.json`
from its page (2K JPG), compare the zip's sha256, and unzip it to `<scans>/<name>/`.

## Change a picture

1. Edit its function, then `python3 -I scripts/brush-textures/generated.py <takes>` (or `mix.py <scans>`, `round_tips.py`).
2. `python3 scripts/brush-textures/swap_library.py`, for a picture the library holds.
3. `./make-fixture.sh bake-mal-thumbnails`, then `sqlite3 assets/mal/library.mage "VACUUM;"`.

A new picture needs a `source` and a `licence` there: `own`, `CC0-1.0` with the
link, or `generated` for one an image model made from words alone, with `made`:
`{ "model", "at", "prompt" }`, the date as `YYYY-MM-DD`. Look at strokes, never at another app's pictures: a picture is not
traced, filtered or measured from one we may not ship.
