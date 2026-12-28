// Image-instance redo-after-paint: a pipeline-level invariant.
//
// The user-reported sequence, at the pipeline level:
//   1. Wire Noise → Image
//   2. Alt-drag Image to create Instance
//   3. Disconnect (Noise → Image)
//   4. Paint a stroke on Image
//   5. Cmd+Z all the way to empty board
//   6. Cmd+Shift+Z all the way back to the stroke showing
//
// Verified (pipeline layer only):
//   • Noise's pipeline output texture stays alive with alpha=255 across the
//     whole undo/redo cycle (a standalone generator with no upstream: nothing
//     in the sequence should invalidate its output).
//   • src and inst pipeline outputs remain present.
//   • assertGraphPipelineSync-style invariants hold (React state vs pipeline
//     mirror layer ids).
//
// NOT covered:
//   • The native canvas session's compositeTextureId path ImageNode uses
//     during active strokes (indirectly covered by the bug-d harness).
//   • Display-layer rebinding via NodePreview's registerNativeBinding after
//     undo/redo (JS cannot observe `setTextureId` calls on the native Image
//     element).
//
// The harness exposes undo/redo and mirrors production's `handleGraphReset`
// (full setPipelineGraph with phantom re-injection after each undo/redo), so
// it runs the code paths production does.

import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, flushAll, click,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphNode, ToolMode } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, syncSingleNodeSharedState } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { initializeLayers } from "../src/nodes"
import {
    getInstancePhantomConnection,
    getInstancePhantomConnections,
} from "../src/graph-model"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"

