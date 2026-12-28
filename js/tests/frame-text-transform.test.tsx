// Text transform handles - the measured-box seam (#551).
//
// Text was the only Frame member that could not be scaled or rotated by hand:
// nothing on the authoring side knew how big a rendered block was. The seam
// is TextObjectView's onLayout (world origin + LAYOUT size - transforms never
// affect layout), collected in NodeGraph and read by the member transform
// handles. These tests pin:
//   1. Model: `updateTextObject` carries rotation; omitting it preserves.
//   2. Non-base state: the box mounts in UNIFORM mode (no edge handles), a
//      bare corner drag writes a uniform per-state scale override (both
//      renderers apply non-uniform scale through its vertical component, so
//      uniform is the only honest handle), and the reflow box is suppressed
//      (THE STATES RULE - it writes base geometry).
//   3. Base state: a ROTATE-ONLY box (sizing belongs to the 8-handle reflow
//      box, which stays), whose handle is the first writer TextObject.rotation
//      has ever had - one updateTextObject per gesture, origin re-anchored so
//      the block spins about its visual centre.
//   4. Wild text gets the same base rotate handle (no frame required).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, getElement, getPathBounds, pointerSequence } from "./framework"
import { NodeGraphWithProviders, selectNode, dragFrameByLabel, hideFrameContents } from "./node-graph-utils"
import { applyGraphAction, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, TextObject } from "../src/graph-model"
import type { FrameState } from "../src/node-types"

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extraParams },
    }
}

function textObj(id: string, x: number, y: number, frameId?: string, over: Partial<TextObject> = {}): TextObject {
    return { id, x, y, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff", ...(frameId ? { frameId } : {}), ...over }
}

const TWO_STATES: FrameState[] = [
    { id: "s0", holdSec: 0.5, overrides: {} },
    { id: "s1", holdSec: 0.5, overrides: {} },
]

function textUpdates(log: NodeGraphAction[]) {
    return log.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
}

function stateWrites(log: NodeGraphAction[]) {
    return log.filter(a => a.type === "paramChange" && a.paramKey === "states") as Array<Extract<NodeGraphAction, { type: "paramChange" }>>
}

/** Mounts the graph and tap-selects the text at its rendered centre. */
function mountAndSelectText(graph: Graph, textId: string) {
    const log: NodeGraphAction[] = []
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool="pointer"
        />,
    )
    flushAll()
    hideFrameContents()
    const r = getElement(`text-object-${textId}`)!.getScreenRect()
    pointerSequence([
        { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
    ])
    return log
}

// Model

describe("text rotation - model (#551)", () => {
    const GRAPH: Graph = {
        nodes: [],
        connections: [],
        annotations: { strokes: [], texts: [textObj("t1", 50, 60, undefined, { rotation: 12 })] },
    }

    test("updateTextObject WITH rotation overwrites it (plus the origin re-anchor)", () => {
        const next = applyGraphAction(GRAPH, { type: "updateTextObject", textId: "t1", x: 40, y: 45, rotation: 30 })
        const t = next.annotations?.texts?.[0]
        expect(t?.x).toBe(40)
        expect(t?.y).toBe(45)
        expect(t?.rotation).toBe(30)
    })

    test("updateTextObject WITHOUT rotation preserves the stored value (the move-path contract)", () => {
        const next = applyGraphAction(GRAPH, { type: "updateTextObject", textId: "t1", x: 40, y: 45 })
        expect(next.annotations?.texts?.[0].rotation).toBe(12)
    })
})

// e2e - non-base state: uniform box, override write, reflow box suppressed

describe("frame text transform - non-base state (#551)", () => {
    function statefulGraph(): Graph {
        return {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: TWO_STATES, activeState: 1, clipContents: false })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1")] },
        }
    }

    test("selecting the member mounts the UNIFORM box: corners yes, edges no, reflow box no", () => {
        mountAndSelectText(statefulGraph(), "t1")
        // Liveness first: the measured-box seam delivered a rect (the box
        // cannot mount without one).
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        // Uniform mode: the 1-axis edge handles are gone.
        expect(elementExists("lasso-transform-handle-edge-top")).toBe(false)
        // Non-modal: no board-wide input layer.
        expect(elementExists("lasso-transform-input-layer")).toBe(false)
        // THE STATES RULE: the reflow box writes base GEOMETRY, so it must
        // not mount with a non-base state active.
        expect(elementExists("text-resize-br")).toBe(false)
    })

    test("a bare corner drag writes a UNIFORM per-state scale for the text id", () => {
        const log = mountAndSelectText(statefulGraph(), "t1")
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()

        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 40, y: cy + 25 },
        ])
        pointerSequence([{ type: "up", x: cx + 40, y: cy + 25 }])

        const writes = stateWrites(log)
        expect(writes.length > 0).toBe(true)
        const sc = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform?.scale
        expect(sc).toBeTruthy()
        expect(sc!.x > 1).toBe(true)
        // UNIFORM without Shift: both renderers apply non-uniform scale
        // through the vertical component only, so a free corner would lie.
        expect(Math.abs(sc!.x - sc!.y) < 1e-9).toBe(true)
        // Never a base-geometry write from a state.
        expect(textUpdates(log)).toHaveLength(0)
    })
})

