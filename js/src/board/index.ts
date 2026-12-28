// Board Module
// Board-level operations that apply uniformly to every graph surface
// (Main Document, Subgraph interior, Image filter graph).

export type { ExportedAsset, SubgraphSlotState } from "./types"

// Back-compat re-export: the implementation moved to nodes/ (#316 — it
// reads NodeDefinition capabilities, so it layers below board).
export {
    classifyExportedPrimitive,
    getPrimitivePortInfo,
    isExportablePrimitive,
    type ExportClassification,
    type PrimitivePortInfo,
} from "../nodes"

export { reconcileSubgraphSlots, movePortSlot, portSlotDirectionIndex } from "./reconcile"

export { scanAssets } from "./scanner"
