// A polyline's stroke outline as polygons, so stroke() reuses fill()'s mask
// path.
//
// Butt caps and miter joins only (a miter past miterLimit becomes a bevel, as
// in the browser): round and square caps and round joins would need arc fans
// or cap rects. The caller warns and draws butt + miter.
//
// Each vertex offsets by lineWidth/2 to either side; at a join the offset
// runs along the bisector by lineWidth/(2·sin(θ/2)), the miter formula. A
// bevel emits the incoming and outgoing offsets as two vertices. Destination
// space: the transform was applied while flattening.

import type { StrokeOptions, StrokeOutline, Vertex, Subpath } from "./types"

const DEFAULT_MITER_LIMIT = 10
// Without a floor, a near-180° turn spikes the miter distance.
const SIN_HALF_MIN = 0.01

/** Null under 2 distinct vertices. */
export function strokeSubpath(
    subpath: Subpath,
    options: StrokeOptions,
): StrokeOutline | null {
    const lw = options.lineWidth
    if (lw <= 0) return null
    const half = lw / 2
    const miterLimit = options.miterLimit ?? DEFAULT_MITER_LIMIT
    const miterMax = miterLimit * half

    // flattenPath ends a closed subpath on its start vertex: drop it, or that
    // join is processed twice.
    const vertices = stripClosingDuplicate(subpath.vertices, subpath.closed)
    const n = vertices.length
    if (n < 2) return null

    // n-1 segments open, n closed (the last wraps to vertices[0]).
    const dirs: Vertex[] = []
    const segCount = subpath.closed ? n : n - 1
    for (let i = 0; i < segCount; i++) {
        const a = vertices[i]
        const b = vertices[(i + 1) % n]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const len = Math.hypot(dx, dy)
        if (len < 1e-12) {
            // Zero length: reuse the previous direction.
            dirs.push(dirs[dirs.length - 1] ?? { x: 1, y: 0 })
            continue
        }
        dirs.push({ x: dx / len, y: dy / len })
    }
    if (dirs.length === 0) return null

    const left: Vertex[] = []
    const right: Vertex[] = []

    const emitVertexOffsets = (
        vIndex: number,
        dirIn: Vertex | null,
        dirOut: Vertex | null,
    ) => {
        const v = vertices[vIndex]
        const d1 = dirIn ?? dirOut!
        const d2 = dirOut ?? dirIn!
        // "Left" is +90° in the math sense, the visual right with Y down;
        // the rasteriser does not care which side is which.
        const n1: Vertex = { x: -d1.y, y: d1.x }
        const n2: Vertex = { x: -d2.y, y: d2.x }

        // Anti-parallel segments (a 180° turn) have no bisector.
        const bx = n1.x + n2.x
        const by = n1.y + n2.y
        const blen = Math.hypot(bx, by)
        if (blen < 1e-9) {
            left.push({ x: v.x + n1.x * half, y: v.y + n1.y * half })
            right.push({ x: v.x - n1.x * half, y: v.y - n1.y * half })
            return
        }
        const ux = bx / blen
        const uy = by / blen

        // The bisector projected on either unit normal is sin(θ/2).
        const sinHalf = Math.max(Math.abs(ux * n1.x + uy * n1.y), SIN_HALF_MIN)
        const miterDist = half / sinHalf

        if (miterDist > miterMax) {
            left.push({ x: v.x + n1.x * half, y: v.y + n1.y * half })
            left.push({ x: v.x + n2.x * half, y: v.y + n2.y * half })
            right.push({ x: v.x - n2.x * half, y: v.y - n2.y * half })
            right.push({ x: v.x - n1.x * half, y: v.y - n1.y * half })
            return
        }

        left.push({ x: v.x + ux * miterDist, y: v.y + uy * miterDist })
        right.push({ x: v.x - ux * miterDist, y: v.y - uy * miterDist })
    }

    for (let i = 0; i < n; i++) {
        let dirIn: Vertex | null
        let dirOut: Vertex | null
        if (subpath.closed) {
            dirIn = dirs[(i - 1 + n) % n]
            dirOut = dirs[i % n]
        } else {
            dirIn = i > 0 ? dirs[i - 1] : null
            dirOut = i < n - 1 ? dirs[i] : null
        }
        emitVertexOffsets(i, dirIn, dirOut)
    }

    if (subpath.closed) {
        const outer = closedRing(right)
        const inner = closedRing(left)
        return { outer, inner }
    }

    // Left forward, then right backward: one simple closed curve whose
    // connecting edges are the butt caps.
    const polygon: Vertex[] = [...left]
    for (let i = right.length - 1; i >= 0; i--) {
        polygon.push(right[i])
    }
    if (polygon.length > 0) polygon.push({ ...polygon[0] })
    return { outer: polygon }
}

function closedRing(chain: Vertex[]): Vertex[] {
    const ring = [...chain]
    if (ring.length > 0) ring.push({ ...ring[0] })
    return ring
}

export function strokePath(
    subpaths: Subpath[],
    options: StrokeOptions,
): StrokeOutline[] {
    const out: StrokeOutline[] = []
    for (const sp of subpaths) {
        const outline = strokeSubpath(sp, options)
        if (outline) out.push(outline)
    }
    return out
}

function stripClosingDuplicate(vertices: Vertex[], closed: boolean): Vertex[] {
    if (!closed || vertices.length < 2) return vertices
    const first = vertices[0]
    const last = vertices[vertices.length - 1]
    if (first.x === last.x && first.y === last.y) {
        return vertices.slice(0, -1)
    }
    return vertices
}