// e2e - base state: rotate-only box + the reflow box stays

describe("frame text transform - base state rotate (#551)", () => {
    function baseGraph(): Graph {
        return {
            nodes: [frame("vf1", 100, 100, 300, 300, { clipContents: false })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1")] },
        }
    }

    test("base state mounts ROTATE-ONLY: rotate yes, corners/pivot no, reflow box yes", () => {
        mountAndSelectText(baseGraph(), "t1")
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        expect(elementExists("lasso-transform-handle-corner-br")).toBe(false)
        expect(elementExists("lasso-transform-handle-edge-top")).toBe(false)
        expect(elementExists("lasso-transform-hit-pivot")).toBe(false)
        // The 8-handle reflow box OWNS base sizing and stays.
        expectElement("text-resize-br").toHaveNonZeroSize()
    })

    test("the rotate handle writes TextObject.rotation - ONE entry, origin re-anchored, board shows it", () => {
        const log = mountAndSelectText(baseGraph(), "t1")
        const atRest = getElement("text-object-t1")!.getScreenRect()

        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const cx = rot.x + rot.width / 2
        const cy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 30 },
        ])
        pointerSequence([{ type: "up", x: cx + 60, y: cy + 30 }])

        // ONE geometry entry per gesture, carrying degrees + the re-anchored
        // origin (rotation about the visual centre = rotation about the
        // origin + a moved origin).
        const ups = textUpdates(log)
        expect(ups).toHaveLength(1)
        expect(ups[0].textId).toBe("t1")
        expect(Math.abs(ups[0].rotation ?? 0) > 3).toBe(true)   // degrees
        expect(ups[0].x !== undefined && ups[0].y !== undefined).toBe(true)
        expect(stateWrites(log)).toHaveLength(0)
        // AND THE BOARD SHOWS IT: a rotated block's screen AABB (transformed
        // by the world matrix) must be taller than at rest.
        const after = getElement("text-object-t1")!.getScreenRect()
        expect(after.height > atRest.height + 2).toBe(true)
        // A base-ROTATED block gets no axis-aligned reflow handles (v1 seam).
        expect(elementExists("text-resize-br")).toBe(false)
    })
})

// e2e - FIELD 2026-08-17: body drag under an existing transform override
// "when I drag the text in state 2, it'll be offsetted." The text body drag
// still used the P2d mirror trick (base+delta with the gesture-start override
// frozen on top), which is TRANSLATE-ONLY - valid while translate was text's
// only override writer, silently wrong the moment #551 gave text scale and
// rotation. Under a 90-degree override the drag delta displayed as R*delta:
// drag right, the text slides DOWN. Same fix as paths got in the #550 field
// rounds: publish the WHOLE resolved override through the live channel.
// clipContents stays DEFAULT (true) - the earlier tests turned it off, which
// is exactly why this path went unexercised.

