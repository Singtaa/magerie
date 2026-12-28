// Timelapse bake e2e (#458 Phase 1) — paint history -> H.264 -> descriptor.
//
// Pins the full chain: paint 2 strokes on a native session, register it in
// the paint-session registry, drive useTimelapseBake's Render handler against
// a real graph (Image -> Timelapse), and assert (a) the persisted bake params
// (frame count / fps / history hash), (b) the written mp4's EARLY frame is
// blank while its LATE frame carries the strokes (the timelapse actually
// replays history), and (c) the node's pure executor emits a valid
// single-clip descriptor over the baked asset — which is what Monitors /
// Exporters consume. Gated on video export capability + gpu (macOS today).

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, flushAll, advanceFrames, settle, missing, expectDialog } from "./framework"
import { useTimelapseBake, EMBED_TOO_LARGE } from "../src/app"
import { _setEmbedCeilingForTests } from "../src/app/testing"
import { planTimelapseFrames, timelapseSource, TIMELAPSE_FPS } from "../src/video"
import { createGraphNode } from "../src/node-graph"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses, hasPendingTimelapse, getPaintSession, isTimelapseResuming } from "../src/canvas"
import { parkRecordingsFromDocument, stagesLikeWrites } from "./test-helpers"
import type { ParkedRecordings } from "./test-helpers"
import { videoTimelapseNode } from "../src/nodes"
import type { NativeStrokeSession } from "../src/canvas"
import type { Graph } from "../src/node-graph/types"
import type { CanvasStrokeOpts } from "../src/magerie"

/** Deterministic per-time frame signatures via the forward-only frame
 *  reader. NOT `thumbnail`: on 30fps
 *  frame-export files the thumbnail seek resolves every requested time
 *  to the same frame (single-keyframe GOP; the writer file itself is
 *  correct — verified by per-frame md5), which makes thumbnails useless
 *  for asserting per-frame content. `times` must be ascending. */
// rSum/gSum: channel totals over the frame (bulk content presence). rMax/gMax:
// the single brightest pixel in each channel — the noise-robust discriminator
// for "is there a STROKE here". A blank frame is dominated by lossy-codec
// quantization noise: MANY faint pixels, so its rSum is a nonzero encoder-
// dependent floor (543 on the Windows Media Foundation H.264 vs <500 on
// AVFoundation — the #484 mismatch), but its per-pixel max stays ~2. A stroke
// paints at 255, so rMax separates content from noise by ~100x on either
// encoder. Prefer rMax for "blank vs painted"; sums for "how much is painted".
interface FrameSig { rSum: number; gSum: number; rMax: number; gMax: number }
async function frameSignatures(path: string, times: number[]): Promise<FrameSig[]> {
    const readerId = magerie.video.createFrameReader(path, 0)
    const out: FrameSig[] = []
    for (const t of times) {
        const res = await new Promise<{ textureId: string } | null>(
            r => magerie.video.readFrameUpTo(readerId, t, r))
        // Fail LOUDLY: a null frame silently satisfying a "blank frame"
        // lessThan-assertion would let a broken decode pass vacuously.
        if (!res) throw new Error(`frameSignatures: no frame at t=${t} for ${path}`)
        const rb = magerie.gpu!.readbackTexture(res.textureId)!
        let rSum = 0, gSum = 0, rMax = 0, gMax = 0
        for (let i = 0; i < rb.data.length; i += 4) {
            rSum += rb.data[i]; gSum += rb.data[i + 1]
            if (rb.data[i] > rMax) rMax = rb.data[i]
            if (rb.data[i + 1] > gMax) gMax = rb.data[i + 1]
        }
        magerie.gpu!.releaseTexture(res.textureId)
        out.push({ rSum, gSum, rMax, gMax })
    }
    magerie.video.closeFrameReader(readerId)
    return out
}

interface BakeApi {
    bake: (nodeId: string) => void
    persisted: React.MutableRefObject<Array<{ nodeId?: string; paramKey?: string; value?: unknown }>>
    capturedPaths: React.MutableRefObject<string[]>
    finalParams: () => Record<string, unknown>
    /** Push a param edit through the harness dispatch (updates graphRef,
     *  so the NEXT bake reads it) — the #554 pacing tests re-bake after
     *  changing maxGapSec. */
    setParam: (nodeId: string, paramKey: string, value: unknown) => void
}

function TimelapseHarness({ graph, onReady }: { graph: Graph; onReady: (api: BakeApi) => void }) {
    const graphRef = useRef<Graph>(graph)
    const persisted = useRef<Array<{ nodeId?: string; paramKey?: string; value?: unknown }>>([])
    const dispatchGraphActionRef = useRef((a: { nodeId?: string; paramKey?: string; value?: unknown }) => {
        persisted.current.push(a)
        if (a.paramKey) {
            graphRef.current = {
                ...graphRef.current,
                nodes: graphRef.current.nodes.map(n =>
                    n.id === a.nodeId ? { ...n, params: { ...(n.params as object), [a.paramKey!]: a.value } } : n),
            }
        }
    })
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse-e2e"), [])
    const capturedPaths = useRef<string[]>([])
    const seq = useRef(0)
    const docHandleRef = useRef(stagesLikeWrites({
        writeAsset: (id: string, _type: string, data: ArrayBuffer) => {
            magerie.fs.mkdir(captureDir, true)
            const p = magerie.fs.join(captureDir, `asset-${++seq.current}-${id}.mp4`)
            magerie.fs.writeFileBuffer(p, data)
            capturedPaths.current.push(p)
            return true
        },
    }))
    const { handleTimelapseBakeFromNode } = useTimelapseBake({
        graphRef: graphRef as never,
        dispatchGraphActionRef: dispatchGraphActionRef as never,
        docHandleRef: docHandleRef as never,
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        onReady({
            bake: handleTimelapseBakeFromNode,
            persisted,
            capturedPaths,
            finalParams: () => (graphRef.current.nodes.find(n => n.type === "videoTimelapse")?.params ?? {}) as Record<string, unknown>,
            setParam: (nodeId, paramKey, value) => dispatchGraphActionRef.current({ nodeId, paramKey, value }),
        })
    }, [])
    return null
}

