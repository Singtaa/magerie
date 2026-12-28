// One committed param change renders that node, not the board (#960).
//
// Through the app's own wiring: GraphContentArea's history (useGraphActions)
// applies the change and hands the board the new graph. That handed every
// committed edit to the whole NodeGraph body, 7-12 ms a render on Windows
// (#950) and more on a large board, for a change only one node shows. Each
// step asserts the change landed where a person sees it (the slider's value,
// the node's slot rendered) before it counts what else rendered, so a zero is
// never a dead board. A structural change still renders the board: the
// liveness of the count itself.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, beforeEach, afterEach, getText, getPathBounds } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import { _getSlotRenderCountsForTests } from "../src/node-graph/testing"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import "../src/nodes"

function board(): Graph {
    const noise = createGraphNode({ type: "noise", id: "pc-noise", x: 40, y: 60 })
    const blur = createGraphNode({ type: "blur", id: "pc-blur", x: 340, y: 60 })
    const invert = createGraphNode({ type: "invert", id: "pc-invert", x: 640, y: 60 })
    const noise2 = createGraphNode({ type: "noise", id: "pc-noise2", x: 40, y: 420 })
    const blur2 = createGraphNode({ type: "blur", id: "pc-blur2", x: 340, y: 420 })
    const wire = (id: string, a: typeof noise, b: typeof noise) => ({
        id, fromNodeId: a.id, fromPortId: a.outputs[0].id, toNodeId: b.id, toPortId: b.inputs.find(p => p.type === "image")!.id,
    })
    return {
        nodes: [noise, blur, invert, noise2, blur2],
        connections: [wire("pc-w1", noise, blur), wire("pc-w2", blur, invert), wire("pc-w3", noise2, blur2)],
    }
}

const slotRenders = () => new Map(_getSlotRenderCountsForTests())
function rendersSince(before: ReadonlyMap<string, number>): Record<string, number> {
    const out: Record<string, number> = {}
    for (const [id, n] of _getSlotRenderCountsForTests()) {
        const d = n - (before.get(id) ?? 0)
        if (d > 0) out[id] = d
    }
    return out
}
const radius = (id: string) => getText(`driven-value-${id}-radius`)

interface Board {
    dispatch: (a: NodeGraphAction) => void
    undo: () => void
    redo: () => void
    applied: { current: Graph | null }
}

function mount(): Board {
    magerie.setWindowSize(1280, 800)
    const dispatchRef: React.MutableRefObject<((a: NodeGraphAction) => void) | null> = { current: null }
    const undoRef: React.MutableRefObject<(() => void) | null> = { current: null }
    const redoRef: React.MutableRefObject<(() => void) | null> = { current: null }
    const applied: { current: Graph | null } = { current: null }
    mountTestHarness(<GraphContentAreaBoard graph={board()} activeTool="pointer" dispatchRef={dispatchRef} undoRef={undoRef} redoRef={redoRef} appliedRef={applied} />)
    advanceFrames(2)
    flushAll()
    return {
        dispatch: (a) => { dispatchRef.current!(a); flushAll() },
        undo: () => { undoRef.current!(); flushAll() },
        redo: () => { redoRef.current!(); flushAll() },
        applied,
    }
}

const commit = (nodeId: string, paramKey: string, value: unknown): NodeGraphAction => ({ type: "paramChange", nodeId, paramKey, value, interim: false })

describe("a committed param change renders its node, not the board (#960)", () => {
    beforeEach(releaseBoard)
    afterEach(releaseBoard)

    test("one param commit renders that node's slot and no other, and not NodeGraph", () => {
        const b = mount()
        const shown = radius("pc-blur")
        expect(shown).not.toBe("")
        const boardBefore = getNodeGraphRenderCount()
        const slotsBefore = slotRenders()
        b.dispatch(commit("pc-blur", "radius", 37))
        // Liveness: the history applied it, the slider shows it, its slot rendered.
        expect((b.applied.current?.nodes.find(n => n.id === "pc-blur")?.params as { radius?: number }).radius).toBe(37)
        expect(radius("pc-blur")).toContain("37")
        const slots = rendersSince(slotsBefore)
        const board = getNodeGraphRenderCount() - boardBefore
        console.log(`[#960] param commit: NodeGraph renders ${board}, slots ${JSON.stringify(slots)}`)
        expect(slots["pc-blur"] ?? 0).toBeGreaterThan(0)
        expect(Object.keys(slots)).toEqual(["pc-blur"])
        expect(board).toBe(0)
    })

    test("undo and redo of a param commit render that node alone, and the slider follows", () => {
        const b = mount()
        const original = radius("pc-blur")
        b.dispatch(commit("pc-blur", "radius", 41))
        expect(radius("pc-blur")).toContain("41")
        const boardBefore = getNodeGraphRenderCount()
        const slotsBefore = slotRenders()
        b.undo()
        expect(radius("pc-blur")).toBe(original)
        b.redo()
        expect(radius("pc-blur")).toContain("41")
        const slots = rendersSince(slotsBefore)
        console.log(`[#960] undo + redo: NodeGraph renders ${getNodeGraphRenderCount() - boardBefore}, slots ${JSON.stringify(slots)}`)
        expect(Object.keys(slots)).toEqual(["pc-blur"])
        expect(getNodeGraphRenderCount() - boardBefore).toBe(0)
    })

    test("the board's own edits after a param commit start from the committed params", () => {
        // The board's handlers read the graph it holds: a commit that skipped
        // the board must still reach them, or the next edit on the node would
        // write the old value back.
        const b = mount()
        b.dispatch(commit("pc-blur", "radius", 23))
        b.dispatch(commit("pc-blur", "quality", "high"))
        const params = b.applied.current?.nodes.find(n => n.id === "pc-blur")?.params as { radius?: number; quality?: string }
        expect(params.quality).toBe("high")
        expect(params.radius).toBe(23)
        expect(radius("pc-blur")).toContain("23")
    })

    test("a structural change still renders the board (the count's liveness)", () => {
        const b = mount()
        const before = getNodeGraphRenderCount()
        const wireBefore = getPathBounds("connection-pc-w3")
        expect(wireBefore).not.toBe(null)
        b.dispatch({ type: "moveNodes", nodeIds: ["pc-blur2"], dx: 20, dy: 80, interim: false })
        expect(b.applied.current?.nodes.find(n => n.id === "pc-blur2")?.y).toBe(500)
        expect(getNodeGraphRenderCount() - before).toBeGreaterThan(0)
        // The wire into the moved node follows it.
        expect(getPathBounds("connection-pc-w3")!.height).not.toBe(wireBefore!.height)
    })
})
