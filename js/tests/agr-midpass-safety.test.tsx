// AGR P3.0 — mid-pass safety net (#305, spec C1/C2 risk class 1fe15438)
//
// Pins today's SINGLE-THREADED sliced-epoch behavior for the three user
// actions that will race the eval thread once P3 moves the execute pass
// off-main: painting, undo, and save, each landing while an epoch is
// mid-flight (sliceBudgetMs: 0 → one node per slice, so a long filter
// chain keeps the epoch open across many frames).
//
// These tests MUST be green before the threading change lands and stay
// green after it. They drive the production wiring:
// real NodeGraph + usePipeline + useGraphActions + the shared
// instance-state sync helpers, real brush strokes via pointer events,
// pixel-level readback assertions.

import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, flushAll, click, settle, wallSleep,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphNode, ToolMode } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, syncSingleNodeSharedState } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { getInstancePhantomConnection, getInstancePhantomConnections } from "../src/graph-model"
import { createDocument, openDocument } from "../src/document"
import { bakePaintedTextures } from "../src/app"
import { getFS } from "../src/fs"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()

// Helpers

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string) {
    return {
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId,
        fromPortId: fromPort,
        toNodeId: toId,
        toPortId: toPort,
    }
}

// img (paintable, on-screen) feeding a long alternating blur/invert chain.
// 8 filters → a fully-dirty epoch spans ≥9 one-node slices ≈ 9 frames,
// a wide deterministic window for mid-pass actions.
const CHAIN_LEN = 8
function buildGraph(): Graph {
    const img = createGraphNode({ type: "image", id: "img", x: 80, y: 200 })
    const nodes: GraphNode[] = [img]
    const connections = []
    let prevId = "img"
    for (let i = 1; i <= CHAIN_LEN; i++) {
        const id = `f${i}`
        const node = createGraphNode({ type: i % 2 === 1 ? "blur" : "invert", id, x: 80 + i * 240, y: 200 })
        nodes.push(node)
        connections.push(connect(prevId, "out-image", id, "in-image"))
        prevId = id
    }
    return { nodes, connections }
}

interface Readback { data: Uint8Array; width: number; height: number }

// RGBA fingerprint of the horizontal center band of a texture — the
// stroke crosses the node center, which maps to the texture center under
// the contain transform. The default canvas is already fully opaque, so
// alpha counting is blind to strokes; content comparison is not.
function centerBandFingerprint(textureId: string | null): string {
    if (!textureId || !magerie.gpu.readbackTexture) return "no-texture"
    const tex = magerie.gpu.readbackTexture(textureId) as Readback | null
    if (!tex) return "no-readback"
    const parts: string[] = []
    const yMid = Math.floor(tex.height / 2)
    for (let y = yMid - 4; y <= yMid + 4; y += 2) {
        if (y < 0 || y >= tex.height) continue
        for (let x = 0; x < tex.width; x += 8) {
            const i = (y * tex.width + x) * 4
            parts.push(`${tex.data[i]},${tex.data[i + 1]},${tex.data[i + 2]},${tex.data[i + 3]}`)
        }
    }
    return parts.join("|")
}

function imgOutputTextureId(pipe: UsePipelineResult): string | null {
    const out = pipe.getNodeOutput("img", "out-image")
    return out?.type === "image" ? out.handle.textureId : null
}

// Harness — mirrors production wiring (index.tsx)

interface HarnessApi {
    pipe: UsePipelineResult
    dispatch: (action: NodeGraphAction) => void
    undo: () => void
    canUndo: () => boolean
    getGraph: () => Graph
}

