# Painting System Architecture

## Overview

Magerie's painting system allows users to paint directly on Image nodes in the node graph. Any `image` node is a valid paint target -- no special "Canvas" node type. Painted content flows through the node graph pipeline like any other image, enabling real-time filter chains on painted output.

By default, C++ computes and routes dabs. JavaScript supplies brush settings and opens sessions as the stroke reaches each node. Set `MAGERIE_STROKE_ENGINE=js` to use the JavaScript fallback. See `js/src/brush/strokeEngineDefault.ts`.

## Module Diagram

```
User Input (pointer events)
    |
    v
NodeGraph.tsx (tool mode check, pointer routing)
    |
    v
usePainting beginStroke / continueStroke
    |
    v
StrokeCoordinator (src/core/stroke/)
    |  - 1-Euro adaptive smoothing (position only)
    |  - Centripetal Catmull-Rom spline interpolation
    |  - Pressure dynamics / jitter / scatter / flow resolution
    |  - Spacing-based dab emission
    |
    v
DabRouter (src/core/stroke/)
    |  - Find overlapping targets and map world coordinates to texture coordinates
    |  - Ask JavaScript for the stamp plan and session on first contact
    |  - Stamp active sessions directly
    |
    |
    v
Native canvas (src/core/canvas/)
    |  - GPU dab stamping (brushStamp* kernels)
    |  - Per-layer textures + composite
    |  - Undo/redo snapshots under a shared storage budget
    |
    v
session.commit() after pointer up and any taper settling
    |  - buildPaintAction appends the stroke to ActionLog (scope "node:<id>")
    |  - paintVersion paramChange triggers pipeline re-execution
    |  - image.execute() reads paintCanvasTextureId from instance state
    v
Downstream nodes re-execute with painted output
```

Live display never waits for the pipeline: ImageNode/BrushNode bind their `<Image>` directly to `session.compositeTextureId`, so dabs appear as they stamp.

## Module Responsibilities

| Module | File | Responsibility |
|--------|------|----------------|
| **StrokeCoordinator** | `src/core/stroke/StrokeCoordinator.h` | Smooths samples, interpolates the path and computes dab spacing and dynamics. `js/src/brush/nativeStrokeCoordinator.ts` exposes it to `usePainting`. |
| **DabRouter** | `src/core/stroke/DabRouter.h` | Routes dabs to native canvases. `js/src/node-graph/hooks/nativeDabRouter.ts` supplies the targets and session hooks. |
| **NativeStrokeSession** | `js/src/canvas/nativePainting.ts` | Per-node stroke wrapper over the native `CanvasHandle`: begin/dab/commit, undo/redo, selection mask, composite texture id. |
| **brushSettingsToCanvasStrokeOpts** | `js/src/canvas/brushSettingsToCanvasOpts.ts` | Translates `BrushSettings` into native `CanvasStrokeOpts`; resolves shape/grain textures (LRU-capped cache). |
| **usePainting** | `js/src/node-graph/hooks/usePainting.ts` | Manages sessions, QuickShape and recording. `usePaintingLayerOps.ts` builds paint actions. `usePaintingLassoMask.ts` supplies clip masks. |
| **usePaintingQuickShape** | `js/src/node-graph/hooks/usePaintingQuickShape.ts` | QuickShape's paint-path seam. Once snapped, the shape OWNS the in-flight stroke layer: every pointer sample and every live-pointer catch-up sample moves the shape's live vertex instead of reaching the coordinator, and the re-replay is coalesced to one batched restamp per display frame (a re-replayed circle is hundreds of dabs; at device event rate that is what made a held shape trail the cursor). |
| **Native canvas** | `src/core/canvas/` | Owns pixels: per-layer textures, composite, GPU stamping, paint history (undo/redo), lasso mask state. |
| **image** | `js/src/nodes/io/image/definition.ts` | Pipeline integration. Reads `paintCanvasTextureId` from instance state, implements the priority chain for execute output. |

## Data Flow

### Stroke Lifecycle

