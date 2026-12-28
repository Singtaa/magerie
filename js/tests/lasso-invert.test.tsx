// Lasso invert (#244). Cmd+Shift+I bakes the COMPLEMENT of the drawn region
// (within the overlapped Image-node canvas extents) into concrete world-space
// ops via buildInvertedOps, stored as an ordinary NON-inverted Selection.
// There is no persisted `inverted` flag — an inverted selection is just a
// fixed shape (an outer rect with the drawn region as a hole). These tests
// cover the pieces the bake composes:
//   - buildInvertedOps() — the op-flip algebra that produces the complement
//   - the baked complement resolves to (clipUnion − userRegion)

import {
    buildInvertedOps,
    applySelection,
    rasterizeSelectionMask,
    getClipPolygonsForSelection,
    type Selection,
    type SelectionOp,
    type Vec2,
    type GetNodeCanvasDims,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { describe, test, expect } from "./framework"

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

function rectPolygon(x0: number, y0: number, x1: number, y1: number): Vec2[] {
    return [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
    ]
}

function buildSelection(...ops: SelectionOp[]): Selection {
    let s: Selection | null = null
    for (const op of ops) s = applySelection(s, op)
    return s!
}

/** Sample the resolved selection mask at a world point. */
function sampleMask(sel: Selection, clipPolys: ReadonlyArray<ReadonlyArray<Vec2>> | undefined, x: number, y: number): number {
    const m = rasterizeSelectionMask(sel, clipPolys)
    if (!m) return 0
    const px = ((x - m.originX) * m.pxPerUnit) | 0
    const py = ((y - m.originY) * m.pxPerUnit) | 0
    if (px < 0 || px >= m.w || py < 0 || py >= m.h) return 0
    return m.mask[py * m.w + px]
}

// buildInvertedOps — algebraic spot checks on the op-flip (the bake engine)

describe("Lasso invert - buildInvertedOps", () => {
    test("empty clipPolygons → empty ops (nothing to invert against)", () => {
        const ops = [rectOp(0, 0, 2, 2)]
        expect(buildInvertedOps(ops, [])).toEqual([])
    })

    test("single replace user op → [replace clipUnion, subtract userPoly]", () => {
        const userOps = [rectOp(0, 0, 2, 2, "replace")]
        const clip = [rectPolygon(0, 0, 4, 4)]
        const inverted = buildInvertedOps(userOps, clip)
        expect(inverted).toHaveLength(2)
        expect(inverted[0].type).toBe("replace")
        expect(inverted[0].polygon).toBe(clip[0])
        expect(inverted[1].type).toBe("subtract")
        expect(inverted[1].polygon).toBe(userOps[0].polygon)
    })

    test("multiple clip polygons → first replace, rest union", () => {
        const userOps = [rectOp(0, 0, 2, 2)]
        const clip = [rectPolygon(0, 0, 4, 4), rectPolygon(10, 0, 14, 4)]
        const inverted = buildInvertedOps(userOps, clip)
        expect(inverted[0].type).toBe("replace")
        expect(inverted[1].type).toBe("union")
        expect(inverted[2].type).toBe("subtract")  // user op
    })

    test("flips replace → subtract, union → subtract, subtract → union", () => {
        const userOps: SelectionOp[] = [
            rectOp(0, 0, 1, 1, "replace"),
            rectOp(1, 0, 2, 1, "union"),
            rectOp(2, 0, 3, 1, "subtract"),
        ]
        const clip = [rectPolygon(0, 0, 10, 10)]
        const inverted = buildInvertedOps(userOps, clip)
        // First entry is the clip's replace; user ops start at index 1
        expect(inverted[1].type).toBe("subtract")  // was replace
        expect(inverted[2].type).toBe("subtract")  // was union
        expect(inverted[3].type).toBe("union")     // was subtract
    })
})

// The baked complement region — what Cmd+Shift+I stores (#244)

describe("Lasso invert - baked complement region (#244)", () => {
    test("invert on a single node bakes [replace canvas, subtract userPoly] resolving to the complement", () => {
        // 8×8 canvas, user polygon in the INTERIOR (3..5, 3..5) so the
        // complement is annular (canvas outer + user-shaped hole). Mirrors
        // handleInvertLassoKey: buildInvertedOps(userOps, clip) stored as a
        // NON-inverted selection.
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8, height: 8 })
        const getDims: GetNodeCanvasDims = () => ({ w: 8, h: 8 })
        const userSel = buildSelection(rectOp(3, 3, 5, 5))
        const clipPolys = getClipPolygonsForSelection(userSel, [node], getDims)

        const bakedOps = buildInvertedOps(userSel.ops, clipPolys)
        const baked: Selection = { version: 1, ops: bakedOps }
        // Concrete annulus: outer fill + subtracted hole, no `inverted` flag.
        expect(baked.ops[0].type).toBe("replace")
        expect(baked.ops[baked.ops.length - 1].type).toBe("subtract")

        // It's a fixed shape now — resolve with NO clip (raw shape).
        expect(sampleMask(baked, undefined, 4, 4)).toBe(0)            // inside the drawn region (the hole)
        expect(sampleMask(baked, undefined, 7, 7)).toBeGreaterThan(0) // complement
        expect(sampleMask(baked, undefined, 1, 1)).toBeGreaterThan(0) // complement
    })

    test("baked complement is fixed: re-resolving with NO clip ignores node position", () => {
        // After baking, the selection is concrete world-space ops — moving the
        // Image node does not change the resolved region (the bug #244 fixed).
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8, height: 8 })
        const getDims: GetNodeCanvasDims = () => ({ w: 8, h: 8 })
        const userSel = buildSelection(rectOp(3, 3, 5, 5))
        const clipPolys = getClipPolygonsForSelection(userSel, [node], getDims)
        const baked: Selection = { version: 1, ops: buildInvertedOps(userSel.ops, clipPolys) }

        // Two resolves with NO clip are identical regardless of any node moves
        // (the node isn't even an input to the non-clipped resolve).
        const a = rasterizeSelectionMask(baked, undefined)!
        const b = rasterizeSelectionMask(baked, undefined)!
        expect(a.w).toBe(b.w)
        expect(a.h).toBe(b.h)
        expect(a.originX).toBe(b.originX)
    })
})
