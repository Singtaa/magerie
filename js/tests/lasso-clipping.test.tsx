// Selection-clipping PRIMITIVES.
//
// Since #244, normal selections are NOT clipped to Image-node bounds (a
// drawn shape may sit over empty board — see lasso-unclip.test.tsx). These
// clip helpers are still the engine behind the INVERT path (complement
// within real pixels) and the `canInvertSelection` gate, so their contract is
// pinned here: feeding explicit clip polygons intersects the selection
// against the on-screen Image-node footprint. Lasso over empty world space
// + clips → no result; spanning multiple nodes → unioned visible region.
// The geometry helpers in nodeClipping.ts handle rotation, letterbox-
// exclusion, and the AABB pre-filter; the native rasterizer does the mask
// intersection.

import {
    buildCanvasClipPolygon,
    computePolygonAABB,
    aabbsOverlap,
    getClipPolygonsForSelection,
    resolveSelectionPolylines,
    rasterizeSelectionMask,
    isInsideSelectionMask,
    applySelection,
    type Selection,
    type SelectionOp,
    type Vec2,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { describe, test, expect } from "./framework"

// Helpers

function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 200,
        height: props.height ?? 200,
        rotation: props.rotation,
        params: props.params,
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

function rectOp(x0: number, y0: number, x1: number, y1: number, type: SelectionOp["type"] = "replace"): SelectionOp {
    return {
        type,
        polygon: [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 },
        ],
    }
}

function buildSelection(...ops: SelectionOp[]): Selection {
    let s: Selection | null = null
    for (const op of ops) s = applySelection(s, op)
    return s!
}

function pointInPolylines(p: Vec2, polylines: ReadonlyArray<{ points: Vec2[] }>): boolean {
    let inside = false
    for (const poly of polylines) {
        const pts = poly.points
        const n = pts.length
        let polyInside = false
        for (let i = 0, j = n - 1; i < n; j = i, i++) {
            const a = pts[i]
            const b = pts[j]
            const intersect =
                (a.y > p.y) !== (b.y > p.y) &&
                p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
            if (intersect) polyInside = !polyInside
        }
        if (polyInside) inside = !inside
    }
    return inside
}

// Geometry helpers

describe("Lasso clipping - buildCanvasClipPolygon", () => {
    test("axis-aligned node, no canvas dims → display rect (includes letterbox)", () => {
        const node = makeImageNode({ id: "n", x: 100, y: 50, width: 200, height: 100 })
        const poly = buildCanvasClipPolygon(node, undefined)
        expect(poly).toHaveLength(4)
        expect(poly[0]).toEqual({ x: 100, y: 50 })
        expect(poly[1]).toEqual({ x: 300, y: 50 })
        expect(poly[2]).toEqual({ x: 300, y: 150 })
        expect(poly[3]).toEqual({ x: 100, y: 150 })
    })

    test("axis-aligned node with canvas dims → letterbox is excluded", () => {
        // 200×100 display with a 100×100 canvas → contain scale=1, letterbox 50px each side horizontally.
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 200, height: 100 })
        const poly = buildCanvasClipPolygon(node, { w: 100, h: 100 })
        expect(poly[0]).toEqual({ x: 50, y: 0 })
        expect(poly[1]).toEqual({ x: 150, y: 0 })
        expect(poly[2]).toEqual({ x: 150, y: 100 })
        expect(poly[3]).toEqual({ x: 50, y: 100 })
    })

    test("90° rotated node → corners cycle around center", () => {
        // 100×100 node centered at (100, 100), rotated 90° (π/2). After
        // rotation the corners cycle: TL → TR → BR → BL becomes
        // (rotated TL) at the original BL position.
        const node = makeImageNode({
            id: "n", x: 50, y: 50, width: 100, height: 100,
            rotation: Math.PI / 2,
        })
        const poly = buildCanvasClipPolygon(node, undefined)
        // Center of node is (100, 100). 90° rotation maps:
        //   (50, 50)  → (150, 50)
        //   (150, 50) → (150, 150)
        //   (150, 150)→ (50, 150)
        //   (50, 150) → (50, 50)
        expect(poly[0].x).toBeCloseTo(150, 4)
        expect(poly[0].y).toBeCloseTo(50, 4)
        expect(poly[2].x).toBeCloseTo(50, 4)
        expect(poly[2].y).toBeCloseTo(150, 4)
    })
})