1. **Pointer down** (brush tool active): `usePainting.beginStroke` starts a `StrokeCoordinator` stroke in world coordinates (settings hydrated from the active brush via `brush-library`).

2. **Pointer move** feeds samples to the coordinator. It smooths positions, interpolates the spline and emits dabs.

3. **First contact** opens a session for each target. The native router then stamps directly. The JavaScript fallback routes through `handleWorldDab` and calls `session.dab(x, y, radius, opacity, rotation?, final?, wet?, roundness?)`.

4. **Pointer up** ends the input. Once any taper settles, `session.commit()` finishes the stroke. `buildPaintAction` adds it to the ActionLog and a change to `paintVersion` triggers pipeline evaluation.

### Pipeline Integration

When `image.execute()` runs after a paint stroke:
- It reads `paintCanvasTextureId` from instance state
- Compares upstream texture ID to detect changes
- Returns the paint canvas if upstream is unchanged
- Downstream nodes receive the painted output and re-execute

## Texture Ownership Model

```
Native canvas owns:
  - per-layer textures + composite       (src/core/canvas/Canvas.cpp)
  - paint history snapshots under a budget shared across canvases

JS holds string ids only:
  - session.compositeTextureId   (bound to the node's <Image> for display)
  - paintCanvasTextureId         (instance state, read by image.execute)
  - selection mask id borrowed from the native registry or the JS fallback cache
```

**Key invariant:** the native canvas owns paint textures. The pipeline cache holds references via `paintCanvasTextureId`; `image.execute()` retains before returning paint textures as output so cache eviction can't free pixels the canvas still owns (see "Pass-through nodes" below for the general rule).

## Key Algorithms

The interpolation/dynamics layer is documented in `js/src/brush/README.md` (1-Euro filter constants, pressure-driven taper, velocity signal, determinism). Summary:

- **1-Euro adaptive filter** on position only (single shared-cutoff 2D filter; pressure passes raw so the lift-off ramp drives the natural taper).
- **Centripetal Catmull-Rom spline** (alpha=0.5) over a 4-point sliding window; adaptive subdivision keeps sub-segments under 1/4 dab spacing.
- **Per-stroke seeded randomness** (`Rng`, Mulberry32 keyed by strokeId) so recorded strokes replay identically.
- **GPU stamping** in the native brush kernels (`brushStamp`, `brushStampTextured`, `brushSmudge`; Metal + HLSL twins), including watercolor rendering modes and grain.

## Coordinate Transform Chain

```
Container coords (pointer event)
  -> screenToWorld(x, y)        [inverse viewport pan/zoom]
  -> world-to-node-local        [subtract node position, inverse rotation]
  -> node-local-to-texture      [computeContainTransform: contain letterboxing]
```

Brush size transforms with the same chain. Always use `computeContainTransform` from `js/src/node-graph/imageContainTransform.ts`; don't re-derive the letterbox math inline.

## Undo / Redo

Paint undo is two coordinated systems:

- **Native paint history**: each canvas keeps undo/redo snapshot stacks. Every snapshot is cropped to the region its edit touched (a long stroke keeps only the 128 px tiles it reached), wet, edge and retouch strokes included. Paint undo has no step cap: Image-node and flipbook scopes are uncapped (`PAINT_SCOPE_CAP`). All canvases share 256 MiB of GPU space, 256 MiB of memory and up to 4 GiB on disk. Disk use is also limited to a quarter of the volume's free space plus existing spill space, taken together. The store keeps the newest entries on the GPU, older ones encoded losslessly in memory, older still in a per-session spill file, and past the disk budget the oldest steps drop (`src/core/canvas/README.md` § "Paint history tiers"). When they drop, the undo log drops the matching steps on the next append, an undo that cannot follow its pixels is refused (the action's `revert` returns `false`), and the History popover says older steps were dropped. If a paint scope is ever capped again, an evicted paint action trims its own canvas entries by serial (`discardHistoryThrough`).
- **ActionLog**: every committed stroke / layer op is an action in scope `node:<id>` built by `buildPaintAction` (`usePaintingLayerOps.ts`). Cmd+Z walks the ActionLog; a paint action's revert calls `session.undo()` and re-registers the textures (instance state + pipeline).

