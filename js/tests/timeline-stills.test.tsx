// Still clips and Timeline intake (video/still.ts, app/useTimelineStills.ts).
//
// A person puts any image or video output on the Timeline the obvious ways:
// drop its out-wire on the Timeline body, or Alt-drag an Image / Proxy node
// onto it. An image lands as a STILL (speed 0, 5 s, trims to any length); a
// video source that has not rendered yet renders first and lands when done.
//
// Layers pinned here:
//   - the model: what a still is (ops, lowering, the drop plan, wire pruning)
//   - the executor: a still resolves only once the app has encoded it
//   - the board: the three drop gestures, end to end through NodeGraph
//   - the engines: a still encoded by the real hook plays AND exports the
//     same picture over a video underneath (preview == export)

import React from "react"
import { describe, test, expect, skip, mountTestHarness, drag, getRect, elementExists, flushAll, settle, wallSleep, getText, captureConsole, missing, pointerSequence } from "./framework"
import { NodeGraphWithProviders, dragPortTo } from "./node-graph-utils"
import { createMockContext, trackStillEncodes, fakeStillEncoder, STILLS_CACHE } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import { planTimelineDrop, staleTimelineWireIds, TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"
import { useTimelineStills } from "../src/app"
import { isWindowsPlatform } from "../src/utils"
import { PlaybackStore } from "../src/pipeline"
import {
    descriptorClipTiming, stillGuidForPort, isStillGuid, timelineImagePortId, stillSourceRef,
    trimClipEnd, trimClipStart, splitClipAt, setClipSpeed, findClip,
    STILL_DEFAULT_DURATION_SEC, STILL_HOLD_SPAN_SEC, TIMELINE_STILLS_STATE_KEY,
} from "../src/video"
import type { TimelineClip, TimelineTrack, TimelineStillSource } from "../src/video"
import type { Graph, GraphNode } from "../src/node-graph/types"
import type { NodeExecutionResult, NodeOutput, PortOutput } from "../src/pipeline"

/** Wait for a native completion callback itself, with no wall-clock deadline
 *  of its own (#783): an encode under four-shard load is slow, not wrong, and
 *  the runner's per-test timeout stays the backstop for one that never lands. */
function untilDone<T>(start: (done: (v: T) => void) => void): Promise<T> {
    return new Promise<T>((resolve) => start(resolve))
}


const STILL = stillGuidForPort("in-image-1")

function stillClip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: STILL, timelineStart: start, duration: dur, sourceIn: 0, speed: 0, ...extra }
}

// Model

