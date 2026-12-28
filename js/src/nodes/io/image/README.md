# Image Node

Mutable canvas node that holds a single image. Both the pipeline (upstream connections) and the brush tool can write to it. The canvas IS the output.

- **Type:** `image`
- **Category:** INPUT
- **Display Name:** Image

## Gotchas

- `in-image`: optional
- `out-image`: canvas contents: painted, upstream, snapshot, or loaded from file
- `ImageParams` (`node-types/types/paramsIO.ts`) internal state, no UI rows, written by the painting / layers system: `paintVersion` (forces re-execution after a stroke), `locked` (ignore upstream), `layers` + `activeLayerId` (the layer stack, see [`layers/`](./layers/)), `timelapseRecording` (#461, the log the Timelapse node bakes from; default on), `timelapseDabRecording` (#554, also logs in-stroke dab motion; default off), `historyEpoch` (paint-history scope bump on disconnect-bake), retired `historyRetentionCap` (ignored; paint undo has no step cap since #766)
- Custom body: `node-graph/ImageNode.tsx`

## Execute Priority Chain

`execute()` branches into three paths, in this order:

1. **Upstream connected (and not `locked`) → `executeWithUpstream`**: pass-through upstream + retained snapshot for disconnect, with paint canvas reused when upstream `textureId` is unchanged. Layers are bypassed in this mode.
2. **No upstream + `params.layers` defined → `executeWithLayers`**: composite the layer stack via `composeLayers()` (see [`layers/`](./layers/)). Each layer's texture is resolved from instance state (`paintCanvasTextureId:<layerId>`) or lazily uploaded from its embedded asset (`canvasDataAssetId:<layerId>`); per-layer filter subgraphs run via `executeFilterSubgraph`, which calls the native child-graph re-entry path `context.runChildImageGraph(filterGraphId, inputTextureId, w, h)` (one image in, one image out; `pipe.runFilterChildGraph` in C++, AGR P5.1.x, #322). The filter's interior is mirrored into a native child GraphCore keyed by `filterGraphId:<layerId>` in instance state; the composite cache is keyed on the filter graph BY VALUE (its JSON plus `filterGraphId`; the native engine re-parses instance state on every read, so identity never held, #774) + input texture id + paintVersion.
3. **No upstream + no layers → `executeLegacySingleLayer`**: the original single-canvas path: paint canvas → snapshot → embedded `canvasDataAssetId` upload → `assetRef` (`assets/<id>` via `readAsset` + `loadImageFromBytes`, MAL/external paths via `resolveAssetPath` + `loadImageFromFile`) → blank canvas.

## Key Mechanisms

### Upstream Change Detection

The node stores `lastUpstreamTextureId` in pipeline instance state. On each execution with an upstream connection, it compares the current upstream's `textureId` with the stored value. A mismatch means the upstream produced new content (animation tick, parameter change, new connection), which invalidates any paint on this node.

### Snapshot-on-Disconnect

When upstream content arrives, the node retains a reference to it via `gpu.retainTexture()` and stores the textureId as `snapshotTextureId` in instance state. Upstream textures are never mutated in place by producers, so a refcounted reference is equivalent to a content copy for this purpose and avoids an unnecessary GPU blit per tick. If the upstream connection is later removed, the snapshot is returned instead of falling through to `assetRef`: this prevents content from reverting to the original file image when the user disconnects a filter chain.

Old snapshots are released before acquiring new retains to avoid GPU texture leaks.

The snapshot is the picture the node SHOWED when its feed went (#885). A cache hit runs no executor, so after an A/B toggle upstream (A runs, B runs, A hits) the last run's snapshot is B while the board shows A. The first run without a feed (`lastUpstreamTextureId` still set) refreshes the snapshot from `context.getShownOutput("out-image")`, the node's current entry, then clears that mark. `keepImagePicture` does the retain swap. `app/seedEnteredInputs.ts` seeds a Subgraph's input proxy on entry from the interior table through `seedFedImagePicture`, which also drops an earlier visit's bottom-layer bootstrap while it is untouched (`enteredFeedTextureId` records the feed each seed used; paint and a layer loaded from the file stay). Pinned by `js/tests/image-snapshot-toggle.test.tsx`.

### Paint Canvas Registration

The brush tool (via NodeGraph) stores painted texture IDs in pipeline instance state under the key `paintCanvasTextureId`. When `execute()` runs, it reads this value to find the paint canvas. This is the bridge between the node's paint session (whose native canvas owns the layer textures, `canvas/nativePainting.ts`) and the pipeline (which reads them).

### GPU Texture Retain/Release

Paint canvas textures are owned by the node's native canvas, not the pipeline cache. Without intervention, cache eviction would release these textures (use-after-free). The node calls `gpu.retainTexture()` on paint canvas textures before returning them as output, balancing the release that occurs when the pipeline cache evicts the entry.

The same retain pattern applies to pass-through upstream textures. A pass-through texture is created once by the upstream node but referenced by multiple cache entries (upstream + each pass-through node). Without retain, rapid cache eviction during animation causes releases to outnumber creates.

## Files

- `definition.ts`: node definition, the three execute paths, `getInstanceSharedState` (what an instance copy shares with its source)
- `layers/`: layer data model + compositing (see its README)
- `index.ts`: re-exports the node + the layers API
