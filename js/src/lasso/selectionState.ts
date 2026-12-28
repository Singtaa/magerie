// Immutable: each helper returns a new Selection with a bumped version.

import type { Selection, SelectionOp, SelectionOpType, Vec2, SelectionMask, AntsPolyline } from "./types"
import { computeOpsBbox, pickPxPerUnit } from "./polygonRasterize"
import { simplifyClosed } from "./simplify"

export function emptySelection(): Selection {
    return { ops: [], version: 0 }
}

/**
 * Ops that rasterize to `clipUnion ∩ ¬userOps`: the clip polygons as the
 * base (replace, then union), then each user op flipped (replace / union /
 * intersect -> subtract, subtract -> union). For the replace / union /
 * subtract ops the UI emits, the complement distributes over the
 * rasterizer's left-to-right composite: `{replace A, subtract B}` inverts to
 * `{replace clipUnion, subtract A, union B}` = `clipUnion ∩ ¬(A − B)`.
 * Intersect is best effort; the UI never emits it.
 *
 * Empty when there is nothing to invert against: treat it as no selection.
 */
export function buildInvertedOps(
    userOps: ReadonlyArray<SelectionOp>,
    clipPolygons: ReadonlyArray<ReadonlyArray<Vec2>>,
): SelectionOp[] {
    if (clipPolygons.length === 0) return []
    const out: SelectionOp[] = []
    out.push({ type: "replace", polygon: clipPolygons[0] as ReadonlyArray<Vec2> })
    for (let i = 1; i < clipPolygons.length; i++) {
        out.push({ type: "union", polygon: clipPolygons[i] as ReadonlyArray<Vec2> })
    }
    for (const op of userOps) {
        const flipped: SelectionOpType =
            op.type === "subtract" ? "union" : "subtract"
        out.push({ type: flipped, polygon: op.polygon })
    }
    return out
}

/** `replace` discards the prior ops; the others append. */
export function applySelection(prev: Selection | null, op: SelectionOp): Selection {
    const nextOps = op.type === "replace" ? [op] : [...(prev?.ops ?? []), op]
    return {
        ops: nextOps,
        version: (prev?.version ?? 0) + 1,
    }
}

export function clearSelection(_prev: Selection | null): null {
    return null
}

/** At least one op with 3+ vertices. */
export function hasSelection(selection: Selection | null): boolean {
    if (!selection) return false
    return selection.ops.some(op => op.polygon.length >= 3)
}

/** The V-drag commit: the ants follow the moved pixels. */
export function translateSelection(selection: Selection, dx: number, dy: number): Selection {
    return {
        version: selection.version + 1,
        ops: selection.ops.map(op => ({
            type: op.type,
            polygon: op.polygon.map(p => ({ x: p.x + dx, y: p.y + dy })),
        })),
    }
}

/** The Transform commit: the ants follow the transformed pixels. */
export function transformSelection(
    selection: Selection,
    transform: (p: Vec2) => Vec2,
): Selection {
    return {
        version: selection.version + 1,
        ops: selection.ops.map(op => ({
            ...op,
            polygon: op.polygon.map(transform),
        })),
    }
}

/** Ray casting. */
function pointInPolygon(x: number, y: number, polygon: ReadonlyArray<Vec2>): boolean {
    let inside = false
    const n = polygon.length
    for (let i = 0, j = n - 1; i < n; j = i, i++) {
        const a = polygon[i]
        const b = polygon[j]
        const intersect =
            ((a.y > y) !== (b.y > y)) &&
            (x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)
        if (intersect) inside = !inside
    }
    return inside
}

/**
 * Each vertex must lie in at least one clip polygon (a selection may span
 * several nodes). Vertices only, not edges: a very concave shape crossing a
 * clip edge between vertices passes, which is fine for lasso outlines.
 */
export function isSelectionFullyInsideClips(
    selection: Selection | null,
    clipPolygons: ReadonlyArray<ReadonlyArray<Vec2>>,
): boolean {
    if (!selection) return true
    if (clipPolygons.length === 0) return false
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return true
    for (const op of ops) {
        for (const v of op.polygon) {
            let inside = false
            for (const clip of clipPolygons) {
                if (pointInPolygon(v.x, v.y, clip)) { inside = true; break }
            }
            if (!inside) return false
        }
    }
    return true
}

/** Drops trailing samples back near the first point, so the closing edge
 *  isn't zero-length. Always a fresh array. */
export function trimClosingDuplicates(points: ReadonlyArray<Vec2>): Vec2[] {
    let n = points.length
    while (n > 1) {
        const last = points[n - 1]
        const first = points[0]
        const dx = last.x - first.x
        const dy = last.y - first.y
        if (dx * dx + dy * dy > 0.25) break
        n--
    }
    return points.slice(0, n)
}

export function opTypeFromModifiers(mods: {
    shiftKey?: boolean
    ctrlKey?: boolean
}): SelectionOpType {
    // Ctrl wins over Shift: the destructive intent is the more specific one.
    if (mods.ctrlKey) return "subtract"
    if (mods.shiftKey) return "union"
    return "replace"
}