describe("frame text body drag under an override (#551 field)", () => {
    test("dragging a ROTATED member follows the cursor, not R*delta", () => {
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    // 90 degrees about the block's rough centre (frame-local).
                    t1: { transform: { pivot: { x: 60, y: 90 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1")] },
        }
        const log: NodeGraphAction[] = []
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" />,
        )
        flushAll()
        hideFrameContents()

        const before = getElement("text-object-t1")!.getScreenRect()
        const cx = before.x + before.width / 2
        const cy = before.y + before.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy },
        ])

        // MID-DRAG: the member follows the cursor (+60 x, ~0 y). The broken
        // mirror trick displayed R90*(60,0) = (0,60) - a rightward drag slid
        // the block downward.
        const mid = getElement("text-object-t1")!.getScreenRect()
        expect(Math.abs((mid.x + mid.width / 2) - (cx + 60)) < 8).toBe(true)
        expect(Math.abs((mid.y + mid.height / 2) - cy) < 8).toBe(true)

        pointerSequence([{ type: "up", x: cx + 60, y: cy }])
        // Commit carries the TOTAL cursor delta as the translate.
        const writes = stateWrites(log)
        expect(writes.length > 0).toBe(true)
        const t = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform
        expect(t).toBeTruthy()
        expect(Math.abs(t!.translate.x - 60) < 8).toBe(true)
        expect(Math.abs(t!.translate.y) < 8).toBe(true)
        expect(Math.abs(t!.rotation - Math.PI / 2) < 1e-6).toBe(true)
    })

    test("the rotate handle pivots a TRANSLATED member about its DISPLAYED centre", () => {
        // "the pivot is no longer at the Text object's center (maybe because
        // the Text was translated from state 1)". A centre-pivot rotation
        // must keep the displayed centre fixed.
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    // Translate-only override, exactly what a body drag
                    // commits (identity pivot = the frame corner).
                    t1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 70, y: 30 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1")] },
        }
        const log = mountAndSelectTextIn(graph, "t1")
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        const before = getElement("text-object-t1")!.getScreenRect()
        const bcx = before.x + before.width / 2
        const bcy = before.y + before.height / 2

        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const hx = rot.x + rot.width / 2
        const hy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 60, y: hy + 60 },
        ])
        pointerSequence([{ type: "up", x: hx + 60, y: hy + 60 }])

        // Liveness: a rotation was actually written.
        const writes = stateWrites(log)
        const t = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform
        expect(Math.abs(t?.rotation ?? 0) > 0.2).toBe(true)
        // THE CLAIM: the displayed centre stayed put (centre-pivot rotation).
        const after = getElement("text-object-t1")!.getScreenRect()
        expect(Math.abs((after.x + after.width / 2) - bcx) < 6).toBe(true)
        expect(Math.abs((after.y + after.height / 2) - bcy) < 6).toBe(true)
    })
})

// e2e - FIELD 2026-08-17 round 2: the box must HUG a base-rotated block
// "Text transform is still messed up - something fundamentally wrong." The
// screenshot: the box floating away from the rotated text. Root cause: the
// non-base seed composed the block's own rotation by ADDING the angle at the
// box's CENTRE pivot - but text's own rotation is about its ORIGIN
// (top-left). Rotating about a different fixed point is a different mapping,
// so the box swung away from the block by the difference. (Images never hit
// this: their own-rotation fixed point IS the centre.)

