// #1060: a filter fed a video shows the frame at its source's own position.
// Up the chain first (a Flipbook's selected frame, a Monitor's playhead),
// else the Monitor or Timeline the chain plays into, else the board clock;
// one chain shows one moment. A playhead is read paused: while it plays the
// still holds, and it lands on pause.

import React, { useRef } from "react"
import { describe, test, expect, describeIf, mountTestHarness, settle, skip, missing, getRect, getText, flushAll, advanceFrames, pointerSequence } from "./framework"
import { FED_W as W, FED_H as H, FED_FPS as FPS, solidFrame, execNode, writeTestVideoFrames, previewPixel } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult, VideoPlayheadHandle, VideoTransportHandle } from "../src/pipeline"
import { NodePreview, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { ContextMenuProvider, View } from "../src/components"
import { useLiveFrameService } from "../src/app"
import { fedPositionOf, flipbookFrameTime, timelineSourceTimeAt, filteredSourceGuid } from "../src/video"
import type { FedPosition, TimelineTrack } from "../src/video"
import { videoFedNodeIds } from "../src/graph-model"
import type { Connection } from "../src/graph-model"
import { followsInput } from "../src/nodes"

const link = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

const SOURCE_GUID = "time-src"

/** Every filter's position on a board of `nodes` and `wires`. */
function positions(nodes: ReturnType<typeof createGraphNode>[], wires: Connection[]): Record<string, FedPosition> {
    const fed = videoFedNodeIds(nodes, wires, followsInput)
    const out: Record<string, FedPosition> = {}
    for (const n of nodes) if (followsInput(n.type)) out[n.id] = fedPositionOf(nodes, wires, n.id, fed)
    return out
}

const proxy = () => createGraphNode({ type: "videoProxy", id: "proxy", x: 0, y: 0 })
const node = (type: string, id: string, params?: Record<string, unknown>) => createGraphNode({ type, id, x: 0, y: 0, params })

describe("a fed filter's moment: the rule", () => {
    test("Flipbook > Levels > Blur: both show the selected frame", () => {
        const flip = node("flipbook", "flip", { fps: 12, activeFrame: 2, frames: [{ id: "a", hold: 1 }, { id: "b", hold: 2 }, { id: "c", hold: 1 }] })
        const p = positions([flip, node("levels", "levels"), node("blur", "blur")],
            [link("w1", "flip", "out-video", "levels", "in-image"), link("w2", "levels", "out-image", "blur", "in-image")])
        expect(p.levels).toBe(`at:${3 / 12}`)
        expect(p.blur).toBe(p.levels)
    })

    test("Flipbook > Levels > Monitor: Levels keeps the selected frame, whatever the Monitor's playhead", () => {
        const flip = node("flipbook", "flip", { fps: 12, activeFrame: 2, frames: [{ id: "a", hold: 1 }, { id: "b", hold: 2 }, { id: "c", hold: 1 }] })
        const p = positions([flip, node("levels", "levels"), node("videoMonitor", "mon")],
            [link("w1", "flip", "out-video", "levels", "in-image"), link("w2", "levels", "out-image", "mon", "in-video")])
        // Up the chain wins: scrubbing the Monitor below never moves it.
        expect(p.levels).toBe(`at:${3 / 12}`)
    })

    test("Proxy > Monitor > Levels: the Monitor's playhead", () => {
        const p = positions([proxy(), node("videoMonitor", "mon"), node("levels", "levels")],
            [link("w1", "proxy", "out-video", "mon", "in-video"), link("w2", "mon", "out-video", "levels", "in-image")])
        expect(p.levels).toBe("monitor:mon")
    })

    test("Proxy > Levels > Blur > Monitor: the Monitor it plays into, for both", () => {
        const p = positions([proxy(), node("levels", "levels"), node("blur", "blur"), node("videoMonitor", "mon")],
            [link("w1", "proxy", "out-video", "levels", "in-image"), link("w2", "levels", "out-image", "blur", "in-image"), link("w3", "blur", "out-image", "mon", "in-video")])
        expect(p.levels).toBe("monitor:mon")
        expect(p.blur).toBe("monitor:mon")
    })

    test("a Monitor above wins over one below", () => {
        const p = positions([proxy(), node("videoMonitor", "above"), node("levels", "levels"), node("videoMonitor", "below")],
            [link("w1", "proxy", "out-video", "above", "in-video"), link("w2", "above", "out-video", "levels", "in-image"), link("w3", "levels", "out-image", "below", "in-video")])
        expect(p.levels).toBe("monitor:above")
    })

    test("one chain, one moment: the Monitor nearest the chain's top, for every filter of it", () => {
        const p = positions([proxy(), node("levels", "levels"), node("blur", "blur"), node("videoMonitor", "near"), node("videoMonitor", "far")],
            [link("w1", "proxy", "out-video", "levels", "in-image"), link("w2", "levels", "out-image", "blur", "in-image"),
                link("w3", "blur", "out-image", "far", "in-video"), link("w4", "levels", "out-image", "near", "in-video")])
        expect(p.levels).toBe("monitor:near")
        expect(p.blur).toBe("monitor:near")
    })

    test("Proxy > Levels > Timeline: the Timeline's playhead", () => {
        const p = positions([proxy(), node("levels", "levels"), node("videoTimeline", "tl")],
            [link("w1", "proxy", "out-video", "levels", "in-image"), link("w2", "levels", "out-image", "tl", "in-video-1")])
        expect(p.levels).toBe("timeline:tl")
    })

    test("Proxy > Levels alone: the board clock; a filter fed a still has none", () => {
        const p = positions([proxy(), node("levels", "levels"), node("noise", "noise"), node("blur", "blur")],
            [link("w1", "proxy", "out-video", "levels", "in-image"), link("w2", "noise", "out-image", "blur", "in-image")])
        expect(p.levels).toBe("")
        expect(p.blur).toBe("")
    })

    test("a Flipbook frame's start: holds count, capped at 4, inside the render", () => {
        const frames = [{ id: "a", hold: 9 }, { id: "b", hold: 1 }, { id: "c", hold: 1 }]
        expect(flipbookFrameTime({ fps: 12, frames, activeFrame: 1 })).toBe(4 / 12)
        expect(flipbookFrameTime({ fps: 12, bakeFps: 6, frames, activeFrame: 2 })).toBe(5 / 6)
        expect(flipbookFrameTime({ fps: 12, frames, activeFrame: 2, bakeDurationSec: 0.25 })).toBe(0.25 - 1 / 12)
        expect(flipbookFrameTime({ fps: 12, frames, activeFrame: 7 })).toBe(5 / 12)
    })

    test("a Timeline's playhead maps through the clip under it: trim, speed, a filtered guid", () => {
        const tracks: TimelineTrack[] = [
            { kind: "audio", clips: [{ id: "a", sourceGuid: SOURCE_GUID, timelineStart: 0, duration: 9, sourceIn: 7, speed: 1 }] },
            { clips: [{ id: "v", sourceGuid: `${SOURCE_GUID}~fabc`, timelineStart: 2, duration: 1, sourceIn: 0.5, speed: 2 }] },
        ]
        expect(timelineSourceTimeAt(tracks, 2.5, SOURCE_GUID)).toBe(1.5)
        expect(timelineSourceTimeAt(tracks, 1, SOURCE_GUID)).toBe(undefined)
        expect(timelineSourceTimeAt(tracks, 2.5, "other")).toBe(undefined)
    })
})

/** One second red, then one second green. */
async function timeVideo(): Promise<string> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-fed-position")
    magerie.fs.mkdir(dir, true)
    return writeTestVideoFrames(magerie.fs.join(dir, `red-then-green-${Date.now()}.mp4`), { width: W, height: H, fps: FPS, frames: 2 * FPS },
        i => magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, i < FPS ? [200, 0, 0] : [0, 200, 0]), W, H))
}

