// A drag from inside a small member moves it, under every kind of box, as
// Figma does: a box's corner and edge targets reach into the box only as far
// as the drawn handle, and never past a quarter of its shorter side
// (TransformOverlay's non-modal hit layer). Before, each target reached 14 px
// inward, so on a 20 px member a drag from its centre resized the box.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, pointerSequence, elementExists, getElement, getPathBounds } from "./framework"
import { hideFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 500, height: 400, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        // Snapping off: these pins are about where a press lands.
        params: { width: 500, height: 400, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const square = (id: string, x: number, y: number, size: number, parentId?: string): VectorPath => ({
    id, anchors: [A(x, y), A(x + size, y), A(x + size, y + size), A(x, y + size)], closed: true, frameId: "vf1", parentId,
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
})

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function RoundTrip({ initial, store }: { initial: Graph; store: PlaybackStore }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
            playbackStore={store}
        />
    )
}

function mount(lists: { paths?: VectorPath[]; groups?: VectorGroup[]; images?: FrameImageElement[] }) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [], ...lists } }} store={texturedStore()} />)
    flushAll()
    hideFrameContents()
}

const tap = (x: number, y: number, modifiers = 0) => pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])
function drag(x: number, y: number, dx: number, dy: number) {
    pointerSequence([{ type: "down", x, y }])
    for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x: x + (dx * i) / 6, y: y + (dy * i) / 6 }])
    pointerSequence([{ type: "up", x: x + dx, y: y + dy }])
}
const boxUp = () => elementExists("lasso-transform-handle-corner-br")
const centreOf = (r: { x: number; y: number; width: number; height: number }) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) })

describe("a drag from inside a small member moves it, under every box", () => {
    test("member box: a 20 px image", () => {
        mount({ images: [{ id: "i1", frameId: "vf1", x: 150, y: 150, width: 20, height: 20, source: { kind: "node", nodeId: "src1" } }] })
        tap(160, 160)
        expect(boxUp()).toBe(true)
        const before = centreOf(getElement("frame-image-i1")!.getScreenRect())
        drag(160, 160, 40, 40)
        expect(centreOf(getElement("frame-image-i1")!.getScreenRect())).toEqual({ ...before, x: before.x + 40, y: before.y + 40 })
    })

    test("group box: a group of two 20 px squares, dragged from one's centre", () => {
        mount({ paths: [square("s1", 150, 150, 20, "g1"), square("s2", 200, 150, 20, "g1")], groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Group" }] })
        tap(160, 160)
        expect(boxUp()).toBe(true)
        const b1 = centreOf(getPathBounds("vector-path-s1")!), b2 = centreOf(getPathBounds("vector-path-s2")!)
        drag(160, 160, 40, 40)
        expect([centreOf(getPathBounds("vector-path-s1")!), centreOf(getPathBounds("vector-path-s2")!)])
            .toEqual([{ ...b1, x: b1.x + 40, y: b1.y + 40 }, { ...b2, x: b2.x + 40, y: b2.y + 40 }])
    })

    test("path box: a 20 px path, and a 6 px one whose whole inside the handles used to cover", () => {
        mount({ paths: [square("s1", 150, 150, 20), square("t1", 300, 150, 6)] })
        for (const [id, c] of [["s1", 160], ["t1", 303]] as const) {
            tap(c, id === "s1" ? 160 : 153)
            expect(boxUp()).toBe(true)
            const b = centreOf(getPathBounds(`vector-path-${id}`)!)
            drag(c, id === "s1" ? 160 : 153, 40, 40)
            expect(centreOf(getPathBounds(`vector-path-${id}`)!)).toEqual({ ...b, x: b.x + 40, y: b.y + 40 })
        }
    })

    test("joint box: two 20 px squares, dragged from one's centre", () => {
        mount({ paths: [square("s1", 150, 150, 20), square("s2", 200, 150, 20)] })
        tap(160, 160)
        tap(210, 160, magerie.Modifier.Shift)
        expect(boxUp()).toBe(true)
        const b1 = centreOf(getPathBounds("vector-path-s1")!), b2 = centreOf(getPathBounds("vector-path-s2")!)
        drag(160, 160, 40, 40)
        expect([centreOf(getPathBounds("vector-path-s1")!), centreOf(getPathBounds("vector-path-s2")!)])
            .toEqual([{ ...b1, x: b1.x + 40, y: b1.y + 40 }, { ...b2, x: b2.x + 40, y: b2.y + 40 }])
    })
})
