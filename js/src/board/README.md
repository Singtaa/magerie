# Board

A **Board** is any graph surface: the Main Document, a Subgraph node's interior, or an Image node's filter graph. All three share the same shape (`{ nodes, connections }`) and therefore the same operations apply: port synthesis, asset scanning, and anything else that needs to walk a graph's contents.

## Why this module exists

A `.mage` document *is* a graph. A Subgraph *is* a graph. An Image node's filter *is* a graph. Historically these were handled in three separate places, with the subgraph-specific logic living under `nodes/graph/`. This module unifies them: one set of operations, one mental model.

When a user drags a `.mage` file onto a board, it becomes a Subgraph node whose interior is the source document's graph. Because everything is a board, no special "import" logic is needed: the drag-drop is a graph-to-graph transplant.

## Contents

| File | Purpose |
|------|---------|
| `types.ts` | `ExportedAsset` and `SubgraphSlotState` types and `BOARD_ASSET_TYPES`; the `Board` shape is graph-model's |
| `reconcile.ts` | `reconcileSubgraphSlots(...)`: rebuilds a Subgraph wrapper's `portSlots`/`assetSlots` from the inner graph, preserving wrapper-local slot ORDER and re-export flags. LABELS are taken fresh from the inner node - one name, both sides (2026-09-16). Also `movePortSlot` / `portSlotDirectionIndex` for the reorder gesture |
| `scanner.ts` | `scanAssets(board)`: surfaces exported Brush/Image/Subgraph nodes |

Port classification moved to `nodes/` (#316): `classifyExportedPrimitive` is in `js/src/nodes/exportedPrimitives.ts`, re-exported by `board/index.ts`.

## Export semantics

The `exported: boolean` flag on a node has type-dispatched meaning:

- **Value nodes** (Number, Color, Boolean, Text) with `exported: true` become **ports** on the board's wrapper (classified input/output by connection state).
- **Brush, Image, Subgraph** with `exported: true` become **assets** visible in the parent's Assets tab.
- **Image is both**: it's a value node (has `getExportablePortInfo`) *and* an asset type.

Export crosses exactly one membrane. To expose a nested asset two layers up, the intermediate Subgraph must re-export it: `scanAssets` follows the wrapper's `assetSlots[].reExported` and `portSlots[].reExported` flags (image-output ports can re-export their image data too), recursively. See `SubgraphParams` in `node-types/paramsGraph.ts`; `ExportedAsset.reExportedVia` records the Subgraph chain. `BOARD_ASSET_TYPES` (`types.ts`) is the asset-type allowlist.

## Dependencies

`board/` depends on `graph-model/` (types), `document/` (`AssetSlot` / `PortSlot` types), and `nodes/` (exported-primitive classification). No module outside of `board/` should re-implement port classification or asset scanning: import from here.
