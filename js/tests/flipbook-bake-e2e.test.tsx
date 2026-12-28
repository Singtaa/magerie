// Flipbook bake e2e (#469 Phase 3) — frames x holds -> H.264 -> descriptor.
//
// Pins the full chain: paint distinct dabs on two frame canvases, drive
// useFlipbookBake's Render handler against a real graph, and assert (a) the
// persisted bake params (frame count = sum of holds, fps, revision), (b) the
// written mp4 honors the HOLD (the held frame occupies two frame slots) and
// composites over the WHITE paper, and (c) the node's pure executor emits a
// valid single-clip descriptor over the baked asset — what Monitors /
// Timelines / the Exporter consume. Frame content is verified with
// createFrameReader/readFrameUpTo, never video.thumbnail (#463).
// Gated on video export capability + gpu (macOS today).

import React, { useEffect, useMemo, useRef } from "react"
import { skip, describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, settle, missing } from "./framework"
import { beginTake, endTake, newTakeSalt, setJobTurnSink, setJobTurnSource } from "../src/determinism"
import { useFlipbookBake } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import {
    ensureFlipbookSessions, ensureFlipbookFrame, releaseAllFlipbookSessions,
    getFlipbookSessions, bumpFlipbookRevision,
} from "../src/canvas"
import { flipbookNode } from "../src/nodes"
import type { Graph } from "../src/node-graph/types"
import type { CanvasStrokeOpts } from "../src/magerie"
import { stagesLikeWrites } from "./test-helpers"

/** Sample specific pixels of the frame at time `t` (#476 alpha checks —
 *  pixel-level, because the matte's meaning lives in per-pixel luma). */
async function framePixelsAt(path: string, t: number, points: Array<{ x: number; y: number }>): Promise<Array<{ r: number; g: number; b: number }>> {
    const readerId = magerie.video.createFrameReader(path, 0)
    const res = await new Promise<{ textureId: string } | null>(
        r => magerie.video.readFrameUpTo(readerId, t, r))
    if (!res) { magerie.video.closeFrameReader(readerId); throw new Error(`framePixelsAt: no frame at t=${t} for ${path}`) }
    const rb = magerie.gpu!.readbackTexture(res.textureId)!
    const out = points.map(p => {
        const i = (Math.min(rb.height - 1, p.y) * rb.width + Math.min(rb.width - 1, p.x)) * 4
        return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2] }
    })
    magerie.gpu!.releaseTexture(res.textureId)
    magerie.video.closeFrameReader(readerId)
    return out
}

/** Per-time frame signatures via the forward-only frame reader (#463 —
 *  NOT `thumbnail`, which resolves every time to the same frame on
 *  frame-export files). `times` must be ascending. */
async function frameSignatures(path: string, times: number[]): Promise<Array<{ rSum: number; gSum: number }>> {
    const readerId = magerie.video.createFrameReader(path, 0)
    const out: Array<{ rSum: number; gSum: number }> = []
    for (const t of times) {
        const res = await new Promise<{ textureId: string } | null>(
            r => magerie.video.readFrameUpTo(readerId, t, r))
        if (!res) throw new Error(`frameSignatures: no frame at t=${t} for ${path}`)
        const rb = magerie.gpu!.readbackTexture(res.textureId)!
        let rSum = 0, gSum = 0
        for (let i = 0; i < rb.data.length; i += 4) { rSum += rb.data[i]; gSum += rb.data[i + 1] }
        magerie.gpu!.releaseTexture(res.textureId)
        out.push({ rSum, gSum })
    }
    magerie.video.closeFrameReader(readerId)
    return out
}

/** The decoded size of the frame at time 0. */
async function frameSize(path: string): Promise<{ width: number; height: number } | null> {
    const readerId = magerie.video.createFrameReader(path, 0)
    const res = await new Promise<{ textureId: string } | null>(r => magerie.video.readFrameUpTo(readerId, 0, r))
    magerie.video.closeFrameReader(readerId)
    if (!res) return null
    const size = magerie.gpu!.getTextureSize(res.textureId)
    magerie.gpu!.releaseTexture(res.textureId)
    return size ? { width: size.width, height: size.height } : null
}