describe("Timeline stills: the model", () => {
    test("a still guid names its image port, whatever the connection's node prefix", () => {
        expect(STILL).toBe("still:in-image-1")
        expect(isStillGuid(STILL)).toBe(true)
        expect(isStillGuid("gA")).toBe(false)
        expect(timelineImagePortId("vt1-in-image-3")).toBe("in-image-3")
        expect(timelineImagePortId("vt1-in-video-3")).toBe(null)
    })

    test("a still lowers to one cache frame stretched over the clip; video maps 1:1", () => {
        const lowered = descriptorClipTiming(stillClip("s", 2, 5))
        expect(lowered.sourceIn).toBe(0)
        expect(Math.abs(lowered.speed * 5 - STILL_HOLD_SPAN_SEC) < 1e-9).toBe(true)
        const video = { sourceGuid: "gA", duration: 3, sourceIn: 1.5, speed: 2 }
        expect(descriptorClipTiming(video)).toEqual({ sourceIn: 1.5, speed: 2 })
    })

    test("each encode gets its own descriptor guid, so a session never keeps the old picture", () => {
        const still: TimelineStillSource = { path: "/t/a.mp4", mattePath: "/t/a-matte.mp4", width: 64, height: 48, revision: 3 }
        const ref = stillSourceRef(STILL, still)
        expect(ref.guid).toBe(`${STILL}#3`)
        expect(ref.path).toBe("/t/a.mp4")
        expect(ref.mattePath).toBe("/t/a-matte.mp4")
        expect(ref.hasAudio).toBe(false)
    })

    test("a still trims to any length at either edge, splits into two stills, and has no speed", () => {
        const tracks: TimelineTrack[] = [{ clips: [stillClip("s", 10, 5)] }]
        // Right edge: far past any source length (a still's source length is 0).
        const longer = trimClipEnd(tracks, "s", 70, 0)!
        expect(findClip(longer, "s")!.clip.duration).toBe(60)
        // Left edge: back to 0, and the held frame stays the held frame.
        const earlier = trimClipStart(longer, "s", 0, 0)!
        const e = findClip(earlier, "s")!.clip
        expect(e.timelineStart).toBe(0)
        expect(e.sourceIn).toBe(0)
        // Split: both halves are the same still.
        const split = splitClipAt(tracks, "s", 12)!
        expect(split[0].clips.length).toBe(2)
        for (const c of split[0].clips) {
            expect(c.sourceGuid).toBe(STILL)
            expect(c.speed).toBe(0)
            expect(c.sourceIn).toBe(0)
        }
        // A held clip has no rate: a speed edit is refused, not a zero-length clip.
        expect(setClipSpeed(tracks, "s", 2)).toBe(null)
    })

    const node = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, params })

    test("the drop plan: image -> still, rendered -> clip, unrendered -> render, through a Monitor", () => {
        const nodes = [
            node("img", "image"),
            node("vrDone", "videoRender", { sourceGuid: "gR", bakeDurationSec: 2 }),
            node("vrNew", "videoRender", { sourceGuid: "", durationSec: 4 }),
            node("mon", "videoMonitor"),
            node("lone", "videoMonitor"),
        ]
        const conns = [{ fromNodeId: "vrNew", toNodeId: "mon", toPortId: "mon-in-video" }]
        const still = planTimelineDrop("img", "image", nodes, conns)
        expect(still?.kind).toBe("still")
        expect(still?.durationSec).toBe(STILL_DEFAULT_DURATION_SEC)
        const clip = planTimelineDrop("vrDone", "video", nodes, conns)
        expect(clip?.kind).toBe("clip")
        expect(clip?.kind === "clip" ? clip.source.id : "").toBe("vrDone")
        const render = planTimelineDrop("vrNew", "video", nodes, conns)
        expect(render?.kind).toBe("render")
        expect(render?.durationSec).toBe(4)
        // A Monitor passes through to the unrendered Render it shows.
        const viaMonitor = planTimelineDrop("mon", "video", nodes, conns)
        expect(viaMonitor?.kind === "render" ? viaMonitor.source.id : "").toBe("vrNew")
        // Nothing renderable upstream: no plan, so no ghost and no drop.
        expect(planTimelineDrop("lone", "video", nodes, conns)).toBe(null)
        expect(planTimelineDrop("img", "number", nodes, conns)).toBe(null)
    })

    test("a managed image wire is pruned exactly when no clip uses its still", () => {
        const conns = [
            { id: "w1", fromNodeId: "img", toNodeId: "vt1", toPortId: "vt1-in-image-1", managed: true },
            { id: "w2", fromNodeId: "img2", toNodeId: "vt1", toPortId: "vt1-in-image-2", managed: true },
        ]
        const nodes = [{ id: "img", params: {} }, { id: "img2", params: {} }]
        const tracks = [{ clips: [stillClip("s", 0, 5)] }]   // uses in-image-1 only
        expect(staleTimelineWireIds("vt1", tracks, nodes, conns)).toEqual(["w2"])
        expect(staleTimelineWireIds("vt1", [{ clips: [] }], nodes, conns).sort()).toEqual(["w1", "w2"])
    })
})

// Executor

describe("Timeline stills: the executor", () => {
    const imageIn = (): NodeOutput => ({
        type: "image",
        handle: { id: "h1", isGPU: true, textureId: "tex_1", width: 64, height: 48, refCount: 1 },
    } as unknown as NodeOutput)

    async function run(opts: { wired: boolean; encoded: boolean }) {
        const def = getNodeRegistry().get("videoTimeline")!
        const inputs: Record<string, NodeOutput> = opts.wired ? { "in-image-1": imageIn() } : {}
        const stills: Record<string, TimelineStillSource> = opts.encoded
            ? { "in-image-1": { path: "/t/still.mp4", mattePath: "/t/still-matte.mp4", width: 64, height: 48, revision: 2 } }
            : {}
        const ctx = createMockContext({
            getInput: (p: string) => inputs[p] ?? null,
            getState: (<T,>(k: string) => (k === TIMELINE_STILLS_STATE_KEY ? stills : undefined) as T | undefined) as never,
        })
        const params = { ...(def.getDefaultParams() as unknown as Record<string, unknown>), width: 64, height: 48, fps: 30, tracks: [{ clips: [stillClip("s", 1, 4)] }] }
        const outs = await def.execute(params as never, ctx) as PortOutput[]
        const out = outs.find(o => o.portId === "out-video")!.output
        return out.type === "video" ? out.descriptor : null
    }

    test("an encoded, wired still plays its cache: one frame held for the clip's length", async () => {
        const desc = await run({ wired: true, encoded: true })
        const clips = desc?.tracks.flatMap(t => t.clips) ?? []
        expect(clips.length).toBe(1)
        const c = clips[0]
        expect(c.sourceRef.path).toBe("/t/still.mp4")
        expect(c.sourceRef.mattePath).toBe("/t/still-matte.mp4")
        expect(c.sourceRef.guid).toBe(`${STILL}#2`)
        expect(c.timelineStart).toBe(1)
        expect(c.duration).toBe(4)
        expect(c.sourceIn).toBe(0)
        // The engines only ever see a positive speed.
        expect(Math.abs(c.speed * 4 - STILL_HOLD_SPAN_SEC) < 1e-9).toBe(true)
    })

    test("a still waits for its encode, and leaves with its wire", async () => {
        // Liveness: the same clip DOES emit once encoded and wired (test above).
        const notYet = await run({ wired: true, encoded: false })
        expect((notYet?.tracks.flatMap(t => t.clips) ?? []).length).toBe(0)
        const unwired = await run({ wired: false, encoded: true })
        expect((unwired?.tracks.flatMap(t => t.clips) ?? []).length).toBe(0)
    })
})

