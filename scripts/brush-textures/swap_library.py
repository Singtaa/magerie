"""Put today's pictures into assets/mal/library.mage in place of the ones it holds.

Each brush keeps its ids, wires and settings; only the picture's bytes change,
found by the picture's node. Clears every original path, drops bytes nothing
uses and compacts the file. Safe to run again.

    python3 scripts/brush-textures/swap_library.py

Then draw the thumbnails again: ./make-fixture.sh bake-mal-thumbnails, and VACUUM.
"""

import hashlib
import pathlib
import sqlite3

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIBRARY = ROOT / "assets/mal/library.mage"
CHUNK = 1 << 20
PICTURES = {
    "malshape-pencil.png": "brush-shapes/brick-1.png",
    "malgrain-pencil.jpg": "brush-grains/graphite.jpg",
    "malshape-marker.png": "brush-shapes/hard.png",
    "malshape-charcoal.png": "brush-shapes/charcoal_1.png",
    "malgrain-charcoal.jpg": "brush-grains/charcoal_coarse.jpg",
    "malshape-paint.png": "brush-shapes/paint_spray.png",
    "malgrain-paint.png": "brush-grains/paint_cloud.png",
    "malshape-watercolor.jpg": "brush-shapes/water-blotch-1.jpg",
    "malshape-airbrush.png": "brush-shapes/ultra-soft.png",
    "malshape-spray.jpg": "brush-shapes/spray-fine.jpg",
    "malshape-chalk.png": "brush-shapes/chalk-dots.png",
    "malgrain-chalk.png": "brush-grains/paper.png",
    "malshape-blender.png": "brush-shapes/soft.png",
    "malshape-glow.png": "brush-shapes/glow.png",
}


def main():
    db = sqlite3.connect(LIBRARY)
    db.execute("PRAGMA foreign_keys = OFF")
    held = {r[0] for r in db.execute("SELECT id FROM assets WHERE type <> 'thumbnail'")}
    if held != set(PICTURES):
        raise SystemExit(f"the library's pictures are not the ones listed here: {sorted(held ^ set(PICTURES))}")
    changed = 0
    with db:
        for asset, file in PICTURES.items():
            data = (ROOT / "assets" / file).read_bytes()
            sha = hashlib.sha256(data).hexdigest()
            changed += db.execute("SELECT hash FROM assets WHERE id = ?", (asset,)).fetchone()[0] != sha
            db.execute("INSERT OR IGNORE INTO blobs (hash, byte_size, mime, refcount) VALUES (?, ?, NULL, 0)", (sha, len(data)))
            db.execute("DELETE FROM blob_chunks WHERE hash = ?", (sha,))
            db.executemany("INSERT INTO blob_chunks (hash, idx, data) VALUES (?, ?, ?)",
                           [(sha, i, data[at:at + CHUNK]) for i, at in enumerate(range(0, len(data), CHUNK))])
            db.execute("UPDATE assets SET hash = ? WHERE id = ?", (sha, asset))
        db.execute("UPDATE assets SET original_path = NULL")
        db.execute("DELETE FROM blob_chunks WHERE hash NOT IN (SELECT hash FROM assets)")
        db.execute("DELETE FROM blobs WHERE hash NOT IN (SELECT hash FROM assets)")
        db.execute("UPDATE blobs SET refcount = (SELECT count(*) FROM assets WHERE assets.hash = blobs.hash)")
    db.execute("VACUUM")
    print(f"{changed} of {len(PICTURES)} pictures changed, {LIBRARY.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
