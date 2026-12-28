// A bake of a picture under H.264's 48 px floor (#1060, usability
// item 15). An opaque one scales up to the floor with its shape kept, as a
// fed filter's Render does: padding it would write black bars. One that
// carries alpha keeps its size inside a transparent margin (the writer pads,
// the matte clears the margin), so Image to Video's transparent margin stays.
// Image to Video and a Frame's Render here, on a stubbed writer over real
// textures; the Flipbook, Timelapse and Frames to Video cases sit with their
// bake suites.

import React from "react"
import { describeIf, test, expect, mountWithProviders, settle } from "./framework"
import { isGPUAvailable, PlaybackStore } from "../src/pipeline"
import { useNodeBakeHandlers } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph/types"
import { stagesLikeWrites } from "./test-helpers"

interface Written {
    exports: Array<{ w: number; h: number }>
    /** Each append's texture, with its size when appended. */
    appends: Array<{ tex: string; w: number; h: number }>
    files: string[]
}

/** The video writer, stubbed: it records sizes and finishes with a small
 *  real file per stream, which the bake embeds. */
function stubWriter(rec: Written): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-bake-scale-test")
    magerie.fs.mkdir(dir, true)
    let n = 0
    const append = (tex: string) => {
        const size = magerie.gpu!.getTextureSize(tex)
        rec.appends.push({ tex, w: size?.width ?? 0, h: size?.height ?? 0 })
        return true
    }
    v.capabilities = () => ({ playback: true, proxy: true, export: true })
    v.createFrameExport = (_path: string, w: number, h: number) => { rec.exports.push({ w, h }); return `fx-${rec.exports.length}` }
    v.appendFrameExport = (_id: string, tex: string) => append(tex)
    v.appendFrameExportSplit = (_color: string, _matte: string, tex: string) => append(tex)
    v.frameExportRoom = () => "room"
    v.finishFrameExport = (_id: string, onDone: (p: string) => void) => {
        const p = magerie.fs.join(dir, `bake-${Date.now()}-${++n}.mp4`)
        magerie.fs.writeFileBuffer(p, new Uint8Array([0, 1, 2, 3]).buffer)
        rec.files.push(p)
        onDone(p)
    }
    v.cancelFrameExport = () => {}
    return () => {
        Object.assign(v, saved)
        for (const p of rec.files) {
            try { magerie.fs.delete(p) } catch { /* embedded and gone */ }
        }
    }
}

/** A `width` x `height` red picture: opaque, or at half alpha (premultiplied). */
function picture(width: number, height: number, opaque: boolean): string {
    const px = opaque ? [255, 0, 0, 255] : [128, 0, 0, 128]
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) data.set(px, i)
    return magerie.gpu!.createTextureFromRGBA(data, width, height)
}

/** An engine that answers every read with `tex`. */
function engineShowing(tex: string, width: number, height: number) {
    return {
        setTime: () => {},
        invalidateTimeNodes: () => {},
        setIsPlaying: () => {},
        setFixedStepDt: () => {},
        execute: async () => {},
        getNodeOutput: () => ({ type: "image", handle: { isGPU: true, textureId: tex, width, height, id: "h", refCount: 1 } }),
    }
}

interface Baked {
    rec: Written
    byKey: (key: string) => unknown
}

async function bake(press: (handlers: { video: (id: string) => void; frame: (id: string) => void }) => void,
                    node: GraphNode | Record<string, unknown>, tex: string, width: number, height: number): Promise<Baked> {
    const rec: Written = { exports: [], appends: [], files: [] }
    const restore = stubWriter(rec)
    const persisted: Array<{ paramKey?: string; value?: unknown }> = []
    try {
        const engine = engineShowing(tex, width, height) as never
        const graphRef = { current: { nodes: [node], connections: [{ id: "c", fromNodeId: "up", fromPortId: "up-out-image", toNodeId: (node as GraphNode).id, toPortId: `${(node as GraphNode).id}-in-image` }] } }
        const dispatchGraphActionRef = { current: (a: { paramKey?: string; value?: unknown }) => persisted.push(a) }
        const docHandleRef = { current: stagesLikeWrites({ writeAsset: () => true, readAsset: () => null }) as never }
        const flag = { current: false }
        const noop = { current: () => {} }
        let handlers: { video: (id: string) => void; frame: (id: string) => void } | null = null
        function Probe() {
            const options = { pipelineEngine: engine, playbackStore: new PlaybackStore(), graphRef: graphRef as never, dispatchGraphActionRef: dispatchGraphActionRef as never, docHandleRef, isPlayingRef: flag, pauseRef: noop, playRef: noop }
            const all = useNodeBakeHandlers(options)
            handlers = { video: all.handleVideoRenderFromNode, frame: all.handleFrameStatesBakeFromNode }
            return null
        }
        mountWithProviders(<Probe />)
        press(handlers!)
        await settle("the bake persisted", () => persisted.some(p => p.paramKey === "assetRef"), { budgetMs: 3000 })
    } finally {
        restore()
    }
    return { rec, byKey: (k: string) => persisted.find(p => p.paramKey === k)?.value }
}

