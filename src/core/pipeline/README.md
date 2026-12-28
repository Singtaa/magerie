# Pipeline (native)

Native node-graph execution model. Owns the scheduler state: dirty
flags, instance state, output cache (LRU + GPU-texture refcounted),
error map, removed-node tombstones. **JS owns the executor closures**:
per-node compute is invoked from the native scheduler via
`SafeJSCall`.

JS consumer is `NativePipelineEngine` in `js/src/pipeline/`: a shim
that translates graph mutations into `magerie.pipeline.*` calls and
demuxes scheduler events back into the React-facing API. The previous
JS `PipelineEngine.ts` (1639 LOC) was deleted in P5c (`e0106717`).

## Status

| Phase | Scope | Status |
|-------|-------|--------|
| **P0** | Design draft: `Pipeline.h` + `magerie.pipeline.*` binding shape. Define `PipelineState`, `NodeDirtyState`, `ExecuteRequest`, `ExecutorResult`, `PipelineEvent`, `PipelineConfig`, `CacheStats`. | ✅ |
| **P1** | Native `Pipeline` lifecycle: registry, instance state map, tombstone LRU, error map. `magerie.pipeline.{create, get, list, release}` + per-handle getters. JS engine became a thin proxy for the dirty/state layer. | ✅ |
| **P2** | Native `OutputCache`: content-addressed LRU (composite key `nodeType\|paramsHash\|inputsHash\|WxH`), entry + byte caps, touch-on-get, `cacheEvictByNode`, OutputEvicted events per textureId. Replaced the JS-side cache (`js/src/pipeline/cache/`, since deleted). | ✅ |
| **P3** | Topology indices delegated to native `GraphCore`. | ✅ (commit `e17c4e3`) |
| **P4** | Native execution scheduler: topo walk via bound GraphCore + transitive dirty propagation + per-dirty-node executor dispatch via `SafeJSCall` + cache lookup before dispatch (`NodeCacheHit` event on hit) + cooperative abort flag + per-node error tracking that skips downstream side-effects. Subgraph re-entry folded in. Debounce later moved native (`PipelineConfig::debounceMs`), and walks run as budgeted epoch slices (AGR P2.2a) on App's `_evalLane` (AGR P3.1). | ✅ |
| **P5** | Production swap: `usePipeline` returns a `PipelineHandle`. `js/src/pipeline/PipelineEngine.ts` deleted. | ✅ (P5c commit `e0106717`) |

## Why The Model Lives Native (motivation, retained for posterity)

The JS engine was **animation-scrub-rate during parameter changes**
and **frame-rate during playback** (100 ms debounce on auto-execute).
Every executor's final act is a
`magerie.gpu.*` call. The dispatch loop was one JS round-trip per
node per frame.

The output cache LRU is a **native GPU-texture lifecycle problem
masquerading as JS bookkeeping**. It retains/releases native textures
via refcount (the `passThroughGPUHandle` gotcha in `docs/painting.md`
exists because eviction crosses the JS↔native boundary). The eviction
policy lives where the resource lives.

Pushing the scheduler into C++ collapsed the per-node round-trip to
a single `SafeJSCall` for unmigrated node factories, and individual
nodes can migrate native one PR at a time after that. Future audio /
video domains plug into this substrate.

## Boundary Design

- **JS owns executors.** The node registry (factory closures + node-
  type metadata) stays JS-side. Per-node compute logic: currently
  shaders, GPU calls, parameter coercion: runs in JS. Individual
  nodes can move native one-by-one over time, but the per-node
  contract stays the same: `executor(nodeId, inputs, params, gpu) →
  outputs`.
- **Native owns scheduler state.** `PipelineState` (dirty flags,
  instance state, errors, cached output handles), `OutputCache` (LRU
  + GPU refcount), topological sort + dirty propagation, dispatch,
  abort, debounce. Native calls back into JS via `SafeJSCall` for
  each node's executor until that node migrates native.
- **Topology indices live in GraphCore, not the scheduler.**
  `connectionsByTarget`, `timeNodeIds`, `filterTimeDependentNodeIds`
  migrate as part of #142. The scheduler consumes them via the
  GraphCore handle (P3 already shipped).
- **No reactive-state coupling at the boundary.** The scheduler
  emits events (`NodeExecuted`, `OutputEvicted`, …) for UI to
  observe; UI does not poll native state per frame.

## API Boundaries (committed in P0)

