// Vector Frame Move Tests (Phase 4)
// - moveSelection reducer now carries member vector paths (frame move + members
//   in one undo entry).
// - End-to-end: dragging a frame node translates its member paths and emits a
//   single coalesced moveSelection action carrying the members (not wild paths).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, getPathBounds, elementExists, pointerSequence } from "./framework"
import { NodeGraphWithProviders, selectNode, dragFrameByLabel } from "./node-graph-utils"
import { useGraphActions, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

// Fixtures

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h },
    }
}

function path(id: string, cx: number, cy: number, frameId?: string): VectorPath {
    return {
        id,
        anchors: [{ x: cx, y: cy, inDx: 0, inDy: 0, outDx: 10, outDy: 0 }],
        closed: false,
        style: { fill: "none", stroke: "#fff", strokeWidth: 1 },
        ...(frameId ? { frameId } : {}),
    }
}

// Reducer: moveSelection translates member paths alongside the node

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction }
    return null
}

describe("vectorFrame move - moveSelection reducer carries paths", () => {
    test("translates the frame node AND its member path; leaves wild paths", () => {
        const initial: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1"), path("w1", 600, 600)] },
        }
        mountTestHarness(<ReducerHarness initial={initial} />)

        harness!.dispatch({ type: "moveSelection", nodeIds: ["vf1"], strokeIds: [], pathIds: ["m1"], dx: 10, dy: 20, interim: false })
        flushAll()

        const g = harness!.graph
        const node = g.nodes.find(n => n.id === "vf1")!
        expect(node.x).toBe(110)
        expect(node.y).toBe(120)

        const m1 = g.annotations?.paths?.find(p => p.id === "m1")!
        expect(m1.anchors[0].x).toBe(160)
        expect(m1.anchors[0].y).toBe(170)
        expect(m1.frameId).toBe("vf1") // membership preserved through the move

        const w1 = g.annotations?.paths?.find(p => p.id === "w1")!
        expect(w1.anchors[0].x).toBe(600) // untouched
        expect(w1.anchors[0].y).toBe(600)
    })
})

// End-to-end: dragging a frame moves its children (one coalesced action)

function lastMoveSelection(log: NodeGraphAction[]): Extract<NodeGraphAction, { type: "moveSelection" }> | undefined {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "moveSelection") return a
    }
    return undefined
}

describe("vectorFrame move - drag frame moves children (e2e)", () => {
    test("dragging a frame emits one moveSelection carrying its members, not wild paths", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 200, 200, "vf1"), path("w1", 700, 700)] },
        }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool={null} />,
        )
        flushAll()

        expect(selectNode("vf1")).toBe(true)
        expect(dragFrameByLabel("vf1", 40, 30)).toBe(true)

        const move = lastMoveSelection(log)
        expect(move).toBeTruthy()
        expect(move?.nodeIds).toContain("vf1")
        expect(move?.pathIds ?? []).toContain("m1")     // member follows
        expect(move?.pathIds ?? []).not.toContain("w1") // wild path stays
        // Non-zero delta committed (exact px depends on viewport scale).
        expect((move!.dx !== 0) || (move!.dy !== 0)).toBe(true)
    })
})

// #2: the clip box follows the frame DURING the drag (not stale old position)

describe("vectorFrame move - clip box tracks the frame mid-drag", () => {
    test("dragging a clipping frame moves its clip box in lock-step", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)], // clipContents defaults on
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1")] },
        }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={() => {}} activeDesignTool={null} />,
        )
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()

        const before = getRect("vector-clip-vf1")
        expect(before).toBeTruthy()

        // Press the frame body (its center; the member sits off-center) and move
        // WITHOUT releasing, so we observe the live mid-drag clip position.
        const body = getRect("node-title-vf1")!
        const cx = body.x + body.width / 2
        const cy = body.y + body.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 40 },
        ])

        const during = getRect("vector-clip-vf1")!
        // Before the fix the clip box stayed at the pre-drag position; now it
        // follows the frame (moves right + down with the drag).
        expect(during.x).toBeGreaterThan(before!.x + 1)
        expect(during.y).toBeGreaterThan(before!.y + 1)

        pointerSequence([{ type: "up", x: cx + 60, y: cy + 40 }])
    })
})

// #926 A10 4a: the drag offset that carries a Frame's members lives in the
// Frame member store, and the member layer reads it itself, so a Frame drag
// renders NodeGraph at its start and release, never per move (#267). Before
// 4a each move set NodeGraph's own state and rendered the whole board.
describe("vectorFrame move - a frame drag renders NodeGraph at no move", () => {
    test("the clip box follows each move; NodeGraph renders for none of them", () => {
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1")] },
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={() => {}} activeDesignTool={null} />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const body = getRect("node-title-vf1")!
        const cx = body.x + body.width / 2, cy = body.y + body.height / 2
        // The first move starts the drag (the dragging set renders once).
        pointerSequence([{ type: "down", x: cx, y: cy }, { type: "move", x: cx + 10, y: cy + 5 }])
        const renders0 = getNodeGraphRenderCount()
        let x = getRect("vector-clip-vf1")!.x
        const follows: boolean[] = []
        for (let k = 2; k <= 5; k++) {
            pointerSequence([{ type: "move", x: cx + 10 * k, y: cy + 5 * k }])
            const now = getRect("vector-clip-vf1")!.x
            follows.push(now > x + 1)
            x = now
        }
        const perMove = getNodeGraphRenderCount() - renders0
        pointerSequence([{ type: "up", x: cx + 50, y: cy + 25 }])
        expect({ follows, perMove }).toEqual({ follows: [true, true, true, true], perMove: 0 })
    })
})

