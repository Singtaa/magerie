# Flipbook Node

Frame-by-frame hand-drawn animation node (#469). Design record:
docs/handdrawn-animation-design.md.

- **`keys.ts`** - the keys a selected node takes (`keyTable`), data only: the Handbook's keys table is generated from it (`scripts/gen-handbook-keys.mjs`).
- **`definition.ts`** - node schema (category INPUT): `Background` image input
  (`in-background`, edit-time rotoscoping aid, never composited into output),
  `Frames` imageArray input (`in-frames`: read ONLY by the explicit
  "Import Frames" button via `useFlipbookImport`, never by the executor, so
  wiring alone cannot destructively replace frames), `Video` output (until
  the Phase 3 bake writes `assetRef`, a video with no tracks that names the
  Flipbook as `pending`, so a Monitor offers its Render; always with the
  selected frame as `still`, which a filter below previews live, #1060;
  after the bake, a single-clip descriptor over the
  baked in-doc H.264 asset, the Timelapse pattern; bake app-side in
  `app/useFlipbookBake.ts`, and a `paperOpacity` below 1 bakes a color +
  luma-matte pair via `bakeMatteRef`, #476), and `Frames` output: a
  live `imageArray` descriptor (`js/src/image-array/`) with one entry per
  frame, no bake needed. Consumers materialize entries one at a time (live
  canvas session first, persisted frame asset fallback); paint commits re-key
  it via the `paintVersion` paramChange plus the store `contentRevision`
  embedded in the JSON.
- **`frames.ts`** - frame identity + defaults. Frame ids (`frame-...`) name the
  per-frame document assets (`flipbook-<nodeId>-<frameId>.png`); the
  convention's parser/builder (`parseFlipbookAssetId` / `flipbookAssetId`)
  live in `js/src/image-array/flipbookAssets.ts` (the execution tier, where
  the materializer needs them, #926 A3; `js/src/canvas` and `js/src/document`
  re-export them, and save side, load side, and GC reachability move in
  lockstep). Exports `FLIPBOOK_DEFAULT_CANVAS_SIZE` (1024), `FLIPBOOK_DEFAULT_FPS`
  (12), `FLIPBOOK_MAX_HOLD` (4), `generateFrameId`, `createDefaultFrame`,
  `createDefaultFlipbookParams`.

Frame **pixels** never live in params: one native Canvas per frame, owned by
the flipbook session store (`js/src/canvas/flipbookSessions.ts`). The active
frame's `NativeStrokeSession` is registered under the node id in
`paintSessionRegistry`, so every existing paint tool works on it; flipping
frames swaps the registration. The custom node body is
`js/src/node-graph/flipbook/FlipbookNode.tsx`.
- **`index.ts`** - re-exports the node + frame helpers (consumed via `nodes/video`).
