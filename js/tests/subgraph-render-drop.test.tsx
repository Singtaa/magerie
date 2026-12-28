// An unrendered Image to Video inside a Subgraph renders on a Timeline drop
// (#874), beside the flat drop as the control.
//
// The drop finds the holder with the same walk at any depth, presses its
// Render where it lives (a press with the Subgraph path), wires the clip from
// the board Subgraph's output, and places the clip when the render lands: the
// Subgraph's video output reaching the playback store. The Render reads its
// frames from the interior table and commits the bake into the stored inside,
// one undo step. A Render whose level the person leaves stops out loud, flat
// or inside.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, getRect, getText, advanceFrames, settle, wallSleep, repoPath, missing, pointerSequence } from "./framework"
import { NodeGraphWithProviders, dragPortTo } from "./node-graph-utils"
import { createGraphNode, convertSelectionToSubgraph, installChildGraphSyncProvider } from "../src/node-graph"
import { planTimelineDrop, TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"
import { usePipeline, toExecutableNodes, PlaybackStore } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { useVideoRender, useFlipbookBake, useTimelapseBake, useFramesToVideo, restoreFlipbookFrames } from "../src/app"
import { ensureFlipbookSessions, ensureFlipbookFrame, releaseAllFlipbookSessions, createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses, getFlipbookSessions, flipbookAssetId } from "../src/canvas"
import { assetIdFromRef } from "../src/graph-model"

/** An asset id from its id or its `assets/` ref, as the document handle reads either. */
const bareId = (ref: string) => assetIdFromRef(ref) ?? ref
import type { CanvasStrokeOpts } from "../src/magerie"
import { computeUpstreamGraphHash } from "../src/video"
import { generateConnectionId, base64Decode } from "../src/document"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"
import { stagesLikeWrites } from "./test-helpers"
import { signingPortId } from "../src/nodes"

type Action = NodeGraphAction & { paramKey?: string; value?: unknown; nodeId?: string; graphPath?: string[]; buttonKey?: string; connection?: { fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }; graph?: Graph }

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const wire = (from: GraphNode, fromPort: string, to: GraphNode, toPort: string) => ({
    id: generateConnectionId(), fromNodeId: from.id, fromPortId: fromPort, toNodeId: to.id, toPortId: toPort,
})
const nodeOf = (g: Graph, id: string) => g.nodes.find(n => n.id === id)!
function group(graph: Graph, ids: string[]): { graph: Graph; wrapperId: string } {
    const r = convertSelectionToSubgraph(graph, new Set(ids))
    if (!r) throw new Error("group")
    return { graph: r.graph, wrapperId: r.wrapperId }
}
function videoOut(g: Graph, wrapperId: string, innerId: string): string {
    const id = nodeOf(g, wrapperId).outputs.find(p => p.type === "video" && p.id.endsWith(`-out-${innerId}`))?.id
    if (!id) throw new Error("no video output")
    return id
}

/** Time > Noise (offset) > Image to Video (never rendered) > exported Clip
 *  Media: a moving picture and the node that bakes it. */
function flatChain(): Graph {
    const time = createGraphNode({ type: "time", id: "time", x: 0, y: 0 })
    const noise = createGraphNode({ type: "noise", id: "noise", x: 200, y: 0, params: { width: 64, height: 48 } })
    const vr = createGraphNode({ type: "videoRender", id: "vr", x: 400, y: 0, label: "Rain", params: {
        durationSec: 1, fps: 8, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0,
    } })
    const cm = createGraphNode({ type: "clipMedia", id: "cm", x: 600, y: 0 })
    cm.exported = true
    return {
        nodes: [time, noise, vr, cm],
        connections: [
            wire(time, portOf(time, "out-value", true), noise, portOf(noise, "in-param-offsetY", false)),
            wire(noise, portOf(noise, "out-image", true), vr, portOf(vr, "in-image", false)),
            wire(vr, portOf(vr, "out-video", true), cm, portOf(cm, "in-media", false)),
        ],
    }
}

/** The chain grouped into S; S's video output reads the Clip Media. */
function oneDeep(): { graph: Graph; sub: string; out: string } {
    const g = group(flatChain(), ["time", "noise", "vr", "cm"])
    return { graph: g.graph, sub: g.wrapperId, out: videoOut(g.graph, g.wrapperId, "cm") }
}

/** S and a second exported Clip Media grouped once more, into S2. */
function twoDeep(): { graph: Graph; outer: string; sub: string; out: string } {
    const one = oneDeep()
    const cm2 = createGraphNode({ type: "clipMedia", id: "cm2", x: 600, y: 0 })
    cm2.exported = true
    const both: Graph = { nodes: [...one.graph.nodes, cm2], connections: [...one.graph.connections, wire(nodeOf(one.graph, one.sub), one.out, cm2, portOf(cm2, "in-media", false))] }
    const two = group(both, [one.sub, "cm2"])
    return { graph: two.graph, outer: two.wrapperId, sub: one.sub, out: videoOut(two.graph, two.wrapperId, "cm2") }
}

type Plan = ReturnType<typeof planTimelineDrop<GraphNode>>
/** kind:holder/path/board node wired/port wired. */
const planOf = (plan: Plan): string => {
    if (!plan) return "none"
    if (plan.kind !== "render") return plan.kind
    const path = (plan as { path?: string[] }).path ?? []
    const w = (plan as { wire?: { node: GraphNode; portId?: string } }).wire
    return `render:${plan.source.id}/${path.join(">") || "-"}/${w?.node.id ?? "-"}/${w?.portId ?? "-"}`
}

describe("Subgraph render drop: the plan (#874)", () => {
    test("control: an unrendered Image to Video on the board renders where it is", () => {
        const g = flatChain()
        expect(planOf(planTimelineDrop("cm", "video", g.nodes, g.connections, portOf(nodeOf(g, "cm"), "out-media", true)))).toBe("render:vr/-/-/-")
    })

    test("inside a Subgraph, it renders inside, wired from the board Subgraph", () => {
        const one = oneDeep()
        expect(planOf(planTimelineDrop(one.sub, "video", one.graph.nodes, one.graph.connections, one.out)))
            .toBe(`render:vr/${one.sub}/${one.sub}/${one.out}`)
    })

    test("two deep, the path names both Subgraphs", () => {
        const two = twoDeep()
        expect(planOf(planTimelineDrop(two.outer, "video", two.graph.nodes, two.graph.connections, two.out)))
            .toBe(`render:vr/${two.outer}>${two.sub}/${two.outer}/${two.out}`)
    })
})

// On the board

function timeline(x: number): GraphNode {
    const vt = createGraphNode({ type: "videoTimeline", x, y: 60, id: "vt1", label: "Timeline" })
    vt.width = 520
    vt.params = { ...(vt.params as Record<string, unknown>), tracks: [{ clips: [] }, { clips: [] }], width: 64, height: 48, fps: 8 } as never
    return vt
}
const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }
function lastTracks(actions: Action[]): Array<{ clips: Array<{ sourceGuid: string; duration: number }> }> {
    return (actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks").pop()?.value ?? []) as never
}

/** What the playback store holds once a render lands on `nodeId`'s video. */
function publishVideo(store: PlaybackStore, nodeId: string) {
    const desc = {
        schemaVersion: 2, width: 64, height: 48, fps: 8, duration: 1,
        tracks: [{ clips: [{ sourceRef: { path: "/t/rain.mp4", guid: "gRain", hasAudio: false }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] }],
    }
    store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map([[nodeId, JSON.stringify(desc)]]) })
}

