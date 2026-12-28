// A held Space pans the board wherever the drag starts, as its grab cursor
// promises: on a node's body, a port, a Frame's title pill or a Frame member
// as on empty board, and nothing under the press moves. The board takes the
// press in its capture phase (onPointerDownCapture), before anything below
// it. A middle-button drag is taken there too, except over an element with
// its own (a Video Timeline's lanes pan its time, video-timeline-ui.test.tsx
// #418; middlePanOwners.ts, pointer-buttons.test.tsx). Space comes the OS's way
// (docs/testing-api.md, "The OS Key Path").

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, pointerSequence, getRect, getText, settle } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState, NodeGraphWithProviders } from "./node-graph-utils"
import { ContextMenuProvider } from "../src/components"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorAnchor, VectorPath } from "../src/graph-model"

const MUST = { mustRun: "the OS key path: a broken sender must fail, not skip" }

const A = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const RED = { fill: "#ff0000", stroke: "none", strokeWidth: 0 }

/** A blur node b at (320, 100), and Frame vf at (100, 500) holding a filled
 *  100x40 bar m1 at (150, 550). */
function board(): Graph {
    const frame: GraphNode = {
        id: "vf", type: "vectorFrame", x: 100, y: 500, width: 400, height: 200, label: "Frame",
        inputs: [], outputs: [{ id: "vf-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 200, clipContents: false },
    }
    const bar: VectorPath = { id: "m1", anchors: [A(150, 550), A(250, 550), A(250, 590), A(150, 590)], closed: true, style: RED, frameId: "vf" }
    return { nodes: [createGraphNode({ type: "blur", id: "b", x: 320, y: 100 }), frame], connections: [], annotations: { strokes: [], paths: [bar], groups: [] } }
}

interface Host { graph: Graph }
function Board({ host }: { host: { current: Host | null } }) {
    const { graph, handleAction, actionLog } = useGraphActions(board())
    host.current = { graph }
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

function mount() {
    const host: { current: Host | null } = { current: null }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Board host={host} />)
    advanceFrames(2)
    magerie.setFocusByTestId("node-graph")
    flushAll()
    return host
}

function space(type: "down" | "up") {
    expect(magerie._sendOSKeyForTests("Space", 0, type)).toBe(true)
    flushAll()
}

const centre = (testId: string) => {
    const r = getRect(testId)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** What the drag did: how far the view moved, where b and vf are, the bar's
 *  first anchor, and how many wires there are. */
function after(host: { current: Host | null }, before: { x: number; y: number }) {
    const g = host.current!.graph
    const v = getNodeGraphDebugState().viewport
    const at = (id: string) => { const n = g.nodes.find(n => n.id === id)!; return { x: n.x, y: n.y } }
    return { pan: { x: v.x - before.x, y: v.y - before.y }, b: at("b"), vf: at("vf"), m1: g.annotations!.paths![0].anchors[0], wires: g.connections.length }
}

const UNMOVED = { b: { x: 320, y: 100 }, vf: { x: 100, y: 500 }, m1: A(150, 550), wires: 0 }

/** Space held, a left drag of (150, 100) from `from`. */
function spaceDrag(host: { current: Host | null }, from: { x: number; y: number }) {
    const before = getNodeGraphDebugState().viewport
    space("down")
    pointerSequence([
        { type: "down", x: from.x, y: from.y },
        { type: "move", x: from.x + 70, y: from.y + 50 },
        { type: "move", x: from.x + 150, y: from.y + 100 },
        { type: "up", x: from.x + 150, y: from.y + 100 },
    ])
    space("up")
    return after(host, before)
}

describe("Space+drag pans wherever it starts", () => {
    test("on empty board (control)", MUST, () => {
        const host = mount()
        expect(spaceDrag(host, { x: 700, y: 300 })).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("on a node's body: the view pans, the node stays", MUST, () => {
        const host = mount()
        expect(spaceDrag(host, centre("node-b"))).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("on a port: the view pans, no wire starts", MUST, () => {
        const host = mount()
        expect(spaceDrag(host, centre("port-b-b-out-image"))).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("on a Frame's title pill: the view pans, the Frame stays", MUST, () => {
        const host = mount()
        expect(spaceDrag(host, centre("node-title-pill-vf"))).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("on a Frame member: the view pans, the member stays", MUST, () => {
        const host = mount()
        expect(spaceDrag(host, { x: 200, y: 570 })).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("Space let go mid-drag: the pan stops there, and the rest of the drag moves nothing", MUST, () => {
        const host = mount()
        const before = getNodeGraphDebugState().viewport
        const from = centre("node-b")
        space("down")
        pointerSequence([{ type: "down", x: from.x, y: from.y }, { type: "move", x: from.x + 70, y: from.y + 50 }])
        space("up")
        pointerSequence([{ type: "move", x: from.x + 150, y: from.y + 100 }, { type: "up", x: from.x + 150, y: from.y + 100 }])
        expect(after(host, before)).toEqual({ pan: { x: 70, y: 50 }, ...UNMOVED })
    })

    test("Space+drag over a Video Timeline's lane pans the board, not the timeline", MUST, async () => {
        const vt: GraphNode = {
            id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260, label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: { width: 1280, height: 720, fps: 30, tracks: [{ clips: [] }, { clips: [] }] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={{ nodes: [vt], connections: [] }} /></ContextMenuProvider>)
        await settle("the timeline's lane to lay out", () => getRect("timeline-lane-vt1-0").width > 0)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        const offset = () => parseFloat(getText("timeline-debug-offset-vt1"))
        const node = () => { const r = getRect("node-vt1"); return { x: r.x, y: r.y } }
        expect(offset()).toBe(0)
        const before = getNodeGraphDebugState().viewport
        const nodeBefore = node()
        const from = centre("timeline-lane-vt1-0")
        space("down")
        pointerSequence([{ type: "down", x: from.x, y: from.y }, { type: "move", x: from.x + 150, y: from.y + 100 }, { type: "up", x: from.x + 150, y: from.y + 100 }])
        space("up")
        const v = getNodeGraphDebugState().viewport
        expect({ x: v.x - before.x, y: v.y - before.y }).toEqual({ x: 150, y: 100 })
        expect(offset()).toBe(0)
        // The node moved on screen only with the view.
        expect(node()).toEqual({ x: nodeBefore.x + 150, y: nodeBefore.y + 100 })
    })

    test("a middle-button drag on a node's body pans too", MUST, () => {
        const host = mount()
        const before = getNodeGraphDebugState().viewport
        const from = centre("node-b")
        pointerSequence([
            { type: "down", x: from.x, y: from.y, button: 1 },
            { type: "move", x: from.x + 150, y: from.y + 100, buttons: 4 },
            { type: "up", x: from.x + 150, y: from.y + 100, button: 1 },
        ])
        expect(after(host, before)).toEqual({ pan: { x: 150, y: 100 }, ...UNMOVED })
    })

    test("without Space, the same drag on a node moves it (liveness)", MUST, () => {
        const host = mount()
        const before = getNodeGraphDebugState().viewport
        const from = centre("node-b")
        pointerSequence([{ type: "down", x: from.x, y: from.y }, { type: "move", x: from.x + 150, y: from.y + 100 }, { type: "up", x: from.x + 150, y: from.y + 100 }])
        expect(after(host, before)).toEqual({ pan: { x: 0, y: 0 }, ...UNMOVED, b: { x: 470, y: 200 } })
    })
})
