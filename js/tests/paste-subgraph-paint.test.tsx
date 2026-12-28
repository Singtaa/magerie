// Pasting a Subgraph keeps the paint inside it (#894 sweep).
//
// Paste gives every node and layer a new id, inside Subgraphs too, and the
// painted pixels travel by the clonePaintedTextures GPU clone, which reads
// each source layer's `paintCanvasTextureId:<layer>` and writes the copy's.
// It is driven by the import's id maps, so an inside missing from them pastes
// blank, and a save then writes no pixels for it.
//
// The real package round trip (packageFromNodes, importPackage) and the App's
// own clone handler (useGraphPipelineSync).

import React, { useEffect, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, advanceFrames, missing } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { View } from "magerie-react"
import { usePipeline, toExecutableNodes, isGPUAvailable } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import { createGraphNode, convertSelectionToSubgraph, loadSubgraphInternalGraph, NODE_WIDTH, NODE_HEIGHT } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction, GraphCommandBridge } from "../src/node-graph"
import { packageFromNodes, importPackage } from "../src/document"
import type { DocumentHandle } from "../src/document"

interface Api { sync: UseGraphPipelineSyncResult; pipe: ReturnType<typeof usePipeline> }

function Harness({ initial, onReady }: { initial: Graph; onReady: (api: Api) => void }) {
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
        onReady({ sync, pipe })
    })
    return <View testID="paste-subgraph-paint-harness" style={{ width: 4, height: 4 }} />
}

const layersOf = (n: { params?: unknown }) => ((n.params as { layers?: Array<{ id: string }> } | undefined)?.layers ?? [])
const insideOf = (n: GraphNode) => ((n.subgraph as unknown as { nodes?: GraphNode[] } | undefined)?.nodes ?? [])

/** A texture's centre pixel as "r,g,b". */
function centreRGB(textureId: string | undefined): string {
    if (!textureId) return "no texture"
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb) return "no readback"
    const p = (Math.floor(rb.height / 2) * rb.width + Math.floor(rb.width / 2)) * 4
    return `${rb.data[p]},${rb.data[p + 1]},${rb.data[p + 2]}`
}
// Unlike a new canvas (white or clear): the paint is this colour.
const PAINT = "10,200,30"

describe("pasting a Subgraph keeps the paint inside it", () => {
    test("the copy's inner Image gets the original's painted pixels", () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const img = createGraphNode({ type: "image", id: "inner-img", x: 0, y: 0, params: { canvasWidth: 32, canvasHeight: 32 } })
        const g = convertSelectionToSubgraph({ nodes: [img], connections: [] }, new Set(["inner-img"]))
        if (!g) throw new Error("group")
        const root = g.graph
        const wrapper = root.nodes.find(n => n.id === g.wrapperId)!
        const layerId = layersOf(insideOf(wrapper).find(n => n.id === "inner-img")!)[0].id

        let api: Api | null = null
        mountTestHarness(<Harness initial={root} onReady={(a) => { api = a }} />)
        flushAll()
        // The original's inside is painted, under its own ids.
        // Channels 0..1, read back as bytes.
        const painted = magerie.gpu!.createBlankTexture(32, 32, 10 / 255, 200 / 255, 30 / 255, 1)
        api!.pipe.setNodeInstanceState("inner-img", `paintCanvasTextureId:${layerId}`, painted)
        expect("original " + centreRGB(api!.pipe.getNodeInstanceState<string>("inner-img", `paintCanvasTextureId:${layerId}`))).toBe("original " + PAINT)

        // Copy and paste, as usePasteNodes does (the board test below pins
        // that the board hands the clone these maps).
        const pkg = packageFromNodes({ nodes: root.nodes, connections: root.connections, selectedNodeIds: new Set([g.wrapperId]) })
        const result = importPackage(pkg)
        for (const node of result.nodes) api!.sync.handleAction({ type: "addNode", node })
        api!.sync.handleAction({ type: "clonePaintedTextures", idMap: result.cloneIdMap, layerIdMaps: result.layerIdMaps })
        flushAll()

        const copy = result.nodes.find(n => n.type === "subgraph")!
        const copyImg = insideOf(copy).find(n => n.type === "image")!
        // Liveness: the copy's inside has its own ids.
        expect(copyImg.id !== "inner-img").toBe(true)
        const copyLayer = layersOf(copyImg)[0].id
        expect(copyLayer !== layerId).toBe(true)
        const tex = api!.pipe.getNodeInstanceState<string>(copyImg.id, `paintCanvasTextureId:${copyLayer}`)
        expect("copy " + centreRGB(tex)).toBe("copy " + PAINT)
        // Its own clone, not the original's texture.
        expect(tex !== painted).toBe(true)
    })
})

