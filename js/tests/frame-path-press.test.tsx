// A press on a path in a non-clipping Frame reaches the path, whatever else
// the Frame holds (#1002). A path has no layout size; its geometry goes in
// its ancestors' hit box through #1001's native union, or an image or a text
// beside it made the layer's box theirs alone.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import { PlaybackStore } from "../src/pipeline"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const FRAME: GraphNode = { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
const BAR: VectorPath = { id: "m1", anchors: [A(150, 280), A(400, 280), A(400, 290), A(150, 290)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
const IMAGE: FrameImageElement = { id: "i1", frameId: "vf1", x: 150, y: 150, width: 80, height: 80, source: { kind: "node", nodeId: "src1" } }
const TEXT: TextObject = { id: "t1", frameId: "vf1", x: 300, y: 150, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff" }

function texturedStore(): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", tex]]) })
    return store
}

function dragBar(extra: { images?: FrameImageElement[]; texts?: TextObject[] }): string[] {
    const log: NodeGraphAction[] = []
    const graph: Graph = { nodes: [FRAME], connections: [], annotations: { strokes: [], paths: [BAR], ...extra } }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={texturedStore()} />)
    flushAll()
    magerie.injectPointerEvent("down", 275, 285); flushAll()
    for (const dx of [10, 20, 30, 40]) { magerie.injectPointerEvent("move", 275 + dx, 285); flushAll() }
    magerie.injectPointerEvent("up", 315, 285); flushAll()
    return log.map(a => a.type)
}

describe("frame path press", () => {
    test("a path a state moved, beside an image, still takes the press", () => {
        // State 1 moves the bar 40 down (y 320..330), off its stored place.
        const states = [
            { id: "s0", holdSec: 1, overrides: {} },
            { id: "s1", holdSec: 1, overrides: { m1: { transform: { pivot: { x: 175, y: 185 }, translate: { x: 0, y: 40 }, scale: { x: 1, y: 1 }, rotation: 0 } } } },
        ]
        const log: NodeGraphAction[] = []
        const graph: Graph = { nodes: [{ ...FRAME, params: { ...FRAME.params, states, activeState: 1 } }], connections: [], annotations: { strokes: [], paths: [BAR], images: [IMAGE] } }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} playbackStore={texturedStore()} />)
        flushAll()
        magerie.injectPointerEvent("down", 275, 325); flushAll()
        for (const dx of [10, 20, 30, 40]) { magerie.injectPointerEvent("move", 275 + dx, 325); flushAll() }
        magerie.injectPointerEvent("up", 315, 325); flushAll()
        const types = log.map(a => a.type)
        if (types.includes("moveSelection") || !types.includes("paramChange")) throw new Error(`actions: ${types.join(", ")}`)
    })

    const cases: Array<[string, { images?: FrameImageElement[]; texts?: TextObject[] }]> = [["alone", {}], ["beside an image", { images: [IMAGE] }], ["beside a text", { texts: [TEXT] }]]
    for (const [name, extra] of cases) {
        test(`a drag on a path ${name} moves the path, not the Frame`, () => {
            const types = dragBar(extra)
            if (!types.includes("updateVectorPath") || types.includes("moveSelection")) throw new Error(`actions: ${types.join(", ")}`)
        })
    }
})
