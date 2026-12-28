// Volume envelope (#448 L1a) - clip-relative (t, v) points, lerp between,
// hold outside. THE RULE: with points, the Volume slider writes at the
// playhead; without, whole-clip (unchanged). Window edits (trim/split/merge)
// preserve the audible curve via synthetic boundary points; speed rescales
// point times proportionally. Envelope chrome renders on the selected pill
// only, points draggable, right-click deletes.

import React from "react"
import { describe, test, expect, mountTestHarness, click, rightClick, dragFromTo, getRect, elementExists, getText, settle } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import {
    volumeAtTime, setVolumePointAt, moveVolumePoint, removeVolumePoint, clearVolumeRamps,
    normalizeTimelineClips, splitClipAt, mergeClips, trimClipStart, trimClipEnd, setClipSpeed,
    findClip,
} from "../src/video"
import type { TimelineClip, TimelineTrack, VolumeRampPoint } from "../src/video"
import type { Graph } from "../src/node-graph/types"

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}
const ramps = (tracks: TimelineTrack[], id: string): VolumeRampPoint[] | undefined => findClip(tracks, id)?.clip.volumeRamps
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol

describe("Volume envelope (#448): evaluator + point ops", () => {
    const base = () => [{ clips: [tclip("c1", 0, 4)] }] as TimelineTrack[]

    test("volumeAtTime: flat without ramps; hold outside; lerp between", () => {
        expect(volumeAtTime(tclip("x", 0, 4, { volume: 0.5 }), 2)).toBe(0.5)
        const c = tclip("x", 0, 4, { volumeRamps: [{ t: 1, v: 1 }, { t: 3, v: 0.2 }] })
        expect(volumeAtTime(c, 0)).toBe(1)          // hold before
        expect(volumeAtTime(c, 4)).toBe(0.2)        // hold after
        expect(near(volumeAtTime(c, 2), 0.6)).toBe(true)   // midpoint lerp
    })

    test("setVolumePointAt adds sorted; a second write at the same time UPDATES", () => {
        let t = setVolumePointAt(base(), "c1", 3, 0.2)!
        t = setVolumePointAt(t, "c1", 1, 1.0)!
        expect(ramps(t, "c1")).toEqual([{ t: 1, v: 1 }, { t: 3, v: 0.2 }])
        t = setVolumePointAt(t, "c1", 3.001, 0.8)!   // within the 5 ms merge window
        expect(ramps(t, "c1")!.length).toBe(2)
        expect(near(ramps(t, "c1")![1].v, 0.8)).toBe(true)
    })

    test("moveVolumePoint clamps between neighbors; remove middle / remove last clears", () => {
        let t = setVolumePointAt(base(), "c1", 1, 1)!
        t = setVolumePointAt(t, "c1", 2, 0.5)!
        t = setVolumePointAt(t, "c1", 3, 1.5)!
        t = moveVolumePoint(t, "c1", 1, 0.2, 0.4)!    // tries to cross left neighbor
        expect(ramps(t, "c1")![1].t > 1).toBe(true)   // clamped after t=1
        t = removeVolumePoint(t, "c1", 1)!
        expect(ramps(t, "c1")!.length).toBe(2)
        t = removeVolumePoint(t, "c1", 1)!
        t = removeVolumePoint(t, "c1", 0)!
        expect(ramps(t, "c1")).toBe(undefined)        // last removal clears the field
        expect(clearVolumeRamps(t, "c1")).toBe(null)  // already clear -> no-op
    })

    test("normalizeTimelineClips sanitizes out-of-range points; same-ref no-op", () => {
        const dirty: TimelineTrack[] = [{ clips: [tclip("c1", 0, 2, { volumeRamps: [{ t: 5, v: 3 }, { t: -1, v: 1 }] })] }]
        const norm = normalizeTimelineClips(dirty)
        const pts = ramps(norm, "c1")!
        expect(pts.every(p => p.t >= 0 && p.t <= 2 && p.v <= 2)).toBe(true)
        expect(normalizeTimelineClips(norm)).toBe(norm)
    })
})

