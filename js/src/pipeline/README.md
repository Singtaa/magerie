# Processing Pipeline

Node graph execution engine: JS shim over the native C++ scheduler (`src/core/pipeline/`).

## Overview

Post-#141 P5, the pipeline scheduler, cache, and dirty propagation live in C++ (`magerie.pipeline.*`). The JS side is a thin shim (`NativePipelineEngine`) that:

- Marshals graph topology and parameter updates into the native pipeline.
- Dispatches node-type executors (declared in `../nodes/`) from the SafeJSCall callback the native scheduler invokes per dirty node.
- Translates native `NodePortOutput` shapes into the tagged-union `NodeOutput` the rest of the JS app uses.
- Holds JS-side bookkeeping that cannot cross the binding cleanly:
  - **Renderable closures** (renderer2d outputs): kept in a stash and referenced by `<nodeId>|<portId>` sentinels.
  - **Paint-texture retain dance**: extra GPU refcount per paint key so strokes survive output-cache evictions during playback.
  - **Time-driven values**: JS reads the time-typed nodes' cached outputs to feed React subscribers (`PlaybackStore`).

## Usage

```tsx
import { usePipeline } from "../pipeline"
import type { ExecutableNode } from "../pipeline"

function NodeGraphEditor() {
    const { state, setGraph, updateNodeParams, execute } = usePipeline({
        autoExecute: true,
        debounceMs: 100,
    })

    useEffect(() => {
        setGraph(nodes, connections)
    }, [])

    const handleBlurChange = (radius: number) => {
        updateNodeParams("blur-1", { radius })
    }
}
```

