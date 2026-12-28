# Subgraph

Container node holding an internal graph. Double-click to enter and edit. External I/O is driven by `params.portSlots` (reconciled against exported primitive nodes inside) and asset re-export by `params.assetSlots`.

- **Type:** `subgraph`
- **Category:** FILTERS (placement category: the wrapper itself can hold any kind of inner graph)

## Gotchas

- `portSlots` / `assetSlots`: wrapper-local for order and re-export (two `instanceOf` wrappers order ports independently), enforced twice: `commitSubgraph` reconciles each wrapper against **its own** previous slots, and `NodeGraph`'s `WRAPPER_LOCAL_PARAM_KEYS` keeps both out of the instance param echo (without it, a reorder on a source overwrote every instance's whole array). Structural changes still reach instances: `commitSubgraph` updates every `instanceOf` wrapper itself
- `portSlots[].label`: NOT wrapper-local (2026-09-16): taken fresh from the interior on every commit; a wrapper rename writes through to the inner node (`renameSubgraphPort`). `mergePort` used to keep the wrapper's copy, so an inner rename left a stale port name. **Every instance shows the same port names**; per-instance names need Make Unique. `signalGraphInterface` reads an output slot's label as a signal CHANNEL name (`docs/signal-design.md`: naming a channel is renaming the node), so one name keeps the two in agreement
- `internalGraph`: instance state holding nodes + connections + layout

## Port order and names

The `portSlots` array **is** the display order: `portSlotsToPorts` walks it and pushes each slot onto `inputs` or `outputs`, so a slot's row is its index among its own direction and the two directions interleave freely in the array.

| Affordance | How | Where |
|---|---|---|
| **Rename** a port | double-click the label | `EditableLabel` at `port-label-<portId>` → `onPortLabelChange` → `renameSubgraphPort` action → renames the INNER node, and reconcile carries the name back onto every wrapper |
| **Reorder** ports | drag the grip, or focus it and press Arrow Up / Down | `port-reorder-handle-<portId>` → `useSubgraphPortReorder` → `movePortSlot` → one `paramChange("portSlots")` |

Both write the same param, so both are one undo entry and both persist in the document. `movePortSlot` (`board/reconcile.ts`) permutes one direction's slots **in place**, leaving the other direction's array positions untouched. Port **identity** is the inner node's UUID (`<wrapperId>-in-<slotNodeId>`), not the row, so reordering never renames a port id and never orphans a wire.

The grip is hidden when a side has fewer than two ports: there is nowhere to move it, and a control that cannot do anything is one the user stops trusting.

See `SubgraphParams`, `PortSlot`, `AssetSlot` in [`node-types/types/paramsGraph.ts`](../../../node-types/types/paramsGraph.ts). Interiors execute on the native child-graph re-entry path (`Pipeline::ExecuteSubgraphReentrantly`), shared with Image's per-layer filter graph via `pipe.runFilterChildGraph(...)` (AGR P5.1.x, #322); the old JS `executeSubgraph` helper was deleted.

**Playback (#864).** A wrapper is a time seed when anything inside it is, at any depth (`isTimeSeedNode` / `interiorTimeSeedIds`, nodes/registry): an interior runs only when its wrapper misses the cache, and interior entries are cached under their bare ids, so a playback tick seeds the wrapper AND evicts each moving interior node and each nested wrapper on the way to one (`NativePipelineEngine.subgraphTimeSeeds`). A static Subgraph stays clean on a tick. Pinned by `subgraph-time-seed.test.tsx`, two levels deep.

**On a video (#1060).** The type follows its input (`capabilities.followsInput`): wired from a video into an image slot, the wrapper's image outputs carry that video plus one region step, and the region runs its inside on each frame (`Pipeline::RunRegion`, the copy re-enters it). The board's pass never runs a fed wrapper's inside, and a fed wrapper whose inside moves sits out the Play tick. Design: docs/filters-on-video-design.md. Pinned by `filters-on-video-subgraph.test.tsx`.

## Files

- `definition.ts`: the node definition (no `index.ts`; `graph/index.ts` imports it directly)
- Tests live in `js/tests/subgraph-*.test.tsx`, `native-subgraph-reentry.test.tsx`, `convert-to-subgraph.test.tsx`
