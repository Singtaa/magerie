# Canvas (JS side)

JS-side handle layer for the native canvas model. The **state lives in
C++** - see `src/core/canvas/` and `src/core/canvas/Canvas.h` for the
native shape (per-layer textures, composite, paint history, lasso
state). JS reaches it through opaque handles plus the
`magerie.canvas.*` binding.

The entry point is `NativeStrokeSession`, the painting wrapper `usePainting`
drives: one session per paintable node (image or brush), wrapping a native
`CanvasHandle` and forwarding stroke lifecycle calls.

Module-level stores beside it:

- `paintSessionDirectory.ts` (#820 item 6) - the one owner of every
  Image and Brush node's paint session in the open document, by state:
  `live` (a board paints with it; the board's map is a view), `handed`
  (its board unmounted, the document still open), `zombie` (its node was
  deleted; `DELETED_NODE_UNDO_DEPTH` deep, within `ZOMBIE_BYTE_BUDGET` of
  canvas textures), `evicting` / `returned` (past either, with the App's
  eviction policy, #804). `acquirePaintEntry`
  takes one back from any state, `parkPaintEntry` is a delete,
  `retirePaintEntries` a board's unmount, `releasePaintEntry` the one
  release; a document switch releases what the old document held.
  A Flipbook node's frame store is an entry too (P3), under its own
  lookup (`getFlipbookEntry`): `live`, `handed` or `zombie`, counted
  toward the same depth and budget (every frame weighs). Past either it is
  `evicting` while its frames encode to PNG off the main thread
  (`canvas.encodePngFromTexture`, #843), then parked as bytes and
  released; an undo before that takes it back live. The Image API never
  returns one.
- `paintSessionRegistry.ts` - nodeId -> live session lookup for
  app-level drivers (save flow, timelapse bake) that can't thread
  NodeGraph refs.
- `flipbookSessions.ts` (#469) - the Flipbook node's per-FRAME canvas
  store: one `NativeStrokeSession` per frame, the frame-delete park/revive
  pool (the node's store itself is a directory entry), and the frame
  ACTIVATOR bridge paint-action undo uses to flip back to a stroke's
  frame. The active frame's session is registered under the node id in
  `paintSessionRegistry`, so the rest of the painting stack sees a
  flipbook as an ordinary single-layer canvas. `copyFlipbookFrames` gives
  a pasted copy (new node id, same frame ids) the source's pixels: a GPU
  clone of each frame canvas, or the same parked bytes for a frame not
  hydrated yet (the App's `clonePaintedTextures` calls it, #894).
  `writeFramePixels` writes a texture into a frame's layer with no undo
  entry (a temp canvas and `clonePixels`, so the composite follows): the
  hydrate of parked bytes and the paste of a clipboard copy.
- `flipbookFrameBytes.ts` - frame pixels parked until the frame's session
  is made: as encoded PNG bytes (frames stashed on their way out past an
  undo cap, an evicted store's frames), or as a frame in the open document
  (`DocumentFrame`, not held in memory): a reopened document's frames
  (`parkFlipbookFrameInDocument`: the open reads none),
  and an evicted flipbook's frames the App's persister has written into it
  (`setFlipbookFrameReader`, #844). The hydration path consumes them.
- `flipbookFrameLoads.ts` - a frame in the document with a location is
  read and decoded on a worker (`gpu.loadImageFromDocumentAsync`,
  uncached); useFlipbookFrames makes its session when it lands, and a
  stroke on one still loading settles it on the main thread first
  (`settleFlipbookFrameLoads`, registered like the frame activator).
- `flipbookAssetId(nodeId, frameId)` / `parseFlipbookAssetId` for the
  per-frame blobstore keys live in `image-array/flipbookAssets.ts` (#926 A3);
  `index.ts` re-exports them. `flipbookSessions.ts` installs image-array's
  frame source, the execution tier's read of live frames.

The native binding's TS surface is `js/src/magerie-canvas.d.ts`.

## Status

**Native runtime shipped** (issues #137 + #147). The painting flow
runs natively end-to-end: image-node and brush-node strokes dispatch
through `NativeStrokeSession`, live display binds to
`session.compositeTextureId`, and the native canvas owns pixels,
layers and undo history. All canvases share a `HistoryStore` with no step
cap. The budgets are 256 MiB on the GPU, 256 MiB in memory and up to 4 GiB
on disk, limited to a quarter of free space plus existing spill space combined.

Layer duplicate is native too: `magerie.canvas.clonePixels(srcCanvas, srcLayer, dstCanvas, dstLayer)`.

## Why The Model Lives Native

Magerie's canvas (per Image-node layer textures, paint history, lasso
state) is gesture-rate, cross-canvas, and on the path toward
real-time domains (audio, video). Every comparable app -
Krita, Photoshop, Blender, Houdini, Substance, Figma, Ableton - keeps
its document/canvas model in C++ (or an equivalent AOT-compiled
language) and exposes it to scripting or UI as a binding client.
Putting Magerie's canvas in QuickJS hit the same load-bearing reasons
those apps avoided it: gesture-rate state doesn't fit React's reactive
model, working-set memory blows GC heaps, and the future audio thread
cannot live in a scripting VM.

See `src/core/canvas/README.md` for the native shape and the N-phase
migration history.

## Public API

```ts
import {
    NativeStrokeSession, createNativeStrokeSession,
    brushSettingsToCanvasStrokeOpts, resolveShapeTextureForNative,
    resolveGrainTextureForNative,
} from "../canvas"
```

| Export | Role |
|--------|------|
| `NativeStrokeSession` | Per-node stroke wrapper: `begin(layerId, opts)` / `dab(x, y, radius, opacity, rotation, ...)` / `commit()` / `cancel()` / `undo()` / `redo()` / `seekHistory()` / `renderHistoryFrame()` / `beginHistoryWalk()` + `historyWalkFrame()` + `endHistoryWalk()` (every state in ascending order in O(depth) total, the timelapse bake's reader; "" from a frame means render that state with `renderHistoryFrame`, #766 P2-3) / `clear()` / `replaceCanvas()` / `setSelectionMask()` / layer ops (`addLayer` / `removeLayer` / `setActiveLayer`) / timelapse recording / `release()` / `dispose()`; exposes `compositeTextureId` / `currentTextureId` / `isActive` |
| `createNativeStrokeSession` | Construction, used by `usePainting` |
| `getDabBatchDebugCount` | Test-only counter of native dab batches dispatched |
| `registerPaintSession` / `getPaintSession` / `armTimelapseRecording` / `*PendingTimelapse*` / `isTimelapseResuming` / `settleTimelapseResume` | Paint-session registry (below) |
| `ensureFlipbookSessions` / `activateFlipbookFrame` / `parkFlipbookFrame` / `setFlipbookFrameActivator` / ... | Flipbook per-frame session store (`flipbookSessions.ts`) |
| `getFlipbookEntry` / `releaseFlipbookEntry` | A flipbook's directory entry (`paintSessionDirectory.ts`) |
| `*PendingFlipbookFrameBytes` / `parkFlipbookFrameInDocument` | Frame pixels parked as bytes or in the document (`flipbookFrameBytes.ts`) |
| `startFlipbookFrameLoad` / `takeLandedFlipbookFrame` / `settleFlipbookFrameLoads` / ... | Frames read and decoded on a worker (`flipbookFrameLoads.ts`) |
| `flipbookAssetId` / `parseFlipbookAssetId` | Per-frame blobstore keys (`image-array/flipbookAssets.ts`, re-exported) |
| `brushSettingsToCanvasStrokeOpts` | Translates `BrushSettings` (JS dynamics layer) into native `CanvasStrokeOpts`; owns the LRU-capped shape-texture cache |
| `resolveShapeTextureForNative` / `resolveGrainTextureForNative` | Shape/grain texture resolution for textured brushes. A failed load is tried again on `utils/readRetry`'s waits, never remembered for the session (#901) |
| `brushTextureRecoveries` / `subscribeBrushTextureRecoveries` | A count bumped, and a notice sent, each time a shape or grain that failed to load loads after all: preview caches key on the count, since a preview drawn while it was unread is stale |
| `createTextureLRU` | Bounded, string-keyed cache of JS-owned GPU texture ids (`textureLRU.ts`): LRU eviction, one live entry per optional group, every texture that leaves released once (deferred one tick on request, for ids an Image may still show). Backs the shape/grain resolvers and the brush picker thumbnails (#547) |

The division of labor with `js/src/brush/`: brush/ computes per-dab
values (dynamics, smoothing, jitter); this module carries them across
the native boundary. No dynamics math crosses.

## What Stays Out

Per-node visual rendering (ImageNode, TextNode), graph topology,
viewport, world-space tool routing (which tool is active), node
selection, design tool overlays. All these stay in NodeGraph as
view/orchestration concerns. Stroke ROUTING (which node gets a dab,
lasso mask building, ActionLog wiring) lives in
`js/src/node-graph/hooks/usePainting.ts`.

## Paint-session registry (#458/#461)

`paintSessionRegistry.ts`: module-level `nodeId -> NativeStrokeSession`
lookup so app-level drivers (Timelapse bake, document save) resolve a
node's canvas without threading NodeGraph refs. A board registers a
session as it makes or adopts it; the directory unregisters it when it is
released, by identity (a newer same-id session stays). Parked and
handed-over sessions stay registered, so a save keeps their recordings. The
same module parks timelapse recordings for sessions that don't exist yet.
Only a document parks one, as a source still in that document
(`setPendingTimelapseSource`): the document open or recovery, and the #804
eviction persister (#821). Nothing is read or copied until something asks
(#766 P2-5): `pendingTimelapseByteSize` sizes it without loading and
`getPendingTimelapseInfo` reads its log's shape for the Timelapse node
(#766 P2-7), on a worker: `isPendingTimelapseInfoLoading`
until it lands, then `subscribePendingTimelapseInfo` listeners run. A board unmount parks nothing: its sessions stay with the
directory, and `timelapseDocumentEpoch()` tells the directory and the
eviction persister when the document they belong to is gone (#766 P2-6).
`registerPaintSession` never reads the document (a first
stroke on a .mage over SMB hung ~5 s on Windows, at every launch). It resumes:
the session records at once, the parked recording is copied into the segment
folder off the main thread (`resumeTimelapse`, the same copy as
`copyTimelapseSegments`) and goes AHEAD of the new strokes when it lands. Until
then the node stays parked (`isTimelapseResuming`), the Timelapse node and the
History popover show the parked recording, the autosave defers on the copy, and
the session's recording refuses to be saved; the save, the eviction persister
and the bake call `settleTimelapseResume` first, which reads inline what the
copy has not brought yet. A source that cannot resume (no file) loads at
registration as before, re-parking on load failure so an unreadable
(newer-format) blob is never destroyed. `getPendingTimelapse` is the NON-consuming read for sessionless
consumers (the Timelapse bake replays it through a throwaway host canvas,
the History popover reports its size): sessions stay lazy, the bytes stay
parked. `discardPendingTimelapse` is the sessionless purge: it drops the
bytes and tombstones the node (`hasDiscardedTimelapse`) so the next save
deletes the persisted asset; a registering session or a doc switch clears
the tombstone.

## Dependencies

React (provider/context) + the `magerie.canvas.*` native binding
(`CanvasHandle` / `CanvasStrokeOpts` types via `../magerie`); `../brush`
types for `BrushSettings` / `WetDabTerms`.
