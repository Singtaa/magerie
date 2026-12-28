// Live filter during stroke: full NodeGraph + usePipeline e2e (#387).
//
// The integration test #386's adversarial review flagged as the top gap:
// every other live-filter test drives `refreshLiveFilters` with a hand-built
// LiveFilterContext, so the production glue ships exercised only by mocks:
// the per-frame driver in `usePainting`'s strokeFrame rAF (post-#488 P2a:
// moves queue, the frame drains + refreshes), the flush delays, and the
// committed `executeWithLayers` -> `runChildImageGraph` chain. A refactor
// that mis-wires the controller, drops the per-frame call, or breaks the
// native epoch fix passes the suite green.
//
// Here the REAL stack runs: NodeGraph + usePipeline + useGraphActions in brush
// mode, an Image node whose single layer carries a real invert filter subgraph
// (image-in -> invert -> image-out, mirrored into a native child GraphCore by
// `syncGraphToNativeShadow`). A red brush stroke is driven begin -> move ->
// move -> end via raw pointer events, with the playback Image's `setTextureId`
// spied during the stroke.
//
// Two assertions close the two halves of the gap:
//   • DISPLAY-during-stroke: while painting on a filtered layer BOTH native
//     display bindings bail (the pipeline binding because `activePaintingNodeIds`
//     has the node, the native-base binding because `usePipelineOutput` is true),
//     so the ONLY thing pushing to `playback-image-<id>` is the live filter.
//     A captured push must read back as inverted (cyan = invert(red)), proving
//     the live preview is filtered mid-stroke.
//   • COMMITTED-after-stroke: the Image node's pipeline output must read as
//     filtered at BOTH stroke ends (left + right of canvas center): the
//     whole layer is inverted (white bg -> black, red stroke -> cyan), and the
//     painted band spans both halves. This pins the commit chain end-to-end.
//
// Invert (rgb): red (1,0,0) -> cyan (0,1,1); white (1,1,1) -> black (0,0,0).

import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    click,
    pointerSequence,
} from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode, getChildGraphId, installChildGraphSyncProvider } from "../src/node-graph"
import type { Graph, NodeGraphAction, GraphNode, ToolMode, SubgraphInternalGraph } from "../src/node-graph"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { usePipeline, syncInstanceSharedState } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { getInstancePhantomConnections } from "../src/graph-model"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { getPaintSession } from "../src/canvas"
import { mirrorLayerFilterGraphs } from "../src/app"

const emptyRegistry = new CommandRegistry<{}>()

const FILTER_NODE_ID = "flt-invert"
const CANVAS = 1024

// Mocked-time settle: every `sleep` here waits for App-tick-pumped work (a
// pipe.execute() + the pipeline's 32ms throttled flush, both driven by real
// setTimeouts that magerie.advanceTime pumps). A real setTimeout sleep starves
// under CPU load (#412 r2 / #418 sweep); a frame pump is starvation-immune.
const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

