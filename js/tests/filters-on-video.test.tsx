// #1060 P2a: an image filter fed a video outputs a video. Its image outputs
// carry the input's video plus one region step; the live-frame service runs
// the step per frame through the pipeline's runRegion (a private copy of the
// region, so the board keeps its own entries). The Timeline keeps a filtered
// video's steps on its clips, and a Timeline's composite into a filter is
// refused until P3. A live-filtered frame keeps its alpha, so a Color Key on
// a video really cuts.
//
// P2b: on the board, a fed filter previews one kept frame with its steps run
// on it, and an edit (same video, new picture) re-runs them there and
// redraws a paused player.

import React from "react"
import { describe, test, expect, describeIf, mountTestHarness, settle, skip, missing, wallSleep } from "./framework"
import { FED_W as W, FED_H as H, FED_FPS as FPS, solidFrame, execNode, wire, proxyNode, redVideo, redGreenVideo, newEngine, videoOut, pixelOf, previewPixel } from "./test-helpers"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { NativePipelineEngine, UsePipelineResult } from "../src/pipeline"
import { NodePreview } from "../src/node-graph"
import { View } from "../src/components"
import { useLiveFrameService } from "../src/app"
import {
    COMPOSITE_INTO_FILTER, decodeRegionRef, encodeRegionRef, fedFrameSource, filteredSourceGuid, lowerFedFilter,
    resolveClipGuid, videoRegionSteps,
} from "../src/video"
import type { FedVideoInput, VideoCompositionDesc } from "../src/video"

function clipDesc(guid: string, extra: Partial<VideoCompositionDesc> = {}): VideoCompositionDesc {
    return {
        schemaVersion: 2, width: W, height: H, fps: FPS, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: "/x.mp4", guid }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        ...extra,
    }
}

const fed = (toPortId: string, fromNodeId: string, fromPortId: string, descriptor: VideoCompositionDesc): FedVideoInput =>
    ({ toPortId, fromNodeId, fromPortId, descriptor })

const stepsOf = (d: VideoCompositionDesc) => (d.filters ?? []).map(f => decodeRegionRef(f.ref))