**Contract: never call `session.undo()`/`session.redo()` outside an ActionLog action's revert/apply.** A direct call desyncs the ActionLog cursor from the native history stack, and skips the texture re-registration that keeps the pipeline and display pointing at live ids. (This contract replaced the old `paintUndo()` wrapper, which was deleted along with the JS BrushEngine.)

The per-Image-node history scrubber replays the `node:<id>` scope only. Lasso changes live in the `graph` scope.

## Testing

Stroke math is unit-tested in `js/tests` (`brush-dynamics`, `brush-smoothing-lag`, quickshape suites); the native stroke path is covered end-to-end by the painting suites (`brush-minimal-painting`, `canvas-native-*`, `canvas-undo-byte-cap`, `lasso-brush-clip`). For end-to-end stroke simulation in tests, use the helpers from `js/tests/node-graph-utils.ts`:

```typescript
import { paintStroke, paintStrokeOnNode } from "./node-graph-utils"

// Raw screen coordinates
paintStroke(100, 200, 300, 200, { steps: 15, pressure: 0.8 })

// Relative to a node's center
paintStrokeOnNode("image-1", 100, 0)  // horizontal stroke
```

These inject the full pointer event sequence (down → interpolated moves → up) with flush between each step. Requires the NodeGraph to be in paint/brush mode.

## Paint Persistence

Paint data is persisted into `.mage` documents via the SQLite `BlobStore`. On Save, each canvas layer is exported as bytes and written as an asset; on Load, the asset is fetched through `context.readAsset` and uploaded into a new texture via `gpu.loadImageFromBytes`: no `/tmp` round-trip. See `bakePaintedTextures` / `restoreCanvasData` (`js/src/app/paintPersistence.ts`, exported from `js/src/app`) and `js/src/nodes/io/image/definition.ts::executeWithLayers::getTexture` for the lazy-restore path.

## Asset-ref invariant: `.mage` is the only container

Node `params.assetRef` (and equivalents like `BrushNodeParams.previewThumbnail`, instance state `canvasDataAssetId`) must hold ONE of: an embedded ref `"assets/<id>"`, an MAL ref `"mal:<id>"`, or an external read-only filesystem path the user explicitly supplied.

**Never write user-supplied bytes (pasted image, capture, baked canvas) to `magerie.fs.tempDir` and store the resulting path in node params**: the OS sweeps tempDir, the saved board breaks. Always go through `docContext.embedBuffer` (in-memory bytes) or `docContext.embedFile` (Finder-dragged files), which writes to the active document's BlobStore and returns `assets/<id>`.

The `DocumentHandle` is always-live: untitled docs run on a draft `.mage` in the session dir (`js/src/document/draft.ts`) so `embedBuffer` never returns null in production. To READ embedded bytes for GPU upload, use `handle.readAsset(ref)` + `gpu.loadImageFromBytes`: never `extractToTemp + loadImageFromFile` (the disk round-trip is a deleted code path).

The bake path (texture → PNG bytes for `handle.writeAsset`) uses the in-process `gpu.encodeTextureToPng` on both platforms (ImageIO on macOS, WIC on Windows), with a disk round-trip fallback when the encoder returns nothing (shared helper at `js/src/pipeline/gpu/encodeTexturePng.ts`, exported from `pipeline/`).

Drafts are deleted on document switch (open / new / save-to-different-path) and stale drafts (>24h) are purged on launch.

## Pass-through nodes: refcount semantics

The native scheduler's output cache eviction handler releases GPU textures on cache invalidation: if two cache entries share the same `textureId` without an independent refcount, the first eviction frees it and the second causes a use-after-free segfault.

- GPU path: use `passThroughGPUHandle(prefix, handle, gpu)` from `js/src/nodes/imageHandles.ts`: bundles `retainTexture` + `createGPUImageHandle`.
- CPU path: use `cloneHandle()`.
- `js/tests/passthrough-refcount.test.tsx` enforces the invariant for all known pass-through nodes (Switch, Image upstream, Multi-Blend single-layer).

