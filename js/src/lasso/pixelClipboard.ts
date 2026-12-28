// Copy FLATTENS what the selection covers into one world-aligned RGBA buffer
// (transparent outside the shape) and keeps the shape; paste turns it back
// into a floating piece.
//
// Two clipboards: the in-memory entry holds the pixels, and a PNG goes to the
// OS clipboard for other apps. The last write wins, judged by
// `magerie.getClipboardChangeCount()` as useClipboard does for nodes: a node
// copy writes "" (bumping the count, invalidating this), a pixel copy writes
// a PNG (invalidating the node package). Neither module knows the other.
//
// One buffer, not per-node pieces: a selection can straddle nodes at
// different resolutions and rotations, which would leave paste into another
// node ill-defined. One buffer at the finest source resolution settles it at
// copy time, and its synthetic NodeTransform lets paste reuse the whole
// floating-buffer render and commit path.

import type { GraphNode } from "../graph-model"
import { registerSuiteGlobal } from "../utils"
import { buildPerNodeMasks, canvasToWorld, makeNodeTransform } from "./perNodeMask"
import { blitPieceInto, liftFromNodes, releaseLiftedSources } from "./floatingBuffer"
import { computeOpsBbox } from "./polygonRasterize"
import type { Selection, SelectionOp, Vec2, PixelClipboardEntry, NodeTransform, GetActiveLayerTexture, LiftedSource, OpsBbox, GetNodeCanvasDims } from "./types"

/** Past this, `scale` coarsens instead of the copy failing: several large
 *  canvases at the finest scale could exceed any GPU's limit. Worst case
 *  ~256 MB RGBA. */
const MAX_BUFFER_DIM = 8192

// Module-level, to survive NodeGraph remounts (subgraph enter/exit).

let sharedEntry: PixelClipboardEntry | null = null
let sharedChangeCount = -1

/**
 * Null once superseded by any other clipboard write. Invalidation FREES the
 * texture (up to ~256 MB): nothing else would release it until the next
 * pixel copy, which may never come.
 */
export function getPixelClipboard(): PixelClipboardEntry | null {
    if (!sharedEntry) return null
    if (typeof magerie.getClipboardChangeCount === "function") {
        const current = magerie.getClipboardChangeCount()
        if (sharedChangeCount >= 0 && current !== sharedChangeCount) {
            clearPixelClipboard()
            return null
        }
    }
    return sharedEntry
}

/** Takes ownership of the texture and releases the previous one. */
export function setPixelClipboard(entry: PixelClipboardEntry): void {
    if (sharedEntry && sharedEntry.textureId !== entry.textureId) {
        magerie.gpu?.releaseTexture(sharedEntry.textureId)
    }
    sharedEntry = entry
    sharedChangeCount = typeof magerie.getClipboardChangeCount === "function"
        ? magerie.getClipboardChangeCount()
        : -1
}

/** Production never calls it directly: a new copy replaces. */
export function clearPixelClipboard(): void {
    if (sharedEntry) magerie.gpu?.releaseTexture(sharedEntry.textureId)
    sharedEntry = null
    sharedChangeCount = -1
}

// A suite that sets the entry leaves it, and while nothing writes the OS
// clipboard the change count never invalidates it: a later suite's Cmd+V
// pasted the leftover pixels ahead of its own clipboard source.
registerSuiteGlobal("pixel clipboard", {
    capture: () => sharedEntry,
    restore: () => clearPixelClipboard(),
    describe: entry => entry !== null,
})

/**
 * GPU only: per-node masks -> the V-drag lift without the cut -> one blit per
 * piece. The caller owns the texture: hand it to `setPixelClipboard` or
 * release it.
 */
export function copySelectionPixels(
    selection: Selection | null,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims: GetNodeCanvasDims,
    getActiveLayerTexture: GetActiveLayerTexture,
): PixelClipboardEntry | null {
    const gpu = magerie.gpu
    if (!gpu || !selection) return null

    const areaOps = selection.ops.filter(op => op.polygon.length >= 3)
    if (areaOps.length === 0) return null
    const bbox = computeOpsBbox(areaOps)
    if (!bbox) return null

    const perNodeMasks = buildPerNodeMasks(selection, nodes, getNodeCanvasDims)
    if (perNodeMasks.length === 0) return null

    const transforms = new Map<string, NodeTransform>()
    for (const m of perNodeMasks) {
        const node = nodes.find(n => n.id === m.nodeId)
        if (!node) continue
        const dims = getNodeCanvasDims(node)
        if (!dims) continue
        transforms.set(m.nodeId, makeNodeTransform(node, dims))
    }

    const sources = liftFromNodes(perNodeMasks, transforms, getActiveLayerTexture)
    if (sources.length === 0) return null

    try {
        const geom = bufferGeometry(bbox, sources)
        if (!geom) return null
        const { width, height, scale } = geom

        const bufferTextureId = gpu.createBlankTexture(width, height, 0, 0, 0, 0)
        if (!bufferTextureId) return null

        // A virtual destination node, so blitPieceInto picks exact-pixel or
        // affine per piece as a real commit would.
        const destTransform = makeBufferTransform(bbox.minX, bbox.minY, width, height, scale)
        for (const piece of sources) {
            blitPieceInto(bufferTextureId, piece, ZERO_DELTA, destTransform)
        }

        return {
            textureId: bufferTextureId,
            width,
            height,
            scale,
            worldX: bbox.minX,
            worldY: bbox.minY,
            ops: areaOps.map(op => ({
                type: op.type,
                polygon: op.polygon.map(p => ({ x: p.x - bbox.minX, y: p.y - bbox.minY })),
            })),
        }
    } finally {
        releaseLiftedSources(sources)
    }
}

