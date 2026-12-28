// Lasso brush clipping tests — `buildBrushClipMask` pure-helper coverage.
//
// After #147 R8 / #124, mask threading through paint dabs is exercised
// by the native canvas binding tests (`canvas-native-binding.test.tsx`
// — N5 selection mask suite) and end-to-end paint flow tests. This file
// just covers the world→canvas raster transform: the no-overlap
// short-circuit and threshold-at-128 binarisation. All cases are pure,
// no GPU required.

import { describe, test, expect } from "./framework"
import {
    buildBrushClipMask,
    applySelection,
    type Selection,
    type SelectionOp,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"

// Shared fixtures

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

function sampleMaskAt(mask: Uint8Array, w: number, h: number, x: number, y: number): number {
    const px = Math.floor(x)
    const py = Math.floor(y)
    if (px < 0 || px >= w || py < 0 || py >= h) return 0
    return mask[py * w + px]
}

// buildBrushClipMask — pure helper

describe("Lasso brush clip - buildBrushClipMask basics", () => {
    test("returns null for null selection", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        expect(buildBrushClipMask(null, node, { w: 200, h: 200 })).toBeNull()
    })

    test("returns null for empty selection (no ops)", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const empty: Selection = { ops: [], version: 1 }
        expect(buildBrushClipMask(empty, node, { w: 200, h: 200 })).toBeNull()
    })

    test("returns null when selection bbox is far from the node", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const farNode = makeImageNode({ id: "far", x: 1000, y: 1000 })
        expect(buildBrushClipMask(sel, farNode, { w: 200, h: 200 })).toBeNull()
    })

    test("returns null for non-image nodes", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const brush: GraphNode = { ...makeImageNode({ id: "b", x: 0, y: 0 }), type: "brush" as string }
        expect(buildBrushClipMask(sel, brush, { w: 200, h: 200 })).toBeNull()
    })

    test("returns null for instance nodes", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const inst: GraphNode = { ...makeImageNode({ id: "i", x: 0, y: 0 }), instanceOf: "src" }
        expect(buildBrushClipMask(sel, inst, { w: 200, h: 200 })).toBeNull()
    })

    test("returns null for zero-dim canvas", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        expect(buildBrushClipMask(sel, node, { w: 0, h: 200 })).toBeNull()
        expect(buildBrushClipMask(sel, node, { w: 200, h: 0 })).toBeNull()
    })
})

describe("Lasso brush clip - buildBrushClipMask coverage", () => {
    test("rect selection rasterises to canvas-pixel mask of expected coverage", () => {
        // 200×200 node at world (0, 0); 200×200 canvas → world coords ==
        // canvas coords. Selection covers world (50..150, 50..150).
        const sel = buildSelection(rectOp(50, 50, 150, 150))
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 200, height: 200 })
        const mask = buildBrushClipMask(sel, node, { w: 200, h: 200 })
        expect(mask).not.toBeNull()
        expect(mask!.length).toBe(200 * 200)
        // Centre of selection — solid (binarised to 255).
        expect(sampleMaskAt(mask!, 200, 200, 100, 100)).toBe(255)
        // Outside the selection — zero.
        expect(sampleMaskAt(mask!, 200, 200, 25, 25)).toBe(0)
        expect(sampleMaskAt(mask!, 200, 200, 175, 175)).toBe(0)
    })

    test("translated node: world coords map correctly into canvas coords", () => {
        // Node at world (100, 100), canvas 200×200. Selection world
        // (150..200, 150..200) → canvas (50..100, 50..100).
        const sel = buildSelection(rectOp(150, 150, 200, 200))
        const node = makeImageNode({ id: "n", x: 100, y: 100, width: 200, height: 200 })
        const mask = buildBrushClipMask(sel, node, { w: 200, h: 200 })!
        // Centre of selected canvas region.
        expect(sampleMaskAt(mask, 200, 200, 75, 75)).toBe(255)
        // Outside.
        expect(sampleMaskAt(mask, 200, 200, 25, 25)).toBe(0)
    })

    test("output is binarised (no partial alpha edge)", () => {
        // Build a triangular selection — produces an antialiased edge in
        // the raw rasteriser. After buildBrushClipMask's binarisation
        // every byte must be exactly 0 or 255.
        const sel = buildSelection({
            type: "replace",
            polygon: [{ x: 10, y: 10 }, { x: 190, y: 10 }, { x: 100, y: 190 }],
        })
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 200, height: 200 })
        const mask = buildBrushClipMask(sel, node, { w: 200, h: 200 })!
        let nonBinary = 0
        for (let i = 0; i < mask.length; i++) {
            if (mask[i] !== 0 && mask[i] !== 255) nonBinary++
        }
        expect(nonBinary).toBe(0)
    })
})
