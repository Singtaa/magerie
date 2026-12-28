// Only the left button selects-and-drags, scrubs or draws on the board: a
// right or middle click must not drag objects. A right press opens a menu
// and, as in Figma, selects what is under it when that isn't selected yet,
// but never drags. A middle drag pans the board wherever it starts, as Space
// does: the board takes it in its capture phase. A Video Timeline's lanes
// keep their own middle pan (#418, video-timeline-ui.test.tsx).
//
// Each case drags with the right button and then the middle one, checks the
// document did not change, and drags the same way with the left as liveness.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, click, elementExists, getRect, getText, getPathBounds, pointerSequence } from "./framework"
import { getNodeGraphDebugState, getPortCenter, hideFrameContents, selectNode, showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"
import { rectAnchors } from "../src/vector"

const LEFT = 0
const MIDDLE = 1
const RIGHT = 2
/** The held-buttons mask for a button (left 1, right 2, middle 4). */
const MASK = [1, 4, 2]

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 500, height: 400, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 500, height: 400, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}
const bar = (id: string, x: number, y: number): VectorPath => ({
    id, anchors: rectAnchors(x, y, 80, 40), closed: true, frameId: "vf1",
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
})
const picture = (): FrameImageElement => ({ id: "i1", frameId: "vf1", x: 300, y: 150, width: 60, height: 60, source: { kind: "node", nodeId: "src1" } })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const words = (): TextObject => ({ id: "t1", frameId: "vf1", x: 150, y: 400, text: "Hello", fontFamily: "Helvetica", fontSize: 32, color: "#000000" })

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

/** The window's size before mount() set the board's, put back after each
 *  test: the runner restores it between suites too, but a suite should not
 *  lean on that (#1074). */
let sizeBefore: { w: number; h: number } | null = null
function putWindowBack(): void {
    if (sizeBefore) magerie.setWindowSize(sizeBefore.w, sizeBefore.h)
    sizeBefore = null
}

interface Board { graph: () => Graph }
function mount(nodes: GraphNode[], annotations: Graph["annotations"] = { strokes: [], paths: [] }, opts: { toolMode?: "brush" } = {}): Board {
    const board: Board = { graph: () => ({ nodes: [], connections: [] }) }
    const store = texturedStore()
    function RoundTrip() {
        const { graph, handleAction, actionLog } = useGraphActions({ nodes, connections: [], annotations })
        board.graph = () => graph
        return (
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool={opts.toolMode ? null : "pointer"} toolMode={opts.toolMode}
                initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={store} />
        )
    }
    if (!sizeBefore) {
        magerie.flushLayout()
        const root = magerie.snapshotElementTree()
        if (root) sizeBefore = { w: root.rect.w, h: root.rect.h }
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip />)
    flushAll()
    hideFrameContents()
    return board
}

const doc = (b: Board) => JSON.stringify({ nodes: b.graph().nodes.map(n => ({ id: n.id, x: n.x, y: n.y, params: n.params })), annotations: b.graph().annotations })
const viewportX = () => getNodeGraphDebugState().viewport.x

/** Press `button` at (x, y), move by (dx, dy) in six steps, release. */
function dragWith(button: number, x: number, y: number, dx: number, dy: number) {
    const buttons = MASK[button]
    pointerSequence([{ type: "down", x, y, button }])
    for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x: x + (dx * i) / 6, y: y + (dy * i) / 6, button, buttons }])
    pointerSequence([{ type: "up", x: x + dx, y: y + dy, button }])
    flushAll()
}
const tap = (x: number, y: number) => pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
/** A path's screen centre: a Path element's rect is its local box. */
const pathCentre = (id: string) => {
    const r = getPathBounds(`vector-path-${id}`)!
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
}
const centre = (testId: string) => {
    const r = getRect(testId)
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
}

/** The right and middle drags change nothing and the middle one pans the
 *  board; then the left drag changes the document (liveness). */
function onlyLeftMoves(b: Board, at: () => { x: number; y: number }) {
    const before = doc(b)
    let p = at()
    dragWith(RIGHT, p.x, p.y, 60, 30)
    expect(doc(b)).toBe(before)

    p = at()
    const vx = viewportX()
    dragWith(MIDDLE, p.x, p.y, 60, 30)
    expect(doc(b)).toBe(before)
    expect(viewportX()).toBe(vx + 60)

    p = at()
    dragWith(LEFT, p.x, p.y, 60, 30)
    expect(doc(b)).not.toBe(before)
}

