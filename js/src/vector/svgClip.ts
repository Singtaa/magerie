// SVG clip-path geometry (#1006): whether a clip cuts anything, and the box
// clipPathUnits="objectBoundingBox" scales to.

import type { VectorAnchor, VectorMaskMode, VectorPath } from "../graph-model"
import { flattenVectorPathContours } from "./pathData"
import type { Point } from "./types"

/** World space, combined in order as VectorGroup.masks combine. The
 *  importer writes only add (union) and difference (an even-odd hole). */
export interface ClipShape {
    anchors: VectorAnchor[]
    mode: VectorMaskMode
}

const SAMPLES = 16
/** Interior samples per side of a filled path's box. */
const GRID = 9
const D = Math.SQRT1_2
const OFFSETS: ReadonlyArray<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [D, D], [D, -D], [-D, D], [-D, -D]]

function contours(anchors: VectorAnchor[], closed: boolean): Point[][] {
    return flattenVectorPathContours({ id: "", anchors, closed, style: { fill: "none", stroke: "none", strokeWidth: 0 } }, SAMPLES)
}

function winding(p: Point, polys: Point[][]): number {
    let w = 0
    for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length]
            const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)
            if (a.y <= p.y) { if (b.y > p.y && cross > 0) w++ }
            else if (b.y <= p.y && cross < 0) w--
        }
    }
    return w
}

function crossings(p: Point, polys: Point[][]): number {
    let n = 0
    for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length]
            if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) n++
        }
    }
    return n
}

function nearEdge(p: Point, polys: Point[][], tol: number): boolean {
    for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length]
            const dx = b.x - a.x, dy = b.y - a.y
            const len2 = dx * dx + dy * dy
            const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
            if (Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= tol) return true
        }
    }
    return false
}

/** Sampled bounds; null for no geometry. */
export function anchorsBounds(anchors: VectorAnchor[], closed: boolean): { x: number; y: number; w: number; h: number } | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const poly of contours(anchors, closed)) {
        for (const p of poly) {
            minX = Math.min(minX, p.x); minY = Math.min(minY, p.y)
            maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y)
        }
    }
    return Number.isFinite(minX) ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null
}

/** True when the clip cuts none of `paths`, fill or stroke: Figma's
 *  artboard clip, which holds all the content. Sampled, so a sliver under a
 *  thousandth of the clip's size counts as held. */
export function clipHolds(shapes: ClipShape[], paths: VectorPath[]): boolean {
    const regions = shapes.map(s => ({ mode: s.mode, polys: contours(s.anchors, true) }))
    let ext = 0
    for (const r of regions) {
        for (const poly of r.polys) for (const p of poly) ext = Math.max(ext, Math.abs(p.x), Math.abs(p.y))
    }
    const tol = Math.max(1e-6, ext * 1e-3)
    const inside = (p: Point): boolean => {
        let acc = false
        for (const r of regions) {
            const hit = winding(p, r.polys) !== 0
            acc = r.mode === "difference" ? acc !== hit : acc || hit
        }
        return acc || regions.some(r => nearEdge(p, r.polys, tol))
    }
    for (const path of paths) {
        const polys = contours(path.anchors, path.closed)
        const hw = path.style.stroke !== "none" ? path.style.strokeWidth / 2 : 0
        for (const poly of polys) {
            for (const p of poly) {
                if (!inside(p)) return false
                if (hw > 0 && OFFSETS.some(([dx, dy]) => !inside({ x: p.x + dx * hw, y: p.y + dy * hw }))) return false
            }
        }
        if (path.style.fill === "none" || !path.closed) continue
        const box = anchorsBounds(path.anchors, true)
        if (!box) continue
        const evenOdd = path.style.fillRule === "evenodd"
        for (let i = 1; i < GRID; i++) {
            for (let j = 1; j < GRID; j++) {
                const q = { x: box.x + (box.w * i) / GRID, y: box.y + (box.h * j) / GRID }
                const filled = evenOdd ? crossings(q, polys) % 2 === 1 : winding(q, polys) !== 0
                if (filled && !inside(q)) return false
            }
        }
    }
    return true
}
