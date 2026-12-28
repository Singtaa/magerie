// Upstream-override on Image nodes (P1: connect override + undo restore).
//
// Design: wiring an upstream `in-image` into an unlocked image node makes it
// "upstream-driven" — the executor passes the upstream composite through,
// painting is disabled, and the History scrubber is hidden. The pre-connect
// paint history is NOT destroyed (unlike a delete); a single Cmd+Z restores
// the painted pixels (graph snapshot) and the scrubber (entries were never
// dropped). Epoch stays 0 here, so the paint scope stays the bare `node:<id>`.
//
// Unit tests pin the mode + scope helpers; the integration test pins the
// non-destructive connect + undo-restore behavior at the pixel and ActionLog
// layers.

import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, flushAll, click, waitFor, findText,
} from "./framework"
import { View, Pressable } from "magerie-react"
import {
    NodeGraph, useGraphActions, createGraphNode,
    isImageUpstreamDriven, imagePaintScope, dropNodeScopeFamily, bumpImageHistoryEpoch,
} from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphNode, ToolMode } from "../src/node-graph"
import type { BrushSettings } from "../src/brush"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { initializeLayers } from "../src/nodes"
import { getInstancePhantomConnections } from "../src/graph-model"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { paintStrokeOnNode } from "./node-graph-utils"
import { ActionLog } from "../src/actions"

// unit: helpers

describe("upstream-override helpers", () => {
    const wire = (toNodeId: string, toPortId: string) => ({ toNodeId, toPortId })

    test("isImageUpstreamDriven: wired + unlocked = true", () => {
        const node = { id: "img", type: "image", params: {} }
        expect(isImageUpstreamDriven(node, [])).toBe(false)
        expect(isImageUpstreamDriven(node, [wire("img", "in-image")])).toBe(true)
        // prefixed port id form (saved-doc / nested)
        expect(isImageUpstreamDriven(node, [wire("img", "img-in-image")])).toBe(true)
        // wire to a different node doesn't count
        expect(isImageUpstreamDriven(node, [wire("other", "in-image")])).toBe(false)
    })

    test("isImageUpstreamDriven: locked image ignores the wire", () => {
        const locked = { id: "img", type: "image", params: { locked: true } }
        expect(isImageUpstreamDriven(locked, [wire("img", "in-image")])).toBe(false)
    })

    test("isImageUpstreamDriven: non-image is never upstream-driven", () => {
        const noise = { id: "n", type: "noise", params: {} }
        expect(isImageUpstreamDriven(noise, [wire("n", "in-image")])).toBe(false)
    })

    test("imagePaintScope: epoch 0 keeps the bare node scope", () => {
        expect(imagePaintScope({ id: "img", params: {} })).toBe("node:img")
        expect(imagePaintScope({ id: "img", params: { historyEpoch: 0 } })).toBe("node:img")
    })

    test("imagePaintScope: epoch > 0 is suffixed", () => {
        expect(imagePaintScope({ id: "img", params: { historyEpoch: 1 } })).toBe("node:img:1")
        expect(imagePaintScope({ id: "img", params: { historyEpoch: 3 } })).toBe("node:img:3")
    })

    test("dropNodeScopeFamily drops bare + every epoch scope, leaves others (no prefix collision)", () => {
        const log = new ActionLog()
        const mk = (id: string, scope: string) => ({
            id, scope: scope as Parameters<ActionLog["append"]>[0]["scope"],
            kind: "paint-stroke" as const, label: id, timestamp: Date.now(), apply() {}, revert() {},
        })
        log.append(mk("a", "node:src"))
        log.append(mk("b", "node:src:1"))
        log.append(mk("c", "node:src:2"))
        log.append(mk("d", "node:other"))
        log.append(mk("e", "node:src2"))   // must NOT be matched by the "node:src" family

        dropNodeScopeFamily(log, "src")

        expect(log.getActionsByScope("node:src").length).toBe(0)
        expect(log.getActionsByScope("node:src:1").length).toBe(0)
        expect(log.getActionsByScope("node:src:2").length).toBe(0)
        expect(log.getActionsByScope("node:other").length).toBe(1)
        expect(log.getActionsByScope("node:src2").length).toBe(1)  // collision-free
        log.release()
    })

    test("bumpImageHistoryEpoch increments epoch; no-op for locked / non-image / missing", () => {
        const g = (params: Record<string, unknown>, type = "image"): Graph =>
            ({ nodes: [{ id: "img", type, x: 0, y: 0, params }], connections: [] }) as unknown as Graph
        const epoch = (gr: Graph) => (gr.nodes[0].params as { historyEpoch?: number }).historyEpoch
        expect(epoch(bumpImageHistoryEpoch(g({}), "img"))).toBe(1)
        expect(epoch(bumpImageHistoryEpoch(g({ historyEpoch: 2 }), "img"))).toBe(3)
        // Locked / non-image / missing node => returned unchanged (same reference).
        const locked = g({ locked: true, historyEpoch: 0 })
        expect(bumpImageHistoryEpoch(locked, "img")).toBe(locked)
        const noise = g({}, "noise")
        expect(bumpImageHistoryEpoch(noise, "img")).toBe(noise)
        const missing = g({})
        expect(bumpImageHistoryEpoch(missing, "nope")).toBe(missing)
    })
})