// Filter subgraph (invert)
// Stored sidecar shape that `executeWithLayers` expects (image-in exported ->
// invert -> image-out exported). `syncGraphToNativeShadow` mirrors this into a
// native child GraphCore the layer-filter path re-enters via runFilterChildGraph.
function makeInvertSidecar(): SubgraphInternalGraph {
    return {
        nodes: [
            { id: "f-in", type: "image", label: "in", params: {}, exported: true },
            { id: "f-inv", type: "invert", label: "invert", params: { channels: "rgb" } },
            { id: "f-out", type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [
            { fromNodeId: "f-in", fromPortId: "out-image", toNodeId: "f-inv", toPortId: "in-image" },
            { fromNodeId: "f-inv", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" },
        ],
        layout: {
            "f-in": { x: 0, y: 0 },
            "f-inv": { x: 200, y: 0 },
            "f-out": { x: 400, y: 0 },
        },
    }
}

// A subgraph container node carrying the invert interior. The Image layer's
// `filterNodeId` points at this node; useGraphPipelineSync reads `.subgraph`.
function makeFilterNode(): GraphNode {
    return {
        id: FILTER_NODE_ID, type: "subgraph", x: 700, y: 50,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: makeInvertSidecar(),
    } as unknown as GraphNode
}

// Image node with one layer whose filterNodeId points at the invert subgraph.
function makeFilteredImageNode(id: string): GraphNode {
    const node = createGraphNode({ type: "image", id, x: 250, y: 150 })
    const params = node.params as { layers: Array<Record<string, unknown>>; activeLayerId: string }
    params.layers[0].filterNodeId = FILTER_NODE_ID
    return node
}

function toExec(n: GraphNode): ExecutableNode {
    return { ...n, params: (n.params ?? {}) as ExecutableNode["params"] } as ExecutableNode
}

// Replicates useGraphPipelineSync's filter-graph mirror: per filtered layer,
// push the sidecar object (`filterGraph:<id>`, the executor's cache-identity +
// gate) and the native child GraphCore id (`filterGraphId:<id>`, what
// runChildImageGraph runs). `allNodes` is the full React graph (carries the
// filter subgraph node, which is NOT a pipeline-executed node here).
function mirrorFilterGraphs(allNodes: GraphNode[], pipe: UsePipelineResult): void {
    // The app's own mirror (#777): it re-runs an Image node whose filter changed.
    for (const node of allNodes) {
        if (node.type !== "image") continue
        mirrorLayerFilterGraphs(node.id,
            (node.params as { layers?: Array<{ id: string; filterNodeId?: string }> })?.layers,
            id => allNodes.find(n => n.id === id),
            { get: pipe.getNodeInstanceState, set: pipe.setNodeInstanceState },
            id => pipe.engine.invalidateNodeOutput(id))
    }
}

interface HarnessApi {
    pipe: UsePipelineResult
    dispatch: (action: NodeGraphAction) => void
    getGraph: () => Graph
}

function Harness({ initialGraph, onReady }: {
    initialGraph: Graph
    onReady: (api: HarnessApi) => void
}) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setTool] = useState<ToolMode>("select")

    const onActionApplied = useCallback((action: NodeGraphAction) => {
        if (action.type === "paramChange") {
            pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
        }
    }, [pipe])

    const { graph, handleAction } = useGraphActions(initialGraph, { onActionApplied })

    const graphRef = useRef(graph)
    graphRef.current = graph

    // Push ONLY the image node to the pipeline (the filter subgraph node lives
    // in the React graph for child-shadow registration, not as a pipeline node).
    // useGraphActions' mount effect already ran syncGraphToNativeShadow, so the
    // child GraphCore is registered and getChildGraphId resolves below.
    useEffect(() => {
        const execNodes = initialGraph.nodes.filter(n => n.type === "image").map(toExec)
        const phantoms = getInstancePhantomConnections(initialGraph.nodes)
        pipe.setGraph(execNodes, [...initialGraph.connections, ...phantoms])
        syncInstanceSharedState(execNodes, pipe.getNodeInstanceState, pipe.setNodeInstanceState)
        mirrorFilterGraphs(initialGraph.nodes, pipe)
        onReady({
            pipe,
            dispatch: handleAction,
            getGraph: () => graphRef.current,
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graph}
                                toolMode={tool}
                                onAction={handleAction}
                                playbackStore={pipe.playbackStore}
                                getNodeInstanceState={pipe.getNodeInstanceState}
                                setNodeInstanceState={pipe.setNodeInstanceState}
                                brushSettings={{
                                    size: 24,
                                    color: { r: 1, g: 0, b: 0 },
                                    opacity: 1.0,
                                    spacing: 0.1,
                                    blendMode: "normal",
                                    dynamics: { size: { min: 1.0, max: 1.0, curve: 1.0 } },
                                    smoothing: 0,
                                }}
                                onPaintStroke={(nodeId, paintVersion) => {
                                    // TRANSIENT, mirroring production: fires from
                                    // inside paint-action reverts too, where a
                                    // recording dispatch is an append during undo
                                    // playback (refused by the #497 guard).
                                    handleAction({
                                        type: "paramChange",
                                        nodeId, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true,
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

// readback helpers
function readback(textureId: string): { data: Uint8Array | number[]; width: number; height: number } | null {
    if (!magerie.gpu?.readbackTexture) return null
    return magerie.gpu.readbackTexture(textureId)
}
const isCyan = (r: number, g: number, b: number) => r < 80 && g > 170 && b > 170
const isBlack = (r: number, g: number, b: number) => r < 80 && g < 80 && b < 80

// Does the texture contain an inverted-red (cyan) pixel anywhere? (live display)
function hasCyan(textureId: string): boolean {
    const rb = readback(textureId)
    if (!rb) return false
    const d = rb.data
    for (let i = 0; i < d.length; i += 4) {
        if (isCyan(d[i], d[i + 1], d[i + 2])) return true
    }
    return false
}

describe("live filter during stroke — NodeGraph + usePipeline e2e (#387)", () => {
    test("filtered layer: display is filtered DURING the stroke and committed output is filtered at both ends", async () => {
        if (!magerie.graph || !magerie.pipeline || !magerie.gpu) {
            throw new Error("native bindings not bound")
        }

        const src = makeFilteredImageNode("src")
        const flt = makeFilterNode()
        const bottomLayerId = (src.params as { layers: Array<{ id: string }> }).layers[0].id

        let api: HarnessApi | null = null
        mountTestHarness(
            <Harness
                initialGraph={{ nodes: [src, flt], connections: [] }}
                onReady={(a) => { api = a }}
            />
        )
        expect(api).toBeTruthy()
        advanceFrames(3)
        await api!.pipe.execute()
        await sleep(60)

        // Register the invert filter's child GraphCore. useGraphHistory does this
        // at mount in production; do it explicitly so the test doesn't depend on
        // effect-ordering, then mirror the resolved id into instance state (what
        // useGraphPipelineSync.setPipelineGraph does).
        installChildGraphSyncProvider()
        const syncOk = syncGraphToNativeShadow({ nodes: [src, flt], connections: [] })
        mirrorFilterGraphs([src, flt], api!.pipe)

        // Sanity: the child GraphCore for the invert filter must be registered
        // and mirrored into instance state.
        const childId = getChildGraphId(FILTER_NODE_ID)
        if (!childId) throw new Error(`invert filter child GraphCore was not registered (syncGraphToNativeShadow returned ${syncOk})`)
        expect(api!.pipe.getNodeInstanceState("src", `filterGraphId:${bottomLayerId}`)).toBe(childId)

        // Bootstrap the bottom layer with opaque WHITE so the stroke has an
        // anchor texture (paint-flow-integration / bug-d BASELINE do this) and
        // the inverted background reads as an unambiguous BLACK.
        const whiteTex = magerie.gpu.createBlankTexture(CANVAS, CANVAS, 1, 1, 1, 1)
        api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${bottomLayerId}`, whiteTex)
        advanceFrames(2)

        // Switch to brush; select the node so the session is created.
        click("set-tool-brush")
        flushAll()
        advanceFrames(2)

        const srcEl = magerie.findElementByTestId("node-src")
        if (!srcEl) throw new Error("node-src not found")
        const rect = srcEl.getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2
        // Begin LEFT of center, end RIGHT of center — the two distinct locations.
        const ax = cx - rect.width * 0.22
        const bx = cx + rect.width * 0.22

        // Drive the real begin -> continue x2 -> end loop
        pointerSequence([{ type: "down", x: ax, y: cy, pressure: 1 }])
        advanceFrames(1)

        // Spy on the playback Image's setTextureId. During a filtered-layer
        // stroke this is the live filter's exclusive channel (both native
        // bindings bail), so every captured id is a live-filter composite.
        const pbEl = magerie.findElementByTestId(`playback-image-src`) as
            unknown as { setTextureId: (id: string) => unknown } | null
        if (!pbEl) throw new Error("playback-image-src not found")
        const pushedDuringStroke: string[] = []
        const realSet = pbEl.setTextureId.bind(pbEl)
        pbEl.setTextureId = (id: string) => { if (id) pushedDuringStroke.push(id); return realSet(id) }

        try {
            // continue x2. #488 P2a: moves only QUEUE samples - stamping and
            // the live-filter refresh run in the display-synced strokeFrame
            // rAF, which advanceFrames (timers only) never fires. forceRender
            // runs a real App::Update frame, exactly like a production vsync.
            // Real time between moves keeps the area-throttle (8ms for a
            // 1024^2 canvas) letting each frame's refresh through.
            pointerSequence([{ type: "move", x: cx, y: cy, pressure: 1 }])
            magerie.forceRender()
            await sleep(20); advanceFrames(2)

            pointerSequence([{ type: "move", x: bx, y: cy, pressure: 1 }])
            magerie.forceRender()
            await sleep(20); advanceFrames(2)

            // ASSERTION 1: DISPLAY filtered DURING the stroke
            // At least one mid-stroke push must read back as inverted (cyan).
            const liveFiltered = pushedDuringStroke.some(id =>
                magerie.gpu!.hasTexture(id) && hasCyan(id))
            if (!liveFiltered) {
                throw new Error(
                    `DISPLAY-during-stroke not filtered: ${pushedDuringStroke.length} texture(s) pushed to ` +
                    `playback-image-src, none contained an inverted-red (cyan) pixel. The live filter ` +
                    `(usePainting strokeFrame -> liveFilterController.refresh, #488 P2a) did not run or did not push.`,
                )
            }

            pointerSequence([{ type: "up", x: bx, y: cy, pressure: 1 }])
            advanceFrames(3)
        } finally {
            pbEl.setTextureId = realSet
        }

        // Commit: paintVersion bumped via onPaintStroke -> re-execute.
        await api!.pipe.execute()
        await sleep(80)
        advanceFrames(2)

        // ASSERTION 2: COMMITTED output filtered at BOTH ends
        const out = api!.pipe.getNodeOutput("src", "out-image")
        const outTex = out?.type === "image" ? out.handle.textureId : null
        if (!outTex || !magerie.gpu.hasTexture(outTex)) {
            throw new Error("committed src output texture missing")
        }
        const rb = readback(outTex)
        if (!rb) throw new Error("could not read back committed output")
        const W = rb.width, H = rb.height, d = rb.data

        // (a) Background (unpainted) must be inverted white = BLACK → the
        //     committed filter ran across the whole layer. Sample a corner.
        const corner = (3 * W + 3) * 4
        if (!isBlack(d[corner], d[corner + 1], d[corner + 2])) {
            throw new Error(
                `committed filter did NOT run: background corner reads ` +
                `(${d[corner]},${d[corner + 1]},${d[corner + 2]}), expected ~black (inverted white).`,
            )
        }

        // (b) The painted band (red -> cyan) must appear on BOTH halves of the
        //     canvas — the begin location (left) and the end location (right).
        let leftCyan = false, rightCyan = false
        for (let y = Math.floor(H * 0.25); y < Math.floor(H * 0.75); y++) {
            const row = y * W
            for (let x = 0; x < W; x++) {
                const i = (row + x) * 4
                if (isCyan(d[i], d[i + 1], d[i + 2])) {
                    if (x < W / 2) leftCyan = true
                    else rightCyan = true
                    if (leftCyan && rightCyan) break
                }
            }
            if (leftCyan && rightCyan) break
        }
        if (!(leftCyan && rightCyan)) {
            throw new Error(
                `committed stroke not filtered at both ends: leftCyan=${leftCyan}, rightCyan=${rightCyan}. ` +
                `Expected inverted-red (cyan) in both halves of the canvas.`,
            )
        }
        expect(leftCyan && rightCyan).toBe(true)

        magerie.gpu.releaseTexture(whiteTex)
    })
})

// The native canvas shows what the person sees (#766, reviewer P2 #3)

// A pass-through filter (image-in -> image-out): the "edit" the undo reverts.
function makePassSidecar(): SubgraphInternalGraph {
    return {
        nodes: [
            { id: "f-in", type: "image", label: "in", params: {}, exported: true },
            { id: "f-out", type: "image", label: "out", params: {}, exported: true },
        ] as unknown as SubgraphInternalGraph["nodes"],
        connections: [{ fromNodeId: "f-in", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" }],
        layout: { "f-in": { x: 0, y: 0 }, "f-out": { x: 200, y: 0 } },
    }
}

function pixelAt(textureId: string, x: number, y: number): [number, number, number] {
    const rb = readback(textureId)
    if (!rb) throw new Error(`no readback of ${textureId}`)
    const i = (y * rb.width + x) * 4
    return [rb.data[i], rb.data[i + 1], rb.data[i + 2]]
}

function firstCyan(textureId: string): { x: number; y: number } | null {
    const rb = readback(textureId)
    if (!rb) return null
    for (let i = 0; i < rb.data.length; i += 4) {
        if (isCyan(rb.data[i], rb.data[i + 1], rb.data[i + 2])) return { x: (i / 4) % rb.width, y: Math.floor(i / 4 / rb.width) }
    }
    return null
}

function countCyan(textureId: string): number {
    const rb = readback(textureId)
    if (!rb) return 0
    let n = 0
    for (let i = 0; i < rb.data.length; i += 4) if (isCyan(rb.data[i], rb.data[i + 1], rb.data[i + 2])) n++
    return n
}

/** A filtered Image node (invert) on a white layer, one red stroke painted
 *  and delivered by the pipeline: the recording holds it, nothing behind. */
async function paintFilteredStroke() {
    if (!magerie.graph || !magerie.pipeline || !magerie.gpu) throw new Error("native bindings not bound")
    const src = makeFilteredImageNode("src")
    const flt = makeFilterNode()
    const layerId = (src.params as { layers: Array<{ id: string }> }).layers[0].id
    let api: HarnessApi | null = null
    mountTestHarness(<Harness initialGraph={{ nodes: [src, flt], connections: [] }} onReady={(a) => { api = a }} />)
    advanceFrames(3)
    await api!.pipe.execute()
    await sleep(60)
    installChildGraphSyncProvider()
    syncGraphToNativeShadow({ nodes: [src, flt], connections: [] })
    mirrorFilterGraphs([src, flt], api!.pipe)
    const whiteTex = magerie.gpu.createBlankTexture(CANVAS, CANVAS, 1, 1, 1, 1)
    api!.pipe.setNodeInstanceState("src", `paintCanvasTextureId:${layerId}`, whiteTex)
    advanceFrames(2)
    click("set-tool-brush")
    flushAll()
    advanceFrames(2)

    const rect = magerie.findElementByTestId("node-src")!.getScreenRect()
    const cy = rect.y + rect.height / 2
    pointerSequence([{ type: "down", x: rect.x + rect.width * 0.3, y: cy, pressure: 1 }])
    advanceFrames(1)
    pointerSequence([{ type: "move", x: rect.x + rect.width * 0.7, y: cy, pressure: 1 }])
    magerie.forceRender(); await sleep(20); advanceFrames(2)
    pointerSequence([{ type: "up", x: rect.x + rect.width * 0.7, y: cy, pressure: 1 }])
    advanceFrames(3)
    await api!.pipe.execute()
    await sleep(80)
    advanceFrames(2)

    const session = getPaintSession("src")
    if (!session) throw new Error("no paint session for src")
    const handle = magerie.canvas!.get(session.canvasId)!
    return { api: api!, src, flt, session, handle, rect, whiteTex }
}

describe("layer filters on the native canvas and in the timelapse (#766)", () => {
    test("at rest the canvas shows the filter once, the timelapse ends on the node's output, and an edit and its undo each record", async () => {
        const { api, src, flt, session, handle, whiteTex } = await paintFilteredStroke()
        const out = api!.pipe.getNodeOutput("src", "out-image")
        const outTex = out?.type === "image" ? (out.handle as unknown as { textureId: string }).textureId : ""
        const ink = firstCyan(outTex)
        if (!ink) throw new Error("the node's output has no filtered stroke")
        // Liveness: the stroke is in the recording.
        expect(session.timelapseFrameCount()).toBeGreaterThanOrEqual(2)

        // The canvas composite = the node's output: the white ground inverted
        // ONCE (black, not white again), the red stroke cyan.
        const comp = handle.compositeTextureId()
        expect(isBlack(...pixelAt(comp, 3, 3))).toBe(true)
        expect(isCyan(...pixelAt(comp, ink.x, ink.y))).toBe(true)

        // The timelapse's last frame is the node's output.
        let n = session.timelapseFrameCount()
        let last = session.renderTimelapseFrame(n - 1)
        expect(isBlack(...pixelAt(last, 3, 3))).toBe(true)
        expect(isCyan(...pixelAt(last, ink.x, ink.y))).toBe(true)

        // A delivery from the same filter (the pipeline re-running it) is a
        // catch-up: nothing new to record. Liveness: it delivered a new texture.
        // The re-run needs a new paintVersion on the same pixels: with nothing
        // changed the filter sub-cache now hits and delivers nothing (#774;
        // this step leaned on its always-miss before).
        const filteredKey = `filteredTextureId:${(src.params as { layers: Array<{ id: string }> }).layers[0].id}`
        const before = api.pipe.getNodeInstanceState<string>("src", filteredKey)
        const srcNow = api.getGraph().nodes.find(nd => nd.id === "src")
        const version = ((srcNow?.params as { paintVersion?: number } | undefined)?.paintVersion ?? 0) + 1
        api.dispatch({ type: "paramChange", nodeId: "src", paramKey: "paintVersion", value: version, interim: false, transient: true })
        await api.pipe.execute()
        await sleep(80)
        advanceFrames(2)
        expect(api.pipe.getNodeInstanceState<string>("src", filteredKey)).not.toBe(before)
        expect(session.timelapseFrameCount()).toBe(n)

        // Edit the filter (invert -> pass-through): one layer op, the canvas
        // and the recording show the new filter.
        const edited = { ...flt, subgraph: makePassSidecar() } as GraphNode
        syncGraphToNativeShadow({ nodes: [src, edited], connections: [] })
        mirrorFilterGraphs([src, edited], api!.pipe)
        await api!.pipe.execute()
        await sleep(80)
        advanceFrames(2)
        expect(session.timelapseFrameCount()).toBe(n + 1)
        last = session.renderTimelapseFrame(n)
        expect(isBlack(...pixelAt(handle.compositeTextureId(), 3, 3))).toBe(false)
        expect(isBlack(...pixelAt(last, 3, 3))).toBe(false)

        // Undo it: back to invert, nothing stale left on the canvas.
        n = session.timelapseFrameCount()
        syncGraphToNativeShadow({ nodes: [src, flt], connections: [] })
        mirrorFilterGraphs([src, flt], api!.pipe)
        await api!.pipe.execute()
        await sleep(80)
        advanceFrames(2)
        expect(session.timelapseFrameCount()).toBe(n + 1)
        expect(isBlack(...pixelAt(handle.compositeTextureId(), 3, 3))).toBe(true)
        expect(isBlack(...pixelAt(session.renderTimelapseFrame(n), 3, 3))).toBe(true)

        magerie.gpu!.releaseTexture(whiteTex)
    })

    // A save can come before the pipeline delivers the filter's output for
    // new pixels. The flush catch-up runs the filter first, so the recording
    // ends on the stroke filtered, not on the old output (which the canvas
    // would land, and the dedup drop, as the frame before). (A close no
    // longer serializes: a same-document remount hands the session over.)
    test("a tap followed at once by a save ends the recording on the filter's output for it", async () => {
        const { api, session, handle, rect, whiteTex } = await paintFilteredStroke()
        const nativeLayer = session.activeLayerId
        const store = api.pipe.playbackStore
        const run = store.runFilterGraph.bind(store)
        let runs = 0
        store.runFilterGraph = (...a: Parameters<typeof run>) => { runs++; return run(...a) }
        try {
            // Nothing behind: a flush runs no filter.
            expect(handle.layerFilterBehind(nativeLayer)).toBe(false)
            session.serializeTimelapse()
            expect(runs).toBe(0)

            const n = session.timelapseFrameCount()
            const cyanBefore = countCyan(session.renderTimelapseFrame(n - 1))
            // A tap: down and up inside one frame, so the live preview
            // never runs and the pipeline has not delivered.
            const x = rect.x + rect.width * 0.5, y = rect.y + rect.height * 0.25
            pointerSequence([
                { type: "down", x, y, pressure: 1 },
                { type: "up", x, y, pressure: 1 },
            ])
            expect(handle.layerFilterBehind(nativeLayer)).toBe(true)   // liveness

            session.serializeTimelapse()
            expect(runs).toBe(1)
            const m = session.timelapseFrameCount()
            expect(m).toBe(n + 1)
            expect(countCyan(session.renderTimelapseFrame(m - 1))).toBeGreaterThan(cyanBefore)
        } finally {
            store.runFilterGraph = run
            magerie.gpu!.releaseTexture(whiteTex)
        }
    })
})