The hook makes one engine per mount and disposes it on unmount (#1098): the native pipeline, its cached outputs and their textures, and any retry waits go with the component. A JS reload runs no unmount; the runtime teardown frees the native side there (#1092).

For tests that need direct engine access:

```tsx
import { NativePipelineEngine } from "../pipeline"

const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
engine.setGraph(nodes, connections)
engine.on("nodeComplete", result => { /* ... */ })
await engine.execute()
const output = engine.getNodeOutput("output-1", "out-image")
// Inside a Subgraph, by the wrapper path from the root board (#874):
const inner = engine.getInteriorOutput(["subgraph-1"], "blur-1", "out-image")
// Re-run one whose out-of-band state changed (#894): evicts it and the
// wrappers on its path, and invalidates the wrapper on this board.
engine.invalidateInteriorNode(["subgraph-1"], "blur-1")
// A filter fed a video (#1060 P2c): its live video from the sources,
// whatever render plays, which its preview shows and its Render records.
// A cache hit (an undo, a revert) brings back the one its output came with.
const live = engine.fedFilterLiveVideo("levels-1", "out-image")
engine.dispose()
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                  NativePipelineEngine (JS shim)             │
│  - executor dispatch  - renderer2d stash                    │
│  - paint retain dance - time-driven value lookups           │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼ magerie.pipeline.* binding
┌─────────────────────────────────────────────────────────────┐
│                  Native scheduler (C++)                     │
│  - topo walk + dispatch  - LRU output cache                 │
│  - dirty propagation     - tombstone for delete→undo        │
│  - bound to GraphCore (root graph) via bindGraph()          │
└─────────────────────────────────────────────────────────────┘
```

The pipeline does not own a separate "executor registry": node definitions in `../nodes` carry their own `execute()` and the shim looks them up via `getNodeRegistry().get(type)`. See `../nodes/README.md` § Pipeline Integration.

## File Structure

```
pipeline/
├── types.ts                   # Type definitions (ImageHandle, ExecutionContext, GPUContext, Renderable, PlaybackSnapshot, PipelineConfig, ...)
├── NativePipelineEngine.ts    # Shim - public surface backed by magerie.pipeline.*
├── nativePipelineHelpers.ts   # PipelineConfig + DEFAULT_CONFIG, pure predicates/config split out of the engine (#315)
├── paintTextureRetains.ts     # The engine's paint-texture retains across delete→undo, released as native drops tombstones (#820 P4)
├── engineTracking.ts          # Tests only (#661): live engines while the runner tracks them, so it can dispose what a suite leaked
├── nativeOutputCodec.ts       # NativeNodePortOutput <-> NodeOutput translation (renderer2d stash lookup)
├── transientRetry.ts          # Re-runs a board settle with a transient output on the read-retry waits (#936)
├── draftRuns.ts               # Drafts while a dial is held (#1381): ExecutionContext.draft, and the full re-run on release or a tool call's pass
├── PlaybackStore.ts           # Playback subscription store + per-node hooks (useNodeDrivenParams, useNodeOutputTexture, useFedInput, ...)
├── executable.ts              # toExecutableNode / toExecutableNodes (string -> NodeType narrowing)
├── workingSize.ts             # The graph's Working Size (Full, Half, Quarter, Eighth) and atFullSize, which exports run in
├── bringUpToDate.ts           # The pass run to its end before a node's output leaves the board (export, MCP reads, #1362); retryReason, why a retried read failed (#1364)
├── instanceStateSync.ts       # syncInstanceSharedState / syncSingleNodeSharedState
├── gpu/
│   ├── GPUContext.ts          # Wraps native magerie.gpu.* into a typed GPUContext (createGPUContext, isGPUAvailable)
│   ├── encodeTexturePng.ts    # PNG encode helper (save flow)
│   └── letterboxThumbnail.ts  # Letterboxed thumbnail texture helper
└── hooks/
    └── usePipeline.ts         # usePipeline, usePlaybackDisplay, swapRetainedTextureSet
```

Each subfolder has its own README (`gpu/`, `hooks/`).

> **Moved in #316:** `coercion.ts` (`coerceOutput`), `hash.ts` (`fnv1aHash`) and the `noise/` algorithms now live in [`pipeline-core/`](../pipeline-core/README.md). `pipeline/index.ts` re-exports the ones its callers use, so `../pipeline` import paths keep working.

## Node Types

The pipeline is type-agnostic: it executes whatever is registered in `getNodeRegistry()`. Current node categories:

| Category | Examples |
|----------|----------|
| INPUT | image, brush, number, color, boolean, text, markdown, vectorFrame, clipMedia, videoProxy |
| GENERATORS | noise, gradient, solidColor, sdfShape, pattern, scatter, sl (Shader), math, remap, smooth, time, switch |
| FILTERS | blur, sharpen, transform, levels, colorAdjust, dropShadow, channel ops, normalMap, material, `addon:*` models, etc. |
| BLEND | blend, composite, mask, multiBlend, materialBlend, videoTimeline |
| OUTPUT | export, publish, terminal, videoExporter, videoMonitor |

See [`../nodes/README.md`](../nodes/README.md) for the full registry.

### GPU Execution Context

Node definitions that require GPU access should use `GPUExecutionContext` instead of the base `ExecutionContext`. This provides a typed `gpu: GPUContext` field guaranteed to be non-null:

```tsx
import type { GPUExecutionContext } from "../pipeline"

const blurNode: NodeDefinition = {
    execute(ctx: GPUExecutionContext) {
        const result = ctx.gpu.blendTextures(input, overlay, mode, opacity)
    }
}
```

`ctx.getShownOutput(portId)` is the node's own current entry: what the board shows for it now, hit or run (#885). A cache hit runs no executor, so state an executor keeps from its own runs can be older than what is on screen; read this instead when the shown picture is what matters (the Image node's kept picture). A node whose kept state must follow the shown output at once, not at its next run, defines `recall(nodeId, outputs)` (`NodeDefinition.recall`): the shim calls it on every cache hit, before the board hears of it. The Creature body parts copy the shown mesh back into the node's mesh there, so a Skeleton wired to one fits the body on screen after an undo.

## Cache Strategy

The native scheduler maintains a content-addressed LRU cache keyed by `nodeType | paramsHash | inputsHash | outputWidth | outputHeight`. Two nodes with identical inputs/params share one cache entry. Defaults:

- **512 MB** max bytes
- **100** max entries
- Eviction emits `OutputEvicted` events; the shim subscribes and releases the GPU texture for evicted entries.

### inputs hash: connection identity + entry version (AGR #303)