describe("Subgraph render drop: on the board (#874)", () => {
    test("dropping the Subgraph's video presses the Render inside, and the clip lands when the render does", async () => {
        magerie.setWindowSize(1400, 900)
        const one = oneDeep()
        const w = nodeOf(one.graph, one.sub)
        w.x = 40
        w.y = 60
        const board: Graph = { nodes: [...one.graph.nodes, timeline(560)], connections: one.graph.connections }
        const actions: Action[] = []
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={board} playbackStore={store} onAction={(a) => actions.push(a as Action)} />)
        await settle("getRect('node-vt1').width > 0 && getRect(`node-${one.sub}`).width > 0", () => getRect("node-vt1").width > 0 && getRect(`node-${one.sub}`).width > 0, { budgetMs: 3000 })

        const vt = getRect("node-vt1")
        const p = { x: vt.x + TIMELINE_CHROME.gutterWidth + 40, y: vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 0.5 }
        expect(dragPortTo(one.sub, one.out, p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])

        const press = actions.find(a => a.type === "nodeButtonPress")
        expect(`${press?.nodeId}/${(press?.graphPath ?? []).join(">")}/${press?.buttonKey}`).toBe(`vr/${one.sub}/renderButton`)
        const added = () => actions.filter(a => a.type === "addConnection").map(a => `${a.connection!.fromNodeId}/${a.connection!.fromPortId}>${a.connection!.toNodeId}`)
        // Wired as the clip lands: a wait that ends with no clip leaves none.
        expect(added()).toEqual([])
        expect(getText("timeline-toast-text-vt1").startsWith("Rendering Rain")).toBe(true)
        expect(clipCount()).toBe("0")

        // The bake commits inside; the Subgraph's video then carries it.
        publishVideo(store, one.sub)
        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        expect(lastTracks(actions).flatMap(t => t.clips)[0]?.sourceGuid).toBe("gRain")
        expect(added()).toEqual([`${one.sub}/${one.out}>vt1`])
    })
})

