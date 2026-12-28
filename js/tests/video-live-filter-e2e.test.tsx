// Live filters on video INTEGRATION e2e (#455, #1060): the full production
// chain - a board Invert fed a video (its output carries one region step), the
// PRODUCTION provider (useLiveFrameService, same hook App mounts), a real
// playback session, pixels asserted through the real compositor. This is the
// test whose absence let the first user run of W1 silently pass frames
// through. The Subgraph suites below pin filter interiors (layer filters and
// the Frame Baker run them), mirrored into the native pipeline
// (installChildGraphSyncProvider + setGraph), and the seam's conform.

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, flushAll, settle, wallSleep, missing } from "./framework"
import { writeTestVideo, writeTestVideoFrames, solidFrame, createMockContext, mp4FrameCount, delayPictureStart } from "./test-helpers"
import { pixelOf } from "./test-helpers/fedVideo"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { installChildGraphSyncProvider, getChildGraphId, createGraphNode } from "../src/node-graph"
import { useLiveFrameService, conformToFrame } from "../src/app"
import { isWindowsPlatform } from "../src/utils"
import type { Graph } from "../src/node-graph/types"
import type { SubgraphInternalGraph } from "../src/document"
import type { VideoCompositionDesc } from "../src/video"

const EW = 64
const EH = 48
const EFPS = 8
const TIME_FILTER_ID = "live-time-noise"

/** Pure-generator filter whose interior is TIME-DEPENDENT: time -> noise
 *  offset -> exported image out. The filter contract allows no exported
 *  image input ("pure generator"); the output varies with context.time. */