function Harness({ initialGraph, onReady }: {
    initialGraph: Graph
    onReady: (api: HarnessApi) => void
}) {
    // autoExecute + tiny debounce → the NATIVE scheduler (RequestExecution/
    // Tick) drives sliced epochs exactly as production does; sliceBudgetMs 0
    // pins one node per slice for a deterministic mid-pass window.
    const pipe = usePipeline({ autoExecute: true, debounceMs: 10, sliceBudgetMs: 0 })
    const [tool, setTool] = useState<ToolMode>("select")

    const setPipelineGraph = useCallback((nodes: ExecutableNode[], connections: Graph["connections"]) => {
        const phantoms = getInstancePhantomConnections(nodes as unknown as GraphNode[])
        pipe.setGraph(nodes, [...connections, ...phantoms])
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [pipe])

    const onActionApplied = useCallback((action: NodeGraphAction, finalGraph: Graph) => {
        switch (action.type) {
            case "addNode": {
                pipe.addNode(toExec(action.node))
                syncSingleNodeSharedState(
                    action.node, finalGraph.nodes,
                    pipe.getNodeInstanceState, pipe.setNodeInstanceState,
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
                break
            }
            case "removeConnections": {
                for (const id of action.connectionIds) pipe.removeConnection(id)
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

    const { graph, handleAction, undo, actionLog } = useGraphActions(initialGraph, {
        onActionApplied,
    })

    const graphRef = useRef(graph)
    graphRef.current = graph

    // Production mirror: undo/redo does a full setPipelineGraph reset.
    const isUndoRedoRef = useRef(false)
    useEffect(() => {
        if (!isUndoRedoRef.current) return
        isUndoRedoRef.current = false
        setPipelineGraph(graph.nodes.map(toExec), graph.connections)
    }, [graph, setPipelineGraph])

    useEffect(() => {
        const phantoms = getInstancePhantomConnections(initialGraph.nodes)
        pipe.setGraph(initialGraph.nodes.map(toExec), [...initialGraph.connections, ...phantoms])
        syncInstanceSharedState(
            initialGraph.nodes.map(toExec),
            pipe.getNodeInstanceState, pipe.setNodeInstanceState,
        )
        onReady({
            pipe,
            dispatch: (action) => { handleAction(action) },
            undo: () => { isUndoRedoRef.current = true; undo() },
            canUndo: () => actionLog.getState().canUndo,
            getGraph: () => graphRef.current,
        })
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
                                    // TRANSIENT, mirroring production: index.tsx
                                    // routes onPaintStroke through the pipeline-
                                    // sync path, NOT history. A recording dispatch
                                    // here fired from inside paint-action reverts
                                    // (performSwap bumps the version) — an append
                                    // during undo playback, now refused by the
                                    // #497 guard.
                                    handleAction({
                                        type: "paramChange",
                                        nodeId, paramKey: "paintVersion", value: paintVersion,
                                        interim: false, transient: true,
                                    })
                                }}
                                onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                    pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                                }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Shared per-test setup

const CHAIN_IDS = Array.from({ length: CHAIN_LEN }, (_, i) => `f${i + 1}`)
const ALL_IDS = ["img", ...CHAIN_IDS]
const LAST = `f${CHAIN_LEN}`

function allClean(pipe: UsePipelineResult): boolean {
    const st = pipe.engine.getState()
    return ALL_IDS.every(id => st.nodeStates.get(id) === "clean")
}

// Every node clean, on wall time scaled by the shard count (#918: a fixed
// 4 s poll read a pass slowed by a load of 47 as never settling). A timeout
// names the nodes still not clean and any errors.
async function settleClean(pipe: () => UsePipelineResult): Promise<void> {
    await settle("every node clean", () => allClean(pipe()), {
        diagnose: () => {
            const st = pipe().engine.getState()
            return {
                notClean: ALL_IDS.filter(id => st.nodeStates.get(id) !== "clean")
                    .map(id => `${id}=${st.nodeStates.get(id) ?? "none"}`).join(" "),
                errors: [...st.errors.keys()].join(" "),
            }
        },
    })
}

function noErrors(pipe: UsePipelineResult): void {
    const st = pipe.engine.getState()
    expect([...st.errors.entries()].map(([k, v]) => `${k}: ${v}`).join("; ")).toBe("")
}

async function mountAndSettle(): Promise<HarnessApi> {
    let api: HarnessApi | null = null
    mountTestHarness(
        <Harness initialGraph={buildGraph()} onReady={(a) => { api = a }} />,
    )
    expect(api).toBeTruthy()
    advanceFrames(3)
    await settleClean(() => api!.pipe)
    noErrors(api!.pipe)
    return api!
}

// Start a long epoch by nudging the chain head, then wait for the
// deterministic mid-pass window: f1 settled, tail still dirty.
let paramNonce = 100
async function openMidPassWindow(api: HarnessApi): Promise<void> {
    api.dispatch({
        type: "paramChange", nodeId: "f1", paramKey: "radius",
        value: ++paramNonce % 30 + 1, interim: false,
    })
    flushAll()
    await settle("st.get('f1') === 'clean' && st.get(LAST) === 'dirty'", () => {
        const st = api.pipe.engine.getState().nodeStates
        return st.get("f1") === "clean" && st.get(LAST) === "dirty"
    })
    // If this fires, the slicing window collapsed and the test is no
    // longer exercising mid-pass behavior — fix the window, don't relax.
}

async function paintCenterStroke(api: HarnessApi): Promise<void> {
    click("set-tool-brush")
    flushAll()
    advanceFrames(2)
    paintStrokeOnNode("img", 60, 0, { steps: 6 })
    advanceFrames(3)
    flushAll()
}

// Tests

describe("AGR P3.0: paint during a sliced epoch", () => {
    test("a stroke committed mid-pass lands in the pipeline output and the chain converges", async () => {
        const api = await mountAndSettle()

        const before = centerBandFingerprint(imgOutputTextureId(api.pipe))

        await openMidPassWindow(api)
        await paintCenterStroke(api)

        // Converge: the stroke's paintVersion bump restarts/extends the
        // epoch (latest wins); everything must settle clean.
        await settleClean(() => api.pipe)
        noErrors(api.pipe)

        // The stroke must be present in img's pipeline output…
        const after = centerBandFingerprint(imgOutputTextureId(api.pipe))
        expect(after).not.toBe(before)

        // …and every chain output must be a live texture (no torn handles
        // from the mid-pass restart).
        for (const id of ALL_IDS) {
            const out = api.pipe.getNodeOutput(id, "out-image")
            expect(out?.type).toBe("image")
            if (out?.type === "image") {
                expect(magerie.gpu.hasTexture(out.handle.textureId)).toBe(true)
            }
        }
    })
})

describe("AGR P3.0: undo while an epoch is mid-flight", () => {
    test("undoing a just-committed stroke mid-pass converges to the pre-stroke state", async () => {
        const api = await mountAndSettle()
        const pristine = centerBandFingerprint(imgOutputTextureId(api.pipe))

        // Paint and let the stroke fully settle so the undo target is the
        // committed stroke, then re-open a mid-pass window and undo the
        // stroke while the chain is re-executing.
        await paintCenterStroke(api)
        await settleClean(() => api.pipe)
        const painted = centerBandFingerprint(imgOutputTextureId(api.pipe))
        expect(painted).not.toBe(pristine)

        click("set-tool-select")
        flushAll()
        await openMidPassWindow(api)

        // The stroke produced up to two log entries (the paint action +
        // the paintVersion paramChange); the window-opener added one more
        // (f1 paramChange). Undo them all mid-pass.
        let undos = 0
        while (api.canUndo() && undos < 6) {
            api.undo()
            flushAll()
            advanceFrames(2)
            undos++
        }
        expect(undos).toBeGreaterThan(0)

        await settleClean(() => api.pipe)
        noErrors(api.pipe)

        // Stroke gone from the pipeline output; chain outputs alive.
        const after = centerBandFingerprint(imgOutputTextureId(api.pipe))
        expect(after).toBe(pristine)
        for (const id of ALL_IDS) {
            const out = api.pipe.getNodeOutput(id, "out-image")
            expect(out?.type).toBe("image")
        }
    })
})

describe("AGR P3.0: save while an epoch is mid-flight", () => {
    test("saveToPath core (bake + save) mid-pass succeeds and the pass still converges", async () => {
        const api = await mountAndSettle()

        // Paint first so there is real canvas data to bake.
        const pristine = centerBandFingerprint(imgOutputTextureId(api.pipe))
        await paintCenterStroke(api)
        await settleClean(() => api.pipe)
        const painted = centerBandFingerprint(imgOutputTextureId(api.pipe))
        expect(painted).not.toBe(pristine)

        await openMidPassWindow(api)

        // Mirror useDocumentSave's saveToPath core (sans dialogs):
        // updateGraph + bakePaintedTextures + gcOrphanAssets + save.
        // Spec C1: save reads the JS document model + committed canvas
        // textures; an in-flight epoch must neither block nor corrupt it.
        const fs = getFS()
        const dir = fs.join(fs.tempDir, `agr-midpass-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        fs.mkdir(dir)
        const docPath = fs.join(dir, "midpass.mage")
        try {
            const created = createDocument(docPath, "Midpass Save")
            expect(created.ok).toBe(true)
            if (!created.ok) return
            const handle = created.value

            handle.updateGraph(graphToDocumentGraph(api.getGraph()))
            bakePaintedTextures(
                api.getGraph(), handle,
                api.pipe.getNodeInstanceState, api.pipe.getNodeInstanceStateKeys,
            )
            handle.gcOrphanAssets()
            const saveResult = handle.save()
            expect(saveResult.ok).toBe(true)

            // The baked stroke is in the .mage.
            const canvasAssets = handle.document.assets.filter(a => a.id.startsWith("canvas-img"))
            expect(canvasAssets.length).toBeGreaterThan(0)
            handle.close()

            // Round-trip: the saved doc reopens with the full graph.
            const reopened = openDocument(docPath)
            expect(reopened.ok).toBe(true)
            if (reopened.ok) {
                expect(reopened.value.document.graph.nodes.length).toBe(ALL_IDS.length)
            }
        } finally {
            await fs.deleteRecursive(dir)
        }

        // The interrupted pass still converges with the stroke intact.
        await settleClean(() => api.pipe)
        noErrors(api.pipe)
        expect(centerBandFingerprint(imgOutputTextureId(api.pipe))).toBe(painted)
    })
})
