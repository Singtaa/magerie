// Convert to Subgraph keeps the level's Frame drawings (#894 sweep).
//
// Convert is one setGraph, and the App takes that graph as the level
// (useGraphPipelineSync: graphRef.current = action.graph), which is what a
// save and a backup write. The graph it builds must carry the level's whole
// annotations (a Frame's paths, texts, images, groups), not the pen strokes
// alone. Export Open Ports is the same kind of setGraph; one that rebuilds
// only nodes and connections (Release Instances, a code node's directive
// sync) keeps the level's (setGraphLevel).

import React, { useEffect, useRef } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists } from "./framework"
import { pipelineSyncTestOptions } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import { useGraphPipelineSync } from "../src/app"
import type { UseGraphPipelineSyncResult } from "../src/app"
import type { DocumentHandle } from "../src/document"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph"
import type { GraphNode, VectorPath } from "../src/graph-model"

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h },
    }
}

function path(id: string, cx: number, cy: number, frameId: string): VectorPath {
    return {
        id, frameId,
        anchors: [{ x: cx, y: cy, inDx: 0, inDy: 0, outDx: 10, outDy: 0 }, { x: cx + 40, y: cy + 20, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: false,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
    }
}

function mount(): { bridge: () => GraphCommandBridge; log: NodeGraphAction[] } {
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 300, 300), createGraphNode({ type: "blur", id: "bl", x: 600, y: 120 })],
        connections: [],
        annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1")] },
    }
    const log: NodeGraphAction[] = []
    let bridge: GraphCommandBridge | null = null
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} activeDesignTool={null}
        onBridgeReady={(b) => { if (b) bridge = b }} />)
    advanceFrames(3)
    flushAll()
    if (!bridge) throw new Error("bridge")
    return { bridge: () => bridge!, log }
}

const lastSetGraph = (log: NodeGraphAction[]) =>
    log.filter((a): a is Extract<NodeGraphAction, { type: "setGraph" }> => a.type === "setGraph").pop()

describe("Convert to Subgraph keeps the level's Frame drawings", () => {
    test("the graph Convert hands the App still holds the Frame's path", () => {
        const { bridge, log } = mount()
        // Liveness: the path is on the board.
        expect(elementExists("vector-path-m1")).toBe(true)
        const r = bridge().convertNodesToSubgraph(["bl"])
        flushAll()
        expect(r.ok).toBe(true)
        const set = lastSetGraph(log)
        expect(set?.graph.nodes.some(n => n.type === "subgraph") ?? false).toBe(true)
        expect((set?.graph.annotations?.paths ?? []).map(p => p.id).join(",") || "none").toBe("m1")
        // And the board still draws it.
        expect(elementExists("vector-path-m1")).toBe(true)
    })
})

// The App's level through a setGraph that rebuilds only nodes

interface SyncApi { sync: UseGraphPipelineSyncResult; graphRef: { current: Graph } }

/** The production useGraphPipelineSync; its own setGraph dispatches loop back
 *  into it, as the board's do in the App. */
function SyncHarness({ initial, onReady }: { initial: Graph; onReady: (api: SyncApi) => void }) {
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
        onReady({ sync, graphRef })
    })
    return <View testID="convert-frames-sync-harness" style={{ width: 4, height: 4 }} />
}

describe("a setGraph that rebuilds only nodes keeps the level's Frame drawings", () => {
    test("a code node's directive sync: the App's level keeps the Frame's path", () => {
        const js = createGraphNode({ type: "javascript", id: "js1", x: 600, y: 120 })
        // A directive the node's ports do not have yet: the sync rebuilds them.
        js.params = { ...(js.params as Record<string, unknown>), code: "//@input float gain\nexport function setup() {}\n" }
        const initial: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300), js],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", 150, 150, "vf1")] },
        }
        let api: SyncApi | null = null
        mountTestHarness(<SyncHarness initial={initial} onReady={(a) => { api = a }} />)
        flushAll()
        const before = api!.graphRef.current
        api!.sync.handleAction({ type: "nodeButtonPress", nodeId: "js1", nodeType: "javascript", buttonKey: "syncManifest" } as NodeGraphAction)
        flushAll()
        // Liveness: the sync rebuilt the level (a new graph, the new input).
        expect(api!.graphRef.current !== before).toBe(true)
        expect(api!.graphRef.current.nodes.find(n => n.id === "js1")?.inputs.some(p => p.id.includes("gain")) ?? false).toBe(true)
        expect((api!.graphRef.current.annotations?.paths ?? []).map(p => p.id).join(",") || "none").toBe("m1")
    })
})
