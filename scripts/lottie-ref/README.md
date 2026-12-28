# Lottie reference renders (lottie-web under jsdom)

The Frame Keyframes importer is pinned against **lottie-web**, the reference
player, by rendering the same file two ways at the same frame and comparing
pixels (`js/tests/lottie-fidelity.test.tsx`):

1. lottie-web (svg renderer, headless under jsdom) writes the SVG it paints
   at frame *f* (`svgframes.js`). Hidden layers are dropped from the DOM
   first so the SVG is exactly what is on screen.
2. That SVG goes through our SVG importer and the Frame raster.
3. The Lottie file goes through our Lottie importer and the same raster at
   playhead *f / fps*.

The mismatch ratio per frame is the fidelity number; the pin keeps it under
1 percent on the checked-in sample (`js/tests/fixtures/lottie/gatin/`).

`ref.js` dumps every layer's world matrix per frame instead (useful when a
mismatch needs attributing to a layer's transform rather than its geometry).
`refdeep.js` does the same but RECURSES into precomps - use it for any file
whose content lives inside one, where `ref.js` reports two rows and hides
everything that matters (demo-happy2016 is exactly that shape).

## Regenerating

```sh
cd scripts/lottie-ref
npm i lottie-web@5.12.2 jsdom@24        # node_modules is gitignored
node svgframes.js ../../js/tests/fixtures/lottie/gatin/demo-gatin.json ../../js/tests/fixtures/lottie/gatin 0 10 20 30 40 50 60 70
node ref.js path/to/file.json 0 20 40 60 > layers.json
node refdeep.js path/to/file.json 0 5 10 15 > layers-deep.json   # recurses into precomps
```

Field history (2026-09-10/11): this harness found the v4 `closed` flag
(default open), the per-layer `st` / `sr` clock, and children of curved
parents needing sampled sub-keys; the native pivot bug in the play lane was
found by the two-lane pixel test in `frame-keyframes-lanes.test.tsx`.
`refdeep.js` then settled the 2026-09-11 round in one run: the reference moves
ZERO layers in demo-happy2016's first 15 frames, which turned "the H rotates"
from a guess into one named layer and one missing gate (#637).
