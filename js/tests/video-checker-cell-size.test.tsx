// The video previews' transparency checker has the board's one cell size,
// even for a video smaller than its preview.
//
// The Video Render preview and the Monitor sized the cell as if contain always
// scaled the video to the preview's size (previewCheckerCellSize(rasterMax,
// previewSize)), but contain never scales up. A video smaller than its box
// draws at real size, so its cells shrank with it: a 64 x 48 bake in the
// 216 px Render preview drew 4 px cells, a 64 x 36 comp in a 320-wide Monitor
// 2 px. Both now use containCheckerCellSize, the Image node's and node
// previews' rule (12 px on the board, 951b03c5b), which places the raster as
// contain does. A video larger than its box keeps the cells it had.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, click, elementExists, getRect, settle, pointerSequence, readRegion } from "./framework"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { PREVIEW_CHECKER_SCREEN_PX } from "../src/node-graph"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import { VideoRenderNode } from "../src/node-graph/video/VideoRenderNode"
import type { GraphNode } from "../src/node-graph/types"

/** Median run length (screen px) of the checker's light and dark cells along
 *  the row through the middle of `testID`'s rect, the partial runs at each
 *  end left out. */
function checkerCellPx(testID: string): number {
    const px = readRegion(testID)
    const y = Math.floor(px.height / 2)
    const kinds: string[] = []
    for (let x = 1; x < px.width - 1; x++) {
        const p = px.at(x, y)
        kinds.push(p.r > 230 ? "light" : p.r > 180 && p.r < 220 ? "dark" : "other")
    }
    const runs: number[] = []
    let start = 0
    for (let i = 1; i <= kinds.length; i++) {
        if (i === kinds.length || kinds[i] !== kinds[i - 1]) {
            if (start > 0 && i < kinds.length && kinds[start] !== "other") runs.push(i - start)
            start = i
        }
    }
    if (runs.length < 3) throw new Error(`${testID}: only ${runs.length} checker cells on the row: ${kinds.join(",")}`)
    runs.sort((a, b) => a - b)
    return runs[Math.floor(runs.length / 2)]
}

/** The cell, rounded to the checker's own size so a 1 px rasterising wobble
 *  does not count. */
const cellLabel = (px: number) => `cell ${Math.abs(px - PREVIEW_CHECKER_SCREEN_PX) <= 1 ? PREVIEW_CHECKER_SCREEN_PX : px} px`

/** A fully transparent session frame, so the whole video rect shows the checker. */
function transparentFrame(w: number, h: number): string {
    return magerie.gpu!.createTextureFromRGBA(new Uint8Array(w * h * 4), w, h) as unknown as string
}

function stubSession(textureId: string, duration: number): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => ({ textureId, time: 0, duration, playing: false })
    v.seek = () => {}; v.play = () => {}; v.pause = () => {}; v.seekAndPlay = () => {}
    v.setLooping = () => {}; v.setSessionVolume = () => {}
    return () => { Object.assign(v, saved) }
}

function storeWith(nodeId: string, descriptor: object): PlaybackStore {
    const store = new PlaybackStore()
    store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([[nodeId, JSON.stringify(descriptor)]]) })
    return store
}

describe("Video preview checker cells (one rule with the board)", () => {
    test("a Monitor showing a video smaller than its body draws board-sized cells", () => {
        const W = 64, H = 36
        const tex = transparentFrame(W, H)
        const restore = stubSession(tex, 2)
        try {
            const clip = {
                sourceRef: { path: "c.mp4", guid: "c", hasAudio: false, mattePath: "m.mp4" },
                timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false,
            }
            const node = {
                id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 320, height: 220, label: "Monitor",
                inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
                outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
                params: { transparencyGrid: true },
            } as unknown as GraphNode
            mountWithProviders(
                <VideoMonitorNode node={node} getScale={() => 1} isSelected
                    playbackStore={storeWith("vm1", { schemaVersion: 2, width: W, height: H, fps: 30, duration: 2, tracks: [{ clips: [clip] }] })}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}} />,
            )
            flushAll()
            expect(elementExists("video-monitor-image-vm1")).toBe(true)
            expect(cellLabel(checkerCellPx("video-monitor-image-vm1"))).toBe(cellLabel(PREVIEW_CHECKER_SCREEN_PX))
        } finally {
            mountWithProviders(<React.Fragment />)
            flushAll()
            restore()
            magerie.gpu!.releaseTexture(tex)
        }
    })

    test("a Video Render preview playing a matted bake smaller than the preview draws board-sized cells", async () => {
        const W = 64, H = 48
        const tex = transparentFrame(W, H)
        const restore = stubSession(tex, 3)
        try {
            const node = {
                id: "vr1", type: "videoRender", x: 40, y: 40, width: 240, height: 392, label: "Render",
                inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
                outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
                params: {
                    durationSec: 3, fps: 30, assetRef: "assets/baked", bakeMatteRef: "assets/baked-matte", sourceGuid: "g",
                    width: W, height: H, bakeDurationSec: 3, bakeFps: 30, bakeUpstreamId: "", lastBakeAt: 1,
                },
            } as unknown as GraphNode
            mountWithProviders(
                <VideoRenderNode node={node} getScale={() => 1} isSelected
                    playbackStore={storeWith("vr1", { schemaVersion: 2, width: W, height: H, fps: 30, duration: 3, tracks: [{ clips: [] }] })}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-vr1")
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })   // hover the preview
            flushAll()
            await settle("elementExists('video-render-play-vr1')", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
            click("video-render-play-vr1")
            flushAll()
            expect(elementExists("video-render-play-image-vr1")).toBe(true)
            expect(cellLabel(checkerCellPx("video-render-play-image-vr1"))).toBe(cellLabel(PREVIEW_CHECKER_SCREEN_PX))
        } finally {
            mountWithProviders(<React.Fragment />)
            flushAll()
            restore()
            magerie.gpu!.releaseTexture(tex)
        }
    })
})
