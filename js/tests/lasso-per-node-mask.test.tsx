// Per-node selection mask tests (Phase 5 foundation).
//
// Covers `buildPerNodeMasks` — the helper that maps a world-space lasso
// selection into one canvas-pixel-coord Uint8Array per overlapping Image
// node, with Z-order subtraction so each node only owns its visible
// pixels.
//
// `worldToCanvas` is exercised both directly (round-trip with a known
// canvas→world transform) and indirectly through the mask checks.

import {
    buildPerNodeMasks,
    worldToCanvas,
    canvasToWorld,
    makeNodeTransform,
    snapDragDeltaToCanvas,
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

/** Default canvas-dims oracle that returns 200×200 for every node — matches
 *  `makeImageNode`'s default display rect, so contain-mode is identity
 *  (no letterbox, scale = 1). Tests that need other dims override it. */
function dims200(): { w: number; h: number } { return { w: 200, h: 200 } }

/** Sample a single canvas pixel (cx, cy) in the named node's mask.
 *  Returns 0 if no mask was produced for that node. */
function sampleNodeMaskAt(
    masks: ReadonlyArray<{ nodeId: string; canvasW: number; canvasH: number; mask: Uint8Array }>,
    nodeId: string,
    cx: number, cy: number,
): number {
    const m = masks.find(x => x.nodeId === nodeId)
    if (!m) return 0
    const px = Math.floor(cx)
    const py = Math.floor(cy)
    if (px < 0 || px >= m.canvasW || py < 0 || py >= m.canvasH) return 0
    return m.mask[py * m.canvasW + px]
}

// worldToCanvas (via round-trip — internal type used through buildPerNodeMasks)

describe("Lasso per-node mask - worldToCanvas", () => {
    test("axis-aligned, no letterbox: identity at the node's origin", () => {
        // Make a NodeTransform-shaped object inline. The function signature
        // accepts any object with the expected fields.
        const t = {
            nodeX: 0, nodeY: 0,
            nodeW: 100, nodeH: 100,
            centerX: 50, centerY: 50,
            cosR: 1, sinR: 0,
            offsetX: 0, offsetY: 0,
            scale: 1,
        }
        // Top-left of the node in world is (0, 0) → canvas (0, 0).
        expect(worldToCanvas(0, 0, t)).toEqual({ x: 0, y: 0 })
        // Bottom-right of the node in world is (100, 100) → canvas (100, 100).
        expect(worldToCanvas(100, 100, t)).toEqual({ x: 100, y: 100 })
    })

    test("translated node: world (50, 50) → canvas (0, 0) when node is at (50, 50)", () => {
        const t = {
            nodeX: 50, nodeY: 50,
            nodeW: 100, nodeH: 100,
            centerX: 50, centerY: 50,
            cosR: 1, sinR: 0,
            offsetX: 0, offsetY: 0,
            scale: 1,
        }
        expect(worldToCanvas(50, 50, t)).toEqual({ x: 0, y: 0 })
        expect(worldToCanvas(150, 150, t)).toEqual({ x: 100, y: 100 })
    })

    test("letterboxed node: subtracts offset, divides by scale", () => {
        // 200×100 display containing a 100×100 canvas → contain scale = 1
        // (capped), letterbox = 50px each side horizontally.
        // World (50, 0) is the top-left of the canvas → canvas (0, 0).
        // World (150, 100) is the bottom-right of the canvas → canvas (100, 100).
        const t = {
            nodeX: 0, nodeY: 0,
            nodeW: 200, nodeH: 100,
            centerX: 100, centerY: 50,
            cosR: 1, sinR: 0,
            offsetX: 50, offsetY: 0,
            scale: 1,
        }
        expect(worldToCanvas(50, 0, t)).toEqual({ x: 0, y: 0 })
        expect(worldToCanvas(150, 100, t)).toEqual({ x: 100, y: 100 })
    })

    test("rotated 90°: canvas top-middle (50,0) lives at the rotated world position", () => {
        // 100×100 node at world origin (50, 50), rotated 90° (π/2 radians).
        // Forward transform of canvas (50, 0):
        //   subtract centre → (0, -50)
        //   rotate by +π/2 → (50, 0)
        //   add centre + nodeOrigin → world (150, 100)
        // So feeding world (150, 100) into worldToCanvas should yield (50, 0).
        const r = Math.PI / 2
        const t = {
            nodeX: 50, nodeY: 50,
            nodeW: 100, nodeH: 100,
            centerX: 50, centerY: 50,
            cosR: Math.cos(r), sinR: Math.sin(r),
            offsetX: 0, offsetY: 0,
            scale: 1,
        }
        const out = worldToCanvas(150, 100, t)
        expect(out.x).toBeCloseTo(50, 5)
        expect(out.y).toBeCloseTo(0, 5)
    })
})

// buildPerNodeMasks — basic cases

describe("Lasso per-node mask - buildPerNodeMasks basics", () => {
    test("returns empty for null/empty selection", () => {
        expect(buildPerNodeMasks(null, [], dims200)).toHaveLength(0)
        expect(buildPerNodeMasks({ ops: [], version: 0 }, [], dims200)).toHaveLength(0)
    })

    test("returns empty when no Image nodes overlap", () => {
        const sel = buildSelection(rectOp(0, 0, 100, 100))
        const farNode = makeImageNode({ id: "far", x: 1000, y: 1000 })
        expect(buildPerNodeMasks(sel, [farNode], dims200)).toHaveLength(0)
    })

    test("skips non-Image nodes, instances, hidden nodes, and missing-dims nodes", () => {
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodes: GraphNode[] = [
            makeImageNode({ id: "ok", x: 0, y: 0 }),
            { ...makeImageNode({ id: "instance", x: 0, y: 0 }), instanceOf: "ok" },
            { ...makeImageNode({ id: "hidden", x: 0, y: 0 }), hidden: true },
            { ...makeImageNode({ id: "brush", x: 0, y: 0 }), type: "brush" as string },
            makeImageNode({ id: "no-dims", x: 0, y: 0 }),
        ]
        const masks = buildPerNodeMasks(sel, nodes, (node) =>
            node.id === "no-dims" ? undefined : { w: 200, h: 200 }
        )
        expect(masks).toHaveLength(1)
        expect(masks[0].nodeId).toBe("ok")
    })

    test("single node: lasso polygon is rasterized into the node's canvas space", () => {
        // 200×200 node at world (0, 0); 200×200 canvas. World coords =
        // canvas coords. Lasso covers world (50..150, 50..150) →
        // canvas (50..150, 50..150).
        const sel = buildSelection(rectOp(50, 50, 150, 150))
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 200, height: 200 })
        const masks = buildPerNodeMasks(sel, [node], dims200)
        expect(masks).toHaveLength(1)
        expect(masks[0].canvasW).toBe(200)
        expect(masks[0].canvasH).toBe(200)
        expect(sampleNodeMaskAt(masks, "n", 100, 100)).toBe(255)  // centre — solid
        expect(sampleNodeMaskAt(masks, "n", 25, 25)).toBe(0)       // outside lasso
        expect(sampleNodeMaskAt(masks, "n", 175, 175)).toBe(0)     // outside lasso
    })

    test("translated node: world coords map correctly into canvas coords", () => {
        // Node at world (100, 100), 200×200, canvas 200×200. Lasso covers
        // world (150..200, 150..200), which is canvas (50..100, 50..100).
        const sel = buildSelection(rectOp(150, 150, 200, 200))
        const node = makeImageNode({ id: "n", x: 100, y: 100, width: 200, height: 200 })
        const masks = buildPerNodeMasks(sel, [node], dims200)
        expect(masks).toHaveLength(1)
        // Centre of the canvas selection region (canvas (75, 75)) should be solid.
        expect(sampleNodeMaskAt(masks, "n", 75, 75)).toBe(255)
        // Canvas (25, 25) is outside the world lasso → unselected.
        expect(sampleNodeMaskAt(masks, "n", 25, 25)).toBe(0)
    })

    test("downscaled-canvas node: world units don't equal canvas pixels", () => {
        // Node at (0, 0), 200×200 display, but canvas is 400×400 pixels
        // (each canvas pixel = 0.5 world units). Lasso covers world
        // (50..150, 50..150) — a 100×100 world region that maps to a
        // 200×200 canvas-pixel region centred at canvas (200, 200).
        const sel = buildSelection(rectOp(50, 50, 150, 150))
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 200, height: 200 })
        const masks = buildPerNodeMasks(sel, [node], () => ({ w: 400, h: 400 }))
        expect(masks).toHaveLength(1)
        expect(masks[0].canvasW).toBe(400)
        expect(masks[0].canvasH).toBe(400)
        // Canvas (200, 200) is the centre of the selected region.
        expect(sampleNodeMaskAt(masks, "n", 200, 200)).toBe(255)
        // Canvas (50, 50) corresponds to world (25, 25) — outside lasso.
        expect(sampleNodeMaskAt(masks, "n", 50, 50)).toBe(0)
    })
})

