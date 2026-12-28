// imageArray Phase 3 - Import to Flipbook + Frames to Video.
// Same stub-harness shape as frame-baker.test: hooks driven directly with a
// stub engine (upstream descriptor), recorded dispatches/writes, and stubbed
// gpu / video-writer seams.

import React from "react"
import { skip, describe, describeIf, test, expect, mountWithProviders, flushAll, settle, missing, expectDialog } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { framesToVideoNode } from "../src/nodes"
import { useFlipbookImport, useFramesToVideo } from "../src/app"
import { peekPendingFlipbookFrameBytes, clearPendingFlipbookFrames, setPendingFlipbookFrameBytes } from "../src/canvas"
import type { FramesToVideoParams } from "../src/video"
import type { FlipbookFrame } from "../src/video"
import type { ImageArrayDesc } from "../src/image-array"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"
import { stagesLikeWrites } from "./test-helpers"

function makeContext(readAsset?: (ref: string) => ArrayBuffer | null): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "f2v-test",
        getInput: () => null,
        reportProgress: () => {},
        isCancelled: () => false,
        readAsset: readAsset ?? (() => null),
        outputSize: { width: 1024, height: 1024 },
        getState: <T,>(key: string): T | undefined => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T): void => { state.set(key, value) },
        getNodeState: () => undefined,
        setNodeState: () => {},
        gpu: undefined as unknown as ExecutionContext["gpu"],
    }
}

function f2vParams(overrides?: Partial<FramesToVideoParams>): FramesToVideoParams {
    return {
        fps: 12, backgroundColor: "#ffffff",
        assetRef: "", sourceGuid: "", width: 0, height: 0,
        bakeFps: 0, bakeFrameCount: 0, bakeDurationSec: 0,
        bakeSourceRevision: 0, bakeUpstreamId: "", lastBakeAt: 0, ...overrides,
    }
}

const SRC_DESC: ImageArrayDesc = {
    width: 100, height: 60, revision: 5,
    frames: [
        { assetRef: "assets/f0.png" },
        { assetRef: "assets/f1.png", hold: 3 },
        { assetRef: "assets/f2.png" },
    ],
}

/** Shared stub-engine builder: getNodeOutput (and getInteriorOutput, for a
 *  node inside a Subgraph) serve `desc` for any port. */
function stubEngine(desc: ImageArrayDesc | null, calls?: Array<{ nodeId: string; portId: string }>) {
    const serve = (nodeId: string, portId: string): NodeOutput | null => {
        calls?.push({ nodeId, portId })
        return desc ? { type: "imageArray", descriptor: desc } : { type: "empty" }
    }
    return {
        getNodeOutput: serve,
        getInteriorOutput: (_path: readonly string[], nodeId: string, portId: string) => serve(nodeId, portId),
    }
}

