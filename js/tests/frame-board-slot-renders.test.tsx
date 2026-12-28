// A Frame member edit renders the Frame and no other node (#926 A10 4c-1).
// A slot is memoised on (node, facts, ctx): a slotCtx that changes identity
// renders every node on the board again, the two bystanders beside the Frame
// too. Each step asserts the edit happened and the Frame's body rendered (a
// member pick reaches it from the member store, not through its slot's facts,
// step 6b-2), so the bystanders' zero is not a dead board. NodeGraph's own renders per step
// are measured beside them: a select and a clear change only the member
// selection, which renders NodeGraph no more since the late Frame hooks run
// below it (step 6b, docs/frame-member-store-design.md); a nudge and a drag
// change the graph, which does, and hold at most where they were.
// DesignToolOverlays renders none of these: the Frame's layers in it read the
// member store and render on their own (step 6), and the member box shown on
// the select and gone on the clear proves they did.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; bystanders right of it.
import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, elementExists } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, getNodeGraphRenderCount } from "../src/node-graph"
import { _getSlotRenderCountsForTests, _getDesignToolOverlaysRenderCountForTests, _getFrameBodyRenderCountsForTests, _getFrameHostRenderCountForTests } from "../src/node-graph/testing"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { FrameImageElement, Graph, GraphNode, TextObject, VectorPath } from "../src/graph-model"

function frame(id = "vf1", x = 100): GraphNode {
    return {
        id, type: "vectorFrame", x, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        // Snapping off: the moves land exactly.
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function bystander(id: string, y: number): GraphNode {
    return {
        id, type: "noise", x: 640, y, width: 160, height: 80, label: id,
        inputs: [], outputs: [{ id: `${id}-out`, name: "Output", type: "image" }],
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, frameId = "vf1"): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId, order: 0,
    }
}

interface Host { graph: Graph; act: (a: NodeGraphAction) => void }

function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host | null } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current = { graph, act: handleAction }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: [rect("p1", 130, 140, 60, 60)], groups: [] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame(), bystander("by1", 120), bystander("by2", 260)], connections: [], annotations }} host={host} />)
    flushAll()
    hideFrameContents()
    return host
}

const renders = (id: string) => _getSlotRenderCountsForTests().get(id) ?? 0
const bodyRenders = (id: string) => _getFrameBodyRenderCountsForTests().get(id) ?? 0
const left = (host: { current: Host | null }) => Math.min(...host.current!.graph.annotations!.paths![0].anchors.map(q => q.x))

const boxUp = () => elementExists("lasso-transform-bbox")

/** One step: the Frame's body renders, the two bystanders' slots do not.
 *  Returns NodeGraph's renders in the step and DesignToolOverlays'. */
function measure(act: () => void): { board: number; overlays: number } {
    const b0 = renders("by1") + renders("by2"), f0 = bodyRenders("vf1"), g0 = getNodeGraphRenderCount()
    const o0 = _getDesignToolOverlaysRenderCountForTests()
    act()
    flushAll()
    expect(bodyRenders("vf1") - f0).toBeGreaterThan(0)
    expect(renders("by1") + renders("by2") - b0).toBe(0)
    return { board: getNodeGraphRenderCount() - g0, overlays: _getDesignToolOverlaysRenderCountForTests() - o0 }
}