describe("frame text box hugs a base-rotated block (#551 field r2)", () => {
    function rotatedBaseGraph(): Graph {
        return {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: TWO_STATES, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 200, "vf1", { rotation: 50 })] },
        }
    }

    test("in state 2, the box bbox matches the DISPLAYED text's footprint", () => {
        mountAndSelectTextIn(rotatedBaseGraph(), "t1")
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        // The text view's screen rect is the world-transformed AABB of the
        // rotated block; the box traces the same quad, so their AABBs must
        // coincide. Pre-fix the box sat half a diagonal away.
        const text = getElement("text-object-t1")!.getScreenRect()
        const box = getPathBounds("lasso-transform-bbox")!
        expect(box).toBeTruthy()
        expect(Math.abs((box.x + box.width / 2) - (text.x + text.width / 2)) < 6).toBe(true)
        expect(Math.abs((box.y + box.height / 2) - (text.y + text.height / 2)) < 6).toBe(true)
        expect(Math.abs(box.width - text.width) < 8).toBe(true)
        expect(Math.abs(box.height - text.height) < 8).toBe(true)
    })

    test("rotating a base-rotated block in state 2 pivots about its DISPLAYED centre", () => {
        const log = mountAndSelectTextIn(rotatedBaseGraph(), "t1", true)
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        // The box traces the drawn block (the case above). The text view's
        // rect is its unturned layout box, whose centre a centre-pivot turn
        // moves, so it cannot show where the block is drawn.
        const before = getPathBounds("lasso-transform-bbox")!
        const bcx = before.x + before.width / 2
        const bcy = before.y + before.height / 2

        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const hx = rot.x + rot.width / 2
        const hy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 50, y: hy + 50 },
        ])
        pointerSequence([{ type: "up", x: hx + 50, y: hy + 50 }])

        const writes = stateWrites(log)
        expect(writes.length > 0).toBe(true)
        const t = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform
        expect(Math.abs(t?.rotation ?? 0) > 0.2).toBe(true)
        // Liveness: the board draws the turn (the box's shape changed).
        const after = getPathBounds("lasso-transform-bbox")!
        expect(Math.abs(after.width - before.width) > 4).toBe(true)
        expect(Math.abs((after.x + after.width / 2) - bcx) < 6).toBe(true)
        expect(Math.abs((after.y + after.height / 2) - bcy) < 6).toBe(true)
    })
})

// e2e - FIELD 2026-08-17 r3: the box must RE-SEED correctly after a commit
// Both r3 screenshots (base box offset after a rotate; state-2 box floating)
// share one root: after a base rotate COMMIT the measured-rect collector was
// left permanently stale. Every mid-gesture onLayout was guard-skipped, and
// the commit renders the same position the last interim already rendered, so
// onLayout never re-fires - the stored rect kept the PRE-gesture origin, and
// every later box seed (and the state-2 fixed-point compose) anchored on a
// stale corner. The earlier hug test only covered a rotation PRESET at
// mount; this drives the actual gesture.

describe("frame text box re-seeds after a rotate commit (#551 field r3)", () => {
    test("after a handle-rotate COMMIT, the re-seeded box still hugs the block", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 220, "vf1")] },
        }
        mountAndSelectTextIn(graph, "t1")
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()

        // Rotate ~45 degrees via the handle and COMMIT.
        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const hx = rot.x + rot.width / 2
        const hy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 55, y: hy + 55 },
        ])
        pointerSequence([{ type: "up", x: hx + 55, y: hy + 55 }])

        // THE CLAIM: the box re-seeded from a FRESH rect - its bbox coincides
        // with the rotated block's displayed AABB. With the stale rect it sat
        // a half-diagonal away at the pre-gesture origin.
        const text = getElement("text-object-t1")!.getScreenRect()
        const box = getPathBounds("lasso-transform-bbox")!
        expect(box).toBeTruthy()
        expect(Math.abs((box.x + box.width / 2) - (text.x + text.width / 2)) < 6).toBe(true)
        expect(Math.abs((box.y + box.height / 2) - (text.y + text.height / 2)) < 6).toBe(true)
    })
})

// e2e - FIELD 2026-08-17: a dragged frame carries its TEXT members

describe("frame drag carries text members (#542 field)", () => {
    test("dragging the frame node moves its text member and records it in the move", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1"), textObj("w1", 600, 600)] },
        }
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} />,
        )
        flushAll()
        hideFrameContents()
        const before = getElement("text-object-t1")!.getScreenRect()

        expect(selectNode("vf1")).toBe(true)
        expect(dragFrameByLabel("vf1", 40, 30)).toBe(true)
        flushAll()

        // The DISPLAYED member followed the frame...
        const after = getElement("text-object-t1")!.getScreenRect()
        expect(Math.abs((after.x - before.x) - 40) < 4).toBe(true)
        expect(Math.abs((after.y - before.y) - 30) < 4).toBe(true)
        // ...and the move records it (one coalesced undo entry), while wild
        // text stays put.
        const move = log.find(a => a.type === "moveSelection") as Extract<NodeGraphAction, { type: "moveSelection" }> | undefined
        expect(move).toBeTruthy()
        expect(move!.textIds ?? []).toContain("t1")
        expect(move!.textIds ?? []).not.toContain("w1")
    })
})

