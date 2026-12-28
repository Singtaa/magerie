// Asset ID generation.
//
// Lives in assets/ (#316): the asset resolver mints ids, and importing the
// generator from document/ made assets→document an upward value-import
// (closing a 4-module cycle). document/ re-exports for back-compat.
// AssetType stays a document type — the import is type-only (erased).

import type { AssetType } from "../document"
import { takeToken } from "../determinism"

/**
 * Generate unique asset ID based on type and content
 * Format: `${type}-${random8chars}.${ext}`
 */
export function generateAssetId(type: AssetType, extension: string): string {
    const suffix = takeToken("asset") ?? Math.random().toString(36).substring(2, 10)
    const prefix = type === "canvasData" ? "canvas" :
                   type === "layerData" ? "layers" :
                   type === "importedImage" ? "import" :
                   type === "timelapse" ? "timelapse" :
                   type === "spreadsheet" ? "sheet" :
                   type === "mesh" ? "mesh" :
                   "thumb"
    return `${prefix}-${suffix}.${extension}`
}
