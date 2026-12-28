// #1060, the two gaps P2e left.
//
// Convert to Subgraph on Proxy > Levels: the slot takes Levels' own port
// type, an image slot, so the Subgraph follows its input and is lowered as
// P2e lowers one. An instance of it on an image and a side input from the
// board then keep their own pictures: lowered on the child graph, they would
// share the inside's bare-id cache entries.
//
// Stepping into a Subgraph fed a video: its region runs the inside on each
// frame, so the board's pass leaves no rows to seed its proxies from. The
// step in waits for the frame entering it at the playhead (decoded, then any
// filter before it run on it), seeds the proxies with it and with the side
// inputs' board pictures, and the inside runs on that. Navigating away while
// the frame decodes keeps the person where they went.

import React, { useEffect, useMemo, useRef } from "react"
import { describe, test, expect, skip, missing, mountTestHarness, flushAll, wallSleep } from "./framework"
import { FED_W as W, FED_H as H, FED_FPS as FPS, solidFrame, proxyNode, redVideo, newEngine, videoOut, pixelOf, writeTestVideoFrames } from "./test-helpers"
import { isGPUAvailable, toExecutableNodes, usePipeline } from "../src/pipeline"
import type { NativePipelineEngine, UsePipelineResult, VideoTransportHandle } from "../src/pipeline"
import { useSubgraphNavigation, seedEnteredInputs, enteredBoard, runFilterChain } from "../src/app"
import type { SubgraphFrame, UseSubgraphNavigationResult } from "../src/app"
import { createEmptyActionBar } from "../src/action-bar"
import type { ActionBarData } from "../src/action-bar"
import { createGraphNode, installChildGraphSyncProvider, convertSelectionToSubgraph } from "../src/node-graph"
import type { Graph, GraphNode, GraphCommandBridge } from "../src/node-graph"
import type { Connection } from "../src/graph-model"
import { decodeRegionRef } from "../src/video"
import type { VideoCompositionDesc } from "../src/video"

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id
const link = (id: string, from: GraphNode, fromSuffix: string, to: GraphNode, toSuffix: string): Connection =>
    ({ id, fromNodeId: from.id, fromPortId: portOf(from, fromSuffix, true), toNodeId: to.id, toPortId: portOf(to, toSuffix, false) })
const near = (rgb: number[], want: number[]) => rgb.every((v, i) => Math.abs(v - want[i]!) <= 2) ? "near" : `got ${rgb.join(",")}`

/** A Video Proxy over the red clip, as the board holds one. */
async function boardProxy(): Promise<GraphNode> {
    return createGraphNode({ type: "videoProxy", id: "proxy", x: 0, y: 0, params: { ...proxyNode(await redVideo()).params } })
}

/** The red clip's first frame as the decoder gives it: H.264 moves the red
 *  a little, and on each platform its own way. */
function decodedPixel(graph: Graph): Promise<number[]> {
    const path = graph.nodes.find(n => n.id === "proxy")!.params!.sourcePath as string
    return new Promise((resolve, reject) => magerie.video.thumbnail(path, 0, Math.max(W, H), (r) => {
        if (!r) return reject(new Error("the red clip did not decode"))
        const px = pixelOf(r.textureId).slice(0, 3)
        magerie.gpu!.releaseTexture(r.textureId)
        resolve(px)
    }))
}

/** `select` (one filter) grouped by Convert to Subgraph, an Invert after it
 *  so the wrapper gets an output slot. */
function convert(graph: Graph, select: string[]): { graph: Graph; wrapper: GraphNode } {
    const filter = graph.nodes.find(n => n.id === select[0])!
    const after = createGraphNode({ type: "invert", id: "after", x: 600, y: 0 })
    const res = convertSelectionToSubgraph({
        nodes: [...graph.nodes, after],
        connections: [...graph.connections, link("c-after", filter, "out-image", after, "in-image")],
    }, new Set(select))
    if (!res) throw new Error("nothing converted")
    return { graph: res.graph, wrapper: res.graph.nodes.find(n => n.id === res.wrapperId)! }
}

