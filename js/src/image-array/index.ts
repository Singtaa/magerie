// Image Array — module entry point. Re-exports only.

export type { ImageArrayDesc, ImageArrayFrame, ImageArrayCanvasSource, FlipbookAssetIdParts, MaterializedFrame, MaterializeContext, MaterializeGPU, ImageArraySheet, SheetGPU } from "./types"

export type { FlipbookFrameSource } from "./types"
export { setFlipbookFrameSource, getFlipbookFrameSource } from "./frameSource"
export { parseFlipbookAssetId, flipbookAssetId } from "./flipbookAssets"

export {
    materializeImageArrayFrame,
    releaseMaterializedFrame,
} from "./materialize"

export { composeImageArraySheet } from "./sheet"
