// Stamp Stroke: bakes a brush stroke along a path's contour into an image
// layer. Renders into a THROWAWAY session seeded with the layer's pixels (so
// blend modes composite against them), then commits through the Color Drop
// seam as the fill bake does.
//
// Two pressure curves compose: `pressureCurve` maps arc-length position to
// the virtual pen pressure, which the brush's own curve and dynamics then
// shape as for a real pen.

import { createStrokeCoordinator, generateStrokeId, hashStrokeId, buildCurveLUT, sampleCurveLUT, scaleWetTerms } from "../brush"
import type { BrushSettings, Dab, CurvePoint } from "../brush"
import { flattenVectorPath, vectorPathBounds } from "../vector"
import type { VectorPath } from "../vector"
import { createNativeStrokeSession, brushSettingsToCanvasStrokeOpts } from "../canvas"
import { computeContainTransform } from "./imageContainTransform"
import { isImageUpstreamDriven } from "./imageNodeMode"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"
import type { GraphNode, Connection } from "./types"

/** Only needs to track curvature: the coordinator re-splines and spaces. */
const STAMP_SAMPLES_PER_SEGMENT = 24

/** World units/s for synthetic timestamps: deterministic velocity, and fast
 *  enough that a typical end-taper gate saturates. */
const STAMP_SPEED_WORLD_PER_SEC = 4000

/** Rotation is about the centre. */
export interface StampNodePlacement {
    x: number
    y: number
    width?: number
    height?: number
    rotation?: number
}

export interface StampPathStrokeArgs {
    path: VectorPath
    brushSettings: BrushSettings
    /** Position (0 start, 1 end) -> pen pressure; undefined is full. */
    pressureCurve?: CurvePoint[]
    node: StampNodePlacement
    canvasW: number
    canvasH: number
    baseLayerTextureId: string
    alphaLock?: boolean
}

export interface StampPathStrokeResult {
    /** Base + stroke; commit, then release. */
    finalTextureId: string
    /** AFTER committing. */
    release: () => void
}

/**
 * Top-most non-instance image overlapping the path's AABB (rotation ignored).
 * Looser than `resolveStampTargetNode`: the Color Drop seam accepts an
 * upstream-driven node.
 */
export function resolveBakeTargetNode(
    path: VectorPath,
    nodes: readonly GraphNode[],
): GraphNode | null {
    const bounds = vectorPathBounds(path)
    if (!bounds) return null
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]
        if (n.type !== "image" || n.instanceOf) continue
        const nw = n.width ?? NODE_WIDTH
        const nh = n.height ?? NODE_HEIGHT
        if (bounds.maxX < n.x || bounds.minX > n.x + nw || bounds.maxY < n.y || bounds.minY > n.y + nh) continue
        return n
    }
    return null
}

/** Minus upstream-driven nodes, which pass their input through. Per-dab
 *  clipping handles rotation exactly. */
export function resolveStampTargetNode(
    path: VectorPath,
    nodes: readonly GraphNode[],
    connections: readonly Connection[],
): GraphNode | null {
    const bounds = vectorPathBounds(path)
    if (!bounds) return null
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]
        if (n.type !== "image" || n.instanceOf) continue
        if (isImageUpstreamDriven(n, connections)) continue
        const nw = n.width ?? NODE_WIDTH
        const nh = n.height ?? NODE_HEIGHT
        if (bounds.maxX < n.x || bounds.minX > n.x + nw || bounds.maxY < n.y || bounds.minY > n.y + nh) continue
        return n
    }
    return null
}

/** Null outside the node rect, inflated by the dab radius as in live paint. */
function worldDabToTexture(
    dab: Dab,
    node: StampNodePlacement,
    tx: ReturnType<typeof computeContainTransform>,
): { x: number; y: number } | null {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    let localX = dab.x - node.x
    let localY = dab.y - node.y
    const rotation = node.rotation ?? 0
    if (rotation !== 0) {
        const cx = nodeW / 2
        const cy = nodeH / 2
        const dx = localX - cx
        const dy = localY - cy
        const cos = Math.cos(-rotation)
        const sin = Math.sin(-rotation)
        localX = cx + dx * cos - dy * sin
        localY = cy + dx * sin + dy * cos
    }
    const r = dab.size
    if (localX < -r || localX > nodeW + r || localY < -r || localY > nodeH + r) return null
    return tx.toTexture(localX, localY)
}

/** Null when nothing could be stamped. The caller commits, then releases. */
export function stampPathStroke(args: StampPathStrokeArgs): StampPathStrokeResult | null {
    const { path, brushSettings, pressureCurve, node, canvasW, canvasH, baseLayerTextureId, alphaLock } = args

    // WORLD space; a closed path gets its closing segment.
    const pts = flattenVectorPath(path, STAMP_SAMPLES_PER_SEGMENT)
    if (pts.length < 2) return null

    const session = createNativeStrokeSession(canvasW, canvasH)
    if (!session) return null

    const layerId = session.addLayer()
    session.setActiveLayer(layerId)
    session.replaceCanvas(baseLayerTextureId)

    // Size in WORLD units (the contain transform maps it). `smoothing: 0`
    // follows the path instead of rubber-banding through the 1-Euro filter.
    // Catch-up off, so the replay path applies the end-taper. The stamp
    // envelope is the per-sample pressure below, not the brush's curve.
    const settings: BrushSettings = {
        ...brushSettings,
        smoothing: 0,
        alphaLock: (brushSettings.alphaLock ?? false) || (alphaLock ?? false),
    }
    const strokeId = generateStrokeId()
    const opts = { ...brushSettingsToCanvasStrokeOpts(settings), grainSeed: hashStrokeId(strokeId) }
    if (!session.begin(layerId, opts)) {
        session.release()
        return null
    }

    const tx = computeContainTransform(node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT, canvasW, canvasH)
    const routeDab = (dab: Dab) => {
        const tex = worldDabToTexture(dab, node, tx)
        if (!tex) return
        const texSize = tx.containerSizeToTexture(dab.size)
        session.dab(tex.x, tex.y, texSize, dab.dabOpacity, dab.rotation, true,
            scaleWetTerms(dab.wet, dab.size > 0 ? texSize / dab.size : 1), dab.roundness)
    }

    // Arc length gives the pressure envelope and constant-speed timestamps.
    const cum: number[] = [0]
    for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
    }
    const total = cum[cum.length - 1] || 1
    const lut = buildCurveLUT(pressureCurve)
    const pressureAt = (i: number): number => (lut ? sampleCurveLUT(lut, cum[i] / total) : 1)
    const timeAt = (i: number): number => cum[i] / STAMP_SPEED_WORLD_PER_SEC

    const coordinator = createStrokeCoordinator(routeDab)
    coordinator.beginStroke(pts[0].x, pts[0].y, pressureAt(0), settings, strokeId, timeAt(0))
    for (let i = 1; i < pts.length; i++) {
        coordinator.strokeTo(pts[i].x, pts[i].y, pressureAt(i), timeAt(i))
    }
    coordinator.endStroke()
    session.commit()

    const finalTextureId = session.currentTextureId
    if (!finalTextureId) {
        session.release()
        return null
    }
    return { finalTextureId, release: () => session.release() }
}