const strokeOpts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
})

/** Paint one committed dab. */
function stroke(session: NativeStrokeSession, layer: string,
                color: { r: number; g: number; b: number; a: number }, x: number, y: number) {
    session.begin(layer, strokeOpts(color))
    session.dab(x, y, 6, 1, 0)
    session.commit()
}

function makeGraph(paramOverrides: Record<string, unknown> = {}): Graph {
    const img = createGraphNode({ type: "image", id: "img1", x: 0, y: 0 })
    const tl = createGraphNode({
        type: "videoTimelapse", id: "tl1", x: 400, y: 0,
        params: { targetDurationSec: 1, holdLastSec: 1, pacing: "fit", maxGapSec: 3, assetRef: "", sourceGuid: "", width: 0, height: 0, bakeDurationSec: 0, bakeFps: 0, bakeFrameCount: 0, bakePacing: "fit", bakeMaxGapSec: 0, bakeUpstreamId: "", bakeHistoryHash: "", lastBakeAt: 0, ...paramOverrides },
    })
    const fromPort = img.outputs.find(p => p.id.includes("out-image"))!
    const toPort = tl.inputs.find(p => p.id.includes("in-image"))!
    return {
        nodes: [img, tl],
        connections: [{ id: "c1", fromNodeId: "img1", fromPortId: fromPort.id, toNodeId: "tl1", toPortId: toPort.id }],
    }
}

describe("planTimelapseFrames (#458)", () => {
    test("frame count is EXACTLY duration * fps — the picked length is the video length", () => {
        expect(planTimelapseFrames(2, 3, 0).length).toBe(3 * TIMELAPSE_FPS)
        expect(planTimelapseFrames(500, 3, 2).length).toBe(3 * TIMELAPSE_FPS)
    })
    test("ramps from blank (0) to the final state, held at the end", () => {
        const out = planTimelapseFrames(10, 1, 0.5)
        expect(out[0]).toBe(0)
        expect(out[out.length - 1]).toBe(10)
        // Hold capped at 25% of 30 frames = 7; the last 7 frames repeat.
        expect(out.slice(-7).every(v => v === 10)).toBe(true)
        // Monotonic non-decreasing ramp.
        for (let i = 1; i < out.length; i++) expect(out[i] >= out[i - 1]).toBe(true)
    })
    test("oversized histories sample states; sparse histories hold states", () => {
        const dense = planTimelapseFrames(9999, 1, 0)   // 30 frames over 10000 states
        expect(dense.length).toBe(TIMELAPSE_FPS)
        expect(new Set(dense).size).toBe(TIMELAPSE_FPS)
        const sparse = planTimelapseFrames(2, 1, 0)     // 30 frames over 3 states
        expect(sparse.length).toBe(TIMELAPSE_FPS)
        expect(new Set(sparse).size).toBe(3)
    })
})

describe("timelapseSource: what a bake reads (#845)", () => {
    const counts = { recFrames: 0, recBytes: 0, recStale: false, historySize: 4, historyCursor: 3, historyTopSerial: 7 }
    test("without a recording the undo history plays up to the cursor, not the redo side", () => {
        expect(timelapseSource(counts)).toEqual({ useRecording: false, bridge: false, lastState: 3, key: "4:3:7" })
    })
    test("undo one, paint one: same counts, a new top entry, a new key", () => {
        expect(timelapseSource({ ...counts, historyTopSerial: 8 }).key).not.toBe(timelapseSource(counts).key)
    })
    test("a recording plays its frames; a stale one bridges to the canvas and keys on the history too", () => {
        expect(timelapseSource({ ...counts, recFrames: 5, recBytes: 900 })).toEqual({ useRecording: true, bridge: false, lastState: 4, key: "rec:5:900" })
        expect(timelapseSource({ ...counts, recFrames: 5, recBytes: 900, recStale: true })).toEqual({ useRecording: true, bridge: true, lastState: 5, key: "rec:5:900:+4:3:7" })
    })
})