const proxyParams = (path: string) => ({
    sourcePath: path, sourceGuid: SOURCE_GUID, duration: 2, fps: FPS, width: W, height: H, rotation: 0, hasAudio: false, codec: "avc1",
})

// Red inverted, green inverted.
// Undefined: the preview draws no picture yet (previewPixel).
const isCyan = (p?: number[]) => !!p && p[0] < 100 && p[1] > 200 && p[2] > 200
const isMagenta = (p?: number[]) => !!p && p[0] > 150 && p[1] < 100 && p[2] > 200
const show = (p: number[] | undefined) => p ? p.join(",") : "no picture"

async function settlePreview(nodeId: string, what: string, ok: (p?: number[]) => boolean): Promise<void> {
    let last: number[] | undefined
    await settle(what, () => ok(last = previewPixel(nodeId)), { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: show(last) }) })
}

let previewPipe: UsePipelineResult | null = null
/** usePipeline, the frame service, and Invert's in-body preview at `position`. */
function PreviewRig({ position }: { position: FedPosition }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    previewPipe = pipe
    useLiveFrameService({ pipelineEngine: pipe.engine })
    return (
        <View style={{ position: "absolute", left: 40, top: 40 }}>
            <NodePreview nodeId="invert" playbackStore={pipe.playbackStore} size={96} videoFed fedPosition={position} />
        </View>
    )
}