// The engine and the Render

interface Api {
    pipe: UsePipelineResult
    render: (nodeId: string, graphPath?: string[]) => void
    actions: React.MutableRefObject<Action[]>
    graphRef: React.MutableRefObject<Graph>
    levelRef: React.MutableRefObject<Array<{ nodeId: string }>>
    captured: React.MutableRefObject<string[]>
}

/** The production wiring the Render uses: the engine with the child-graph
 *  shadow, a graph ref the dispatched actions update, a capturing document. */
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const graphRef = useRef<Graph>(graph)
    const actions = useRef<Action[]>([])
    const levelRef = useRef<Array<{ nodeId: string }>>([])
    const dispatchGraphActionRef = useRef((a: Action) => {
        actions.current.push(a)
        if (a.type === "setGraph" && a.graph) graphRef.current = a.graph
        else if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-subgraph-render-e2e"), [])
    const captured = useRef<string[]>([])
    const seq = useRef(0)
    const docHandleRef = useRef(stagesLikeWrites({ writeAsset: (id: string, _type: string, data: ArrayBuffer) => {
        magerie.fs.mkdir(captureDir, true)
        const p = magerie.fs.join(captureDir, `asset-${++seq.current}-${id}.mp4`)
        magerie.fs.writeFileBuffer(p, data)
        captured.current.push(p)
        return true
    } }))
    const { handleVideoRenderFromNode } = useVideoRender({
        pipelineEngine: pipe.engine, playbackStore: pipe.playbackStore,
        graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never,
        subgraphPathRef: levelRef as never,
    } as never)
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ pipe, render: handleVideoRenderFromNode as never, actions, graphRef, levelRef, captured })
    }, [])
    return null
}

async function mount(graph: Graph): Promise<Api> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    advanceFrames(3)
    await wallSleep(30)
    flushAll()
    if (!api) throw new Error("harness")
    await (api as Api).pipe.engine.execute()
    flushAll()
    return api
}

const thumbAt = (path: string, t: number) =>
    new Promise<{ textureId: string } | null>((res) => magerie.video.thumbnail(path, t, 32, res))
function meanDiff(a: { textureId: string }, b: { textureId: string }): number {
    const da = magerie.gpu!.readbackTexture(a.textureId)!.data
    const db = magerie.gpu!.readbackTexture(b.textureId)!.data
    let d = 0
    const n = Math.min(da.length, db.length)
    for (let i = 0; i < n; i++) d += Math.abs(da[i] - db[i])
    return d / (n / 4)
}

/** The stored Image to Video at `path` in `graph`. */
function storedNode(graph: Graph, path: string[], id: string): GraphNode | undefined {
    let level: ReadonlyArray<GraphNode> = graph.nodes
    for (const sg of path) {
        const inside = (level.find(n => n.id === sg)?.subgraph as { nodes?: GraphNode[] } | undefined)?.nodes
        if (!inside) return undefined
        level = inside
    }
    return level.find(n => n.id === id)
}
function storedLevel(graph: Graph, path: string[]): { nodes: GraphNode[]; connections: Graph["connections"] } {
    let level: { nodes: GraphNode[]; connections: Graph["connections"] } = graph
    for (const sg of path) level = level.nodes.find(n => n.id === sg)!.subgraph as never
    return level
}

/** The #873 fixture clip: 2 s, 64x48 at 8 fps. */
function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
}

/** Video Proxy > exported Clip Media. */
function proxyChain(): Graph {
    const vp = createGraphNode({
        type: "videoProxy", id: "vp", x: 0, y: 0,
        params: { sourcePath: fixturePath(), sourceGuid: "gIn", duration: 2, fps: 8, width: 64, height: 48, hasAudio: false, codec: "avc1" },
    })
    const cm = createGraphNode({ type: "clipMedia", id: "cm", x: 300, y: 0 })
    cm.exported = true
    return { nodes: [vp, cm], connections: [wire(vp, portOf(vp, "out-video", true), cm, portOf(cm, "in-media", false))] }
}