function imageToVideo(): Record<string, unknown> {
    return {
        id: "vr1", type: "videoRender", x: 0, y: 0, label: "Render",
        params: { durationSec: 0.5, fps: 4, assetRef: "", sourceGuid: "", width: 0, height: 0, lastBakeAt: 0 },
    }
}

function animatedFrame(backgroundColor: string): GraphNode {
    return createGraphNode({
        type: "vectorFrame", id: "vf1", x: 0, y: 0,
        params: {
            backgroundColor,
            states: [{ id: "s0", holdSec: 0.05, overrides: {} }, { id: "s1", holdSec: 0.05, overrides: {} }],
            activeState: 0,
        },
    })
}

describeIf(isGPUAvailable(), "a bake under 48 px scales when opaque, pads when it carries alpha (#1060 item 15)", () => {
    test("Image to Video of an opaque 64x36 picture writes 86x48, every frame scaled to it, the copies released", async () => {
        const tex = picture(64, 36, true)
        try {
            const r = await bake(h => h.video("vr1"), imageToVideo(), tex, 64, 36)
            expect(r.rec.exports, "one opaque stream, scaled to the floor with its shape kept").toEqual([{ w: 86, h: 48 }])
            expect(r.rec.appends.length).toBe(2)
            expect(r.rec.appends.every(a => a.w === 86 && a.h === 48), "every frame scaled to the writer").toBe(true)
            expect(r.rec.appends.some(a => a.tex === tex), "the picture itself, padded").toBe(false)
            expect(r.rec.appends.some(a => magerie.gpu!.hasTexture(a.tex)), "a scaled copy left alive").toBe(false)
            expect(r.byKey("width")).toBe(86)
            expect(r.byKey("height")).toBe(48)
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("Image to Video of a 30x20 picture with alpha keeps its size in a transparent 48x48 margin", async () => {
        const tex = picture(30, 20, false)
        try {
            const r = await bake(h => h.video("vr1"), imageToVideo(), tex, 30, 20)
            expect(r.rec.exports, "colour and matte, padded").toEqual([{ w: 48, h: 48 }, { w: 48, h: 48 }])
            expect(r.rec.appends.length).toBe(2)
            expect(r.rec.appends.every(a => a.tex === tex), "the picture itself, the writer pads it").toBe(true)
            expect(r.byKey("width")).toBe(48)
            expect(r.byKey("height")).toBe(48)
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("a Frame's Render over an opaque background at 64x36 writes 86x48 and records it", async () => {
        const tex = picture(64, 36, true)
        try {
            const r = await bake(h => h.frame("vf1"), animatedFrame("#ffffff"), tex, 64, 36)
            expect(r.rec.exports).toEqual([{ w: 86, h: 48 }])
            expect(r.rec.appends.length > 0 && r.rec.appends.every(a => a.w === 86 && a.h === 48), "every frame scaled to the writer").toBe(true)
            expect(r.rec.appends.some(a => magerie.gpu!.hasTexture(a.tex)), "a scaled copy left alive").toBe(false)
            expect(r.byKey("bakeWidth")).toBe(86)
            expect(r.byKey("bakeHeight")).toBe(48)
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("a Frame's Render over a clear background at 64x36 pads to 64x48 with its matte", async () => {
        const tex = picture(64, 36, false)
        try {
            const r = await bake(h => h.frame("vf1"), animatedFrame("transparent"), tex, 64, 36)
            expect(r.rec.exports).toEqual([{ w: 64, h: 48 }, { w: 64, h: 48 }])
            expect(r.rec.appends.length > 0 && r.rec.appends.every(a => a.tex === tex), "the picture itself, the writer pads it").toBe(true)
            expect(r.byKey("bakeWidth")).toBe(64)
            expect(r.byKey("bakeHeight")).toBe(48)
        } finally {
            magerie.gpu!.releaseTexture(tex)
        }
    })
})
