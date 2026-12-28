# Node Instancing

Node instancing lets a single source node define data that is reused by multiple lightweight references ("instances") elsewhere in the graph. Instanceable node types: **Subgraph** and **Image**. Alt+drag one to create an instance that shares the source's data. All instances stay in sync with the source: edit the source once, every instance executes with the updated data.

Alt+drag has other drop targets that are NOT instancing (`useInstanceLifecycle.ts`): a filter subgraph dropped onto an Image layer, a timeline clip, or a Frame Baker assigns it as a filter; an Image dropped onto a Frame body copies its pixels into a self-contained member (#541). **Video Proxy** / **Audio Source** and `imageOp` nodes (addon models) also enter alt-drag mode, but only as send-to-target gestures: a proxy drops a clip onto a Video Timeline, an `imageOp` node joins a Frame Baker, and a drop anywhere else is a no-op, never an instance.

## Concepts

### Instance vs clone vs copy

| | Shares data with source? | Independent edits? | Storage |
|---|---|---|---|
| **Copy** (Cmd+C/V) | No | Yes | Full duplicate of everything |
| **Clone** (released instance) | No | Yes | Full duplicate of everything |
| **Instance** (alt+drag) | Yes (internal graph) | No: edits propagate | Only `instanceOf: sourceId` |

A **source** is a node that has instances pointing at it. A node becomes a source passively: any instanceable node is a valid source, and it gets a badge counter the moment at least one instance references it. There is no explicit "mark as source" step.

An **instance** is a node with `instanceOf` set to the ID of its source. It owns its own position, rotation, and its own copy of params and ports (kept in sync from the source), but it does NOT own the subgraph's internal graph: that lives on the source and is synced into the instance at runtime. Natively a Subgraph instance runs its source's child graph (the child-graph shadow links it there, #877), so an edit inside the source re-runs the source and every instance of it.

### What's shared vs independent

| Field | Source owns | Instance owns |
|---|---|---|
| `x`, `y`, `width`, `height`, `rotation` | | yes |
| `label` | yes: `renameNodeAndInstances` (`graph-model/instancing.ts`) mirrors renames onto instances | |
| `params` (including `portSlots` / `assetSlots`) | yes: instance copies from source on every param change, EXCEPT `portSlots` / `assetSlots`, which are per-wrapper for ORDER and re-export (see below). Slot LABELS are not per-wrapper: they follow the inner node, so a rename shows on every instance | |
| `.subgraph` (internal graph sidecar) | yes | never: reads from source at runtime |
| Paint state (texture IDs, `paintVersion`) | yes: propagated to instances in real-time during painting | |
| `inputs`, `outputs` (port lists) | yes: instance rebuilt from source's manifest | |
| `instanceOf` | unset | set to source's ID |

The port slots are synced whenever the source's internal graph changes (see [Port Manifest Sync](#port-manifest-sync)). Other params are cloned from the source on every param change: instances are not independently parameterized.

### Visual indicators

Both source and instance show a link icon in the node header:

- **Source**: link icon in accent color plus a count badge (e.g., "3" means 3 instances exist). Rendered in `Node.tsx` header (subgraph) or as a corner overlay in `ImageNode.tsx` (image).
- **Instance**: link icon in secondary-text color, no count.

The count is computed by `instanceCountByNode` in `NodeGraph.tsx` by scanning all nodes for `instanceOf` references.

## User Operations

### Create an instance

**Alt+drag** a subgraph or image node. Matches Photoshop/Figma convention.

Implementation in `js/src/node-graph/hooks/useInstanceLifecycle.ts` (wired from `NodeGraph.tsx`):
- `handleNodeSelect` (NodeGraph) captures `modifiers.altKey` into `altKeyOnSelectRef`.
- `beginInstanceDrag` checks the alt flag and, if the node type is instanceable, enters instance-drag mode instead of normal drag: spawns a ghost element at cursor position, leaves the original stationary.
- `finishInstanceDrag` creates the new instance node on release if dragged more than 5px (accidental-click threshold) and no filter/frame drop target was hit. Uses `createGraphNode` to get a fresh ID, copies `label`, `params`, `width`, `height` from the source, then sets `instanceOf`.

**Root-source resolution.** Alt+drag on an instance creates another instance of the ROOT source, never a chain. The code does `instanceNode.instanceOf = sourceNode.instanceOf ?? sourceNode.id`, so if the drag target is itself an instance, the new node points at the original root. This keeps the instance counter on exactly one node.

Only the alt-drag types listed above enter instance-drag mode, and only Subgraph and Image reach the instance-creation branch of `finishInstanceDrag`. Any other node type does a normal drag even with alt held. Adding instancing to new types requires implementing `getInstanceSharedState` on the node definition and adding the type to the whitelist in `beginInstanceDrag`.

### Delete an instance

Just delete it. No dialog, no side effects. The source loses one from its count badge.

### Delete a source that has instances

Shows a 3-button `ConfirmDialog` (`deleteConfirmDialog` state in `useInstanceLifecycle.ts`):

- **Cancel**: abort.
- **Release instances**: call `handleReleaseInstances`. For each surviving instance (one whose source is in the delete set but the instance itself is not), clone the source's `.subgraph` data onto the instance and clear `instanceOf`. Then delete only the sources and any other selected nodes; surviving instances stay as standalone clones with their own copy of the internal graph.
- **Delete all**: call `handleDeleteAllInstances`. Remove sources, their surviving instances, and any other selected nodes.

The dialog fires when `deleteSelectedNodes` detects that any node in the delete set has entries in `instanceCountByNode` and at least one instance is NOT also in the delete set. If all instances of a source are selected alongside the source, the dialog is skipped: the user is already deleting the whole cluster.

### Copy-paste

`useClipboard.ts` handles `instanceOf` during paste:

- If the source is ALSO in the pasted selection, remap `instanceOf` to the pasted source's new ID: the pasted cluster forms a self-contained source + instances.
- If the source is NOT in the selection, keep the original `instanceOf` pointing at the still-existing source: the paste extends the original source's instance count.

### Enter a subgraph

Double-clicking an instance enters the SOURCE's internal graph, not a copy:

```
onEnterSubgraph(node.instanceOf ?? node.id)
```

Edits inside flow back to the source on exit, and all instances pick up the new port manifest and internal graph on the next sync.

## Implementation Architecture

### Where data lives

| Location | What it stores |
|---|---|
| `GraphNode.instanceOf: string` | Instance → source pointer (runtime) |
| `GraphNode.subgraph` (sidecar) | Source's internal graph (runtime, only on sources) |
| `DocumentNode.instanceOf` | Same as GraphNode, for persistence |
| Pipeline instance state, key `"internalGraph"` | Per-node runtime copy of the subgraph internal graph, read by `subgraph.execute()` |

Instances never carry `.subgraph`. If an instance somehow acquires one through bad state, it is ignored: the sync loop below always reads from the source.

### Runtime state sync (two-pass, driven by `getInstanceSharedState`)

Wired in `js/src/app/useGraphPipelineSync.ts` (called from `js/src/app/App.tsx`): `setPipelineGraph` is wrapped to call `syncInstanceSharedState` (`js/src/pipeline/instanceStateSync.ts`) after every publish. Cross-document refs (`instanceOf = "mal:<id>"`, MAL brush instances) resolve through the `resolveCrossDocSource` option. That helper does a two-pass sync driven by each node type's `getInstanceSharedState` declaration:

1. **Pass 1:** For every non-instance node whose definition declares `getInstanceSharedState`, call it with the node as the source and write each returned key/value into that node's own instance state.
2. **Pass 2:** For every node with `instanceOf` set, find the source, call its definition's `getInstanceSharedState`, and write the returned keys/values into the instance's state.

The subgraph definition returns `{ internalGraph: sourceNode.subgraph }`. The image definition returns painting state keys (`paintCanvasTextureId`, `canvasDataAssetId`, plus per-layer variants). Adding instancing to a new node type is just a matter of implementing `getInstanceSharedState` on its definition; the sync wiring stays untouched.

This runs on every `setPipelineGraph` call: initial load, document open, graph action dispatch, subgraph enter/exit, paste, etc. Instances always re-read their source's shared state on every graph publish: no drift possible.

For newly-added nodes (alt+drag, paste), `syncSingleNodeSharedState` runs from the `addNode` action handler so the new node executes immediately without waiting for the next full publish.

**Incremental sync (between publishes).** Painting and param changes occur between full graph publishes. These are propagated to instances in real-time:
- **Paint texture state:** `handleRegisterPaintCanvas` and `handleClearPaintCanvas` in `js/src/app/GraphContentArea.tsx` push texture IDs to all instances immediately when the source's paint canvas changes. `handlePaintStroke` also bumps `paintVersion` on instances to mark them dirty in the pipeline.
- **Param changes:** `paramsCommit.ts` (`js/src/node-graph/`) syncs param values to instances in the same `setNodes` call and emits an interim `paramChange` action for each instance before the source's own action.

### Execution

Each subgraph node (source or instance) has its interior mirrored into a native child GraphCore by `js/src/node-graph/childGraphShadow.ts`. The native scheduler re-enters that child GraphCore in place (`Pipeline::ExecuteSubgraphReentrantly`) to execute the interior; `subgraph.execute()` is reached only in provider-less contexts, where it returns empty outputs. Source and instance both hit the same native re-entry path. The only difference is where the interior graph data came from (sidecar on source node vs pushed by the sync loop on instance). The old JS `executeSubgraph` mini-scheduler was deleted in #322.

### Port manifest sync

When the user exits a subgraph in edit mode, `commitSubgraph` (`js/src/node-graph/graph-container.ts`) rebuilds the source subgraph node's params (`portSlots` / `assetSlots`) and ports, then walks all instances of that source (`n.instanceOf === sourceNodeId`) and rebuilds THEIR params and ports from the same internal graph. Each wrapper reconciles against its OWN previous slots (`reconcileSubgraphSlots`), so per-instance slot ORDER and re-export toggles survive. Slot **labels do not**: a port and the inner node it exports have one name (2026-09-16), so the label is taken fresh from the interior on every commit and every wrapper over that interior shows the same port names. Per-instance port names need Make Unique, which gives the wrapper its own interior. Renaming a port on a wrapper writes through to the inner node (`renameSubgraphPort`), so the two can never disagree. Stale connections referencing ports that no longer exist are pruned from the parent graph in one pass. Width is expanded to `max(current, minSize)`; height is reset to the computed minimum.

This keeps all instances visually and structurally consistent with the source's internal I/O structure after edits.

### `getInstanceSharedState` hook

Declared on `NodeDefinition` (`js/src/nodes/types.ts`):

```
getInstanceSharedState?(sourceNode, getSourceState): Record<string, unknown>
```

Implemented by subgraph (`graph/subgraph/definition.ts`) and image (`io/image/definition.ts`):

- **Subgraph**: returns `{ internalGraph: sourceNode.subgraph }` or `{}` if the source has no subgraph yet.
- **Image**: returns painting state from the source's instance state: core keys (`paintCanvasTextureId`, `canvasDataAssetId`) plus per-layer keys (`paintCanvasTextureId:<layer>`, `canvasDataAssetId:<layer>`, `filteredTextureId:<layer>`, `filterGraph:<layer>`). `snapshotTextureId` and `lastUpstreamTextureId` are deliberately NOT shared: the instance's own `executeWithUpstream` retains/releases them, and a plain state write would drain the source texture's refcount (fixed in `1fe15438`).

The `setPipelineGraph` sync loop is generic: it calls `getInstanceSharedState` for each node type that declares it. To add instancing to a new node type, implement the hook on its definition: declare what state keys to share, and the sync wiring handles the rest. No changes to the sync wiring.

## Save / Load

### In the `.mage`

An instance is a `DocumentNode` with `instanceOf: "<source node id>"`, stored in the manifest JSON like `hidden` and `managedBy`.

### Round-trip path

`instanceOf` must be preserved across every serialization boundary. Each file below handles the field:

| File | What it does |
|---|---|
| `document/mage-format/types.ts` | Field declaration on `MageGraphNode` (subgraph sidecars) |
| `node-graph/documentBridge.ts` | Both directions: `documentNodeToGraphNode` (DocumentNode → runtime GraphNode), `graphToDocumentGraph` (runtime GraphNode → DocumentNode) |

When adding new serialization paths (new format, new import/export flow), `instanceOf` has to be carried through manually: it is NOT automatically copied by spread assignment in the conversion helpers. Grep for existing `instanceOf` references in the path and add a symmetric one.

## Known Limitations & Future Work

- **Whitelist, not a capability.** Instance creation fires for Subgraph and Image only. Adding new instanceable node types requires (1) implementing `getInstanceSharedState` on the definition, (2) adding the type to the alt+drag whitelist in `useInstanceLifecycle.ts` (`beginInstanceDrag`), (3) extending `handleReleaseInstances` if the type has sidecar data to deep-clone (image has no sidecar: params are sufficient). The runtime sync is already generic.
- **Shared-definition-pool refactor.** A possible future rewrite: internal graphs live at the document level in a pool, and every subgraph node (source or instance) is a symmetric peer that just holds an ID into the pool. This eliminates the source/instance asymmetry at the cost of a bigger migration.
- **Dynamic Target port.** The planned "Dynamic Target" port for filter-on-layer will use instancing as its foundation: a filter node referencing a layer becomes an instance-like pointer.
- **No instance-specific parameter overrides.** Instances cannot locally override source params. If source-level params drift from instance-level params during sync, the instance's params are overwritten. Designing overrides would mean splitting params into "inherited" vs "local" buckets.
- **Painting on instances is blocked.** Only the source image node accepts brush strokes. Instances display the source's paint state in real-time. This keeps the mental model simple: paint lives on the source, instances are read-only views.

## Testing

Instance coverage lives in `js/tests/node-graph-instance-drag.test.tsx`. It exercises the alt+drag gesture directly via `magerie.injectPointerEvent` with `magerie.Modifier.Alt` and verifies:

- `addNode` action fires with correct `instanceOf` field
- Label and port manifest are inherited
- Original stays in place
- 5px drag threshold
- Ghost element appears / disappears
- Normal drag (no alt) does not create an instance

**Limitation to be aware of.** Tests mount via `NodeGraphTestWrapper` which does NOT wire `useGraphActions`: meaning the test harness holds graph state inside `NodeGraph` but does not re-publish to a parent-managed graph. Bugs that only surface when `managedGraph` syncs back through `useGraphActions` and re-renders the NodeGraph (for example, port manifest sync after subgraph exit) will NOT reproduce in these tests. For those, add integration coverage at a higher level or run the example app by hand.
