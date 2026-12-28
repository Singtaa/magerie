# GraphCore (native)

Native node-graph topology model: owns node + connection storage,
derived indices, validation rules, change subscriptions. The
canonical source of truth for graph topology, replacing the JS-side
`GraphModel`, `DependencyGraph`, and the topology indices formerly
embedded in the JS `PipelineEngine`.

**Status: G0–G5b landed (storage authority only).** Native storage,
indices, validation, and subscriptions live behind `magerie.graph.*`.
The JS-side shadow (`js/src/graph-model/nativeShadow.ts`) flows
every commit through the native handle synchronously: native is
the parallel storage authority. **React state remains the JS input
directly** (no native-derive). The "render-authority flip"
originally planned for G5b is deferred: when reattempted, the
native→JS merge will be a fresh, narrowly-scoped contract rather
than the previous shape. The pipeline wire-up has shipped: #141
P3-P5 landed, the JS `PipelineEngine.ts` was deleted (P5c,
`e0106717`), and `NativePipelineEngine.ts` + the native Pipeline
scheduler read topology from the bound GraphCore handle instead of
via `setGraph(nodes, connections)`.

## Why The Model Lives Native

Before the native migration the topology lived in **three places**:

- `js/src/graph-model/`: `GraphModel` (operations on the `Graph`
  immutable shape, used by NodeGraph.tsx for UI rendering and the
  history reducer)
- `js/src/pipeline/graph/` (since deleted): `DependencyGraph` (rebuilt per
  `setGraph()` in the JS PipelineEngine; adjacency maps +
  sources/sinks)
- `js/src/pipeline/PipelineEngine.ts` (since deleted, P5c):
  `connectionsByTarget`, `timeNodeIds`, `filterTimeDependentNodeIds`
  (per-engine instance, rebuilt incrementally)

