# Async Graph Runtime (AGR): Spec

> **Status (2026-09): historical spec, not a description of shipped code.** Umbrella #301 closed 2026-06-12 with phases P0–P5 landed (native latest-wins scheduler, budgeted epoch slicing, batched settle delivery, suspend/resume executors, content-addressed cache, native subgraph re-entry). The shipped shape is documented in [`js/src/pipeline/README.md`](../js/src/pipeline/README.md) and `src/core/pipeline/Pipeline.h`. Known deviations from the contracts below:
> - **C2 eval thread did not ship.** The scheduler runs on the main thread, sliced per frame (`Pipeline::Tick`, `sliceBudgetMs = 4`); `IsCancelRequested()` is the cancellation token. Async GPU submission is still open (#272).
> - **C3 native signature** is `ExecutorResult(const ExecuteRequest&, const NativeExecutorContext&)` (`{ textures, isCancelled }`), not `(req, IRenderer&, CancellationToken)`.
> - **C4 `outputVersion` was not added.** `inputsHash` folds each input's content identity (textureId / valueJson) instead; `evictTransitiveDownstreamCache` is gone as planned.
> - **C1 epochId tagging** on settled nodes and the native time-driven epoch source were deferred (#325, #324).
> - **C5:** the 32 ms playback flush keeps `flushSync` (it is the LegacyRoot setState batching mechanism).
> - The `AGR-INTERIM` JS scheduler named under Simplicity guardrails was deleted in P2.5; the count is now zero.
> - **Shape-file deltas:** `src/core/pipeline/PipelineTypes.h` was never created; the scheduler, settle and cancellation types live in `Pipeline.h` (the native executor signature in `ExecutorRegistry.h`).

Contracts for moving graph loading + execution to an async-first model. Written as the Phase 0 deliverable of the AGR plan; the audit that motivates it is archived at `archive/graph-loading-audit-2026-06-09.md` (source of the B-numbered bottlenecks cited below), and the phase-by-phase migration lives in the the issue tracker umbrella issue (AGR umbrella). Background for `src/core/pipeline/`, `js/src/pipeline/` and the document-open path; the shipped shape is in `js/src/pipeline/README.md` and `src/core/pipeline/README.md`.

**The invariant all five contracts serve: the frame is sacred.** Input, layout, and render never wait on graph work.

## Why (measured, 2026-06-09 baseline)

`./bench.sh` baseline on main (see `js/tests/bench/`):

| Symptom | Bench | Number |
|---|---|---|
| Open remount storm | `full-rerender 100n` | 6.9 s of QuickJS reconciliation |
| Board pan scales with node count | `pan x10` | 11.7 ms/event @20n → 56 ms/event @100n |
| Execute pass blocks the frame | `execute-pass cold` | 7 ms @12n → 82 ms @100n (synthetic chain; real docs add decode + heavier kernels) |
| Downstream caching is defeated | `execute-pass param-cone` | ≈ cold at every size: one param change re-executes the whole chain |
| Full-graph re-push per slider tick | `param-resync` | 0.8 ms/tick @100n vs 1.2 µs targeted (~700×) |

Caveats: the synthetic chains carry no painted assets (real open cost is dominated by asset decode + remount, both worse than these numbers), and `drag-node`-style benches flush once per gesture rather than per move, so the per-move native layout tax (audit B15) is under-represented. A painted-asset fixture variant is a P0 follow-up.

## Simplicity guardrails

The simplest mechanism that preserves correctness and the measured win. Concretely:

- **One eval thread**, not a pool. Parallel branch execution is a possible future inside the same contracts; do not build it speculatively.
- **Epoch snapshots are plain copies** of GraphCore state, not COW. Hundreds of nodes × small structs + params strings: copying is microseconds. Revisit only with a measured problem.
- **Viewport priority is a sort order** over the dirty walk, not a lane/queue system. Real lanes arrive only when video/audio need them (P5), as an extension of the same epoch source.
- **Constants over config surfaces.** JS executor frame budget is a named constant (4 ms) until something needs to vary it.
- **Extend existing infra**: TaskQueue/MainThreadQueue for threading, the bench runner for measurement, FixtureBuilder for workloads, the existing event-callback binding shape for delivery. No new frameworks.
- **Name interim work.** Anything built to be replaced is marked `// AGR-INTERIM(<phase>)` at the definition site. Current count: one (JS-side latest-wins coalescing in NativePipelineEngine, replaced by the native scheduler in P2.5).

## C1. Epoch model

An **epoch** is an immutable evaluation request:

```
EpochId   = uint64, monotonic per pipeline
Epoch     = { epochId, graphSnapshot, dirtySet, time, isPlaying, sizeOverrides }
```

- **One pending slot per pipeline.** Submitting a new epoch while one runs: the pending slot is overwritten (latest-wins) and the running epoch's cancellation token is set. There is never a queue.
- **Leading-edge scheduling.** The first mutation after idle submits immediately; mutations during a running pass coalesce into the pending slot. (Replaces trailing-only debounce, which starves under continuous drags.)
- **Results are tagged** with their epochId. Delivery of a superseded epoch's results is dropped at the delivery boundary: never displayed. The board always shows state from exactly one epoch.
- **Graph edits, undo/redo, document swap** = ordinary epoch submissions (with topology in the snapshot). An in-flight pass on the old topology is cancelled and its results dropped by the tag rule; no special cases.
- **Save** reads the JS document model + last *completed* epoch's outputs (thumbnails). Never blocked by, and never reads from, an in-flight epoch.

## C2. Threading ownership

| Owner | Owns |
|---|---|
| Main thread | QuickJS (all JS, permanently: QuickJS is not thread-safe), input, Yoga, scene encode, reconciler, JS-executor slices |
| Eval thread | Execute pass, native executors, pipeline GPU encode/commit (`MTLCommandQueue` is thread-safe), output-cache read/write |

Crossings: exactly three, all via existing primitives:

1. **Main → eval: epoch submission.** `GraphCore::Snapshot()` plain copy + dirty set, handed to the eval thread.
2. **Eval → main: batched results** via `MainThreadQueue`, drained once per frame in `App::Update` (the drain hook already exists).
3. **Eval → main → eval: JS executor trampoline.** The eval thread parks the node, posts a dispatch request; main thread runs JS executor slices inside a frame budget (`kJsExecutorFrameBudgetMs = 4`); settlement posts the result back and unparks. A *pending promise suspends the node*: the pass continues with branches not depending on it. This replaces the microtask busy-drain in `PipelineBindings.cpp` (which makes truly-async executors an error today).

Texture ownership: `TextureRegistry` refcounts become thread-safe (one mutex + atomic counts). An epoch retains every input/output texture it touches and releases on delivery or drop. A node with an active paint session is **deferred out of the epoch** (left dirty for the next one); paint commit bumps the node's `outputVersion`. This serializes pipeline reads against stroke mutation without locks on the paint path.

## C3. Executor ABI v2

One registry, two executor classes; the scheduler does not care which is which beyond dispatch:

- **Native** (`src/core/pipeline/ExecutorRegistry`): `ExecutorResult execute(const ExecuteRequest&, IRenderer&, const CancellationToken&)`: runs inline on the eval thread. Target set: every node whose JS executor is a thin wrapper over one or more `gpu.*` kernels (Apply* family, blends, generators, image composite). JS keeps the node *definition* (ports/params/UI); only `execute` moves.
- **JS**: today's `execute(params, context): Promise<PortOutput[]>` signature is unchanged. New semantics: a still-pending promise suspends the node instead of erroring; `context.isCancelled()` reflects the epoch token (today it is hardwired `false`); multi-dispatch loops must poll it between dispatches.

Rules for both: no `waitUntilCompleted` inside an executor unless it must hand pixels to CPU logic (and then it runs on the eval thread); outputs are GPU handles + small JSON values, per the existing `PortOutput` shape; cancellation must leave no partial cache writes (write-on-complete only).

## C4. Cache keying

- Every node gets `outputVersion: uint64`, bumped whenever its output content changes for reasons other than params/topology: executor produced a new result, paint commit, instance shared-state sync.
- Cache key becomes `nodeType | paramsHash | inputsHash | WxH` where **`inputsHash` hashes upstream `(nodeId, portId, outputVersion)` tuples**: replacing today's connection-id-only hash that forces `evictTransitiveDownstreamCache` + O(D²) dirty chatter on every change. Both of those are deleted.
- Playback/default output-size flips must not flush the cache: size belongs to the key (unchanged), but `setIsPlaying` no longer changes resolved sizes implicitly: playback resolution becomes an explicit sizeOverride in the epoch (P5 finishes this; until then the known toggle hitch stays).
- Subgraph interiors fold into the native scheduler as nested graphs under the same keying (P5.1, #321; `Pipeline::ExecuteSubgraphReentrantly`). The Image node's per-layer filter graph rides the same re-entry path via `pipe.runFilterChildGraph(...)` (P5.1.x, #322). The old pure-JS `executeSubgraph.ts` mini-scheduler was deleted; there is exactly one scheduler.

## C5. Event protocol

- One delivery per frame tick: `{ epochId, settled: [{ nodeId, status, outputs (textureIds + valueJson inline), error? }], passState }`: replacing today's per-node SafeJSCall bursts plus per-port `getNodeOutput` round-trips plus JSON re-parse per node.
- `PlaybackStore` consumes deliveries without `flushSync`; preview `<Image>` bindings keep working as-is (texture ids).
- Progress (`reportProgress`, today a stubbed TODO) rides the same payload: `{ nodeId, fraction }`, coalesced per frame.

## Shape-file deltas (sketch: final signatures land with each phase)

- `src/core/pipeline/PipelineTypes.h` (new, never created: see the status header): `EpochId`, `Epoch`, `CancellationToken`, `NodeSettleEvent`, `PassDelivery`.
- `src/core/pipeline/ExecutorRegistry.h` (new, P3): registry + native executor signature.
- `src/core/graph/GraphCore.h`: `Snapshot()`, `outputVersion` accessors.
- `js/src/pipeline/types.ts`: `PassDelivery`, suspend-capable executor context (`isCancelled` semantics documented), epoch-tagged state queries.
- `js/src/magerie.d.ts`: pipeline handle gains epoch submission + delivery callback registration; loses per-port output getters once C5 lands.

## What does NOT change

- Node definition authoring (`js/src/nodes/` schema, port system, `docs/adding-a-node.md` flow).
- The asset-ref invariant and paint undo routing (`docs/painting.md`).
- The `.mage` container, except the additive thumbnail block (P4, format-versioned).
- GPU-first executor rule: this spec strengthens it (readbacks now also can't hide in the pass without blocking only the eval thread).