| Responsibility | Owner |
|----------------|-------|
| Per-node executor closure (`(inputs, params, gpu) → outputs`) | JS |
| Node-type registry (factory + metadata) | JS |
| Dirty flag storage + propagation | Native |
| Instance state map (per-node JSON kv) | Native |
| Removed-node tombstone LRU + texture retain/release across delete→undo | Native |
| Output cache (LRU + GPU refcount + eviction) | Native |
| Topological sort + dispatch loop | Native |
| Abort / cancel | Native |
| Auto-execute debounce | Native |
| Subgraph executor (re-entered scheduler with child context) | Native (P4) |
| GPU resource handle (texture id) lifetime | Native (renderer-side) |
| Param hashing for cache keys | JS (until executor migrates native) |

## Module Shape

- **`Pipeline.h`**: public class declaration + sub-types
  (`NodePortOutput`, `NodeDirtyState`, `ExecuteRequest`,
  `ExecutorResult`, `PipelineEvent`, `PipelineConfig`,
  `CacheStats`). PIMPL'd via `PipelineImpl`.
- **`Pipeline.cpp`**: implementation. Owns `PipelineImpl` with
  state maps, cache, scheduler. `PipelineRegistry` hands out handles
  by id.
- **`PipelineDrivenParams.{h,cpp}`**: param-driving inputs (#465 K0).
  `MergeParamDrivingInputs` writes each wired `in-param-<key>` number
  into a request's paramsJson at dispatch prep.
- **`PipelineDispatchContext.h`**: what one node dispatch reads, types only:
  `GraphView` (the epoch snapshot or the live graph) and `SubgraphContext`
  (an interior run's injected inputs, time, frame size and board path).
- **`PipelineWaves.{h,cpp}`**: pipelined waves (#1314). A change while
  a wave is in the node's cone re-dirties only the part that wave has
  passed. A node may read an input that is dirty again once that input
  has produced since the node last ran, and `CatchUp` re-dirties a node
  that ran on an older input. Pipeline.cpp supplies node state through
  `PipelineWaves::Host`. `ReleaseHops`: after an async settle on main
  with no drag on (`Pipeline::SetGestureActive`, held by the JS gesture
  fast lane), the ready nodes below run at once, 2 ms of them per 8 ms,
  instead of one JS hop per frame. During a drag they wait for the slice.
  `HoldsRun`: during a drag, the dragged node keeps its parked run where
  a re-dispatch would supersede it, and the settle shows it and asks for
  the next run: one run in flight, one behind the slider.
- **Settles reach JS in the order they were made** (#1513). Every batch, a
  slice's posted from the eval thread or a settle made on main, joins one
  line (`FlushBatch`), and main delivers it oldest first (`DeliverBatches`).
  Pinned by `js/tests/pipeline-settle-order.test.tsx`.
- **Own-state types** (`Pipeline::SetOwnStateTypes`). The cache key is by
  content (type, params, inputs, size) and leaves the node id out, so
  nodes of the same content share an entry. A node whose output depends
  on state outside its params (a Mesh node's mesh) must not: its type is
  named in this list, set by the JS node registry from `ownState`
  definitions, and its key then carries its id. Pinned by
  `js/tests/mesh-pipeline.test.tsx`.
- **Side-effect types** (`Pipeline::SetSideEffectTypes`). A node whose
  work is an effect on state kept by its id, not its outputs (the
  Scene's wired objects, set from `sideEffect` definitions), takes a
  cache hit only on its own last run's key (`pipeline_types::HitServes`). An
  entry from an earlier run does not put that state back, so a wire
  from A to B and back to A runs it again (#1431). Pinned by
  `js/tests/scene-wired.test.tsx`.
- **Label readers** (`Pipeline::SetLabelReaderTypes`). A node of a type
  in this list (set by the JS node registry from `readsInputLabels`
  definitions: the Scene) gets `ExecuteRequest::inputSources`, each wired
  input's source label and type, read from the graph view at dispatch;
  other types pay nothing. A label is in no key and no content hash, so
  a rename re-keys nothing: the JS engine (`relabelNode`, and `setGraph`
  for a label an undo brings back) evicts and marks the label readers
  wired from the renamed node, and nothing else runs. Pinned by
  `js/tests/graph-pipeline-sync-actions.test.tsx`.
- **`PipelineOutputNotes.{h,cpp}`**: what an answer says beside its
  pixels, read by every settle. `InheritTransient` (#936);
  `ErrorOfOutputs`, an error output, which is the node's error as a throw
  is (Errored, listed, on the board) and is cached all the same, so a
  cache hit shows it again without a run (#1402); `WaitingOfOutputs`, the
  inputs a node with nothing wired waits for, which `GetNodeWaiting` reads
  off a node's current answer (#1402).
- **`PipelineOutputSizes.{h,cpp}`**: the size each node's picture is
  made at: its own (pushed by the JS shim), else the default, times the
  graph's Working Size (`SetWorkingScale`, js/src/pipeline/workingSize.ts);
  a filter child run's video frame replaces the default and is never
  scaled (#455). A value the pipeline copies into each epoch.
- **`PipelineRegistry.cpp`**: the live pipelines by id (`PipelineRegistry`,
  declared in `Pipeline.h`).
- **`PipelineRegion.{h,cpp}`**: filters on video (#1060).
  `FedVideoInputs` finds a follower's image inputs that carry a video
  (a linked Subgraph's image slots read from its inside);
  `RegionCopies` builds a region's private copy and what a run injects.
  `PipelineImpl::RunRegion` runs it through the child-run contract.
- **`PipelineInteriorTable.{h,cpp}`**: the interior table (#874), what
  each linked Subgraph's inside produced on the board's own pass, by board
  path, each row holding its own retain. `Pipeline::GetInteriorOutput`
  reads it; a Subgraph fed a video keeps an empty row (#1060).
- **`PipelineNodeTypes.{h,cpp}`**: the node types every pipeline reads
  from one list each, set by the JS node registry: own-state types (an id
  in the key) and label readers (`AddInputSources` fills a reader's
  `inputSources` at dispatch).
- **`ExecutorRegistry.{h,cpp}`**: the native executor twins. Node
  types registered here (`blend`, `invert`, `threshold`, `blur`,
  `sharpen`, `levels`, `noise`, `gradient`, `composite`) are dispatched
  natively via `NativeExecutorContext` (textures + cancellation) instead
  of `SafeJSCall`; `FindEnabled` / `SetEnabled` let tests fall back to
  the JS executor. **A param added to the JS definition must be read
  here in the same commit** or it is a dead control in production while
  every test passes.
- **`bindings/PipelineBindings.{h,cpp}`** (in
  `src/core/scripting/bindings/`): exposes `magerie.pipeline.*` to
  JS. Mirrors `ActionLogBindings.cpp` style (shared prototype,
  `_pipelineId` private property, registry lookup at method
  dispatch).

## Design Decisions (resolved during P0)

1. **JS owns executors; native dispatches.** Same pattern as the
   ActionLog's "JS owns apply/revert, native owns the ledger" split.
   Lets per-node migration happen incrementally without churning
   the boundary.

2. **One `SafeJSCall` per node per execute, until executors
   migrate.** No batching attempt in the first cut. Profile-driven
   batching is a P4 follow-up only if needed.

3. **Topology read from GraphCore handle (already shipped).** The
   scheduler doesn't keep its own `connectionsByTarget` index;
   GraphCore exposes one and emits change events. P3 done.

4. **Output cache key is content-addressed.** `paramsHash +
   inputsHash + outputSize`: identical inputs → cache hit, even if
   the user navigates a different graph path. See `CacheKey` in
   `Pipeline.h`.

5. **GPU texture refcount adopted by cache on `set`, released on
   eviction.** The renderer's
   `TextureRegistry` is the lifetime authority; cache holds opaque
   id strings + retain counts.

6. **External-keepalive retain/release.** Paint canvas textures live
   beyond the cache LRU horizon and must not be evicted. Cache
   tracks an explicit "keepalive" set updated via `RetainTexture` /
   `ReleaseTexture`. Mirrors the deleted JS engine's
   `retainTexture` / `releaseTexture`.

7. **Removed-node tombstones preserve texture refcounts.** The
   deleted JS impl used `retainTombstoneTextures` / `releaseTombstoneTextures`
   on insertion / eviction; native impl follows the same dance so
   undo-delete on an Image node restores its painted canvas pixels.

8. **Single `OnChange` callback per handle.** Mirrors ActionLog /
   Session / Canvas. Consumers dispatch on `event.kind`. Per-kind
   callbacks later are non-breaking.

9. **Subgraph executor folds into the main scheduler.** Per #141
   comment: the legacy `executeSubgraph.ts` was a trimmed-down
   parallel scheduler. Native re-entry with a child context prevents
   two schedulers from accreting. Shipped in AGR P5.1.2 (#321) behind
   `setNativeSubgraphEnabled`, default ON since P5.1.3:
   when on, a node carrying a `subgraph` child-graph id runs its
   interior through this same scheduler. `ExecuteSubgraphReentrantly`
   seeds external inputs into the child's exported-input interiors,
   drives each interior node through `ProcessNode` (shared LRU cache,
   shared instance state keyed by bare interior UUID), and collects
   exported-output textures back under the subgraph node's cache key.
   That key covers the wrapper's own id and its inside's content at
   every depth (`InteriorContentHash` over `GraphCore::ContentHash`,
   #877): an edit inside re-runs the wrapper whatever path made it,
   and an instance never takes its source's entry, whose output ports
   carry the source's id.
   The re-entrant call holds the recursive state lock across nested
   `ProcessNode` calls; injected + collected textures are RETAINed
   (native can't GPU-blit in Pipeline) and balanced on eviction.
   A nested Subgraph runs in its parent's context (#878): a filter,
   transition or signal run's time override, frame size, filter flag and
   per-call epoch reach every depth, and the run evicts its interiors at
   every depth (`EvictChildInteriors`) so no entry made in that context
   answers a later call.
   Interior entries cache under bare interior ids that every run of a
   child graph shares (the source and its instances, a filter run), so an
   interior output is read through the interior table (#874), never by
   bare id: `GetInteriorOutput(path, node, port)`, where `path` is the
   chain of wrapper ids from the root board. The board's own pass writes
   one row set per path (an instance has its own), each row retained and
   tagged with the wrapper's key; a filter, transition or signal run
   writes none. A wrapper hit stands only when its rows carry that key,
   so a wrapper back on an older entry (an A-B toggle, an undo of a
   delete) re-runs its inside, mostly cache hits, and the rows always
   match what the board shows. Rows are released when replaced, when
   the wrapper is tombstoned (with every path below it), on
   `ClearCache` and with the pipeline.
   An interior node's settle is never delivered to JS: no board level
   shows an interior node, and a child run outside a pass (a video frame,
   a layer filter) would otherwise leave its records queued for whatever
   level the next flush finds, such as the Subgraph's own inside just
   after you enter it, carrying textures the run already released.
   A node that fails inside fails its Subgraph (#882): the wrapper goes
   Errored with "<inner label>: <inner message>" (a failed nested
   Subgraph passes its message up as it is), and a failing pass caches
   nothing, as a failed node caches nothing, so the next pass runs the
   inside again.
   The `executeSubgraph.ts` JS mini-scheduler has since been deleted.
   In provider-less / pipeline-only contexts (no child-graph shadow
   installed, so no child GraphCore is mirrored) the subgraph node's
   JS executor produces empty outputs; see
   `js/src/nodes/graph/subgraph/definition.ts`. Production always
   installs the provider via the `useGraphHistory` mount.
   **A board region, one frame** (`RunRegion`, #1060): a filter fed a
   video is flagged before dispatch (`VideoFedInputs`, `FedVideoInputs`:
   the type's schema `followsInput` plus a video descriptor on an image
   input; a Subgraph's slot is an image slot when its inside node takes an
   image first). A fed Subgraph skips its re-entry on the board's pass; its
   region's copy re-enters the inside per frame. So the
   binding skips its native twin and JS lowers it into a video with a
   region step (docs/filters-on-video-design.md). Per frame, the
   live-frame service calls `RunRegion(graph, bindings, exit, w, h,
   time)`. The region's nodes are board nodes, whose ids the board's own
   pass caches under, so it runs on a private copy (`RegionCopies`,
   `<id>~region` ids, short port ids), rebuilt when the graph's
   `ContentHash` changes or a Subgraph in it links a new inside. A
   wire into the region from outside it is injected with the board's
   current value. Same epoch, frame size, clock and evict contract as a
   filter run; never flagged inside one. The probed overload also hands
   back what entered named inputs of region nodes in that run (`RegionInput`,
   retained for the caller): a fed node's input readout, such as Levels'
   histogram, reads its input this way.

10. **Per-pipeline `id` is registry-assigned.** Mirrors GraphCore /
    Canvas / Session. In production, one `root` pipeline exists.
    Multiple instances reserved for tests and subgraph reentry.

## Cross-Cutting

- **JSRuntime.** Borrowed by the binding layer; this header is
  QuickJS-free.
- **App ownership.** `PipelineRegistry` is held by `App` next to
  `GraphRegistry` / `CanvasRegistry` / `ActionLogRegistry` /
  `SessionManagerRegistry`.
- **GraphCore dependency.** `BindGraph(graphId)` subscribes to a
  GraphCore handle for topology + events.
- **Renderer dependency.** Cache eviction calls into
  `TextureRegistry::ReleaseTexture`; native scheduler doesn't need
  direct GPU access otherwise.

## Rules

- Pipeline does NOT execute node compute itself: every executor
  call routes to the `ExecutorRegistry` twin when one is registered
  and enabled, otherwise back to JS via `SafeJSCall`.
- Pipeline does NOT inspect param JSON or node-type metadata:
  those are opaque payloads.
- Eviction is deterministic and visible via `OutputEvicted` events
  so JS can run any per-output cleanup beyond the GPU refcount drop.
- One execute pass at a time. With an eval lane set (`SetEvalLane`,
  production), each epoch slice runs on App's single-worker `_evalLane`
  under the state lock; JS executors trampoline to main and park.
  Without one (tests), slices run on the main thread.
