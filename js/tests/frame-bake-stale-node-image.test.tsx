// A Frame's bake goes stale when a node feeding one of its images changes (#869).
//
// A Frame member can show a node's live picture (a node-sourced image). The
// Frame's video bake depends on that picture, but its stale cue signed the
// member by the source node's id alone, so an edit to the node (or anything
// feeding it) left the old video reading as up to date. The cue now folds in
// computeFrameUpstreamHash: the shared upstream signature (video/graphHash)
// over the engine's edge set, where the member is a phantom wire into the
// Frame.
//
// Pinned on the board, with the Animate panel open on a baked Keyframes Frame:
//   - control: an edit to the Frame's own member shows the stale dot
//   - an edit to the source node shows it
//   - writing back the same graph content shows none
//   - the Frame's own background, set to None, shows it; default white, none (#1050)

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, elementExists, settle, wallSleep } from "./framework"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { createGraphNode, computeFrameStatesContentHash, computeFrameUpstreamHash } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, FrameImageElement } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"
import { signingPortId } from "../src/nodes"

const STALE = "frame-kf-render-stale-vf1"
const RENDER = "frame-kf-render-vf1"

const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
function box(fill: string): VectorPath {
    return {
        id: "m1", anchors: [a(150, 150), a(250, 150), a(250, 250), a(150, 250)], closed: true,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill, stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}
const IMG: FrameImageElement = {
    id: "i1", frameId: "vf1", x: 300, y: 160, width: 60, height: 60,
    source: { kind: "node", nodeId: "src1" },
}
const TWO_KEYS: FrameKeyframes = {
    tracks: { m1: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1, v: { x: 60, y: 0 } }] } },
    playhead: 0,
}

/** A Keyframes Frame showing Noise `src1` as a member, baked against the
 *  graph as it stands. */
function bakedBoard(): Graph {
    const src = createGraphNode({ type: "noise", id: "src1", x: 100, y: 500, params: { width: 32, height: 32, seed: 1 } })
    const frame: GraphNode = {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, animationMode: "keyframes", keyframes: TWO_KEYS },
    }
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    const paths = [box("#ff0000")]
    const nodes = [src, frame]
    const bakeRevision = computeFrameStatesContentHash(frame, paths, [], [IMG], [], computeFrameUpstreamHash("vf1", nodes, [], [IMG], signingPortId))
    const baked: GraphNode = { ...frame, params: { ...frame.params, assetRef: "assets/baked", sourceGuid: "g", bakeDurationSec: 1, bakeRevision } }
    return { nodes: [src, baked], connections: [], annotations: { strokes: [], paths, images: [IMG] } }
}

let setBoardGraph: ((g: Graph) => void) | null = null
function Host({ initial }: { initial: Graph }) {
    const [graph, setGraph] = useState(initial)
    setBoardGraph = setGraph
    return <NodeGraphWithProviders initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
}

/** Mounts the baked board with Animate open, writes `next(graph)` back. */
async function writeBack(next: (g: Graph) => Graph): Promise<void> {
    const graph = bakedBoard()
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<Host initial={graph} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    click("vector-frame-tab-states-vf1")
    flushAll()
    // Liveness: the panel is open on a fresh bake.
    await settle("elementExists(RENDER)", () => elementExists(RENDER), { budgetMs: 1500 })
    expect(elementExists(STALE)).toBe(false)
    const written = next(graph)
    expect(written !== graph).toBe(true)
    setBoardGraph!(written)
}

const DOT_MS = 1500

const withSeed = (seed: number) => (g: Graph): Graph =>
    ({ ...g, nodes: g.nodes.map(n => n.id === "src1" ? { ...n, params: { ...n.params, seed } } : n) })

describe("Frame bake stale cue: a node feeding one of its images", () => {
    test("control: an edit to the Frame's own member shows the stale dot", async () => {
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        await writeBack(g => ({ ...g, annotations: { ...g.annotations!, paths: [box("#0000ff")] } }))
        await settle("the stale dot", () => elementExists(STALE), { budgetMs: DOT_MS })
    })

    test("an edit to the node a member shows stales the bake", async () => {
        await writeBack(withSeed(2))
        await settle("the stale dot", () => elementExists(STALE), { budgetMs: DOT_MS })
    })

    test("writing back the same content shows no stale dot", async () => {
        // A new graph object with the baked seed. Its pair above proves the
        // same write reaches the dot.
        await writeBack(withSeed(1))
        await wallSleep(DOT_MS)
        flushAll()
        expect(elementExists(STALE)).toBe(false)
    })
})

// The Frame's own background is in every pixel of its video and decides the
// alpha pair, but the cue left it out: set to None, the old opaque video still
// read as up to date (#1050).
const withBackground = (backgroundColor: string) => (g: Graph): Graph =>
    ({ ...g, nodes: g.nodes.map(n => n.id === "vf1" ? { ...n, params: { ...n.params, backgroundColor } } : n) })

describe("Frame bake stale cue: the Frame's own background (#1050)", () => {
    test("setting the background to None stales the bake", async () => {
        await writeBack(withBackground("transparent"))
        await settle("the stale dot", () => elementExists(STALE), { budgetMs: DOT_MS })
    })

    test("writing the default white the bake used shows no stale dot", async () => {
        // The bake had no background set (white). Its pair above proves the
        // same write reaches the dot.
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        await writeBack(withBackground("#FFFFFF"))
        await wallSleep(DOT_MS)
        flushAll()
        expect(elementExists(STALE)).toBe(false)
    })
})