async function mountPreview(position: FedPosition): Promise<UsePipelineResult> {
    const path = await timeVideo()
    mountTestHarness(<PreviewRig position={position} />)
    const pipe = previewPipe!
    pipe.setGraph([execNode("proxy", "videoProxy", proxyParams(path)), execNode("invert", "invert", {})],
        [link("c1", "proxy", "out-video", "invert", "in-image")])
    await pipe.execute()
    return pipe
}

describeIf(isGPUAvailable(), "a fed filter's moment: the preview", () => {
    test("a fixed time (a Flipbook's frame): the frame there", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        await mountPreview("at:1.5")
        await settlePreview("invert", "the second second's frame", isMagenta)
    })

    test("a Monitor's playhead: read paused, held while it plays, landed on pause", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const status = { time: 1.5, duration: 2, playing: false }
        const transport: VideoTransportHandle = { seek: () => {}, play: () => {}, pause: () => {}, getStatus: () => ({ ...status }) }
        const path = await timeVideo()
        mountTestHarness(<PreviewRig position="monitor:mon" />)
        const pipe = previewPipe!
        const unregister = pipe.playbackStore.registerVideoTransport("mon", transport)
        try {
            pipe.setGraph([execNode("proxy", "videoProxy", proxyParams(path)), execNode("invert", "invert", {})],
                [link("c1", "proxy", "out-video", "invert", "in-image")])
            await pipe.execute()
            await settlePreview("invert", "the paused Monitor's frame", isMagenta)
            // Playing, through the red second: the still holds.
            Object.assign(status, { time: 0.25, playing: true })
            pipe.playbackStore.publishVideoTransport()
            advanceFrames(20)
            expect(isMagenta(previewPixel("invert")), `held while playing: ${show(previewPixel("invert"))}`).toBe(true)
            // Paused there: it lands (the liveness of the hold above).
            status.playing = false
            pipe.playbackStore.publishVideoTransport()
            await settlePreview("invert", "the frame where it paused", isCyan)
        } finally {
            unregister()
        }
    })

    test("a Timeline's playhead: the source time under it, held while it plays", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        let at = 1.5
        let playing = false
        const handle: VideoPlayheadHandle = { playing: () => playing, sourceTime: (guid) => guid === SOURCE_GUID ? at : undefined }
        const path = await timeVideo()
        mountTestHarness(<PreviewRig position="timeline:tl" />)
        const pipe = previewPipe!
        const unregister = pipe.playbackStore.registerVideoPlayhead("tl", handle)
        try {
            pipe.setGraph([execNode("proxy", "videoProxy", proxyParams(path)), execNode("invert", "invert", {})],
                [link("c1", "proxy", "out-video", "invert", "in-image")])
            await pipe.execute()
            await settlePreview("invert", "the frame under the Timeline's playhead", isMagenta)
            playing = true
            at = 0.25
            pipe.playbackStore.publishVideoPlayheads()
            advanceFrames(20)
            expect(isMagenta(previewPixel("invert")), `held while playing: ${show(previewPixel("invert"))}`).toBe(true)
            playing = false
            pipe.playbackStore.publishVideoPlayheads()
            await settlePreview("invert", "the frame where it paused", isCyan)
        } finally {
            unregister()
        }
    })
})

