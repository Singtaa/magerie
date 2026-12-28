// Timelapse in-place playback (#819 item 2): the node plays its baked video
// through the shared useVideoPlaybackSession hook in its lazy mode, as Video
// Render does (video-render.test.tsx pins that one). Play opens a fresh, so
// from-0, looping session and plays it; Stop destroys it and the preview
// leaves the session texture; unmount destroys a live one. Stubbed engine:
// the real native loop is pinned in video-render-loop-e2e.test.tsx.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountWithProviders, flushAll, click, getRect, elementExists, pointerSequence } from "./framework"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { videoTimelapseNode } from "../src/nodes"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { GraphNode } from "../src/node-graph/types"

const DESC = JSON.stringify({ width: 64, height: 48, fps: 30, duration: 2, tracks: [] })

function bakedTimelapse(): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height,
        label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), assetRef: "assets/baked", width: 64, height: 48, bakeDurationSec: 2 },
    } as unknown as GraphNode
}

function stubVideo(calls: string[]): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => { calls.push("create"); return "sess1" }
    v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 2, playing: true })
    v.setSessionVolume = () => {}
    v.play = () => { calls.push("play") }
    v.pause = () => { calls.push("pause") }
    v.seek = () => { calls.push("seek") }
    v.seekAndPlay = () => { calls.push("seekplay") }
    v.setLooping = (_id: string, on: boolean) => { calls.push(on ? "loop-on" : "loop-off") }
    v.setDescriptor = () => { calls.push("set") }
    v.destroySession = () => { calls.push("destroy") }
    return () => { Object.assign(v, saved) }
}

describe("Timelapse in-place playback through the shared session hook (#819)", () => {
    test("Play opens a fresh looping session and plays it; Stop destroys it; unmount destroys a live one", () => {
        const calls: string[] = []
        const restore = stubVideo(calls)
        try {
            const store = new PlaybackStore()
            store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["tl1", DESC]]) })
            mountWithProviders(
                <VideoTimelapseNode node={bakedTimelapse()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
            )
            flushAll()
            const b = getRect("node-tl1")
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })   // hover the preview
            flushAll()
            expect(elementExists("timelapse-play-tl1")).toBe(true)
            expect(calls.join(",")).toBe("")                                   // no session until Play

            click("timelapse-play-tl1"); flushAll()
            expect(calls.join(",")).toBe("create,loop-on,play")
            expect(elementExists("timelapse-play-image-tl1")).toBe(true)

            click("timelapse-play-tl1"); flushAll()                             // Stop
            expect(calls.join(",")).toBe("create,loop-on,play,destroy")
            expect(elementExists("timelapse-play-image-tl1")).toBe(false)

            click("timelapse-play-tl1"); flushAll()                             // Play again: a new session
            expect(calls.filter(c => c === "create").length).toBe(2)
            mountWithProviders(<View />); flushAll()
            expect(calls.filter(c => c === "destroy").length).toBe(2)
        } finally {
            mountWithProviders(<View />); flushAll()   // no session outlives the test, pass or fail
            restore()
        }
    })
})