describe("useFlipbookImport (imageArray P3)", () => {
    function makeGraph(connected = true) {
        return {
            current: {
                nodes: [
                    { id: "fbi1", type: "flipbook", x: 0, y: 0, params: { width: 100, height: 60, frames: [{ id: "frame-old", hold: 1 }], activeFrame: 0 } },
                    { id: "u1", type: "frameBaker", x: -100, y: 0, params: {} },
                ],
                connections: connected ? [{ id: "c", fromNodeId: "u1", fromPortId: "u1-out-frames", toNodeId: "fbi1", toPortId: "fbi1-in-frames" }] : [],
            },
        }
    }

    function runImport(opts: { connected?: boolean; desc?: ImageArrayDesc | null } = {}) {
        clearPendingFlipbookFrames()
        const desc = opts.desc === undefined ? SRC_DESC : opts.desc
        const persisted: Array<{ paramKey?: string; value?: unknown }> = []
        const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
        const reads: string[] = []
        const docHandleRef = {
            current: { readAsset: (ref: string) => { reads.push(ref); return new Uint8Array([1, 2]).buffer } } as never,
        }
        let handler: ((nodeId: string) => void) | null = null
        function Probe() {
            const r = useFlipbookImport({
                graphRef: makeGraph(opts.connected ?? true) as never,
                dispatchGraphActionRef: dispatchGraphActionRef as never,
                docHandleRef,
                pipelineEngine: stubEngine(desc),
            })
            handler = r.handleFlipbookImportFromNode
            return null
        }
        mountWithProviders(<Probe />)
        handler!("fbi1")
        flushAll()
        const importAction = persisted.find(p => (p as { type?: string }).type === "importFlipbookFrames") as
            | { type: string; frames: FlipbookFrame[]; width: number; height: number; importedSourceRevision: number }
            | undefined
        return { persisted, reads, importAction }
    }

    test("replaces frames from asset entries: fresh ids, bytes parked, ONE composite action with dims + revision", () => {
        const { persisted, reads, importAction } = runImport()
        expect(reads).toEqual(["assets/f0.png", "assets/f1.png", "assets/f2.png"])
        // Exactly ONE undoable action carrying frames + dims + revision.
        expect(persisted.length).toBe(1)
        expect(!!importAction).toBe(true)
        expect(importAction!.width).toBe(100)
        expect(importAction!.height).toBe(60)
        expect(importAction!.importedSourceRevision).toBe(5)
        const frames = importAction!.frames
        expect(frames.length).toBe(3)
        expect(frames.every(f => f.id.startsWith("frame-"))).toBe(true)
        expect(frames.every(f => f.id !== "frame-old")).toBe(true)
        expect(frames.map(f => f.hold)).toEqual([1, 3, 1])
        // Bytes parked in the hydration seam for every new frame (peek, not
        // consumed - the flipbook sync path claims them).
        for (const f of frames) {
            expect(peekPendingFlipbookFrameBytes("fbi1", f.id) !== undefined).toBe(true)
        }
        clearPendingFlipbookFrames()
    })

    test("no connection / empty source -> no dispatch, nothing parked", () => {
        expectDialog({ kind: "alert", title: "Nothing to Import" })
        const a = runImport({ connected: false })
        expect(a.persisted.length).toBe(0)
        expectDialog({ kind: "alert", title: "Nothing to Import" })
        const b = runImport({ desc: null })
        expect(b.persisted.length).toBe(0)
        clearPendingFlipbookFrames()
    })
})

describe("framesToVideo executor (imageArray P3)", () => {
    test("un-baked -> a video with nothing to play that names it (#1060)", async () => {
        const out = await framesToVideoNode.execute(f2vParams(), makeContext())
        expect(out.length).toBe(1)
        expect(out[0].portId).toBe("out-video")
        expect(out[0].output.type).toBe("video")
        if (out[0].output.type !== "video") return
        expect(out[0].output.descriptor.tracks.length).toBe(0)
        expect(out[0].output.descriptor.pending?.nodeType).toBe("framesToVideo")
    })

    test("baked -> single-clip descriptor over the extracted asset", async () => {
        if (typeof magerie === "undefined" || !magerie.fs) return skip(missing("fs"))
        const out = await framesToVideoNode.execute(
            f2vParams({ assetRef: "assets/baked.mp4", sourceGuid: "g1", width: 100, height: 60, bakeFps: 12, bakeFrameCount: 5, bakeDurationSec: 5 / 12, lastBakeAt: 1 }),
            makeContext(() => new Uint8Array([0, 1, 2, 3]).buffer),
        )
        expect(out[0].output.type).toBe("video")
        if (out[0].output.type !== "video") return
        const d = out[0].output.descriptor
        expect(d.fps).toBe(12)
        expect(Number(d.duration.toFixed(4))).toBe(Number((5 / 12).toFixed(4)))
        expect(d.tracks.length).toBe(1)
        expect(d.tracks[0].clips.length).toBe(1)
        expect(d.tracks[0].clips[0].sourceRef.guid).toBe("g1")
    })

    test("defaults: fps 12, white paper, un-baked", () => {
        const d = framesToVideoNode.getDefaultParams!() as FramesToVideoParams
        expect(d.fps).toBe(12)
        expect(d.backgroundColor).toBe("#ffffff")
        expect(d.assetRef).toBe("")
        expect(framesToVideoNode.ports.inputs[0].type).toBe("imageArray")
        expect(framesToVideoNode.ports.outputs[0].type).toBe("video")
    })
})