describe("Timelapse bake e2e (#458 Phase 1)", () => {
    test("paint 2 strokes -> Render -> mp4 replays history -> executor emits descriptor", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        expect(api).not.toBe(null)

        // Session created AFTER the mount: mountTestHarness's world reset
        // releases native canvases from the previous mount, so a
        // pre-mount session would be dead by bake time. Clear parked
        // recording bytes too: earlier harness tests unmount-park under
        // the same "img1" id and registerPaintSession would apply them.
        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)
        if (!session) throw new Error("createNativeStrokeSession failed")
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        expect(session.historySize()).toBe(2)
        registerPaintSession("img1", session)

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        // Persisted plan (exact duration): target 1s at the fixed 30fps
        // clock -> exactly 30 frames = 1.0s; the 1s hold is carved out of
        // the total (capped at 25% = 7 frames), not added on top.
        const params = api!.finalParams()
        expect(params.assetRef as string).not.toBe("")
        expect(params.bakeFps).toBe(TIMELAPSE_FPS)
        expect(params.bakeFrameCount).toBe(TIMELAPSE_FPS)
        expect(params.bakeDurationSec).toBe(1)
        // size:cursor:top entry's serial (#845).
        expect(String(params.bakeHistoryHash).startsWith("2:2:")).toBe(true)
        expect(params.bakeUpstreamId).toBe("img1")
        expect(api!.capturedPaths.current.length).toBe(1)

        // The mp4 REPLAYS history: the early frame is blank, the late frame
        // carries both strokes.
        const path = api!.capturedPaths.current[0]
        const [early, late] = await frameSignatures(path, [0.02, 0.95])
        // Blank start: assert on the brightest pixel, not the channel sum. A
        // blank frame's sum is a nonzero, encoder-dependent quantization-noise
        // floor (#484); its per-pixel max stays near zero while a stroke pixel
        // is ~255. 32 clears the noise (~2) with 8x headroom and sits ~8x below
        // a real stroke — robust on both the AVFoundation and Media Foundation
        // H.264 encoders.
        expect(early.rMax).toBeLessThan(32)           // blank canvas start (no stroke pixel)
        expect(early.gMax).toBeLessThan(32)
        expect(late.rSum).toBeGreaterThan(4000)       // red stroke present
        expect(late.gSum).toBeGreaterThan(4000)       // green stroke present

        // The pure executor serves a valid single-clip descriptor over the
        // baked asset (what Monitor/Exporter consume).
        const read = magerie.fs.readFileBuffer(path)
        expect(read.ok).toBe(true)
        const bytes = read.ok ? read.value : null
        const out = await videoTimelapseNode.execute(
            params as never,
            { readAsset: () => bytes } as never,
        )
        expect(out.length).toBe(1)
        const video = out[0].output as { type: string; descriptor?: { duration: number; fps: number; tracks: Array<{ clips: unknown[] }> } }
        expect(video.type).toBe("video")
        expect(video.descriptor!.duration).toBe(1)
        expect(video.descriptor!.fps).toBe(TIMELAPSE_FPS)
        expect(video.descriptor!.tracks.length).toBe(1)
        expect(video.descriptor!.tracks[0].clips.length).toBe(1)

        // The bake never moved the source cursor (read-only walk).
        expect(session.historyCursor()).toBe(2)

        unregisterPaintSession("img1")
        session.release()
    })

    test("a 64x36 canvas renders 86x48, scaled with its shape kept, not padded with black (#1060 item 15)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 36)
        if (!session) throw new Error("createNativeStrokeSession failed")
        const layer = session.addLayer()
        // On the bottom edge: scaled, its centre lands at (43, 44), a row a
        // pad would leave black.
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 32, 33)
        registerPaintSession("img1", session)

        api!.bake("tl1")
        await settle("the bake persisted", () => api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        const params = api!.finalParams()
        expect(params.width).toBe(86)
        expect(params.height).toBe(48)

        const readerId = magerie.video.createFrameReader(api!.capturedPaths.current[0], 0)
        const res = await new Promise<{ textureId: string } | null>(r => magerie.video.readFrameUpTo(readerId, 0.95, r))
        magerie.video.closeFrameReader(readerId)
        if (!res) throw new Error("no last frame")
        const rb = magerie.gpu!.readbackTexture(res.textureId)!
        magerie.gpu!.releaseTexture(res.textureId)
        expect({ width: rb.width, height: rb.height }).toEqual({ width: 86, height: 48 })
        const at = (44 * rb.width + 43) * 4
        expect(rb.data[at], "the stroke, scaled with the canvas").toBeGreaterThan(150)

        unregisterPaintSession("img1")
        session.release()
    })

    test("recording log preferred over the undo stack; undo replays as-drawn (#461)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        session.startTimelapseRecording()
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        session.undo()   // as-drawn: the undo is part of the movie
        expect(session.timelapseFrameCount()).toBe(4)   // Base, S1, S2, Undo
        registerPaintSession("img1", session)
        const texturesBefore = magerie.gpu.getTextureCount()

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        // A live session's replay scratch (a full-canvas texture) goes with
        // the bake (#845), not with the session.
        expect(magerie.gpu.getTextureCount()).toBe(texturesBefore)

        // The bake read the RECORDING (full session incl. the undo), not
        // the undo stack: hash carries the rec: prefix and the frame plan
        // spans all 4 recorded states.
        const params = api!.finalParams()
        expect(String(params.bakeHistoryHash).startsWith("rec:4:")).toBe(true)
        expect(params.bakeFrameCount).toBe(TIMELAPSE_FPS)
        expect(params.bakeDurationSec).toBe(1)

        // As-drawn replay: mid-video the green stroke exists; the END state
        // has it UNDONE — the movie visibly rewinds it, red stays.
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const [mid, late] = await frameSignatures(path, [0.5, 0.95])
        expect(mid.gSum).toBeGreaterThan(4000)        // green present mid-video
        expect(mid.rSum).toBeGreaterThan(4000)
        expect(late.gSum).toBeLessThan(mid.gSum / 4)  // green undone at the end
        expect(late.rSum).toBeGreaterThan(4000)       // red survives

        unregisterPaintSession("img1")
        session.release()
    })

    test("a paused (stale) recording still bakes whole and ends on the canvas (#766 P2-1)", async () => {
        // Recording was switched off by accident and a stroke made: the log
        // is stale. The bake used to drop the whole recording and fall back
        // to the undo stack, so the video started mid-drawing; it now plays
        // the recording and ends with a jump-cut to the current canvas.
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        session.startTimelapseRecording()
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        // The undo stack no longer reaches the start (a disconnect bake or a
        // purge does this), so it cannot stand in for the recording.
        session.clearHistory()
        session.stopTimelapseRecording()
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        expect(session.timelapseIsStale()).toBe(true)
        registerPaintSession("img1", session)

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        const params = api!.finalParams()
        expect(String(params.bakeHistoryHash).startsWith("rec:")).toBe(true)
        // Starts from the blank Base (not mid-drawing) and ends on the
        // canvas, including the stroke made while recording was off.
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const [early, late] = await frameSignatures(path, [0.02, 0.95])
        expect(early.rMax).toBeLessThan(32)
        expect(early.gMax).toBeLessThan(32)
        expect(late.rSum).toBeGreaterThan(4000)
        expect(late.gSum).toBeGreaterThan(4000)
        // The bake left the log alone: still stale, nothing appended.
        expect(session.timelapseIsStale()).toBe(true)

        unregisterPaintSession("img1")
        session.release()
    })

    test("a held state is read back once; the file still lasts the plan, state by state (#766 P2-2)", async () => {
        // A long Fit timelapse is mostly repeats (4 h = 432k frames over ~2k
        // states); each output frame used to be a synchronous readback.
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 2 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        registerPaintSession("img1", session)

        // The plan: 60 frames over 3 states (blank, red, red + green).
        const plan = planTimelapseFrames(2, 2, 1)
        const runs: Array<{ state: number; start: number; frames: number }> = []
        plan.forEach((state, i) => {
            const last = runs[runs.length - 1]
            if (last && last.state === state) last.frames++
            else runs.push({ state, start: i, frames: 1 })
        })
        expect(runs.map(r => r.state)).toEqual([0, 1, 2])

        const video = magerie.video as { appendFrameExport: typeof magerie.video.appendFrameExport }
        const original = video.appendFrameExport
        const appends: number[] = []
        video.appendFrameExport = (exportId, textureId, frames) => {
            appends.push(frames ?? 1)
            return original.call(magerie.video, exportId, textureId, frames)
        }
        try {
            api!.bake("tl1")
            await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
                api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        } finally {
            video.appendFrameExport = original
        }

        // One append (one readback) per distinct state, covering its run.
        expect(appends).toEqual(runs.map(r => r.frames))
        expect(api!.finalParams().bakeFrameCount).toBe(60)

        // The file lasts the plan, and each state shows across its own run.
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const info = await new Promise<{ duration: number } | null>(r => magerie.video.probe(path, r))
        expect(info).not.toBe(null)
        expect(Math.abs(info!.duration - 2)).toBeLessThan(1 / 30 + 1e-3)
        const mid = (r: { start: number; frames: number }) => (r.start + r.frames / 2) / 30
        const sigs = await frameSignatures(path, runs.map(mid))
        expect(sigs[0].rMax).toBeLessThan(32)       // blank
        expect(sigs[0].gMax).toBeLessThan(32)
        expect(sigs[1].rSum).toBeGreaterThan(4000)  // red only
        expect(sigs[1].gMax).toBeLessThan(32)
        expect(sigs[2].rSum).toBeGreaterThan(4000)  // red + green, held to the end
        expect(sigs[2].gSum).toBeGreaterThan(4000)

        // The bake is variable-rate (one sample per state)...
        const bakeFps = await new Promise<number>(r => magerie.video.probe(path, i => r(i?.fps ?? -1)))
        expect(bakeFps).toBeLessThan(10)
        // ...and the Exporter, the only way the file reaches a person, turns it
        // back into a constant 30 fps of the same length.
        const read = magerie.fs.readFileBuffer(path)
        const params = api!.finalParams()
        const out = await videoTimelapseNode.execute(params as never, { readAsset: () => (read.ok ? read.value : null) } as never)
        const desc = (out[0].output as { descriptor: unknown }).descriptor
        const exportPath = magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse-e2e", `exported-${Date.now()}.mp4`)
        const written = await new Promise<string>(r => magerie.video.exportComposition(
            JSON.stringify(desc), JSON.stringify({ container: "mp4", codec: "h264", quality: "medium", bitrateKbps: 0 }),
            exportPath, () => {}, (w: string) => r(w)))
        expect(written).toBe(exportPath)
        const exported = await new Promise<{ duration: number; fps: number } | null>(r => magerie.video.probe(exportPath, r))
        expect(exported).not.toBe(null)
        expect(Math.abs(exported!.fps - 30)).toBeLessThan(0.01)
        expect(Math.abs(exported!.duration - 2)).toBeLessThan(1 / 30 + 1e-3)

        unregisterPaintSession("img1")
        session.release()
    })

    test("the undo-history bake walks the history once and leaves both stacks as they were (#766 P2-3)", async () => {
        // renderHistoryFrame per state replayed ~depth^2 / 2 entries per
        // bake (2048^2, depth 300: a minute). The bake now reads the states
        // through one history walk; renderHistoryFrame is only its fallback.
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 2 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        stroke(session, layer, { r: 0, g: 0, b: 1, a: 1 }, 16, 48)
        stroke(session, layer, { r: 1, g: 1, b: 0, a: 1 }, 48, 16)
        expect(session.undo()).toBe(true)   // a redo entry too: states 0..4, cursor 3
        registerPaintSession("img1", session)
        const handle = magerie.canvas!.get(session.canvasId)!
        const readComposite = () => magerie.gpu!.readbackTexture(session.compositeTextureId)!.data.slice()
        const before = {
            size: session.historySize(),
            cursor: session.historyCursor(),
            fingerprint: handle.historyFingerprintForTests(),
            composite: readComposite(),
        }

        // Count which path served each state.
        let walked = 0
        let fallbacks = 0
        const walkFrame = session.historyWalkFrame.bind(session)
        const renderFrame = session.renderHistoryFrame.bind(session)
        session.historyWalkFrame = (t: number) => {
            const tex = walkFrame(t)
            if (tex) walked++
            return tex
        }
        session.renderHistoryFrame = (t: number) => {
            fallbacks++
            return renderFrame(t)
        }
        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        expect(api!.finalParams().bakeHistoryHash).not.toBe("")

        // The walk served every state up to the cursor (#845: an undone
        // stroke is not in the piece): the first frame plus one per run.
        const plan = planTimelapseFrames(3, 2, 1)
        const distinct = plan.filter((s, i) => i === 0 || s !== plan[i - 1]).length
        expect(distinct).toBe(4)
        expect(walked).toBe(distinct + 1)
        expect(fallbacks).toBe(0)
        // End ran: no walk is left open.
        expect(handle.historyWalkFrame(0)).toBe("")

        // Read-only: both stacks (every entry's pixels), the cursor and the
        // canvas are exactly as they were.
        expect(session.historySize()).toBe(before.size)
        expect(session.historyCursor()).toBe(before.cursor)
        expect(handle.historyFingerprintForTests()).toBe(before.fingerprint)
        const after = readComposite()
        expect(after.length).toBe(before.composite.length)
        let diff = 0
        for (let i = 0; i < after.length; i++) if (after[i] !== before.composite[i]) diff++
        expect(diff).toBe(0)

        // The video replays the history: blank first, and it ends on the
        // canvas (the three strokes before the cursor), not on the undone
        // yellow: a dab like the red and the green, it would double the last
        // frame's sums (2.0). H.264's chroma spread lifts them about 1.2.
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const [early, late] = await frameSignatures(path, [0.02, 1.95])
        expect(early.rMax).toBeLessThan(32)
        expect(early.gMax).toBeLessThan(32)
        expect(late.rSum).toBeGreaterThan(4000)
        expect(late.gSum).toBeGreaterThan(4000)
        let canvasR = 0
        let canvasG = 0
        for (let i = 0; i < before.composite.length; i += 4) { canvasR += before.composite[i]; canvasG += before.composite[i + 1] }
        expect(late.rSum / canvasR).toBeLessThan(1.5)
        expect(late.gSum / canvasG).toBeLessThan(1.5)

        unregisterPaintSession("img1")
        session.release()
    })

    test("an undo then a new stroke makes the bake stale (#845): the key names the entries, not just the counts", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        // Temp files already there (earlier tests, earlier runs) are not this test's.
        const tempDir = magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse")
        const tempNow = () => {
            const r = magerie.fs.readDir(tempDir)
            return r.ok ? r.value.map(e => e.name).filter(n => n.endsWith(".mp4")) : []
        }
        const tempBefore = new Set(tempNow())
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 1 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        registerPaintSession("img1", session)
        const bakes = () => api!.persisted.current.filter(a => a.paramKey === "lastBakeAt").length
        api!.bake("tl1")
        await settle("the first bake", () => bakes() === 1, { budgetMs: 10000 })
        const first = api!.finalParams().bakeHistoryHash

        // Same counts as before (size 2, cursor 2), different picture.
        expect(session.undo()).toBe(true)
        stroke(session, layer, { r: 0, g: 0, b: 1, a: 1 }, 16, 48)
        expect([session.historySize(), session.historyCursor()]).toEqual([2, 2])
        api!.bake("tl1")
        await settle("the second bake", () => bakes() === 2, { budgetMs: 10000 })
        expect(api!.finalParams().bakeHistoryHash).not.toBe(first)

        // Both videos are in the document (liveness), and neither bake left
        // its temp file behind (#845): the embed copies it.
        expect(api!.capturedPaths.current.length).toBe(2)
        expect(tempNow().filter(n => !tempBefore.has(n))).toEqual([])

        unregisterPaintSession("img1")
        session.release()
    })

    test("a canvas resized part-way bakes at the size it ends at (#845): the finished piece is not cropped", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 1 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        // Twice as wide, one undoable resize entry, then paint on the new part.
        const handle = magerie.canvas!.get(session.canvasId)!
        const wider = magerie.gpu!.resizeTexture(handle.layerTextureId(layer), 128, 64)
        expect(handle.resizeCanvas(128, 64, [layer, wider])).toBe(true)
        magerie.gpu!.releaseTexture(wider)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 112, 48)
        registerPaintSession("img1", session)
        api!.bake("tl1")
        await settle("the bake", () => api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        const p = api!.finalParams()
        expect([p.width, p.height]).toEqual([128, 64])

        unregisterPaintSession("img1")
        session.release()
    })

    test("the Exporter reads a state held over 1 s without a seek per frame (#766 P2-2)", async () => {
        // A Fit timelapse holds each state for seconds. The Windows clip
        // decoder repositioned its reader whenever the time ran 1 s past the
        // frame on screen, so every frame of a long hold (and every frame
        // after the last one) was a seek and a decode from the keyframe:
        // 26 ms a frame at 1080p, hours on a 4 h export.
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        if (magerie.video._clipDecodeSeeksForTests() < 0) return skip(missing("clip-decode-seeks"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 6 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        registerPaintSession("img1", session)

        // 180 frames over 3 states: every hold lasts over a second.
        const plan = planTimelapseFrames(2, 6, 1)
        const holds: number[] = []
        plan.forEach((state, i) => { if (i === 0 || plan[i - 1] !== state) holds.push(0); holds[holds.length - 1]++ })
        expect(holds.length).toBe(3)
        for (const h of holds) expect(h).toBeGreaterThan(30)

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () => api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const read = magerie.fs.readFileBuffer(path)
        const out = await videoTimelapseNode.execute(api!.finalParams() as never, { readAsset: () => (read.ok ? read.value : null) } as never)
        const desc = (out[0].output as { descriptor: unknown }).descriptor
        const exportPath = magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse-e2e", `exported-held-${Date.now()}.mp4`)

        const before = magerie.video._clipDecodeSeeksForTests()
        const written = await new Promise<string>(r => magerie.video.exportComposition(
            JSON.stringify(desc), JSON.stringify({ container: "mp4", codec: "h264", quality: "medium", bitrateKbps: 0 }),
            exportPath, () => {}, (w: string) => r(w)))
        const seeks = magerie.video._clipDecodeSeeksForTests() - before
        expect(written).toBe(exportPath)
        const exported = await new Promise<{ duration: number } | null>(r => magerie.video.probe(exportPath, r))
        expect(Math.abs(exported!.duration - 6)).toBeLessThan(1 / 30 + 1e-3)
        // The first frame opens the reader; reading on through the states
        // needs no other seek.
        expect(seeks).toBeGreaterThan(0)
        expect(seeks).toBeLessThan(3)

        unregisterPaintSession("img1")
        session.release()
    })

    test("unconnected / empty-history Renders fail softly without writing", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        // No session registered for img1 -> "No Paint History" path.
        unregisterPaintSession("img1")   // defensive: a failed prior test must not leak its session
        clearPendingTimelapses()         // parked bytes would now feed the bake's fallback
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        expectDialog({ kind: "alert", title: "No Paint History" })
        api!.bake("tl1")
        await new Promise(r => setTimeout(r, 50))
        flushAll()
        expect(api!.persisted.current.length).toBe(0)
        expect(api!.capturedPaths.current.length).toBe(0)
    })

    test("no live session: bake replays the PARKED recording (doc-reopen path)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        // Author a recording in a donor session, serialize, and PARK it —
        // exactly what restoreTimelapseRecordings does on doc open. NO
        // session is registered for img1: sessions are lazy, and before
        // the fallback the bake alerted "No Paint History" here even
        // though the recording was intact (field report 2026-08-05).
        clearPendingTimelapses()
        unregisterPaintSession("img1")
        const donor = createNativeStrokeSession(64, 64)!
        donor.startTimelapseRecording()
        const layer = donor.addLayer()
        stroke(donor, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(donor, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        const bytes = donor.serializeTimelapse()!
        donor.release()
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        // Parked as a document open parks it.
        const parked = parkRecordingsFromDocument({ img1: buf })

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        // The bake read the parked recording: Base + 2 strokes = 3 states.
        const params = api!.finalParams()
        expect(String(params.bakeHistoryHash).startsWith("rec:3:")).toBe(true)
        expect(params.bakeFrameCount).toBe(TIMELAPSE_FPS)

        // The mp4 replays the parked log: blank start, both strokes late.
        const path = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const [early, late] = await frameSignatures(path, [0.02, 0.95])
        expect(early.rMax).toBeLessThan(32)
        expect(early.gMax).toBeLessThan(32)
        expect(late.rSum).toBeGreaterThan(4000)
        expect(late.gSum).toBeGreaterThan(4000)

        // Read-only contract: the bytes are STILL parked (the next real
        // session must resume this exact log) and no session appeared as
        // a side effect (the throwaway replay host is never registered).
        expect(hasPendingTimelapse("img1")).toBe(true)
        expect(getPaintSession("img1")).toBeUndefined()
        clearPendingTimelapses()
        parked.dispose()
    })

    // A document on a network share: every asset read waits
    // READ_DELAY_MS first, on the main thread and a worker alike. The Render
    // returns before one read could, and still replays all of the recording.
    const READ_DELAY_MS = 200
    const RENDER_BUDGET_MS = 150

    /** Mount the harness and park a 2-stroke recording for img1 (Base + 2
     *  strokes) in a document on the slow store. */
    function parkedOnSlowStore(): { api: () => BakeApi; parked: ParkedRecordings } {
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        clearPendingTimelapses()
        unregisterPaintSession("img1")
        const donor = createNativeStrokeSession(64, 64)!
        donor.startTimelapseRecording()
        const layer = donor.addLayer()
        stroke(donor, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        stroke(donor, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        const bytes = donor.serializeTimelapse()!
        donor.release()
        const parked = parkRecordingsFromDocument({ img1: bytes })
        magerie.blobstore!.setReadDelayForTests(READ_DELAY_MS)
        const t0 = Date.now()
        expect(parked.handle.readAsset("timelapse-img1") !== null).toBe(true)
        expect(Date.now() - t0).toBeGreaterThanOrEqual(READ_DELAY_MS - 5)
        return { api: () => api!, parked }
    }

    test("no live session on a slow store: the Render returns at once, and replays all of the parked recording", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const { api, parked } = parkedOnSlowStore()
        const t0 = Date.now()
        magerie.blobstore!.countThreadIoForTests(true)
        api().bake("tl1")
        expect(Date.now() - t0).toBeLessThan(RENDER_BUDGET_MS)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Not one statement on the main thread, cached or not.
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        try {
            await settle("lastBakeAt", () => api().persisted.current.some(a => a.paramKey === "lastBakeAt"))
        } finally {
            magerie.blobstore!.setReadDelayForTests(null)
        }
        expect(String(api().finalParams().bakeHistoryHash).startsWith("rec:3:")).toBe(true)
        // Still parked, and no session appeared.
        expect(hasPendingTimelapse("img1")).toBe(true)
        expect(getPaintSession("img1")).toBeUndefined()
        clearPendingTimelapses()
        parked.dispose()
    })

    test("a live session whose recording is still on its way: the Render returns at once, and replays all of it", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const { api, parked } = parkedOnSlowStore()
        const session = createNativeStrokeSession(64, 64)!
        registerPaintSession("img1", session)
        session.startTimelapseRecording()
        // Liveness: it is on its way.
        expect(isTimelapseResuming("img1")).toBe(true)
        const t0 = Date.now()
        magerie.blobstore!.countThreadIoForTests(true)
        api().bake("tl1")
        expect(Date.now() - t0).toBeLessThan(RENDER_BUDGET_MS)
        const io = magerie.blobstore!.countedIoForTests()
        magerie.blobstore!.countThreadIoForTests(false)
        // Not one statement on the main thread, cached or not.
        expect(io).toEqual({ statements: 0, readBytes: 0, largestRead: 0, writeBytes: 0, commits: 0, written: 0 })
        try {
            await settle("lastBakeAt", () => api().persisted.current.some(a => a.paramKey === "lastBakeAt"))
        } finally {
            magerie.blobstore!.setReadDelayForTests(null)
        }
        expect(String(api().finalParams().bakeHistoryHash).startsWith("rec:3:")).toBe(true)
        // It landed in the session, which now holds all of it.
        expect(isTimelapseResuming("img1")).toBe(false)
        expect(hasPendingTimelapse("img1")).toBe(false)
        expect(session.timelapseFrameCount()).toBe(3)
        unregisterPaintSession("img1")
        session.release()
        clearPendingTimelapses()
        parked.dispose()
    })

    test("As drawn: real timing drives the bake; a bigger pause trim shortens it (#554 B)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ pacing: "asDrawn", maxGapSec: 3 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)

        clearPendingTimelapses()
        const session = createNativeStrokeSession(64, 64)!
        session.startTimelapseRecording()
        const layer = session.addLayer()
        stroke(session, layer, { r: 1, g: 0, b: 0, a: 1 }, 16, 16)
        // A REAL pause between the strokes (the timestamps are the native
        // steady clock; a synchronous spin is the only sleep-free way to
        // move it). 600ms >> a frame, << the 3s trim: it survives bake 1
        // untrimmed and collapses to ~100ms in bake 2.
        const t0 = Date.now()
        while (Date.now() - t0 < 600) { /* spin */ }
        stroke(session, layer, { r: 0, g: 1, b: 0, a: 1 }, 48, 48)
        registerPaintSession("img1", session)

        api!.bake("tl1")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        // Effective pacing mirrors persist; duration is DERIVED: >= the
        // 0.6s recorded span + the 1s additive hold, with slack for slow
        // CI (the span only grows) but far under the fit test's picked 1s.
        const params1 = api!.finalParams()
        expect(params1.bakePacing).toBe("asDrawn")
        expect(params1.bakeMaxGapSec).toBe(3)
        const duration1 = params1.bakeDurationSec as number
        expect(duration1).toBeGreaterThan(1.5)
        expect(duration1).toBeLessThan(4)
        expect(params1.bakeFrameCount).toBe(Math.round(duration1 * TIMELAPSE_FPS))

        // The pause is IN the video: mid-gap has red but no green; the end
        // (inside the additive hold) has both.
        const path1 = api!.capturedPaths.current[api!.capturedPaths.current.length - 1]
        const [mid, late] = await frameSignatures(path1, [0.3, duration1 - 0.05])
        expect(mid.rMax).toBeGreaterThan(100)         // first stroke landed
        expect(mid.gMax).toBeLessThan(32)             // still inside the pause
        expect(late.rSum).toBeGreaterThan(4000)
        expect(late.gSum).toBeGreaterThan(4000)

        // Re-bake with an aggressive trim: the 600ms pause collapses to
        // the 0.1s floor, so the video gets meaningfully shorter.
        api!.setParam("tl1", "maxGapSec", 0.1)
        const bakesBefore = api!.capturedPaths.current.length
        api!.bake("tl1")
        await settle("the rebake at maxGapSec 0.1", () =>
            api!.capturedPaths.current.length > bakesBefore
            && api!.finalParams().bakeMaxGapSec === 0.1, { budgetMs: 10000 })
        const duration2 = api!.finalParams().bakeDurationSec as number
        expect(duration2).toBeLessThan(duration1 - 0.2)
        expect(duration2).toBeLessThan(1.5)

        unregisterPaintSession("img1")
        session.release()
    })
})

