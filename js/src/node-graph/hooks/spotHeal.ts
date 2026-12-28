// Spot/blemish removal: resolve the paintable image node under the click, read
// its displayed pixels, auto-pick the cleanest nearby source, then drive a
// single heal dab from it. One readback per click.

import type { GraphNode, Connection } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { isImageUpstreamDriven } from "../imageNodeMode"
import { pickCleanestSource } from "./spotSource"

export interface RunSpotHealDeps {
    containerX: number
    containerY: number
    viewportScale: number
    worldPos: { x: number; y: number }
    brushSize: number
    nodes: GraphNode[]
    conns: Connection[]
    dabOverlapsNode: (dabX: number, dabY: number, dabRadius: number, node: GraphNode) => { localX: number; localY: number } | null
    ensureNativeSession: (rawNodeId: string, texW: number, texH: number, jsLayerKey: string) => { session: { canvasId: string }; layerMap: Map<string, string> } | undefined
    getActiveLayerId: (node: GraphNode) => string
    cloneSourceAnchorRef: { current: { x: number; y: number } | null }
    beginStroke: (cx: number, cy: number, pressure: number, vs: number) => void
    endStroke: () => void
}

export function runSpotHeal(d: RunSpotHealDeps): void {
    let target: { node: GraphNode; localX: number; localY: number } | null = null
    for (let i = d.nodes.length - 1; i >= 0; i--) {
        const node = d.nodes[i]
        if (node.type !== "image" || node.instanceOf || isImageUpstreamDriven(node, d.conns)) continue
        const ov = d.dabOverlapsNode(d.worldPos.x, d.worldPos.y, 0, node)
        if (ov) { target = { node, localX: ov.localX, localY: ov.localY }; break }
    }
    if (!target) return

    // Read back the native canvas layer texture: the exact pixels the heal
    // stroke samples. ensureNativeSession creates + uploads the canvas for a
    // never-painted image; the per-layer paint canvas and the pipeline output
    // are NOT populated until first paint.
    const activeId = d.getActiveLayerId(target.node)
    const params = (target.node.params ?? {}) as Record<string, unknown>
    const texW = (params.canvasWidth as number) || 1024
    const texH = (params.canvasHeight as number) || 1024
    const entry = d.ensureNativeSession(target.node.id, texW, texH, activeId)
    const handle = entry ? magerie.canvas?.get(entry.session.canvasId) : null
    if (!entry || !handle) return
    const nlid = entry.layerMap.get(activeId) ?? entry.layerMap.get("")
    const texId = nlid ? handle.layerTextureId(nlid) : (handle.compositeTextureId() || undefined)
    const gpu = magerie.gpu
    if (!texId || !gpu) return
    const rb = gpu.readbackTexture(texId)
    if (!rb || rb.width < 4 || rb.height < 4) return

    // Contain transform: node display rect (nodeW x nodeH) -> the output texture.
    // Computed from the readback's ACTUAL dims, so it is correct even when the
    // canvas resolution differs from the display size.
    const nodeW = target.node.width ?? NODE_WIDTH
    const nodeH = target.node.height ?? NODE_HEIGHT
    const scale = Math.min(rb.width / nodeW, rb.height / nodeH)
    if (!(scale > 0)) return
    const offX = (rb.width - nodeW * scale) / 2
    const offY = (rb.height - nodeH * scale) / 2
    const clickX = target.localX * scale + offX
    const clickY = target.localY * scale + offY
    const worldRadius = (d.brushSize / Math.max(d.viewportScale, 0.0001)) / 2
    const texRadius = Math.max(3, Math.min(40, Math.round(worldRadius * scale)))

    const source = pickCleanestSource(rb, clickX, clickY, texRadius)
    if (!source) return

    // The chosen source's WORLD position becomes the clone anchor. Texture
    // deltas convert to world by the contain scale; re-apply node rotation. The
    // heal stroke then converts this world anchor into its own canvas space, so
    // the result is correct regardless of output-vs-canvas dimensions.
    let wdx = (source.x - clickX) / scale
    let wdy = (source.y - clickY) / scale
    const rot = target.node.rotation ?? 0
    if (rot !== 0) {
        const cos = Math.cos(rot), sin = Math.sin(rot)
        const rx = wdx * cos - wdy * sin
        const ry = wdx * sin + wdy * cos
        wdx = rx; wdy = ry
    }
    d.cloneSourceAnchorRef.current = { x: d.worldPos.x + wdx, y: d.worldPos.y + wdy }

    // Drive a single heal dab: beginStroke fires the first dab via the
    // coordinator, endStroke commits. The spot tool's blendMode is "heal".
    d.beginStroke(d.containerX, d.containerY, 1.0, d.viewportScale)
    d.endStroke()
}