/** Like mountAndSelectText but for a caller-built graph. */
/** `roundTrip`: the graph takes each action back, as the App does. */
function mountAndSelectTextIn(graph: Graph, textId: string, roundTrip = false) {
    const log: NodeGraphAction[] = []
    magerie.setWindowSize?.(1000, 800)
    function RoundTrip() {
        const { graph: g, handleAction, actionLog } = useGraphActions(graph)
        return <NodeGraphWithProviders initialGraph={g} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }} activeDesignTool="pointer" />
    }
    mountTestHarness(roundTrip ? <RoundTrip /> :
        <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" />,
    )
    flushAll()
    hideFrameContents()
    const r = getElement(`text-object-${textId}`)!.getScreenRect()
    pointerSequence([
        { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
    ])
    return log
}

// e2e - wild text: the same base rotate handle, no frame required

describe("wild text rotate handle (#551)", () => {
    test("a frameless text gets the rotate-only box and the same writer", () => {
        const graph: Graph = {
            nodes: [],
            connections: [],
            annotations: { strokes: [], texts: [textObj("w1", 200, 220)] },
        }
        const log = mountAndSelectText(graph, "w1")
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        expect(elementExists("lasso-transform-handle-corner-br")).toBe(false)

        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const cx = rot.x + rot.width / 2
        const cy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 30 },
        ])
        pointerSequence([{ type: "up", x: cx + 60, y: cy + 30 }])

        const ups = textUpdates(log)
        expect(ups).toHaveLength(1)
        expect(Math.abs(ups[0].rotation ?? 0) > 3).toBe(true)
    })
})

// FIELD 2026-08-18 (r4)

import { compensateBaseMove, planGroupMove } from "../src/node-graph"
import type { GroupMoveSnapshot } from "../src/node-graph"
import type { VectorFrameParams } from "../src/node-types"

describe("base text sizing handles (field r4)", () => {
    test("a ROTATED base block gets uniform corners; a straight one stays rotate-only + reflow box", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 220, "vf1", { rotation: 40 })] },
        }
        mountAndSelectTextIn(graph, "t1")
        // Rotated: the axis-aligned reflow handles cannot mount, so the box
        // provides the sizing - uniform corners + rotate.
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()
        expect(elementExists("text-resize-br")).toBe(false)
    })

    test("a corner drag on a rotated base block scales the GLYPHS - one updateTextObject", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 220, "vf1", { rotation: 40 })] },
        }
        const log = mountAndSelectTextIn(graph, "t1")
        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 40, y: cy + 40 },
        ])
        pointerSequence([{ type: "up", x: cx + 40, y: cy + 40 }])

        const ups = log.filter(a => a.type === "updateTextObject") as Array<Extract<NodeGraphAction, { type: "updateTextObject" }>>
        expect(ups).toHaveLength(1)
        expect((ups[0].fontSize ?? 0) > 24).toBe(true)     // grew from 24
        expect(Math.abs((ups[0].rotation ?? 0) - 40) < 3).toBe(true)  // rotation preserved
        // Base scaling writes GEOMETRY, never a state override.
        expect(stateWrites(log)).toHaveLength(0)
    })
})

describe("one bounding rect for a boxed text (field r4)", () => {
    test("the text's own selection border yields while the transform box targets it", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: TWO_STATES, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 220, "vf1")] },
        }
        mountAndSelectTextIn(graph, "t1")
        // Liveness: the box is up for this text.
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        // THE CLAIM: only ONE rect - the view's own border is suppressed.
        expectElement("text-object-t1").toHaveStyle({ borderWidth: 0 })
    })
})

