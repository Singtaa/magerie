// Bug D end-to-end repro — full production-like stack
//
// Mounts NodeGraph + useGraphActions + usePipeline + the real postApply,
// wires getNodeInstanceState/setNodeInstanceState to the pipeline engine
// (so usePainting's native canvas session and the pipeline executor share
// one source of truth), and drives the user's reported 8-step sequence.
//
// Reads back BOTH the pipeline output AND the native session composite at
// each step to catch divergence.

import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    click,
    watchSettle,
    pointerSequence,
} from "./framework"
import type { StageSnapshot } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphNode, ToolMode } from "../src/node-graph"
import { usePipeline, syncInstanceSharedState, syncSingleNodeSharedState, NativePipelineEngine } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { nodeRegistry, initializeLayers } from "../src/nodes"
import {
    getInstancePhantomConnection,
    getInstancePhantomConnections,
} from "../src/graph-model"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"

const emptyRegistry = new CommandRegistry<{}>()

/** Read an image output's texture id for a DIAGNOSTIC snapshot (#665).
 *
 *  `ImageHandle` does not declare `textureId` in the tests project, and the
 *  predicates in this file reach through it anyway; those reads are
 *  grandfathered in the tests-tsc ratchet. The ratchet only goes down, so new
 *  diagnostic code must not add to that count: it goes through this one narrow
 *  accessor instead of repeating the untyped reach. */
function diagTextureId(out: unknown): string | null {
    const img = out as { type?: string; handle?: { textureId?: string } } | null | undefined
    return img?.type === "image" ? (img.handle?.textureId ?? null) : null
}

/** Poll until `cond` holds, pumping the harness with REAL time passing: the
 *  test drives a real-timer debounced autoExecute and async GPU work, and a
 *  fixed setTimeout wait is too short under full-suite load (#442).
 *
 *  THROWS on expiry, naming `what` and the real time elapsed (#664). It used
 *  to return false, which the BUG C caller turned into a console.warn and an
 *  early return, and the runner scored that GREEN with nothing asserted.
 *
 *  The cap is a TICK COUNT, not milliseconds (#671). `advanceFrames` moves
 *  React, layout and the JS timer clock but not the native pipeline, which
 *  ticks only from `App::Update`, so a millisecond cap measured frames that
 *  stop arriving under load ("gave up after 8383ms (cap 5000ms)" on a full
 *  suite: a poll that was not running). Each iteration now drives a real
 *  scheduler tick, and `tickForTests` returns only once its slice has landed,
 *  so the count a wait needs does not move with load.
 *
 *  60 is measured headroom: on a green run the BUG C test's three waits
 *  converge in 0, 0 and 1 ticks. It still reports before the runner's 30 s
 *  per-test timeout (on the advanceTime clock, so possibly much sooner in
 *  wall time), naming the stage that never advanced. Verified both ways:
 *  green at 0-1 ticks, red with this message when paint is kept from
 *  reaching the pipeline. */
async function pollUntil(
    cond: () => boolean,
    what: string,
    diagnose?: () => StageSnapshot,
    capTicks = 60,
): Promise<void> {
    const start = Date.now()
    const watch = watchSettle(what, diagnose)
    for (let ticks = 0; ; ticks++) {
        pumpOnce()
        if (cond()) return
        if (ticks >= capTicks) {
            pumpOnce()
            if (cond()) return
            // One line: the runner prints only the first line of a failure.
            throw new Error(
                `settle wait gave up after ${capTicks} pipeline ticks (${Date.now() - start}ms)` +
                ` waiting for: ${what} | stage snapshot: ${watch.report()} | ${watch.counters()}`,
            )
        }
        watch.tick(Date.now() - start)
        await new Promise(r => setTimeout(r, 20))
    }
}

/** Every harness mounted in this file, so a pump can tick their pipelines.
 *  Registered by the Harness on ready and dropped on unmount. */
const livePipelines = new Set<NativePipelineEngine>()

/** Run ONE native scheduler tick on an engine.
 *
 *  `handle` is private on NativePipelineEngine; this single narrow accessor is
 *  the only reach-through, the same discipline playback-pipeline.test.tsx uses
 *  for its scheduler-stats reads. */
function tickPipeline(engine: NativePipelineEngine): void {
    const e = engine as unknown as { handle?: { tickForTests?: () => void } }
    e.handle?.tickForTests?.()
}

/** One pump: React + layout + frames, AND a real pipeline tick (#671).
 *  `flushAll` + `advanceFrames` reconcile and advance the JS timer clock;
 *  neither runs `Pipeline::Tick`, which only `App::Update` does, once per
 *  frame the display link delivers. Without the tick every wait here was a
 *  wait for frames, which are what stop arriving under full-suite load. */
function pumpOnce(): void {
    flushAll()
    advanceFrames(2)
    for (const engine of livePipelines) tickPipeline(engine)
}

