// A Frame shows a painted Image's picture, live: paint on the Image and the
// Frame's copy follows, stroke after stroke (#1500). Seen blank after one
// stroke in an exported take, with the board not playing.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, beforeEach, settle, flushAll, pixelAt } from "./framework"
import { pressKey, click } from "./framework/utils"
import { releaseBoard } from "./graph-content-area-harness"
import { PipelineBoard, disposePipelineBoards } from "./pipeline-board-harness"
import type { PipelineBoardApi } from "./pipeline-board-harness"
import { strokeAcross } from "./recipe-steps"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import { isGPUAvailable } from "../src/pipeline"

const FRAME: GraphNode = {
    id: "vf1", type: "vectorFrame", x: 560, y: 80, width: 400, height: 400, label: "Frame",
    inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
    params: { width: 400, height: 400, clipContents: true },
}

const layer = (id: string) => ({ id, name: id, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false })

/** An Image on the left, and a Frame on the right showing its picture. Two
 *  layers make its picture a composite, not the painted layer itself. */
function board(layers: number): Graph {
    const made = createGraphNode({ type: "image", id: "img", x: 80, y: 80 })
    const params = layers > 1 ? { ...made.params, layers: [layer("under"), layer("over")], activeLayerId: "over" } : made.params
    const image = { ...made, params, width: 400, height: 400 } as GraphNode
    return {
        nodes: [image, FRAME], connections: [],
        annotations: { strokes: [], paths: [], images: [{ id: "i1", frameId: "vf1", x: 580, y: 100, width: 360, height: 360, source: { kind: "node", nodeId: "img" } }] },
    }
}

/** Red at (u, v) of the Frame's copy: a share of its width and height. */
function copyIsRed(u: number, v: number): boolean {
    flushAll()
    magerie.forceRender()
    const r = magerie.findElementByTestId("frame-image-i1")?.getScreenRect()
    if (!r) return false
    const p = pixelAt(Math.round(r.x + r.width * u), Math.round(r.y + r.height * v))
    return p.r > 150 && p.g < 100 && p.b < 100
}

describeIf(isGPUAvailable(), "a Frame's copy of a painted Image (#1500)", () => {
    beforeEach(releaseBoard)
    afterEach(() => {
        releaseBoard()
        disposePipelineBoards()
    })

    for (const [playing, layers] of [[false, 1], [false, 2], [true, 1], [true, 2]] as const) {
        test(`${playing ? "while the board plays" : "with the board still"}, ${layers === 1 ? "one layer" : "two layers"}: each stroke shows and the last ones stay`, async () => {
            let api: PipelineBoardApi | null = null
            mountTestHarness(<PipelineBoard graph={board(layers)} showOutputs onReady={(a) => { api = a }} />)
            advanceFrames(2)
            if (playing) api!.pipe.play()
            click("node-img")
            pressKey("b", "KeyB")
            const drawn: number[] = []
            for (const v of [0.3, 0.5, 0.7]) {
                strokeAcross("img", v, 0.2, 0.8)
                drawn.push(v)
                await settle(`strokes at ${drawn.join(", ")} on the Frame's copy`, () => drawn.every(y => copyIsRed(0.5, y)), { budgetMs: 3000 })
            }
            if (playing) api!.pipe.pause()
            expect(drawn.every(y => copyIsRed(0.5, y))).toBe(true)
        })
    }
})