/** The one region step of `desc`, run on a red frame; its probe pixel. */
function runStep(engine: NativePipelineEngine, desc: VideoCompositionDesc, owned: string[]): number[] {
    const steps = (desc.filters ?? []).map(f => decodeRegionRef(f.ref))
    expect(steps.length).toBe(1)
    const step = steps[0]!
    const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
    owned.push(frame)
    const out = engine.runRegion(step.g, step.in.map(([nodeId, portId]) => ({ nodeId, portId, textureId: frame, width: W, height: H })),
        step.out[0], step.out[1], W, H, 0)
    if (!out) throw new Error("runRegion gave nothing")
    owned.push(out)
    return pixelOf(out).slice(0, 3)
}

const dimmed = (id: string) => createGraphNode({ type: "levels", id, x: 300, y: 0, params: { outputWhite: 0.5 } })

describe("Filters on video: Convert to Subgraph on a fed filter", () => {
    test("Proxy > Levels grouped: an image slot, and the Subgraph gives a video whose region runs Levels", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = await boardProxy()
        const levels = dimmed("levels")
        const { graph, wrapper } = convert({ nodes: [proxy, levels], connections: [link("c1", proxy, "out-video", levels, "in-image")] }, ["levels"])
        expect(wrapper.inputs.map(p => p.type)).toEqual(["image"])
        const outPort = wrapper.outputs.find(p => p.type === "image")!.id
        installChildGraphSyncProvider()
        const engine = newEngine(toExecutableNodes(graph.nodes), graph.connections)
        const owned: string[] = []
        try {
            await engine.execute()
            expect(near(runStep(engine, videoOut(engine, wrapper.id, outPort), owned), [100, 0, 0])).toBe("near")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            engine.dispose()
        }
    })

    test("an instance of the converted Subgraph on an image keeps its picture while the fed one runs", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = await boardProxy()
        const levels = dimmed("levels")
        const { graph, wrapper } = convert({ nodes: [proxy, levels], connections: [link("c1", proxy, "out-video", levels, "in-image")] }, ["levels"])
        const outPort = wrapper.outputs.find(p => p.type === "image")!.id
        const instance = createGraphNode({ type: "subgraph", id: "inst", x: 0, y: 300, label: wrapper.label, params: wrapper.params ? { ...wrapper.params } : undefined })
        instance.instanceOf = wrapper.id
        const solid = createGraphNode({ type: "solidColor", id: "solid", x: -300, y: 300, params: { color: "#00c800", width: W, height: H } })
        const instIn = instance.inputs.find(p => p.type === "image")!.id
        const instOut = instance.outputs.find(p => p.type === "image")!.id
        installChildGraphSyncProvider()
        const engine = newEngine(toExecutableNodes([...graph.nodes, instance, solid]), [
            ...graph.connections,
            { id: "c2", fromNodeId: "solid", fromPortId: portOf(solid, "out-image", true), toNodeId: "inst", toPortId: instIn },
        ])
        const owned: string[] = []
        const picture = (): string => {
            const out = engine.getNodeOutput("inst", instOut)
            return out?.type === "image" && out.handle.isGPU ? near(pixelOf(out.handle.textureId).slice(0, 3), [0, 100, 0]) : `no picture (${out?.type ?? "missing"})`
        }
        try {
            await engine.execute()
            // Liveness: the instance runs Levels on its green.
            expect(picture()).toBe("near")
            expect(near(runStep(engine, videoOut(engine, wrapper.id, outPort), owned), [100, 0, 0])).toBe("near")
            expect(picture()).toBe("near")
            await engine.execute()
            expect(picture()).toBe("near")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            engine.dispose()
        }
    })

    test("a side input: Proxy and a green into Blend, grouped; the region reads the green from the board", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = await boardProxy()
        const solid = createGraphNode({ type: "solidColor", id: "solid", x: 0, y: 300, params: { color: "#00c800", width: W, height: H } })
        const blend = createGraphNode({ type: "blend", id: "blend", x: 300, y: 0, params: { mode: "normal", opacity: 0.5 } })
        const { graph, wrapper } = convert({
            nodes: [proxy, solid, blend],
            connections: [link("c1", proxy, "out-video", blend, "in-a"), link("c2", solid, "out-image", blend, "in-b")],
        }, ["blend"])
        expect(wrapper.inputs.map(p => p.type)).toEqual(["image", "image"])
        // The green still comes from the board.
        expect(graph.connections.filter(c => c.toNodeId === wrapper.id).map(c => c.fromNodeId).sort()).toEqual(["proxy", "solid"])
        const outPort = wrapper.outputs.find(p => p.type === "image")!.id
        installChildGraphSyncProvider()
        const engine = newEngine(toExecutableNodes(graph.nodes), graph.connections)
        const owned: string[] = []
        try {
            await engine.execute()
            const video = videoOut(engine, wrapper.id, outPort)
            const fromProxy = graph.connections.find(c => c.fromNodeId === "proxy")!
            const step = decodeRegionRef(video.filters![0]!.ref)!
            expect(JSON.stringify(step.in)).toBe(JSON.stringify([[wrapper.id, fromProxy.toPortId.slice(wrapper.id.length + 1)]]))
            expect(near(runStep(engine, video, owned), [100, 100, 0])).toBe("near")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            engine.dispose()
        }
    })
})