// Z-order subtract semantics — the visibility-aware feature

describe("Lasso per-node mask - Z-order subtraction", () => {
    test("two non-overlapping nodes: each gets its own clipped mask, no subtract", () => {
        // Two side-by-side nodes; lasso spans both.
        const sel = buildSelection(rectOp(0, 0, 400, 100))
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: 100, height: 100 })
        const nodeB = makeImageNode({ id: "b", x: 200, y: 0, width: 100, height: 100 })
        const masks = buildPerNodeMasks(sel, [nodeA, nodeB], () => ({ w: 100, h: 100 }))
        expect(masks).toHaveLength(2)
        // Both centres are solid in their own canvas.
        expect(sampleNodeMaskAt(masks, "a", 50, 50)).toBe(255)
        expect(sampleNodeMaskAt(masks, "b", 50, 50)).toBe(255)
    })

    test("overlapping nodes: top node owns the overlap, bottom node's mask excludes it", () => {
        // A (bottom, [0..100, 0..100]) and B (top, [50..150, 50..150]).
        // Lasso covers (0..200, 0..200) — both nodes entirely.
        // B's mask (top): the entire B region (canvas 0..100, 0..100).
        // A's mask (bottom): A's region MINUS the overlap with B
        // (i.e. canvas (0..100, 0..50) ∪ (0..50, 50..100) — the L-shape).
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: 100, height: 100 })
        const nodeB = makeImageNode({ id: "b", x: 50, y: 50, width: 100, height: 100 })
        const masks = buildPerNodeMasks(sel, [nodeA, nodeB], () => ({ w: 100, h: 100 }))
        expect(masks).toHaveLength(2)

        // B owns the overlap region — sample its centre (canvas centre)
        // which corresponds to world (100, 100).
        expect(sampleNodeMaskAt(masks, "b", 50, 50)).toBe(255)

        // A's L-shape — sample a point in A but NOT in B's coverage.
        // World (25, 25) → A canvas (25, 25): outside B (which starts at
        // world 50, 50 → A canvas 50, 50).
        expect(sampleNodeMaskAt(masks, "a", 25, 25)).toBe(255)

        // A's overlap region with B — should be 0 (subtracted).
        // World (75, 75) → A canvas (75, 75): inside both A and B → A's
        // mask zeroes it out because B covers it.
        expect(sampleNodeMaskAt(masks, "a", 75, 75)).toBe(0)
    })

    test("three stacked overlapping nodes: bottom excludes both upper layers", () => {
        // C (bottom), B (middle), A (top), all 100×100, stacked diagonally
        // by 25px so each partially shadows the one below.
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodeC = makeImageNode({ id: "c", x: 0, y: 0, width: 100, height: 100 })
        const nodeB = makeImageNode({ id: "b", x: 25, y: 25, width: 100, height: 100 })
        const nodeA = makeImageNode({ id: "a", x: 50, y: 50, width: 100, height: 100 })
        const masks = buildPerNodeMasks(sel, [nodeC, nodeB, nodeA], () => ({ w: 100, h: 100 }))
        expect(masks).toHaveLength(3)

        // A (top) owns its full region.
        expect(sampleNodeMaskAt(masks, "a", 50, 50)).toBe(255)

        // B's only-visible region: not under A. World (30, 30) → B canvas
        // (5, 5): inside B, not under A (which starts at world 50, 50).
        expect(sampleNodeMaskAt(masks, "b", 5, 5)).toBe(255)
        // World (60, 60) → B canvas (35, 35): inside B AND under A. Zeroed.
        expect(sampleNodeMaskAt(masks, "b", 35, 35)).toBe(0)

        // C's only-visible region: not under A OR B. World (10, 10) → C
        // canvas (10, 10): inside C, not under B (which starts at 25,25),
        // not under A (50,50).
        expect(sampleNodeMaskAt(masks, "c", 10, 10)).toBe(255)
        // World (40, 40) → C canvas (40, 40): inside C AND inside B. Zeroed.
        expect(sampleNodeMaskAt(masks, "c", 40, 40)).toBe(0)
        // World (60, 60) → C canvas (60, 60): inside C, B, AND A. Zeroed.
        expect(sampleNodeMaskAt(masks, "c", 60, 60)).toBe(0)
    })

    test("fully shadowed bottom node: mask is entirely zero", () => {
        // A (bottom) entirely under B (top, larger).
        const sel = buildSelection(rectOp(0, 0, 200, 200))
        const nodeA = makeImageNode({ id: "a", x: 50, y: 50, width: 50, height: 50 })
        const nodeB = makeImageNode({ id: "b", x: 0, y: 0, width: 200, height: 200 })
        const masks = buildPerNodeMasks(
            sel,
            [nodeA, nodeB],
            (node) => node.id === "a" ? { w: 50, h: 50 } : { w: 200, h: 200 }
        )
        expect(masks).toHaveLength(2)

        // A is fully shadowed by B — every pixel of A's mask should be 0.
        const aMask = masks.find(m => m.nodeId === "a")!
        let anyNonZero = false
        for (let i = 0; i < aMask.mask.length; i++) {
            if (aMask.mask[i] !== 0) { anyNonZero = true; break }
        }
        expect(anyNonZero).toBe(false)

        // B (top) is fully selected within the lasso ∩ B region.
        expect(sampleNodeMaskAt(masks, "b", 100, 100)).toBe(255)
    })
})

