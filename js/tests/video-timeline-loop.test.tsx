// Clip-level Loop (#477): the source wraps so a clip's right edge trims to
// any length. The loop LOWERS in the timeline executor into plain contiguous
// segments — the descriptor and both native engines never see the flag — so
// the pins here are (a) the pure lowering math, (b) the trim un-clamp, and
// (c) the executor emitting the lowered segments.

import { describe, test, expect } from "./framework"
import {
    trimClipEnd,
    rippleTrimClipEnd,
    setClipLoop,
    loopWrapTimes,
    expandLoopedTimelineClip,
} from "../src/video"
import type { TimelineClip, TimelineTrack, VideoTimelineParams } from "../src/video"
import { videoTimelineNode } from "../src/nodes"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"

function clip(id: string, start: number, dur: number, opts?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "g", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...opts }
}
function track(...clips: TimelineClip[]): TimelineTrack {
    return { clips }
}

describe("timelineOps - loop lowering (#477)", () => {
    test("non-looped clip passes through by reference", () => {
        const c = clip("a", 0, 5)
        const out = expandLoopedTimelineClip(c, 2)
        expect(out.length).toBe(1)
        expect(out[0]).toBe(c)
    })

    test("looped clip that fits one pass emits a plain loop-stripped copy", () => {
        const c = clip("a", 0, 1.5, { loop: true })
        const out = expandLoopedTimelineClip(c, 2)
        expect(out.length).toBe(1)
        expect(out[0].loop).toBe(undefined)
        expect(out[0].duration).toBe(1.5)
    })

    test("basic expansion: 1s source looped to 3.5s = 4 segments", () => {
        const c = clip("a", 10, 3.5, { loop: true })
        const out = expandLoopedTimelineClip(c, 1)
        expect(out.map(s => s.timelineStart)).toEqual([10, 11, 12, 13])
        expect(out.map(s => s.duration)).toEqual([1, 1, 1, 0.5])
        expect(out.map(s => s.sourceIn)).toEqual([0, 0, 0, 0])
        expect(out.every(s => s.loop === undefined)).toBe(true)
        // Segment ids derive from the clip id (unique per segment).
        expect(new Set(out.map(s => s.id)).size).toBe(4)
    })

    test("sourceIn offset: first pass is the source tail, later passes restart at 0", () => {
        const c = clip("a", 0, 3, { loop: true, sourceIn: 0.25 })
        const out = expandLoopedTimelineClip(c, 1)
        expect(out.map(s => s.duration)).toEqual([0.75, 1, 1, 0.25])
        expect(out.map(s => s.sourceIn)).toEqual([0.25, 0, 0, 0])
        expect(out.map(s => s.timelineStart)).toEqual([0, 0.75, 1.75, 2.75])
    })

    test("speed: 2x over a 1s source wraps every 0.5 timeline seconds", () => {
        const c = clip("a", 0, 2, { loop: true, speed: 2 })
        const out = expandLoopedTimelineClip(c, 1)
        expect(out.length).toBe(4)
        expect(out.every(s => Math.abs(s.duration - 0.5) < 1e-9)).toBe(true)
    })

    test("fades + transition ride the boundary segments only", () => {
        const c = clip("a", 0, 3, {
            loop: true, fadeInSec: 0.2, fadeOutSec: 0.3,
            transitionOut: { type: "dissolve", durationSec: 0.4 },
        })
        const out = expandLoopedTimelineClip(c, 1)
        expect(out.length).toBe(3)
        expect(out[0].fadeInSec).toBe(0.2)
        expect(out[0].fadeOutSec).toBe(undefined)
        expect(out[0].transitionOut).toBe(undefined)
        expect(out[1].fadeInSec).toBe(undefined)
        expect(out[1].fadeOutSec).toBe(undefined)
        expect(out[2].fadeInSec).toBe(undefined)
        expect(out[2].fadeOutSec).toBe(0.3)
        expect(out[2].transitionOut!.durationSec).toBe(0.4)
    })

    test("full-span volume ramp slices continuously across segments", () => {
        // A linear 0 -> 1 ramp over the whole 2s looped span of a 1s source:
        // segment 1's boundary values pin the curve at t=1 (0.5) and t=2 (1).
        const c = clip("a", 0, 2, { loop: true, volumeRamps: [{ t: 0, v: 0 }, { t: 2, v: 1 }] })
        const out = expandLoopedTimelineClip(c, 1)
        expect(out.length).toBe(2)
        const seg1 = out[1].volumeRamps!
        expect(Math.abs(seg1[0].t - 0) < 1e-9).toBe(true)
        expect(Math.abs(seg1[0].v - 0.5) < 1e-6).toBe(true)
        expect(Math.abs(seg1[seg1.length - 1].t - 1) < 1e-9).toBe(true)
        expect(Math.abs(seg1[seg1.length - 1].v - 1) < 1e-6).toBe(true)
    })

    test("degenerate spans never expand", () => {
        const c = clip("b", 0, 5, { loop: true })
        expect(expandLoopedTimelineClip(c, undefined).length).toBe(1)
        expect(expandLoopedTimelineClip(c, 0).length).toBe(1)
    })
})