describe("Volume envelope (#448): window edits preserve the curve", () => {
    const withEnv = () => setVolumePointAt(setVolumePointAt(
        [{ clips: [tclip("c1", 0, 4), tclip("c2", 4, 2, { sourceIn: 4 })] }] as TimelineTrack[],
        "c1", 1, 1)!, "c1", 3, 0.2)!

    test("split: both halves reproduce the original envelope exactly", () => {
        const orig = findClip(withEnv(), "c1")!.clip
        const split = splitClipAt(withEnv(), "c1", 2)!
        const first = findClip(split, "c1")!.clip
        const second = split[0].clips[1]
        for (const t of [0, 0.5, 1, 1.5, 1.99]) {
            expect(near(volumeAtTime(first, t), volumeAtTime(orig, t), 1e-3)).toBe(true)
        }
        for (const t of [0.01, 0.5, 1, 1.5, 2]) {
            expect(near(volumeAtTime(second, t), volumeAtTime(orig, 2 + t), 1e-3)).toBe(true)
        }
    })

    test("merge: a flat right side contributes its volume as held points", () => {
        // c1 has the envelope; c2 is flat at 0.5. Merge needs same source +
        // contiguity: c1 consumes source 0..4, c2 sourceIn 4 (contiguous).
        let t = withEnv()
        t = t.map(tr => ({ ...tr, clips: tr.clips.map(c => (c.id === "c2" ? { ...c, volume: 0.5 } : c)) }))
        const merged = mergeClips(t, "c1", "c2")!
        const m = findClip(merged, "c1")!.clip
        expect(near(volumeAtTime(m, 1), 1, 1e-3)).toBe(true)
        expect(near(volumeAtTime(m, 5), 0.5, 1e-3)).toBe(true)   // former c2 territory
    })

    test("start-trim keeps the curve at its absolute position; end-trim pins the boundary", () => {
        const orig = findClip(withEnv(), "c1")!.clip
        const startTrimmed = trimClipStart(withEnv(), "c1", 1.5)!
        const st = findClip(startTrimmed, "c1")!.clip
        for (const t of [0, 0.5, 1.5, 2.49]) {
            expect(near(volumeAtTime(st, t), volumeAtTime(orig, 1.5 + t), 1e-3)).toBe(true)
        }
        const endTrimmed = trimClipEnd(withEnv(), "c1", 2)!
        const et = findClip(endTrimmed, "c1")!.clip
        expect(near(volumeAtTime(et, 2), volumeAtTime(orig, 2), 1e-3)).toBe(true)
    })

    test("speed change rescales point times proportionally", () => {
        const fast = setClipSpeed(withEnv(), "c1", 2)!    // duration 4 -> 2
        const pts = ramps(fast, "c1")!
        expect(near(pts[0].t, 0.5)).toBe(true)
        expect(near(pts[1].t, 1.5)).toBe(true)
    })
})

// UI: the playhead rule + envelope chrome

function rampGraph(): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 520, height: 260,
            label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: {
                width: 1280, height: 720, fps: 30,
                tracks: [{ clips: [tclip("c1", 0, 4)] }],
            } as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}

const rampsDebug = () => getText("timeline-debug-volramps-vt1")

describe("Volume envelope (#448): t=0 handle vs trim hot zone (hit priority)", () => {
    test("a t=0 point wins the hit inside its rect; the edge strip still trims elsewhere", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<NodeGraphWithProviders initialGraph={rampGraph()} />)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-volpoint-vt1')", () => elementExists("timeline-inspector-volpoint-vt1"))

        // Playhead at 0 -> the armed point lands at t=0: THE collision case.
        // Its handle overlaps the left trim hot zone; the keyframe chrome now
        // renders AFTER the trim handles (document-order hit priority), so the
        // point answers inside its own rect - the NLE convention.
        click("timeline-inspector-volpoint-vt1")
        expect(rampsDebug()).toBe("c1:0.00@1.00")
        rightClick("timeline-volpoint-c1-0")
        expect(rampsDebug()).toBe("none")

        // Trim still works on the strip AWAY from the handle: re-arm the t=0
        // point (its handle sits at the envelope line, mid-height at v=1),
        // then drag the strip near the pill TOP edge.
        click("timeline-inspector-volpoint-vt1")
        const r = getRect("timeline-clip-c1")
        dragFromTo(r.x + 2, r.y + 3, r.x + 40, r.y + 3)
        const after = getRect("timeline-clip-c1")
        expect(after.x > r.x + 10).toBe(true)                     // start trimmed rightward
        expect(rampsDebug().startsWith("c1:0.00@")).toBe(true)    // curve held at the new boundary
    })
})