const nav: { current: UseSubgraphNavigationResult | null } = { current: null }

interface Api { pipe: UsePipelineResult; graphRef: { current: Graph } }
/** The engine, and the App's level navigation with the App's seed. */
function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => toExecutableNodes(graph.nodes), [graph])
    const graphRef = useRef<Graph>(graph)
    const subgraphPathRef = useRef<SubgraphFrame[]>([])
    const currentActionBarRef = useRef<ActionBarData>(createEmptyActionBar())
    nav.current = useSubgraphNavigation({
        graphRef, subgraphPathRef, graphBridgeRef: useRef<GraphCommandBridge | null>(null), currentActionBarRef,
        setActionBarSeed: () => {}, isPlayingRef: useRef(false), pauseRef: useRef(() => {}), navigateBoard: () => {},
        setPipelineGraph: (n, c, opts) => pipe.setGraph(n, c, opts),
        setIsDirty: () => {},
        seedEnteredInside: (id, inside, entry) => seedEnteredInputs(pipe.engine, id, inside,
            enteredBoard(graphRef.current, pipe.playbackStore, id), entry),
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(nodes, graph.connections)
        onReady({ pipe, graphRef })
    }, [])
    return null
}

async function mount(graph: Graph): Promise<Api> {
    let api: Api | null = null
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    await wallSleep(10)
    if (!api) throw new Error("harness")
    await (api as Api).pipe.engine.execute()
    return api
}

const depth = () => nav.current!.subgraphPath.length

/** Waits for a step in (a fed one decodes its frame first), then a pass. */
async function settleEntry(api: Api, want: number): Promise<void> {
    for (let i = 0; i < 150 && depth() !== want; i++) {
        flushAll()
        await wallSleep(20)
    }
    flushAll()
    await api.pipe.engine.execute()
}

/** The probe pixel of an inside node's image output on the level on screen. */
function insidePixel(api: Api, nodeId: string): string {
    const node = api.graphRef.current.nodes.find(n => n.id === nodeId)
    if (!node) return `no ${nodeId} on the level`
    const out = api.pipe.engine.getNodeOutput(nodeId, portOf(node, "out-image", true))
    return out?.type === "image" && out.handle.isGPU ? pixelOf(out.handle.textureId).slice(0, 3).join(",") : `no picture (${out?.type ?? "missing"})`
}

const nearPixel = (got: string, want: number[]) => got.includes(",") ? near(got.split(",").map(Number), want) : got

/** The inside's input proxy fed by `fromNodeId` on the board. */
function proxyFedBy(graph: Graph, wrapper: GraphNode, fromNodeId: string): string {
    const wire = graph.connections.find(c => c.toNodeId === wrapper.id && c.fromNodeId === fromNodeId)!
    return wire.toPortId.slice(`${wrapper.id}-in-`.length)
}

/** A red frame through `desc`'s steps as the Monitor's frame service runs
 *  them (runFilterChain passes the frame on when a step gives nothing): "near"
 *  when it comes out at half. */
