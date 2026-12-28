// Erases the selected pixels from each touched Image node's active layer:
// per-node mask -> gpu.applyMask(layer, mask, invert=1) -> swap layer. The
// selection itself stays. Unlike floatingBuffer's lift/drag/commit, there is
// no intermediate state.

import type { GraphNode } from "../graph-model"
import type { Selection, DeleteSelectionResult, GetNodeCanvasDims, GetActiveLayerTexture, SetActiveLayerTexture } from "./types"
import { buildPerNodeMasks } from "./perNodeMask"

export function deleteSelectionContents(
    selection: Selection | null,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims: GetNodeCanvasDims,
    getActiveLayerTexture: GetActiveLayerTexture,
    setActiveLayerTexture: SetActiveLayerTexture,
): DeleteSelectionResult {
    const swapCountsByNodeId = new Map<string, number>()
    const gpu = magerie.gpu
    if (!gpu || !selection) return { swapCountsByNodeId }

    const perNodeMasks = buildPerNodeMasks(selection, nodes, getNodeCanvasDims)
    if (perNodeMasks.length === 0) return { swapCountsByNodeId }

    for (const m of perNodeMasks) {
        if (m.canvasW <= 0 || m.canvasH <= 0) continue
        const layer = getActiveLayerTexture(m.nodeId)
        if (!layer || !layer.textureId) continue

        const maskTextureId = gpu.createMaskTexture(m.mask, m.canvasW, m.canvasH)
        if (!maskTextureId) continue
        try {
            // src × (1 - mask).
            const erasedTextureId = gpu.applyMask(layer.textureId, maskTextureId, 1)
            if (!erasedTextureId) continue
            // The setter only READS the texture (a temp-canvas clone), so ours
            // is released once the pixels land.
            setActiveLayerTexture(m.nodeId, erasedTextureId)
            gpu.releaseTexture(erasedTextureId)
            swapCountsByNodeId.set(m.nodeId, 1)
        } finally {
            gpu.releaseTexture(maskTextureId)
        }
    }

    return { swapCountsByNodeId }
}