// Board: the drop gestures

type Action = { type: string; paramKey?: string; value?: unknown; nodeId?: string; buttonKey?: string; connection?: { fromNodeId: string; toNodeId: string; toPortId: string; managed?: boolean } }

function timelineNode(x: number): GraphNode {
    const vt = createGraphNode({ type: "videoTimeline", x, y: 60, id: "vt1", label: "Timeline" })
    vt.width = 520
    vt.params = { ...(vt.params as Record<string, unknown>), tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 } as never
    return vt
}

function imageGraph(): { graph: Graph; imageOut: string } {
    const img = createGraphNode({ type: "image", x: 60, y: 60, id: "img1", label: "Poster" })
    const imageOut = img.outputs.find(p => p.type === "image")!.id
    return { graph: { nodes: [img, timelineNode(560)], connections: [] }, imageOut }
}

function lastTracks(actions: Action[]): TimelineTrack[] {
    return (actions.filter(a => a.type === "paramChange" && a.paramKey === "tracks").pop()?.value ?? []) as TimelineTrack[]
}

const clipCount = () => { try { return getText("timeline-debug-clipcount-vt1") } catch { return "" } }

/** A point on the timeline's bottom lane, `x` px into it. */
function lanePoint(x: number) {
    const vt = getRect("node-vt1")
    return { x: vt.x + TIMELINE_CHROME.gutterWidth + x, y: vt.y + TIMELINE_CHROME.rulerHeight + TIMELINE_CHROME.laneHeight * 1.5 }
}