describe("Subgraph render drop: the engine (#874)", () => {
    const inStore = (api: Api, id: string) => api.pipe.playbackStore.getSnapshot().nodeVideoOutputs.get(id) ?? ""

    test("control: a Clip Media's video on the board reaches the playback store", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const api = await mount(proxyChain())
        await settle("gIn in the store", () => inStore(api, "cm").includes("gIn"), { budgetMs: 2000 })
    })

    // A Subgraph's outputs are its own ports, not its definition's (it has
    // none), so a video one never reached the store, and the drop's wait
    // could not hear the render land.
    test("a Subgraph's video output reaches the playback store", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const g = group(proxyChain(), ["vp", "cm"])
        const api = await mount(g.graph)
        // Liveness: the board ran the inside (the Subgraph has its output).
        expect(api.pipe.engine.getNodeOutput(g.wrapperId, videoOut(g.graph, g.wrapperId, "cm"))?.type).toBe("video")
        await settle("gIn in the store", () => inStore(api, g.wrapperId).includes("gIn"), { budgetMs: 2000 })
    })
})

function stubAlerts(): { titles: string[]; restore: () => void } {
    const titles: string[] = []
    const dialog = magerie.dialog as unknown as { showAlert: (o: { title: string }, cb: () => void) => void }
    const original = dialog.showAlert
    dialog.showAlert = (o, cb) => { titles.push(o.title); cb() }
    return { titles, restore: () => { dialog.showAlert = original } }
}

describe("Subgraph render drop: the Render (#874)", () => {
    for (const inside of [false, true]) {
        test(`${inside ? "inside a Subgraph" : "control, on the board"}: renders a moving picture and keeps the bake where the node lives`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const one = oneDeep()
            const graph = inside ? one.graph : flatChain()
            const path = inside ? [one.sub] : []
            const api = await mount(graph)
            api.render("vr", inside ? path : undefined)
            const baked = () => {
                const n = storedNode(api.graphRef.current, path, "vr")
                return !!(n?.params as { assetRef?: string } | undefined)?.assetRef
            }
            await settle("the bake", baked, { budgetMs: 10000 })
            const vr = storedNode(api.graphRef.current, path, "vr")!.params as Record<string, unknown>
            expect(typeof vr.sourceGuid === "string" && (vr.sourceGuid as string).length > 0).toBe(true)
            const level = storedLevel(api.graphRef.current, path)
            expect(vr.bakeGraphHash).toBe(computeUpstreamGraphHash("vr", level.nodes, level.connections, signingPortId))
            if (inside) {
                // One undo step, written into the stored inside.
                const writes = api.actions.current.filter(a => a.type === "setGraph" || a.paramKey !== undefined)
                expect(writes.map(a => a.type).join(",")).toBe("setGraph")
            }
            // The picture moved under the Render's clock.
            expect(api.captured.current.length).toBe(1)
            const early = await thumbAt(api.captured.current[0], 0.05)
            const late = await thumbAt(api.captured.current[0], 0.9)
            expect(!!early && !!late).toBe(true)
            if (!early || !late) return
            expect(meanDiff(early, late) > 2 ? "moved" : "the same frame throughout").toBe("moved")
            magerie.gpu.releaseTexture(early.textureId)
            magerie.gpu.releaseTexture(late.textureId)
            api.captured.current.forEach(p => magerie.fs.delete(p))
        })

        test(`${inside ? "inside a Subgraph" : "control, on the board"}: leaving the level mid-render stops it out loud and keeps nothing`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            const one = oneDeep()
            const graph = inside ? one.graph : flatChain()
            const path = inside ? [one.sub] : []
            const vrNode = storedNode(graph, path, "vr")!
            // Long enough to leave mid-way.
            vrNode.params = { ...(vrNode.params as Record<string, unknown>), durationSec: 4, fps: 24 } as never
            const api = await mount(graph)
            const alerts = stubAlerts()
            const floor = Math.max(0, ...magerie.progress.getSnapshot().map(e => e.id))
            try {
                api.render("vr", inside ? path : undefined)
                // Liveness: the Render is running.
                await settle("(magerie.progress?.getSnapshot() ?? []).some(e => e.status === 'active')", () => (magerie.progress?.getSnapshot() ?? []).some(e => e.status === "active"), { budgetMs: 3000 })
                api.levelRef.current = [{ nodeId: "elsewhere" }]
                await settle("the Render Stopped alert", () => alerts.titles.includes("Render Stopped"), { budgetMs: 5000, diagnose: () => `alerts: ${alerts.titles.join(",") || "none"}` })
                await wallSleep(200)
                flushAll()
                const n = storedNode(api.graphRef.current, path, "vr")
                expect((n?.params as { assetRef?: string } | undefined)?.assetRef ?? "").toBe("")
                // The stopped Render ends its progress (#896). Before: clear()
                // on the still-active entry did nothing, so "Rendering video"
                // stayed active for good.
                expect(magerie.progress.getSnapshot().filter(e => e.id > floor && e.status === "active").map(e => e.label)).toEqual([])
            } finally {
                alerts.restore()
                api.captured.current.forEach(p => magerie.fs.delete(p))
            }
        })
    }
})