// The board's own copy and paste

function board(initial: Graph, log: NodeGraphAction[]): GraphCommandBridge {
    let bridge: GraphCommandBridge | null = null
    mountTestHarness(<NodeGraphWithProviders initialGraph={initial} onAction={(a) => log.push(a)} activeDesignTool={null}
        onBridgeReady={(b) => { if (b) bridge = b }} />)
    advanceFrames(3)
    flushAll()
    if (!bridge) throw new Error("bridge")
    return bridge
}

function paintedSubgraph(): { root: Graph; wrapperId: string } {
    const img = createGraphNode({ type: "image", id: "inner-img", x: 0, y: 0, params: { canvasWidth: 32, canvasHeight: 32 } })
    const g = convertSelectionToSubgraph({ nodes: [img], connections: [] }, new Set(["inner-img"]))
    if (!g) throw new Error("group")
    return { root: g.graph, wrapperId: g.wrapperId }
}

const pasted = (log: NodeGraphAction[]) =>
    log.filter((a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode").map(a => a.node)
const cloneAction = (log: NodeGraphAction[]) =>
    log.filter((a): a is Extract<NodeGraphAction, { type: "clonePaintedTextures" }> => a.type === "clonePaintedTextures").pop()

describe("the board's paste of a Subgraph", () => {
    test("hands the paint clone the inner Image and its layer", () => {
        const { root, wrapperId } = paintedSubgraph()
        const log: NodeGraphAction[] = []
        const bridge = board(root, log)
        expect(selectNode(wrapperId)).toBe(true)
        bridge.copy()
        bridge.paste()
        flushAll()
        const copy = pasted(log).find(n => n.type === "subgraph")
        // Liveness: a pasted Subgraph with its own inner ids.
        expect(!!copy).toBe(true)
        const copyImg = insideOf(copy!).find(n => n.type === "image")!
        expect(copyImg.id !== "inner-img").toBe(true)
        const clone = cloneAction(log)
        expect(clone?.idMap.get("inner-img") ?? "missing").toBe(copyImg.id)
        const layers = clone?.layerIdMaps.get("inner-img")
        expect(layers ? [...layers.values()].join(",") : "missing").toBe(layersOf(copyImg).map(l => l.id).join(","))
    })

    test("pasted inside the Subgraph it came from, it still lands at the view's centre", () => {
        const { root, wrapperId } = paintedSubgraph()
        const log: NodeGraphAction[] = []
        const bridge = board(root, log)
        expect(selectNode(wrapperId)).toBe(true)
        bridge.copy()
        // The person enters it: the board shows its inside, where the copy's
        // inner ids are the very nodes on screen.
        const wrapper = root.nodes.find(n => n.id === wrapperId)!
        const inside = loadSubgraphInternalGraph(wrapper)
        expect(inside.nodes.some(n => n.id === "inner-img")).toBe(true)
        const insideLog: NodeGraphAction[] = []
        const insideBridge = board(inside, insideLog)
        insideBridge.paste()
        flushAll()
        const copy = pasted(insideLog).find(n => n.type === "subgraph")
        expect(!!copy).toBe(true)
        // From another board, so recentred, not dropped at the original's
        // spot plus the paste offset.
        const vp = insideBridge.getViewport()
        const cx = (vp.width / 2 - vp.x) / vp.scale
        const cy = (vp.height / 2 - vp.y) / vp.scale
        const mid = { x: copy!.x + (copy!.width ?? NODE_WIDTH) / 2, y: copy!.y + (copy!.height ?? NODE_HEIGHT) / 2 }
        expect(Math.abs(mid.x - cx) < 2 && Math.abs(mid.y - cy) < 2 ? "centred" : `at ${mid.x},${mid.y} (centre ${cx},${cy}; original ${wrapper.x},${wrapper.y})`).toBe("centred")
    })
})
