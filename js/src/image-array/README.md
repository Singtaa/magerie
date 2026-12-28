# image-array

The `imageArray` port type's value model: a pure-JSON descriptor of an ordered
image sequence (the `video` descriptor model applied to discrete stills), plus
the per-frame materialization helper consumers use to resolve entries to GPU
textures one frame at a time.

## Why a descriptor, not textures

N full-resolution frames on a wire would thrash the pipeline's texture LRU
(50 frames at 2048^2 is roughly 800 MB against a 512 MB budget) and would need
the material bundle's synthetic-sibling eviction protocol generalized to
variable arity. A descriptor is one JSON string on the native boundary, hashes
into the pipeline cache, and serializes through undo and `.mage` for free.
Frames only become textures inside the node that consumes them, one at a time.

## Contents

- `types.ts`: shape file with `ImageArrayDesc`, `ImageArrayFrame`,
  `ImageArrayCanvasSource`.
- `materialize.ts`: `materializeImageArrayFrame` (live canvas session first,
  document asset fallback) plus `releaseMaterializedFrame` (ownership-aware
  release: live-canvas textures are borrowed, asset decodes are owned).
- `sheet.ts`: `composeImageArraySheet`, every frame (up to `SHEET_MAX_FRAMES` = 36) in one
  row-major grid texture over paper (white by default), materialized one frame at a time.
  MCP `read_output` returns it so an agent can see a Flipbook's frames; an
  Effect node's Frames input composes one over clear paper as a part's sheet.

## Dependencies

None above the execution tier (#926 A3). Live Flipbook frames come through
`frameSource.ts`'s `FlipbookFrameSource`, which `canvas/` installs at module
load (`flipbook-frame-source.test` pins the install from the app's boot path);
`flipbookAssets.ts` owns the per-frame asset naming, re-exported by `canvas/`
and `document/`. Depended on by
`nodes/` (producers/consumers), `app/` (bake/import/video hooks), `mcp/`
(`composeImageArraySheet` for `read_output`), `effect/` (a Frames input's
sheet) and `pipeline/` (type-only, the
`NodeOutput` variant + native output codec).

## Producers / consumers

- **Flipbook** (`nodes/video/flipbook`) emits `out-frames` describing its
  frames as live-canvas sources; `revision` mirrors the session store's
  content revision so paint strokes re-key downstream caches.
- **Frame Grid** (`nodes/filters/frameGrid`) consumes an array into a contact
  sheet image.
- **Frame Baker** (`nodes/filters/frameBaker`) is both: consumes an array,
  bakes a filter chain over each frame (`app/useFrameBake.ts`), and produces
  a new array over the baked document assets.
- **Import Frames** (Flipbook gear popover, `app/useFlipbookImport.ts`)
  replaces a Flipbook's frames with a wired array: the round trip back to
  paintable.
- **Frames to Video** (`nodes/video/framesToVideo`, `app/useFramesToVideo.ts`)
  assembles an array into an in-document H.264 video source, holds honored.