interface BakeApi {
    bake: (nodeId: string) => void
    persisted: React.MutableRefObject<Array<{ nodeId?: string; paramKey?: string; value?: unknown }>>
    capturedPaths: React.MutableRefObject<string[]>
    finalParams: () => Record<string, unknown>
}

function FlipbookBakeHarness({ graph, onReady }: { graph: Graph; onReady: (api: BakeApi) => void }) {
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
    const captureDir = useMemo(() => magerie.fs.join(magerie.fs.tempDir, "magerie-flipbook-e2e"), [])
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
    const { handleFlipbookBakeFromNode } = useFlipbookBake({
        graphRef: graphRef as never,
        dispatchGraphActionRef: dispatchGraphActionRef as never,
        docHandleRef: docHandleRef as never,
    })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        onReady({
            bake: handleFlipbookBakeFromNode,
            persisted,
            capturedPaths,
            finalParams: () => (graphRef.current.nodes.find(n => n.type === "flipbook")?.params ?? {}) as Record<string, unknown>,
        })
    }, [])
    return null
}

const strokeOpts = (color: { r: number; g: number; b: number; a: number }): CanvasStrokeOpts => ({
    size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color,
})

function makeGraph(extraParams: Record<string, unknown> = {}): Graph {
    const fb = createGraphNode({
        type: "flipbook", id: "fbB", x: 0, y: 0,
        params: {
            fps: 4, loop: true, width: 64, height: 64,
            backgroundColor: "#ffffff",
            onionEnabled: false, onionBefore: 2, onionAfter: 1, onionOpacity: 0.35,
            activeFrame: 0,
            frames: [{ id: "frame-a", hold: 2 }, { id: "frame-b", hold: 1 }],
            assetRef: "", sourceGuid: "", bakeFps: 0, bakeFrameCount: 0,
            bakeDurationSec: 0, bakeRevision: 0, lastBakeAt: 0,
            ...extraParams,
        } as never,
    })
    return { nodes: [fb], connections: [] }
}

/** Resolve an embedded "assets/<id>" ref to the harness-captured file path. */
function capturedPathForRef(paths: string[], ref: string): string {
    const id = ref.startsWith("assets/") ? ref.slice("assets/".length) : ref
    const hit = paths.find(p => p.includes(id))
    if (!hit) throw new Error(`no captured path for ref ${ref} in [${paths.join(", ")}]`)
    return hit
}