// #619 perf: a frame drag carries its members by ONE offset per frame; the
// member elements themselves are not rewritten per pointer move.

describe("vectorFrame move - members ride the frame drag offset", () => {
    test("clipping frame: the member's d-string is untouched mid-drag while the clip box moves; the release commits the delta", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1")] },
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool={null} />)
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const boxBefore = getRect("vector-clip-vf1")!
        const dBefore = getPathBounds("vector-path-m1")!
        const body = getRect("node-title-vf1")!
        const cx = body.x + body.width / 2, cy = body.y + body.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 40 },
            { type: "move", x: cx + 80, y: cy + 50 },
        ])
        // Liveness: the box moved (the drag is real)...
        const boxDuring = getRect("vector-clip-vf1")!
        expect(boxDuring.x > boxBefore.x + 1).toBe(true)
        // ...while the member's own geometry (frame-local d) did not change:
        // nothing re-tessellated for the move.
        const dDuring = getPathBounds("vector-path-m1")!
        expect(dDuring.x).toBe(dBefore.x)
        expect(dDuring.y).toBe(dBefore.y)
        pointerSequence([{ type: "up", x: cx + 80, y: cy + 50 }])
        const move = lastMoveSelection(log)
        expect(move?.pathIds ?? []).toContain("m1")
        expect(move!.dx > 0 && move!.dy > 0).toBe(true)
        // After release the member lives at its new world position.
        const dAfter = getPathBounds("vector-path-m1")!
        expect(dAfter.x).toBe(dBefore.x) // still frame-local: the frame moved, the local offset is the same
    })

    test("non-clipping frame: members render in a per-frame wrapper that carries the drag transform", () => {
        const graph: Graph = {
            nodes: [{ ...frame("vf1", 100, 100, 300, 300), params: { width: 300, height: 300, clipContents: false } }],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1"), path("w1", 700, 700)] },
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={() => {}} activeDesignTool={null} />)
        flushAll()
        expect(elementExists("vector-flat-vf1")).toBe(true)
        expect(elementExists("vector-clip-vf1")).toBe(false)
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        const dBefore = getPathBounds("vector-path-m1")!
        const body = getRect("node-title-vf1")!
        const cx = body.x + body.width / 2, cy = body.y + body.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy + 40 },
        ])
        // World-space d unchanged mid-drag: the wrapper's transform moves it
        // (getStyle does not expose transforms, so the mechanism pin is the
        // stable d plus the wrapper's presence; the release check below is
        // what proves the delta landed).
        const dDuring = getPathBounds("vector-path-m1")!
        expect(dDuring.x).toBe(dBefore.x)
        expect(elementExists("vector-flat-vf1")).toBe(true)
        pointerSequence([{ type: "up", x: cx + 60, y: cy + 40 }])
        // Released: the member's world d moved by the delta.
        const dAfter = getPathBounds("vector-path-m1")!
        expect(dAfter.x > dBefore.x + 1).toBe(true)
    })
})

// Masks travel with the frame (#637 P6a; field 2026-09-12)
//
// "when I move adrock (the Frame node), the dark/grey oval shadow on the feet
// of the character doesn't move with the Frame. Everything else does."
//
// A mask's anchors are WORLD space, like a path's, and the board rebases them
// against the frame's CURRENT rect to build the coverage. So a frame move that
// leaves the anchors alone slides the mask by -delta inside the frame: the
// masked art stays pinned to the spot the frame just left. A group is not a
// selectable member, so nothing else was ever going to carry it.

const OVAL = [
    { x: 150, y: 150, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    { x: 250, y: 150, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    { x: 250, y: 220, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
    { x: 150, y: 220, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
]

describe("vectorFrame move - a frame carries its groups' MASKS", () => {
    test("the reducer translates mask anchors with the node", () => {
        const initial: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: {
                strokes: [],
                paths: [path("m1", 150, 150, "vf1")],
                groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Shadow", masks: [{ id: "mk1", mode: "add", closed: true, anchors: OVAL }] }],
            },
        }
        mountTestHarness(<ReducerHarness initial={initial} />)
        harness!.dispatch({ type: "moveSelection", nodeIds: ["vf1"], strokeIds: [], pathIds: ["m1"], groupIds: ["g1"], dx: 10, dy: 20, interim: false })
        flushAll()
        const g = harness!.graph.annotations?.groups?.find(x => x.id === "g1")!
        expect(g.masks![0].anchors[0].x).toBe(160)
        expect(g.masks![0].anchors[0].y).toBe(170)
        // The member moved by the same delta: mask and art stay registered.
        const m1 = harness!.graph.annotations?.paths?.find(p => p.id === "m1")!
        expect(m1.anchors[0].x).toBe(160)
        expect(m1.anchors[0].y).toBe(170)
    })

    test("dragging the frame emits the masked group ids", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: {
                strokes: [],
                paths: [path("m1", 200, 200, "vf1")],
                groups: [
                    { id: "g1", frameId: "vf1", order: 0, name: "Shadow", masks: [{ id: "mk1", mode: "add", closed: true, anchors: OVAL }] },
                    { id: "g2", frameId: "vf1", order: 1, name: "Plain" },
                ],
            },
        }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool={null} />,
        )
        flushAll()
        expect(selectNode("vf1")).toBe(true)
        expect(dragFrameByLabel("vf1", 40, 30)).toBe(true)
        const move = lastMoveSelection(log)
        expect(move?.groupIds ?? []).toContain("g1")
        // A group with no mask has no world geometry to carry.
        expect(move?.groupIds ?? []).not.toContain("g2")
    })
})