describe("Timeline stills: dropping onto the Timeline", () => {
    test("an image wire dropped on the body places a 5 s still on a managed image wire", async () => {
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const { graph, imageOut } = imageGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-img1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-img1").width > 0)
        expect(clipCount()).toBe("0")

        const p = lanePoint(120)
        expect(dragPortTo("img1", imageOut, p.x, p.y)).toBe(true)
        // The ghost promises the drop the release makes (#423).
        expect(elementExists("timeline-drop-ghost")).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }], { flush: "none" })

        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        const wire = actions.find(a => a.type === "addConnection" && a.connection?.fromNodeId === "img1")?.connection
        expect(wire?.toPortId).toBe("vt1-in-image-1")
        expect(wire?.managed).toBe(true)
        const clip = lastTracks(actions).flatMap(t => t.clips)[0]
        expect(clip.sourceGuid).toBe(STILL)
        expect(clip.speed).toBe(0)
        expect(clip.duration).toBe(STILL_DEFAULT_DURATION_SEC)
        // Where pointed: the bottom lane (track 0).
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")
    })

    test("dropping the same image again reuses its wire: two clips, one port", async () => {
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const { graph, imageOut } = imageGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0", () => getRect("node-vt1").width > 0)

        for (const x of [40, 300]) {
            const p = lanePoint(x)
            expect(dragPortTo("img1", imageOut, p.x, p.y)).toBe(true)
            pointerSequence([{ type: "up", x: p.x, y: p.y }])
        }
        await settle("clipCount() === '2'", () => clipCount() === "2", { budgetMs: 2000 })
        expect(actions.filter(a => a.type === "addConnection" && a.connection?.toNodeId === "vt1").length).toBe(1)
        expect(lastTracks(actions).flatMap(t => t.clips).every(c => c.sourceGuid === STILL)).toBe(true)
    })

    test("Alt-drag an Image node onto the Timeline places a still; the Image stays put", async () => {
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const { graph } = imageGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-img1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-img1").width > 0)

        const img = getRect("node-img1")
        const p = lanePoint(120)
        drag("node-img1", p.x - (img.x + img.width / 2), p.y - (img.y + img.height / 2), { modifiers: magerie.Modifier.Alt })

        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        expect(lastTracks(actions).flatMap(t => t.clips)[0].sourceGuid).toBe(STILL)
        expect(actions.some(a => a.type === "addConnection" && a.connection?.toPortId === "vt1-in-image-1")).toBe(true)
        // A send-to-timeline gesture: no instance node, no move.
        expect(actions.some(a => a.type === "addNode")).toBe(false)
        expect(Math.abs(getRect("node-img1").x - img.x) < 2).toBe(true)
    })

    function unrenderedGraph(): Graph {
        const vr = createGraphNode({ type: "videoRender", x: 60, y: 60, id: "vr1", label: "Rain" })
        vr.params = { ...(vr.params as Record<string, unknown>), durationSec: 3, fps: 24, assetRef: "", sourceGuid: "" } as never
        return { nodes: [vr, timelineNode(560)], connections: [] }
    }

    /** What the playback store holds once vr1's Render lands. */
    function publishRender(store: PlaybackStore) {
        const desc = {
            schemaVersion: 2, width: 64, height: 48, fps: 24, duration: 3,
            tracks: [{ clips: [{ sourceRef: { path: "/t/rain.mp4", guid: "gRain", hasAudio: false }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1 }] }],
        }
        store.update({ ...store.getSnapshot(), nodeVideoOutputs: new Map([["vr1", JSON.stringify(desc)]]) })
    }

    test("an unrendered Render's wire presses Render, and the clip lands when the render does", async () => {
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={unrenderedGraph()} playbackStore={store} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vr1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vr1").width > 0)

        const p = lanePoint(120)
        expect(dragPortTo("vr1", "vr1-out-video", p.x, p.y)).toBe(true)
        expect(elementExists("timeline-drop-ghost")).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])

        // The drop pressed Render and says it is rendering; the source is
        // wired as its clip lands.
        const wired = () => actions.some(a => a.type === "addConnection" && a.connection?.fromNodeId === "vr1" && a.connection?.toPortId === "vt1-in-video-1")
        expect(actions.some(a => a.type === "nodeButtonPress" && a.nodeId === "vr1" && a.buttonKey === "renderButton")).toBe(true)
        expect(wired()).toBe(false)
        expect(getText("timeline-toast-text-vt1").startsWith("Rendering Rain")).toBe(true)
        expect(clipCount()).toBe("0")

        publishRender(store)
        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        const clip = lastTracks(actions).flatMap(t => t.clips)[0]
        expect(clip.sourceGuid).toBe("gRain")
        expect(clip.speed).toBe(1)
        expect(clip.duration).toBe(3)
        expect(getText("timeline-debug-trackcounts-vt1")).toBe("1,0")
        expect(wired()).toBe(true)
    })

    // The wait listens to the playback store from an effect that runs a commit
    // after the drop. A Render that lands in that gap was never heard, so its
    // clip never landed (k12's Windows full run, 2026-10-17: the press and the
    // toast passed, the clip did not land in 2 s). The store already holding
    // the bake's video when the drop happens is the gap's end state, without
    // depending on when effects flush.
    test("a Render that lands before the wait starts listening still places its clip", async () => {
        magerie.setWindowSize(1400, 900)
        const actions: Action[] = []
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={unrenderedGraph()} playbackStore={store} onAction={(a) => actions.push(a)} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vr1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vr1").width > 0)
        publishRender(store)

        const p = lanePoint(120)
        expect(dragPortTo("vr1", "vr1-out-video", p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        // Liveness: the drop took the render path, so it waits.
        expect(actions.some(a => a.type === "nodeButtonPress" && a.nodeId === "vr1" && a.buttonKey === "renderButton")).toBe(true)

        await settle("clipCount() === '1'", () => clipCount() === "1", { budgetMs: 2000 })
        const clip = lastTracks(actions).flatMap(t => t.clips)[0]
        expect(clip.sourceGuid).toBe("gRain")
    })

    test("a Render that fails ends the wait out loud; a later landing places nothing", async () => {
        magerie.setWindowSize(1400, 900)
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={unrenderedGraph()} playbackStore={store} onAction={() => {}} />)
        await settle("getRect('node-vt1').width > 0 && getRect('node-vr1').width > 0", () => getRect("node-vt1").width > 0 && getRect("node-vr1").width > 0)

        const p = lanePoint(120)
        expect(dragPortTo("vr1", "vr1-out-video", p.x, p.y)).toBe(true)
        pointerSequence([{ type: "up", x: p.x, y: p.y }])
        // Stand in for the Render's own progress entry, then fail it.
        const id = magerie.progress.start("Rendering video", 10)
        magerie.progress.fail(id, "Render failed - test")
        await settle("the render-did-not-finish toast", () => getText("timeline-toast-text-vt1").startsWith("The render did not finish"), { budgetMs: 2000 })
        magerie.progress.clear(id)

        publishRender(store)
        flushAll()
        await wallSleep(50)
        expect(clipCount()).toBe("0")
    })
})