describe("right and middle presses on a Frame's members", () => {
    afterEach(putWindowBack)
    test("a path member: right and middle drags move nothing, middle pans; the right press selects it", () => {
        const b = mount([frame()], { strokes: [], paths: [bar("p1", 150, 150)] })
        expect(elementExists("vector-path-selection-p1")).toBe(false)
        const before = doc(b)
        dragWith(RIGHT, 190, 170, 60, 30)
        expect(doc(b)).toBe(before)
        expect(elementExists("vector-path-selection-p1")).toBe(true)
        // Back to nothing picked (clear of the inspector right of the
        // Frame), then the rest from there.
        tap(1000, 800)
        expect(elementExists("vector-path-selection-p1")).toBe(false)
        onlyLeftMoves(b, () => pathCentre("p1"))
    })

    test("an image member", () => {
        const b = mount([frame()], { strokes: [], paths: [], images: [picture()] })
        onlyLeftMoves(b, () => centre("frame-image-i1"))
    })

    test("a text member", () => {
        const b = mount([frame()], { strokes: [], paths: [], texts: [words()] })
        onlyLeftMoves(b, () => centre("text-object-t1"))
    })

    test("the selected member's box handle", () => {
        const b = mount([frame()], { strokes: [], paths: [bar("p1", 150, 150)] })
        tap(190, 170)
        expect(elementExists("lasso-transform-handle-corner-br")).toBe(true)
        onlyLeftMoves(b, () => centre("lasso-transform-handle-corner-br"))
    })
})

describe("right and middle presses in a Frame's Contents and fields", () => {
    afterEach(putWindowBack)
    function openContents(b: Board) {
        expect(selectNode("vf1")).toBe(true)
        showFrameContents()
        flushAll()
        expect(elementExists("vfrow-p1")).toBe(true)
        return b
    }

    test("a Contents row: right and middle drags reorder nothing; the right press selects the row's member", () => {
        const b = openContents(mount([frame()], { strokes: [], paths: [bar("p1", 150, 150), bar("p2", 150, 250), bar("p3", 150, 350)] }))
        const before = doc(b)
        const from = centre("vfrow-p1")
        const gap = centre("vfrow-p3").y - from.y + 4
        dragWith(RIGHT, from.x, from.y, 0, gap)
        expect(doc(b)).toBe(before)
        expect(elementExists("vector-path-selection-p1")).toBe(true)
        dragWith(MIDDLE, from.x, from.y, 0, gap)
        expect(doc(b)).toBe(before)
        // Where the row is now: the middle drag may have panned the board.
        const again = centre("vfrow-p1")
        dragWith(LEFT, again.x, again.y, 0, gap)
        expect(doc(b)).not.toBe(before)
    })

    test("a member field's scrub: right and middle drags leave the value", () => {
        const b = mount([frame()], { strokes: [], paths: [bar("p1", 150, 150)] })
        tap(190, 170)
        expect(elementExists("frame-member-x-vf1")).toBe(true)
        const before = doc(b)
        const f = centre("frame-member-x-vf1")
        dragWith(RIGHT, f.x, f.y, 40, 0)
        expect(doc(b)).toBe(before)
        dragWith(MIDDLE, f.x, f.y, 40, 0)
        expect(doc(b)).toBe(before)
        dragWith(LEFT, f.x, f.y, 40, 0)
        expect(doc(b)).not.toBe(before)
    })
})

describe("right and middle presses on nodes and canvases", () => {
    afterEach(putWindowBack)
    test("a node's title bar: right and middle drags move nothing, middle pans", () => {
        const b = mount([createGraphNode({ type: "blur", id: "n1", x: 300, y: 200 })])
        onlyLeftMoves(b, () => ({ x: Math.round(getRect("node-n1").x + getRect("node-n1").width / 2), y: Math.round(getRect("node-n1").y + 12) }))
    })

    test("a node's slider (Blur's radius): right and middle drags leave the value, middle pans", () => {
        const b = mount([createGraphNode({ type: "blur", id: "n1", x: 300, y: 200 })])
        // On the Radius row: its aligned param port sits at the row centre.
        onlyLeftMoves(b, () => {
            const row = getPortCenter("n1", "n1-in-param-radius")
            if (!row) throw new Error("no Radius row port")
            return { x: Math.round(getRect("node-n1").x + 30), y: Math.round(row.y) }
        })
    })

    test("an Image node's canvas under the brush: right and middle drags draw nothing", () => {
        const image: GraphNode = {
            id: "img1", type: "image", x: 200, y: 200, width: 200, height: 200, label: "img1",
            inputs: [{ id: "img1-in", name: "Input", type: "image" }], outputs: [{ id: "img1-out", name: "Image", type: "image" }],
            params: { width: 200, height: 200 },
        }
        mount([image], undefined, { toolMode: "brush" })
        const c = centre("node-img1")
        const targetDuring = (button: number) => {
            pointerSequence([{ type: "down", x: c.x - 30, y: c.y, button }])
            pointerSequence([{ type: "move", x: c.x, y: c.y, button, buttons: MASK[button] }])
            const target = getText("debug-paint-target")
            pointerSequence([{ type: "up", x: c.x, y: c.y, button }])
            flushAll()
            return target
        }
        expect(targetDuring(RIGHT)).not.toContain("img1")
        expect(targetDuring(MIDDLE)).not.toContain("img1")
        expect(targetDuring(LEFT)).toContain("img1")
    })
})