describe("frame member edits: the Frame renders, no other node", () => {
    test("select, nudge, drag and clear a member", () => {
        const host = mount()
        expect(renders("by1")).toBeGreaterThan(0)
        expect(bodyRenders("vf1")).toBeGreaterThan(0)
        expect(_getDesignToolOverlaysRenderCountForTests()).toBeGreaterThan(0)
        expect(boxUp()).toBe(false)

        const steps: Record<string, { board: number; overlays: number }> = {}
        steps.select = measure(() => pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }]))
        expect(boxUp()).toBe(true)
        const x0 = left(host)

        steps.nudge = measure(() => magerie.injectKey("ArrowRight", "ArrowRight"))
        expect(left(host)).toBe(x0 + 1)

        steps.drag = measure(() => {
            pointerSequence([{ type: "down", x: 161, y: 170 }])
            for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: 161 + 5 * i, y: 170 }])
            pointerSequence([{ type: "up", x: 181, y: 170 }])
        })
        expect(left(host)).toBe(x0 + 21)

        steps.clear = measure(() => pointerSequence([{ type: "down", x: 600, y: 700 }, { type: "up", x: 600, y: 700 }]))
        expect(boxUp()).toBe(false)
        // Cleared: a nudge moves nothing now.
        magerie.injectKey("ArrowRight", "ArrowRight")
        flushAll()
        expect(left(host)).toBe(x0 + 21)
        expect({ select: steps.select.board, clear: steps.clear.board }).toEqual({ select: 0, clear: 0 })
        // At most what each cost before the member store (main bf3b391a0).
        expect(steps.nudge.board).toBeLessThanOrEqual(3)
        expect(steps.drag.board).toBeLessThanOrEqual(6)
        // Each is a Frame-only change: the overlays' core layers have nothing to draw.
        const overlays = Object.fromEntries(Object.entries(steps).map(([step, n]) => [step, n.overlays]))
        expect(overlays).toEqual({ select: 0, nudge: 0, drag: 0, clear: 0 })
    })
})

// A member edit in one Frame renders that Frame's body and not another
// Frame's (#926 A10 step 7-3b): each body reads its own members from the
// member store. Before it, the slot facts carried the board's whole image and
// text lists and the membership version to every Frame. Two Frames side by
// side, each kind of member in vf1; edits go through the graph, as an
// agent's do.
describe("a member edit in one Frame renders no other Frame's body", () => {
    function mountTwo(): { current: Host | null } {
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        const image: FrameImageElement = { id: "im1", frameId: "vf1", x: 300, y: 140, width: 60, height: 40, source: { kind: "asset", assetRef: "assets/none.png" } }
        const text: TextObject = { id: "tx1", frameId: "vf1", x: 140, y: 300, text: "hi", fontFamily: "Inter", fontSize: 24, color: "#000000" }
        const annotations = { strokes: [], paths: [rect("p1", 130, 140, 60, 60), rect("p2", 560, 140, 60, 60, "vf2")], groups: [], images: [image], texts: [text] }
        mountTestHarness(<RoundTrip initial={{ nodes: [frame("vf1", 100), frame("vf2", 520)], connections: [], annotations }} host={host} />)
        flushAll()
        hideFrameContents()
        return host
    }

    test("a path, an image and a text edit in vf1 each render vf1's body and not vf2's", () => {
        const host = mountTwo()
        expect(bodyRenders("vf2")).toBeGreaterThan(0)
        const p1 = host.current!.graph.annotations!.paths!.find(p => p.id === "p1")!
        const edits: Record<string, NodeGraphAction> = {
            path: { type: "updateVectorPath", pathId: "p1", anchors: p1.anchors.map(q => ({ ...q, x: q.x + 5 })) },
            image: { type: "updateFrameImage", elementId: "im1", x: 310, y: 140, width: 60, height: 40 },
            text: { type: "updateTextObject", textId: "tx1", x: 150 },
        }
        const vf2: Record<string, number> = {}
        for (const [kind, action] of Object.entries(edits)) {
            const own0 = bodyRenders("vf1"), other0 = bodyRenders("vf2")
            host.current!.act(action)
            flushAll()
            // Liveness: the edit landed and vf1's body drew it.
            expect(bodyRenders("vf1") - own0).toBeGreaterThan(0)
            vf2[kind] = bodyRenders("vf2") - other0
        }
        const g = host.current!.graph.annotations!
        expect([g.paths!.find(p => p.id === "p1")!.anchors[0].x, g.images![0].x, g.texts![0].x]).toEqual([135, 310, 150])
        expect(vf2).toEqual({ path: 0, image: 0, text: 0 })
    })
})