function liveFrame(api: Api, desc: VideoCompositionDesc, owned: string[]): string {
    const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
    owned.push(frame)
    const runner = { runRegion: api.pipe.engine.runRegion.bind(api.pipe.engine), runTransitionGraph: () => undefined }
    const out = runFilterChain(runner, (desc.filters ?? []).map(f => f.ref), frame, W, H, owned, 0)
    if (out === frame) return "passed through unfiltered"
    return near(pixelOf(out).slice(0, 3), [100, 0, 0])
}

/** One second red, then one second green. */
function redThenGreen(): Promise<string> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-subgraph-seed")
    magerie.fs.mkdir(dir, true)
    return writeTestVideoFrames(magerie.fs.join(dir, `red-then-green-${Date.now()}.mp4`), { width: W, height: H, fps: FPS, frames: 2 * FPS },
        i => magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, i < FPS ? [200, 0, 0] : [0, 200, 0]), W, H))
}

const isGreen = (got: string) => {
    const [r, g] = got.split(",").map(Number)
    return got.includes(",") && r! < 80 && g! > 140
}

/** Proxy > Invert > Subgraph(Levels): the frame entering the Subgraph is
 *  the red frame through Invert. */
async function fedThroughInvert(): Promise<{ graph: Graph; wrapper: GraphNode }> {
    const proxy = await boardProxy()
    const up = createGraphNode({ type: "invert", id: "up", x: 150, y: 0 })
    const levels = dimmed("levels")
    return convert({
        nodes: [proxy, up, levels],
        connections: [link("c1", proxy, "out-video", up, "in-image"), link("c2", up, "out-image", levels, "in-image")],
    }, ["levels"])
}

