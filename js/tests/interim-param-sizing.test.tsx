// A drag's interim param writes do not size the node (#1321). An interim
// write never reaches the UI, so the height on screen stays the node's until
// the gesture's final write, which sizes it. Sizing every move cost about 180
// QuickJS allocations a move on the slider drag. These pin both halves: no
// sizing per move on the board and in the managed graph's reducer, and the
// final write still sizes.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, settle, wallSleep } from "./framework"
import { applyGraphAction, calculateNodeMinSize, getCommittedHeightCount } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"
import { isGPUAvailable } from "../src/pipeline"
import { FixtureBuilder } from "../src/fixtures/helpers"
import { DRAG_CAP_MS, DragBoard, dragBoardState, dragParam } from "./test-helpers/dragBoard"

function noiseGraph(height?: number): { graph: Graph, noise: GraphNode } {
    const g = new FixtureBuilder()
    g.addNode({ type: "noise", x: 120, y: 120, label: "Noise", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    const graph = g.build() as unknown as Graph
    const noise = height === undefined ? graph.nodes[0] : { ...graph.nodes[0], height }
    return { graph: { ...graph, nodes: [noise] }, noise }
}

describe("the managed graph's reducer: an interim param write keeps the height (#1321)", () => {
    test("interim keeps the node's height and does not size; the final write sizes it", () => {
        // A height no sizer would give, so a sized node shows it.
        const { graph, noise } = noiseGraph(999)
        const want = calculateNodeMinSize("noise", { ...noise.params, scale: 9 }).height
        expect(want === 999).toBe(false)
        const c0 = getCommittedHeightCount()
        const mid = applyGraphAction(graph, { type: "paramChange", nodeId: noise.id, paramKey: "scale", value: 8, previousValue: 4, interim: true })
        const c1 = getCommittedHeightCount()
        // Liveness: the interim write landed.
        expect(mid.nodes[0].params?.scale).toBe(8)
        const end = applyGraphAction(mid, { type: "paramChange", nodeId: noise.id, paramKey: "scale", value: 9, previousValue: 4, interim: false })
        const c2 = getCommittedHeightCount()
        expect(`interim: height ${mid.nodes[0].height}, sized ${c1 - c0}; final: height ${end.nodes[0].height}, sized ${c2 - c1 > 0}`)
            .toBe(`interim: height 999, sized 0; final: height ${want}, sized true`)
    })
})

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "the board: a slider drag does not size the node per move (#1321)", () => {
    test("mid-drag on a Noise's Scale, no node is sized; release sizes it", { timeout: 40000 }, async () => {
        const { graph, noise } = noiseGraph()
        dragBoardState.paramChanges = 0
        dragBoardState.lastParams = new Map()
        mountTestHarness(<DragBoard graph={graph} />)
        flushAll()
        await settle("the Scale track is on the board", () => magerie.findElementByTestId(`param-track-${noise.id}-scale`) !== undefined, { budgetMs: 15000 })
        await wallSleep(200)
        const c0 = getCommittedHeightCount()
        let mid = { sized: -1, moves: 0 }
        // On until enough moves are in, however slow the PC; read before each, so the last is the drag's end.
        const enough = { ms: 800, frames: 0, until: () => dragBoardState.paramChanges > 30, capMs: DRAG_CAP_MS }
        await dragParam(noise.id, "scale", enough, undefined, undefined, "up", () => {
            mid = { sized: getCommittedHeightCount() - c0, moves: dragBoardState.paramChanges }
        })
        // Liveness: the drag's moves reached the board as param writes.
        expect(mid.moves).toBeGreaterThan(20)
        await settle("the release commits", () => dragBoardState.lastParams.get(noise.id)?.scale !== undefined && getCommittedHeightCount() - c0 > mid.sized)
        expect(`${mid.sized} sizings over ${mid.moves > 20 ? "the" : "too few"} moves`).toBe("0 sizings over the moves")
    })
})
