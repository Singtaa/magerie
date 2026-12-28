// An Alt box from a Frame's empty area leaves no press behind. The box takes
// the pointer, so the body never sees that press's up; a later drag by the
// name label must still end at its release (the node drag captures on the
// body), and the Frame must not move on a move after it, nor jump on the
// next body press. A group's box follows the Frame's move.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p2, p3 in g1. (450, 350) is empty.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, getText, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath, VectorGroup } from "../src/graph-model"

const ALT = magerie.Modifier.Alt

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const PATHS = [rect("p2", 230, 140, 40, 40, 0, "g1"), rect("p3", 290, 140, 40, 40, 1, "g1")]
const GROUPS: VectorGroup[] = [{ id: "g1", frameId: "vf1", order: 0 }]

interface Host { graph: Graph }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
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

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] } } }
    magerie.setWindowSize(1200, 900)
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: PATHS, groups: GROUPS } }
    mountTestHarness(<RoundTrip initial={initial} host={host} />)
    flushAll()
    advanceFrames(2)
    return host
}

/** Down, 4 moves, up; each step flushed. */
function drag(x1: number, y1: number, x2: number, y2: number, modifiers?: number) {
    pointerSequence([{ type: "down", x: x1, y: y1, modifiers }])
    for (let i = 1; i <= 4; i++) pointerSequence([{ type: "move", x: x1 + ((x2 - x1) * i) / 4, y: y1 + ((y2 - y1) * i) / 4, modifiers }])
    pointerSequence([{ type: "up", x: x2, y: y2, modifiers }])
    advanceFrames(1)
}

const framePos = (h: { current: Host }) => {
    const n = h.current.graph.nodes.find(q => q.id === "vf1")!
    return { x: n.x, y: n.y }
}

/** Drawn left edge of a path, its group's rest translate included. */
function left(h: { current: Host }, id: string): number {
    const a = h.current.graph.annotations!
    const p = a.paths!.find(q => q.id === id)!
    return Math.min(...p.anchors.map(q => q.x)) + (a.groups?.find(g => g.id === p.parentId)?.transform?.translate.x ?? 0)
}

/** An Alt box from the empty area, then the Frame by its label by (30, 20). */
function altBoxThenLabelDrag(host: { current: Host }): void {
    drag(450, 350, 480, 380, ALT)
    // Liveness: the box was a box, not a Frame move.
    expect(framePos(host), "after the Alt box").toEqual({ x: 100, y: 100 })
    const t = getRect("node-title-vf1")
    const x = t.x + t.width / 2
    const y = t.y + t.height / 2
    drag(x, y, x + 30, y + 20)
    // The claim starts here: the move commits at the drag end, so a drag
    // that never ends leaves the Frame where it was in the graph.
    expect(framePos(host), "the label drag committed").toEqual({ x: 130, y: 120 })
}

describe("a Frame after an Alt box from its empty area", () => {
    test("a label drag ends at its release; a later move does not move the Frame", () => {
        const host = mount()
        altBoxThenLabelDrag(host)
        expect(getText("debug-drag-state")).toBe("idle")
        pointerSequence([{ type: "move", x: 460, y: 360 }, { type: "move", x: 480, y: 390 }])
        advanceFrames(1)
        expect(framePos(host), "after a move with no press").toEqual({ x: 130, y: 120 })
    })

    test("the next plain body drag moves the Frame by its own delta", () => {
        const host = mount()
        altBoxThenLabelDrag(host)
        drag(460, 360, 500, 390)
        expect(framePos(host)).toEqual({ x: 170, y: 150 })
        expect(getText("debug-drag-state")).toBe("idle")
    })

    test("a group dragged after it: its box is where the group is drawn", () => {
        const host = mount()
        altBoxThenLabelDrag(host)
        // p2 is at (260..300, 160..200) now; drag it (its group) by (40, 20).
        drag(280, 180, 320, 200)
        expect(left(host, "p2"), "the group moved").toBe(300)
        const tl = getRect("lasso-transform-handle-corner-tl")
        const br = getRect("lasso-transform-handle-corner-br")
        // g1 is drawn at (300..400, 180..220).
        expect([Math.round(tl.x + tl.width / 2), Math.round(tl.y + tl.height / 2)]).toEqual([300, 180])
        expect([Math.round(br.x + br.width / 2), Math.round(br.y + br.height / 2)]).toEqual([400, 220])
    })
})