// A member gesture renders the Frame host, not NodeGraph (#926 A10 step 7 B):
// the member lists' subscriptions and the membership version live below
// NodeGraph, and each Frame body subscribes to its own stamp. A drag's moves
// render NodeGraph 0 times; a committed edit renders it once, for the graph
// it hands back (useGraphActions makes a new graph, NodeGraph's prop). The
// edited Frame's body renders on each committed step, the other Frame's never.
// Measured before (7-4c): nudge 3, each move 1, the drop 2, an agent edit 2;
// the floor with the subscriptions and the version off: 1, 0, 1, 1.
describe("a member gesture renders NodeGraph only for the graph it hands back", () => {
    test("nudge, drag and an agent's edit: NodeGraph 1, 0 per move, 1, 1", () => {
        const host: { current: Host | null } = { current: null }
        magerie.setWindowSize(1100, 900)
        const annotations = { strokes: [], paths: [rect("p1", 130, 140, 60, 60), rect("p2", 560, 140, 60, 60, "vf2")], groups: [] }
        mountTestHarness(<RoundTrip initial={{ nodes: [frame("vf1", 100), frame("vf2", 520)], connections: [], annotations }} host={host} />)
        flushAll()
        hideFrameContents()
        expect(bodyRenders("vf2")).toBeGreaterThan(0)
        pointerSequence([{ type: "down", x: 160, y: 170 }, { type: "up", x: 160, y: 170 }])
        flushAll()
        expect(boxUp()).toBe(true)
        const x0 = left(host)
        const board: Record<string, number> = {}, frameHost: Record<string, number> = {}, own: Record<string, number> = {}, other: Record<string, number> = {}
        const step = (name: string, act: () => void) => {
            const g0 = getNodeGraphRenderCount(), h0 = _getFrameHostRenderCountForTests(), f0 = bodyRenders("vf1"), o0 = bodyRenders("vf2")
            act()
            flushAll()
            board[name] = getNodeGraphRenderCount() - g0
            frameHost[name] = _getFrameHostRenderCountForTests() - h0
            own[name] = bodyRenders("vf1") - f0
            other[name] = bodyRenders("vf2") - o0
        }
        step("nudge", () => magerie.injectKey("ArrowRight", "ArrowRight"))
        expect(left(host)).toBe(x0 + 1)
        step("down", () => pointerSequence([{ type: "down", x: 161, y: 170 }]))
        for (let i = 1; i <= 4; i++) step(`move${i}`, () => pointerSequence([{ type: "move", x: 161 + 5 * i, y: 170 }]))
        step("drop", () => pointerSequence([{ type: "up", x: 181, y: 170 }]))
        expect(left(host)).toBe(x0 + 21)
        const p1 = host.current!.graph.annotations!.paths!.find(p => p.id === "p1")!
        step("agent", () => host.current!.act({ type: "updateVectorPath", pathId: "p1", anchors: p1.anchors.map(q => ({ ...q, x: q.x + 5 })) }))
        expect(left(host)).toBe(x0 + 26)
        expect(board).toEqual({ nudge: 1, down: 0, move1: 0, move2: 0, move3: 0, move4: 0, drop: 1, agent: 1 })
        // The renders move to the Frame host, none added: it renders each live
        // move (the preview) and each commit once, but the nudge (its local
        // write, then the graph); before, it rendered with NodeGraph (3, 1, 2, 2).
        expect(frameHost).toEqual({ nudge: 2, down: 0, move1: 1, move2: 1, move3: 1, move4: 1, drop: 1, agent: 1 })
        // Liveness for the zeros: the edited Frame's body drew each committed edit.
        expect([own.nudge, own.drop, own.agent].every(n => n > 0)).toBe(true)
        expect(Object.values(other).every(n => n === 0)).toBe(true)
    })
})