describe("base moves PIN arranged states (field r4)", () => {
    test("moving a text in state 1 leaves state 2's ARRANGED position untouched", () => {
        // State 2 placed the text at +80/+40. A base move must not drag that
        // arrangement along: the commit compensates state 2's translate so
        // its displayed position is invariant.
        const states: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    t1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 80, y: 40 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                },
            },
        ]
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states, activeState: 0 })],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 150, 180, "vf1")] },
        }
        const log: NodeGraphAction[] = []
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" />,
        )
        flushAll()
        hideFrameContents()

        const r = getElement("text-object-t1")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 30, y: cy },
        ])
        pointerSequence([{ type: "up", x: cx + 30, y: cy }])

        // The base move landed...
        const moved = log.some(a => a.type === "updateTextObject" && a.x !== undefined)
        expect(moved).toBe(true)
        // ...and state 2's translate was compensated: 80 - 30 = 50, so its
        // DISPLAYED position (base+30 then +50) is exactly where it was.
        const writes = stateWrites(log)
        expect(writes.length > 0).toBe(true)
        const t = (writes[writes.length - 1].value as FrameState[])[1].overrides.t1?.transform
        expect(t).toBeTruthy()
        expect(Math.abs(t!.translate.x - 50) < 4).toBe(true)
        expect(Math.abs(t!.translate.y - 40) < 4).toBe(true)
    })

    test("compensateBaseMove is linear-part-aware and skips unarranged states", () => {
        const params: VectorFrameParams = {
            width: 300, height: 300,
            states: [
                { id: "s0", holdSec: 0.5, overrides: {} },
                { id: "s1", holdSec: 0.5, overrides: {} },   // never arranged: follows base
                {
                    id: "s2", holdSec: 0.5, overrides: {
                        // Scaled 2x, rotated 90deg: base delta (10, 0) displays
                        // as R90*S2*(10,0) = (0, 20) - compensation subtracts it.
                        m1: { transform: { pivot: { x: 5, y: 5 }, translate: { x: 0, y: 0 }, scale: { x: 2, y: 2 }, rotation: Math.PI / 2 } },
                    },
                },
            ],
        }
        const next = compensateBaseMove(params, "m1", 10, 0)
        expect(next).not.toBe(params)
        expect(Object.keys(next.states![1].overrides).length).toBe(0)   // untouched
        const t = next.states![2].overrides.m1!.transform!
        expect(Math.abs(t.translate.x - 0) < 1e-9).toBe(true)
        expect(Math.abs(t.translate.y - (-20)) < 1e-9).toBe(true)
    })

    test("planGroupMove compensates base members' arranged states too", () => {
        const params: VectorFrameParams = {
            width: 300, height: 300,
            states: [
                { id: "s0", holdSec: 0.5, overrides: {} },
                {
                    id: "s1", holdSec: 0.5, overrides: {
                        m1: { transform: { pivot: { x: 0, y: 0 }, translate: { x: 80, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 } },
                    },
                },
            ],
            activeState: 0,
        }
        const snap: GroupMoveSnapshot = {
            leadId: "m1",
            leadBase: { x: 0, y: 0 },
            members: [{ id: "m1", anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], frameId: "vf1", stateIndex: 0 }],
            frameParams: new Map([["vf1", params]]),
        }
        const plan = planGroupMove(snap, 30, 0)
        expect(plan.basePathIds).toContain("m1")
        expect(plan.stateWrites).toHaveLength(1)
        const t = plan.stateWrites[0].states[1].overrides.m1!.transform!
        expect(Math.abs(t.translate.x - 50) < 1e-9).toBe(true)
    })
})

describe("box gesture survives pointer-capture loss (field r5)", () => {
    test("capture loss mid-rotate COMMITS the live value instead of stranding it", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], texts: [textObj("t1", 180, 220, "vf1")] },
        }
        const log = mountAndSelectTextIn(graph, "t1")
        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const hx = rot.x + rot.width / 2
        const hy = rot.y + rot.height / 2
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "move", x: hx + 50, y: hy + 50 },
        ])
        // Alt-tab: the OS steals the pointer. The overlay must commit, not
        // strand the live channel (which also guard-blocks the measured-rect
        // collector for this text forever).
        magerie.injectPointerCaptureLoss()
        flushAll()

        const ups = textUpdates(log)
        expect(ups).toHaveLength(1)
        expect(Math.abs(ups[0].rotation ?? 0) > 3).toBe(true)
        // Liveness of the recovery: a FRESH gesture still works (the live
        // channel was cleared, so the box re-seeded and can commit again).
        const rot2 = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        pointerSequence([
            { type: "down", x: rot2.x + rot2.width / 2, y: rot2.y + rot2.height / 2 },
            { type: "move", x: rot2.x + 40, y: rot2.y + 60 },
        ])
        pointerSequence([{ type: "up", x: rot2.x + 40, y: rot2.y + 60 }])
        expect(textUpdates(log).length).toBe(2)
    })
})
