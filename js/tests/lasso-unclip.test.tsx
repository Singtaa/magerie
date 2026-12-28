// Unclipped-selection contract (#244).
//
// Selections are no longer conformed to the on-screen footprint of Image
// nodes. A selection is exactly the shape the user drew and may sit over
// empty board. The only place node bounds still matter for the SHAPE is
// Invert: complementing only makes sense within real pixels, so Cmd+Shift+I
// is gated on the whole selection being inside Image node(s) via
// `canInvertSelection`.
//
// These tests exercise the real primitives the NodeGraph policy composes
// (NodeGraph itself is too heavy to mount in a focused unit test), pinning:
//   1. canInvertSelection — the invert gate.
//   2. resolution/mask are the RAW shape when no clip polygons are passed
//      (what NodeGraph now does for every selection).

import {
    canInvertSelection,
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

// Helpers (mirror lasso-clipping.test.tsx)

function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 100,
        height: props.height ?? 100,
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

// Invert gate

describe("Lasso unclip - canInvertSelection", () => {
    test("null selection → cannot invert", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        expect(canInvertSelection(null, [node])).toBe(false)
    })

    test("selection fully inside an Image node → invertible", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 100, height: 100 })
        const sel = buildSelection(rectOp(20, 20, 60, 60))
        expect(canInvertSelection(sel, [node])).toBe(true)
    })

    test("selection straddling a node edge (extends onto empty board) → NOT invertible", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 100, height: 100 })
        const sel = buildSelection(rectOp(0, 0, 160, 160)) // spills past the node to (160,160)
        expect(canInvertSelection(sel, [node])).toBe(false)
    })

    test("selection entirely over empty board (no node overlap) → NOT invertible", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 100, height: 100 })
        const sel = buildSelection(rectOp(200, 200, 260, 260))
        expect(canInvertSelection(sel, [node])).toBe(false)
    })

    test("fully inside ONE of several nodes → invertible (AABB picks the overlapping node)", () => {
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: 100, height: 100 })
        const nodeFar = makeImageNode({ id: "far", x: 1000, y: 1000, width: 100, height: 100 })
        const sel = buildSelection(rectOp(10, 10, 90, 90))
        expect(canInvertSelection(sel, [nodeA, nodeFar])).toBe(true)
    })
})

// Non-inverted resolution + mask are the RAW shape (no clipping)

describe("Lasso unclip - non-inverted resolution is the raw drawn shape", () => {
    test("ants follow the drawn polygon past the node edge (undefined clip = no clipping)", () => {
        // Node covers (0..100, 0..100); selection spills out to (160,160).
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 100, height: 100 })
        const sel = buildSelection(rectOp(0, 0, 160, 160))

        // What NodeGraph now does for a non-inverted selection: no clip.
        const unclipped = resolveSelectionPolylines(sel, undefined)
        expect(unclipped).toHaveLength(1)
        expect(pointInPolylines({ x: 50, y: 50 }, unclipped)).toBe(true)   // over the node
        expect(pointInPolylines({ x: 140, y: 140 }, unclipped)).toBe(true) // over empty board

        // Contrast: the OLD clipped behavior cut the off-node part away.
        const clip = getClipPolygonsForSelection(sel, [node])
        const clipped = resolveSelectionPolylines(sel, clip)
        expect(pointInPolylines({ x: 50, y: 50 }, clipped)).toBe(true)     // over the node
        expect(pointInPolylines({ x: 140, y: 140 }, clipped)).toBe(false)  // clipped away
    })

    test("selection mask covers the raw shape over empty board (undefined clip)", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 100, height: 100 })
        const sel = buildSelection(rectOp(0, 0, 160, 160))

        const unclipped = rasterizeSelectionMask(sel, undefined)!
        expect(isInsideSelectionMask(unclipped, 50, 50)).toBe(true)    // over the node
        expect(isInsideSelectionMask(unclipped, 140, 140)).toBe(true)  // over empty board

        const clip = getClipPolygonsForSelection(sel, [node])
        const clipped = rasterizeSelectionMask(sel, clip)!
        expect(isInsideSelectionMask(clipped, 50, 50)).toBe(true)      // over the node
        expect(isInsideSelectionMask(clipped, 140, 140)).toBe(false)   // clipped away
    })
})

// Invert behavior (baking the complement to a fixed concrete shape) is
// covered in lasso-invert.test.tsx.