describeIf(isGPUAvailable(), "useFramesToVideo render loop (imageArray P3)", () => {
    interface Rec {
        appended: string[]
        createArgs: Array<{ w: number; h: number; fps: number }>
        released: string[]
        blends: Array<{ base: string; top: string }>
        resizes: Array<{ id: string; w: number; h: number }>
    }

    function installStubs(writtenPath: string, rec: Rec, frame: { width: number; height: number }): () => void {
        const v = magerie.video as unknown as Record<string, unknown>
        const savedV = { capabilities: v.capabilities, createFrameExport: v.createFrameExport, appendFrameExport: v.appendFrameExport, finishFrameExport: v.finishFrameExport, cancelFrameExport: v.cancelFrameExport, frameExportRoom: v.frameExportRoom }
        v.capabilities = () => ({ playback: true, proxy: true, export: true })
        v.createFrameExport = (_p: string, w: number, h: number, fps: number) => { rec.createArgs.push({ w, h, fps }); return "fx-1" }
        v.appendFrameExport = (_id: string, texId: string) => { rec.appended.push(texId); return true }
        v.frameExportRoom = () => "room"   // the stub writer is never behind (#845)
        v.finishFrameExport = (_id: string, onDone: (p: string) => void) => { onDone(writtenPath) }
        v.cancelFrameExport = () => {}

        const g = magerie.gpu as unknown as Record<string, unknown>
        const savedG = { createBlankTexture: g.createBlankTexture, blendTextures: g.blendTextures, releaseTexture: g.releaseTexture, loadImageFromBytes: g.loadImageFromBytes, hasTexture: g.hasTexture, getTextureSize: g.getTextureSize, resizeTexture: g.resizeTexture }
        let n = 0
        let b = 0
        let z = 0
        g.createBlankTexture = () => "paper-1"
        g.blendTextures = (base: string, top: string) => { rec.blends.push({ base, top }); return `blend-${++b}` }
        g.releaseTexture = (id: string) => { rec.released.push(id) }
        g.loadImageFromBytes = () => ({ textureId: `img-${n++}`, width: frame.width, height: frame.height })
        g.hasTexture = () => true
        g.getTextureSize = () => frame
        g.resizeTexture = (id: string, w: number, h: number) => { rec.resizes.push({ id, w, h }); return `resize-${++z}` }
        return () => { Object.assign(v, savedV); Object.assign(g, savedG) }
    }

    async function runRender(desc: ImageArrayDesc | null = SRC_DESC, connected = true) {
        if (!magerie.gpu) throw new Error("runRender needs a GPU")
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-f2v-test")
        magerie.fs.mkdir(dir, true)
        const writtenPath = magerie.fs.join(dir, `f2v-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`)
        magerie.fs.writeFileBuffer(writtenPath, new Uint8Array([0, 1, 2, 3]).buffer)

        const rec: Rec = { appended: [], createArgs: [], released: [], blends: [], resizes: [] }
        const restore = installStubs(writtenPath, rec, desc ?? SRC_DESC)
        const persisted: Array<{ paramKey?: string; value?: unknown }> = []
        const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
        const writes: string[] = []
        const docHandleRef = {
            current: stagesLikeWrites({
                readAsset: () => new Uint8Array([1]).buffer,
                writeAsset: (id: string) => { writes.push(id); return true },
            }) as never,
        }
        const graphRef = {
            current: {
                nodes: [{ id: "f2v1", type: "framesToVideo", x: 0, y: 0, params: f2vParams() as unknown as Record<string, unknown> }, { id: "u1", type: "flipbook", x: -100, y: 0, params: {} }],
                connections: connected ? [{ id: "c", fromNodeId: "u1", fromPortId: "u1-out-frames", toNodeId: "f2v1", toPortId: "f2v1-in-frames" }] : [],
            },
        }
        let handler: ((nodeId: string) => void) | null = null
        function Probe() {
            const r = useFramesToVideo({
                graphRef: graphRef as never,
                dispatchGraphActionRef: dispatchGraphActionRef as never,
                docHandleRef,
                pipelineEngine: stubEngine(desc),
            })
            handler = r.handleFramesToVideoFromNode
            return null
        }
        const progressBefore = new Set(magerie.progress.getSnapshot().map(e => e.id))
        mountWithProviders(<Probe />)
        handler!("f2v1")
        try {
            await settle("the render's end", () => persisted.some(p => p.paramKey === "lastBakeAt")
                || magerie.progress.getSnapshot().some(e => !progressBefore.has(e.id) && e.status === "failed")
                || !connected || !desc, { budgetMs: 2000 })
        } finally {
            restore()
            magerie.fs.delete(writtenPath)
        }
        const byKey = (k: string) => persisted.find(p => p.paramKey === k)?.value
        return { rec, persisted, writes, byKey }
    }

    test("holds expand appends; frames composited over the paper; raster even-clamped; metadata persisted", async () => {
        const r = await runRender()
        // Even-clamp: 100x60 stays; writer created once at fps 12.
        expect(r.rec.createArgs).toEqual([{ w: 100, h: 60, fps: 12 }])
        // 3 entries with holds [1,3,1] -> 5 appends, each a composited blend.
        expect(r.rec.appended.length).toBe(5)
        expect(r.rec.appended.every(t => t.startsWith("blend-"))).toBe(true)
        // Frame 1 (hold 3) appended 3x as the SAME composite.
        expect(r.rec.appended[1]).toBe(r.rec.appended[2])
        expect(r.rec.appended[2]).toBe(r.rec.appended[3])
        // Composites blend paper under the materialized frame.
        expect(r.rec.blends.every(x => x.base === "paper-1")).toBe(true)
        // Ownership: every decode + composite + the paper released.
        for (let i = 0; i < 3; i++) expect(r.rec.released.includes(`img-${i}`)).toBe(true)
        for (let i = 1; i <= 3; i++) expect(r.rec.released.includes(`blend-${i}`)).toBe(true)
        expect(r.rec.released.includes("paper-1")).toBe(true)

        expect(String(r.byKey("assetRef")).startsWith("assets/")).toBe(true)
        expect(r.byKey("bakeFrameCount")).toBe(5)
        expect(r.byKey("bakeFps")).toBe(12)
        expect(Number((r.byKey("bakeDurationSec") as number).toFixed(4))).toBe(Number((5 / 12).toFixed(4)))
        expect(r.byKey("bakeSourceRevision")).toBe(5)
        expect(r.byKey("bakeUpstreamId")).toBe("u1")
        expect(r.writes.length).toBe(1)
    })

    test("frames under 48 px scale up to the writer before the paper goes under them (#1060 item 15)", async () => {
        const r = await runRender({ ...SRC_DESC, width: 30, height: 20 })
        // Opaque paper: scaled with the shape kept, never padded with black.
        expect(r.rec.createArgs).toEqual([{ w: 72, h: 48, fps: 12 }])
        expect(r.rec.resizes.length).toBe(3)
        expect(r.rec.resizes.every(x => x.w === 72 && x.h === 48)).toBe(true)
        expect(r.rec.blends.every(x => x.top.startsWith("resize-")), "each frame scaled before the paper").toBe(true)
        for (let i = 1; i <= 3; i++) expect(r.rec.released.includes(`resize-${i}`)).toBe(true)
        expect(r.byKey("width")).toBe(72)
        expect(r.byKey("height")).toBe(48)
    })

    test("no connection / empty source -> nothing rendered, nothing persisted", async () => {
        expectDialog({ kind: "alert", title: "Nothing to Render" })
        const a = await runRender(SRC_DESC, false)
        expect(a.persisted.length).toBe(0)
        expectDialog({ kind: "alert", title: "Nothing to Render" })
        const b = await runRender(null)
        expect(b.persisted.length).toBe(0)
    })
})

