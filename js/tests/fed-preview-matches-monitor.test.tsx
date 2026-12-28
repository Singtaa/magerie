// A paused fed preview shows the frame the Monitor plays (#1060):
// Levels at Input White 0.30 read 143,147,143 in its preview and
// 123,124,123 on the Monitor, from a source of 38. The preview's kept frame
// came from the thumbnail decode, which colour-converted the clip (its Rec.709
// tag to the display's space: shadows lift, greens lean), while the session,
// the frame reader and export hand over the decoder's RGB as is. One decode,
// one picture.

import React, { useRef } from "react"
import { test, expect, describeIf, mountTestHarness, settle, skip, missing, getRect, pixelAt, flushAll, advanceFrames, elementExists, readTexture } from "./framework"
import { writeTestVideo, previewPixel } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { isGPUAvailable, usePipeline } from "../src/pipeline"
import type { ExecutableNode, UsePipelineResult } from "../src/pipeline"
import { createGraphNode, NodePreview } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { ContextMenuProvider, View } from "../src/components"
import { useLiveFrameService } from "../src/app"
import type { Connection } from "../src/graph-model"
import { carbonColors } from "../src/theme"

const W = 64
const H = 48
const FPS = 8
/** A dark, coloured ground (where the conversion shows most) with a white
 *  stripe on the right: a textured clip whose centre is the ground. */
const GROUND: [number, number, number] = [38, 60, 90]

async function texturedClip(): Promise<string> {
    const rgba = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const c = x >= W - 8 ? [255, 255, 255] : GROUND
            rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255
        }
    }
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-fed-colour")
    magerie.fs.mkdir(dir, true)
    return writeTestVideo(magerie.fs.join(dir, `ground-${Date.now()}.mp4`), rgba, { width: W, height: H, fps: FPS, frames: 2 * FPS })
}

const near = (a: number[], b: number[], tol: number) => a.every((v, k) => Math.abs(v - b[k]) <= tol)
const show = (p: number[]) => p.slice(0, 3).join(",")
/** The empty preview (#424242 on Carbon). */
const BACKGROUND = [1, 3, 5].map(i => parseInt(carbonColors.imageNodeBackground.slice(i, i + 2), 16))

describeIf(isGPUAvailable(), "one decode, one picture", () => {
    test("the thumbnail decode gives the frame reader's pixels", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const path = await texturedClip()
        const thumb = await new Promise<{ textureId: string; width: number; height: number } | null>(r => magerie.video.thumbnail(path, 0.5, W, r))
        const reader = magerie.video.createFrameReader(path, 0)
        if (!reader) return skip(missing("frame-reader"))
        const read = await new Promise<{ textureId: string; width: number; height: number } | null>(r => magerie.video.readFrameUpTo(reader, 0.5, r))
        magerie.video.closeFrameReader(reader)
        try {
            expect(!!thumb && !!read, "both decoded").toBe(true)
            const at = (id: string) => { const p = readTexture(id).at(W / 4, H / 2); return [p.r, p.g, p.b] }
            const a = at(thumb!.textureId)
            const b = at(read!.textureId)
            expect(near(a, b, 1), `thumbnail ${show(a)} vs frame reader ${show(b)}`).toBe(true)
            // Liveness: the decode is the ground, not black.
            expect(near(b, GROUND, 6), `frame reader ${show(b)} vs ground ${show(GROUND)}`).toBe(true)
        } finally {
            if (thumb) magerie.gpu!.releaseTexture(thumb.textureId)
            if (read) magerie.gpu!.releaseTexture(read.textureId)
        }
    })
})

const link = (id: string, from: string, fromPort: string, to: string, toPort: string): Connection =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

let boardPipe: UsePipelineResult | null = null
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

/** The screen at the centre of an element's rect. */
function centre(testID: string): number[] {
    const r = getRect(testID)
    const p = pixelAt(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
    return [p.r, p.g, p.b]
}

describeIf(isGPUAvailable(), "a fed Levels preview and its Monitor", () => {
    for (const inputWhite of [0.30, 0.61]) {
        test(`at Input White ${inputWhite}: the preview shows the Monitor's frame`, async () => {
            if (!magerie.video.isAvailable()) return skip(missing("video"))
            const path = await texturedClip()
            magerie.setWindowSize(1200, 800)
            const graph: Graph = {
                nodes: [
                    createGraphNode({ type: "videoProxy", id: "proxy", x: 40, y: 60, params: {
                        sourcePath: path, sourceGuid: "ground", duration: 2, fps: FPS, width: W, height: H, rotation: 0, hasAudio: false, codec: "avc1",
                    } }),
                    createGraphNode({ type: "levels", id: "lv", x: 380, y: 60, params: { inputWhite } }),
                    createGraphNode({ type: "videoMonitor", id: "mon", x: 760, y: 60 }),
                ],
                connections: [link("c1", "proxy", "out-video", "lv", "in-image"), link("c2", "lv", "out-image", "mon", "in-video")],
            }
            mountTestHarness(<BoardRig graph={graph} />)
            flushAll()
            await boardPipe!.execute()
            advanceFrames(2)
            // Liveness: both show a picture, the filtered ground lifted well
            // above the source's 38. previewPixel reads only a drawn picture:
            // the empty preview (66,66,66) is above that bar.
            let preview: number[] = []
            let monitor: number[] = []
            const store = boardPipe!.playbackStore
            await settle("the preview and the Monitor both show the filtered ground", () => {
                const shown = previewPixel("lv")
                if (!shown || !elementExists("video-monitor-image-mon")) return false
                preview = shown.slice(0, 3)
                monitor = centre("video-monitor-image-mon")
                return preview[0] > 38 + 20 && monitor[0] > 38 + 20
            }, { budgetMs: 10000, intervalMs: 32, diagnose: () => ({
                previewImage: elementExists("node-preview-image-lv"),
                lvVideo: store.getSnapshot().nodeVideoOutputs.has("lv"),
                lvFedLive: store.fedLiveVideo("lv") !== undefined,
                preview: show(preview), monitor: show(monitor),
            }) })
            expect(near(preview, monitor, 1), `preview ${show(preview)} vs Monitor ${show(monitor)}`).toBe(true)
        })
    }
})

// The instrument itself, on an empty preview: the screen there is the
// background m73's Windows red read as a picture (imageNodeBackground), and
// previewPixel reads nothing, so a wait on it runs out instead of passing.
describeIf(isGPUAvailable(), "previewPixel on an empty preview", () => {
    test("reads nothing where the screen shows the empty background", async () => {
        mountTestHarness(
            <View style={{ position: "absolute", left: 40, top: 40 }}>
                <NodePreview nodeId="empty" size={96} />
            </View>,
        )
        flushAll()
        expect(elementExists("node-preview-empty"), "the preview is up").toBe(true)
        // Liveness: off the "No output" text, the screen is the background.
        const r = getRect("node-preview-empty")
        const p = pixelAt(Math.round(r.x + 12), Math.round(r.y + r.height - 12))
        const bg = BACKGROUND
        expect(near([p.r, p.g, p.b], bg, 1), `background ${show([p.r, p.g, p.b])} vs ${show(bg)}`).toBe(true)
        expect(previewPixel("empty")).toBe(undefined)
        let ranOut = false
        await settle("a picture in the empty preview", () => previewPixel("empty") !== undefined, { budgetMs: 100 })
            .catch(() => { ranOut = true })
        expect(ranOut, "the wait runs out").toBe(true)
    })
})