// A Subgraph's picture into an Image to Video (#1049). A Subgraph's outputs
// are its own ports, stored only under their prefixed ids. The Render read
// its feed by a short id it made up, got nothing, and said "Nothing to
// Render". Inside a Subgraph the read goes through the interior table.

describe("Subgraph render drop: a Subgraph's picture into the Render (#1049)", () => {
    for (const inside of [false, true]) {
        test(`${inside ? "one level inside" : "on the board"}: renders what the Subgraph makes`, async () => {
            if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
            // Time > Noise grouped into S; S's picture feeds the Render.
            const fed = group(flatChain(), ["time", "noise"])
            const outer = inside ? group(fed.graph, [fed.wrapperId, "vr", "cm"]) : null
            const graph = outer ? outer.graph : fed.graph
            const path = outer ? [outer.wrapperId] : []
            // Premise: the Render's feed is S's own output port.
            const feed = storedLevel(graph, path).connections.find(c => c.toNodeId === "vr" && c.toPortId.includes("in-image"))
            expect(`${feed?.fromNodeId}/${feed?.fromPortId.startsWith(`${fed.wrapperId}-out-`)}`).toBe(`${fed.wrapperId}/true`)
            const api = await mount(graph)
            const alerts = stubAlerts()
            try {
                api.render("vr", inside ? path : undefined)
                const baked = () => !!(storedNode(api.graphRef.current, path, "vr")?.params as { assetRef?: string } | undefined)?.assetRef
                await settle("the bake or an alert", () => baked() || alerts.titles.length > 0, { budgetMs: 10000 })
                expect(alerts.titles).toEqual([])
                expect(baked()).toBe(true)
                expect(api.captured.current.length).toBe(1)
            } finally {
                alerts.restore()
                api.captured.current.forEach(p => magerie.fs.delete(p))
            }
        })
    }
})

// The other Renders inside a Subgraph (#874 phase 2)

const RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAAeUlEQVR4nO3QMREAIAzAwIqof3nYABk/kOH3XObs3p+NDtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QHvOEZ1pAxPhIwAAAABJRU5ErkJggg=="
const BLUE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAAeUlEQVR4nO3QMREAIAzAwIqof3nYABk/kOH3XGb33J+NDtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QGuADtAaoAO0BugArQE6QHsc9J1pIXZNOgAAAABJRU5ErkJggg=="

interface BakeApi {
    flipbook: (nodeId: string, graphPath?: string[]) => void
    timelapse: (nodeId: string, graphPath?: string[]) => void
    framesToVideo: (nodeId: string, graphPath?: string[]) => void
    pipe: UsePipelineResult
    actions: React.MutableRefObject<Action[]>
    graphRef: React.MutableRefObject<Graph>
    levelRef: React.MutableRefObject<Array<{ nodeId: string }>>
    captured: React.MutableRefObject<string[]>
}

/** The three Renders with the wiring their presses use: the engine and the
 *  child-graph shadow (Frames to Video reads it), a graph ref the dispatched
 *  actions update, a capturing document that serves two PNG frames. */
function BakeHarness({ graph, onReady }: { graph: Graph; onReady: (api: BakeApi) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const graphRef = useRef<Graph>(graph)
    const actions = useRef<Action[]>([])
    const levelRef = useRef<Array<{ nodeId: string }>>([])
    const dispatchGraphActionRef = useRef((a: Action) => {
        actions.current.push(a)
        if (a.type === "setGraph" && a.graph) graphRef.current = a.graph
        else if (a.paramKey) graphRef.current = { ...graphRef.current, nodes: graphRef.current.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey!]: a.value } } : n) }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-subgraph-bakes-e2e"), [])
    const captured = useRef<string[]>([])
    const seq = useRef(0)
    const docHandleRef = useRef(stagesLikeWrites({
        writeAsset: (id: string, _type: string, data: ArrayBuffer) => {
            magerie.fs.mkdir(captureDir, true)
            const p = magerie.fs.join(captureDir, `asset-${++seq.current}-${id}.mp4`)
            magerie.fs.writeFileBuffer(p, data)
            captured.current.push(p)
            return true
        },
        // Two PNG frames, and the same two as a saved Flipbook's frames.
        // A saved frame by its id or its assets/ ref, as the document's handle takes it.
        readAsset: (ref: string) => ref === "assets/red.png" || bareId(ref) === flipbookAssetId("fbS", "frame-a") ? base64Decode(RED_PNG)
            : ref === "assets/blue.png" || bareId(ref) === flipbookAssetId("fbS", "frame-b") ? base64Decode(BLUE_PNG) : null,
    }))
    const common = {
        graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never,
        docHandleRef: docHandleRef as never, subgraphPathRef: levelRef as never,
    }
    const { handleFlipbookBakeFromNode } = useFlipbookBake(common)
    const { handleTimelapseBakeFromNode } = useTimelapseBake(common)
    const { handleFramesToVideoFromNode } = useFramesToVideo({ ...common, pipelineEngine: pipe.engine })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({
            flipbook: handleFlipbookBakeFromNode, timelapse: handleTimelapseBakeFromNode, framesToVideo: handleFramesToVideoFromNode,
            pipe, actions, graphRef, levelRef, captured,
        })
    }, [])
    return null
}