describe("autoImportFlipbookIfPristine (auto-fill on wire / bake complete)", () => {
    function runAuto(opts: {
        desc?: ImageArrayDesc | null
        provided?: ImageArrayDesc
        frames?: FlipbookFrame[]
        park?: boolean
        connected?: boolean
    } = {}) {
        clearPendingFlipbookFrames()
        const engineDesc = opts.desc === undefined ? SRC_DESC : opts.desc
        const persisted: Array<{ paramKey?: string; value?: unknown }> = []
        const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
        const docHandleRef = {
            current: { readAsset: () => new Uint8Array([1, 2]).buffer } as never,
        }
        const frames = opts.frames ?? [{ id: "frame-old", hold: 1 }]
        const graphRef = {
            current: {
                nodes: [
                    { id: "fba1", type: "flipbook", x: 0, y: 0, params: { width: 100, height: 60, frames, activeFrame: 0 } },
                    { id: "u1", type: "frameBaker", x: -100, y: 0, params: {} },
                ],
                connections: (opts.connected ?? true)
                    ? [{ id: "c", fromNodeId: "u1", fromPortId: "u1-out-frames", toNodeId: "fba1", toPortId: "fba1-in-frames" }]
                    : [],
            },
        }
        if (opts.park) setPendingFlipbookFrameBytes("fba1", "frame-old", new Uint8Array([9]).buffer)
        let auto: ((nodeId: string, d?: ImageArrayDesc) => void) | null = null
        function Probe() {
            const r = useFlipbookImport({
                graphRef: graphRef as never,
                dispatchGraphActionRef: dispatchGraphActionRef as never,
                docHandleRef,
                pipelineEngine: stubEngine(engineDesc),
            })
            auto = r.autoImportFlipbookIfPristine
            return null
        }
        mountWithProviders(<Probe />)
        auto!("fba1", opts.provided)
        flushAll()
        const types = persisted.map(p => (p as { type?: string }).type ?? "paramChange")
        const importAction = persisted.find(p => (p as { type?: string }).type === "importFlipbookFrames") as
            | { frames: FlipbookFrame[]; width: number; height: number; importedSourceRevision: number }
            | undefined
        clearPendingFlipbookFrames()
        return { persisted, types, importAction }
    }

    test("pristine + wired source: ONE composite import, dims kept on matching size", () => {
        const { types, importAction } = runAuto()
        expect(types).toEqual(["importFlipbookFrames"])
        expect(importAction!.width).toBe(100)
        expect(importAction!.height).toBe(60)
        expect(importAction!.importedSourceRevision).toBe(5)
        expect(importAction!.frames.length).toBe(3)
        expect(importAction!.frames.every(f => f.id !== "frame-old")).toBe(true)
    })

    test("parked bytes on the single frame (unhydrated content) -> refuses", () => {
        expect(runAuto({ park: true }).types).toEqual([])
    })

    test("more than one frame -> refuses (painted flipbooks keep import explicit)", () => {
        expect(runAuto({ frames: [{ id: "a", hold: 1 }, { id: "b", hold: 1 }] }).types).toEqual([])
    })

    test("empty / missing source -> silent no-op (no alert path)", () => {
        expect(runAuto({ desc: null }).types).toEqual([])
        expect(runAuto({ connected: false }).types).toEqual([])
    })

    test("provided descriptor with different dims: the ONE action adopts them (no split commits)", () => {
        const provided: ImageArrayDesc = { width: 32, height: 24, revision: 9, frames: [{ assetRef: "assets/z.png" }, { assetRef: "assets/z2.png" }] }
        const { types, importAction } = runAuto({ provided })
        expect(types).toEqual(["importFlipbookFrames"])
        expect(importAction!.width).toBe(32)
        expect(importAction!.height).toBe(24)
        expect(importAction!.importedSourceRevision).toBe(9)
    })
})