describe("Flipbook bake e2e (#469 Phase 3)", () => {
    test("2 frames + hold x2 -> Render -> mp4 honors holds over paper -> executor emits descriptor", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        releaseAllFlipbookSessions()
        let api: BakeApi | null = null
        mountTestHarness(<FlipbookBakeHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        expect(api).not.toBe(null)

        // Frame canvases created AFTER the mount (world-reset gotcha): a red
        // dab on frame A, a green dab on frame B, over transparent layers —
        // the bake composites them over the WHITE paper.
        ensureFlipbookSessions("fbB", 64, 64)
        const fA = ensureFlipbookFrame("fbB", "frame-a")!
        const fB = ensureFlipbookFrame("fbB", "frame-b")!
        fA.session.begin(fA.layerId, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        fA.session.dab(20, 32, 8, 1, 0)
        fA.session.commit()
        fB.session.begin(fB.layerId, strokeOpts({ r: 0, g: 1, b: 0, a: 1 }))
        fB.session.dab(44, 32, 8, 1, 0)
        fB.session.commit()
        const revisionAtBake = getFlipbookSessions("fbB")!.contentRevision

        api!.bake("fbB")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        // Persisted bake metadata: 2 frames, A held x2 -> 3 appended frames
        // at 4 fps = 0.75 s; revision recorded for the stale gate.
        const params = api!.finalParams()
        expect(params.assetRef as string).not.toBe("")
        expect(params.bakeFps).toBe(4)
        expect(params.bakeFrameCount).toBe(3)
        expect(params.bakeDurationSec).toBe(0.75)
        expect(params.bakeRevision).toBe(revisionAtBake)
        // Opaque paper = single stream; the matte ref persists as "" so a
        // prior alpha bake can never leak a stale matte (#476).
        expect((params.bakeMatteRef ?? "") as string).toBe("")
        expect(api!.capturedPaths.current.length).toBe(1)

        // Holds honored: at 4 fps the slots are [A, A, B] (pts 0 / 0.25 /
        // 0.5), and readFrameUpTo returns the frame SHOWING at t (the last
        // with pts <= t, #766) — so t=0.30 resolves to pts 0.25, which is
        // frame A again IFF the hold was written (without holds the file is
        // [A, B] and pts 0.25 is already B). Paper is white, so both channels
        // carry a large equal baseline and the dab tips the balance.
        const path = api!.capturedPaths.current[0]
        const [s0, s1, s2] = await frameSignatures(path, [0.0, 0.30, 0.55])
        expect(s0.rSum - s0.gSum).toBeGreaterThan(8000)   // A: red-dominant
        expect(s1.rSum - s1.gSum).toBeGreaterThan(8000)   // A HELD: still red
        expect(s2.gSum - s2.rSum).toBeGreaterThan(8000)   // B: green-dominant

        // The pure executor serves a single-clip descriptor over the asset.
        const read = magerie.fs.readFileBuffer(path)
        expect(read.ok).toBe(true)
        const bytes = read.ok ? read.value : null
        const out = await flipbookNode.execute(
            params as never,
            { readAsset: () => bytes } as never,
        )
        // out-frames (imageArray) rides along since Phase 1 of the image
        // array work; the video assertions address the port explicitly.
        expect(out.length).toBe(2)
        const video = out.find(o => o.portId === "out-video")!.output as { type: string; descriptor?: { duration: number; fps: number; width: number; height: number; tracks: Array<{ clips: unknown[] }> } }
        expect(video.type).toBe("video")
        expect(video.descriptor!.duration).toBe(0.75)
        expect(video.descriptor!.fps).toBe(4)
        expect(video.descriptor!.width).toBe(64)
        expect(video.descriptor!.height).toBe(64)
        expect(video.descriptor!.tracks.length).toBe(1)
        expect(video.descriptor!.tracks[0].clips.length).toBe(1)

        releaseAllFlipbookSessions()
    })

    test("translucent paper -> two-stream alpha bake: matte carries per-pixel alpha, executor wires the matte (#476)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        releaseAllFlipbookSessions()
        let api: BakeApi | null = null
        // Half-transparent white paper, one frame: the composite's alpha is
        // 0.5 everywhere except the opaque dab.
        mountTestHarness(
            <FlipbookBakeHarness
                graph={makeGraph({ paperOpacity: 0.5, frames: [{ id: "frame-a", hold: 1 }] })}
                onReady={(a) => { api = a }}
            />,
        )
        flushAll()
        advanceFrames(2)

        ensureFlipbookSessions("fbB", 64, 64)
        const fA = ensureFlipbookFrame("fbB", "frame-a")!
        fA.session.begin(fA.layerId, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        fA.session.dab(20, 32, 8, 1, 0)
        fA.session.commit()

        api!.bake("fbB")
        await settle("api!.persisted.current.some(a => a.paramKey === 'lastBakeAt')", () =>
            api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })

        // TWO embedded assets (color + matte) and a live matte ref.
        const params = api!.finalParams()
        expect(params.assetRef as string).not.toBe("")
        expect(params.bakeMatteRef as string).not.toBe("")
        expect(api!.capturedPaths.current.length).toBe(2)
        const colorPath = capturedPathForRef(api!.capturedPaths.current, params.assetRef as string)
        const mattePath = capturedPathForRef(api!.capturedPaths.current, params.bakeMatteRef as string)

        // MATTE = alpha as grayscale: ~128 on the half-transparent paper,
        // ~255 inside the opaque dab. Grayscale means r ~= g. Tolerances
        // absorb H.264 quantization.
        const [mDab, mPaper] = await framePixelsAt(mattePath, 0, [{ x: 20, y: 32 }, { x: 48, y: 32 }])
        expect(mDab.r).toBeGreaterThan(225)
        expect(Math.abs(mDab.r - mDab.g)).toBeLessThan(12)
        expect(mPaper.r).toBeGreaterThan(100)
        expect(mPaper.r).toBeLessThan(155)
        expect(Math.abs(mPaper.r - mPaper.g)).toBeLessThan(12)

        // COLOR = straight (un-premultiplied) RGB: the half-white paper
        // divides back to pure white; the dab stays red-dominant.
        const [cDab, cPaper] = await framePixelsAt(colorPath, 0, [{ x: 20, y: 32 }, { x: 48, y: 32 }])
        expect(cDab.r).toBeGreaterThan(180)
        expect(cDab.g).toBeLessThan(90)
        expect(cPaper.r).toBeGreaterThan(220)
        expect(cPaper.g).toBeGreaterThan(220)

        // The executor extracts BOTH assets and wires the matte onto the
        // clip's sourceRef — what our compositors reconstruct alpha from.
        const colorRead = magerie.fs.readFileBuffer(colorPath)
        const matteRead = magerie.fs.readFileBuffer(mattePath)
        expect(colorRead.ok && matteRead.ok).toBe(true)
        const out = await flipbookNode.execute(
            params as never,
            {
                readAsset: (ref: string) =>
                    ref === params.assetRef
                        ? (colorRead.ok ? colorRead.value : null)
                        : (matteRead.ok ? matteRead.value : null),
            } as never,
        )
        const video = out.find(o => o.portId === "out-video")!.output as {
            type: string
            descriptor?: { tracks: Array<{ clips: Array<{ sourceRef: { matteRef?: string; mattePath?: string } }> }> }
        }
        expect(video.type).toBe("video")
        const sourceRef = video.descriptor!.tracks[0].clips[0].sourceRef
        expect(sourceRef.matteRef).toBe(params.bakeMatteRef as string)
        expect(typeof sourceRef.mattePath === "string" && sourceRef.mattePath.length > 0).toBe(true)

        releaseAllFlipbookSessions()
    })

    // #1060 item 15: under H.264's 48 px floor, opaque paper scales the
    // picture up with its shape kept (padding would add black bars), and
    // translucent paper keeps its size inside a transparent margin.
    async function bakeSmall(paperOpacity: number) {
        releaseAllFlipbookSessions()
        let api: BakeApi | null = null
        mountTestHarness(
            <FlipbookBakeHarness
                graph={makeGraph({ width: 64, height: 36, paperOpacity, frames: [{ id: "frame-a", hold: 1 }] })}
                onReady={(a) => { api = a }}
            />,
        )
        flushAll()
        advanceFrames(2)
        ensureFlipbookSessions("fbB", 64, 36)
        const fA = ensureFlipbookFrame("fbB", "frame-a")!
        // A red dab on the bottom edge: scaled, its centre lands at (75, 43).
        fA.session.begin(fA.layerId, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        fA.session.dab(56, 32, 8, 1, 0)
        fA.session.commit()
        api!.bake("fbB")
        await settle("the bake persisted", () => api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), { budgetMs: 10000 })
        const params = api!.finalParams()
        const paths = api!.capturedPaths.current
        const colorPath = capturedPathForRef(paths, params.assetRef as string)
        const bytes = (ref: string) => {
            const read = magerie.fs.readFileBuffer(capturedPathForRef(paths, ref))
            return read.ok ? read.value : null
        }
        const out = await flipbookNode.execute(params as never, { readAsset: bytes } as never)
        const video = out.find(o => o.portId === "out-video")!.output as { type: string; descriptor?: { width: number; height: number } }
        return { colorPath, video }
    }

    test("a 64x36 canvas over opaque paper renders 86x48, the picture scaled, and the descriptor says so (#1060 item 15)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const { colorPath, video } = await bakeSmall(1)
        expect(await frameSize(colorPath)).toEqual({ width: 86, height: 48 })
        const [dab] = await framePixelsAt(colorPath, 0, [{ x: 75, y: 43 }])
        expect(dab.r, "the dab, scaled with the paper").toBeGreaterThan(180)
        expect(dab.g).toBeLessThan(90)
        expect(video.type).toBe("video")
        expect(video.descriptor!.width).toBe(86)
        expect(video.descriptor!.height).toBe(48)
        releaseAllFlipbookSessions()
    })

    test("a 64x36 canvas over translucent paper keeps its size in a 64x48 transparent margin (#1060 item 15)", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const { colorPath, video } = await bakeSmall(0.5)
        expect(await frameSize(colorPath)).toEqual({ width: 64, height: 48 })
        expect(video.type).toBe("video")
        expect(video.descriptor!.width).toBe(64)
        expect(video.descriptor!.height).toBe(48)
        releaseAllFlipbookSessions()
    })

    test("un-baked executor emits empty output", async () => {
        const out = await flipbookNode.execute(
            { assetRef: "", frames: [] } as never,
            { readAsset: () => null } as never,
        )
        expect(out.length).toBe(2)
        expect((out.find(o => o.portId === "out-video")!.output as { type: string }).type).toBe("empty")
        // No frames -> the imageArray output is empty too.
        expect((out.find(o => o.portId === "out-frames")!.output as { type: string }).type).toBe("empty")
    })
})

