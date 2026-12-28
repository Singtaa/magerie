// Inside a Frame, dragging an empty area still moves the node itself: a plain
// drag there moves the Frame; Alt+drag there draws a selection box; a click
// there selects the Frame; the name label moves it too; Alt+drag on a shape
// still copies it.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300. p1 loose; p2, p3 in g1; p4 in g2. (450, 350) is empty.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, pointerSequence, pressKey, elementExists, expectElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, GraphCommandBridge, Graph, GraphNode } from "../src/node-graph"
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

const PATHS = [
    rect("p1", 130, 140, 60, 60, 0),
    rect("p2", 230, 140, 40, 40, 0, "g1"),
    rect("p3", 290, 140, 40, 40, 1, "g1"),
    rect("p4", 230, 260, 40, 40, 0, "g2"),
]
const GROUPS: VectorGroup[] = [{ id: "g1", frameId: "vf1", order: 1 }, { id: "g2", frameId: "vf1", order: 2 }]

interface Host { graph: Graph; bridge: GraphCommandBridge | null }
function RoundTrip({ initial, host }: { initial: Graph; host: { current: Host } }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.current.graph = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            onBridgeReady={b => { host.current.bridge = b }}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount(): { current: Host } {
    const host: { current: Host } = { current: { graph: { nodes: [], connections: [] }, bridge: null } }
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

const tap = (x: number, y: number) => {
    pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
    advanceFrames(1)
}

const framePos = (h: { current: Host }) => {
    const n = h.current.graph.nodes.find(q => q.id === "vf1")!
    return { x: n.x, y: n.y }
}

/** Drawn left edges: a group nudges by its rest translate. */
function lefts(h: { current: Host }): Record<string, number> {
    const a = h.current.graph.annotations!
    const out: Record<string, number> = {}
    for (const p of a.paths ?? []) out[p.id] = Math.min(...p.anchors.map(q => q.x)) + (a.groups?.find(g => g.id === p.parentId)?.transform?.translate.x ?? 0)
    return out
}

/** The paths an arrow press moves; arrowed back after. */
function nudged(h: { current: Host }): string[] {
    const before = lefts(h)
    pressKey("ArrowRight", "ArrowRight")
    advanceFrames(1)
    const after = lefts(h)
    pressKey("ArrowLeft", "ArrowLeft")
    advanceFrames(1)
    return Object.keys(after).filter(id => after[id] !== before[id]).sort()
}

describe("frame body: a plain drag on an empty area moves the Frame", () => {
    test("the Frame and its members travel together", () => {
        const host = mount()
        drag(450, 350, 490, 380)
        expect({ frame: framePos(host), p1: lefts(host).p1 }).toEqual({ frame: { x: 140, y: 130 }, p1: 170 })
    })

    test("the name label moves it too", () => {
        const host = mount()
        const t = getRect("node-title-vf1")
        const x = t.x + t.width / 2
        const y = t.y + t.height / 2
        drag(x, y, x + 40, y + 30)
        expect(framePos(host)).toEqual({ x: 140, y: 130 })
    })

    test("a click on an empty area selects the Frame", () => {
        const host = mount()
        tap(450, 350)
        expect({ frame: framePos(host), nodes: host.current.bridge!.getSelectedNodeIds() }).toEqual({ frame: { x: 100, y: 100 }, nodes: ["vf1"] })
    })
})

describe("frame body: Alt+drag on an empty area is a selection box", () => {
    test("it picks the members it touches; the Frame stays and is not selected", () => {
        const host = mount()
        // Over p3 (so g1) only.
        drag(450, 130, 300, 170, ALT)
        expect({ frame: framePos(host), nodes: host.current.bridge!.getSelectedNodeIds(), nudged: nudged(host) })
            .toEqual({ frame: { x: 100, y: 100 }, nodes: [], nudged: ["p2", "p3"] })
    })

    test("an empty box clears the selection; the Frame stays", () => {
        const host = mount()
        tap(160, 170)
        expect(nudged(host)).toEqual(["p1"])
        drag(450, 350, 420, 320, ALT)
        expect({ frame: framePos(host), nodes: host.current.bridge!.getSelectedNodeIds(), nudged: nudged(host) })
            .toEqual({ frame: { x: 100, y: 100 }, nodes: [], nudged: [] })
    })

    test("Alt measure stays down while the box is live", () => {
        const host = mount()
        tap(160, 170)
        // Liveness: Alt over the empty area measures p1 to the Frame's edges.
        pointerSequence([{ type: "move", x: 450, y: 350, modifiers: ALT, buttons: 0 }])
        expectElement("frame-measure").toBeVisible()
        pointerSequence([{ type: "down", x: 450, y: 350, modifiers: ALT }])
        for (const [x, y] of [[420, 300], [380, 250], [300, 170]]) {
            pointerSequence([{ type: "move", x, y, modifiers: ALT }])
            expect(elementExists("frame-measure"), `measure at (${x}, ${y})`).toBe(false)
        }
        pointerSequence([{ type: "up", x: 300, y: 170, modifiers: ALT }])
        advanceFrames(1)
        expect({ frame: framePos(host), nudged: nudged(host) }).toEqual({ frame: { x: 100, y: 100 }, nudged: ["p2", "p3"] })
    })
})

describe("frame body: Alt+drag on a shape still copies the shape", () => {
    test("a copy stays where it was; the Frame stays", () => {
        const host = mount()
        drag(160, 170, 200, 170, ALT)
        const at = Object.values(lefts(host)).filter(x => x === 130 || x === 170).sort()
        expect({ frame: framePos(host), paths: host.current.graph.annotations!.paths!.length, at }).toEqual({ frame: { x: 100, y: 100 }, paths: 5, at: [130, 170] })
    })
})