async function mountBakes(graph: Graph): Promise<BakeApi> {
    let api: BakeApi | null = null
    mountTestHarness(<BakeHarness graph={graph} onReady={(a) => { api = a }} />)
    advanceFrames(3)
    await wallSleep(30)
    flushAll()
    if (!api) throw new Error("harness")
    await (api as BakeApi).pipe.engine.execute()
    flushAll()
    return api
}

const strokeOpts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
})

/** A two-frame Flipbook, frame A held twice, at 4 fps. */
function flipbookOnly(): Graph {
    const fb = createGraphNode({
        type: "flipbook", id: "fbS", x: 0, y: 0, label: "Walk",
        params: {
            fps: 4, loop: true, width: 64, height: 64, backgroundColor: "#ffffff",
            onionEnabled: false, onionBefore: 2, onionAfter: 1, onionOpacity: 0.35, activeFrame: 0,
            frames: [{ id: "frame-a", hold: 2 }, { id: "frame-b", hold: 1 }],
            assetRef: "", sourceGuid: "", bakeFps: 0, bakeFrameCount: 0, bakeDurationSec: 0, bakeRevision: 0, lastBakeAt: 0,
        } as never,
    })
    return { nodes: [fb], connections: [] }
}
function paintFlipbook(): void {
    ensureFlipbookSessions("fbS", 64, 64)
    for (const [id, color, x] of [["frame-a", { r: 1, g: 0, b: 0, a: 1 }, 20], ["frame-b", { r: 0, g: 1, b: 0, a: 1 }, 44]] as const) {
        const f = ensureFlipbookFrame("fbS", id)!
        f.session.begin(f.layerId, strokeOpts(color))
        f.session.dab(x, 32, 8, 1, 0)
        f.session.commit()
    }
}

/** Image > Timelapse. */
function timelapseChain(): Graph {
    const img = createGraphNode({ type: "image", id: "imgS", x: 0, y: 0 })
    const tl = createGraphNode({
        type: "videoTimelapse", id: "tlS", x: 400, y: 0, label: "Process",
        params: { targetDurationSec: 1, holdLastSec: 0, pacing: "fit", maxGapSec: 3, assetRef: "", sourceGuid: "", width: 0, height: 0, bakeDurationSec: 0, bakeFps: 0, bakeFrameCount: 0, bakePacing: "fit", bakeMaxGapSec: 0, bakeUpstreamId: "", bakeHistoryHash: "", lastBakeAt: 0 },
    })
    return { nodes: [img, tl], connections: [wire(img, portOf(img, "out-image", true), tl, portOf(tl, "in-image", false))] }
}
function paintImage(): boolean {
    clearPendingTimelapses()
    const session = createNativeStrokeSession(64, 64)
    if (!session) return false
    const layer = session.addLayer()
    for (const [color, x] of [[{ r: 1, g: 0, b: 0, a: 1 }, 16], [{ r: 0, g: 1, b: 0, a: 1 }, 48]] as const) {
        session.begin(layer, strokeOpts(color))
        session.dab(x, x, 6, 1, 0)
        session.commit()
    }
    registerPaintSession("imgS", session)
    return true
}

/** A baked Frame Baker (a red and a blue frame) > Frames to Video. */
function framesChain(): Graph {
    const fbk = createGraphNode({
        type: "frameBaker", id: "fbk", x: 0, y: 0,
        params: { resultRefs: ["assets/red.png", "assets/blue.png"], resultHolds: [1, 1], width: 64, height: 48, lastBakeAt: 7 } as never,
    })
    const f2v = createGraphNode({ type: "framesToVideo", id: "f2v", x: 400, y: 0, label: "Cards", params: { fps: 4, backgroundColor: "#ffffff" } as never })
    return { nodes: [fbk, f2v], connections: [wire(fbk, portOf(fbk, "out-frames", true), f2v, portOf(f2v, "in-frames", false))] }
}

