// Video Render node (#419 V2) — executor + node behavior.
// The native frame-export API it bakes through is pinned in video-nodes.test.tsx
// ("native frame export"); the App-level bake loop wiring is exercised here.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, getText, settle, pointerSequence } from "./framework"
import { actionLog, createMockContext, stagesLikeWrites } from "./test-helpers"
import { videoRenderNode, signingPortId } from "../src/nodes"
import { useVideoRender } from "../src/app"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { computeUpstreamGraphHash, unpremultiplyColor, alphaToMatte } from "../src/video"
import { bakeFeedNaturalSec } from "../src/node-graph/videoNodeShared"
import type { VideoRenderParams } from "../src/video"
import type { ExecutionContext } from "../src/pipeline"

function makeContext(): ExecutionContext {
    return createMockContext({ nodeId: "vr-test", outputSize: { width: 1024, height: 1024 } })
}

function renderParams(overrides?: Partial<VideoRenderParams>): VideoRenderParams {
    return { durationSec: 3, fps: 30, assetRef: "", sourceGuid: "", width: 0, height: 0, bakeDurationSec: 0, bakeFps: 0, lastBakeAt: 0, ...overrides }
}

describe("computeUpstreamGraphHash (#419 V2 leg 2)", () => {
    const nodes = [
        { id: "time", type: "time", x: 0, y: 0, params: { speed: 1 } },
        { id: "noise", type: "noise", x: 100, y: 0, params: { scale: 8, type: "simplex" } },
        { id: "vr", type: "videoRender", x: 200, y: 0, params: { durationSec: 3 } },
    ]
    const conns = [
        { id: "a", fromNodeId: "time", fromPortId: "time-out-value", toNodeId: "noise", toPortId: "noise-in-param-offsetX" },
        { id: "b", fromNodeId: "noise", fromPortId: "noise-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
    ]

    test("stable across node/connection array order", () => {
        const h1 = computeUpstreamGraphHash("vr", nodes, conns, signingPortId)
        const h2 = computeUpstreamGraphHash("vr", [...nodes].reverse(), [...conns].reverse(), signingPortId)
        expect(h1).toBe(h2)
        expect(h1.length > 0).toBe(true)
    })

    test("an upstream PARAM change flips the hash", () => {
        const h1 = computeUpstreamGraphHash("vr", nodes, conns, signingPortId)
        const edited = nodes.map(n => n.id === "noise" ? { ...n, params: { ...n.params, scale: 12 } } : n)
        expect(computeUpstreamGraphHash("vr", edited, conns, signingPortId)).not.toBe(h1)
    })

    test("a PAINT STROKE upstream flips the hash (paintVersion paramChange, #419 V2)", () => {
        // Painted pixels live in the native canvas, not params - but every
        // stroke/layer op dispatches a paintVersion paramChange onto the image
        // node (index.tsx handlePaintStroke), and paintVersion is a SEMANTIC
        // (non-underscore) param, so the content hash covers paint for free.
        // This documents that guarantee: do not rename paintVersion to
        // _paintVersion (paramsSig drops "_"-prefixed keys).
        const withImage = [...nodes, { id: "img", type: "image", x: 0, y: 100, params: { paintVersion: 1 } }]
        const withImageConns = [...conns, { id: "c", fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "noise", toPortId: "noise-in-mask" }]
        const h1 = computeUpstreamGraphHash("vr", withImage, withImageConns, signingPortId)
        const painted = withImage.map(n => n.id === "img" ? { ...n, params: { paintVersion: 2 } } : n)
        expect(computeUpstreamGraphHash("vr", painted, withImageConns, signingPortId)).not.toBe(h1)
    })

    test("a node position/label move does NOT change the hash", () => {
        const h1 = computeUpstreamGraphHash("vr", nodes, conns, signingPortId)
        const moved = nodes.map(n => ({ ...n, x: n.x + 500, y: n.y - 30, label: "renamed" }))
        expect(computeUpstreamGraphHash("vr", moved, conns, signingPortId)).toBe(h1)
    })

    test("disconnecting the feed empties the hash", () => {
        const cut = conns.filter(c => c.id !== "b")   // remove noise -> vr
        expect(computeUpstreamGraphHash("vr", nodes, cut, signingPortId)).toBe("")
        expect(computeUpstreamGraphHash("vr", nodes, cut, signingPortId)).not.toBe(computeUpstreamGraphHash("vr", nodes, conns, signingPortId))
    })

    test("editing an upstream SCRIPT node's code flips the hash (#422 P1 stale cue)", () => {
        // A JavaScript node's animation lives in its `code` param; a code edit must
        // flag the baked video stale exactly like any other param edit.
        const scripted = [
            { id: "js", type: "javascript", x: 0, y: 0, params: { code: "//@output renderer2d out\nout.draw(() => {})" } },
            { id: "r2d", type: "renderer2d", x: 100, y: 0, params: {} },
            { id: "vr", type: "videoRender", x: 200, y: 0, params: { durationSec: 3 } },
        ]
        const scriptConns = [
            { id: "a", fromNodeId: "js", fromPortId: "js-out-out", toNodeId: "r2d", toPortId: "r2d-in-renderer2d" },
            { id: "b", fromNodeId: "r2d", fromPortId: "r2d-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
        ]
        const h1 = computeUpstreamGraphHash("vr", scripted, scriptConns, signingPortId)
        expect(h1.length > 0).toBe(true)
        const edited = scripted.map(n => n.id === "js" ? { ...n, params: { ...n.params, code: "//@output renderer2d out\nout.draw((ctx, t) => { ctx.fillRect(0, 0, t, 1) })" } } : n)
        expect(computeUpstreamGraphHash("vr", edited, scriptConns, signingPortId)).not.toBe(h1)
    })

    test("adding an upstream node in the chain flips the hash", () => {
        const h1 = computeUpstreamGraphHash("vr", nodes, conns, signingPortId)
        const withMath = [...nodes, { id: "math", type: "math", x: -100, y: 0, params: { op: "mul" } }]
        const conns2 = [...conns, { id: "c", fromNodeId: "math", fromPortId: "math-out", toNodeId: "time", toPortId: "time-in" }]
        expect(computeUpstreamGraphHash("vr", withMath, conns2, signingPortId)).not.toBe(h1)
    })
})

// The Duration chip offers the length the feed has by itself, by the Timeline
// drop's rule (#863): every time seed upstream declares the same natural
// length (a script's //@duration, a Particles Loop, a Frame's animation). It
// read only a script's //@duration, so a looping Particles wired by hand got
// a 3 s Render of its 2 s loop, which jumps at the seam.
describe("bakeFeedNaturalSec: the Duration chip's length", () => {
    const jsCode = (dur?: number) => `//@output renderer2d out 64x48${dur ? `\n//@duration ${dur}` : ""}\nout.draw(() => {})`
    const chain = (jsParams: Record<string, unknown>) => ({
        nodes: [
            { id: "js", type: "javascript", x: 0, y: 0, params: jsParams },
            { id: "r2d", type: "renderer2d", x: 100, y: 0, params: {} },
            { id: "vr", type: "videoRender", x: 200, y: 0, params: { durationSec: 3 } },
        ],
        conns: [
            { fromNodeId: "js", fromPortId: "js-out-out", toNodeId: "r2d", toPortId: "r2d-in-renderer2d" },
            { fromNodeId: "r2d", fromPortId: "r2d-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
        ],
    })
    const particles = (loop: number) => ({
        nodes: [
            { id: "p", type: "particles", x: 0, y: 0, params: { motion: "flow", loop } },
            { id: "vr", type: "videoRender", x: 200, y: 0, params: { durationSec: 3 } },
        ],
        conns: [{ fromNodeId: "p", fromPortId: "p-out-image", toNodeId: "vr", toPortId: "vr-in-image" }],
    })

    test("a script's //@duration", () => {
        const { nodes, conns } = chain({ code: jsCode(2.5) })
        expect(bakeFeedNaturalSec("vr", nodes, conns)).toBe(2.5)
    })

    test("a looping Particles: its Loop", () => {
        const { nodes, conns } = particles(2)
        expect(bakeFeedNaturalSec("vr", nodes, conns)).toBe(2)
    })

    test("null when the feed runs on: a script without //@duration, Particles without a Loop", () => {
        const a = chain({ code: jsCode() })
        expect(bakeFeedNaturalSec("vr", a.nodes, a.conns)).toBe(null)
        const b = particles(0)
        expect(bakeFeedNaturalSec("vr", b.nodes, b.conns)).toBe(null)
    })

    test("null when two seeds upstream disagree, as the drop rules", () => {
        const loops = (a: number, b: number) => ({
            nodes: [
                { id: "p2", type: "particles", x: 0, y: 0, params: { motion: "flow", loop: a } },
                { id: "p3", type: "particles", x: 0, y: 100, params: { motion: "flow", loop: b } },
                { id: "bl", type: "blend", x: 100, y: 0, params: {} },
                { id: "vr", type: "videoRender", x: 200, y: 0, params: { durationSec: 3 } },
            ],
            conns: [
                { fromNodeId: "p2", fromPortId: "p2-out-image", toNodeId: "bl", toPortId: "bl-in-a" },
                { fromNodeId: "p3", fromPortId: "p3-out-image", toNodeId: "bl", toPortId: "bl-in-b" },
                { fromNodeId: "bl", fromPortId: "bl-out-image", toNodeId: "vr", toPortId: "vr-in-image" },
            ],
        })
        // Liveness: the same two seeds agreeing give their length.
        const same = loops(2, 2)
        expect(bakeFeedNaturalSec("vr", same.nodes, same.conns)).toBe(2)
        const differ = loops(2, 3)
        expect(bakeFeedNaturalSec("vr", differ.nodes, differ.conns)).toBe(null)
    })

    test("null when nothing feeds it", () => {
        expect(bakeFeedNaturalSec("vr", [{ id: "vr", type: "videoRender", params: {} }], [])).toBe(null)
    })

    test("invariant to node / connection array order", () => {
        const { nodes, conns } = chain({ code: jsCode(2) })
        expect(bakeFeedNaturalSec("vr", [...nodes].reverse(), [...conns].reverse())).toBe(2)
    })
})

describe("two-stream alpha split (#419 V2b)", () => {
    // A 4x1 row with a SOFT alpha edge: alpha 0, 85, 170, 255 over a red fill.
    // Premultiplied source, so RGB scales with alpha (red premul = 255*a/255).
    function softEdgeRow(): Uint8Array {
        const alphas = [0, 85, 170, 255]
        const src = new Uint8Array(4 * 4)
        for (let p = 0; p < 4; p++) {
            const a = alphas[p]
            src[p * 4] = Math.round(255 * a / 255)   // premultiplied red
            src[p * 4 + 1] = 0
            src[p * 4 + 2] = 0
            src[p * 4 + 3] = a
        }
        return src
    }

    test("matte luma IS the source alpha (soft edge stays soft), opaque", () => {
        const matte = alphaToMatte(softEdgeRow(), 4, 1)
        const alphas = [0, 85, 170, 255]
        for (let p = 0; p < 4; p++) {
            expect(matte[p * 4]).toBe(alphas[p])       // R = alpha
            expect(matte[p * 4 + 1]).toBe(alphas[p])   // G = alpha
            expect(matte[p * 4 + 2]).toBe(alphas[p])   // B = alpha
            expect(matte[p * 4 + 3]).toBe(255)         // opaque
        }
        // Bright where alpha is high, dark where low - the crispness rationale.
        expect(matte[0]).toBe(0)
        expect(matte[3 * 4]).toBe(255)
    })

    test("color is STRAIGHT (un-premultiplied) red, alpha=0 pixels zeroed, opaque", () => {
        const color = unpremultiplyColor(softEdgeRow(), 4, 1)
        // alpha=0 -> RGB 0
        expect(color[0]).toBe(0); expect(color[1]).toBe(0); expect(color[2]).toBe(0)
        // alpha>0 -> un-premultiplied back to full red (~255,0,0)
        for (let p = 1; p < 4; p++) {
            expect(color[p * 4] >= 253).toBe(true)     // ~255 after unpremul (rounding)
            expect(color[p * 4 + 1]).toBe(0)
            expect(color[p * 4 + 2]).toBe(0)
        }
        for (let p = 0; p < 4; p++) expect(color[p * 4 + 3]).toBe(255)   // opaque
    })
})

describe("videoRender executor (#419 V2)", () => {
    test("un-baked (no assetRef / no raster) -> a video with nothing to play that names it (#1060)", async () => {
        const pendingOf = (out: { type: string; descriptor?: { tracks: unknown[]; pending?: { nodeType: string } } }) =>
            out.type === "video" ? `${out.descriptor!.tracks.length} ${out.descriptor!.pending?.nodeType}` : out.type
        const out = (await videoRenderNode.execute(renderParams(), makeContext()))[0].output
        expect(pendingOf(out as never)).toBe("0 videoRender")
        const noRaster = (await videoRenderNode.execute(renderParams({ assetRef: "assets/v", width: 0, height: 0 }), makeContext()))[0].output
        expect(pendingOf(noRaster as never)).toBe("0 videoRender")
    })

    test("baked -> single-clip video descriptor from the extracted asset (no audio)", async () => {
        const ctx = makeContext()
        ctx.readAsset = () => new ArrayBuffer(8)   // ensureAssetExtracted writes a temp file
        const out = (await videoRenderNode.execute(
            renderParams({ assetRef: "assets/vr-exec-1", sourceGuid: "g1", width: 128, height: 72, durationSec: 2, fps: 24, lastBakeAt: 5 }),
            ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        const d = out.descriptor
        expect(d.width).toBe(128)
        expect(d.height).toBe(72)
        expect(d.duration).toBe(2)
        const clip = d.tracks[0].clips[0]
        expect(clip.sourceRef.guid).toBe("g1")
        expect(clip.sourceRef.hasAudio).toBe(false)
    })

    test("asset-ref invariant: the executor resolves the embedded ref via readAsset", async () => {
        // Pins that the executor reads the embedded bytes through readAsset (which
        // returns a temp path via ensureAssetExtracted) and never round-trips a
        // temp path back into params. A UNIQUE ref avoids ensureAssetExtracted's
        // on-disk temp cache short-circuiting readAsset on a re-run.
        const uniqueRef = `assets/vr-exec-${Math.random().toString(36).slice(2)}`
        const ctx = makeContext()
        let requested = ""
        ctx.readAsset = (ref: string) => { requested = ref; return new ArrayBuffer(8) }
        const out = (await videoRenderNode.execute(renderParams({ assetRef: uniqueRef, sourceGuid: "g2", width: 64, height: 64 }), ctx))[0].output
        expect(requested).toBe(uniqueRef)   // resolved via the embedded ref, not a raw path
        expect(out.type).toBe("video")
    })

    test("descriptor uses the BAKED duration/fps, not the pending render settings", async () => {
        const ctx = makeContext()
        ctx.readAsset = () => new ArrayBuffer(8)
        // durationSec/fps edited to 9/60 AFTER baking 2s/24: the descriptor must
        // still read the baked 2s/24 (the video on disk is that long).
        const out = (await videoRenderNode.execute(
            renderParams({ assetRef: `assets/vr-baked-${Math.random().toString(36).slice(2)}`, sourceGuid: "g", width: 64, height: 64, durationSec: 9, fps: 60, bakeDurationSec: 2, bakeFps: 24 }),
            ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.duration).toBe(2)
        expect(out.descriptor.fps).toBe(24)
    })

    test("an opaque bake: single stream, no matte on the sourceRef (#419 V2b)", async () => {
        const ctx = makeContext()
        ctx.readAsset = () => new ArrayBuffer(8)
        const out = (await videoRenderNode.execute(
            renderParams({ assetRef: `assets/vr-noalpha-${Math.random().toString(36).slice(2)}`, sourceGuid: "g", width: 64, height: 64 }),
            ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        const ref = out.descriptor.tracks[0].clips[0].sourceRef
        expect(ref.matteRef).toBe(undefined)
        expect(ref.mattePath).toBe(undefined)   // opaque - nothing changed vs pre-alpha
    })

    test("baked WITH alpha: executor resolves the matte + carries mattePath on the sourceRef (#419 V2b)", async () => {
        const colorRef = `assets/vr-color-${Math.random().toString(36).slice(2)}`
        const matteRef = `assets/vr-matte-${Math.random().toString(36).slice(2)}`
        const requested: string[] = []
        const ctx = makeContext()
        ctx.readAsset = (ref: string) => { requested.push(ref); return new ArrayBuffer(8) }
        const out = (await videoRenderNode.execute(
            renderParams({ assetRef: colorRef, bakeMatteRef: matteRef, sourceGuid: "g", width: 64, height: 64 }),
            ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        const ref = out.descriptor.tracks[0].clips[0].sourceRef
        expect(requested.includes(colorRef)).toBe(true)
        expect(requested.includes(matteRef)).toBe(true)   // BOTH assets resolved
        expect(ref.matteRef).toBe(matteRef)
        expect(typeof ref.mattePath === "string" && ref.mattePath.length > 0).toBe(true)
    })

    test("getDefaultParams: durationSec 3 / fps 30 / un-baked", () => {
        const p = videoRenderNode.getDefaultParams!() as VideoRenderParams
        expect(p.durationSec).toBe(3)
        expect(p.fps).toBe(30)
        expect(p.assetRef).toBe("")
    })
})

// Bake-loop orchestration (real hook, mocked boundaries)
describe("useVideoRender bake loop (#419 V2)", () => {
    // Stub the native video surface + fs so the bake runs deterministically off a
    // real temp file (embedFileToHandle reads it), asserting the orchestration:
    // play-gated time stepping, one append per frame, param persistence, restore.
    function installVideoStubs(writtenPath: string, appended: string[]): () => void {
        const v = magerie.video as unknown as Record<string, unknown>
        const saved = { ...v }
        v.capabilities = () => ({ playback: true, proxy: true, export: true })
        v.createFrameExport = () => "fx-1"
        v.appendFrameExport = (_id: string, texId: string) => { appended.push(texId); return true }
        v.frameExportRoom = () => "room"   // the stub writer is never behind (#845)
        v.finishFrameExport = (_id: string, onDone: (p: string) => void) => { onDone(writtenPath) }
        v.cancelFrameExport = () => {}
        // Its frames are stub ids, opaque to the alpha check (#1066).
        const g = magerie.gpu as unknown as Record<string, unknown>
        const savedGpu = { getTextureSize: g.getTextureSize, computeHistogram: g.computeHistogram }
        const realSize = (g.getTextureSize as (id: string) => unknown).bind(g)
        const realHistogram = (g.computeHistogram as (id: string, channel: number) => unknown).bind(g)
        g.getTextureSize = (id: string) => id === "tex-frame" ? { width: 64, height: 48 } : realSize(id)
        g.computeHistogram = (id: string, channel: number) => {
            if (id !== "tex-frame") return realHistogram(id, channel)
            const bins = new Array(256).fill(0)
            bins[255] = 64 * 48
            return bins
        }
        return () => { Object.assign(v, saved); Object.assign(g, savedGpu) }
    }

    test("play-gates time, appends one frame each, persists asset + guid + raster, restores", async () => {
        // A real temp file so embedFileToHandle can read + embed it.
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-video-render-test")
        magerie.fs.mkdir(dir, true)
        const writtenPath = magerie.fs.join(dir, `baked-${Date.now()}.mp4`)
        magerie.fs.writeFileBuffer(writtenPath, new Uint8Array([0, 1, 2, 3]).buffer)

        const appended: string[] = []
        const restoreStubs = installVideoStubs(writtenPath, appended)
        try {
            const FPS = 4, DURATION = 1   // 4 frames
            const calls: string[] = []
            let playing = false
            const engine = {
                setTime: (t: number) => calls.push(`t=${t.toFixed(3)}`),
                invalidateTimeNodes: () => calls.push("inval"),
                setIsPlaying: (p: boolean) => { playing = p; calls.push(`play=${p}`) },
                setFixedStepDt: (dt: number | null) => calls.push(`stepdt=${dt === null ? "null" : dt.toFixed(3)}`),
                execute: async () => { calls.push("exec") },
                getNodeOutput: () => ({ type: "image", handle: { isGPU: true, textureId: "tex-frame", width: 64, height: 48, id: "h", refCount: 1 } }),
            } as unknown as Parameters<typeof useVideoRender>[0]["pipelineEngine"]

            const node = {
                id: "vr1", type: "videoRender", x: 0, y: 0, label: "Render",
                params: { durationSec: DURATION, fps: FPS, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0 },
            }
            const graphRef = { current: { nodes: [node], connections: [{ id: "c", fromNodeId: "up", fromPortId: "up-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" }] } }
            const persisted: Array<{ paramKey?: string; value?: unknown }> = []
            const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
            const writes: Array<{ id: string }> = []
            const docHandleRef = { current: stagesLikeWrites({ writeAsset: (id: string) => { writes.push({ id }); return true } }) as never }

            let handler: ((nodeId: string) => void) | null = null
            function Probe() {
                const r = useVideoRender({ pipelineEngine: engine, playbackStore: new PlaybackStore(), graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef: docHandleRef as never })
                handler = r.handleVideoRenderFromNode
                return null
            }
            mountWithProviders(<Probe />)
            handler!("vr1")
            await settle("persisted.some(p => p.paramKey === 'assetRef')", () => persisted.some(p => p.paramKey === "assetRef"), { budgetMs: 3000 })

            // One append per frame (4), all from the upstream texture.
            expect(appended.length).toBe(FPS * DURATION)
            expect(appended.every(t => t === "tex-frame")).toBe(true)
            // Play-gated: setIsPlaying(true) ran, and it was restored to false.
            expect(calls.includes("play=true")).toBe(true)
            expect(playing).toBe(false)
            // Deterministic stepping (#422 P1): the exact 1/fps dt was pinned for
            // the bake and cleared on restore.
            expect(calls.includes(`stepdt=${(1 / FPS).toFixed(3)}`)).toBe(true)
            expect(calls.includes("stepdt=null")).toBe(true)
            // Persisted a fresh source: assetRef + guid + baked raster.
            const byKey = (k: string) => persisted.find(p => p.paramKey === k)?.value
            expect(String(byKey("assetRef")).startsWith("assets/")).toBe(true)
            expect(String(byKey("sourceGuid")).length > 0).toBe(true)
            expect(byKey("width")).toBe(64)
            expect(byKey("height")).toBe(48)
            // The baked duration/fps are recorded (drives the staleness cue: after
            // a re-bake they match the current params, so the stale dot clears).
            expect(byKey("bakeDurationSec")).toBe(DURATION)
            expect(byKey("bakeFps")).toBe(FPS)
            expect(byKey("bakeUpstreamId")).toBe("up")   // the connection's fromNodeId (connection-changed cue)
            expect(writes.length).toBe(1)   // the baked file was embedded once
        } finally {
            restoreStubs()
            magerie.fs.delete(writtenPath)
        }
    })
})

// Node UI (empty state + Render button action)
import { mountTestHarness, mountWithProviders, getRect, click, getElement, elementExists, expectElement, auditLayout } from "./framework"
import { View } from "magerie-react"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { VideoRenderNode } from "../src/node-graph/video/VideoRenderNode"
import { DocumentProvider } from "../src/context"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"

describe("VideoRenderNode UI + controls (#419 V2c)", () => {
    const base = { durationSec: 3, fps: 30, assetRef: "", sourceGuid: "", width: 0, height: 0, bakeDurationSec: 0, bakeFps: 0, bakeUpstreamId: "", bakeGraphHash: "", lastBakeAt: 0 }
    function graphWith(params: Record<string, unknown>): Graph {
        return {
            nodes: [{
                id: "vr1", type: "videoRender", x: 80, y: 80, width: 240, height: 392, label: "Render",
                inputs: [{ id: "vr1-in-image", name: "Image", type: "image" as const }],
                outputs: [{ id: "vr1-out-video", name: "Video", type: "video" as const }],
                params,
            }],
            connections: [],
        }
    }
    async function mount(params: Record<string, unknown>, onAction?: (a: never) => void) {
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graphWith(params)} onAction={onAction as never} /></ContextMenuProvider>)
        await settle("getRect('video-render-button-vr1').width > 0", () => getRect("video-render-button-vr1").width > 0, { budgetMs: 3000 })
    }

    test("un-baked: empty preview + a 'Render' button that emits a nodeButtonPress; layout clean", async () => {
        const actions = actionLog<NodeGraphAction>()
        await mount(base, actions.push)
        expect(getRect("video-render-empty-vr1").width > 0).toBe(true)
        expect(getRect("video-render-button-vr1").width > 0).toBe(true)   // the shared primary Render button
        // Layout audit only; contrast is a deliberate app-wide choice (white-on-accent
        // buttons like the shared Button, NodeSliderRow secondary text on nodeBackground).
        expect(auditLayout("node-vr1", { checkContrast: false }).filter(i => i.severity === "error")).toHaveLength(0)
        actions.clear()
        click("video-render-button-vr1")
        flushAll()
        expect(actions.ofType("nodeButtonPress").some(a => a.nodeType === "videoRender" && a.buttonKey === "renderButton")).toBe(true)
    })

    test("connected: shows the LIVE upstream preview, not the empty placeholder (#419 V2e)", async () => {
        const graph: Graph = {
            nodes: [
                { id: "img1", type: "image", x: 20, y: 80, width: 120, height: 120, label: "Image",
                  inputs: [], outputs: [{ id: "img1-out-image", name: "Image", type: "image" as const }], params: {} },
                { id: "vr1", type: "videoRender", x: 200, y: 80, width: 240, height: 392, label: "Render",
                  inputs: [{ id: "vr1-in-image", name: "Image", type: "image" as const }],
                  outputs: [{ id: "vr1-out-video", name: "Video", type: "video" as const }], params: base },
            ],
            connections: [{ id: "c", fromNodeId: "img1", fromPortId: "img1-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" }],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('video-render-button-vr1').width > 0", () => getRect("video-render-button-vr1").width > 0, { budgetMs: 3000 })
        // The preview binds to the upstream image node's output (NodePreview).
        expect(elementExists("node-preview-img1")).toBe(true)
        expect(elementExists("video-render-empty-vr1")).toBe(false)   // not the "Connect an image" state
    })

    test("baked + matching: poster + Render button, no stale dot", async () => {
        await mount({ ...base, durationSec: 2, fps: 30, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 2, bakeFps: 30, lastBakeAt: 1 })
        expect(getRect("video-render-poster-vr1").width > 0).toBe(true)
        expect(elementExists("video-render-stale-dot-vr1")).toBe(false)
    })

    // The Duration chip, driven by the REAL graph flow (VideoRenderBody asks
    // bakeFeedNaturalSec of the live graph): a script's //@duration (#422 P3),
    // and a looping Particles wired by hand, by the Timeline drop's rule.
    const CHIP = "video-render-duration-chip"
    function scriptChainGraph(vrParams: Record<string, unknown>): Graph {
        const code = "//@output renderer2d out 64x48\n//@duration 2\nout.draw(() => {})"
        return {
            nodes: [
                { id: "js1", type: "javascript", x: 20, y: 80, width: 160, height: 160, label: "Script",
                  inputs: [], outputs: [{ id: "js1-out-out", name: "out", type: "renderer2d" as const }],
                  params: { code, outputManifest: [{ name: "out", type: "renderer2d" }] } },
                { id: "r2d", type: "renderer2d", x: 200, y: 80, width: 120, height: 120, label: "Renderer",
                  inputs: [{ id: "r2d-in-renderer2d", name: "In", type: "renderer2d" as const }],
                  outputs: [{ id: "r2d-out-image", name: "Image", type: "image" as const }], params: {} },
                { id: "vr1", type: "videoRender", x: 360, y: 80, width: 240, height: 392, label: "Render",
                  inputs: [{ id: "vr1-in-image", name: "Image", type: "image" as const }],
                  outputs: [{ id: "vr1-out-video", name: "Video", type: "video" as const }], params: vrParams },
            ],
            connections: [
                { id: "c1", fromNodeId: "js1", fromPortId: "js1-out-out", toNodeId: "r2d", toPortId: "r2d-in-renderer2d" },
                { id: "c2", fromNodeId: "r2d", fromPortId: "r2d-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" },
            ],
        }
    }

    /** Particles looping every `loop` s, wired by hand into the Render. */
    function particlesGraph(loop: number, vrParams: Record<string, unknown>): Graph {
        const p = createGraphNode({ type: "particles", id: "p1", x: 20, y: 80, params: { motion: "flow", loop } })
        const vr = createGraphNode({ type: "videoRender", id: "vr1", x: 360, y: 80, label: "Render", params: vrParams })
        return {
            nodes: [p, vr],
            connections: [{ id: "c1", fromNodeId: "p1", fromPortId: p.outputs.find(o => o.id.endsWith("out-image"))!.id, toNodeId: "vr1", toPortId: vr.inputs.find(i => i.id.endsWith("in-image"))!.id }],
        }
    }

    async function mountChip(graph: Graph, onAction?: (a: NodeGraphAction) => void): Promise<void> {
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} onAction={onAction} /></ContextMenuProvider>)
        // Liveness: the Render is on the board.
        await settle("getRect('video-render-button-vr1').width > 0", () => getRect("video-render-button-vr1").width > 0, { budgetMs: 3000 })
    }

    test("script //@duration chip appears when it differs, and applies it on tap (#422 P3)", async () => {
        const actions = actionLog<NodeGraphAction>()
        // Duration 3, upstream script declares //@duration 2 -> chip offers 2s.
        await mountChip(scriptChainGraph(base), actions.push)
        expect(elementExists(`${CHIP}-vr1`)).toBe(true)
        expect(getText(`${CHIP}-label-vr1`)).toContain("2s")
        click(`${CHIP}-vr1`)
        flushAll()
        expect(actions.ofType("paramChange").some(a => a.paramKey === "durationSec" && a.value === 2)).toBe(true)
    })

    test("a looping Particles wired by hand offers its Loop, and applies it on tap", async () => {
        const actions = actionLog<NodeGraphAction>()
        // Duration 3 (the default), Loop 2: a 3 s Render would jump at the seam.
        await mountChip(particlesGraph(2, base), actions.push)
        expect(elementExists(`${CHIP}-vr1`)).toBe(true)
        expectElement(`${CHIP}-vr1`).toBeVisible()
        expectElement(`${CHIP}-vr1`).toBeInsideOf("node-vr1")
        expectElement(`${CHIP}-label-vr1`).toMeetWCAG("AA")
        expectElement(`${CHIP}-label-vr1`).toNotBeTruncated()
        expect(getText(`${CHIP}-label-vr1`)).toContain("2s")
        click(`${CHIP}-vr1`)
        flushAll()
        expect(actions.ofType("paramChange").some(a => a.paramKey === "durationSec" && a.value === 2)).toBe(true)
    })

    test("no chip for Particles without a Loop: the feed runs on", async () => {
        // The same graph with Loop 2 shows one (above).
        await mountChip(particlesGraph(0, base))
        expect(elementExists(`${CHIP}-vr1`)).toBe(false)
    })

    test("no script chip when the durations already match (#422 P3)", async () => {
        await mountChip(scriptChainGraph({ ...base, durationSec: 2 }))
        expect(elementExists(`${CHIP}-vr1`)).toBe(false)
    })

    test("stale cue: current duration/fps diverge from baked -> stale dot appears", async () => {
        await mount({ ...base, durationSec: 5, fps: 30, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 2, bakeFps: 30, lastBakeAt: 1 })
        expect(elementExists("video-render-stale-dot-vr1")).toBe(true)   // 5s != baked 2s
    })

    test("frames hint = round(duration * fps)", async () => {
        await mount({ ...base, durationSec: 3, fps: 30 })
        expect(getText("video-render-frames-vr1")).toBe("90 frames")
    })

    test("FPS chip commits fps as one final param change", async () => {
        const actions = actionLog<NodeGraphAction>()
        await mount(base, actions.push)
        actions.clear()
        click("video-render-fps-60-vr1")
        flushAll()
        const fpsCommits = actions.ofType("paramChange").filter(a => a.paramKey === "fps")
        expect(fpsCommits.length).toBe(1)
        expect(fpsCommits[0].value).toBe(60)
        expect(fpsCommits[0].interim).toBe(false)   // one undoable commit
    })

    test("changing the FPS does NOT clear the baked asset (still playable)", async () => {
        const actions = actionLog<NodeGraphAction>()
        await mount({ ...base, durationSec: 2, fps: 30, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 2, bakeFps: 30, lastBakeAt: 1 }, actions.push)
        actions.clear()
        click("video-render-fps-60-vr1")
        flushAll()
        // Only fps changed; nothing touched assetRef/width/height/sourceGuid.
        const touched = actions.ofType("paramChange").map(a => a.paramKey)
        expect(touched).toEqual(["fps"])
        expect(touched.includes("assetRef")).toBe(false)
    })

    test("upstream graph CONTENT change sets the stale dot (#419 V2 leg 2)", async () => {
        // Same upstream node (bakeUpstreamId matches) but the baked content hash is
        // stale -> the graph-hash cue fires (isolates it from the connection cue).
        const graph: Graph = {
            nodes: [
                { id: "img1", type: "image", x: 20, y: 80, width: 120, height: 120, label: "Image",
                  inputs: [], outputs: [{ id: "img1-out-image", name: "Image", type: "image" as const }], params: { seed: 1 } },
                { id: "vr1", type: "videoRender", x: 200, y: 80, width: 240, height: 392, label: "Render",
                  inputs: [{ id: "vr1-in-image", name: "Image", type: "image" as const }],
                  outputs: [{ id: "vr1-out-video", name: "Video", type: "video" as const }],
                  params: { ...base, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: "img1", bakeGraphHash: "STALE_HASH", lastBakeAt: 1 } },
            ],
            connections: [{ id: "c", fromNodeId: "img1", fromPortId: "img1-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" }],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('video-render-button-vr1').width > 0", () => getRect("video-render-button-vr1").width > 0, { budgetMs: 3000 })
        expect(elementExists("video-render-stale-dot-vr1")).toBe(true)   // current hash != STALE_HASH
    })

    test("Render button clears the node's bottom edge by >=12px (rect-pinned, #419 V2k)", async () => {
        await mount(base)
        const body = getRect("node-vr1")
        const btn = getRect("video-render-button-vr1")
        const gap = (body.y + body.height) - (btn.y + btn.height)
        // The class of "padding set but not landing" cannot survive a rect pin.
        expect(gap >= 12).toBe(true)
    })

    test("un-baked: no Play overlay (#419 V2f)", async () => {
        await mount(base)
        expect(elementExists("video-render-play-vr1")).toBe(false)
    })

    test("reconnecting a DIFFERENT upstream sets the stale dot (#419 V2f)", async () => {
        // Baked against "old-img", but the current in-image connection points at
        // "img1" -> a connection-changed divergence -> the stale cue.
        const graph: Graph = {
            nodes: [
                { id: "img1", type: "image", x: 20, y: 80, width: 120, height: 120, label: "Image",
                  inputs: [], outputs: [{ id: "img1-out-image", name: "Image", type: "image" as const }], params: {} },
                { id: "vr1", type: "videoRender", x: 200, y: 80, width: 240, height: 392, label: "Render",
                  inputs: [{ id: "vr1-in-image", name: "Image", type: "image" as const }],
                  outputs: [{ id: "vr1-out-video", name: "Video", type: "video" as const }],
                  params: { ...base, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: "old-img", lastBakeAt: 1 } },
            ],
            connections: [{ id: "c", fromNodeId: "img1", fromPortId: "img1-out-image", toNodeId: "vr1", toPortId: "vr1-in-image" }],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
        await settle("getRect('video-render-button-vr1').width > 0", () => getRect("video-render-button-vr1").width > 0, { budgetMs: 3000 })
        expect(elementExists("video-render-stale-dot-vr1")).toBe(true)   // img1 != baked old-img
    })
})

// In-place playback (component mount, stubbed native session)
describe("VideoRenderNode in-place playback (#419 V2f)", () => {
    const DESC = JSON.stringify({ schemaVersion: 2, width: 64, height: 48, fps: 30, duration: 3, tracks: [{ clips: [] }] })
    function seededStore(): PlaybackStore {
        const store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vr1", DESC]]) })
        return store
    }
    function stubVideo(rec: { calls: string[] }): () => void {
        const v = magerie.video as unknown as Record<string, unknown>
        const saved = { ...v }
        v.isAvailable = () => true
        v.createSession = () => { rec.calls.push("create"); return "sess1" }
        v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 3, playing: false })
        v.play = () => { rec.calls.push("play") }
        v.pause = () => { rec.calls.push("pause") }
        v.seek = () => { rec.calls.push("seek") }
        v.seekAndPlay = () => { rec.calls.push("seekplay") }
        v.setLooping = (_id: string, on: boolean) => { rec.calls.push(on ? "loop-on" : "loop-off") }
        v.destroySession = () => { rec.calls.push("destroy") }
        return () => { Object.assign(v, saved) }
    }
    function bakedNode(): GraphNode {
        return {
            id: "vr1", type: "videoRender", x: 40, y: 40, width: 240, height: 392, label: "Render",
            inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
            outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
            params: { durationSec: 3, fps: 30, assetRef: "assets/baked", sourceGuid: "g", width: 64, height: 48, bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: "", lastBakeAt: 1 },
        } as unknown as GraphNode
    }

    test("baked + fresh shows the real POSTER thumbnail; released on unmount (#419 V2 leg 2)", async () => {
        const v = magerie.video as unknown as Record<string, unknown>
        const g = magerie.gpu as unknown as Record<string, unknown>
        const savedV = { ...v }, savedRelease = g.releaseTexture
        const released: string[] = []
        v.isAvailable = () => true
        v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 3, playing: false })
        v.thumbnail = (_p: string, _t: number, _b: number, cb: (r: { textureId: string; width: number; height: number } | null) => void) => cb({ textureId: "poster1", width: 64, height: 48 })
        g.releaseTexture = (id: string) => { released.push(id) }
        try {
            const store = seededStore()
            const handle = { readAsset: () => new ArrayBuffer(8) } as unknown as Parameters<typeof DocumentProvider>[0]["handle"]
            mountWithProviders(
                <DocumentProvider handle={handle}>
                    <VideoRenderNode node={bakedNode()} getScale={() => 1} isSelected playbackStore={store}
                        currentGraphHash="" chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />
                </DocumentProvider>,
            )
            await settle("elementExists('video-render-poster-image-vr1')", () => elementExists("video-render-poster-image-vr1"), { budgetMs: 2000 })
            expect(elementExists("video-render-empty-vr1")).toBe(false)   // poster, not the live/empty feed
            mountWithProviders(<View />); flushAll()
            expect(released.includes("poster1")).toBe(true)
        } finally { Object.assign(v, savedV); g.releaseTexture = savedRelease }
    })

    // NOTE: the ACTUAL loop is NATIVE (setLooping -> engine Tick seek+play) and is
    // pinned against a REAL session in video-render-loop-e2e.test.tsx (stub pins
    // alone cannot verify native looping). This only checks JS wires the intent:
    // Play opens a fresh (so from-0) looping session and plays it; Stop ends it
    // (the shared hook's lazy mode, #819).
    test("Play opens a fresh looping session and plays it; STOP destroys it (#419 V2k, #819)", async () => {
        const rec = { calls: [] as string[] }
        const restore = stubVideo(rec)
        try {
            const store = seededStore()
            mountWithProviders(
                <VideoRenderNode node={bakedNode()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-vr1")
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }])
            await settle("elementExists('video-render-play-vr1')", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
            click("video-render-play-vr1"); flushAll()   // PLAY from the start
            expect(rec.calls.join(",")).toBe("create,loop-on,play")   // a fresh session sits at 0
            click("video-render-play-vr1"); flushAll()   // STOP
            expect(rec.calls.join(",")).toBe("create,loop-on,play,destroy")
        } finally {
            // Unmount under this test's own stub, so a session it left playing
            // is destroyed here and never lands in the next test's recorder.
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })

    // #419 V2v + #458 polish: the Play toggle is a SMALL centered hit target
    // that owns its pointer-downs (an alt-tap on it toggles Play, never
    // alt-drags — a Video Render sends to the Timeline by dragging its
    // OUT-VIDEO WIRE), while the REST of the preview passes pointer-downs to
    // the body so drag-move / alt-instance work from the whole node face.
    test("the Play hit target swallows an alt-down; the rest of the preview drags (#419 V2v / #458)", () => {
        const rec = { calls: [] as string[] }
        const restore = stubVideo(rec)
        try {
            const store = seededStore()
            const selects: Array<{ altKey?: boolean }> = []
            mountWithProviders(
                <VideoRenderNode node={bakedNode()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: (_id, mods) => selects.push(mods as { altKey?: boolean }), onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-vr1")
            // Preview: 12px top pad + 198px square (240x392 node), centered.
            const cx = b.x + b.width / 2, cy = b.y + 12 + 99
            pointerSequence([{ type: "move", x: cx, y: cy }])
            expect(elementExists("video-render-play-vr1")).toBe(true)   // hover reveals the toggle
            // Alt-down ON the 48px hit target is SWALLOWED -> the body's
            // dragHandlers never see it -> no altKey select.
            pointerSequence([
                { type: "down", x: cx, y: cy, modifiers: magerie.Modifier.Alt },
                { type: "move", x: cx + 30, y: cy, modifiers: magerie.Modifier.Alt },
            ])
            pointerSequence([{ type: "up", x: cx + 30, y: cy, modifiers: magerie.Modifier.Alt }], { flush: "none" })
            expect(selects.some(m => m.altKey === true)).toBe(false)
            // Alt-down elsewhere on the preview (off the hit target) reaches
            // the body — the preview no longer blocks node interactions.
            pointerSequence([{ type: "move", x: cx - 80, y: cy }])
            pointerSequence([
                { type: "down", x: cx - 80, y: cy, modifiers: magerie.Modifier.Alt },
                { type: "up", x: cx - 80, y: cy, modifiers: magerie.Modifier.Alt },
            ])
            expect(selects.some(m => m.altKey === true)).toBe(true)
        } finally {
            // Unmount under this test's own stub, so a session it left playing
            // is destroyed here and never lands in the next test's recorder.
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })

    test("Play/Pause icon is hidden when the pointer leaves the preview, even while playing (#419 V2h)", async () => {
        const rec = { calls: [] as string[] }
        const restore = stubVideo(rec)
        try {
            const store = seededStore()
            mountWithProviders(
                <VideoRenderNode node={bakedNode()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-vr1")
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })   // over preview
            flushAll()
            await settle("elementExists('video-render-play-vr1')", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
            click("video-render-play-vr1"); flushAll()                        // now playing
            // Move the pointer OFF the preview (far below); the icon hides even though playing.
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + b.height + 200 }])
            await settle("!elementExists('video-render-play-vr1')", () => !elementExists("video-render-play-vr1"), { budgetMs: 1500 })
        } finally {
            // Unmount under this test's own stub, so a session it left playing
            // is destroyed here and never lands in the next test's recorder.
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })

    test("hover shows Play; click creates a session + plays; Stop returns the poster; unmount destroys", async () => {
        const rec = { calls: [] as string[] }
        const restore = stubVideo(rec)
        try {
            const store = seededStore()
            mountWithProviders(
                <VideoRenderNode node={bakedNode()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-vr1")
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })   // hover the preview
            flushAll()
            await settle("elementExists('video-render-play-vr1')", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
            click("video-render-play-vr1"); flushAll()
            expect(rec.calls.includes("create")).toBe(true)
            expect(rec.calls.includes("play")).toBe(true)
            // While playing, the session texture binds into the preview.
            expect(elementExists("video-render-play-image-vr1")).toBe(true)
            click("video-render-play-vr1"); flushAll()
            // Stop ends the session and the preview leaves the session texture.
            expect(rec.calls.filter(c => c === "destroy").length).toBe(1)
            expect(elementExists("video-render-play-image-vr1")).toBe(false)
            click("video-render-play-vr1"); flushAll()            // play again: a new session
            expect(rec.calls.filter(c => c === "create").length).toBe(2)
            // Unmount destroys the session (node-resource-release).
            mountWithProviders(<View />)
            flushAll()
            expect(rec.calls.filter(c => c === "destroy").length).toBe(2)
        } finally {
            // Unmount under this test's own stub, so a session it left playing
            // is destroyed here and never lands in the next test's recorder.
            mountWithProviders(<View />); flushAll()
            restore()
        }
    })
})