// integration harness

const emptyRegistry = new CommandRegistry<{}>()
// Mocked-time settle. Was `setTimeout`, but a real timer STARVES under CPU load
// (43-proc oversubscription) - the callback fires seconds late, so the paint ->
// connect -> undo test blew its 30s budget while a healthy run finished in
// ~220ms (#412 round 2). Pumping frames via advanceTime is iteration-bounded and
// starvation-immune; the microtask yield lets native/paint completions flush.
const sleep = async (ms: number) => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) {
        advanceFrames(1)
        await Promise.resolve()
    }
}
const DARK_BRUSH: BrushSettings = { size: 48, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }

const makeImageNode = (id: string): GraphNode => createGraphNode({ type: "image", id, x: 300, y: 200 })
const makeNoiseNode = (id: string): GraphNode => createGraphNode({ type: "noise", id, x: 50, y: 200 })
const toExec = (n: GraphNode): ExecutableNode => ({ ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode)

function fullFingerprint(textureId: string): string {
    if (!magerie.gpu.readbackTexture) return "no-readback"
    const back = magerie.gpu.readbackTexture(textureId)
    if (!back) return "no-data"
    const W = back.width, H = back.height
    const out: string[] = []
    for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
            const x = Math.min(W - 1, Math.floor(fx * W))
            const y = Math.min(H - 1, Math.floor(fy * H))
            const i = (y * W + x) * 4
            out.push(`${back.data[i]},${back.data[i + 1]},${back.data[i + 2]},${back.data[i + 3]}`)
        }
    }
    return `${W}x${H}:` + out.join("|")
}

interface HarnessApi {
    pipe: UsePipelineResult
    actionLog: ActionLog
    dispatch: (action: NodeGraphAction) => void
    undo: () => void
    redo: () => void
    getGraph: () => Graph
    nativeCompositeFp: (nodeId: string) => string
    isUpstreamDriven: (nodeId: string) => boolean
}