describe("a bake stops the moment its video passes the embed ceiling (#766 P2-13)", () => {
    const SIZE = 768
    const partsDir = () => magerie.fs.join(magerie.fs.tempDir, "magerie-timelapse")
    const leftoverParts = (): string[] => {
        const list = magerie.fs.readDir(partsDir())
        return list.ok ? list.value.map(e => e.name).filter(n => n.includes(".part")) : []
    }

    /** One busy stroke (heavy to encode), then many one-dab strokes (cheap):
     *  the video's bytes come early. */
    function paintFrontLoaded(session: NativeStrokeSession): void {
        const layer = session.addLayer()
        let seed = 12345
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
        session.begin(layer, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        for (let i = 0; i < 1500; i++) session.dab(rnd() * SIZE, rnd() * SIZE, 4 + rnd() * 10, 1, 0)
        session.commit()
        for (let i = 0; i < 40; i++) stroke(session, layer, { r: rnd(), g: rnd(), b: rnd(), a: 1 }, 20 + i * 15, 300)
    }

    interface Outcome { ok: boolean; size: number; error: string; appendBytes: number[]; total: number; current: number }

    /** `report`: what frameExportBytes says during the bake, in place of the writer's real size. */
    async function bake(ceiling: number | null, report?: () => number): Promise<Outcome> {
        let api: BakeApi | null = null
        mountTestHarness(<TimelapseHarness graph={makeGraph({ targetDurationSec: 2 })} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        clearPendingTimelapses()
        unregisterPaintSession("img1")
        const session = createNativeStrokeSession(SIZE, SIZE)!
        paintFrontLoaded(session)
        registerPaintSession("img1", session)
        // What the file holds after each append: the reading the bake's own
        // ceiling check takes (once per append), recorded as it reads. Not a
        // second read of our own: a writer flushes on its own queue, so the
        // file can grow between two reads, and ours could show exactly the
        // ceiling while the check a moment later sees the next chunk past it.
        const appendBytes: number[] = []
        const video = magerie.video as unknown as {
            appendFrameExport: typeof magerie.video.appendFrameExport
            frameExportBytes: typeof magerie.video.frameExportBytes
        }
        const orig = video.appendFrameExport
        const origBytes = video.frameExportBytes
        let appends = 0
        video.frameExportBytes = (id) => {
            const b = report ? report() : origBytes.call(video, id)
            appendBytes.push(b)
            return b
        }
        video.appendFrameExport = (id, tex, frames) => {
            appends++
            return orig(id, tex, frames)
        }
        _setEmbedCeilingForTests(ceiling)
        const before = new Set(magerie.progress.getSnapshot().map(e => e.id))
        try {
            api!.bake("tl1")
            await settle("lastBakeAt, or a failed bake", () =>
                api!.persisted.current.some(a => a.paramKey === "lastBakeAt")
                || magerie.progress.getSnapshot().some(e => !before.has(e.id) && e.status === "failed"), { budgetMs: 30000 })
        } finally {
            video.appendFrameExport = orig
            video.frameExportBytes = origBytes
            _setEmbedCeilingForTests(null)
        }
        const entry = magerie.progress.getSnapshot().find(e => !before.has(e.id) && e.label === "Rendering timelapse")
        const path = api!.capturedPaths.current[0]
        const st = path ? magerie.fs.stat(path) : null
        unregisterPaintSession("img1")
        session.release()
        // One reading per append: the check runs after every append.
        expect(appendBytes.length).toBe(appends)
        return {
            ok: api!.persisted.current.some(a => a.paramKey === "lastBakeAt"),
            size: st && st.ok ? st.value.size : 0,
            error: entry?.error ?? "",
            appendBytes,
            total: entry?.total ?? 0,
            current: entry?.current ?? 0,
        }
    }

    test("over a lowered ceiling it stops at the crossing, says why, and leaves no .part; under it, untouched", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const free = await bake(null)
        expect(free.ok).toBe(true)
        expect(free.size).toBeGreaterThan(0)
        // Liveness: the file grows while the bake appends, so there is a crossing to find.
        const midBytes = free.appendBytes[Math.floor(free.appendBytes.length / 2)]
        expect(midBytes).toBeGreaterThan(0)

        const ceiling = Math.floor(midBytes)
        const over = await bake(ceiling)
        expect(over.ok).toBe(false)
        expect(over.error).toBe(EMBED_TOO_LARGE)
        // Stopped at the crossing, not after the whole bake.
        expect(over.appendBytes.length).toBeLessThan(free.appendBytes.length)
        expect(over.appendBytes[over.appendBytes.length - 1]).toBeGreaterThan(ceiling)
        expect(over.appendBytes.slice(0, -1).every(b => b <= ceiling)).toBe(true)
        expect(leftoverParts()).toEqual([])

        const under = await bake(free.size * 2)
        expect(under.ok).toBe(true)
        expect(under.error).toBe("")
        expect(under.appendBytes.length).toBe(free.appendBytes.length)
    })

    // Both writers report their size late: an encoder holds frames and the
    // MP4 sink writes in chunks behind it. Measured on this fixture: the Mac
    // 0 bytes through append 9 of 42 and a third of the file at Finalize,
    // Windows 0 through append 17 and three quarters at Finalize. So no real
    // reading shows a bake's bytes arriving early, and this case reports
    // them early itself: 95% of the ceiling from the first append on. A
    // projection from any early point would refuse; the rule (the size
    // against the ceiling, never a projection) lets the bake complete.
    test("big early, cheap late: a bake that stays under the ceiling completes (no projection)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const ceiling = 1_000_000
        const early = Math.floor(ceiling * 0.95)
        const tight = await bake(ceiling, () => early)
        expect(tight.ok).toBe(true)
        expect(tight.error).toBe("")
        // Liveness: the early size was read after each append, from the first.
        expect(tight.appendBytes.length).toBeGreaterThan(8)
        expect(tight.appendBytes[0]).toBe(early)
    })
})