/** Let `ms` of REAL time pass while pumping the harness, at pollUntil's cadence.
 *
 *  A bare `setTimeout(r, ms)` sleep is #671's BUG C flake: it resolves off
 *  JSRuntime::TickTimers, one App::Update frame at a time, and the pipeline
 *  takes at most one 4 ms execute slice per frame (Pipeline::ExecuteSlice).
 *  So a fixed sleep buys fewer slices as the box gets busier: 200 ms is
 *  plenty on a quiet machine, and under full-suite contention the setup walks
 *  on with no output. Pumping keeps the pipeline advancing for the whole
 *  duration. */
async function pumpRealMs(ms: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < ms) {
        pumpOnce()
        await new Promise(r => setTimeout(r, 20))
    }
    flushAll()
}

// Harness

interface HarnessApi {
    pipe: UsePipelineResult
    dispatch: (action: NodeGraphAction) => void
    getGraph: () => Graph
    /** Read the native session's compositeTextureId for an image node (or null). */
    nativeCompositeFor: (nodeId: string) => string | null
}

// State-sync invariant: catches a graph-state mutation the harness (or
// production) forgets to push to the pipeline. The bug behind it: postApply
// replaced a source image's `params.layers` on disconnect and the brush wrote
// to the new layer id, but `executeWithLayers` kept reading the old one,
// because `removeConnections` did not sync layers to the pipeline. The E2E
// harness had the same omission, so every test passed on a broken production.
//
// Call it after every dispatched action in any harness or test that
// dispatches graph actions. The contract: after an action, the pipeline's
// view of image-node params equals the graph state's. It reads the native
// graph shadow (`magerie.graph.get(...).getNode(...)`), the executor's
// source of truth: a pipeline that never got the update keeps the stale
// params.

