// Pasting a Flipbook keeps its frames (#894 sweep).
//
// A Flipbook's frames are one native canvas each, held by node id
// (canvas/flipbookSessions), or encoded bytes waiting for hydration while
// its node has not mounted (canvas/flipbookFrameBytes: a reopened document,
// an evicted store, a Flipbook inside a Subgraph nobody entered). Paste gives
// the copy a new node id and keeps the frame ids, so the copy's frames start
// from whatever the paste hands over under the new id.
//
// The board's own copy and paste, with its actions run by the App's own
// handler (useGraphPipelineSync), as the App wires them.

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, afterEach, mountTestHarness, flushAll, advanceFrames, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { createDefaultFlipbookParams } from "../src/nodes"
import {
    getFlipbookFrame, releaseAllFlipbookSessions, clearPendingFlipbookFrames,
    setPendingFlipbookFrameBytes, peekPendingFlipbookFrameBytes,
} from "../src/canvas"
import type { DocumentHandle } from "../src/document"

const SIZE = 64
const FRAMES = ["f-a", "f-b"]
// Unlike a new frame (clear or white): each frame is painted its own colour.
const PAINT: Record<string, [number, number, number]> = { "f-a": [10, 200, 30], "f-b": [200, 20, 160] }

function flipbook(id: string): GraphNode {
    return createGraphNode({
        type: "flipbook", id, x: 300, y: 150,
        params: { ...createDefaultFlipbookParams(), width: SIZE, height: SIZE, frames: FRAMES.map(f => ({ id: f, hold: 1 })) },
    })
}

/** The board, with every action it emits run by the App's own handler. */
function Board({ initial, log, onBridge }: { initial: Graph; log: NodeGraphAction[]; onBridge: (b: GraphCommandBridge) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const graphRef = useRef<Graph>(initial)
    const dispatchGraphActionRef = useRef<((action: NodeGraphAction) => void) | null>(null)
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const sync = useGraphPipelineSync(pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef }))
    dispatchGraphActionRef.current = sync.handleAction
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        sync.setPipelineGraph(toExecutableNodes(initial.nodes), initial.connections)
    })
    return <NodeGraphWithProviders initialGraph={initial} activeDesignTool={null}
        getNodeInstanceState={pipe.getNodeInstanceState}
        onAction={(a) => { log.push(a); sync.handleAction(a) }}
        onBridgeReady={(b) => { if (b) onBridge(b) }} />
}

function mountBoard(initial: Graph, log: NodeGraphAction[]): GraphCommandBridge {
    let bridge: GraphCommandBridge | null = null
    mountTestHarness(<Board initial={initial} log={log} onBridge={(b) => { bridge = b }} />)
    advanceFrames(3)
    flushAll()
    if (!bridge) throw new Error("bridge")
    return bridge
}

/** A frame canvas's centre pixel as "r,g,b". */
function frameRGB(nodeId: string, frameId: string): string {
    const entry = getFlipbookFrame(nodeId, frameId)
    if (!entry) return "no frame"
    const tex = entry.session.layerTextureId(entry.layerId)
    const rb = tex ? magerie.gpu!.readbackTexture(tex) : null
    if (!rb) return "no readback"
    const p = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
    return `${rb.data[p]},${rb.data[p + 1]},${rb.data[p + 2]}`
}

const rgb = (frameId: string) => PAINT[frameId].join(",")

function paintFrame(nodeId: string, frameId: string): void {
    const entry = getFlipbookFrame(nodeId, frameId)
    if (!entry) throw new Error(`no frame ${nodeId}/${frameId}`)
    const [r, g, b] = PAINT[frameId]
    const tex = magerie.gpu!.createBlankTexture(SIZE, SIZE, r / 255, g / 255, b / 255, 1)
    entry.session.setActiveLayer(entry.layerId)
    entry.session.replaceCanvas(tex)
    magerie.gpu!.releaseTexture(tex)
}

/** A frame's PNG, as a reopened document parks it. */
function framePng(frameId: string): ArrayBuffer {
    const [r, g, b] = PAINT[frameId]
    const tex = magerie.gpu!.createBlankTexture(SIZE, SIZE, r / 255, g / 255, b / 255, 1)
    const png = magerie.gpu!.encodeTextureToPng(tex)
    magerie.gpu!.releaseTexture(tex)
    if (!png) throw new Error("encode")
    return new Uint8Array(png).slice().buffer
}

const pastedNodes = (log: NodeGraphAction[]) =>
    log.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node)
const insideOf = (n: GraphNode) => ((n.subgraph as unknown as { nodes?: GraphNode[] } | undefined)?.nodes ?? [])

describe("pasting a Flipbook keeps its frames", () => {
    afterEach(() => {
        releaseAllFlipbookSessions()
        clearPendingFlipbookFrames()
    })

    test("on the board: each frame of the copy has the original's pixels", () => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const log: NodeGraphAction[] = []
        const bridge = mountBoard({ nodes: [flipbook("fb1")], connections: [] }, log)
        // Liveness: the original's frames are canvases, painted.
        for (const f of FRAMES) paintFrame("fb1", f)
        expect("original " + FRAMES.map(f => frameRGB("fb1", f)).join(" / ")).toBe("original " + FRAMES.map(rgb).join(" / "))

        expect(selectNode("fb1")).toBe(true)
        bridge.copy()
        bridge.paste()
        flushAll()
        advanceFrames(3)
        const copy = pastedNodes(log).find(n => n.type === "flipbook" && n.id !== "fb1")
        expect(!!copy).toBe(true)
        expect("copy " + FRAMES.map(f => frameRGB(copy!.id, f)).join(" / ")).toBe("copy " + FRAMES.map(rgb).join(" / "))
        // Its own canvases: painting the original again leaves the copy be.
        expect(getFlipbookFrame(copy!.id, "f-a")!.session.canvasId !== getFlipbookFrame("fb1", "f-a")!.session.canvasId).toBe(true)
    })

    test("inside a pasted Subgraph nobody entered: the copy's frames get the original's bytes", () => {
        if (!magerie.gpu?.encodeTextureToPng || !magerie.canvas) return skip(missing("gpu", "canvas"))
        const g = convertSelectionToSubgraph({ nodes: [flipbook("fb-in")], connections: [] }, new Set(["fb-in"]))
        if (!g) throw new Error("group")
        // A reopened document parks the inner frames as bytes until the
        // Flipbook mounts, which it does only when someone enters.
        const bytes = new Map(FRAMES.map(f => [f, framePng(f)]))
        for (const [f, png] of bytes) setPendingFlipbookFrameBytes("fb-in", f, png)
        const log: NodeGraphAction[] = []
        const bridge = mountBoard(g.graph, log)
        // Liveness: the board shows the Subgraph, not its inside.
        expect(getFlipbookFrame("fb-in", "f-a") === undefined).toBe(true)

        expect(selectNode(g.wrapperId)).toBe(true)
        bridge.copy()
        bridge.paste()
        flushAll()
        const copy = pastedNodes(log).find(n => n.type === "subgraph" && n.id !== g.wrapperId)
        expect(!!copy).toBe(true)
        const inner = insideOf(copy!).find(n => n.type === "flipbook")!
        expect(inner.id !== "fb-in").toBe(true)
        // Each frame its own bytes, the ones its hydration decodes.
        expect(FRAMES.map(f => peekPendingFlipbookFrameBytes(inner.id, f) === bytes.get(f) ? "same" : "missing").join(","))
            .toBe(FRAMES.map(() => "same").join(","))
    })
})