describe("Filters on video: stepping into a fed Subgraph", () => {
    test("its proxy keeps the frame entering it, through the filter before it, and the inside runs on that", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, wrapper } = await fedThroughInvert()
        const api = await mount(graph)
        // Liveness: the board's pass feeds the Subgraph a video.
        expect(videoOut(api.pipe.engine, wrapper.id, wrapper.outputs.find(p => p.type === "image")!.id).tracks.length > 0).toBe(true)
        nav.current!.enterSubgraph(wrapper.id)
        await settleEntry(api, 1)
        expect(depth()).toBe(1)
        const inverted = (await decodedPixel(graph)).map(v => 255 - v)
        expect(nearPixel(insidePixel(api, proxyFedBy(graph, wrapper, "up")), inverted)).toBe("near")
        expect(nearPixel(insidePixel(api, "levels"), inverted.map(v => v * 0.5))).toBe("near")
    })

    test("a side input keeps what the board feeds it, beside the video's frame", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = await boardProxy()
        const solid = createGraphNode({ type: "solidColor", id: "solid", x: 0, y: 300, params: { color: "#00c800", width: W, height: H } })
        const blend = createGraphNode({ type: "blend", id: "blend", x: 300, y: 0, params: { mode: "normal", opacity: 0.5 } })
        const { graph, wrapper } = convert({
            nodes: [proxy, solid, blend],
            connections: [link("c1", proxy, "out-video", blend, "in-a"), link("c2", solid, "out-image", blend, "in-b")],
        }, ["blend"])
        const api = await mount(graph)
        nav.current!.enterSubgraph(wrapper.id)
        await settleEntry(api, 1)
        expect(depth()).toBe(1)
        const red = await decodedPixel(graph)
        expect(nearPixel(insidePixel(api, proxyFedBy(graph, wrapper, "proxy")), red)).toBe("near")
        expect(nearPixel(insidePixel(api, proxyFedBy(graph, wrapper, "solid")), [0, 200, 0])).toBe("near")
        expect(nearPixel(insidePixel(api, "blend"), red.map((v, i) => (v + [0, 200, 0][i]!) / 2))).toBe("near")
    })

    test("going back to the board while the frame decodes keeps the person there", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, wrapper } = await fedThroughInvert()
        const api = await mount(graph)
        nav.current!.enterSubgraph(wrapper.id)
        flushAll()
        // Liveness: the step in waits for its frame.
        expect(depth()).toBe(0)
        // The Main Board crumb, pressed mid-decode.
        nav.current!.exitSubgraph(0)
        for (let i = 0; i < 150 && magerie.video.pendingReads() > 0; i++) await wallSleep(20)
        await wallSleep(50)
        flushAll()
        expect(depth()).toBe(0)
        expect(api.graphRef.current.nodes.some(n => n.id === wrapper.id)).toBe(true)
        // Liveness: left alone, the same step in lands.
        nav.current!.enterSubgraph(wrapper.id)
        await settleEntry(api, 1)
        expect(depth()).toBe(1)
    })

    test("a Monitor it plays into, paused at 1.5 s: the slot keeps that frame, not the board clock's", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = createGraphNode({ type: "videoProxy", id: "proxy", x: 0, y: 0, params: {
            sourcePath: await redThenGreen(), sourceGuid: "red-then-green", duration: 2, fps: FPS, width: W, height: H,
            rotation: 0, hasAudio: false, codec: "avc1" } })
        const levels = dimmed("levels")
        const { graph, wrapper } = convert({ nodes: [proxy, levels], connections: [link("c1", proxy, "out-video", levels, "in-image")] }, ["levels"])
        const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 900, y: 0 })
        const toMonitor: Connection = { id: "c-mon", fromNodeId: wrapper.id, fromPortId: wrapper.outputs.find(p => p.type === "image")!.id,
            toNodeId: "mon", toPortId: portOf(monitor, "in-video", false) }
        const api = await mount({ nodes: [...graph.nodes, monitor], connections: [...graph.connections, toMonitor] })
        const transport: VideoTransportHandle = { seek: () => {}, play: () => {}, pause: () => {}, getStatus: () => ({ time: 1.5, duration: 2, playing: false }) }
        const unregister = api.pipe.playbackStore.registerVideoTransport("mon", transport)
        try {
            // Liveness: the board clock stands at the red second.
            expect(api.pipe.playbackStore.getSnapshot().currentTime < 1).toBe(true)
            nav.current!.enterSubgraph(wrapper.id)
            await settleEntry(api, 1)
            expect(depth()).toBe(1)
            const slot = insidePixel(api, proxyFedBy(graph, wrapper, "proxy"))
            expect(isGreen(slot), `the slot shows the Monitor's 1.5 s (green), got ${slot}`).toBe(true)
        } finally {
            unregister()
        }
    })

    test("stepped in and back out twice, the video a Monitor plays still runs the inside on each frame", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const proxy = await boardProxy()
        const levels = dimmed("levels")
        const { graph, wrapper } = convert({ nodes: [proxy, levels], connections: [link("c1", proxy, "out-video", levels, "in-image")] }, ["levels"])
        const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 900, y: 0 })
        const outPort = wrapper.outputs.find(p => p.type === "image")!.id
        const toMonitor: Connection = { id: "c-mon", fromNodeId: wrapper.id, fromPortId: outPort, toNodeId: "mon", toPortId: portOf(monitor, "in-video", false) }
        const api = await mount({ nodes: [...graph.nodes, monitor], connections: [...graph.connections, toMonitor] })
        const owned: string[] = []
        try {
            const before = videoOut(api.pipe.engine, wrapper.id, outPort)
            // Liveness: on the board, a red frame comes out at half.
            expect(liveFrame(api, before, owned)).toBe("near")
            for (let visit = 1; visit <= 2; visit++) {
                nav.current!.enterSubgraph(wrapper.id)
                await settleEntry(api, 1)
                expect(depth()).toBe(1)
                nav.current!.exitSubgraph(0)
                await settleEntry(api, 0)
                expect(depth()).toBe(0)
                // What a Monitor playing since before holds, and what the board gives now.
                expect(liveFrame(api, before, owned), `the held video after visit ${visit}`).toBe("near")
                expect(liveFrame(api, videoOut(api.pipe.engine, wrapper.id, outPort), owned), `the board's video after visit ${visit}`).toBe("near")
            }
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
        }
    })

    test("an undo walking into it steps in at once", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const { graph, wrapper } = await fedThroughInvert()
        await mount(graph)
        expect(nav.current!.goToLevel([wrapper.id])).toBe(true)
        expect(depth()).toBe(1)
    })
})