describe("Lasso clipping - AABB helpers", () => {
    test("computePolygonAABB on a rotated polygon", () => {
        // Square [(0,0), (10,0), (10,10), (0,10)] rotated 45° around origin
        // — corners land at (~7.07, 0), (0, 7.07), (-7.07, 0), (0, -7.07)
        // with the bbox being a square ~14.14 across centered on origin.
        const c = Math.cos(Math.PI / 4)
        const poly: Vec2[] = [
            { x: 10 * c, y: 0 },
            { x: 0, y: 10 * c },
            { x: -10 * c, y: 0 },
            { x: 0, y: -10 * c },
        ]
        const bbox = computePolygonAABB(poly)!
        expect(bbox.minX).toBeCloseTo(-10 * c, 4)
        expect(bbox.maxX).toBeCloseTo(10 * c, 4)
        expect(bbox.minY).toBeCloseTo(-10 * c, 4)
        expect(bbox.maxY).toBeCloseTo(10 * c, 4)
    })

    test("aabbsOverlap — clear overlap, no overlap, edge touching", () => {
        const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
        expect(aabbsOverlap(a, { minX: 5, minY: 5, maxX: 15, maxY: 15 })).toBe(true)
        expect(aabbsOverlap(a, { minX: 20, minY: 20, maxX: 30, maxY: 30 })).toBe(false)
        // Edge-touching (inclusive)
        expect(aabbsOverlap(a, { minX: 10, minY: 5, maxX: 20, maxY: 15 })).toBe(true)
    })
})

describe("Lasso clipping - getClipPolygonsForSelection", () => {
    test("returns empty for null/empty selection", () => {
        expect(getClipPolygonsForSelection(null, [])).toHaveLength(0)
        expect(getClipPolygonsForSelection({ ops: [], version: 0 }, [])).toHaveLength(0)
    })

    test("AABB-filters out nodes that don't touch the selection bbox", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const nodeFar = makeImageNode({ id: "far", x: 1000, y: 1000 })
        const nodeNear = makeImageNode({ id: "near", x: 50, y: 50 })
        const polys = getClipPolygonsForSelection(sel, [nodeFar, nodeNear])
        expect(polys).toHaveLength(1)
        // The near node's polygon should be present
        const nearPoly = polys[0]
        expect(nearPoly.some(p => p.x === 50 && p.y === 50)).toBe(true)
    })

    test("skips non-Image nodes, instances, and hidden nodes", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodes: GraphNode[] = [
            makeImageNode({ id: "img-ok", x: 0, y: 0 }),
            { ...makeImageNode({ id: "img-instance", x: 0, y: 0 }), instanceOf: "img-ok" },
            { ...makeImageNode({ id: "img-hidden", x: 0, y: 0 }), hidden: true },
            { ...makeImageNode({ id: "brush-node", x: 0, y: 0 }), type: "brush" as string },
        ]
        const polys = getClipPolygonsForSelection(sel, nodes)
        expect(polys).toHaveLength(1)
    })

})

// Resolution-pass integration