describe("Lasso per-node mask - snapDragDeltaToCanvas", () => {
    test("axis-aligned, scale=1: equivalent to Math.round on each axis", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const t = makeNodeTransform(node, { w: 100, h: 100 })
        expect(snapDragDeltaToCanvas({ x: 5.4, y: -3.7 }, t)).toEqual({ x: 5, y: -4 })
        expect(snapDragDeltaToCanvas({ x: 0, y: 0 }, t)).toEqual({ x: 0, y: 0 })
        expect(snapDragDeltaToCanvas({ x: 100.5, y: 50.5 }, t)).toEqual({ x: 101, y: 51 })
    })

    test("rotated 45°: world delta snaps so that canvas delta lands on integer", () => {
        // Rotated 45° node — integer world delta becomes fractional canvas
        // delta. Snap should adjust world delta so the canvas delta is an
        // integer.
        const node = makeImageNode({ id: "n", x: 0, y: 0, rotation: Math.PI / 4 })
        const t = makeNodeTransform(node, { w: 100, h: 100 })
        const snapped = snapDragDeltaToCanvas({ x: 5, y: 0 }, t)
        // World (5, 0) → canvas (5*cosR + 0*sinR, -5*sinR + 0*cosR) =
        // (3.536, -3.536). Snap to (4, -4). Back to world: (4*cosR - (-4)*sinR, 4*sinR + (-4)*cosR) * scale
        // = ((4 + 4) * 0.707, 0) ≈ (5.657, 0).
        expect(snapped.x).toBeCloseTo(8 * Math.cos(Math.PI / 4))
        expect(snapped.y).toBeCloseTo(0)
        // Verify round-trip: snapped delta in canvas of t should be integer.
        const cdx = (snapped.x * t.cosR + snapped.y * t.sinR) / t.scale
        const cdy = (-snapped.x * t.sinR + snapped.y * t.cosR) / t.scale
        expect(Math.abs(cdx - Math.round(cdx))).toBeLessThan(1e-9)
        expect(Math.abs(cdy - Math.round(cdy))).toBeLessThan(1e-9)
    })

    test("repeated integer-canvas snaps stay aligned with no per-cycle drift", () => {
        // Simulates the V-drag rinse-repeat scenario. Start at a polygon
        // vertex with an arbitrary canvas offset, apply N consecutive
        // canvas-snapped translates, verify the canvas position only ever
        // shifts by integer amounts.
        const node = makeImageNode({ id: "n", x: 0, y: 0, rotation: Math.PI / 7 })
        const t = makeNodeTransform(node, { w: 100, h: 100 })
        // Start vertex at world centre of canvas (some fractional canvas).
        const startWorld = canvasToWorld(50, 50, t)
        let world = { ...startWorld }
        // Apply 10 cycles of "drag (3.7, 1.2) world", snapped each cycle.
        for (let i = 0; i < 10; i++) {
            const snap = snapDragDeltaToCanvas({ x: 3.7, y: 1.2 }, t)
            world = { x: world.x + snap.x, y: world.y + snap.y }
        }
        // Convert end world to canvas and verify the canvas DELTA from
        // start is exactly integer (no drift).
        const cStart = worldToCanvas(startWorld.x, startWorld.y, t)
        const cEnd = worldToCanvas(world.x, world.y, t)
        const cdx = cEnd.x - cStart.x
        const cdy = cEnd.y - cStart.y
        expect(Math.abs(cdx - Math.round(cdx))).toBeLessThan(1e-6)
        expect(Math.abs(cdy - Math.round(cdy))).toBeLessThan(1e-6)
    })
})