Native's `inputsHashSeed` is `${sourceNodeId}@${sourcePortId}#${entryVersion}|...`, where `entryVersion` is a monotonic stamp assigned at every `CacheSet`. Fresh upstream content therefore re-keys the transitive downstream automatically; an upstream cache hit keeps downstream keys stable, so the downstream cache-hits too. Param-revert / A-B toggles become a pure cache walk, pinned by `execute-pass param-toggle` in `js/tests/bench/`.

Consequences:

- Mutation paths only `markNodeDirty`. There is no downstream eviction anywhere (the old `evictTransitiveDownstreamCache` is deleted; do not reintroduce it).
- Time-driven nodes are the one special case: time is not in the key, so `invalidateTimeNodes` evicts each seed's OWN entries (plus marks dirty) every playback tick; downstream re-keys via versions.

## Working Size

One switch makes every picture on the board at a share of its size, so a 4k board drags live at 1k (`workingSize.ts`). The scale lives natively (`Pipeline::SetWorkingScale`, held with the per-node sizes in `PipelineOutputSizes`; the engine's `setWorkingScale`): `PrepareDispatch` multiplies every resolved output size, the node's own or the default, by it (rounded, at least 1 px), except a filter child run sized to a video frame. It keys every entry (`|ws=<scale>` in the params hash below Full), and a change marks every node dirty, so going back to a scale finds its pictures still cached.

- **Generators** draw at `drawSize(params, context)` (`nodes/_drawSize.ts`): their own Width and Height times `context.workingScale`, else (Auto) `context.outputSize`, already scaled. The own size is read there because a subgraph interior gets none pushed. Native Noise and Gradient do the same (`DrawSize` in ExecutorRegistry.cpp). A node sized by something other than its picture (a mesh grid, a sample count) multiplies by `context.workingScale` (`req.workingScale`).
- **Filters** follow their input and need nothing.
- **What leaves the board is Full**: the export paths read inside `atFullSize(pipeline, read)`, which switches to Full, runs the read (its `bringUpToDate` pass included) and puts the scale back. A read after a dialog runs it again at the write. Pictures and `stats` for an agent follow the Working Size. The video exporter does not switch yet: its composition holds the board's textures across an async render.
- **Saved with the document** as `workspace.workingScale` (absent = Full), read through `parseWorkingScale`; set from the Main Board popover, the `working_size` tool, or `board.workingSize` in a script (`app/useWorkingSize.ts`).

## Dirty Propagation

When a node changes (params updated, connection added/removed):
1. The shim calls `handle.markNodeDirty(nodeId)`.
2. The native pipeline propagates dirty transitively via the bound GraphCore's downstream walk.
3. On next execute, dirty nodes go through cache lookup → executor dispatch.

## Native Latest-Wins Scheduler (AGR P2.5)

Scheduling policy lives native: mutations call `handle.requestExecution()`, and `App::Update` ticks each pipeline once per frame (`Pipeline::Tick()`), applying leading-edge / trailing / max-wait (2× debounce) and running at most one budget-bounded epoch slice per frame. A request landing mid-epoch restarts it (latest wins). A change to a node whose downstream cone already has a wave in it (a node there dirty, running or parked) re-dirties only the part of the cone that wave has passed (`PipelineWaves`, native, #1314). The wave in flight goes on, and a node whose input is dirty again may still read that input's newer output. After each slice and settle, `CatchUp` re-dirties any node that ran on an input older than that input's output now. When the cone has nothing left in flight it is re-dirtied once whole, mostly cache hits, so its end holds the final values. Re-dirtying the whole cone on every drag value restarted the wave from the top, and since each JS executor costs a frame, the board's last node never changed during a drag. Holding the cone until each wave landed slowed the node right below the dragged one from about 105 changes a second to 14. The next hop of a running wave (an async settle, a caught-up node) asks with `RequestResume`, which skips the debounce: the debounce batches edits, and waiting it out on every hop put 50 ms per JS node between a release and the board's end. A synchronous `execute()` and `cancel()` re-dirty every pending cone first. Pinned by `js/tests/upstream-drag-reaches-terminal.test.tsx`. With no drag on, an async settle runs the ready nodes below it at once, 2 ms of them per 8 ms (native `ReleaseHops`), so a release reaches a 24-op JS chain's end in about 50 ms instead of 250; during a drag they wait for the slice, since there they cost 12% of frames. The gesture fast lane holds the engine's `setGestureActive` for the drag, and clears it however the drag ends (`js/tests/drag-release-hops.test.tsx`). The shim's former AGR-INTERIM JS scheduler (debounce timers + slice loop) is deleted; `scheduleExecution` is a pure forward. Scheduler counters via `handle.getSchedulerStats()`. Cache caps are a HISTORY budget: pinned current outputs are exempt from the cap arithmetic, so big documents keep their param-toggle/revert cache (caught by the full bench sequence, where the 100n suites saturate the entry cap).

## Budgeted Epoch Slicing (AGR P2.2a)

The auto-scheduled pass runs as an **epoch** consumed in budget-bounded slices: one native `ExecuteSlice(sliceBudgetMs)` per frame from `Pipeline::Tick()` (JS binding `executeSlice`), so a heavy chain no longer blocks the main thread for a whole pass. The epoch snapshots the topo order + a `TopologyGeneration()` stamp at start; a topology change mid-epoch aborts it (dirty states persist, the scheduler starts a fresh epoch, content-keyed cache hits make the re-walk cheap - latest wins). A newer scheduled pass or a manual `execute()` supersedes a still-slicing epoch via `abortEpoch()`. The public `execute()` stays fully synchronous (tests, playback tick). Pinned by the "#304 P2.2a" suite in `js/tests/playback-pipeline.test.tsx`; the `sliceBudgetMs` config option (`PipelineConfig`, default 4) is a deliberate test hook (0 = one node per slice).

## Batched Settle Delivery (AGR P2.4)

Executed/cache-hit settles are delivered in ONE native→JS crossing per slice (= per frame), per sync pass, and per async settle, with outputs INLINE from the cache entry. This replaced the per-node `nodeExecuted`/`nodeCacheHit` SafeJSCall bursts and the per-port `getNodeOutput` round-trips + paramsJson re-parse that followed every pass (audit B8). The shim translates each record locally (JS mirror + registry; bound-graph fallback for raw-handle harnesses), re-emits per-node `"nodeComplete"` so existing listeners keep their contract, and emits `"passDelivery"` with the whole batch. Raw handles WITHOUT a registered batch sink keep the per-event behavior (native-pipeline binding tests). Deliberate deviation from spec C5: the 32ms playback flush keeps `flushSync`: on LegacyRoot it IS the setState batching mechanism (each listener setState would otherwise be its own reconciler pass; see usePipeline.ts). During a gesture (the engine's gesture flag, held by the fast lane) the store's listeners are live (`js/src/live/`): a subscriber that brought a writer, NodePreview's texture through `useNodeOutputTexture`'s third argument, takes each flush natively, and its React update runs once when the flag clears (#1321).

## Async Executors (suspend/resume, AGR P2.3a)

Executors that resolve within the binding's microtask drain (the common `async`-without-real-awaits case) behave as before. A GENUINELY pending promise (real timer/file/network I/O) now SUSPENDS the node instead of erroring:

1. The scheduler parks the node (state stays `executing`, no cache write) and remembers the dispatch cache key + a monotonic dispatch seq.
2. The pass continues. A node whose direct upstream is parked stays dirty and is skipped; its consumers cache-hit the last consistent outputs (entry versions keep that sound), so the board shows stale-but-coherent state while the work runs.
3. Settlement delivers via `completeAsyncNode(nodeId, seq, outputs)`. Two staleness gates, both required: the seq must match the live park (a re-dispatch supersedes older flights), and the dispatch-time key must equal the key re-derived from current params/inputs. Stale results are DROPPED and the node left dirty: latest wins. A key can still match after a change re-dirtied the node in flight (its upstream, dirtied by the same change, holds its old output until it runs), so a third check compares the node's dirty stamp at dispatch and at settle: a re-dirtied node keeps its result (right for the inputs it read) and stays dirty, and a failure on it is not kept (#1315, `js/tests/pipeline-async-redirty.test.tsx`). The dragged node is the one exception to "a re-dispatch supersedes": while a gesture is on, a node whose own params moved since its parked run began keeps that run (native `PipelineWaves::HoldsRun`). The new dispatch waits, the late result is kept and shown, and the settle asks for the next run on the params the node has then. So a JS executor slower than the gap between moves shows its runs, one behind the slider, where dropping each one left its preview frozen until release (Windows' 60 Hz test window showed 2 of 189 runs). One run is in flight, never a queue (`js/tests/preview-live-during-gesture.test.tsx`).
4. The shim wakes the scheduler on settle so downstream follows on the next pass.

Pinned by the "#304 P2.3a" suite in `js/tests/playback-pipeline.test.tsx`. Executors should still poll `context.isCancelled()` inside long dispatch loops (see types.ts).

## Performance

### Playback Architecture
During animation playback, the pipeline executes at ~30fps via chained `setTimeout`. Hot display values (`currentTime`, `drivenParamValues`, `nodeOutputTextures`) are delivered to UI components via a subscriber pattern (`subscribePlayback` / `usePlaybackDisplay`) so that only the graph subtree re-renders: not the entire App.

### GPU Texture Lifecycle
- Cache eviction triggers `OutputEvicted` events → shim releases the GPU texture via `realReleaseTexture` (decrements both `gpuContext` and the native pipeline's keepalive map).
- **Paint-texture retain dance:** `setNodeInstanceState` takes a JS-side retain for paint texture keys (`paintCanvasTextureId*`) so strokes survive output-cache evictions. An executor's `context.setState` of such a key hands over the reference it made (`PaintTextureRetains.adopt`): it takes no second one, and a run whose node was removed meanwhile writes nothing and gives the reference back (#1488). The retain moves between the active set and the tombstone pool across delete→undo. The retain is released when native's tombstone LRU (cap 20) reports the node dropped; the shim keeps no count of its own (#820 P4). A subgraph level swap (`setGraph(nodes, connections, { levelSwap: true })`, from `useSubgraphNavigation`) is not a delete: the level it leaves keeps its instance state and retains, untombstoned, until it comes back or `purgeRemovedInstanceStates` (a document switch) drops it.
- **Display-layer retain/release** (in `usePipeline`): textures committed to subscribers via `flushPlaybackState` move from a pending to a committed retain set (`swapRetainedTextureSet` for material channel sets); the previously committed ids are released via `engine.releaseTexture` only AFTER the store update, so the native `ImageElement` never holds a raw GPU pointer to an evicted entry.

### Time Node Index
- `timeNodeIds` set: O(1) lookup of time-dependent nodes (vs scanning all nodes per tick). Membership is per NODE: a type whose `capabilities.timeDependent` is a function of params (Particles' Motion) joins on add / setGraph / `updateNodeParams` only while the function says so; `filterTimeDependentNodeIds` covers Image nodes whose filter subgraphs contain time-dependent nodes (`setFilterTimeDependentNodes`), `scriptTimeDependentNodeIds` covers JavaScript nodes with an active `onFrame`. All three seed `invalidateTimeNodes()`. `isTimeSeedNode` (nodes/registry) is the per-node answer for the first two; a Timeline drop asks it too, so what renders on a drop is what animates on Play (#863). A Subgraph wrapper whose interior moves at any depth is seeded too (`subgraphTimeSeeds`), and a tick also evicts the interior ids `interiorTimeSeedIds` names, since interiors cache under bare ids (#864). Except a wrapper that only feeds layer filters (an Image layer's `filterNodeId`, nothing wired from it, `filterOnlySubgraphIds`): the layer runs that interior itself, so the wrapper's own pass would run it a second time on an unwired Source; it sits out unless a bake reads inside it (`invalidateTimeNodes(inside)`, #1057), and a new wire from it re-runs it, paused too, since its output can be an old time's.
- Rebuilt on `setGraph`, maintained incrementally on `addNode`/`removeNode`.
- Used by `invalidateTimeNodes()` and `getTimeDrivenValues()`.

## Current Limitations

- **Synchronous GPU FFI**: `createNoiseTexture()` / `blendTextures()` block the JS thread.
- **No executor progress reporting** - `context.reportProgress` is a no-op (TODO #202); use `progress/` (`runWithProgress`) for app-level ops.

## Future Work

- Async GPU dispatch (return Promise from FFI calls).
- Drive playback from `requestAnimationFrame` for vsync-synchronized ticks (the global exists; playback still uses chained `setTimeout`).
