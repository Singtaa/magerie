// A Frame member selection is the members scope (hotkeys Phase 2 slice E):
// its keys rank above every node and board key on the same chord. A stub
// board key on each chord stands for them here.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p1 and p2 loose; p3 alone in g1.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, elementExists } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { scopesForTests } from "../src/keybindings/testing"
import { useShortcut } from "../src/keybindings"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath, VectorGroup } from "../src/graph-model"

const SHIFT = magerie.Modifier.Shift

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
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(parentId ? { parentId } : {}),
    }
}

const G1: VectorGroup = { id: "g1", frameId: "vf1", order: 2 }
const PATHS = [
    rect("p1", 130, 140, 60, 60, 0),
    rect("p2", 230, 140, 40, 40, 1),
    rect("p3", 330, 140, 40, 40, 0, "g1"),
]

const nodeCalls: string[] = []

/** Keys of a lower scope on the members' chords: the board's. */
function NodeKeys() {
    const opts = { scope: "board" as const }
    useShortcut("Delete", () => { nodeCalls.push("Delete") }, opts)
    useShortcut("Enter", () => { nodeCalls.push("Enter") }, opts)
    return null
}

function Board({ host }: { host: { current: Graph } }) {
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: PATHS, groups: [G1] } }
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            renderAround={ng => <>{ng}<NodeKeys /></>}
        />
    )
}

function mount(): { current: Graph } {
    nodeCalls.length = 0
    const host: { current: Graph } = { current: { nodes: [], connections: [] } }
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board host={host} />)
    flushAll()
    advanceFrames(2)
    hideFrameContents()
    return host
}

function tap(x: number, y: number, modifiers = 0) {
    clickAt(x, y, modifiers ? { modifiers } : undefined)
    advanceFrames(1)
}

function key(k: string) {
    magerie.injectKey(k, k)
    flushAll()
    advanceFrames(1)
}

const pathIds = (h: { current: Graph }) => h.current.annotations!.paths!.map(p => p.id)

describe("a member selection is the members scope", () => {
    test("selecting a member pushes it; clicking the empty board pops it", () => {
        mount()
        expect(scopesForTests()).not.toContain("members")
        tap(160, 170)
        expect(scopesForTests()).toContain("members")
        // Right of the inspector the pick put right of the Frame.
        tap(1000, 700)
        expect(scopesForTests()).not.toContain("members")
    })

    test("Delete on two selected paths removes them, over a node's Delete", () => {
        const host = mount()
        tap(160, 170)
        tap(250, 160, SHIFT)
        key("Delete")
        expect(pathIds(host)).toEqual(["p3"])
        expect(nodeCalls).toEqual([])
    })

    test("Enter on a selected group steps in, over a node's Enter", () => {
        mount()
        tap(350, 160)
        key("Enter")
        expect(nodeCalls).toEqual([])
        // Stepped in: p3 alone, so its points open on the next Enter.
        key("Enter")
        expect(elementExists("vector-anchor-0")).toBe(true)
    })

    test("Enter on a selected path opens its points, over a node's Enter", () => {
        mount()
        tap(160, 170)
        expect(elementExists("vector-anchor-0")).toBe(false)
        key("Enter")
        expect(elementExists("vector-anchor-0")).toBe(true)
        expect(nodeCalls).toEqual([])
    })
})