describe("Filters on video: the lowering", () => {
    test("a filter on a video adds one region step from its input to its output", () => {
        const out = lowerFedFilter("levels", "g1", [fed("levels-in-image", "proxy", "proxy-out-video", clipDesc("src"))], ["out-image"])
        if ("error" in out) throw new Error(out.error)
        expect(out.outputs.map(o => o.portId).join(",")).toBe("out-image")
        expect(JSON.stringify(stepsOf(out.outputs[0].descriptor)))
            .toBe(JSON.stringify([{ g: "g1", in: [["levels", "in-image"]], out: ["levels", "out-image"] }]))
        // The video itself is unchanged: same source, same clip.
        expect(out.outputs[0].descriptor.tracks[0].clips[0].sourceRef.guid).toBe("src")
    })

    test("a chain is one region: Levels into Blur runs from Levels' input to Blur", () => {
        const levels = lowerFedFilter("levels", "g1", [fed("levels-in-image", "proxy", "proxy-out-video", clipDesc("src"))], ["out-image"])
        if ("error" in levels) throw new Error(levels.error)
        const blur = lowerFedFilter("blur", "g1", [fed("blur-in-image", "levels", "levels-out-image", levels.outputs[0].descriptor)], ["out-image"])
        if ("error" in blur) throw new Error(blur.error)
        expect(JSON.stringify(stepsOf(blur.outputs[0].descriptor)))
            .toBe(JSON.stringify([{ g: "g1", in: [["levels", "in-image"]], out: ["blur", "out-image"] }]))
    })

    test("both arms of one source bind the frame; another video is not bound", () => {
        const src = clipDesc("src")
        const levels = lowerFedFilter("levels", "g1", [fed("levels-in-image", "proxy", "proxy-out-video", src)], ["out-image"])
        if ("error" in levels) throw new Error(levels.error)
        const blend = lowerFedFilter("blend", "g1", [
            fed("blend-in-a", "levels", "levels-out-image", levels.outputs[0].descriptor),
            fed("blend-in-b", "proxy", "proxy-out-video", src),
        ], ["out-image"])
        if ("error" in blend) throw new Error(blend.error)
        expect(JSON.stringify(stepsOf(blend.outputs[0].descriptor)[0]?.in)).toBe(JSON.stringify([["levels", "in-image"], ["blend", "in-b"]]))
        const two = lowerFedFilter("blend", "g1", [
            fed("blend-in-a", "proxy", "proxy-out-video", src),
            fed("blend-in-b", "other", "other-out-video", clipDesc("other")),
        ], ["out-image"])
        if ("error" in two) throw new Error(two.error)
        expect(JSON.stringify(stepsOf(two.outputs[0].descriptor)[0]?.in)).toBe(JSON.stringify([["blend", "in-a"]]))
    })

    test("a Timeline's composite into a filter is refused until P3", () => {
        // #1060 P3 turns this green: filter the composite, after compositing.
        const out = lowerFedFilter("levels", "g1", [fed("levels-in-image", "tl", "tl-out-video", clipDesc("src", { composite: true }))], ["out-image"])
        expect("error" in out ? out.error : "lowered").toBe(COMPOSITE_INTO_FILTER)
        const twoClips = clipDesc("a")
        twoClips.tracks.push({ clips: [{ sourceRef: { path: "/y.mp4", guid: "b" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] })
        const out2 = lowerFedFilter("levels", "g1", [fed("levels-in-image", "x", "x-out-video", twoClips)], ["out-image"])
        expect("error" in out2 ? out2.error : "lowered").toBe(COMPOSITE_INTO_FILTER)
    })

    test("a filtered video is its own Timeline source; a placed clip finds it", () => {
        const levels = lowerFedFilter("levels", "g1", [fed("levels-in-image", "proxy", "proxy-out-video", clipDesc("src"))], ["out-image"])
        if ("error" in levels) throw new Error(levels.error)
        const filtered = filteredSourceGuid("src", levels.outputs[0].descriptor)
        expect(filtered === "src").toBe(false)
        expect(filteredSourceGuid("src", clipDesc("src"))).toBe("src")
        // A filter added below the first keeps the guid.
        const blur = lowerFedFilter("blur", "g1", [fed("blur-in-image", "levels", "levels-out-image", levels.outputs[0].descriptor)], ["out-image"])
        if ("error" in blur) throw new Error(blur.error)
        expect(filteredSourceGuid("src", blur.outputs[0].descriptor)).toBe(filtered)
        // A clip placed before the filter went in plays the filtered source;
        // with the raw source beside it, each clip keeps its own.
        expect(resolveClipGuid(new Map([[filtered, 1]]), "src")).toBe(filtered)
        expect(resolveClipGuid(new Map([[filtered, 1], ["src", 2]]), "src")).toBe("src")
        expect(resolveClipGuid(new Map([["src", 2]]), filtered)).toBe("src")
    })

    test("a clip filter Subgraph's id is not a region ref", () => {
        expect(decodeRegionRef("subgraph-node-1")).toBe(null)
        const ref = encodeRegionRef({ g: "g", in: [["a", "in-image"]], out: ["a", "out-image"] })
        expect(ref.includes("\n")).toBe(false)
        expect(decodeRegionRef(ref)?.out[0]).toBe("a")
    })
})

describe("Filters on video: the kept frame", () => {
    test("the clip's frame at the playhead, clamped into the clip", () => {
        const d = clipDesc("g")
        d.tracks[0].clips[0] = { ...d.tracks[0].clips[0], timelineStart: 1, duration: 2, sourceIn: 3, speed: 2 }
        // One second into the clip at double speed.
        expect(fedFrameSource(d, 2)?.sourceTime).toBe(5)
        expect(fedFrameSource(d, 0)?.clipTime).toBe(0)
        expect(fedFrameSource(d, 9)?.clipTime).toBe(2 - 1 / FPS)
    })

    test("the steps run on it: the enabled region steps, in order", () => {
        const a = encodeRegionRef({ g: "g", in: [["a", "in-image"]], out: ["a", "out-image"] })
        const b = encodeRegionRef({ g: "g", in: [["b", "in-image"]], out: ["b", "out-image"] })
        const d = clipDesc("g", { filters: [{ ref: a }, { ref: "subgraph-1" }, { ref: b, enabled: false }] })
        expect(videoRegionSteps(d).map(s => s.out[0]).join(",")).toBe("a")
    })
})

describeIf(isGPUAvailable(), "Filters on video: the pipeline", () => {
    test("Proxy > Invert > Monitor: Invert carries the video, the Monitor gets it", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const engine = newEngine(
            [proxyNode(await redVideo()), execNode("invert", "invert", {}), execNode("monitor", "videoMonitor", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image"), wire("c2", "invert", "out-image", "monitor", "in-video")])
        try {
            await engine.execute()
            const inverted = videoOut(engine, "invert", "out-image")
            const step = stepsOf(inverted)[0]
            expect(JSON.stringify(step?.in)).toBe(JSON.stringify([["invert", "in-image"]]))
            expect(JSON.stringify(step?.out)).toBe(JSON.stringify(["invert", "out-image"]))
            expect(JSON.stringify(videoOut(engine, "monitor", "out-video").filters)).toBe(JSON.stringify(inverted.filters))
        } finally {
            engine.dispose()
        }
    })

    test("runRegion runs the region on a frame, and the board keeps its video", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const engine = newEngine(
            [proxyNode(await redVideo()), execNode("invert", "invert", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        const frame = magerie.gpu!.createTextureFromRGBA(solidFrame(W, H, [200, 0, 0]), W, H)
        const owned: string[] = []
        try {
            await engine.execute()
            const step = stepsOf(videoOut(engine, "invert", "out-image"))[0]!
            const run = () => {
                const out = engine.runRegion(step.g, step.in.map(([nodeId, portId]) => ({ nodeId, portId, textureId: frame, width: W, height: H })),
                    step.out[0], step.out[1], W, H, 0)
                if (!out) throw new Error("runRegion gave nothing")
                owned.push(out)
                return pixelOf(out)
            }
            expect(run().slice(0, 3).join(",")).toBe("55,255,255")
            // The board's own entry is still the video, not the region's frame.
            expect(videoOut(engine, "invert", "out-image").filters?.length).toBe(1)
            // An edit to a region node reaches the next run.
            engine.updateNodeParams<"invert">("invert", { channels: "r" })
            await engine.execute()
            expect(run().slice(0, 3).join(",")).toBe("55,0,0")
        } finally {
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            magerie.gpu!.releaseTexture(frame)
            engine.dispose()
        }
    })

    test("a Timeline keeps a filtered video's steps on its clip; a filter after it says not yet", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const timeline = execNode("tl", "videoTimeline", {
            width: W, height: H, fps: FPS,
            // Placed from the plain source, before Invert went in above it.
            tracks: [{ clips: [{ id: "k1", sourceGuid: "red-src", timelineStart: 0, duration: 1, sourceIn: 0, speed: 1 }] }],
        })
        const engine = newEngine(
            [proxyNode(await redVideo()), execNode("invert", "invert", {}), timeline, execNode("levels", "levels", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image"), wire("c2", "invert", "out-image", "tl", "in-video-1"),
                wire("c3", "tl", "out-video", "levels", "in-image")])
        try {
            await engine.execute()
            const composite = videoOut(engine, "tl", "out-video")
            const clip = composite.tracks[0].clips[0]
            expect(clip?.sourceRef.guid).toBe(filteredSourceGuid("red-src", videoOut(engine, "invert", "out-image")))
            expect(JSON.stringify(clip?.filters)).toBe(JSON.stringify(videoOut(engine, "invert", "out-image").filters))
            // P3 turns this green: Levels filters the composite.
            expect(engine.getState().errors.get("levels")).toBe(COMPOSITE_INTO_FILTER)
            expect(engine.getNodeOutput("levels", "out-image")?.type ?? "nothing").not.toBe("video")
        } finally {
            engine.dispose()
        }
    })
})

let liveEngine: NativePipelineEngine | null = null
function LiveService() {
    // The production provider registration, the hook App mounts.
    useLiveFrameService({ pipelineEngine: liveEngine })
    return null
}

/** A session's probe pixel once `settled` holds (it may read the texture
 *  itself). */
async function sessionPixel(descriptor: VideoCompositionDesc, what: string, settled: (px: number[], tex: string) => boolean): Promise<number[]> {
    const sid = magerie.video.createSession(JSON.stringify(descriptor))
    expect(sid.length > 0).toBe(true)
    let last: number[] = []
    try {
        magerie.video.seek(sid, 0.5)
        await settle(what, () => {
            const tex = magerie.video.getStatus(sid)?.textureId
            if (!tex) return false
            last = pixelOf(tex, true)
            return settled(last, tex)
        }, { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ lastPx: last.join(",") }) })
        return last
    } finally {
        magerie.video.destroySession(sid)
    }
}

describeIf(isGPUAvailable(), "Filters on video: playback", () => {
    test("a Monitor plays Invert on a video, frame by frame", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        liveEngine = newEngine(
            [proxyNode(await redVideo()), execNode("invert", "invert", {}), execNode("monitor", "videoMonitor", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image"), wire("c2", "invert", "out-image", "monitor", "in-video")])
        mountTestHarness(<LiveService />)
        // The graph's answer, not the machine's speed (the #680 recipe).
        magerie.video.setLivePreviewBudgetMs(5000)
        try {
            await liveEngine.execute()
            const px = await sessionPixel(videoOut(liveEngine, "monitor", "out-video"), "the inverted frame",
                p => p[1] > 140 && p[2] > 140 && p[0] < 110)
            expect(px[1] > 140 && px[2] > 140 && px[0] < 110).toBe(true)
        } finally {
            magerie.video.setLivePreviewBudgetMs(null)
            liveEngine.dispose()
            liveEngine = null
        }
    })

    test("a Color Key on a video cuts: the keyed half is transparent", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        liveEngine = newEngine(
            [proxyNode(await redGreenVideo()), execNode("key", "colorKey", { keyColor: "#c80000", tolerance: 0.3, softness: 0 })],
            [wire("c1", "proxy", "out-video", "key", "in-image")])
        mountTestHarness(<LiveService />)
        magerie.video.setLivePreviewBudgetMs(5000)
        try {
            await liveEngine.execute()
            // Over a transparent backdrop, so the frame's own alpha shows.
            const keyed = { ...videoOut(liveEngine, "key", "out-image"), __previewTransparent: true } as VideoCompositionDesc
            // The kept green half shows: a composed frame, not a blank texture.
            let red: number[] = [], green: number[] = []
            await sessionPixel(keyed, "the keyed frame", (px, tex) => {
                red = px
                green = pixelOf(tex, true, 48)
                return green[1] > 140 && green[3] > 200
            })
            expect(green[1] > 140 && green[3] > 200).toBe(true)
            // Before #1060 a filtered frame drew opaque: black where it was cut.
            expect(`keyed half alpha ${red[3] < 30 ? "< 30" : red[3]}`).toBe("keyed half alpha < 30")
        } finally {
            magerie.video.setLivePreviewBudgetMs(null)
            liveEngine.dispose()
            liveEngine = null
        }
    })
})

let boardPipe: UsePipelineResult | null = null
const PREVIEW_AT = 40
const PREVIEW_SIZE = 96
/** The App's wiring in small: usePipeline, the frame service on its engine,
 *  and one node's in-body preview. */
function Board({ previewOf }: { previewOf: string }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    boardPipe = pipe
    useLiveFrameService({ pipelineEngine: pipe.engine })
    return (
        <View style={{ position: "absolute", left: PREVIEW_AT, top: PREVIEW_AT }}>
            <NodePreview nodeId={previewOf} playbackStore={pipe.playbackStore} size={PREVIEW_SIZE} videoFed />
        </View>
    )
}

// The red frame inverted, then inverted in red only.
// Undefined: the preview draws no picture yet (previewPixel).
const isCyan = (p?: number[]) => !!p && p[0] < 100 && p[1] > 200 && p[2] > 200
const isDarkRed = (p?: number[]) => !!p && p[0] > 25 && p[0] < 100 && p[1] < 40 && p[2] < 40

describeIf(isGPUAvailable(), "Filters on video: the board", () => {
    test("a fed Invert previews its kept frame; an edit re-runs it there, the video unchanged", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(<Board previewOf="invert" />)
        const pipe = boardPipe!
        pipe.setGraph([proxyNode(await redVideo()), execNode("invert", "invert", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        await pipe.execute()
        let last: number[] | undefined
        const opts = { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: last?.join(",") ?? "no picture" }) }
        await settle("the inverted kept frame", () => isCyan(last = previewPixel("invert")), opts)
        const store = pipe.playbackStore
        const video = store.getSnapshot().nodeVideoOutputs.get("invert")
        const revision = store.liveRevision
        pipe.updateNodeParams<"invert">("invert", { channels: "r" })
        await pipe.execute()
        await settle("the edit on the kept frame", () => isDarkRed(last = previewPixel("invert")), opts)
        // A new picture from the same video: the descriptor never moved.
        expect(store.getSnapshot().nodeVideoOutputs.get("invert")).toBe(video)
        expect(store.liveRevision > revision).toBe(true)
    })

    // #1070: back to a value it already ran at is a cache hit, and the
    // descriptor names the same video, so only the settle says it moved.
    test("a fed filter's edit back to an earlier value redraws its preview (a cache hit)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(<Board previewOf="invert" />)
        const pipe = boardPipe!
        pipe.setGraph([proxyNode(await redVideo()), execNode("invert", "invert", { channels: "rgb" })],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        const settles: boolean[] = []
        const off = pipe.engine.on<{ nodeId: string; fromCache: boolean }>("nodeComplete", (r) => {
            if (r.nodeId === "invert") settles.push(r.fromCache)
        })
        try {
            await pipe.execute()
            let last: number[] | undefined
            const opts = { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: last?.join(",") ?? "no picture", settles: settles.join(",") }) }
            await settle("the inverted kept frame", () => isCyan(last = previewPixel("invert")), opts)
            pipe.updateNodeParams<"invert">("invert", { channels: "r" })
            await pipe.execute()
            await settle("the edit on the kept frame", () => isDarkRed(last = previewPixel("invert")), opts)
            settles.length = 0
            pipe.updateNodeParams<"invert">("invert", { channels: "rgb" })
            await pipe.execute()
            // Liveness: the revert settled from the cache, not a re-run.
            expect(settles).toEqual([true])
            await settle("the kept frame back at the earlier value", () => isCyan(last = previewPixel("invert")), opts)
        } finally {
            off()
        }
    })

    test("a paused player redraws a fed filter's edit back to an earlier value (a cache hit)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(<Board previewOf="invert" />)
        const pipe = boardPipe!
        pipe.setGraph([proxyNode(await redVideo()), execNode("invert", "invert", { channels: "rgb" })],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        magerie.video.setLivePreviewBudgetMs(5000)
        let sid = ""
        try {
            await pipe.execute()
            sid = magerie.video.createSession(JSON.stringify(videoOut(pipe.engine, "invert", "out-image")))
            expect(sid.length > 0).toBe(true)
            magerie.video.seek(sid, 0.5)
            let last: number[] = []
            const read = () => {
                const tex = magerie.video.getStatus(sid)?.textureId
                return tex ? (last = pixelOf(tex, true)) : []
            }
            const composed = () => magerie.video.getStatus(sid)?.composeCount ?? 0
            const opts = { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: last.join(","), composed: composed() }) }
            await settle("the paused inverted frame", () => isCyan(read()), opts)
            pipe.updateNodeParams<"invert">("invert", { channels: "r" })
            await pipe.execute()
            await settle("the paused frame after the edit", () => isDarkRed(read()), opts)
            // The edit's recompose decodes on for a while, each frame asking
            // the region with the params of the moment: a revert inside that
            // window is drawn by it. A person's revert comes after it ends.
            for (let i = 0, was = -1; i < 16 && composed() !== was; i++) {
                was = composed()
                await wallSleep(500)
            }
            const settles: boolean[] = []
            const off = pipe.engine.on<{ nodeId: string; fromCache: boolean }>("nodeComplete", (r) => {
                if (r.nodeId === "invert") settles.push(r.fromCache)
            })
            pipe.updateNodeParams<"invert">("invert", { channels: "rgb" })
            await pipe.execute()
            off()
            // Liveness: the revert settled from the cache, not a re-run.
            expect(settles).toEqual([true])
            await settle("the paused frame back at the earlier value", () => isCyan(read()), opts)
        } finally {
            if (sid) magerie.video.destroySession(sid)
            magerie.video.setLivePreviewBudgetMs(null)
        }
    })

    test("a playing player plays on through a fed filter's edit back to an earlier value", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(<Board previewOf="invert" />)
        const pipe = boardPipe!
        pipe.setGraph([proxyNode(await redVideo()), execNode("invert", "invert", { channels: "rgb" })],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        let sid = ""
        try {
            await pipe.execute()
            sid = magerie.video.createSession(JSON.stringify(videoOut(pipe.engine, "invert", "out-image")))
            expect(sid.length > 0).toBe(true)
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            const opts = { budgetMs: 10000, intervalMs: 16 }
            await settle("the player playing", () => magerie.video.getStatus(sid)?.playing === true, opts)
            const revision = pipe.playbackStore.liveRevision
            pipe.updateNodeParams<"invert">("invert", { channels: "r" })
            await pipe.execute()
            pipe.updateNodeParams<"invert">("invert", { channels: "rgb" })
            await pipe.execute()
            await settle("the edits redrawn", () => pipe.playbackStore.liveRevision > revision, opts)
            const composed = magerie.video.getStatus(sid)?.composeCount ?? 0
            await settle("frames still landing", () => (magerie.video.getStatus(sid)?.composeCount ?? 0) > composed + 2, opts)
            expect(magerie.video.getStatus(sid)?.playing).toBe(true)
        } finally {
            if (sid) magerie.video.destroySession(sid)
        }
    })

    test("a paused player redraws a fed filter's edit", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        mountTestHarness(<Board previewOf="invert" />)
        const pipe = boardPipe!
        pipe.setGraph([proxyNode(await redVideo()), execNode("invert", "invert", {})],
            [wire("c1", "proxy", "out-video", "invert", "in-image")])
        magerie.video.setLivePreviewBudgetMs(5000)
        let sid = ""
        try {
            await pipe.execute()
            sid = magerie.video.createSession(JSON.stringify(videoOut(pipe.engine, "invert", "out-image")))
            expect(sid.length > 0).toBe(true)
            magerie.video.seek(sid, 0.5)
            let last: number[] = []
            const read = () => {
                const tex = magerie.video.getStatus(sid)?.textureId
                return tex ? (last = pixelOf(tex, true)) : []
            }
            const opts = { budgetMs: 10000, intervalMs: 16, diagnose: () => ({ px: last.join(",") }) }
            await settle("the paused inverted frame", () => isCyan(read()), opts)
            expect(magerie.video.getStatus(sid)?.playing ?? true).toBe(false)
            pipe.updateNodeParams<"invert">("invert", { channels: "r" })
            await pipe.execute()
            await settle("the paused frame after the edit", () => isDarkRed(read()), opts)
        } finally {
            if (sid) magerie.video.destroySession(sid)
            magerie.video.setLivePreviewBudgetMs(null)
        }
    })
})