// Engines: preview == export

/** Channel-order-free colour check: session and reader readbacks differ in
 *  R/B order by platform (#206), so test green and "blue-ish" separately. */
interface Px { a: number; g: number; c: number }   // a, c = the two non-green channels
function sample(data: Uint8Array, width: number, x: number, y: number): Px {
    const i = (y * width + x) * 4
    return { a: data[i], g: data[i + 1], c: data[i + 2] }
}
const isGreen = (p: Px) => p.g > 150 && p.a < 90 && p.c < 90
const isBlue = (p: Px) => p.g < 90 && Math.max(p.a, p.c) > 150 && Math.min(p.a, p.c) < 90

describe("Timeline stills: a still plays and exports the same picture", () => {
    const W = 64, H = 48

    /** Left half opaque green, right half transparent (premultiplied RGBA). */
    function stillTexture(): string {
        const px = new Uint8Array(W * H * 4)
        for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) {
            const i = (y * W + x) * 4
            px[i + 1] = 255; px[i + 3] = 255
        }
        return magerie.gpu!.createTextureFromRGBA(px, W, H)
    }

    /** A 3 s solid-blue video to sit under the still. */
    async function blueVideo(path: string): Promise<string> {
        const px = new Uint8Array(W * H * 4)
        for (let i = 0; i < px.length; i += 4) { px[i + 2] = 255; px[i + 3] = 255 }
        const tex = magerie.gpu!.createTextureFromRGBA(px, W, H)
        try {
            const id = magerie.video.createFrameExport(path, W, H, 8)
            for (let f = 0; f < 24; f++) magerie.video.appendFrameExport(id, tex)
            return await untilDone<string>((done) => magerie.video.finishFrameExport(id, done))
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    }

    /** The REAL hook against a fake engine that feeds `tex` into vt1's first
     *  image port, the way the pipeline would; `show` swaps the picture. */
    function mountStillsHook(tex: string) {
        const state = new Map<string, unknown>()
        let invalidations = 0
        const completions = new Set<(r: NodeExecutionResult) => void>()
        const complete = (nodeId: string, fromCache = false) => { for (const cb of completions) cb({ nodeId, outputs: [], duration: 0, fromCache }) }
        let shown = tex
        const engine = {
            on: (_type: "nodeComplete", cb: (r: NodeExecutionResult) => void) => { completions.add(cb); return () => { completions.delete(cb) } },
            // Either port id form, as the real engine answers (#1049).
            getNodeOutput: (nodeId: string, portId: string) => nodeId === "img1" && (portId === "out-image" || portId === "img1-out-image")
                ? { type: "image", handle: { id: "h", isGPU: true, textureId: shown, width: W, height: H, refCount: 1 } } as unknown as NodeOutput
                : null,
            invalidateNodeOutput: () => { invalidations++ },
            getNodeInstanceState: <T,>(nodeId: string, key: string) => state.get(`${nodeId}|${key}`) as T | undefined,
            setNodeInstanceState: (nodeId: string, key: string, value: unknown) => { state.set(`${nodeId}|${key}`, value) },
        }
        const store = new PlaybackStore()
        const graphRef = { current: {
            nodes: [{ id: "img1", type: "image" }, { id: "vt1", type: "videoTimeline" }],
            connections: [{ fromNodeId: "img1", fromPortId: "img1-out-image", toNodeId: "vt1", toPortId: "vt1-in-image-1" }],
        } }
        function Probe() { useTimelineStills({ pipelineEngine: engine, playbackStore: store, graphRef }); return null }
        mountTestHarness(<Probe />)
        const stills = () => engine.getNodeInstanceState<Record<string, TimelineStillSource>>("vt1", TIMELINE_STILLS_STATE_KEY)
        return { engine, complete, graphRef, stills, invalidations: () => invalidations, show: (t: string) => { shown = t } }
    }

    test("an encode that finishes with no file is logged and encoded again (#895)", async () => {
        if (!magerie.gpu || !magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("gpu", "video-export"))
        const tex = stillTexture()
        fakeStillEncoder(1)
        const encodes = trackStillEncodes()
        const log = captureConsole()
        try {
            const { stills } = mountStillsHook(tex)
            await settle("the encode again after the empty finish", () => encodes.finished() >= 4, { budgetMs: 15000, diagnose: encodes.describe })
            // Liveness: the first encode's colour finish came back empty, and
            // the encode after it landed whole.
            expect(encodes.failures().length).toBe(1)
            expect(encodes.unrecovered()).toEqual([])
            const still = stills()?.["in-image-1"]
            expect(still ? "a still" : "no still").toBe("a still")
            expect(magerie.fs.exists(still!.path)).toBe(true)
            expect(still!.revision).toBe(1)
            const warned = log.warnings.filter(w => w.includes("finished with no file"))
            expect(warned.length).toBe(1)
            expect(warned[0]).toContain("the colour encode for vt1 in-image-1")
            expect(warned[0]).toContain("(1 of 3): encoding again")
        } finally {
            log.restore()
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("encodes that keep finishing with no file stop after three, and a new picture tries again (#895)", async () => {
        if (!magerie.gpu || !magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("gpu", "video-export"))
        const tex = stillTexture()
        fakeStillEncoder(3)
        const encodes = trackStillEncodes()
        const log = captureConsole()
        try {
            const { stills, complete } = mountStillsHook(tex)
            await settle("three encodes, each finishing with no file", () => encodes.finished() >= 6, { budgetMs: 15000, diagnose: encodes.describe })
            expect(encodes.failures().length).toBe(3)
            // Each encode's matte came back with a file, its colour without:
            // none of the three recovered.
            expect(encodes.unrecovered().length).toBe(3)
            // Longer than the next back-off (150 ms x 2^3): nothing more starts.
            await wallSleep(1500)
            expect(encodes.finished()).toBe(6)
            expect(stills()?.["in-image-1"] ? "a still" : "no still").toBe("no still")
            const warned = log.warnings.filter(w => w.includes("finished with no file"))
            expect(warned.map(w => w.slice(w.indexOf("("), w.indexOf(")") + 1))).toEqual(["(1 of 3)", "(2 of 3)", "(3 of 3)"])
            expect(warned[2]).toContain("waiting for the picture to change")
            // A fresh upstream execute starts over, and this encode lands.
            complete("img1")
            await settle("the fresh picture's encode", () => encodes.finished() >= 8, { budgetMs: 15000, diagnose: encodes.describe })
            expect(encodes.failures().length).toBe(3)
            expect(encodes.unrecovered()).toEqual([])
            expect(stills()?.["in-image-1"]?.revision ?? 0).toBe(1)
        } finally {
            log.restore()
            magerie.gpu!.releaseTexture(tex)
        }
    })

    // #1070: only a node a pass dirtied settles, so a settle from the cache is
    // an edit back to a picture it showed before, and the still must follow.
    test("an upstream settle from the cache re-encodes the still (an edit back to an earlier picture)", async () => {
        if (!magerie.gpu || !magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("gpu", "video-export"))
        const tex = stillTexture()
        const px = new Uint8Array(W * H * 4)
        for (let i = 0; i < px.length; i += 4) { px[i + 2] = 255; px[i + 3] = 255 }
        const earlier = magerie.gpu!.createTextureFromRGBA(px, W, H)
        const encodes = trackStillEncodes()
        try {
            const { stills, complete, show } = mountStillsHook(tex)
            await settle("the still", () => !!stills()?.["in-image-1"], { diagnose: encodes.describe })
            const still = stills()!["in-image-1"]
            show(earlier)
            complete("img1", true)
            await settle("the re-encode after the cache settle", () => (stills()?.["in-image-1"]?.revision ?? 0) > still.revision,
                { budgetMs: 5000, diagnose: encodes.describe })
            expect(encodes.unrecovered()).toEqual([])
        } finally {
            magerie.gpu!.releaseTexture(tex)
            magerie.gpu!.releaseTexture(earlier)
        }
    })

    test("each process caches in its own pid folder, and only a dead process's folder is swept", async () => {
        if (!magerie.gpu || !magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("gpu", "video-export"))
        // Two Magerie processes share one temp folder: a still
        // an idle document still plays must survive the other one starting,
        // however old its file is.
        const base = magerie.fs.join(magerie.fs.tempDir, STILLS_CACHE)
        const livePid = isWindowsPlatform() ? 4 : 1   // System / launchd: alive, never us
        const deadPid = 2147483600
        const liveFile = magerie.fs.join(base, String(livePid), "vt9-in-image-1-1.mp4")
        const deadDir = magerie.fs.join(base, String(deadPid))
        for (const f of [liveFile, magerie.fs.join(deadDir, "vt9-in-image-1-1.mp4")]) {
            magerie.fs.mkdir(magerie.fs.dirname(f), true)
            expect(magerie.fs.writeFile(f, "x").ok).toBe(true)
        }

        const tex = stillTexture()
        const encodes = trackStillEncodes()
        const { stills } = mountStillsHook(tex)
        await encodes.settled(2)
        expect(!!stills()?.["in-image-1"]).toBe(true)
        const own = magerie.fs.dirname(stills()!["in-image-1"].path)

        // The encode went into this process's own folder...
        expect(magerie.fs.dirname(own)).toBe(base)
        expect(/^\d+$/.test(magerie.fs.basename(own))).toBe(true)
        expect([String(livePid), String(deadPid)].includes(magerie.fs.basename(own))).toBe(false)
        // ...the live process's cache is untouched, the dead one's is gone.
        expect(magerie.fs.exists(liveFile)).toBe(true)
        expect(magerie.fs.exists(deadDir)).toBe(false)

        magerie.fs.deleteRecursive(magerie.fs.dirname(liveFile))
        magerie.gpu!.releaseTexture(tex)
    })

    test("the real encode hook's still composites over video identically in preview and export, and is deleted with its wire", async () => {
        if (!magerie.gpu || !magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("gpu", "video-export"))
        const tex = stillTexture()
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-stills-e2e")
        magerie.fs.mkdir(dir, true)
        const stamp = Date.now()
        const bluePath = await blueVideo(magerie.fs.join(dir, `blue-${stamp}.mp4`))
        const outPath = magerie.fs.join(dir, `export-${stamp}.mp4`)
        expect(bluePath.length > 0).toBe(true)

        const encodes = trackStillEncodes()
        const { engine, complete, graphRef, stills, invalidations } = mountStillsHook(tex)
        // On the real encoder: wait for the still itself, since an encode that
        // finishes with no file is encoded again (#895).
        await settle("the still", () => !!stills()?.["in-image-1"], { diagnose: encodes.describe })
        expect(encodes.unrecovered()).toEqual([])
        const still = stills()!["in-image-1"]
        expect(magerie.fs.exists(still.path)).toBe(true)
        expect(!!still.mattePath && magerie.fs.exists(still.mattePath)).toBe(true)
        expect(invalidations() > 0).toBe(true)

        // The executor lowers a 3 s still over the blue clip.
        const def = getNodeRegistry().get("videoTimeline")!
        const inputs: Record<string, NodeOutput> = {
            "in-image-1": engine.getNodeOutput("img1", "out-image")!,
            "in-video-1": { type: "video", descriptor: {
                schemaVersion: 2, width: W, height: H, fps: 8, duration: 3,
                tracks: [{ clips: [{ sourceRef: { path: bluePath, guid: "gBlue", hasAudio: false }, timelineStart: 0, duration: 3, sourceIn: 0, speed: 1 }] }],
            } } as unknown as NodeOutput,
        }
        const ctx = createMockContext({
            getInput: (p: string) => inputs[p] ?? null,
            getState: (<T,>(k: string) => engine.getNodeInstanceState<T>("vt1", k)) as never,
        })
        const params = {
            ...(def.getDefaultParams() as unknown as Record<string, unknown>), width: W, height: H, fps: 8,
            tracks: [
                { clips: [{ id: "b", sourceGuid: "gBlue", timelineStart: 0, duration: 3, sourceIn: 0, speed: 1, audioEnabled: false }] },
                { clips: [stillClip("s", 0, 3)] },
            ],
        }
        const outs = await def.execute(params as never, ctx) as PortOutput[]
        const out = outs.find(o => o.portId === "out-video")!.output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        const descJson = JSON.stringify(out.descriptor)

        const left = { x: W / 4, y: H / 2 }, right = { x: (3 * W) / 4, y: H / 2 }
        const times = [0.2, 1.5, 2.8]   // start, middle and end of the held frame
        const preview: Array<{ l: Px; r: Px }> = []
        const exported: Array<{ l: Px; r: Px }> = []

        // Preview: the playback session.
        const sid = magerie.video.createSession(descJson)
        expect(sid.length > 0).toBe(true)
        try {
            for (const t of times) {
                magerie.video.seek(sid, t)
                await settle(`the frame at ${t} s`, () => {
                    const s = magerie.video.getStatus(sid)
                    if (!s?.textureId || Math.abs(s.time - t) > 0.2) return false
                    const f = magerie.gpu!.readbackTexture(s.textureId)
                    if (!f || f.width !== W) return false
                    const l = sample(f.data, f.width, left.x, left.y), r = sample(f.data, f.width, right.x, right.y)
                    if (!isGreen(l) || !isBlue(r)) return false
                    preview.push({ l, r })
                    return true
                }, { budgetMs: 6000 })
            }
        } finally {
            magerie.video.destroySession(sid)
        }

        // Export: the same descriptor, written and decoded back.
        let job = 0
        const written = await untilDone<string>((done) => {
            job = magerie.video.exportComposition(descJson, JSON.stringify({ container: "mp4", codec: "h264", quality: "high" }), outPath, () => {}, done)
            if (job <= 0) done("")
        })
        expect(job > 0).toBe(true)
        expect(written).toBe(outPath)
        const reader = magerie.video.createFrameReader(outPath, 0)
        expect(reader.length > 0).toBe(true)
        try {
            for (const t of times) {
                const frame = await untilDone<{ textureId: string } | null>((done) => magerie.video.readFrameUpTo(reader, t, done))
                expect(!!frame).toBe(true)
                if (!frame) return
                const f = magerie.gpu!.readbackTexture(frame.textureId)
                magerie.gpu!.releaseTexture(frame.textureId)
                expect(!!f && f.width === W).toBe(true)
                if (!f) return
                exported.push({ l: sample(f.data, f.width, left.x, left.y), r: sample(f.data, f.width, right.x, right.y) })
            }
        } finally {
            magerie.video.closeFrameReader(reader)
        }

        // Same picture, start to end: green where the still is opaque, the blue
        // video through its transparent half.
        for (let i = 0; i < times.length; i++) {
            expect(isGreen(exported[i].l)).toBe(true)
            expect(isBlue(exported[i].r)).toBe(true)
            expect(Math.abs(exported[i].l.g - preview[i].l.g) < 40).toBe(true)
        }

        // A fresh upstream execute re-encodes even behind the SAME texture id
        // (a paint commit keeps its texture): a new revision, the old files gone.
        complete("img1")
        await settle("the next revision", () => (stills()?.["in-image-1"]?.revision ?? 0) > still.revision, { diagnose: encodes.describe })
        expect(encodes.unrecovered()).toEqual([])
        expect(stills()?.["in-image-1"]?.revision ?? 0).toBe(still.revision + 1)
        let still2 = stills()!["in-image-1"]
        expect(magerie.fs.exists(still2.path)).toBe(true)
        expect(magerie.fs.exists(still.path)).toBe(false)
        expect(magerie.fs.exists(still.mattePath!)).toBe(false)

        // The OS sweeps the temp dir mid-session: the next pass re-encodes.
        magerie.fs.delete(still2.path)
        magerie.fs.delete(still2.mattePath!)
        complete("vt1")
        await settle("the re-encode", () => (stills()?.["in-image-1"]?.revision ?? 0) > still2.revision, { diagnose: encodes.describe })
        expect(encodes.unrecovered()).toEqual([])
        expect(stills()?.["in-image-1"]?.revision ?? 0).toBe(still2.revision + 1)
        still2 = stills()!["in-image-1"]
        expect(magerie.fs.exists(still2.path)).toBe(true)

        // Unwire it (the Timeline re-executes without the input): the cache
        // goes, file and state.
        graphRef.current = { ...graphRef.current, connections: [] }
        complete("vt1")
        await settle("!stills()?.['in-image-1']", () => !stills()?.["in-image-1"], { budgetMs: 2000 })
        expect(magerie.fs.exists(still2.path)).toBe(false)
        expect(magerie.fs.exists(still2.mattePath!)).toBe(false)

        magerie.gpu!.releaseTexture(tex)
        for (const f of [bluePath, outPath]) magerie.fs.delete(f)
    })
})