/** The FINEST source's resolution, so none loses detail; a coarser one is
 *  upsampled by its affine blit, as cross-node drags already are. */
function bufferGeometry(
    bbox: OpsBbox,
    sources: ReadonlyArray<LiftedSource>,
): { width: number; height: number; scale: number } | null {
    let scale = Infinity
    for (const s of sources) {
        if (s.sourceTransform.scale > 0 && s.sourceTransform.scale < scale) {
            scale = s.sourceTransform.scale
        }
    }
    if (!isFinite(scale) || scale <= 0) return null

    const worldW = bbox.maxX - bbox.minX
    const worldH = bbox.maxY - bbox.minY
    if (worldW <= 0 || worldH <= 0) return null

    const longest = Math.max(worldW, worldH) / scale
    if (longest > MAX_BUFFER_DIM) scale = scale * (longest / MAX_BUFFER_DIM)

    const width = Math.max(1, Math.ceil(worldW / scale))
    const height = Math.max(1, Math.ceil(worldH / scale))
    return { width, height, scale }
}

/** Lets a buffer pass as a lifted node piece: the floating-buffer functions
 *  take it with no special case. */
export function makeBufferTransform(
    worldX: number,
    worldY: number,
    width: number,
    height: number,
    scale: number,
): NodeTransform {
    const nodeW = width * scale
    const nodeH = height * scale
    return {
        nodeX: worldX,
        nodeY: worldY,
        nodeW,
        nodeH,
        centerX: nodeW * 0.5,
        centerY: nodeH * 0.5,
        rotation: 0,
        cosR: 1,
        sinR: 0,
        offsetX: 0,
        offsetY: 0,
        scale,
    }
}

/**
 * Its own texture copy, so the entry stays intact. Empty source and original
 * ids: nothing was cut, so cancel has nothing to restore (restoreSources
 * skips it; releaseLiftedSources no-ops on empty ids).
 */
export function pastedSourceFromEntry(
    entry: PixelClipboardEntry,
    worldX: number,
    worldY: number,
): LiftedSource | null {
    const gpu = magerie.gpu
    if (!gpu) return null
    const liftedTextureId = gpu.copyTexture(entry.textureId)
    if (!liftedTextureId) return null
    return {
        sourceNodeId: "",
        sourceLayerId: null,
        liftedTextureId,
        maskTextureId: "",
        canvasW: entry.width,
        canvasH: entry.height,
        sourceTransform: makeBufferTransform(worldX, worldY, entry.width, entry.height, entry.scale),
        originalLayerTextureId: "",
    }
}

/** `versionSeed`: the outgoing selection's version, so derived caches
 *  invalidate. */
export function pastedSelectionFromEntry(
    entry: PixelClipboardEntry,
    worldX: number,
    worldY: number,
    versionSeed: number,
): Selection {
    return {
        version: versionSeed + 1,
        ops: entry.ops.map(op => ({
            type: op.type,
            polygon: op.polygon.map(p => ({ x: p.x + worldX, y: p.y + worldY })),
        })),
    }
}

/** The space TransformOverlay's handles project from. */
export function pastedBbox(
    entry: PixelClipboardEntry,
    worldX: number,
    worldY: number,
): OpsBbox {
    return {
        minX: worldX,
        minY: worldY,
        maxX: worldX + entry.width * entry.scale,
        maxY: worldY + entry.height * entry.scale,
    }
}

/**
 * The buffer's top-left. In place while the copied region still overlaps
 * the target (copy and paste within one image); otherwise centred on the
 * target. No target: back where it came from.
 */
export function resolvePastePosition(
    entry: PixelClipboardEntry,
    targetTransform: NodeTransform | null,
    targetCanvas: { w: number; h: number } | null,
): Vec2 {
    if (!targetTransform || !targetCanvas) {
        return { x: entry.worldX, y: entry.worldY }
    }
    const bufW = entry.width * entry.scale
    const bufH = entry.height * entry.scale

    // A rotated target's corners AABB: enough for an overlap heuristic.
    const corners: Array<[number, number]> = [
        [0, 0], [targetCanvas.w, 0], [targetCanvas.w, targetCanvas.h], [0, targetCanvas.h],
    ]
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [cx, cy] of corners) {
        const w = canvasToWorld(cx, cy, targetTransform)
        if (w.x < minX) minX = w.x
        if (w.y < minY) minY = w.y
        if (w.x > maxX) maxX = w.x
        if (w.y > maxY) maxY = w.y
    }

    const overlaps = entry.worldX < maxX && entry.worldX + bufW > minX
        && entry.worldY < maxY && entry.worldY + bufH > minY
    if (overlaps) return { x: entry.worldX, y: entry.worldY }

    return {
        x: (minX + maxX) * 0.5 - bufW * 0.5,
        y: (minY + maxY) * 0.5 - bufH * 0.5,
    }
}

const ZERO_DELTA = { x: 0, y: 0 } as const