type Kind = { name: string; render: (api: BakeApi) => BakeApi["flipbook"]; node: string; graph: () => Graph; ids: string[]; prepare: () => boolean; quiet: boolean; frames: number; upstream?: string }
const KINDS: Kind[] = [
    { name: "Flipbook", render: a => a.flipbook, node: "fbS", graph: flipbookOnly, ids: ["fbS"], prepare: () => { paintFlipbook(); return true }, quiet: true, frames: 3 },
    { name: "Timelapse", render: a => a.timelapse, node: "tlS", graph: timelapseChain, ids: ["imgS", "tlS"], prepare: paintImage, quiet: false, frames: 30, upstream: "imgS" },
    { name: "Frames to Video", render: a => a.framesToVideo, node: "f2v", graph: framesChain, ids: ["fbk", "f2v"], prepare: () => true, quiet: false, frames: 2, upstream: "fbk" },
]

/** The kind's chain, its video exported through a Clip Media (the shape a
 *  drop arrives through: the export is what runs the chain inside), flat
 *  or grouped into S. */
function placed(kind: Kind, inside: boolean): { graph: Graph; path: string[] } {
    const chain = kind.graph()
    const holder = nodeOf(chain, kind.node)
    const cm = createGraphNode({ type: "clipMedia", id: "cmK", x: 800, y: 0 })
    cm.exported = true
    const withClip: Graph = { nodes: [...chain.nodes, cm], connections: [...chain.connections, wire(holder, portOf(holder, "out-video", true), cm, portOf(cm, "in-media", false))] }
    if (!inside) return { graph: withClip, path: [] }
    const g = group(withClip, [...kind.ids, "cmK"])
    return { graph: g.graph, path: [g.wrapperId] }
}

describe("Subgraph render drop: the other Renders (#874 phase 2)", () => {
    for (const kind of KINDS) {
        test(`${kind.name} inside a Subgraph: a drop plans its Render inside, wired from the Subgraph`, () => {
            const { graph, path } = placed(kind, true)
            const out = videoOut(graph, path[0], "cmK")
            expect(planOf(planTimelineDrop(path[0], "video", graph.nodes, graph.connections, out))).toBe(`render:${kind.node}/${path[0]}/${path[0]}/${out}`)
        })

        for (const inside of [false, true]) {
            test(`${kind.name}, ${inside ? "inside a Subgraph" : "control, on the board"}: renders and keeps the bake where the node lives`, async () => {
                if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
                releaseAllFlipbookSessions()
                const { graph, path } = placed(kind, inside)
                const api = await mountBakes(graph)
                if (!kind.prepare()) return skip(missing("native-stroke-sessions"))
                kind.render(api)(kind.node, inside ? path : undefined)
                const stored = () => (storedNode(api.graphRef.current, path, kind.node)?.params ?? {}) as Record<string, unknown>
                await settle("the bake", () => !!stored().assetRef, { budgetMs: 10000 })
                expect(stored().bakeFrameCount).toBe(kind.frames)
                if (kind.upstream) expect(stored().bakeUpstreamId).toBe(kind.upstream)
                expect(api.captured.current.length).toBe(1)
                const writes = api.actions.current.filter(a => a.type === "setGraph" || a.paramKey !== undefined)
                if (inside) {
                    // Into the stored inside, one setGraph: one undo step, or
                    // none for a quiet bake that still dirties.
                    expect(writes.map(a => `${a.type}${(a as { transient?: boolean }).transient ? ":quiet" : ""}${(a as { dirties?: boolean }).dirties ? ":dirties" : ""}`).join(","))
                        .toBe(kind.quiet ? "setGraph:quiet:dirties" : "setGraph")
                } else {
                    expect(writes.every(a => a.type === "paramChange" && !!(a as { transient?: boolean }).transient === kind.quiet)).toBe(true)
                }
                api.captured.current.forEach(p => magerie.fs.delete(p))
                releaseAllFlipbookSessions()
                unregisterPaintSession("imgS")
            })

            test(`${kind.name}, ${inside ? "inside a Subgraph" : "control, on the board"}: leaving the level mid-render stops it out loud and keeps nothing`, async () => {
                if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
                releaseAllFlipbookSessions()
                const { graph, path } = placed(kind, inside)
                const api = await mountBakes(graph)
                if (!kind.prepare()) return skip(missing("native-stroke-sessions"))
                const alerts = stubAlerts()
                const floor = Math.max(0, ...magerie.progress.getSnapshot().map(e => e.id))
                try {
                    kind.render(api)(kind.node, inside ? path : undefined)
                    // Liveness: the Render started.
                    expect((magerie.progress?.getSnapshot() ?? []).some(e => e.status === "active")).toBe(true)
                    api.levelRef.current = [{ nodeId: "elsewhere" }]
                    await settle("the Render Stopped alert", () => alerts.titles.includes("Render Stopped"), { budgetMs: 5000, diagnose: () => `alerts: ${alerts.titles.join(",") || "none"}` })
                    await wallSleep(200)
                    flushAll()
                    expect(String(storedNode(api.graphRef.current, path, kind.node)?.params?.assetRef ?? "")).toBe("")
                    expect(api.captured.current.length).toBe(0)
                    // The stopped Render ends its progress (#896): the shared
                    // stop cleared a still-active entry, which keeps it.
                    expect(magerie.progress.getSnapshot().filter(e => e.id > floor && e.status === "active").map(e => e.label)).toEqual([])
                } finally {
                    alerts.restore()
                    api.captured.current.forEach(p => magerie.fs.delete(p))
                    releaseAllFlipbookSessions()
                    unregisterPaintSession("imgS")
                }
            })
        }
    }

    test("a Frame inside a Subgraph is not offered a Render on a drop: a Subgraph keeps no Frame members", () => {
        const frame = createGraphNode({ type: "vectorFrame", id: "vf", x: 0, y: 0 })
        const cm = createGraphNode({ type: "clipMedia", id: "cmF", x: 400, y: 0 })
        cm.exported = true
        const flat: Graph = { nodes: [frame, cm], connections: [wire(frame, portOf(frame, "out-video", true), cm, portOf(cm, "in-media", false))] }
        // Liveness: on the board, the same Frame is a render.
        expect(planOf(planTimelineDrop("cmF", "video", flat.nodes, flat.connections, portOf(cm, "out-media", true)))).toBe("render:vf/-/-/-")
        const g = group(flat, ["vf", "cmF"])
        expect(planOf(planTimelineDrop(g.wrapperId, "video", g.graph.nodes, g.graph.connections, videoOut(g.graph, g.wrapperId, "cmF")))).toBe("none")
    })
})