describe("Volume envelope (#448): Inspector flow + pill chrome", () => {
    test("add point at playhead, slider writes at playhead, chrome drags, clear", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(<NodeGraphWithProviders initialGraph={rampGraph()} />)
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        expect(rampsDebug()).toBe("none")

        // Select the clip + open the Inspector.
        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-volpoint-vt1')", () => elementExists("timeline-inspector-volpoint-vt1"))

        // The diamond-plus INK centering is NOT pinned here any more, and the
        // reason is the point rather than a concession.
        //
        // This glyph sits at y~826 (measured), below the 800px readback
        // framebuffer. It was already skipped on Windows for exactly that
        // reason - `setWindowSize` grows layout and hit-testing but NOT the
        // readback surface - and it only ever ran on the Mac because the Mac
        // test window was the whole visible screen. Pinning both test windows
        // to 1280x800 (2026-09-17) makes the two platforms agree, and the thing
        // they now agree on is that this pixel is off the surface. A
        // `!isWindowsPlatform()` guard here would skip on BOTH and read green
        // while testing nothing, which is the worst outcome available.
        //
        // The property itself is covered, unguarded and on both platforms, by
        // the twin at video-timeline-transform-keys.test.tsx:153 - the same
        // `inkCenterOffset(...) <= 1.5` on the tkey button, which sits at y~338
        // and is inside the surface. The rest of THIS flow drives the envelope
        // through hit-testing and debug-text reads, which are layout coords and
        // run everywhere.

        // Arm: pin the current value at the playhead (t=0, v=1).
        click("timeline-inspector-volpoint-vt1")
        expect(rampsDebug()).toBe("c1:0.00@1.00")

        // The slider now writes AT the playhead: drag it low -> the t=0 point
        // updates (still ONE point).
        const slider = getRect("timeline-inspector-volume-vt1")
        dragFromTo(slider.x + slider.width * 0.9, slider.y + slider.height / 2,
                   slider.x + slider.width * 0.25, slider.y + slider.height / 2)
        const one = rampsDebug()
        expect(one.startsWith("c1:0.00@")).toBe(true)
        expect(one.includes(",")).toBe(false)   // still a single point

        // Move the playhead into the clip (click the ruler middle) and pin a
        // SECOND point there - its handle sits mid-pill, clear of the left
        // trim hot zone (a t=0 handle overlaps it; learned the hard way).
        const ruler = getRect("timeline-ruler-vt1")
        click("timeline-ruler-vt1")   // clicks the center -> playhead mid-timeline
        await settle("parseFloat(getText('timeline-debug-playhead-vt1')) > 0.3", () => parseFloat(getText("timeline-debug-playhead-vt1")) > 0.3)
        void ruler
        click("timeline-inspector-volpoint-vt1")
        expect(elementExists("timeline-volpoint-c1-1")).toBe(true)

        // Drag the mid-pill handle UP (gain toward 2) -> its v grows.
        const before1 = parseFloat(rampsDebug().split("+")[1].split("@")[1])
        const h = getRect("timeline-volpoint-c1-1")
        dragFromTo(h.x + 5, h.y + 5, h.x + 5, h.y - 10)
        const after1 = parseFloat(rampsDebug().split("+")[1].split("@")[1])
        expect(after1 > before1).toBe(true)

        // Right-click deletes that point.
        rightClick("timeline-volpoint-c1-1")
        expect(rampsDebug().includes("+")).toBe(false)

        // Clear from the Inspector -> back to flat.
        expect(elementExists("timeline-inspector-volclear-vt1")).toBe(true)
        click("timeline-inspector-volclear-vt1")
        expect(rampsDebug()).toBe("none")
    })
})