function assertGraphPipelineSync(api: HarnessApi, context: string): void {
    if (!magerie.graph) return
    const graphIds = magerie.graph.list?.() ?? []
    if (graphIds.length === 0) return
    const nativeGraph = magerie.graph.get(graphIds[0])
    if (!nativeGraph) return
    const reactState = api.getGraph()
    for (const reactNode of reactState.nodes) {
        if (reactNode.type !== "image" || !reactNode.params) continue
        const reactParams = reactNode.params as Record<string, unknown>
        const reactLayers = reactParams.layers as Array<{ id: string }> | undefined
        if (!reactLayers) continue

        const nativeNode = nativeGraph.getNode(reactNode.id)
        if (!nativeNode) {
            throw new Error(
                `assertGraphPipelineSync (${context}): native graph missing node "${reactNode.id}". ` +
                `React state has it. Did onActionApplied forget to call pipelineAddNode?`,
            )
        }
        const nativeParams = (nativeNode.params ?? {}) as Record<string, unknown>
        const nativeLayers = nativeParams.layers as Array<{ id: string }> | undefined
        const reactActive = reactParams.activeLayerId as string | undefined
        const nativeActive = nativeParams.activeLayerId as string | undefined

        if (!nativeLayers || reactLayers.length !== nativeLayers.length) {
            throw new Error(
                `assertGraphPipelineSync (${context}): image node "${reactNode.id}" layer-count drift. ` +
                `React=${reactLayers.length}, native shadow=${nativeLayers?.length ?? 0}. ` +
                `The action handler dispatched the action but didn't push the post-postApply layers ` +
                `to the pipeline. Add an updateNodeParams({ layers, activeLayerId }) call to that branch.`,
            )
        }
        for (let i = 0; i < reactLayers.length; i++) {
            if (reactLayers[i].id !== nativeLayers[i].id) {
                throw new Error(
                    `assertGraphPipelineSync (${context}): image node "${reactNode.id}" layer[${i}].id drift. ` +
                    `React="${reactLayers[i].id}", native shadow="${nativeLayers[i].id}". ` +
                    `(Brush will write to React's layer id, executeWithLayers will read native's — paint vanishes.) ` +
                    `Fix: add updateNodeParams({ layers, activeLayerId }) to the action handler's "${context}" branch.`,
                )
            }
        }
        if (reactActive !== nativeActive) {
            throw new Error(
                `assertGraphPipelineSync (${context}): image node "${reactNode.id}" activeLayerId drift. ` +
                `React="${reactActive}", native shadow="${nativeActive}". Same fix as layer drift above.`,
            )
        }
    }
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

function Harness({ initialGraph, onReady, autoExecute }: {
    initialGraph: Graph
    onReady: (api: HarnessApi) => void
    autoExecute?: boolean
}) {
    const pipe = usePipeline({
        autoExecute: autoExecute ?? false,
        debounceMs: autoExecute ? 100 : 0,
    })
    const [tool, setTool] = useState<ToolMode>("select")
    const actionLog = useRef(new ActionLog())

    // postApply — same as production.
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

    // Action handler — mirrors index.tsx's onActionApplied for the actions
    // this test cares about.
    const onActionApplied = useCallback((action: NodeGraphAction, finalGraph: Graph) => {
        switch (action.type) {
            case "addNode": {
                pipe.addNode(toExec(action.node))
                // Mirror production (index.tsx `handleNodeGraphAction`):
                // sync shared state for the new node so it executes immediately
                // without waiting for the next full setPipelineGraph. Skipping
                // this misses the propagation paths in each node definition's
                // `getInstanceSharedState` — and that's exactly where the
                // snapshotTextureId refcount imbalance lived (1fe15438).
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
                // Mirror App's handleActionApplied: push postApply's fresh
                // layers to the pipeline for any image that lost its
                // in-image wire. `assertGraphPipelineSync` (called by the
                // wrapped dispatch below) verifies this stays in sync — if
                // a future refactor drops this loop, every BUG D test fails
                // with a clear message naming the missing branch.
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

    const { graph, handleAction } = useGraphActions(initialGraph, {
        onActionApplied,
        postApply,
    })

    const graphRef = useRef(graph)
    graphRef.current = graph

    // Track NodeGraph's nativeSessionsRef indirectly via a debug element it
    // writes (the same one paint-flow-integration uses).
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

    // Initial pipeline push + ready-signal.
    useEffect(() => {
        const phantoms = getInstancePhantomConnections(initialGraph.nodes)
        const executableNodes = initialGraph.nodes.map(toExec)
        pipe.setGraph(executableNodes, [...initialGraph.connections, ...phantoms])
        // Production wraps setPipelineGraph with this sync (index.tsx:744).
        // Mirror it here so per-node-definition state propagation
        // (getInstanceSharedState) is exercised by every test.
        syncInstanceSharedState(executableNodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        // Wrap dispatch so every test using this harness auto-runs the
        // graph-vs-pipeline invariant after each action. Drift fails the
        // test loudly with a message that names the violating action and
        // node, instead of silently passing while production breaks.
        const api: HarnessApi = {
            pipe,
            dispatch: (() => {
                const wrapped: HarnessApi["dispatch"] = (action) => {
                    handleAction(action)
                    assertGraphPipelineSync(api, action.type)
                }
                return wrapped
            })(),
            getGraph: () => graphRef.current,
            nativeCompositeFor,
        }
        onReady(api)
        // Register for pumpOnce's scheduler ticks (#671), and drop on unmount:
        // a stale engine here would be ticked after release.
        livePipelines.add(pipe.engine)
        return () => { livePipelines.delete(pipe.engine) }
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
                                actionLog={actionLog.current}
                                toolMode={tool}
                                onAction={handleAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                onPaintStroke={(nodeId, paintVersion) => {
                                    // Mirror App's handlePaintStroke: bump
                                    // paintVersion on source AND any instances
                                    // so the pipeline re-executes and the
                                    // phantom-fed instance reflects the new
                                    // paint.
                                    // TRANSIENT, mirroring production (see the
                                    // agr-midpass-safety harness note): fires from
                                    // inside paint-action reverts too — a recording
                                    // dispatch there is refused by the #497 guard.
                                    handleAction({
                                        type: "paramChange",
                                        nodeId,
                                        paramKey: "paintVersion",
                                        value: paintVersion,
                                        interim: false,
                                        transient: true,
                                    })
                                    for (const n of graphRef.current.nodes) {
                                        if (n.instanceOf === nodeId) {
                                            handleAction({
                                                type: "paramChange",
                                                nodeId: n.id,
                                                paramKey: "paintVersion",
                                                value: paintVersion,
                                                interim: false,
                                                transient: true,
                                            })
                                        }
                                    }
                                }}
                                onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                    // Mirror App's handleRegisterPaintCanvas EXACTLY: write
                                    // the paint canvas to the source's state AND propagate
                                    // to every local instance of the source.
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

// Test

function samplePixel(textureId: string, x: number, y: number)
    : { r: number; g: number; b: number; a: number } | null {
    if (!magerie.gpu.readbackTexture) return null
    const back = magerie.gpu.readbackTexture(textureId)
    if (!back) return null
    const i = (y * back.width + x) * 4
    return { r: back.data[i], g: back.data[i + 1], b: back.data[i + 2], a: back.data[i + 3] }
}

describe("BUG D E2E repro — full stack (useGraphActions + usePipeline + NodeGraph)", () => {
    test("MINIMAL: wire → disconnect → re-wire (no paint, no instance) — all three nodes stay alive", async () => {
        // Strip the user's flow to the bare minimum: just toggle the wire
        // twice. If anything in postApply / pipeline / native-session sync
        // is corrupting Noise's output through repeated layer-reset cycles,
        // this should catch it.
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // Wire.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)

        // Disconnect.
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await api!.pipe.execute()
        advanceFrames(3)

        // Re-wire.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-2", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)
        await new Promise(r => setTimeout(r, 60))

        const noiseOut = api!.pipe.getNodeOutput("noise", "out-image")
        const srcOut = api!.pipe.getNodeOutput("src", "out-image")

        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null

        expect(noiseTex && magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(srcTex && magerie.gpu.hasTexture(srcTex)).toBe(true)
        expect(srcTex).toBe(noiseTex)  // src is upstream pass-through

        // Noise pixel must be opaque.
        if (noiseTex) {
            const px = samplePixel(noiseTex, 32, 32)
            expect(px?.a).toBe(255)
        }
    })

    test("DIAGNOSTIC: phantom connection IS visible to native downstreamNodes walk", () => {
        // Sanity check: when we inject a phantom src→inst connection at the
        // pipeline layer, the native GraphCore's downstream walk must
        // include `inst`. If it doesn't, our `markTransitiveDownstreamDirty`
        // dirty-marks miss the instance and Bug C resurfaces.
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const inst = makeImageNode("inst", "src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source, inst], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)

        // boundGraphId reads the pipeline's underlying GraphCore handle.
        // Read downstream of "src" — must include "inst" (via the phantom
        // src.out-image → inst.in-image injected at instance creation).
        const eng = api!.pipe as unknown as { engine?: { handle?: { boundGraphId: () => string | null } } }
        const handle = eng.engine?.handle
        // The pipe's underlying handle is on a private field; fall back to
        // reading magerie.graph directly. The pipeline binds to the root
        // graph in production, so `getRootGraphId`-equivalent works here.
        const graphIds = magerie.graph?.list?.() ?? []
        expect(graphIds.length).toBeGreaterThan(0)
        const g = magerie.graph!.get(graphIds[0])
        if (!g) throw new Error(`magerie.graph.get(${graphIds[0]}) returned nothing for a listed graph`)

        const downOfSrc = g.downstreamNodes("src", true)
        expect(downOfSrc.includes("inst")).toBe(true)
    })

    test("BASELINE: real brush stroke on a fresh image actually paints", async () => {
        // If this fails, the harness is misconfigured for brush input and
        // every other REAL-BRUSH test below is silently skipping its
        // propagation assertion. Catch that here.
        const source = makeImageNode("src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [source], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // Seed bottom-layer bootstrap (paint-flow-integration does this in
        // beforeEach — without it the native session has no anchor texture
        // to start strokes from).
        const bottomLayer = (source.params as { layers: Array<{ id: string }> }).layers[0]
        const whiteTex = magerie.gpu.createBlankTexture(1024, 1024, 1, 1, 1, 1)
        api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${bottomLayer.id}`, whiteTex)
        advanceFrames(2)

        const pre = api!.pipe.getNodeOutput("src", "out-image")
        const preTex = pre?.type === "image" ? pre.handle.textureId : null

        const srcEl = magerie.findElementByTestId("node-src")
        if (!srcEl) throw new Error("node-src not found")
        const r = srcEl.getScreenRect()
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }])
        pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 20 }])
        advanceFrames(2)
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        paintStrokeOnNode("src", 40, 0, { steps: 5 })
        advanceFrames(5)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 100))

        const post = api!.pipe.getNodeOutput("src", "out-image")
        const postTex = post?.type === "image" ? post.handle.textureId : null
        expect(postTex).not.toBe(null)

        // Either id changed (re-execute) OR pixels differ (in-place native
        // composite refresh). Both are valid signals that paint landed.
        let changed = false
        if (preTex && postTex && preTex !== postTex) changed = true
        if (!changed && preTex && postTex && magerie.gpu.readbackTexture) {
            const a = magerie.gpu.readbackTexture(preTex)
            const b = magerie.gpu.readbackTexture(postTex)
            if (a && b) {
                for (let i = 0; i < Math.min(a.data.length, b.data.length); i += 4) {
                    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) {
                        changed = true
                        break
                    }
                }
            }
        }
        if (!changed) {
            throw new Error(
                "BASELINE FAILED: brush stroke produced no observable change on the source. " +
                "The harness can't drive paint — the BUG C E2E test below is silently passing."
            )
        }
    })

    test("PRODUCTION-MODE REAL BRUSH BUG C: autoExecute=true matches production pipeline timing", async () => {
        // Production runs with autoExecute=true + debounceMs=100. My
        // engine-level tests use autoExecute=false + manual execute() —
        // maybe the bug only shows up under the production timing.
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const inst1 = makeImageNode("inst1", "src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source, inst1], connections: [] }}
                onReady={(a) => { api = a }}
                autoExecute={true}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await pumpRealMs(200)  // initial autoExecute

        // Wire + disconnect.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await pumpRealMs(200)
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await pumpRealMs(200)

        function pixelsDiffer(aId: string, bId: string): boolean {
            if (!magerie.gpu.readbackTexture) return false
            const a = magerie.gpu.readbackTexture(aId)
            const b = magerie.gpu.readbackTexture(bId)
            if (!a || !b) return false
            for (let i = 0; i < Math.min(a.data.length, b.data.length); i += 4) {
                if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) return true
            }
            return false
        }

        // The setup must have settled before a baseline means anything. If it
        // has not, wait for it rather than capturing a null - pumping, so the
        // pipeline actually advances while we wait.
        await pollUntil(
            () => diagTextureId(api!.pipe.getNodeOutput("src", "out-image")) !== null
                && diagTextureId(api!.pipe.getNodeOutput("inst1", "out-image")) !== null,
            "src and inst1 to have pre-paint outputs (BUG C setup settle, #671)",
            () => ({
                srcTex: diagTextureId(api!.pipe.getNodeOutput("src", "out-image")),
                inst1Tex: diagTextureId(api!.pipe.getNodeOutput("inst1", "out-image")),
            }),
        )

        const inst1Pre = api!.pipe.getNodeOutput("inst1", "out-image")
        const inst1PreTex = inst1Pre?.type === "image" ? inst1Pre.handle.textureId : null
        const srcPre = api!.pipe.getNodeOutput("src", "out-image")
        const srcPreTex = srcPre?.type === "image" ? srcPre.handle.textureId : null

        // LIVENESS GATE (#671). The two predicates below are baseline-relative
        // (`!!(preTex && tex && ...)`), so a NULL baseline makes them false
        // forever: the polls burn their cap and report "the change never
        // propagated" when the setup never produced a baseline, blaming the
        // pipeline for this test's setup. The rule for absence claims:
        // a changed-since-X claim needs X to exist. It also fits #665's
        // signature, every reading a fast pass or a TOTAL non-settle: a
        // permanently false predicate, not a slow pipeline.
        if (!srcPreTex || !inst1PreTex) {
            throw new Error(
                `BUG C baseline never settled: srcPreTex=${srcPreTex} inst1PreTex=${inst1PreTex}. ` +
                "The pre-paint outputs must exist before a changed-since-baseline poll can mean anything."
            )
        }

        // Real paint.
        const srcEl = magerie.findElementByTestId("node-src")
        if (!srcEl) throw new Error("node-src not found")
        const r = srcEl.getScreenRect()
        pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }])
        pointerSequence([{ type: "up", x: r.x + 20, y: r.y + 20 }])
        advanceFrames(2)
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        paintStrokeOnNode("src", 40, 0, { steps: 5 })
        advanceFrames(5)

        // src / inst1 changed-since-pre predicates (re-read each poll tick).
        const srcChangedNow = () => {
            const p = api!.pipe.getNodeOutput("src", "out-image")
            const tex = p?.type === "image" ? p.handle.textureId : null
            return !!(srcPreTex && tex && (tex !== srcPreTex || pixelsDiffer(srcPreTex, tex)))
        }
        const inst1ChangedNow = () => {
            const p = api!.pipe.getNodeOutput("inst1", "out-image")
            const tex = p?.type === "image" ? p.handle.textureId : null
            return !!(inst1PreTex && tex && (tex !== inst1PreTex || pixelsDiffer(inst1PreTex, tex)))
        }

        // Stage snapshot for #665: the predicates above chain four conditions,
        // and any one failing reads as "it never changed". These are the
        // stages in evaluation order (no output, an output of the wrong kind,
        // no texture, a texture that never changed), so a timeout says where
        // the chain stopped. Called only on a slow or failed wait, so its
        // pixel readback costs nothing on the green path.
        const stagesFor = (nodeId: string, preTex: string | null) => (): StageSnapshot => {
            const p = api!.pipe.getNodeOutput(nodeId, "out-image")
            const tex = diagTextureId(p)
            return {
                preStrokeTex: preTex,
                outputPresent: p !== null && p !== undefined,
                outputType: p?.type ?? null,
                textureId: tex,
                textureIdChanged: !!(preTex && tex && tex !== preTex),
                pixelsDiffer: preTex && tex ? pixelsDiffer(preTex, tex) : "(not comparable)",
            }
        }

        // Wait for the debounced autoExecute + GPU work by POLLING for the actual
        // state, not a fixed sleep (#442). First the paint must reach src.
        // Expiry here used to warn and return, which the runner scored green;
        // now it throws and names what it was waiting for (#664).
        await pollUntil(
            srcChangedNow,
            "paint to reach src under autoExecute (harness misconfigured, or the stroke missed)",
            stagesFor("src", srcPreTex),
        )
        // Then BUG C: the change must propagate to the instance.
        await pollUntil(
            inst1ChangedNow,
            "the src change to propagate to inst1 (BUG C)",
            stagesFor("inst1", inst1PreTex),
        )
        expect(inst1ChangedNow()).toBe(true)
    })

    test("REGRESSION: engine.setGraph must not alias the caller's connections array", () => {
        // Aliasing bug (found through undo/redo orphan warnings): App's
        // `setPipelineGraph` wrapper passed the caller's `connections` array
        // straight to `engine.setGraph` when there were no phantoms. The
        // engine kept it as `this.connections`, so later `addConnection`
        // calls pushed into the graph-state snapshot that history's
        // `before`/`after` share (shallow-spread reducer cases like addNode).
        // Undo then replayed a snapshot with phantom connections to deleted
        // nodes, and native rejected the setGraph. The fix: the wrapper always
        // copies, `[...connections, ...phantoms]`.
        //
        // Pinned at the SHIM boundary: pass an array in, push through the
        // engine's mutator, assert the caller's array is untouched. It runs the
        // engine path the wrapper sits in front of, so a refactor that drops
        // the wrapper and forgets the copy still fails here.
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const exec = (n: GraphNode) => ({ ...n, params: (n.params ?? {}) } as ExecutableNode)

        // Caller-side connections array. The bug is: if engine.setGraph
        // stores this reference, every subsequent addConnection push would
        // mutate it. This is what the App wrapper has to defend against.
        const callerConnections = [{
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        }]
        const callerSnapshot = [...callerConnections]  // deep-equality reference

        // Hand the engine the LIVE reference (no defensive copy here on
        // purpose) — this is what App's pipeline wrapper used to do, and
        // the engine must be defensive against it.
        engine.setGraph([noise, source].map(exec), callerConnections)

        // Push another connection through the engine — exactly what
        // pipelineAddConnection does for a phantom. With the engine's
        // copy-on-setGraph defense, this only mutates the engine's
        // internal array, not the caller's.
        engine.addConnection({
            id: "phantom-1",
            fromNodeId: "src", fromPortId: "out-image",
            toNodeId: "noise", toPortId: "in-image",
            managed: true,
        })

        // The caller's array must still be exactly what we built it to be.
        // If the engine had stored the reference (the original bug), it
        // would now show 2 entries instead of 1, and any committed graph
        // snapshot referencing this array would silently corrupt.
        expect(callerConnections.length).toBe(callerSnapshot.length)
        expect(callerConnections.length).toBe(1)
        engine.dispose()
    })

    test("REGRESSION: removeConnections action syncs post-postApply layers to pipeline", async () => {
        // Production bug: `addConnection` calls `syncImageLayerReset` to push
        // postApply's fresh layers into the pipeline, and `removeConnections`
        // did not, so after a disconnect the pipeline composited the wire-add
        // layer id while the brush wrote to the disconnect layer id: the paint
        // went to a layer the executor never read. Pinned by priming the
        // disconnect layer's canvas with a vivid colour and asserting the
        // composite shows it.
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // Wire (postApply assigns layer A to src).
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        const layerA = (api!.getGraph().nodes.find(n => n.id === "src")!.params as { layers: Array<{ id: string }> }).layers[0].id

        // Disconnect (postApply assigns layer B to src — must be a fresh id).
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await api!.pipe.execute()
        const layerB = (api!.getGraph().nodes.find(n => n.id === "src")!.params as { layers: Array<{ id: string }> }).layers[0].id
        expect(layerB).not.toBe(layerA)

        // Simulate a paint stroke landing on layer B's paint canvas with a
        // vivid red. The pipeline must compose using layer B — not layer A
        // — for this stroke to show in the composite. Sized to the canvas
        // (1024 default) so blendTextures doesn't need to deal with a
        // sizing mismatch.
        const STROKE_R = 240
        const stroke = magerie.gpu.createBlankTexture(1024, 1024, STROKE_R / 255, 0.1, 0.1, 1)
        api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${layerB}`, stroke)
        api!.dispatch({ type: "paramChange", nodeId: "src", paramKey: "paintVersion", value: 1, interim: false })
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        const srcOut = api!.pipe.getNodeOutput("src", "out-image")
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        expect(srcTex).not.toBe(null)
        if (srcTex && magerie.gpu.readbackTexture) {
            const back = magerie.gpu.readbackTexture(srcTex)
            expect(back).not.toBe(null)
            if (back) {
                const i = (Math.floor(back.height / 2) * back.width + Math.floor(back.width / 2)) * 4
                // With the fix: composite picks up layer B (the stroke). Red is vivid.
                // Without the fix: composite still uses layer A (no paint
                // canvas registered under that id) → snapshot bootstrap →
                // noise content → R ≈ 100.
                expect(back.data[i]).toBeGreaterThan(200)
            }
        }
        magerie.gpu.releaseTexture(stroke)
    })

    test("REAL BRUSH BUG C: paint after disconnect propagates to existing instance", async () => {
        // Tightest possible repro of Bug C. Reads the source's pre-paint
        // composite, then strokes, then reads inst1's post-paint composite
        // — they must differ (paint went through).
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const inst1 = makeImageNode("inst1", "src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source, inst1], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // Wire + disconnect to set the source up in the snapshot-bootstrapped state.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await api!.pipe.execute()
        advanceFrames(3)
        await new Promise(r => setTimeout(r, 60))

        // Snapshot inst1's AND src's pre-paint outputs.
        const inst1Pre = api!.pipe.getNodeOutput("inst1", "out-image")
        const inst1PreTex = inst1Pre?.type === "image" ? inst1Pre.handle.textureId : null
        const srcPre = api!.pipe.getNodeOutput("src", "out-image")
        const srcPreTex = srcPre?.type === "image" ? srcPre.handle.textureId : null

        // Select src, switch to brush, stroke.
        const srcEl = magerie.findElementByTestId("node-src")
        if (!srcEl) throw new Error("node-src not found")
        const srcRect = srcEl.getScreenRect()
        pointerSequence([{ type: "down", x: srcRect.x + 20, y: srcRect.y + 20 }])
        pointerSequence([{ type: "up", x: srcRect.x + 20, y: srcRect.y + 20 }])
        advanceFrames(2)

        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        paintStrokeOnNode("src", 40, 0, { steps: 5 })
        advanceFrames(5)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 100))

        function pixelsDiffer(aId: string, bId: string): boolean {
            if (!magerie.gpu.readbackTexture) return false
            const a = magerie.gpu.readbackTexture(aId)
            const b = magerie.gpu.readbackTexture(bId)
            if (!a || !b) return false
            for (let i = 0; i < Math.min(a.data.length, b.data.length); i += 4) {
                if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) return true
            }
            return false
        }

        const srcPost = api!.pipe.getNodeOutput("src", "out-image")
        const srcPostTex = srcPost?.type === "image" ? srcPost.handle.textureId : null
        const inst1Post = api!.pipe.getNodeOutput("inst1", "out-image")
        const inst1PostTex = inst1Post?.type === "image" ? inst1Post.handle.textureId : null

        // PRE-FLIGHT: did src itself even update from the brush stroke?
        // If not, the paintStrokeOnNode call isn't actually painting in the
        // harness — the test is misconfigured, not a real Bug C catch.
        let srcChanged = false
        if (srcPreTex && srcPostTex) {
            srcChanged = (srcPostTex !== srcPreTex) || pixelsDiffer(srcPreTex, srcPostTex)
        }
        // Liveness: the stroke changed src.
        expect(srcChanged).toBe(true)

        // BUG C ASSERTION: inst1's output must reflect the source's change.
        expect(inst1PostTex).not.toBe(null)
        if (!inst1PostTex || !inst1PreTex) throw new Error("inst1 had no output texture before or after the stroke")
        const inst1Changed = (inst1PostTex !== inst1PreTex) || pixelsDiffer(inst1PreTex, inst1PostTex)
        expect(inst1Changed).toBe(true)
    })

    test("REAL BRUSH FULL: 8-step user sequence with REAL paint via the brush tool", async () => {
        // This variant drives REAL paint via paintStrokeOnNode — so it
        // hits BrushEngine, the native canvas session, the
        // onRegisterPaintCanvas → paintCanvasTextureId state flow, and
        // the React effect that bridges layer-change → syncNativeLayersForNode.
        // If Bug D lives in any of those, this should observe it.
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const inst1 = makeImageNode("inst1", "src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source, inst1], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // (1) Wire Noise → Image.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)

        // (3) Disconnect.
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await api!.pipe.execute()
        advanceFrames(3)
        flushAll()

        // (4) Switch to brush tool and paint a real stroke on src.
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        let strokeErr: unknown = null
        try { paintStrokeOnNode("src", 30, 0, { steps: 5 }) } catch (e) { strokeErr = e }
        expect(strokeErr).toBe(null)
        advanceFrames(5)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 100))

        // Sample inst1's output — must reflect the stroke (BUG C).
        const inst1AfterPaintOut = api!.pipe.getNodeOutput("inst1", "out-image")
        const inst1AfterPaintTex = inst1AfterPaintOut?.type === "image"
            ? inst1AfterPaintOut.handle.textureId : null
        expect(inst1AfterPaintTex).not.toBe(null)
        if (inst1AfterPaintTex) {
            expect(magerie.gpu.hasTexture(inst1AfterPaintTex)).toBe(true)
        }

        // (5) Delete Instance1.
        click("set-tool-select")
        flushAll()
        api!.dispatch({ type: "removeNodes", nodeIds: ["inst1"] })
        await api!.pipe.execute()
        advanceFrames(3)

        // (6) Create Instance2.
        const inst2 = makeImageNode("inst2", "src")
        api!.dispatch({ type: "addNode", node: inst2 })
        await api!.pipe.execute()
        advanceFrames(3)

        // (7) Paint another real stroke.
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)
        let secondStrokeErr: unknown = null
        try { paintStrokeOnNode("src", 0, 30, { steps: 5 }) } catch (e) { secondStrokeErr = e }
        expect(secondStrokeErr).toBe(null)
        advanceFrames(5)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 100))

        // (8) Switch back to select tool and re-wire Noise → Image.
        click("set-tool-select")
        flushAll()
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-2", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(5)
        await new Promise(r => setTimeout(r, 100))

        // BUG D check: all three nodes display.
        const noiseOut = api!.pipe.getNodeOutput("noise", "out-image")
        const srcOut = api!.pipe.getNodeOutput("src", "out-image")
        const inst2Out = api!.pipe.getNodeOutput("inst2", "out-image")

        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        const inst2Tex = inst2Out?.type === "image" ? inst2Out.handle.textureId : null

        // Engine + store.
        expect(noiseOut?.type).toBe("image")
        expect(srcOut?.type).toBe("image")
        expect(inst2Out?.type).toBe("image")
        expect(noiseTex && magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(srcTex && magerie.gpu.hasTexture(srcTex)).toBe(true)
        expect(inst2Tex && magerie.gpu.hasTexture(inst2Tex)).toBe(true)

        const snap = api!.pipe.playbackStore.getSnapshot()
        expect(snap.nodeOutputTextures.get("noise")).toBe(noiseTex)
        expect(snap.nodeOutputTextures.get("src")).toBe(srcTex)
        expect(snap.nodeOutputTextures.get("inst2")).toBe(inst2Tex)

        // Noise pixel alpha — must not be transparent.
        if (noiseTex) {
            const px = samplePixel(noiseTex, 32, 32)
            expect(px?.a).toBe(255)
        }
    })

    test("user's 8-step sequence: every node must still display after re-wire", async () => {
        const noise = makeNoiseNode("noise")
        const source = makeImageNode("src")
        const inst1 = makeImageNode("inst1", "src")

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [noise, source, inst1], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await new Promise(r => setTimeout(r, 60))

        // STEP 1: Wire Noise → Image.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)
        flushAll()

        // STEP 3: Disconnect.
        api!.dispatch({ type: "removeConnections", connectionIds: ["real-1"] })
        await api!.pipe.execute()
        advanceFrames(3)
        flushAll()

        // STEP 4: Paint stroke #1 — simulate by writing the stroke texture
        // into the new bottom layer's pipeline state. (Real painting goes
        // through BrushEngine + native session, but the pipeline-visible
        // effect — paintCanvasTextureId:L update + paintVersion bump — is
        // what we need for executor correctness.)
        const srcAfterDis = api!.getGraph().nodes.find(n => n.id === "src")!
        const bottomDis = ((srcAfterDis.params as { layers: Array<{ id: string }> }).layers)[0].id
        const stroke1 = magerie.gpu.createBlankTexture(64, 64, 0.9, 0.2, 0.2, 1)
        api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${bottomDis}`, stroke1)
        api!.dispatch({ type: "paramChange", nodeId: "src", paramKey: "paintVersion", value: 1, interim: false })
        api!.dispatch({ type: "paramChange", nodeId: "inst1", paramKey: "paintVersion", value: 1, interim: false })
        await api!.pipe.execute()
        advanceFrames(3)
        await new Promise(r => setTimeout(r, 60))

        // STEP 5: Delete Instance1.
        api!.dispatch({ type: "removeNodes", nodeIds: ["inst1"] })
        await api!.pipe.execute()
        advanceFrames(3)

        // STEP 6: Create Instance2.
        const inst2 = makeImageNode("inst2", "src")
        api!.dispatch({ type: "addNode", node: inst2 })
        await api!.pipe.execute()
        advanceFrames(3)

        // STEP 7: Paint stroke #2.
        const stroke2 = magerie.gpu.createBlankTexture(64, 64, 0.2, 0.9, 0.4, 1)
        api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${bottomDis}`, stroke2)
        api!.dispatch({ type: "paramChange", nodeId: "src", paramKey: "paintVersion", value: 2, interim: false })
        api!.dispatch({ type: "paramChange", nodeId: "inst2", paramKey: "paintVersion", value: 2, interim: false })
        await api!.pipe.execute()
        advanceFrames(3)
        await new Promise(r => setTimeout(r, 60))

        // STEP 8: Re-wire Noise → Image — the big one.
        api!.dispatch({
            type: "addConnection",
            connection: { id: "real-2", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
        })
        await api!.pipe.execute()
        advanceFrames(3)
        await new Promise(r => setTimeout(r, 100))

        // Verify all three nodes display correctly
        const noiseOut = api!.pipe.getNodeOutput("noise", "out-image")
        const srcOut = api!.pipe.getNodeOutput("src", "out-image")
        const inst2Out = api!.pipe.getNodeOutput("inst2", "out-image")

        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        const inst2Tex = inst2Out?.type === "image" ? inst2Out.handle.textureId : null

        // PIPELINE LEVEL ─────────────────────────────────────────────
        expect(noiseOut?.type).toBe("image")
        expect(srcOut?.type).toBe("image")
        expect(inst2Out?.type).toBe("image")

        expect(noiseTex && magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(srcTex && magerie.gpu.hasTexture(srcTex)).toBe(true)
        expect(inst2Tex && magerie.gpu.hasTexture(inst2Tex)).toBe(true)

        // STORE-SNAPSHOT LEVEL (what NodePreview / ImageNode JSX reads) ─
        const snap = api!.pipe.playbackStore.getSnapshot()
        expect(snap.nodeOutputTextures.get("noise")).toBe(noiseTex)
        expect(snap.nodeOutputTextures.get("src")).toBe(srcTex)
        expect(snap.nodeOutputTextures.get("inst2")).toBe(inst2Tex)

        // NATIVE SESSION LEVEL — the native canvas composite the user
        // sees for the source's painted state. After re-wire,
        // shouldUsePipelineOutput is true so the UI should use pipeline
        // output anyway, but let's also check the native composite is
        // populated (not empty / freed). The user-reported symptom is
        // that EVEN the native composite reads as empty.
        const srcNativeComp = api!.nativeCompositeFor("src")
        if (srcNativeComp) {
            expect(magerie.gpu.hasTexture(srcNativeComp)).toBe(true)
        }

        // PIXEL LEVEL — noise's preview should NOT be transparent.
        if (noiseTex) {
            for (const [x, y] of [[8, 8], [16, 16], [32, 32], [48, 48], [56, 56]] as const) {
                const px = samplePixel(noiseTex, x, y)
                if (px) {
                    expect(px.a).toBe(255)
                }
            }
        }

        magerie.gpu.releaseTexture(stroke1)
        magerie.gpu.releaseTexture(stroke2)
    })
})
