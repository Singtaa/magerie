// Alt-to-pick: the colour an Image node shows at a board point. It reads the
// texture the node draws (every visible layer, or the upstream picture for a
// viewer), cropped to one pixel on the GPU, so a pick never reads back the
// whole canvas.

import type { GraphNode, Connection } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { computeContainTransform, nodePaintableSize } from "../../graph-model"
import { isImageUpstreamDriven, imageUsesPipelineOutput, imageDisplayTexture } from "../imageNodeMode"
import { dabOverlapsNode } from "./dabRouting"

export type PickedColor = { r: number; g: number; b: number }

export interface PickColorDeps {
    worldPos: { x: number; y: number }
    nodes: readonly GraphNode[]
    conns: readonly Connection[]
    /** The node's native canvas composite, when it has a paint session. */
    nativeComposite: (nodeId: string) => string | undefined
    pipelineTexture: (nodeId: string) => string | undefined
}

/** The colour under the point, 0-1 and straight (not premultiplied). Null off
 *  every Image node's picture, in its letterbox, or on a transparent pixel. */
export function runPickColor(d: PickColorDeps): PickedColor | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    for (let i = d.nodes.length - 1; i >= 0; i--) {
        const node = d.nodes[i]
        if ((node.type !== "image" && node.type !== "flipbook") || node.hidden) continue
        const local = dabOverlapsNode(d.worldPos.x, d.worldPos.y, 0, node)
        if (!local) continue
        // The topmost canvas under the point answers, picture or not; a
        // Flipbook's frames are not picked from, and it hides what is below.
        if (node.type === "flipbook") return null
        const texId = imageDisplayTexture({
            usePipelineOutput: imageUsesPipelineOutput(node, isImageUpstreamDriven(node, d.conns)),
            pipelineTexture: d.pipelineTexture(node.id),
            nativeComposite: d.nativeComposite(node.id),
        })
        const size = texId ? gpu.getTextureSize(texId) : undefined
        if (!texId || !size) return null
        const box = nodePaintableSize(node.type, node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT)
        const p = computeContainTransform(box.w, box.h, size.width, size.height).toTexture(local.localX, local.localY)
        const x = Math.floor(p.x)
        const y = Math.floor(p.y)
        if (x < 0 || y < 0 || x >= size.width || y >= size.height) return null
        return readTexel(texId, x, y, size.width, size.height)
    }
    return null
}

function readTexel(texId: string, x: number, y: number, w: number, h: number): PickedColor | null {
    const gpu = magerie.gpu!
    // applyCrop takes normalized corners and truncates them to texels; a
    // quarter-texel inset lands on (x, y) exactly, one texel wide.
    const crop = gpu.applyCrop(texId, (x + 0.25) / w, (y + 0.25) / h, (x + 1.25) / w, (y + 1.25) / h)
    if (!crop) return null
    try {
        const px = gpu.readbackTexture(crop.textureId)?.data
        if (!px || px.length < 4 || px[3] === 0) return null
        // Readback is premultiplied on both platforms.
        const a = px[3]
        return { r: Math.min(1, px[0] / a), g: Math.min(1, px[1] / a), b: Math.min(1, px[2] / a) }
    } finally {
        gpu.releaseTexture(crop.textureId)
    }
}