Use `replaceConnection` for connection swaps: separate `removeConnections` + `addConnection` causes a transient state where the node runs with a missing input → triggers pass-through and texture ownership bugs.

## Pipeline cache eviction during playback

`PipelineImpl::EnforceCaps` pins every node's current output through `_lastKeyByNode`. Entry and byte limits apply to older results. Playback can evict those results while a static node's current output remains available.

## Lasso clipping

Brush dabs are clipped to the active lasso selection at sub-pixel
fidelity by sampling a per-node mask texture inside the brush GPU
shader. No JS-side dab-center check.

**Mask creation.** For an unrotated node with a live native session and
no instance source, `usePaintingLassoMask.ts` asks
`magerie.lasso.state.maskForCanvas` for a mask. The native registry owns
the texture. For other nodes, or if the native call returns no texture,
`buildBrushClipMask` rasterizes the selection in canvas coordinates and
JavaScript uploads it. Inversion is already part of the selection geometry.
`session.setSelectionMask(maskId)` gives the brush shaders a borrowed mask.

**Smudge specifics.** Both write-site AND read-site are clipped:
`blendAmount *= destMask` AND `sampled = mix(existing, sampled,
srcMask)`. Source pixels outside the selection are softly replaced by
the existing destination value, so smudge inside a selection cannot
pull in colour from outside. (The simpler write-only clip would let
smudge bleed at the boundary.)

**Cache lifetime.** The JavaScript cache owns only the fallback textures.
A change to the selection version, node transform or canvas size invalidates
the cached mask. The hook releases it when replacing it, switching to a native
mask or clearing the cache.

**Selection-overlap short-circuit.** If `buildBrushClipMask` returns
`null` (selection is active but doesn't overlap this node's canvas
extent), `usePainting` skips the dab silently for that node. Other
overlapping nodes in the same stroke continue painting. Brush nodes
(preview canvases) bypass the mask path entirely.

**Tests.** `js/tests/lasso-brush-clip.test.tsx` covers
`buildBrushClipMask` correctness, mask threading, and end-to-end pixel
readback (a real-GPU stroke through a half-coverage mask + a real-GPU
smudge across a coloured boundary).

## Painting gotchas

- **Paint undo flows through ActionLog actions, never direct `session.undo()`.** See the Undo / Redo section above: `buildPaintAction` is the blessed wrapper; a direct call desyncs the ActionLog cursor and skips texture re-registration.
- **Pipeline textures may not exist for newly-added nodes.** The pipeline may not have executed yet (the native scheduler debounces and runs per-frame slices; playback flushes at ~32ms). Fall back to loading the node's `assetRef`: `assets/<id>` refs go through `docContext.readAsset` + `gpu.loadImageFromBytes`; raw external paths use `gpu.loadImageFromFile`.
- **The live preview composite is region-based: anything that REMOVES ink mid-stroke must refresh the region it removed.** `Dab()` only re-blends its own footprint into the layer texture, so ink is erased on screen solely by something re-compositing over it. `ClearStrokeLayer()` therefore refreshes the removed ink's bounds itself: without that, a re-stamp landing anywhere else leaves the old stamp visible until commit. This was invisible for the width catch-up (its re-fire lands on the same pixels) and glaring for a QuickShape drag, which leaves a trail of every frame it passed through, worst when moving fast enough that consecutive shapes stop overlapping.
- **Use `blendTextures` not `copyTexture` for texture cloning.** `copyTexture` (raw blit) may not resolve pipeline textures correctly. Use `gpu.blendTextures(sourceId, transparent, 0, 1.0)`.
- **Stroke overlays must match node `resizeMode`.** Image nodes use `resizeMode="contain"`, which adds letterboxing. Use `computeContainTransform(containerW, containerH, canvasW, canvasH)` from `js/src/node-graph/imageContainTransform.ts`: returns `{ scale, offsetX, offsetY, toTexture(x, y), containerSizeToTexture(size) }`. The same helper is used by painting (dab → texture space), snap-to-texture (visible size), and hit-testing; don't re-derive the math inline.