describe("Lasso clipping - resolveSelectionPolylines integration", () => {
    test("undefined clipPolygons → no clipping (algorithm-only mode)", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const polys = resolveSelectionPolylines(sel, undefined)
        expect(polys).toHaveLength(1)
    })

    test("empty clipPolygons → empty result (no Image nodes underneath)", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const polys = resolveSelectionPolylines(sel, [])
        expect(polys).toHaveLength(0)
    })

    test("clipped to one Image node → ants restricted to overlap region", () => {
        // Selection covers (0..200, 0..200). Image node covers (50..150, 50..150).
        // Result should be the intersection — a smaller square.
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const node = makeImageNode({ id: "n", x: 50, y: 50, width: 100, height: 100 })
        const clip = getClipPolygonsForSelection(sel, [node])
        const polys = resolveSelectionPolylines(sel, clip)
        expect(polys.length).toBeGreaterThanOrEqual(1)
        // Inside the intersection
        expect(pointInPolylines({ x: 100, y: 100 }, polys)).toBe(true)
        // Outside the node but inside the original selection — clipped away
        expect(pointInPolylines({ x: 25, y: 25 }, polys)).toBe(false)
        expect(pointInPolylines({ x: 175, y: 175 }, polys)).toBe(false)
    })

    test("selection over empty space (node misses) → no ants", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const nodeFar = makeImageNode({ id: "far", x: 500, y: 500 })
        const clip = getClipPolygonsForSelection(sel, [nodeFar])
        const polys = resolveSelectionPolylines(sel, clip)
        expect(polys).toHaveLength(0)
    })

    test("selection spanning two disjoint nodes → two polylines", () => {
        // Selection covers (0..400, 0..100). Two nodes at (0..100, 0..100) and (300..400, 0..100).
        // Expect two disjoint result regions.
        const sel = buildSelection(rectOp(0, 0, 400, 100))
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: 100, height: 100 })
        const nodeB = makeImageNode({ id: "b", x: 300, y: 0, width: 100, height: 100 })
        const clip = getClipPolygonsForSelection(sel, [nodeA, nodeB])
        const polys = resolveSelectionPolylines(sel, clip)
        expect(polys).toHaveLength(2)
        // Inside A
        expect(pointInPolylines({ x: 50, y: 50 }, polys)).toBe(true)
        // Inside B
        expect(pointInPolylines({ x: 350, y: 50 }, polys)).toBe(true)
        // Empty space between A and B
        expect(pointInPolylines({ x: 200, y: 50 }, polys)).toBe(false)
    })

    test("two overlapping nodes → unioned visible region (Z-order doesn't matter for ants)", () => {
        // A and B overlap from (50..100, 50..100). Selection covers all of both.
        // The visible footprint = A ∪ B (regardless of stacking order).
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: 100, height: 100 })
        const nodeB = makeImageNode({ id: "b", x: 50, y: 50, width: 100, height: 100 })
        const clip = getClipPolygonsForSelection(sel, [nodeA, nodeB])
        const polys = resolveSelectionPolylines(sel, clip)
        // Should be a single connected polyline (the merged outline)
        expect(polys).toHaveLength(1)
        // Inside A only
        expect(pointInPolylines({ x: 25, y: 25 }, polys)).toBe(true)
        // Inside B only
        expect(pointInPolylines({ x: 125, y: 125 }, polys)).toBe(true)
        // Inside the overlap (still visible, owned by whichever is on top)
        expect(pointInPolylines({ x: 75, y: 75 }, polys)).toBe(true)
        // Outside both nodes but inside selection — clipped away
        expect(pointInPolylines({ x: 175, y: 25 }, polys)).toBe(false)
    })
})

describe("Lasso clipping - rasterizeSelectionMask integration", () => {
    test("empty clipPolygons → empty mask sample everywhere", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const m = rasterizeSelectionMask(sel, [])
        expect(m).not.toBeNull()
        // Selection-bbox center should NOT be inside (everything was clipped away).
        expect(isInsideSelectionMask(m!, 50, 50)).toBe(false)
    })

    test("clipped mask: inside the node-overlap region is selected, outside isn't", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const node = makeImageNode({ id: "n", x: 50, y: 50, width: 100, height: 100 })
        const clip = getClipPolygonsForSelection(sel, [node])
        const m = rasterizeSelectionMask(sel, clip)!
        expect(isInsideSelectionMask(m, 100, 100)).toBe(true)   // inside both
        expect(isInsideSelectionMask(m, 25, 25)).toBe(false)    // outside node
        expect(isInsideSelectionMask(m, 175, 175)).toBe(false)  // outside node
    })
})