These were derivative state of the same source of truth. Every
mutation touched all three, with the JS reducer + PipelineEngine
synchronization handled by NodeGraph.tsx's `setGraph(nodes,
connections)` call after each action commit.

The native pipeline scheduler (#141 P4) needs topology queries:
*"what's downstream of node X"*, *"is this Image's filter subgraph
time-dependent"* - at frame rate. JS up-calls per query are
unacceptable. Native topology eliminates the round-trip.

The `.mage` document persistence is already native (BlobStore).
Today the round-trip is `bytes → JS-decoded graph → JS GraphModel →
JS DependencyGraph → indices`. Native graph collapses this to
`bytes → native graph → native indices`, with the JS UI view
materialized lazily via subscription.

Magerie will grow into video / audio domains; all plug
into this substrate. Make it native now while the surface area is
small.

## Migration Plan (per #142)

| Phase | Move | Status |
|-------|------|--------|
| **G0** | Design draft: `GraphCore.h` + `magerie.graph.*` binding shape | ✅ |
| **G1** | Native node + connection storage: add/remove/connect/disconnect/replace/setNodeParams/getNode/getConnections. `magerie.graph.{create, get, list, release}` + per-handle methods. Mutations emit events. | ✅ |
| **G2** | Derived indices: downstream/upstream adjacency (direct + transitive), topological order, time-node set, filter-subgraph time dependency. Adjacency + topo cached, invalidated on mutation. The creation order resolved to entries (`NodesInOrder` / `ConnectionsInOrder`), so the whole-graph walks (`ForEachNode`, `ForEachConnection`, the snapshots, the content hash a `SetGraph` republishes) find each entry by position, not a hash lookup; rebuilt on first use after a mutation. | ✅ |
| **G3** | Validation: port-type compatibility (numeric family coercion, any-wildcard, isolation), cycle detection (precomputed downstream-closure lookup), per-port replacement detection. Schema sourced from JS via `registerNodeType`. | ✅ |
| **G4** | Subscription: single `onChange(callback)` per handle. 10 event kinds (note: `NodeParamsChanged` also covers per-instance port changes via `SetNodePorts`; `NodeFlagsChanged` also covers `SetNodeManagedBy`). Cascade-remove + bulk replace emit a single rolled-up event to avoid storms. `NodeParamsChanged` events optionally carry a `changedKeys` hint (#155): caller-supplied via `SetNodeParams(id, json, keys)`; subscribers can scope invalidation to those keys. | ✅ |
| **G5a** | Native shadow: `nativeShadow.ts` singleton root handle, schema push at init, `syncGraphToNativeShadow` mirrors every commit. | ✅ |
| **G5b** | Native parallel storage: `useGraphHistory.commit/restore` synchronously pushes every state update into the native shadow so any native-side consumer reads exactly what React sees. React state is the JS input (no native-derive). The merge-rapid (gesture) path intentionally skips the push: no production consumer reads gesture-rate native state today. Render-authority flip is deferred. | ✅ (storage half) / ⏳ (render-authority half deferred) |
| **G5c** | `js/src/graph-model/operations.ts` is **kept** as a test utility (`js/tests/graph-model.test.tsx` exercises it as a unit-test target for the pure-functional graph helpers). Production code never imports it: the comment in `graph-model/index.ts` enforces. The JS `buildDependencyGraph` / `topologicalSort` / dirty-propagation helpers are gone: nothing called them. | ✅ (#141 P3-P5 shipped; #142 closed) |

After G5: `js/src/graph-model/` is the **schema layer** (port types,
default params, NodeType metadata): pure data, no operations. All
mutations route through the native handle. The pipeline side landed
too (#141 P3-P5): the native scheduler reads topology through the
bound GraphCore handle, so the manual `setGraph(nodes, connections)`
reconciliation is gone.

## API Boundaries (committed in G0)

The native↔JS contract is split by responsibility:

- **Native owns the canonical graph.** Storage, mutations, derived
  indices, validation. The single source of truth. All writes go
  through `magerie.graph.*`.
- **JS owns the schema.** Node-type metadata, port type tables,
  default params, dynamic port visibility rules live in
  `js/src/graph-model/` (post-G5 it's data-only: no operations).
  At app startup, JS pushes the schema into the native validation
  table via `RegisterNodeType`.
- **JS owns executor logic.** Each node's compute function (shader,
  GPU dispatch, parameter coercion) stays in JS for G1–G5. The
  native graph stores `paramsJson` opaquely and hands it back to JS
  executors, except the nodes with a native executor twin in `src/core/pipeline/ExecutorRegistry.cpp` (Blend, Blur, Gradient, Invert, Levels, Noise, Sharpen, Threshold); a param added to such a node's JS definition must be read there too.
- **JS holds an immutable view for UI.** `NodeGraph.tsx` renders
  from a JS-side snapshot. The handle's `onChange` callback drives
  invalidation (full re-snapshot on `BulkChange`, incremental update
  on per-event mutations).
- **The pipeline epoch holds an immutable read surface.**
  `GraphCore::Snapshot()` (AGR P3, spec C2) returns a
  `GraphPipelineSnapshot`: topo order, topology generation, node
  data, resolved inbound connections, captured once at epoch start
  in `Pipeline.cpp`. The epoch never reads live GraphCore after
  capture; staleness against mid-epoch mutations is handled by the
  pipeline's per-node dirty stamps, not by re-reading.
- **A level's content hash is kept, not computed (#877).**
  `GraphCore::ContentHash()` covers what a level computes and how it
  is wired (each node's id, type, params, ports, exported flag and
  instanceOf; each connection's endpoints), never positions, sizes or
  labels. It is the XOR of one hash per node and per connection, so
  every content mutation folds in only what it changed, on the owning
  thread, and publishes the new value with one atomic store;
  `LinkedSubgraphs()` publishes the sorted child-graph links the same
  way. The pipeline folds a linked Subgraph's inside (at every depth)
  into the wrapper's cache key, so it can read both from an off-main
  pass over a live child graph.
- **Schema iteration stays JS.** `js/src/document/migrations.ts` and
  `js/src/document/io.ts` continue to own version translation and
  on-disk shape. After migration runs, the JS code populates the
  native graph via `SetGraph(nodes, connections)`. Native consumes a
  stable in-memory shape; it does not version-translate.
- **One writer of the board's view.** `SetGraph(..., keepView)` keeps
  the position, size, rotation, label, hidden and minimal of nodes
  already in the graph: the pipeline's incremental pushes pass it, as
  their node list never hears of a move or a rename (#1126). The board's
  own pushes (React state) write the view.

## Module Shape

- **`GraphCore.h`**: public class declaration + sub-types
  (`NodeData`, `ConnectionData`, `PortDef`, `NodeTypeSchema`,
  `ConnectResult`, `CanConnectResult`, `GraphChangeEvent`). PIMPL'd.
- **`GraphCore.cpp`**: implementation. Owns `GraphCoreImpl` with
  node/connection storage maps, derived indices, schema table,
  callback dispatch.
- **`GraphRegistry`**: registry class, declared in `GraphCore.h`
  and implemented in `GraphCore.cpp`; owned by `App`. Manages
  multiple GraphCore lifetimes (root graph + subgraph instances).
- Validation (G3) and index maintenance (G2) live inline in
  `GraphCore.cpp`; the planned `Validation.cpp` / `Indices.cpp`
  split-outs never became necessary.
- **`bindings/GraphBindings.cpp`** (in `src/core/scripting/
  bindings/`): exposes `magerie.graph.*` to JS. Mirrors
  `CanvasBindings.cpp` style (shared prototype, `_graphId` private
  property, registry lookup at method dispatch).

## Design Decisions (resolved during G0)

1. **Params storage: opaque JSON string, not JSValue.** Native does
   not depend on QuickJS. Trade O(params_size) per read for a clean
   boundary: params are small (typically < 1 KB), and the only hot
   path that touches them is `SetNodeParams` from JS, which is
   bounded by user input rate. When P4 lands and individual nodes
   migrate native, those nodes can add typed-param accessors per
   type without affecting the storage layer.

2. **Caller-provided ids.** JS generates node + connection UUIDs
   (matches the existing `.mage` on-disk format). Native rejects
   duplicates by returning `false` from `AddNode` / `Connect`.
   GraphCore does not auto-generate ids; this keeps round-trip
   identity stable and avoids native↔JS id reconciliation.

3. **Single `OnChange` callback per handle (not per-kind callbacks).**
   Mirrors `Canvas::SetLayerChangedCallback` which similarly handles
   all layer property changes through one callback. Consumers
   dispatch on `event.kind`. Adding per-kind callbacks later is
   non-breaking, but the single-callback shape is the simplest
   thing that handles every consumer's needs. One native listener
   sits beside it: `GraphRegistry::SetObserver` hears every graph the
   registry holds, before the handle's callback, whether JS subscribed
   or not (the app's graphs are pushed from JS and never subscribed).
   Record Mode's take uses it (`src/core/record/`).

4. **`SetGraph` emits one `BulkChange` event, not N per-mutation
   events.** UI consumers re-snapshot fully on `BulkChange` (cheap
   relative to React reconciliation). Per-event fan-out on a 200-
   node `.mage` load would dispatch 200+ events through the JS
   callback, each round-tripping through `SafeJSCall`.

5. **Schema registration via `RegisterNodeType`, not on-demand JS
   callback.** Validation runs O(1) against the cached table. The
   alternative (calling back to JS per `CanConnect` to ask for port
   types) would round-trip the QuickJS boundary on every port-drag
   hover frame. JS pushes the table at app startup (and on hot
   reload): once, cheap.

6. **Per-instance `portsJson` for dynamic-port nodes.** Some node
   types (subgraph nodes, the Plot node) have ports that vary by
   params. Validation prefers the registered schema; falls back to
   the node's `portsJson` blob for unregistered types or for
   instance-specific overrides. Native parses the JSON lazily on
   the first compatibility check that needs it.

7. **Subgraph instances get their own GraphCore in the registry,
   linked via the parent node's `subgraph` field.** This mirrors
   the JS-side instancing pattern (`GraphNode.subgraph` points at a
   nested `Graph` object). One handle per subgraph keeps mutation +
   subscription scoping clean: a subgraph internal edit doesn't
   re-emit on the parent graph's `OnChange`.

8. **Cycle detection done eagerly in `Connect`, not lazily at
   execute time.** `useConnectionDrag.ts` asks the native
   `handle.canConnect` per candidate port (the JS `wouldCreateCycle`
   in `js/src/graph-model/validation.ts` remains for no-native paths).
   Cycles are user-error and should be caught at connect time with
   a UI hint, not at execute time when they'd produce an empty
   topological sort. O(V+E) per Connect: acceptable for graph
   sizes < 10k nodes (current docs are < 100).

9. **Bulk `SetGraph` is atomic.** Either the entire snapshot
   applies (all nodes + connections) or none. Failure modes
   (duplicate ids in the snapshot, dangling connection endpoints)
   roll back to the pre-call state. Avoids "loaded half a document"
   inconsistencies during `.mage` load failures.

10. **Schema fields covered in G3, but `instanceOf` / `subgraph` /
    `managedBy` plumbing is G1-storage-only.** These node-shape
    fields persist round-trip from day one; the validation rules
    that consult them (e.g. "instance nodes cannot have outgoing
    connections" if such a rule exists) are deferred to G3. G1
    treats them as pure pass-through metadata.

## Cross-Cutting

- **JSRuntime.** Borrowed at binding time. GraphCore itself does
  not depend on QuickJS: only the binding does. Callbacks back to
  JS use `SafeJSCall` (see `src/core/scripting/JSCallSafe.h`).
- **App ownership.** `GraphRegistry` is held by `App` next to
  `CanvasRegistry`. App owns the lifetime.
- **BlobStore.** Not directly coupled. The `.mage` serializer
  reads/writes `NodeData` + `ConnectionData` shapes via the JS
  document layer for now; native serialization can be added
  alongside G2 or deferred to its own follow-up.
- **Pipeline scheduler.** #141 P3-P5 shipped: the JS
  `PipelineEngine.ts` was deleted (P5c, `e0106717`);
  `NativePipelineEngine.ts` is a thin shim, and the native scheduler
  reads topology directly through the bound GraphCore handle
  (`BindGraph`). It reaches the indices through the same handle, not
  through its own copy.
- **Change-key hints (#155).** `SetNodeParams(id, json, keys)` lets subscribers scope invalidation; the pipeline's dirty stamps consume it.

## Rules

- GraphCore does NOT inspect `paramsJson` contents: opaque blob.
- GraphCore does NOT generate ids: caller (JS) provides UUIDs.
- All callbacks back to JS use `SafeJSCall`.
- Cycle detection runs eagerly in `Connect`; cycles are rejected.
- Validation table is registered once at startup, not queried per
  CanConnect.
- Subgraph internals get their own GraphCore in the registry;
  mutations don't bubble across the parent ↔ subgraph boundary.