let boardPipe: UsePipelineResult | null = null
/** The board over a live pipeline: slot facts give Invert its moment. */
function BoardRig({ graph }: { graph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    boardPipe = pipe
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const ready = useRef(false)
    if (!ready.current) {
        ready.current = true
        pipe.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    }
    return (
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={graph} playbackStore={pipe.playbackStore} />
        </ContextMenuProvider>
    )
}

async function mountBoard(graph: Graph): Promise<UsePipelineResult> {
    mountTestHarness(<BoardRig graph={graph} />)
    flushAll()
    const pipe = boardPipe!
    await pipe.execute()
    advanceFrames(2)
    return pipe
}

describeIf(isGPUAvailable(), "a fed filter's moment: on the board", () => {
    test("Proxy > Monitor > Invert: seeking the Monitor moves Invert's still", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const path = await timeVideo()
        const pipe = await mountBoard({
            nodes: [
                createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 60, params: proxyParams(path) }),
                createGraphNode({ type: "videoMonitor", id: "mon", x: 340, y: 60 }),
                createGraphNode({ type: "invert", id: "invert", x: 700, y: 60 }),
            ],
            connections: [link("c1", "proxy", "out-video", "mon", "in-video"), link("c2", "mon", "out-video", "invert", "in-image")],
        })
        let transport: VideoTransportHandle | undefined
        await settle("the Monitor's session", () => !!(transport = pipe.playbackStore.getVideoTransport("mon"))?.getStatus(), { budgetMs: 10000 })
        transport!.seek(1.5)
        await settlePreview("invert", "Invert at the Monitor's playhead", isMagenta)
        transport!.seek(0.25)
        await settlePreview("invert", "Invert following the Monitor back", isCyan)
    })

    test("Proxy > Invert > Timeline: a ruler press moves Invert's still", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const path = await timeVideo()
        const clip = { id: "clip", sourceGuid: SOURCE_GUID, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }
        await mountBoard({
            nodes: [
                createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 60, params: proxyParams(path) }),
                createGraphNode({ type: "invert", id: "invert", x: 340, y: 60 }),
                createGraphNode({ type: "videoTimeline", id: "tl", x: 640, y: 60, params: { tracks: [{ clips: [clip] }] } }),
            ],
            connections: [link("c1", "proxy", "out-video", "invert", "in-image"), link("c2", "invert", "out-image", "tl", "in-video-1")],
        })
        const press = (t: number) => {
            const lanes = getRect("timeline-lanes-tl")
            const ruler = getRect("timeline-ruler-tl")
            const x = lanes.x + (t - Number(getText("timeline-debug-offset-tl"))) * Number(getText("timeline-debug-pxpersec-tl"))
            pointerSequence([{ type: "down", x, y: ruler.y + ruler.height / 2 }, { type: "up", x, y: ruler.y + ruler.height / 2 }])
            flushAll()
            expect(Math.abs(Number(getText("timeline-debug-playhead-tl")) - t) < 0.1, `playhead at ${t}: ${getText("timeline-debug-playhead-tl")}`).toBe(true)
        }
        press(1.5)
        await settlePreview("invert", "Invert at the Timeline's playhead", isMagenta)
        press(0.25)
        await settlePreview("invert", "Invert following the playhead back", isCyan)
    })
})

// Ties the guid a Timeline keeps for a filtered video to the base guid the
// preview asks for (timelineSourceTimeAt matches on the base).
describe("a fed filter's moment: guids", () => {
    test("a filtered guid keeps its source's guid as its base", () => {
        const desc = { width: W, height: H, fps: FPS, duration: 2, tracks: [], filters: [{ ref: "x" }] } as unknown as Parameters<typeof filteredSourceGuid>[1]
        const tracks: TimelineTrack[] = [{ clips: [{ id: "v", sourceGuid: filteredSourceGuid(SOURCE_GUID, desc), timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }]
        expect(timelineSourceTimeAt(tracks, 1, SOURCE_GUID)).toBe(1)
    })
})