/**
 * The same bbox and 1-px margin as the ants tracer. `clipPolygons` intersects
 * the mask with their union (an empty array gives an empty mask); the app
 * passes none, since selections are not clipped to nodes.
 */
export function rasterizeSelectionMask(
    selection: Selection | null,
    clipPolygons?: ReadonlyArray<ReadonlyArray<Vec2>>,
): SelectionMask | null {
    if (!selection) return null
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return null

    // An all-zero 1×1 mask, without asking native to confirm it.
    if (clipPolygons !== undefined && clipPolygons.length === 0) {
        return {
            mask: new Uint8Array(1),
            w: 1, h: 1,
            originX: 0, originY: 0,
            pxPerUnit: 1,
            version: selection.version,
        }
    }

    const bbox = computeOpsBbox(ops)
    if (!bbox) return null
    // 2048, as resolveSelectionPolylines, so the dab clip matches the ants.
    const pxPerUnit = pickPxPerUnit(bbox, 2048)
    const margin = 1 / pxPerUnit
    const originX = bbox.minX - margin
    const originY = bbox.minY - margin
    const w = Math.max(1, Math.ceil((bbox.maxX - bbox.minX + 2 * margin) * pxPerUnit))
    const h = Math.max(1, Math.ceil((bbox.maxY - bbox.minY + 2 * margin) * pxPerUnit))

    const mask = magerie.lasso.rasterizeOpsToMask(
        ops as unknown as ReadonlyArray<{
            type: "replace" | "union" | "subtract" | "intersect"
            polygon: ReadonlyArray<{ x: number; y: number }>
        }>,
        originX, originY,
        pxPerUnit,
        w, h,
        clipPolygons,
    )

    return { mask, w, h, originX, originY, pxPerUnit, version: selection.version }
}

/** Per dab on the paint hot path: keep it to arithmetic and one read. */
export function isInsideSelectionMask(m: SelectionMask, worldX: number, worldY: number): boolean {
    const px = ((worldX - m.originX) * m.pxPerUnit) | 0
    const py = ((worldY - m.originY) * m.pxPerUnit) | 0
    if (px < 0 || px >= m.w || py < 0 || py >= m.h) return false
    return m.mask[py * m.w + px] >= 128
}

/**
 * A single replace op with no clip uses its vertices directly: pixel-perfect,
 * no raster. Anything else rasterizes one mask, traces it with marching
 * squares and simplifies, giving the true compound boundary. `clipPolygons`
 * as for rasterizeSelectionMask.
 */
export function resolveSelectionPolylines(
    selection: Selection | null,
    clipPolygons?: ReadonlyArray<ReadonlyArray<Vec2>>,
): AntsPolyline[] {
    if (!selection) return []
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return []

    const opsToTrace: ReadonlyArray<SelectionOp> = ops

    const noClipping = clipPolygons === undefined
    if (noClipping && opsToTrace.length === 1 && opsToTrace[0].type === "replace") {
        return [{ points: opsToTrace[0].polygon as Vec2[], closed: true }]
    }

    if (clipPolygons !== undefined && clipPolygons.length === 0) return []

    const bbox = computeOpsBbox(opsToTrace)
    if (!bbox) return []
    // 2048, not 1024: bboxes up to ~500 world units stay at the 4 px/unit
    // cap, so an inverted selection's larger bbox keeps the same resolution
    // and the ants don't shift a pixel on invert.
    const pxPerUnit = pickPxPerUnit(bbox, 2048)

    // Native adds a 1-px margin; mirror it to map mask coords back to world.
    const margin = 1 / pxPerUnit
    const originX = bbox.minX - margin
    const originY = bbox.minY - margin

    const native = magerie.lasso.rasterizeAndTrace(
        opsToTrace as unknown as ReadonlyArray<{
            type: "replace" | "union" | "subtract" | "intersect"
            polygon: ReadonlyArray<{ x: number; y: number }>
        }>,
        bbox,
        pxPerUnit,
        clipPolygons,
    )

    // Half a mask pixel: keeps curvature, drops the per-cell vertices.
    const epsilonWorld = 0.5 / pxPerUnit
    const out: AntsPolyline[] = []
    // Corner sampling with a half-open fill puts the traced boundary HALF A
    // MASK PIXEL inside the polygon toward its top-left, and over repeated
    // bakes that translate accumulates (ants creeping top-left on invert).
    // +0.5 px re-aligns grid-aligned polygons exactly; others converge to
    // the mask grid after one bake and stay put.
    const halfMaskOffset = 0.5 / pxPerUnit
    for (const mp of native) {
        const n = mp.x.length
        if (n < 3) continue
        const worldPoints: Vec2[] = new Array(n)
        for (let i = 0; i < n; i++) {
            worldPoints[i] = {
                x: originX + mp.x[i] / pxPerUnit + halfMaskOffset,
                y: originY + mp.y[i] / pxPerUnit + halfMaskOffset,
            }
        }
        const simplified = simplifyClosed(worldPoints, epsilonWorld)
        if (simplified.length >= 3) out.push({ points: simplified, closed: true })
    }
    return out
}
