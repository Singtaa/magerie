// A looping clip's wrap marks stay quiet on a long clip.
//
// A full-height line at each place a looping clip's source starts over, from
// 4 px per pass up, made a fence of lines over a long clip's pictures. A wrap
// draws two short notches at the clip's top and bottom edge instead, and only
// while a pass is at least 24 px wide. Denser, the filmstrip shows the loop:
// each cell shows the pass it is in (filmstripCells `loop`), not the source's
// last frame after the first pass.

import React from "react"
import { describe, test, expect, mountTestHarness, settle, getRect, getText, elementExists } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { filmstripCells } from "../src/video"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"

/** A 2 s video source wired into a Timeline with two looping clips of it:
 *  c1 at speed 1 (a 2 s pass), c2 at speed 0.1 (a 20 s pass). */
function loopGraph(): { graph: Graph; store: PlaybackStore } {
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path: "/nope/loop-fake.mp4", guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = { ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vp1", desc]]) }
    store.update(snap)
    const graph: Graph = {
        nodes: [
            {
                id: "vp1", type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
                inputs: [], outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
                params: {
                    sourcePath: "/nope/loop-fake.mp4", sourceGuid: "gA",
                    duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
                    hasAudio: false, codec: "avc1", proxyRef: "", proxyEnabled: false, proxyHeight: 540,
                },
            } as unknown as Graph["nodes"][number],
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 520, height: 148, label: "Timeline",
                inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params: {
                    width: 1280, height: 720, fps: 30,
                    tracks: [
                        { clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 10, sourceIn: 0, speed: 1, loop: true }] },
                        { clips: [{ id: "c2", sourceGuid: "gA", timelineStart: 0, duration: 60, sourceIn: 0, speed: 0.1, loop: true }] },
                    ],
                },
            } as unknown as Graph["nodes"][number],
        ],
        connections: [{ id: "w1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" }],
    }
    return { graph, store }
}

describe("looping clip wrap marks", () => {
    test("a pass under 24 px draws no wrap marks; a wider one draws short edge notches, not full-height lines", async () => {
        magerie.setWindowSize(1400, 1200)
        const { graph, store } = loopGraph()
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} playbackStore={store} />)
        await settle("both clips laid out", () => getRect("timeline-clip-c1").width > 0 && getRect("timeline-clip-c2").width > 0)
        const pxPerSec = Number(getText("timeline-debug-pxpersec-vt1"))
        // The two regimes this pins: c1's pass sits between the old 4 px floor
        // and the new 24 px one, c2's is wide.
        const c1Pass = 2 * pxPerSec
        expect(`c1 pass ${c1Pass.toFixed(1)} px in [4, 24): ${c1Pass >= 4 && c1Pass < 24}`).toBe(`c1 pass ${c1Pass.toFixed(1)} px in [4, 24): true`)
        expect(`c2 pass ${(20 * pxPerSec).toFixed(1)} px >= 24: ${20 * pxPerSec >= 24}`).toBe(`c2 pass ${(20 * pxPerSec).toFixed(1)} px >= 24: true`)
        // Liveness: the wide clip marks its wraps, so the source length reached it.
        expect(elementExists("timeline-clip-loopwrap-c2")).toBe(true)

        expect(`dense loop marks: ${elementExists("timeline-clip-loopwrap-c1")}`).toBe("dense loop marks: false")
        const mark = getRect("timeline-clip-loopwrap-c2")
        const clip = getRect("timeline-clip-c2")
        expect(`mark ${mark.height.toFixed(0)} px of a ${clip.height.toFixed(0)} px clip is a notch: ${mark.height <= clip.height / 4}`)
            .toBe(`mark ${mark.height.toFixed(0)} px of a ${clip.height.toFixed(0)} px clip is a notch: true`)
        expect(mark.y).toBeLessThanOrEqual(clip.y + 1)
    })

    test("a looped clip's filmstrip shows the pass each cell is in, not the source's last frame", () => {
        // A 2 s source in 4 tiles, looped across 6 s of 400 px: cells past the
        // first pass go round again.
        const base = {
            clipW: 400, clipH: 40, srcDurSec: 2, sourceInSec: 0, windowSec: 6,
            tileAspect: 1, tileCount: 4, visibleLeft: 0, visibleRight: 400,
        }
        const looped = filmstripCells({ ...base, loop: true }).map(c => c.tileIndex)
        const plain = filmstripCells(base).map(c => c.tileIndex)
        // Not looping, a window past the source end still freezes on the last tile.
        expect(plain[plain.length - 1]).toBe(3)
        expect(looped.join(",")).toBe("0,1,3,0,1,2,3,1,2,3")
    })
})
