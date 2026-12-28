// computeContainTransform lives in graph-model/containTransform.ts (lasso
// imports it without depending on node-graph) and is re-exported here.
// computeFitRatioSize stays because it needs calculateNodeMinSize.

import { calculateNodeMinSize } from "./nodeFactory"
import { MAX_NODE_WIDTH, MAX_NODE_HEIGHT, computeContainTransform } from "../graph-model"

export { computeContainTransform }
export type { ContainTransform } from "../graph-model"

/**
 * Fit a texture's aspect inside a node within its type's min size and the
 * global max cap. Shared by Alt+F (`imageFitRatio`) and file drop.
 *
 * `contentChromeHeight`: fixed chrome BELOW the content (a flipbook's
 * transport + strip). The fit runs on the content area and adds the chrome
 * back, so the CANVAS AREA matches the texture aspect. 0 for full-bleed nodes.
 *
 * Not Shift+Alt+F (`imageRealSize`), which deliberately bypasses
 * MAX_NODE_WIDTH/HEIGHT for true pixel size.
 */
export function computeFitRatioSize(
    nodeWidth: number,
    nodeHeight: number,
    textureWidth: number,
    textureHeight: number,
    nodeType: string,
    contentChromeHeight: number = 0,
): { width: number; height: number } {
    const areaHeight = Math.max(1, nodeHeight - contentChromeHeight)
    const tx = computeContainTransform(nodeWidth, areaHeight, textureWidth, textureHeight)
    const minSize = calculateNodeMinSize(nodeType)
    return {
        width: Math.max(minSize.width, Math.min(MAX_NODE_WIDTH, Math.round(tx.visibleWidth))),
        height: Math.max(minSize.height, Math.min(MAX_NODE_HEIGHT, Math.round(tx.visibleHeight) + contentChromeHeight)),
    }
}