describe("timelineOps - loop trim + toggle (#477)", () => {
    test("trimClipEnd ignores the source clamp for looped clips", () => {
        const looped = [track(clip("a", 0, 1, { loop: true }))]
        const plain = [track(clip("b", 0, 1))]
        expect(trimClipEnd(looped, "a", 10, 2)![0].clips[0].duration).toBe(10)
        expect(trimClipEnd(plain, "b", 10, 2)![0].clips[0].duration).toBe(2)
    })

    test("rippleTrimClipEnd ignores the source clamp for looped clips", () => {
        const looped = [track(clip("a", 0, 1, { loop: true }), clip("z", 1, 1))]
        const out = rippleTrimClipEnd(looped, "a", 10, 2)!
        expect(out[0].clips[0].duration).toBe(10)
        expect(out[0].clips[1].timelineStart).toBe(10)
    })

    test("setClipLoop off re-clamps an extended clip to the source tail", () => {
        const tracks = [track(clip("a", 0, 10, { loop: true, sourceIn: 0.5 }))]
        const out = setClipLoop(tracks, "a", false, () => 2)!
        expect(out[0].clips[0].loop).toBe(undefined)
        expect(out[0].clips[0].duration).toBe(1.5)   // (2 - 0.5) / 1
    })

    test("setClipLoop rejects no-op toggles", () => {
        const plain = [track(clip("b", 0, 2))]
        expect(setClipLoop(plain, "b", false)).toBe(null)
    })

    test("loopWrapTimes: wrap positions honor sourceIn and speed", () => {
        expect(loopWrapTimes(clip("a", 0, 3.5, { loop: true }), 1)).toEqual([1, 2, 3])
        expect(loopWrapTimes(clip("a", 0, 3, { loop: true, sourceIn: 0.25 }), 1)).toEqual([0.75, 1.75, 2.75])
        expect(loopWrapTimes(clip("a", 0, 1.4, { loop: true, speed: 2 }), 1)).toEqual([0.5, 1])
        expect(loopWrapTimes(clip("a", 0, 5), 1)).toEqual([])
    })
})

// Executor lowering

function videoInput(guid: string, durationSec: number, path = `/tmp/${guid}.mp4`): NodeOutput {
    return {
        type: "video",
        descriptor: {
            width: 64, height: 36, fps: 8, duration: durationSec,
            tracks: [{ clips: [{ sourceRef: { path, guid }, timelineStart: 0, duration: durationSec, sourceIn: 0, speed: 1 }] }],
        },
    }
}

function makeContext(inputs: Record<string, NodeOutput | null>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "vt-loop-test",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => {},
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 1024, height: 1024 },
        time: 0,
        isPlaying: false,
        getState: <T,>(key: string): T | undefined => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T): void => { state.set(key, value) },
        getNodeState: <T,>(_nodeId: string, key: string): T | undefined => state.get(key) as T | undefined,
        setNodeState: <T,>(_nodeId: string, key: string, value: T): void => { state.set(key, value) },
        gpu: undefined as unknown as ExecutionContext["gpu"],
    }
}

describe("videoTimeline executor - loop lowering (#477)", () => {
    test("a looped clip bakes as plain contiguous segments; descriptor carries no loop", async () => {
        const params: VideoTimelineParams = {
            width: 640, height: 360, fps: 24,
            tracks: [{
                clips: [{
                    id: "c1", sourceGuid: "gA",
                    timelineStart: 0, duration: 5, sourceIn: 0, speed: 1,
                    loop: true, fadeInSec: 0.25, fadeOutSec: 0.5,
                }],
            }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA", 2) })))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") throw new Error("type guard")
        const clips = out.descriptor.tracks[0].clips
        expect(clips.length).toBe(3)   // 2s + 2s + 1s covers the 5s window
        expect(clips.map(c => c.timelineStart)).toEqual([0, 2, 4])
        expect(clips.map(c => c.duration)).toEqual([2, 2, 1])
        expect(clips.map(c => c.sourceIn)).toEqual([0, 0, 0])
        expect(clips.every(c => (c as { loop?: boolean }).loop === undefined)).toBe(true)
        expect(clips.every(c => c.sourceRef.guid === "gA")).toBe(true)
        // Entrance/exit fades ride the boundary segments only.
        expect(clips[0].fadeInSec).toBe(0.25)
        expect(clips[0].fadeOutSec).toBe(undefined)
        expect(clips[2].fadeInSec).toBe(undefined)
        expect(clips[2].fadeOutSec).toBe(0.5)
        // Composition duration covers the looped window.
        expect(out.descriptor.duration).toBe(5)
    })

    test("old docs without loop emit byte-identical clips", async () => {
        const params: VideoTimelineParams = {
            width: 640, height: 360, fps: 24,
            tracks: [{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA", 2) })))[0].output
        if (out.type !== "video") throw new Error("type guard")
        expect(out.descriptor.tracks[0].clips.length).toBe(1)
        const c = out.descriptor.tracks[0].clips[0]
        expect(c.timelineStart).toBe(0)
        expect(c.duration).toBe(2)
        expect((c as { loop?: boolean }).loop).toBe(undefined)
    })
})