// Mocked-time settle for App-tick-pumped work (paint composite / synchronous
// engine.execute). Replaces `await new Promise(r => setTimeout(r, N))`: a real
// timer starves under CPU load and blows the test budget (#412 round 2 / #418
// sweep), while advanceTime is iteration-bounded + starvation-immune.
async function settle(ms = 60) {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

const emptyRegistry = new CommandRegistry<{}>()

interface HarnessApi {
    pipe: UsePipelineResult
    dispatch: (action: NodeGraphAction) => void
    undo: () => void
    redo: () => void
    canUndo: () => boolean
    canRedo: () => boolean
    getGraph: () => Graph
    nativeCompositeFor: (nodeId: string) => string | null
}

function makeImageNode(id: string, instanceOf?: string): GraphNode {
    const node = createGraphNode({ type: "image", id, x: 300, y: 200 })
    if (instanceOf) node.instanceOf = instanceOf
    return node
}

function makeNoiseNode(id: string): GraphNode {
    return createGraphNode({ type: "noise", id, x: 50, y: 200 })
}

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

function samplePixel(textureId: string, x: number, y: number)
    : { r: number; g: number; b: number; a: number } | null {
    if (!magerie.gpu.readbackTexture) return null
    const back = magerie.gpu.readbackTexture(textureId)
    if (!back) return null
    const i = (y * back.width + x) * 4
    return { r: back.data[i], g: back.data[i + 1], b: back.data[i + 2], a: back.data[i + 3] }
}

// Cheap content fingerprint — for #199 (compositor texture-id reuse),
// "id changed" no longer signals "content changed". Sample 5 spots.
function pixelFingerprint(textureId: string): string {
    const spots: Array<[number, number]> = [[8, 8], [16, 16], [32, 32], [48, 48], [56, 56]]
    return spots.map(([x, y]) => {
        const p = samplePixel(textureId, x, y)
        return p ? `${p.r},${p.g},${p.b},${p.a}` : "null"
    }).join("|")
}

function Harness({ initialGraph, onReady }: {
    initialGraph: Graph
    onReady: (api: HarnessApi) => void
}) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setTool] = useState<ToolMode>("select")

    // Mirror production's setPipelineGraph wrapper (useGraphPipelineSync.ts in
    // js/src/app): re-inject phantoms + sync instance shared state. Both halves
    // matter: phantoms keep the pipeline connections matching React topology,
    // and the instance-state sync drives every node definition's
    // `getInstanceSharedState`. Skipping either misses whole bug classes (the
    // snapshotTextureId refcount imbalance fixed by 1fe15438 lived in
    // `getInstanceSharedState`).
    const setPipelineGraph = useCallback((nodes: ExecutableNode[], connections: Graph["connections"]) => {
        const phantoms = getInstancePhantomConnections(nodes as unknown as GraphNode[])
        pipe.setGraph(nodes, [...connections, ...phantoms])
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [pipe])

    const postApply = useCallback((action: NodeGraphAction, graph: Graph, priorGraph: Graph): Graph => {
        const isInImagePort = (p: string) => p === "in-image" || p.endsWith("-in-image")
        const replace = (g: Graph, nid: string): Graph => {
            const n = g.nodes.find(x => x.id === nid)
            if (!n || n.type !== "image") return g
            const { layers, activeLayerId } = initializeLayers()
            return { ...g, nodes: g.nodes.map(x => x.id === nid ? { ...x, params: { ...x.params, layers, activeLayerId } } : x) }
        }
        if (action.type === "addConnection" || action.type === "replaceConnection" || action.type === "addNodeWithConnection") {
            if (isInImagePort(action.connection.toPortId)) {
                graph = replace(graph, action.connection.toNodeId)
            }
        }
        if (action.type === "removeConnections") {
            const removed = new Set(action.connectionIds)
            const orphans = new Set<string>()
            for (const c of priorGraph.connections) {
                if (removed.has(c.id) && isInImagePort(c.toPortId)) orphans.add(c.toNodeId)
            }
            for (const id of orphans) {
                const stillWired = graph.connections.some(c => c.toNodeId === id && isInImagePort(c.toPortId))
                if (!stillWired) graph = replace(graph, id)
            }
        }
        return graph
    }, [])

    const onActionApplied = useCallback((action: NodeGraphAction, finalGraph: Graph) => {
        switch (action.type) {
            case "addNode": {
                pipe.addNode(toExec(action.node))
                // Mirror production (index.tsx:1389): incremental adds bypass
                // the full setPipelineGraph rebuild, so sync shared state for
                // the new node explicitly. WITHOUT this, instance-state
                // propagation only fires at full setGraph time and the
                // snapshotTextureId-style refcount bugs slip past.
                syncSingleNodeSharedState(
                    action.node,
                    finalGraph.nodes,
                    pipe.getNodeInstanceState,
                    pipe.setNodeInstanceState,
                )
                const nodesById = new Map(finalGraph.nodes.map(n => [n.id, n]))
                const phantom = getInstancePhantomConnection(action.node, nodesById)
                if (phantom) pipe.addConnection(phantom)
                break
            }
            case "removeNodes": {
                for (const id of action.nodeIds) pipe.removeNode(id)
                break
            }
            case "addConnection": {
                pipe.addConnection(action.connection)
                const conn = action.connection
                if (conn.toPortId === "in-image" || conn.toPortId.endsWith("-in-image")) {
                    const node = finalGraph.nodes.find(n => n.id === conn.toNodeId)
                    if (node?.type === "image" && node.params) {
                        const p = node.params as Record<string, unknown>
                        pipe.updateNodeParams(conn.toNodeId, {
                            layers: p.layers,
                            activeLayerId: p.activeLayerId,
                        } as Record<string, unknown>)
                    }
                }
                break
            }
            case "removeConnections": {
                for (const id of action.connectionIds) pipe.removeConnection(id)
                for (const node of finalGraph.nodes) {
                    if (node.type !== "image" || !node.params) continue
                    const p = node.params as Record<string, unknown>
                    pipe.updateNodeParams(node.id, {
                        layers: p.layers,
                        activeLayerId: p.activeLayerId,
                    } as Record<string, unknown>)
                }
                break
            }
            case "paramChange": {
                pipe.updateNodeParams(action.nodeId, {
                    [action.paramKey]: action.value,
                } as Record<string, unknown>)
                break
            }
        }
    }, [pipe])

    const { graph, handleAction, undo, redo, actionLog } = useGraphActions(initialGraph, {
        onActionApplied,
        postApply,
    })

    const graphRef = useRef(graph)
    graphRef.current = graph

    // Production index.tsx mirrors: on undo/redo, do a full
    // setPipelineGraph(managedGraph) so the engine catches up with the
    // restored React state. Tracked via a ref bumped before undo/redo.
    const isUndoRedoRef = useRef(false)
    useEffect(() => {
        if (!isUndoRedoRef.current) return
        isUndoRedoRef.current = false
        setPipelineGraph(graph.nodes.map(toExec), graph.connections)
    }, [graph, setPipelineGraph])

    const nativeCompositeFor = useCallback((nodeId: string): string | null => {
        if (typeof magerie === "undefined") return null
        const el = magerie.findElementByTestId?.("debug-native-canvas-ids")
        if (!el) return null
        const text = el.getText() || "{}"
        let map: Record<string, string>
        try { map = JSON.parse(text) } catch { return null }
        const canvasId = map[nodeId]
        if (!canvasId || !magerie.canvas) return null
        const handle = magerie.canvas.get(canvasId)
        if (!handle) return null
        return handle.compositeTextureId() || null
    }, [])

    useEffect(() => {
        const phantoms = getInstancePhantomConnections(initialGraph.nodes)
        pipe.setGraph(initialGraph.nodes.map(toExec), [...initialGraph.connections, ...phantoms])
        const api: HarnessApi = {
            pipe,
            dispatch: (action) => { handleAction(action) },
            undo: () => { isUndoRedoRef.current = true; undo() },
            redo: () => { isUndoRedoRef.current = true; redo() },
            canUndo: () => actionLog.getState().canUndo,
            canRedo: () => actionLog.getState().canRedo,
            getGraph: () => graphRef.current,
            nativeCompositeFor,
        }
        onReady(api)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <Pressable testID="set-tool-select" onPress={() => setTool("select")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graph}
                                actionLog={actionLog}
                                toolMode={tool}
                                onAction={handleAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                onPaintStroke={(nodeId, paintVersion) => {
                                    // TRANSIENT, mirroring production: index.tsx routes
                                    // onPaintStroke through the pipeline-sync path, NOT
                                    // history. This also fires from inside paint-action
                                    // reverts, where a recording dispatch is an append
                                    // during undo playback (refused by the #497 guard).
                                    handleAction({
                                        type: "paramChange",
                                        nodeId, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true,
                                    })
                                    for (const n of graphRef.current.nodes) {
                                        if (n.instanceOf === nodeId) {
                                            handleAction({
                                                type: "paramChange",
                                                nodeId: n.id, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true,
                                            })
                                        }
                                    }
                                }}
                                onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                    const key = stateKey ?? "paintCanvasTextureId"
                                    pipe.setNodeInstanceState(nodeId, key, textureId)
                                    for (const n of graphRef.current.nodes) {
                                        if (n.instanceOf === nodeId) {
                                            pipe.setNodeInstanceState(n.id, key, textureId)
                                        }
                                    }
                                }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("Image-instance redo-after-paint — user-reported repro", () => {
    test("addNode-all → wire → instance → disconnect → stroke → undo to truly empty → redo: Noise must NOT go transparent", async () => {
        // Production-faithful repro: start with an EMPTY graph and
        // dispatch addNode for every node. "Cmd+Z to empty" in the user's
        // scenario undoes the addNodes too, so redo has to recreate them
        // via the tombstone-restore path. Pre-seeding in initialGraph (as
        // earlier versions of this test did) sidesteps that path and the
        // bug stays hidden.
        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await settle(60)

        // (1a) Add Noise
        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute()
        advanceFrames(3)


        // (1b) Add Image (src)
        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute()
        advanceFrames(3)

        // (2) Wire Noise → Image
        api!.dispatch({
            type: "addConnection",
            connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)

        // (3) Alt-drag → Instance
        api!.dispatch({ type: "addNode", node: makeImageNode("inst", "src") })
        await api!.pipe.execute()
        advanceFrames(3)

        // (4) Disconnect
        api!.dispatch({ type: "removeConnections", connectionIds: ["w1"] })
        await api!.pipe.execute()
        advanceFrames(3)
        flushAll()

        // (5) Paint a real stroke on src
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        let strokeErr: unknown = null
        try { paintStrokeOnNode("src", 40, 0, { steps: 5 }) } catch (e) { strokeErr = e }
        expect(strokeErr).toBe(null)

        advanceFrames(5)
        await api!.pipe.execute()
        await settle(100)
        flushAll()

        // Sample Noise + src + inst output BEFORE the undo/redo dance.
        const noisePre = api!.pipe.getNodeOutput("noise", "out-image")
        const noiseTexPre = noisePre?.type === "image" ? noisePre.handle.textureId : null
        const noiseFpPre = noiseTexPre ? pixelFingerprint(noiseTexPre) : null
        expect(noiseTexPre && magerie.gpu.hasTexture(noiseTexPre)).toBe(true)

        // (6) Cmd+Z all the way to truly empty (no nodes)
        click("set-tool-select")
        flushAll()
        let undoSteps = 0
        const maxSteps = 30 // safety cap
        while (undoSteps < maxSteps && api!.canUndo()) {
            api!.undo()
            flushAll()
            advanceFrames(2)
            undoSteps++
            await api!.pipe.execute()
            await settle(30)
        }
        // We should be back at the initial graph: 0 nodes, 0 connections.
        const emptyState = api!.getGraph()
        expect(emptyState.connections.length).toBe(0)
        expect(emptyState.nodes.length).toBe(0)

        // (7) Cmd+Shift+Z all the way back
        let redoSteps = 0
        while (redoSteps < maxSteps && api!.canRedo()) {
            api!.redo()
            flushAll()
            advanceFrames(2)
            redoSteps++
            await api!.pipe.execute()
            await settle(30)
        }

        await api!.pipe.execute()
        await settle(100)
        flushAll()

        // ASSERTIONS
        // After redo to the stroke-showing state:
        //   • Noise's output texture should be opaque (NOT transparent).
        //   • src and inst should hold real textures.

        const noisePost = api!.pipe.getNodeOutput("noise", "out-image")
        const srcPost = api!.pipe.getNodeOutput("src", "out-image")
        const instPost = api!.pipe.getNodeOutput("inst", "out-image")

        const noiseTexPost = noisePost?.type === "image" ? noisePost.handle.textureId : null
        const srcTexPost = srcPost?.type === "image" ? srcPost.handle.textureId : null
        const instTexPost = instPost?.type === "image" ? instPost.handle.textureId : null

        expect(noisePost?.type).toBe("image")
        expect(srcPost?.type).toBe("image")
        expect(instPost?.type).toBe("image")
        expect(noiseTexPost && magerie.gpu.hasTexture(noiseTexPost)).toBe(true)
        expect(srcTexPost && magerie.gpu.hasTexture(srcTexPost)).toBe(true)
        expect(instTexPost && magerie.gpu.hasTexture(instTexPost)).toBe(true)

        // Bug symptom: Noise preview transparent. Sample multiple spots.
        if (noiseTexPost) {
            for (const [x, y] of [[8, 8], [16, 16], [32, 32], [48, 48], [56, 56]] as const) {
                const px = samplePixel(noiseTexPost, x, y)
                if (px) {
                    expect(px.a).toBe(255)
                }
            }
            // Content invariant: post-redo, Noise content should match
            // pre-undo content (it's a deterministic generator with
            // unchanged params, so any pixel drift is the alias bug).
            if (noiseFpPre) {
                const noiseFpPost = pixelFingerprint(noiseTexPost)
                expect(noiseFpPost).toBe(noiseFpPre)
            }
        }

        // Bug symptom: Image-and-Instance share a texture with Noise (alias).
        if (noiseTexPost && srcTexPost) {
            const px = samplePixel(noiseTexPost, 32, 32)
            if (px) {
                expect(px.a).toBe(255)
            }
        }

        // ON-SCREEN PIXEL VERIFICATION
        // User reports "Noise preview turns transparent (checker pattern)"
        // even though the pipeline texture is alive + opaque (asserted
        // above). Read the actual rendered pixel at noise's preview
        // location to catch a render-layer divergence.
        magerie.forceRender()
        const noisePreviewEl = magerie.findElementByTestId?.("node-preview-noise")
        if (noisePreviewEl) {
            // A picture, not the empty preview: its "No output" text alone
            // has more than two colours.
            expect(magerie.findElementByTestId?.("node-preview-image-noise"), "the Noise preview draws a picture").toBeTruthy()
            const rect = noisePreviewEl.getScreenRect()
            // Sample center of preview. If checker bg shows through,
            // alpha will reflect the checker pattern (still 255 but
            // alternating colors). Better signal: sample multiple points
            // and check we get NON-uniform values (noise has texture),
            // not the uniform-ish checker.
            const samples: Array<{ r: number; g: number; b: number; a: number }> = []
            const cx = Math.floor(rect.x + rect.width / 2)
            const cy = Math.floor(rect.y + rect.height / 2)
            for (let dy = -8; dy <= 8; dy += 4) {
                for (let dx = -8; dx <= 8; dx += 4) {
                    const p = magerie.readPixel(cx + dx, cy + dy)
                    if (p) samples.push(p)
                }
            }
            // At least one sample should be non-checker (noise content): the
            // checker has two values only (CHECKER_LIGHT_RGBA and
            // CHECKER_DARK_RGBA), and noise varies per pixel.
            const uniqueColors = new Set(samples.map(p => `${p.r},${p.g},${p.b}`))
            // Diagnostic — surface the actual sampled values if the assert fails.
            // (Throw with the values rather than a generic message so the
            // test runner shows what was observed.)
            if (uniqueColors.size <= 2) {
                throw new Error(
                    `Noise preview rendered as checker (only ${uniqueColors.size} unique colors): ` +
                    [...uniqueColors].join(" | ") +
                    ` — pipeline says noiseTex=${noiseTexPost}, alive=${magerie.gpu.hasTexture(noiseTexPost!)}`
                )
            }
            expect(uniqueColors.size).toBeGreaterThan(2)
        }
    })
})