// A Flipbook's frame canvases exist only once its board has been shown; after
// an open its frames are the document's assets until then. A drop renders a
// Flipbook inside a Subgraph nobody entered since the open.
describe("Subgraph render drop: a Flipbook whose board was never shown", () => {
    for (const inside of [false, true]) {
        test(`${inside ? "inside a Subgraph" : "control, on the board"}: renders the document's frames`, async () => {
            if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
            releaseAllFlipbookSessions()
            const chain = flipbookOnly()
            // The frames' saved size (the test PNGs are 64x48).
            const fb = nodeOf(chain, "fbS")
            fb.params = { ...fb.params, height: 48 } as never
            const kind = KINDS[0]
            const { graph, path } = placed({ ...kind, graph: () => chain }, inside)
            const api = await mountBakes(graph)
            // As an open leaves it: the frames parked, no canvas store.
            const frameIds = ["frame-a", "frame-b"]
            // No file behind it: the frames are read here (locateAsset null).
            const doc = { readAsset: (ref: string) => bareId(ref) === flipbookAssetId("fbS", "frame-a") ? base64Decode(RED_PNG) : bareId(ref) === flipbookAssetId("fbS", "frame-b") ? base64Decode(BLUE_PNG) : null, locateAsset: () => null }
            restoreFlipbookFrames({ assets: frameIds.map(id => ({ id: flipbookAssetId("fbS", id), type: "canvasData" })) } as never, doc as never)
            expect(getFlipbookSessions("fbS") ? "store" : "no store").toBe("no store")
            const alerts = stubAlerts()
            try {
                api.flipbook("fbS", inside ? path : undefined)
                const stored = () => (storedNode(api.graphRef.current, path, "fbS")?.params ?? {}) as Record<string, unknown>
                await settle("the bake", () => !!stored().assetRef || alerts.titles.length > 0, { budgetMs: 10000 })
                expect(stored().assetRef ? "baked" : `not baked (alerts: ${alerts.titles.join(",") || "none"})`).toBe("baked")
                expect(stored().bakeFrameCount).toBe(3)
                expect(api.captured.current.length).toBe(1)
                // Where a store would start: an untouched reload still reads fresh.
                expect(stored().bakeRevision).toBe(0)
                // Reading the frames made no store.
                expect(getFlipbookSessions("fbS") ? "store" : "no store").toBe("no store")
            } finally {
                alerts.restore()
                api.captured.current.forEach(p => magerie.fs.delete(p))
                releaseAllFlipbookSessions()
            }
        })
    }
})