function Harness({ onReady }: { onReady: (api: HarnessApi) => void }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setTool] = useState<ToolMode>("select")

    const setPipelineGraph = useCallback((nodes: ExecutableNode[], connections: Graph["connections"]) => {
        const phantoms = getInstancePhantomConnections(nodes as unknown as GraphNode[])
        pipe.setGraph(nodes, [...connections, ...phantoms])
        syncInstanceSharedState(nodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
    }, [pipe])

    // Mirror production's postApply (index.tsx): in-image connect/disconnect
    // resets layers (skipping locked), and disconnect bumps historyEpoch.
    const postApply = useCallback((action: NodeGraphAction, graph: Graph, priorGraph: Graph): Graph => {
        const isInImagePort = (p: string) => p === "in-image" || p.endsWith("-in-image")
        const replace = (g: Graph, nid: string): Graph => {
            const n = g.nodes.find(x => x.id === nid)
            if (!n || n.type !== "image") return g
            if ((n.params as { locked?: boolean })?.locked) return g
            const { layers, activeLayerId } = initializeLayers()
            return { ...g, nodes: g.nodes.map(x => x.id === nid ? { ...x, params: { ...x.params, layers, activeLayerId } } : x) }
        }
        // Use the PRODUCTION epoch-bump helper (not a local copy) so the
        // integration tests exercise the shipped logic.
        if (action.type === "addConnection" && isInImagePort(action.connection.toPortId)) {
            graph = replace(graph, action.connection.toNodeId)
        }
        if (action.type === "removeConnections") {
            const removed = new Set(action.connectionIds)
            const orphans = new Set<string>()
            for (const c of priorGraph.connections) {
                if (removed.has(c.id) && isInImagePort(c.toPortId)) orphans.add(c.toNodeId)
            }
            for (const id of orphans) {
                const stillWired = graph.connections.some(c => c.toNodeId === id && isInImagePort(c.toPortId))
                if (!stillWired) { graph = replace(graph, id); graph = bumpImageHistoryEpoch(graph, id) }
            }
        }
        return graph
    }, [])

    const onActionApplied = useCallback((action: NodeGraphAction, finalGraph: Graph) => {
        switch (action.type) {
            case "addNode": pipe.addNode(toExec(action.node)); break
            case "addConnection": {
                pipe.addConnection(action.connection)
                const conn = action.connection
                if (conn.toPortId === "in-image" || conn.toPortId.endsWith("-in-image")) {
                    const node = finalGraph.nodes.find(n => n.id === conn.toNodeId)
                    if (node?.type === "image" && node.params) {
                        const p = node.params as Record<string, unknown>
                        pipe.updateNodeParams(conn.toNodeId, { layers: p.layers, activeLayerId: p.activeLayerId } as Record<string, unknown>)
                    }
                }
                break
            }
            case "removeConnections": {
                for (const id of action.connectionIds) pipe.removeConnection(id)
                for (const node of finalGraph.nodes) {
                    if (node.type !== "image" || !node.params) continue
                    const p = node.params as Record<string, unknown>
                    pipe.updateNodeParams(node.id, { layers: p.layers, activeLayerId: p.activeLayerId } as Record<string, unknown>)
                }
                break
            }
            case "paramChange": pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>); break
        }
    }, [pipe])

    const { graph, handleAction, undo, redo, actionLog } = useGraphActions({ nodes: [], connections: [] }, { onActionApplied, postApply })

    const graphRef = useRef(graph); graphRef.current = graph
    const isUndoRef = useRef(false)
    useEffect(() => {
        if (!isUndoRef.current) return
        isUndoRef.current = false
        setPipelineGraph(graph.nodes.map(toExec), graph.connections)
    }, [graph, setPipelineGraph])

    const nativeCompositeFp = useCallback((nodeId: string): string => {
        const text = findText("debug-native-canvas-ids")
        if (text === null) return "no-debug"
        let map: Record<string, string>
        try { map = JSON.parse(text || "{}") } catch { return "no-parse" }
        const canvasId = map[nodeId]
        if (!canvasId || !magerie.canvas) return "no-canvas"
        const handle = magerie.canvas.get(canvasId)
        if (!handle) return "no-handle"
        const texId = handle.compositeTextureId()
        return texId ? fullFingerprint(texId) : "no-composite"
    }, [])

    useEffect(() => {
        pipe.setGraph([], [])
        onReady({
            pipe,
            actionLog,
            dispatch: (a) => handleAction(a),
            undo: () => { isUndoRef.current = true; undo() },
            redo: () => { isUndoRef.current = true; redo() },
            getGraph: () => graphRef.current,
            nativeCompositeFp,
            isUpstreamDriven: (nodeId) => {
                const g = graphRef.current
                const n = g.nodes.find(x => x.id === nodeId)
                return n ? isImageUpstreamDriven(n, g.connections) : false
            },
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}><View style={{ width: 1, height: 1 }} /></Pressable>
                        <Pressable testID="set-tool-select" onPress={() => setTool("select")}><View style={{ width: 1, height: 1 }} /></Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graph}
                                actionLog={actionLog}
                                toolMode={tool}
                                brushSettings={DARK_BRUSH}
                                onAction={handleAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                onPaintStroke={(nodeId, paintVersion) => {
                                    // TRANSIENT, mirroring production (see the
                                    // agr-midpass-safety harness note): a history-
                                    // recording dispatch here appends from inside
                                    // paint-action reverts — refused by #497.
                                    handleAction({ type: "paramChange", nodeId, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true })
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

describe("upstream-override: connect overrides, undo restores (P1)", () => {
    test("paint -> connect (override, history preserved) -> undo (restore)", async () => {
        let api: HarnessApi | null = null
        mountTestHarness(<Harness onReady={a => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(3); await api!.pipe.execute()

        // Add an unlocked image, paint one stroke.
        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute(); advanceFrames(3)
        click("set-tool-brush"); flushAll(); advanceFrames(2)
        let strokeErr: unknown = null
        try { paintStrokeOnNode("src", 60, 0, { steps: 6 }) } catch (e) { strokeErr = e }
        click("set-tool-select"); flushAll()
        advanceFrames(5); await api!.pipe.execute()
        // Fail loudly rather than vacuously pass if the harness can't paint —
        // the whole test hinges on a real stroke existing.
        expect(strokeErr).toBe(null)
        // Wait on the ACTUAL condition (the dark stroke has composited) via the
        // framework's MOCKED-time pump (advanceTime + flush, iteration-bounded).
        // The old real-setTimeout sleep(100) starved under CPU load and let the
        // whole test blow the 30s budget - a passing run is ~220ms but a starved
        // one hung on the real timer (#412 round 2). waitFor is starvation-immune.
        await waitFor(() => api!.nativeCompositeFp("src").includes("0,0,0,255"), { timeout: 3000 })

        const paintedFp = api!.nativeCompositeFp("src")
        const scopeAfterPaint = api!.actionLog.getActionsByScope("node:src").length
        expect(api!.isUpstreamDriven("src")).toBe(false)
        expect(scopeAfterPaint).toBeGreaterThan(0)            // stroke recorded in node scope
        expect(paintedFp.includes("0,0,0,255")).toBe(true)    // dark stroke visible on the canvas

        // Connect Noise -> src: overrides.
        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute(); advanceFrames(3)
        api!.dispatch({ type: "addConnection", connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()

        expect(api!.isUpstreamDriven("src")).toBe(true)                       // scrubber + painting now gated off
        // CRITICAL: the pre-connect paint history is PRESERVED, not dropped.
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(scopeAfterPaint)
        const connectedOut = api!.pipe.getNodeOutput("src", "out-image")
        const connectedTex = connectedOut?.type === "image" ? connectedOut.handle.textureId : null
        const connectedFp = connectedTex ? fullFingerprint(connectedTex) : "null"
        expect(connectedFp).not.toBe(paintedFp)                              // upstream overrode the output

        // Undo the connect, then wait (mocked-time) for the painted pixels to be
        // restored - not a fixed sleep.
        api!.undo(); flushAll(); advanceFrames(3); await api!.pipe.execute()
        await waitFor(() => api!.nativeCompositeFp("src") === paintedFp, { timeout: 3000 })

        expect(api!.getGraph().connections.length).toBe(0)
        expect(api!.isUpstreamDriven("src")).toBe(false)                     // scrubber visible again
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(scopeAfterPaint)  // history intact
        expect(api!.nativeCompositeFp("src")).toBe(paintedFp)               // painted pixels restored
    })
})

// Paint one stroke on a node (brush tool), returning any thrown error so the
// caller can fail loudly. Caller is responsible for the following execute().
function paintOnce(nodeId: string): unknown {
    click("set-tool-brush"); flushAll(); advanceFrames(2)
    let err: unknown = null
    try { paintStrokeOnNode(nodeId, 60, 0, { steps: 6 }) } catch (e) { err = e }
    click("set-tool-select"); flushAll(); advanceFrames(5)
    return err
}

describe("upstream-override: disconnect bake + locked (P2)", () => {
    test("disconnect bumps historyEpoch; new strokes use node:<id>:<epoch>, old epoch preserved", async () => {
        let api: HarnessApi | null = null
        mountTestHarness(<Harness onReady={a => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(3); await api!.pipe.execute(); await sleep(60)

        // Image src, paint one stroke at epoch 0 (scope node:src).
        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute(); advanceFrames(3)
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(100); flushAll()
        const epoch0Count = api!.actionLog.getActionsByScope("node:src").length
        expect(epoch0Count).toBeGreaterThan(0)

        // Connect Noise -> src (override), then disconnect (bake).
        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute(); advanceFrames(3)
        api!.dispatch({ type: "addConnection", connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        expect(api!.isUpstreamDriven("src")).toBe(true)

        api!.dispatch({ type: "removeConnections", connectionIds: ["w1"] })
        await api!.pipe.execute(); advanceFrames(3); flushAll()

        // Epoch bumped to 1; scrubber now reads the fresh node:src:1 (empty),
        // while the pre-bake epoch-0 strokes stay intact in node:src.
        const src = api!.getGraph().nodes.find(n => n.id === "src")!
        expect((src.params as { historyEpoch?: number }).historyEpoch).toBe(1)
        expect(api!.isUpstreamDriven("src")).toBe(false)
        expect(api!.actionLog.getActionsByScope("node:src:1").length).toBe(0)
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(epoch0Count)

        // Painting after the bake routes to the new epoch scope.
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(100); flushAll()
        expect(api!.actionLog.getActionsByScope("node:src:1").length).toBe(1)        // new-epoch stroke
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(epoch0Count) // old epoch untouched
    })

    test("locked image is not upstream-driven; wiring preserves its layers + history", async () => {
        let api: HarnessApi | null = null
        mountTestHarness(<Harness onReady={a => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(3); await api!.pipe.execute(); await sleep(60)

        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute(); advanceFrames(3)
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(100); flushAll()
        const beforeCount = api!.actionLog.getActionsByScope("node:src").length
        expect(beforeCount).toBeGreaterThan(0)
        const beforeLayerId = (api!.getGraph().nodes.find(n => n.id === "src")!.params as { activeLayerId?: string }).activeLayerId

        // Lock the node, then wire upstream into it.
        api!.dispatch({ type: "paramChange", nodeId: "src", paramKey: "locked", value: true, interim: false })
        await api!.pipe.execute(); flushAll()
        expect((api!.getGraph().nodes.find(n => n.id === "src")!.params as { locked?: boolean }).locked).toBe(true)

        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute(); advanceFrames(3)
        api!.dispatch({ type: "addConnection", connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()

        // Locked => executor ignores the wire => not upstream-driven, layers
        // NOT reset (activeLayerId unchanged), paint history intact.
        expect(api!.isUpstreamDriven("src")).toBe(false)
        const after = api!.getGraph().nodes.find(n => n.id === "src")!.params as { activeLayerId?: string }
        expect(after.activeLayerId).toBe(beforeLayerId)
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(beforeCount)
    })

    test("undo/redo across a disconnect-bake reverts then re-opens the epoch", async () => {
        let api: HarnessApi | null = null
        mountTestHarness(<Harness onReady={a => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(3); await api!.pipe.execute(); await sleep(60)

        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute(); advanceFrames(3)
        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute(); advanceFrames(3)

        const epochOf = () => (api!.getGraph().nodes.find(n => n.id === "src")?.params as { historyEpoch?: number })?.historyEpoch ?? 0

        // Epoch 0 stroke, then capture the global cursor at this painted state.
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(80); flushAll()
        expect(epochOf()).toBe(0)
        const cursorAtPainted = api!.actionLog.getCursor()

        // Connect + disconnect (bake -> epoch 1) + a stroke in the new epoch.
        api!.dispatch({ type: "addConnection", connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        api!.dispatch({ type: "removeConnections", connectionIds: ["w1"] })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        expect(epochOf()).toBe(1)
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(80); flushAll()
        expect(api!.actionLog.getCursorByScope("node:src:1")).toBe(1)   // epoch-1 stroke in the new-epoch scope

        // Undo back to the painted epoch-0 state (cursor-based so step count is exact).
        let guard = 50
        while (api!.actionLog.getCursor() > cursorAtPainted && guard-- > 0) {
            api!.undo(); flushAll(); advanceFrames(2); await api!.pipe.execute(); await sleep(20)
        }
        expect(api!.getGraph().connections.length).toBe(0)
        expect(epochOf()).toBe(0)                                       // epoch reverted via graph snapshot
        expect(api!.isUpstreamDriven("src")).toBe(false)
        expect(api!.actionLog.getCursorByScope("node:src:1")).toBe(0)   // epoch-1 stroke undone

        // Redo forward; the disconnect-bake (the epoch bump rides the graph
        // snapshot) re-applies, re-opening the epoch.
        guard = 50
        while (api!.actionLog.canRedo && guard-- > 0) {
            api!.redo(); flushAll(); advanceFrames(2); await api!.pipe.execute(); await sleep(20)
        }
        expect(epochOf()).toBe(1)                                       // epoch re-opened on redo
    })
})

describe("upstream-override: repeated connect/disconnect cycles (P3)", () => {
    test("each disconnect-bake opens a new epoch; strokes stay in their own scope", async () => {
        let api: HarnessApi | null = null
        mountTestHarness(<Harness onReady={a => { api = a }} />)
        expect(api).toBeTruthy()
        advanceFrames(3); await api!.pipe.execute(); await sleep(60)

        api!.dispatch({ type: "addNode", node: makeImageNode("src") })
        await api!.pipe.execute(); advanceFrames(3)
        api!.dispatch({ type: "addNode", node: makeNoiseNode("noise") })
        await api!.pipe.execute(); advanceFrames(3)

        // Epoch 0: one stroke -> node:src.
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(80); flushAll()
        const e0 = api!.actionLog.getActionsByScope("node:src").length
        expect(e0).toBeGreaterThan(0)

        // Cycle 1: connect, disconnect (-> epoch 1), one stroke -> node:src:1.
        api!.dispatch({ type: "addConnection", connection: { id: "w1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        api!.dispatch({ type: "removeConnections", connectionIds: ["w1"] })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        expect((api!.getGraph().nodes.find(n => n.id === "src")!.params as { historyEpoch?: number }).historyEpoch).toBe(1)
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(80); flushAll()

        // Cycle 2: connect, disconnect (-> epoch 2), one stroke -> node:src:2.
        api!.dispatch({ type: "addConnection", connection: { id: "w2", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" } })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        api!.dispatch({ type: "removeConnections", connectionIds: ["w2"] })
        await api!.pipe.execute(); advanceFrames(3); flushAll()
        expect((api!.getGraph().nodes.find(n => n.id === "src")!.params as { historyEpoch?: number }).historyEpoch).toBe(2)
        expect(paintOnce("src")).toBe(null)
        await api!.pipe.execute(); await sleep(80); flushAll()

        // Each epoch's stroke is isolated in its own scope; earlier epochs intact.
        expect(api!.actionLog.getActionsByScope("node:src").length).toBe(e0)
        expect(api!.actionLog.getActionsByScope("node:src:1").length).toBe(1)
        expect(api!.actionLog.getActionsByScope("node:src:2").length).toBe(1)
    })
})