describe("Flipbook bake: a Record Mode take's turns (record-determinism A6)", () => {
    afterEach(() => {
        setJobTurnSink(null)
        setJobTurnSource(null)
        endTake()
    })

    /** Bake fbB in a take whose replay holds the second frame's turn; `edit`
     *  runs while it is held. What the bake persisted, and its turns. */
    async function bakeHeldAtFrameB(edit: () => void): Promise<{ baked: boolean; turns: number[] }> {
        releaseAllFlipbookSessions()
        let api: BakeApi | null = null
        mountTestHarness(<FlipbookBakeHarness graph={makeGraph()} onReady={(a) => { api = a }} />)
        flushAll()
        advanceFrames(2)
        ensureFlipbookSessions("fbB", 64, 64)
        const fA = ensureFlipbookFrame("fbB", "frame-a")!
        ensureFlipbookFrame("fbB", "frame-b")
        fA.session.begin(fA.layerId, strokeOpts({ r: 1, g: 0, b: 0, a: 1 }))
        fA.session.dab(20, 32, 8, 1, 0)
        fA.session.commit()

        const turns: number[] = []
        setJobTurnSink((_job, k) => turns.push(k))
        let release = () => {}
        const held = new Promise<void>(r => { release = r })
        setJobTurnSource((_job, k) => k === 1 ? held : null)
        beginTake(newTakeSalt())
        api!.bake("fbB")
        await settle("the bake at frame B's turn", () => turns.includes(1), { budgetMs: 5000 })
        edit()
        release()
        const start = Date.now()
        while (Date.now() - start < 3000 && !api!.persisted.current.some(a => a.paramKey === "lastBakeAt")) {
            await new Promise(r => setTimeout(r, 20))
            flushAll()
        }
        return { baked: api!.persisted.current.some(a => a.paramKey === "lastBakeAt"), turns }
    }

    test("an edit while a frame's turn is held meets the bake there: it stops; untouched, it bakes", async () => {
        if (!magerie.video.capabilities().export || !magerie.gpu) return skip(missing("gpu", "video-export"))
        const untouched = await bakeHeldAtFrameB(() => {})
        expect(untouched).toEqual({ baked: true, turns: [0, 1, 2] })
        const edited = await bakeHeldAtFrameB(() => {
            const fA = ensureFlipbookFrame("fbB", "frame-a")!
            fA.session.begin(fA.layerId, strokeOpts({ r: 0, g: 0, b: 1, a: 1 }))
            fA.session.dab(40, 40, 8, 1, 0)
            fA.session.commit()
            // As a board stroke's commit does.
            bumpFlipbookRevision("fbB")
        })
        expect(edited).toEqual({ baked: false, turns: [0, 1] })
    })
})