function timeNoiseSubgraphNode(): Graph["nodes"][number] {
    return {
        id: TIME_FILTER_ID, type: "subgraph", x: 900, y: 50,
        inputs: [], outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: {
            nodes: [
                { id: "t-time", type: "time", label: "t", params: { speed: 1 } },
                { id: "t-noise", type: "noise", label: "n", params: { width: 64, height: 48, scale: 6 } },
                { id: "t-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "t-time", fromPortId: "out-value", toNodeId: "t-noise", toPortId: "in-param-offsetX" },
                { fromNodeId: "t-noise", fromPortId: "out-image", toNodeId: "t-out", toPortId: "in-image" },
            ],
            layout: { "t-time": { x: 0, y: 0 }, "t-noise": { x: 200, y: 0 }, "t-out": { x: 400, y: 0 } },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

const AUTO_NOISE_ID = "live-auto-noise"
const FIXED_NOISE_ID = "live-fixed-noise"

/** Interior generator with BAKED explicit dims (the pre-#455 noise default
 *  stamped width/height 1024 - the user's "squished" node). The boundary
 *  must conform it: centered, unstretched, transparent margins. */
function fixedNoiseSubgraphNode(): Graph["nodes"][number] {
    return {
        id: FIXED_NOISE_ID, type: "subgraph", x: 1300, y: 50,
        inputs: [], outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: {
            nodes: [
                { id: "f-noise", type: "noise", label: "n", params: { scale: 6, width: 40, height: 40 } },
                { id: "f-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "f-noise", fromPortId: "out-image", toNodeId: "f-out", toPortId: "in-image" },
            ],
            layout: { "f-noise": { x: 0, y: 0 }, "f-out": { x: 200, y: 0 } },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

/** Pure-generator filter with AUTO-sized noise (width/height null): must
 *  fill the FRAME at any video dimension (#455 follow-up - the user's
 *  "square noise in the corner" report: interiors used to fall back to the
 *  document default size). */
function autoNoiseSubgraphNode(): Graph["nodes"][number] {
    return {
        id: AUTO_NOISE_ID, type: "subgraph", x: 1100, y: 50,
        inputs: [], outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: {
            nodes: [
                { id: "a-noise", type: "noise", label: "n", params: { scale: 6 } },
                { id: "a-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "a-noise", fromPortId: "out-image", toNodeId: "a-out", toPortId: "in-image" },
            ],
            layout: { "a-noise": { x: 0, y: 0 }, "a-out": { x: 200, y: 0 } },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

const harnessNodes = () => [
    timeNoiseSubgraphNode(),
    autoNoiseSubgraphNode(),
    fixedNoiseSubgraphNode(),
    createGraphNode({ type: "noise", id: "bystander", x: 0, y: 0, params: { width: 16, height: 16 } }),
]

let harnessPipe: UsePipelineResult | null = null
let harnessReady = false
function LiveFilterHarness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(harnessNodes, [])
    // PRODUCTION provider registration - the same hook index.tsx mounts.
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(toExecutableNodes(nodes), [])
        harnessPipe = pipe
        harnessReady = true
    }, [])
    return null
}

const INVERT_ID = "live-inv"

/** Proxy > Invert on the harness board, as a person wires it: the Invert's
 *  video is the source plus one region step. */
async function invertedVideo(srcPath: string, guid: string): Promise<VideoCompositionDesc> {
    const pipe = harnessPipe!
    const proxy = createGraphNode({ type: "videoProxy", id: "live-proxy", x: 0, y: 200, params: {
        sourcePath: srcPath, sourceGuid: guid, duration: 2, fps: EFPS, width: EW, height: EH,
        rotation: 0, hasAudio: false, codec: "avc1",
    } })
    const invert = createGraphNode({ type: "invert", id: INVERT_ID, x: 300, y: 200 })
    pipe.setGraph(toExecutableNodes([...harnessNodes(), proxy, invert]), [{
        id: "w-inv", fromNodeId: "live-proxy", fromPortId: "live-proxy-out-video", toNodeId: INVERT_ID, toPortId: `${INVERT_ID}-in-image`,
    }])
    await pipe.execute()
    const out = pipe.engine!.getNodeOutput(INVERT_ID, "out-image")
    if (!out || out.type !== "video") throw new Error(`the Invert gave ${out?.type ?? "nothing"}, not a video`)
    // Liveness: the Invert lowered to one region step.
    expect(out.descriptor.filters?.length).toBe(1)
    return out.descriptor
}

const writeSolidRed = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: 2 * EFPS })

const R_OFF = isWindowsPlatform() ? 0 : 2
interface Px { red: number; green: number; blue: number }

// What the probe pixel of a solid-red (200,0,0) source can legitimately be.
// INVERTED is the only answer the filtered tests accept. UNFILTERED is what a
// preview composite shows when the live serve misses its realtime budget - the
// designed #455 degrade - and it is BRIGHT, so a "wait for a non-black frame"
// gate accepts it (#680): a brightness gate is sufficient only when every
// WRONG frame is dark, and a degraded frame is bright by construction.
type FrameKind = "black" | "unfiltered" | "inverted" | "other"
function classify(px: Px): FrameKind {
    if (px.red + px.green + px.blue < 60) return "black"
    if (px.red > 140 && px.green < 60 && px.blue < 60) return "unfiltered"
    if (px.green > 140 && px.blue > 140 && px.red < 110) return "inverted"
    return "other"
}
const isInverted = (px: Px): boolean => classify(px) === "inverted"
const isUnfiltered = (px: Px): boolean => classify(px) === "unfiltered"

/** The session's probe pixel once it satisfies `settled`; a timeout names
 *  the stage the frame stuck at (#680). */
async function waitForFrame(sid: string, what: string, settled: (px: Px) => boolean, capMs = 10000): Promise<Px> {
    const composedAtStart = magerie.video.getStatus(sid)?.composeCount
    let stage = "no-status"
    let last: Px | null = null
    await settle(what, () => {
        const s = magerie.video.getStatus(sid)
        const rb = s?.textureId ? magerie.gpu?.readbackTexture(s.textureId) : null
        if (!s) stage = "no-status"
        else if (!s.textureId) stage = "no-texture"
        else if (!rb || rb.width !== EW) stage = "no-readback"
        else {
            const i = (18 * rb.width + 20) * 4
            last = { red: rb.data[i + R_OFF], green: rb.data[i + 1], blue: rb.data[i + (2 - R_OFF)] }
            stage = "frame"
            return settled(last)
        }
        return false
    }, { budgetMs: capMs, intervalMs: 16, diagnose: () => ({
        stage,
        composedSinceWait: (magerie.video.getStatus(sid)?.composeCount ?? NaN) - (composedAtStart ?? NaN),
        lastPx: last ? `${last.red},${last.green},${last.blue}` : null,
        lastKind: last ? classify(last) : null,
    }) })
    return last!
}

/** A fresh session's frame at `t`, once it satisfies `settled`. */
async function sampleAt(descJson: string, t: number, what: string, settled: (px: Px) => boolean): Promise<Px> {
    const sid = magerie.video.createSession(descJson)
    expect(sid.length > 0).toBe(true)
    try {
        magerie.video.seek(sid, t)
        return await waitForFrame(sid, what, settled)
    } finally {
        magerie.video.destroySession(sid)
    }
}

describe("Live filter on video e2e (#455, #1060): a board Invert through the production chain", () => {
    test("red source plays INVERTED through a region-carrying descriptor", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        mountTestHarness(<LiveFilterHarness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 10000 })

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-e2e-455")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        const inverted = await invertedVideo(srcPath, "gInv")
        const desc = JSON.stringify(inverted)
        const plainDesc = JSON.stringify({ ...inverted, filters: undefined })
        // Wait on the GRAPH, not on the box (#680, the #671 recipe). A preview
        // composite gives the live filter 66 ms of REAL time and then renders
        // the clip unfiltered - the designed degrade - and a paused session
        // recomposites only on a new frame or seek, so after one miss nothing
        // retries. That budget is right for playback and wrong for this test,
        // which asserts that the graph's output reaches the frame, not how
        // fast this machine runs it. Measured: stall the main thread (the hop
        // the live request rides) 150 ms per poll and the old test accepted
        // the unfiltered (183,0,5) as its answer, 3 of 3, red in 1.6 s; with
        // this line, the same stall is green. Export already runs this way (#455).
        magerie.video.setLivePreviewBudgetMs(5000)
        try {
            // Inverted red (200,0,0) -> (55,255,255): red LOW, green+blue HIGH.
            const px = await sampleAt(desc, 0.5, "the INVERTED frame at t=0.5", isInverted)
            expect(classify(px)).toBe("inverted")

            // The APP path (user-reported): the session exists BEFORE the
            // filter goes in (plain descriptor), then the filters edit arrives via
            // setDescriptor - the Monitor's update-in-place route. The rebuilt
            // player item must engage the custom compositor + live service.
            const sid = magerie.video.createSession(plainDesc)
            expect(sid.length > 0).toBe(true)
            try {
                magerie.video.seek(sid, 0.5)
                const before = await waitForFrame(sid, "plain red before the filters edit", isUnfiltered)
                expect(classify(before)).toBe("unfiltered")
                expect(magerie.video.setDescriptor(sid, desc)).toBe(true)
                magerie.video.seek(sid, 0.6)
                const after = await waitForFrame(sid, "the INVERTED frame after setDescriptor", isInverted)
                expect(classify(after)).toBe("inverted")
            } finally {
                magerie.video.destroySession(sid)
            }
        } finally {
            magerie.video.setLivePreviewBudgetMs(null)
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })

    test("live filter survives EXPORT (no realtime budget: every frame filtered)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        mountTestHarness(<LiveFilterHarness />)
        await settle("harnessReady", () => harnessReady, { budgetMs: 10000 })
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-e2e-455")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-x-${Date.now()}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        const out = magerie.fs.join(dir, `live-export-${Date.now()}.mp4`)
        const desc = JSON.stringify(await invertedVideo(srcPath, "gExp"))
        try {
            let done = false
            let result = ""
            magerie.video.exportComposition(desc,
                JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out,
                () => {}, (p) => { result = p; done = true })
            // settle pumps the main loop so the export thread's live requests
            // reach the provider (drained via MainThreadQueue in App::Update on
            // Windows; GCD main queue on Mac).
            await settle("exportComposition to finish", () => done, { budgetMs: 30000 })
            expect(result).toBe(out)
            // Decode-back via thumbnail: RGBA readback, red at offset 0 (the
            // L1b channel lesson). Inverted red -> green+blue high, red low.
            const sample = async (tSec: number): Promise<[number, number] | null> => {
                let thumb: Parameters<Parameters<typeof magerie.video.thumbnail>[3]>[0] | undefined
                magerie.video.thumbnail(out, tSec, EW, (r) => { thumb = r })
                await settle("the thumbnail", () => thumb !== undefined)
                if (!thumb) return null
                const rb = magerie.gpu!.readbackTexture(thumb.textureId)
                magerie.gpu!.releaseTexture(thumb.textureId)
                if (!rb || rb.width !== EW) return null
                const i = (18 * rb.width + 20) * 4
                return [rb.data[i], rb.data[i + 1]]
            }
            for (const t of [0.12, 1.0, 1.85]) {
                const px = await sample(t)
                expect(px !== null).toBe(true)
                // Double H.264 round trip (encoded source -> filtered ->
                // re-encode) drifts the low channel; green is the sharp pin.
                expect(px![0] < 130).toBe(true)    // red LOW (inverted)
                expect(px![1] > 140).toBe(true)    // green HIGH
            }
        } finally {
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
            try { magerie.fs.delete(out) } catch { /* temp sweep */ }
        }
    })
})

const STRIP_FPS = 24
const STRIP_FRAMES = 47

/** One green frame, then red to the end; `delaySec` starts the picture that
 *  long after the file does. */
async function writeGreenThenRed(path: string, delaySec: number): Promise<void> {
    const gpu = magerie.gpu!
    const green = solidFrame(EW, EH, [0, 200, 0])
    const red = solidFrame(EW, EH, [200, 0, 0])
    await writeTestVideoFrames(path, { width: EW, height: EH, fps: STRIP_FPS, frames: STRIP_FRAMES },
        i => gpu.createTextureFromRGBA(i === 0 ? green : red, EW, EH))
    if (delaySec > 0) delayPictureStart(path, delaySec)
}

/** Proxy > (Gradient Map >) Video Exporter: the composition the Exporter writes. */
async function exporterComposition(srcPath: string, guid: string, mapped: boolean): Promise<string> {
    const info = await new Promise<Parameters<Parameters<typeof magerie.video.probe>[1]>[0]>(r => magerie.video.probe(srcPath, r))
    if (!info) throw new Error(`no probe of ${srcPath}`)
    const pipe = harnessPipe!
    const proxy = createGraphNode({ type: "videoProxy", id: "strip-proxy", x: 0, y: 200, params: { sourcePath: srcPath, sourceGuid: guid, ...info } })
    const map = createGraphNode({ type: "gradientMap", id: "strip-map", x: 300, y: 200 })
    const exporter = createGraphNode({ type: "videoExporter", id: "strip-out", x: 600, y: 200 })
    const wire = (from: string, fromPort: string, to: string, toPort: string) =>
        ({ id: `w-${from}-${to}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })
    pipe.setGraph(toExecutableNodes([...harnessNodes(), proxy, map, exporter]), mapped
        ? [wire("strip-proxy", "out-video", "strip-map", "in-image"), wire("strip-map", "out-image", "strip-out", "in-video")]
        : [wire("strip-proxy", "out-video", "strip-out", "in-video")])
    await pipe.execute()
    const out = pipe.engine!.getNodeOutput("strip-out", "out-video")
    if (!out || out.type !== "video") throw new Error(`the Exporter holds ${out?.type ?? "nothing"}, not a video`)
    expect(out.descriptor.filters?.length ?? 0).toBe(mapped ? 1 : 0)
    return JSON.stringify(out.descriptor)
}

/** Every frame of the exported file in order: G the clip's first frame, r a
 *  later one, X no picture. A mapped frame is grey, green's the brighter. */
async function readStrip(path: string, mapped: boolean): Promise<string> {
    const reader = magerie.video.createFrameReader(path, 0)
    if (!reader) throw new Error(`no reader for ${path}`)
    let strip = ""
    try {
        for (let i = 0; i < mp4FrameCount(path); i++) {
            let frame: Parameters<Parameters<typeof magerie.video.readFrameUpTo>[2]>[0] | undefined
            magerie.video.readFrameUpTo(reader, (i + 0.5) / STRIP_FPS, r => { frame = r })
            await settle(`frame ${i} of the export`, () => frame !== undefined)
            if (!frame) { strip += "?"; continue }
            const [r, g, b] = pixelOf(frame.textureId)
            magerie.gpu!.releaseTexture(frame.textureId)
            const grey = Math.max(r, g, b) - Math.min(r, g, b) < 24
            if (r + g + b < 60) strip += "X"
            else if (grey !== mapped) strip += "?"
            else strip += g > 100 ? "G" : "r"
        }
    } finally {
        magerie.video.closeFrameReader(reader)
    }
    return strip
}

describe("An export's first frame is the clip's first picture (#1514)", () => {
    // The late clip's picture starts 0.04 s in, just short of one frame: its
    // file is one frame longer, and the first picture covers the gap.
    const cases: Array<{ name: string; delay: number; mapped: boolean; strip: string; retime?: (d: VideoCompositionDesc) => void }> = [
        { name: "a clip", delay: 0, mapped: false, strip: "G" + "r".repeat(STRIP_FRAMES - 1) },
        { name: "a clip through a Gradient Map", delay: 0, mapped: true, strip: "G" + "r".repeat(STRIP_FRAMES - 1) },
        { name: "a clip whose picture starts late", delay: 0.04, mapped: false, strip: "GG" + "r".repeat(STRIP_FRAMES - 1) },
        { name: "a clip whose picture starts late, through a Gradient Map", delay: 0.04, mapped: true, strip: "GG" + "r".repeat(STRIP_FRAMES - 1) },
        {
            // One second at about double speed (its gap is half a frame), then
            // the same clip again at its own speed.
            name: "a late clip played faster, and again further along the track", delay: 0.04, mapped: false,
            strip: "G" + "r".repeat(23) + "GG" + "r".repeat(22),
            retime: d => {
                const clip = d.tracks[0].clips[0]
                d.duration = 2
                d.tracks[0].clips = [
                    { ...clip, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1.98 },
                    { ...clip, timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
                ]
            },
        },
    ]
    for (const c of cases) {
        test(c.name, async () => {
            if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
            mountTestHarness(<LiveFilterHarness />)
            await settle("harnessReady", () => harnessReady, { budgetMs: 10000 })
            const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-e2e-455")
            magerie.fs.mkdir(dir, true)
            const stamp = `${Date.now()}-${c.delay ? "late" : "whole"}-${c.mapped ? "mapped" : "plain"}${c.retime ? "-retimed" : ""}`
            const src = magerie.fs.join(dir, `strip-${stamp}.mp4`)
            const out = magerie.fs.join(dir, `strip-out-${stamp}.mp4`)
            try {
                await writeGreenThenRed(src, c.delay)
                const made = JSON.parse(await exporterComposition(src, `strip-${stamp}`, c.mapped)) as VideoCompositionDesc
                c.retime?.(made)
                const desc = JSON.stringify(made)
                let result: string | undefined
                magerie.video.exportComposition(desc,
                    JSON.stringify({ container: "mp4", codec: "h264", quality: "medium" }), out, () => {}, p => { result = p })
                await settle("exportComposition to finish", () => result !== undefined, { budgetMs: 30000 })
                expect(result).toBe(out)
                expect(await readStrip(out, c.mapped)).toBe(c.strip)
            } finally {
                try { magerie.fs.delete(src) } catch { /* temp sweep */ }
                try { magerie.fs.delete(out) } catch { /* temp sweep */ }
            }
        })
    }
})

// ── Interior time override (#455): the ClipClock reaches time-dependent
// interiors. Direct runFilterGraph calls with explicit overrides - no video
// session needed; the child run is the unit under test.

describe("Interior time override (#455): ClipClock drives filter interiors", () => {
    test("different override times produce different output; same time is deterministic; global clock untouched", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(<LiveFilterHarness />)
        await settle("harnessReady && harnessPipe !== null", () => harnessReady && harnessPipe !== null, { budgetMs: 10000 })
        const cgid = getChildGraphId(TIME_FILTER_ID)
        expect((cgid ?? "").length > 0).toBe(true)
        const engine = harnessPipe!.engine!
        engine.setTime(99)   // a distinctive global time the override must NOT disturb

        const readBytes = (texId: string): Uint8Array => {
            const rb = magerie.gpu!.readbackTexture(texId)
            expect(!!rb).toBe(true)
            return new Uint8Array(rb!.data)
        }
        const runAt = (t: number): Uint8Array => {
            const out = engine.runFilterGraph(cgid!, "", 64, 48, t)
            expect((out ?? "").length > 0).toBe(true)
            const bytes = readBytes(out!)
            magerie.gpu!.releaseTexture(out!)
            return bytes
        }
        const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

        const at0a = runAt(0)
        const at0b = runAt(0)
        const at2 = runAt(2)
        expect(equal(at0a, at0b)).toBe(true)     // deterministic at a fixed clip time
        expect(equal(at0a, at2)).toBe(false)     // time reaches the interior

        // Overridden runs carry PLAYBACK semantics (a paused time node
        // outputs its static param and would freeze the interior); a
        // no-override run on the paused engine keeps paused semantics -
        // the static param (0) - matching the t=0 playing output here.
        const global = engine.runFilterGraph(cgid!, "", 64, 48)
        expect((global ?? "").length > 0).toBe(true)
        const globalBytes = readBytes(global!)
        magerie.gpu!.releaseTexture(global!)
        expect(equal(globalBytes, at0a)).toBe(true)    // paused param 0 == playing t=0
        expect(equal(globalBytes, at2)).toBe(false)    // and NOT the override's t=2
    })
})

/** A filter Subgraph's interior on one frame, conformed to it as the video
 *  seam conforms a step's output. */
function interiorOnFrame(engine: NonNullable<UsePipelineResult["engine"]>, subId: string, input: string,
    w: number, h: number, owned: string[]): string {
    const cgid = getChildGraphId(subId)
    expect((cgid ?? "").length > 0).toBe(true)
    const out = engine.runFilterGraph(cgid!, input, w, h)
    if (out) owned.push(out)
    return conformToFrame(out ?? input, w, h, owned)
}

describe("Wrong-sized filter output conforms to the FRAME (#455, the squish class)", () => {
    test("a baked-dims interior composes centered + unstretched with transparent margins", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(<LiveFilterHarness />)
        await settle("harnessReady && harnessPipe !== null", () => harnessReady && harnessPipe !== null, { budgetMs: 10000 })
        const cgid = getChildGraphId(FIXED_NOISE_ID)
        expect((cgid ?? "").length > 0).toBe(true)
        const engine = harnessPipe!.engine!
        // 40x40 content into a 160x90 frame THROUGH THE VIDEO SEAM'S CONFORM
        // (runFilterChain conforms every step's output; raw engine calls keep
        // raw dims - image-layer filters own their size semantics): output
        // must be FRAME-sized (the compositor stretches any other size - the
        // user's squish), content centered, margins transparent.
        const owned: string[] = []
        const out = interiorOnFrame(engine, FIXED_NOISE_ID, "", 160, 90, owned)
        expect(out.length > 0).toBe(true)
        const rb = magerie.gpu.readbackTexture(out)
        for (const id of owned) magerie.gpu.releaseTexture(id)
        expect(!!rb && rb.width === 160 && rb.height === 90).toBe(true)
        const alphaAt = (x: number, y: number) => rb!.data[(y * rb!.width + x) * 4 + 3]
        expect(alphaAt(4, 45)).toBe(0)      // left margin transparent
        expect(alphaAt(155, 45)).toBe(0)    // right margin transparent
        expect(alphaAt(80, 45) > 0).toBe(true)   // centered content present
    })
})

describe("Filter interiors size to the FRAME (#455 follow-up)", () => {
    test("an AUTO-sized generator interior fills any frame dimension", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(<LiveFilterHarness />)
        await settle("harnessReady && harnessPipe !== null", () => harnessReady && harnessPipe !== null, { budgetMs: 10000 })
        const cgid = getChildGraphId(AUTO_NOISE_ID)
        expect((cgid ?? "").length > 0).toBe(true)
        const engine = harnessPipe!.engine!
        for (const [w, h] of [[64, 48], [128, 72]] as Array<[number, number]>) {
            const out = engine.runFilterGraph(cgid!, "", w, h)
            expect((out ?? "").length > 0).toBe(true)
            const rb = magerie.gpu.readbackTexture(out!)
            magerie.gpu.releaseTexture(out!)
            expect(!!rb).toBe(true)
            expect(rb!.width).toBe(w)      // fills the frame, not the document default
            expect(rb!.height).toBe(h)
        }
    })
})

// Noise aspect (#455 follow-up): square features on non-square frames
// The user's "stretched noise" report: normalized-uv sampling stretches
// features with the output aspect. New nodes default to aspect "square"
// (scaleY derived = scale * H/W); absent = legacy stretch so saved docs
// render byte-identically; explicit scaleY wins.

import { noiseNode } from "../src/nodes"
import type { ExecutionContext as NoiseCtx } from "../src/pipeline"

function noiseCtx(capture: (args: unknown[]) => void, w: number, h: number): NoiseCtx {
    return createMockContext({
        nodeId: "noise-aspect",
        outputSize: { width: w, height: h },
        getState: () => undefined,
        setState: () => {},
        gpu: {
            createNoiseTexture: (...args: unknown[]) => { capture(args); return "tex-1" },
        } as unknown as NoiseCtx["gpu"],
    })
}

describe("noise aspect (#455): square features on non-square outputs", () => {
    // createNoiseTexture(w, h, type, scale, seed, octaves, persistence,
    // offsetX, offsetY, SCALEY, voronoiMode) - scaleY is arg index 9,
    // pinned by core.ts (one call site shared with the script API).
    const scaleYOf = async (params: Record<string, unknown>, w = 160, h = 90): Promise<number> => {
        let captured: unknown[] | null = null
        await noiseNode.execute(params as never, noiseCtx((a) => { captured = a }, w, h))
        expect(captured !== null).toBe(true)
        return captured![9] as number
    }
    test("aspect square derives scaleY; absent = legacy; DIALED scaleY wins; baked scaleY==scale does not", async () => {
        expect(Math.abs(await scaleYOf({ type: "simplex", scale: 8, aspect: "square" }) - 8 * (90 / 160)) < 1e-6).toBe(true)
        expect(await scaleYOf({ type: "simplex", scale: 8 })).toBe(8)
        // The user-reported case: a pre-aspect node carries the default-
        // stamped scaleY == scale; choosing Square must still take effect.
        expect(Math.abs(await scaleYOf({ type: "simplex", scale: 8, aspect: "square", scaleY: 8 }) - 8 * (90 / 160)) < 1e-6).toBe(true)
        // Real dialed anisotropy always wins.
        expect(await scaleYOf({ type: "simplex", scale: 8, aspect: "square", scaleY: 12 })).toBe(12)
    })
})

// ── The user's EXACT interior (#455 round 6): in -> Blend(Multiply) <- Noise
// -> out, driven at 16:9, feature anisotropy MEASURED (not eyeballed).
// Metric: mean |horizontal gradient| / mean |vertical gradient| of the luma -
// ~1.0 for square features, ~H/W (0.56 at 16:9) when features stretch wide.

function userInteriorNode(id: string, noiseParams: Record<string, unknown>): Graph["nodes"][number] {
    return {
        id, type: "subgraph", x: 1500, y: 50,
        inputs: [{ id: "in", name: "In", type: "image" }],
        outputs: [{ id: "out", name: "Out", type: "image" }],
        params: {},
        subgraph: {
            nodes: [
                { id: "u-in", type: "image", label: "in", params: {}, exported: true },
                { id: "u-noise", type: "noise", label: "n", params: noiseParams },
                { id: "u-blend", type: "blend", label: "b", params: { mode: "multiply" } },
                { id: "u-out", type: "image", label: "out", params: {}, exported: true },
            ],
            connections: [
                { fromNodeId: "u-in", fromPortId: "out-image", toNodeId: "u-blend", toPortId: "in-a" },
                { fromNodeId: "u-noise", fromPortId: "out-image", toNodeId: "u-blend", toPortId: "in-b" },
                { fromNodeId: "u-blend", fromPortId: "out-image", toNodeId: "u-out", toPortId: "in-image" },
            ],
            layout: { "u-in": { x: 0, y: 0 }, "u-noise": { x: 0, y: 160 }, "u-blend": { x: 200, y: 60 }, "u-out": { x: 400, y: 60 } },
        } as SubgraphInternalGraph,
    } as unknown as Graph["nodes"][number]
}

function gradientRatio(data: Uint8Array, w: number, h: number): number {
    let gx = 0
    let gy = 0
    let n = 0
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = (y * w + x) * 4
            const l = data[i] + data[i + 1] + data[i + 2]
            const r = data[i + 4] + data[i + 5] + data[i + 6]
            const d = data[i + w * 4] + data[i + w * 4 + 1] + data[i + w * 4 + 2]
            gx += Math.abs(r - l)
            gy += Math.abs(d - l)
            n++
        }
    }
    return n > 0 && gy > 0 ? gx / gy : 1
}

let userHarnessReady = false
let userHarnessPipe: UsePipelineResult | null = null
function UserInteriorHarness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    const nodes = useMemo(() => [
        // Explicit "stretch": the harness default-fills interior params (so a
        // truly-absent aspect cannot be modeled here; production does not
        // default-fill - an absent key runs the stretch branch natively).
        userInteriorNode("user-legacy", { type: "simplex", scale: 8, scaleY: 8, aspect: "stretch" }),
        userInteriorNode("user-square", { type: "simplex", scale: 8, scaleY: 8, aspect: "square" }),   // stamped scaleY must not veto
    ], [])
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        installChildGraphSyncProvider()
        pipe.setGraph(toExecutableNodes(nodes), [])
        userHarnessPipe = pipe
        userHarnessReady = true
    }, [])
    return null
}

describe("User interior repro (#455 round 6): measured noise anisotropy at 16:9", () => {
    test("aspect-absent stretches features ~W/H; aspect-square is isotropic", async () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        mountTestHarness(<UserInteriorHarness />)
        await settle("userHarnessReady && userHarnessPipe !== null", () => userHarnessReady && userHarnessPipe !== null, { budgetMs: 10000 })
        const engine = userHarnessPipe!.engine!
        const W = 320
        const H = 180
        // A mid-gray input frame so Multiply shows the noise 1:1.
        const gray = new Uint8Array(W * H * 4)
        for (let i = 0; i < W * H; i++) { gray[i * 4] = 200; gray[i * 4 + 1] = 200; gray[i * 4 + 2] = 200; gray[i * 4 + 3] = 255 }
        const grayId = magerie.gpu.createTextureFromRGBA(gray, W, H)
        const ratioFor = (subId: string): number => {
            const owned: string[] = []
            const out = interiorOnFrame(engine, subId, grayId, W, H, owned)
            const rb = magerie.gpu!.readbackTexture(out)
            for (const id of owned) magerie.gpu!.releaseTexture(id)
            expect(!!rb && rb.width === W && rb.height === H).toBe(true)
            return gradientRatio(rb!.data, W, H)
        }
        try {
            const legacy = ratioFor("user-legacy")
            const square = ratioFor("user-square")
            console.log(`ANISO legacy=${legacy.toFixed(3)} square=${square.toFixed(3)} (1.0 = square features; ~${(H / W).toFixed(2)} = stretched wide)`)
            // Square: near-isotropic. Legacy: visibly anisotropic (features
            // wider than tall -> horizontal gradients weaker).
            expect(square > 0.85 && square < 1.18).toBe(true)
            expect(legacy < 0.75).toBe(true)
        } finally {
            magerie.gpu.releaseTexture(grayId)
        }
    })
})
