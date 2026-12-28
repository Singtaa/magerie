// Video Timeline data layer (Phase 3B, #410)
//
// Exhaustive unit coverage for the pure edit ops (timelineOps.ts) plus the
// videoTimeline node executor + registration. No timeline UI here (Phase 3C).

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import {
    EPS,
    findClip,
    computeCompositionDuration,
    placeClip,
    moveClip,
    deleteClip,
    trimClipStart,
    trimClipEnd,
    expandClipToFullSource,
    nudgeClip,
    rippleTrimClipEnd,
    rollEdit,
    splitClipAt,
    mergeClips,
    setClipSpeed,
    setClipVolume,
    setClipMuted,
    setTrackMuted,
    setTrackSolo,
    addTrack,
    normalizeKind,
    collectSnapCandidates,
    snapTime,
    detachAudio,
    rippleDeleteClip,
    insertTrackAt,
    removeTrackAt,
    setTrackEnabled,
    setClipFit,
    setClipTransform,
    setClipFades,
} from "../src/video"
import type { TimelineClip, TimelineTrack, VideoTimelineParams } from "../src/video"
import { videoTimelineNode, getNodeRegistry } from "../src/nodes"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"

// Fixtures

function clip(id: string, start: number, dur: number, opts?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "g", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...opts }
}
function track(...clips: TimelineClip[]): TimelineTrack {
    return { clips }
}
/** Deep snapshot for immutability checks. */
function snap(tracks: TimelineTrack[]): string {
    return JSON.stringify(tracks)
}

// placeClip

describe("timelineOps - placeClip", () => {
    test("inserts keeping sort", () => {
        const tracks = [track(clip("a", 4, 2))]
        const out = placeClip(tracks, 0, clip("b", 0, 2))
        expect(out).not.toBe(null)
        expect(out![0].clips.map(c => c.id)).toEqual(["b", "a"])
    })
    test("null on overlap", () => {
        const tracks = [track(clip("a", 0, 4))]
        expect(placeClip(tracks, 0, clip("b", 2, 2))).toBe(null)
    })
    test("null on out-of-range track", () => {
        expect(placeClip([track()], 3, clip("b", 0, 1))).toBe(null)
        expect(placeClip([track()], -1, clip("b", 0, 1))).toBe(null)
    })
    test("null on non-positive duration", () => {
        expect(placeClip([track()], 0, clip("b", 0, 0))).toBe(null)
    })
    test("exactly-touching edges are valid (EPS)", () => {
        const tracks = [track(clip("a", 0, 2))]
        expect(placeClip(tracks, 0, clip("b", 2, 2))).not.toBe(null)  // touches at t=2
    })
    test("does not mutate input", () => {
        const tracks = [track(clip("a", 4, 2))]
        const before = snap(tracks)
        placeClip(tracks, 0, clip("b", 0, 2))
        expect(snap(tracks)).toBe(before)
    })
})

// moveClip

describe("timelineOps - moveClip", () => {
    test("moves within a track", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 4, 2))]
        const out = moveClip(tracks, "b", 6)
        expect(out![0].clips.find(c => c.id === "b")!.timelineStart).toBe(6)
    })
    test("clamps negative start to 0", () => {
        const tracks = [track(clip("a", 5, 2))]
        expect(moveClip(tracks, "a", -3)![0].clips[0].timelineStart).toBe(0)
    })
    test("moves to another track", () => {
        const tracks = [track(clip("a", 0, 2)), track()]
        const out = moveClip(tracks, "a", 0, 1)
        expect(out![0].clips.length).toBe(0)
        expect(out![1].clips[0].id).toBe("a")
    })
    test("null when target overlaps", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 4, 2))]
        expect(moveClip(tracks, "a", 3)).toBe(null)  // would overlap b [4,6)
    })
    test("null for unknown clip / out-of-range track", () => {
        const tracks = [track(clip("a", 0, 2))]
        expect(moveClip(tracks, "zzz", 0)).toBe(null)
        expect(moveClip(tracks, "a", 0, 5)).toBe(null)
    })
    test("does not mutate input", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 4, 2))]
        const before = snap(tracks)
        moveClip(tracks, "b", 6)
        expect(snap(tracks)).toBe(before)
    })
})

// deleteClip

describe("timelineOps - deleteClip", () => {
    test("removes the clip", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 4, 2))]
        expect(deleteClip(tracks, "a")![0].clips.map(c => c.id)).toEqual(["b"])
    })
    test("null when unknown", () => {
        expect(deleteClip([track()], "x")).toBe(null)
    })
})

// trimClipStart

describe("timelineOps - trimClipStart", () => {
    test("shrinks from the left; source END stays put", () => {
        const tracks = [track(clip("a", 0, 4, { sourceIn: 0, speed: 1 }))]
        const out = trimClipStart(tracks, "a", 1)
        const a = out![0].clips[0]
        expect(a.timelineStart).toBe(1)
        expect(a.duration).toBe(3)
        expect(a.sourceIn).toBe(1)
        expect(a.sourceIn + a.duration * a.speed).toBe(4)  // source end invariant (was 0 + 4)
    })
    test("clamps to the previous clip's end", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 3, 3, { sourceIn: 5 }))]
        const out = trimClipStart(tracks, "b", 1)  // 1 < prevEnd 2
        expect(out![0].clips[1].timelineStart).toBe(2)
    })
    test("clamps so sourceIn stays >= 0", () => {
        const tracks = [track(clip("a", 5, 2, { sourceIn: 1, speed: 1 }))]
        const out = trimClipStart(tracks, "a", 3)  // would need sourceIn -1
        const a = out![0].clips[0]
        expect(a.sourceIn).toBe(0)
        expect(a.timelineStart).toBe(4)  // where sourceIn hits 0
    })
    test("null for unknown clip", () => {
        expect(trimClipStart([track()], "x", 1)).toBe(null)
    })
})

// trimClipEnd

describe("timelineOps - trimClipEnd", () => {
    test("extends to the right", () => {
        const tracks = [track(clip("a", 0, 2))]
        expect(trimClipEnd(tracks, "a", 5)![0].clips[0].duration).toBe(5)
    })
    test("clamps to the next clip start", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 4, 2))]
        expect(trimClipEnd(tracks, "a", 10)![0].clips[0].duration).toBe(4)  // end clamped to 4
    })
    test("clamps to maxSourceDuration", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 1, speed: 1 }))]
        // source tail = sourceIn(1) + duration*speed <= 3 -> duration <= 2.
        expect(trimClipEnd(tracks, "a", 10, 3)![0].clips[0].duration).toBe(2)
    })
    test("null for unknown clip", () => {
        expect(trimClipEnd([track()], "x", 5)).toBe(null)
    })
})

// splitClipAt / mergeClips (round-trip)

describe("timelineOps - split + merge", () => {
    test("split produces two abutting clips; second sourceIn advanced", () => {
        const tracks = [track(clip("a", 0, 4, { sourceIn: 2, speed: 2 }))]
        const out = splitClipAt(tracks, "a", 1)
        const [first, second] = out![0].clips
        expect(first.id).toBe("a")
        expect(first.duration).toBe(1)
        expect(second.id).not.toBe("a")
        expect(second.timelineStart).toBe(1)
        expect(second.duration).toBe(3)
        expect(second.sourceIn).toBe(2 + 1 * 2)  // sourceIn + firstDuration*speed
    })
    test("null when split point is outside the clip", () => {
        const tracks = [track(clip("a", 2, 4))]
        expect(splitClipAt(tracks, "a", 2)).toBe(null)      // at start
        expect(splitClipAt(tracks, "a", 6)).toBe(null)      // at end
        expect(splitClipAt(tracks, "a", 1)).toBe(null)      // before
    })
    test("split then merge restores the original (modulo id)", () => {
        const original = clip("a", 0, 4, { sourceIn: 2, speed: 1.5, sourceGuid: "src" })
        const tracks = [track(original)]
        const split = splitClipAt(tracks, "a", 1.5)!
        const secondId = split[0].clips[1].id
        const merged = mergeClips(split, "a", secondId)!
        const m = merged[0].clips[0]
        expect(merged[0].clips.length).toBe(1)
        expect(m.id).toBe("a")
        expect(m.timelineStart).toBe(original.timelineStart)
        expect(m.duration).toBeCloseTo(original.duration, 6)
        expect(m.sourceIn).toBe(original.sourceIn)
        expect(m.speed).toBe(original.speed)
    })
    test("merge rejects across a 2*EPS timeline gap", () => {
        const a = clip("a", 0, 2, { sourceGuid: "s" })
        const b = clip("b", 2 + 2 * EPS, 2, { sourceIn: 2, sourceGuid: "s" })
        expect(mergeClips([track(a, b)], "a", "b")).toBe(null)
    })
    test("merge rejects mismatched guid / speed / non-adjacent / cross-track / source gap", () => {
        const contiguous = (over?: Partial<TimelineClip>) => [
            track(clip("a", 0, 2, { sourceGuid: "s" }), clip("b", 2, 2, { sourceIn: 2, sourceGuid: "s", ...over })),
        ]
        expect(mergeClips(contiguous({ sourceGuid: "other" }), "a", "b")).toBe(null)  // guid
        expect(mergeClips(contiguous({ speed: 2 }), "a", "b")).toBe(null)             // speed
        expect(mergeClips(contiguous({ sourceIn: 5 }), "a", "b")).toBe(null)          // source gap
        expect(mergeClips(contiguous(), "b", "a")).toBe(null)                          // wrong order
        // Cross-track.
        const cross = [track(clip("a", 0, 2, { sourceGuid: "s" })), track(clip("b", 2, 2, { sourceIn: 2, sourceGuid: "s" }))]
        expect(mergeClips(cross, "a", "b")).toBe(null)
    })
    test("split does not mutate input", () => {
        const tracks = [track(clip("a", 0, 4))]
        const before = snap(tracks)
        splitClipAt(tracks, "a", 2)
        expect(snap(tracks)).toBe(before)
    })
})

// nudge + ripple + roll (timeline polish, #426 item 3)

describe("timelineOps - nudgeClip", () => {
    const tracks = [track(clip("a", 0, 1), clip("b", 2, 1), clip("c", 5, 1))]
    test("moves by delta; clamps flush against neighbors instead of no-oping", () => {
        expect(nudgeClip(tracks, "b", 0.5)![0].clips[1].timelineStart).toBe(2.5)
        expect(nudgeClip(tracks, "b", 10)![0].clips[1].timelineStart).toBe(4)   // c starts at 5
        expect(nudgeClip(tracks, "b", -10)![0].clips[1].timelineStart).toBe(1)  // a ends at 1
    })
    test("no room = unchanged; unknown = null", () => {
        expect(nudgeClip(tracks, "a", -1)).toBe(tracks)   // already at 0
        expect(nudgeClip(tracks, "x", 1)).toBe(null)
    })
})

describe("timelineOps - rippleTrimClipEnd", () => {
    test("shifts followers with the cut, gaps preserved (both directions)", () => {
        const tracks = [track(clip("a", 0, 4), clip("b", 5, 1), clip("c", 7, 1))]
        const shorter = rippleTrimClipEnd(tracks, "a", 2)![0].clips
        expect(shorter[0].duration).toBe(2)
        expect(shorter[1].timelineStart).toBe(3)
        expect(shorter[2].timelineStart).toBe(5)
        // Growing past b's OLD start is fine - b moves out of the way.
        const longer = rippleTrimClipEnd(tracks, "a", 6)![0].clips
        expect(longer[0].duration).toBe(6)
        expect(longer[1].timelineStart).toBe(7)
        expect(longer[2].timelineStart).toBe(9)
    })
    test("respects the source tail and re-clamps fades", () => {
        const tracks = [track(clip("a", 0, 4, { sourceIn: 1, fadeOutSec: 3 }), clip("b", 5, 1))]
        const out = rippleTrimClipEnd(tracks, "a", 10, 3)![0].clips   // maxSrc 3 -> dur 2
        expect(out[0].duration).toBe(2)
        expect(out[0].fadeOutSec).toBe(2)
        expect(out[1].timelineStart).toBe(3)
    })
    test("clamped-to-current end = unchanged; unknown = null", () => {
        const tracks = [track(clip("a", 0, 4))]
        expect(rippleTrimClipEnd(tracks, "a", 4)).toBe(tracks)
        expect(rippleTrimClipEnd(tracks, "x", 2)).toBe(null)
    })
})

describe("timelineOps - rollEdit", () => {
    test("moves the shared boundary in lockstep; total span + followers fixed", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 1 }), clip("b", 2, 2, { sourceIn: 3 }), clip("c", 5, 1))]
        const out = rollEdit(tracks, "a", "b", 2.5)![0].clips
        expect(out[0].duration).toBe(2.5)
        expect(out[1].timelineStart).toBe(2.5)
        expect(out[1].duration).toBe(1.5)
        expect(out[1].sourceIn).toBe(3.5)                        // right in-point advances
        expect(out[1].timelineStart + out[1].duration).toBe(4)   // right END fixed
        expect(out[2].timelineStart).toBe(5)                     // follower untouched
    })
    test("clamps: right sourceIn floor, left source tail, inside both clips", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 2, 2, { sourceIn: 0.5 }))]
        // Rolling left: b's in-point can only rewind its 0.5s of source.
        const left = rollEdit(tracks, "a", "b", 0)![0].clips
        expect(left[1].timelineStart).toBeCloseTo(1.5, 6)
        expect(left[1].sourceIn).toBeCloseTo(0, 6)
        // Rolling right with a's source capped at 3s: boundary stops at 3.
        expect(rollEdit(tracks, "a", "b", 10, 3)![0].clips[0].duration).toBe(3)
        // Without caps the boundary still stays inside the right clip.
        const far = rollEdit(tracks, "a", "b", 10)![0].clips
        expect(far[1].duration).toBeGreaterThan(0)
        expect(far[1].timelineStart).toBeLessThan(4)
    })
    test("rejects non-abutting / cross-lane / unknown pairs", () => {
        const gap = [track(clip("a", 0, 2), clip("b", 3, 1))]
        expect(rollEdit(gap, "a", "b", 2.5)).toBe(null)
        const cross = [track(clip("a", 0, 2)), track(clip("b", 2, 1))]
        expect(rollEdit(cross, "a", "b", 2.5)).toBe(null)
        expect(rollEdit(gap, "a", "x", 2.5)).toBe(null)
    })
    test("polish ops do not mutate input", () => {
        const tracks = [track(clip("a", 0, 2), clip("b", 2, 1))]
        const before = snap(tracks)
        nudgeClip(tracks, "a", 1)
        rippleTrimClipEnd(tracks, "a", 1)
        rollEdit(tracks, "a", "b", 2.5)
        expect(snap(tracks)).toBe(before)
    })
})

// expandClipToFullSource (Shift+Alt+F untrim)

describe("timelineOps - expandClipToFullSource", () => {
    test("restores the full source at the same start (sourceIn 0)", () => {
        const tracks = [track(clip("a", 2, 3, { sourceIn: 1.5 }))]
        const out = expandClipToFullSource(tracks, "a", 10)![0].clips[0]
        expect(out.timelineStart).toBe(2)
        expect(out.sourceIn).toBe(0)
        expect(out.duration).toBe(10)
    })
    test("speed scales the expanded duration (source span / speed)", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 1, speed: 2 }))]
        expect(expandClipToFullSource(tracks, "a", 10)![0].clips[0].duration).toBe(5)
    })
    test("pushes LATER same-lane clips right by one uniform delta (gaps survive)", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 4 }), clip("b", 3, 1), clip("c", 5, 1))]
        const out = expandClipToFullSource(tracks, "a", 10)![0].clips
        // a expands to 0..10; b (was at 3) must clear it -> delta 7.
        expect(out[0].duration).toBe(10)
        expect(out[1].timelineStart).toBe(10)
        expect(out[2].timelineStart).toBe(12)   // 5 + 7: the gap to b survives
    })
    test("earlier clips and other lanes never move", () => {
        const tracks = [
            track(clip("p", 0, 1), clip("a", 2, 1, { sourceIn: 1 }), clip("b", 4, 1)),
            track(clip("x", 2.5, 1)),
        ]
        const out = expandClipToFullSource(tracks, "a", 4)!
        expect(out[0].clips[0].timelineStart).toBe(0)     // p untouched
        expect(out[0].clips[1].duration).toBe(4)          // a: 2..6
        expect(out[0].clips[2].timelineStart).toBe(6)     // b pushed 4 -> 6
        expect(out[1].clips[0].timelineStart).toBe(2.5)   // other lane untouched
    })
    test("touching follower is not pushed when the expansion just reaches it", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 2 }), clip("b", 4, 1))]
        const out = expandClipToFullSource(tracks, "a", 4)![0].clips
        expect(out[0].duration).toBe(4)                   // a: 0..4, exactly touching b
        expect(out[1].timelineStart).toBe(4)              // b unmoved
    })
    test("no-op when already full; null on unknown clip / bad source duration", () => {
        const tracks = [track(clip("a", 0, 4))]
        expect(expandClipToFullSource(tracks, "a", 4)).toBe(tracks)
        expect(expandClipToFullSource(tracks, "x", 4)).toBe(null)
        expect(expandClipToFullSource(tracks, "a", 0)).toBe(null)
    })
    test("does not mutate input", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 1 }), clip("b", 3, 1))]
        const before = snap(tracks)
        expandClipToFullSource(tracks, "a", 8)
        expect(snap(tracks)).toBe(before)
    })
})

// Fade invariant under duration edits (timeline hardening)
// Fades document "combined <= duration"; trims / speed / split / merge change
// duration and must re-clamp (fade-in priority) instead of leaving stale
// oversized fades in params.

describe("timelineOps - fades re-clamp on duration edits", () => {
    test("trimClipEnd clamps fades to the new duration (fade-in priority)", () => {
        const tracks = [track(clip("a", 0, 4, { fadeInSec: 1, fadeOutSec: 1 }))]
        const out = trimClipEnd(tracks, "a", 1.5)![0].clips[0]
        expect(out.duration).toBeCloseTo(1.5, 6)
        expect(out.fadeInSec).toBeCloseTo(1, 6)
        expect(out.fadeOutSec).toBeCloseTo(0.5, 6)
    })
    test("trimClipEnd prunes a fade that clamps to zero", () => {
        const tracks = [track(clip("a", 0, 4, { fadeInSec: 1, fadeOutSec: 1 }))]
        const out = trimClipEnd(tracks, "a", 0.5)![0].clips[0]
        expect(out.fadeInSec).toBeCloseTo(0.5, 6)
        expect(out.fadeOutSec).toBe(undefined)
    })
    test("trimClipStart clamps fades to the shrunk duration", () => {
        const tracks = [track(clip("a", 0, 4, { fadeInSec: 2, fadeOutSec: 1.5 }))]
        const out = trimClipStart(tracks, "a", 2.5)![0].clips[0]
        expect(out.duration).toBeCloseTo(1.5, 6)
        expect(out.fadeInSec).toBeCloseTo(1.5, 6)
        expect(out.fadeOutSec).toBe(undefined)
    })
    test("setClipSpeed clamps fades to the recomputed duration", () => {
        const tracks = [track(clip("a", 0, 4, { fadeInSec: 3 }))]
        const out = setClipSpeed(tracks, "a", 2)![0].clips[0]
        expect(out.duration).toBeCloseTo(2, 6)
        expect(out.fadeInSec).toBeCloseTo(2, 6)
    })
    test("in-bounds fades are untouched by a trim", () => {
        const tracks = [track(clip("a", 0, 4, { fadeInSec: 0.5, fadeOutSec: 0.5 }))]
        const out = trimClipEnd(tracks, "a", 3)![0].clips[0]
        expect(out.fadeInSec).toBe(0.5)
        expect(out.fadeOutSec).toBe(0.5)
    })
    test("split keeps fades on the OUTER edges only (no mid-clip dip)", () => {
        const tracks = [track(clip("a", 0, 10, { fadeInSec: 1, fadeOutSec: 1 }))]
        const [first, second] = splitClipAt(tracks, "a", 5)![0].clips
        expect(first.fadeInSec).toBe(1)
        expect(first.fadeOutSec).toBe(undefined)
        expect(second.fadeInSec).toBe(undefined)
        expect(second.fadeOutSec).toBe(1)
    })
    test("split near the start clamps the surviving fade to its half", () => {
        const tracks = [track(clip("a", 0, 10, { fadeInSec: 1, fadeOutSec: 1 }))]
        const [first, second] = splitClipAt(tracks, "a", 0.5)![0].clips
        expect(first.fadeInSec).toBeCloseTo(0.5, 6)
        expect(first.fadeOutSec).toBe(undefined)
        // The second half has NO fade-in anymore, so its fade-out keeps its
        // full second (drop-then-clamp, not clamp-then-drop).
        expect(second.fadeOutSec).toBe(1)
    })
    test("merge keeps A's fade-in and takes B's fade-out (seam fades gone)", () => {
        const a = clip("a", 0, 2, { sourceGuid: "s", fadeInSec: 0.5, fadeOutSec: 0.3 })
        const b = clip("b", 2, 2, { sourceIn: 2, sourceGuid: "s", fadeOutSec: 0.7 })
        const m = mergeClips([track(a, b)], "a", "b")![0].clips[0]
        expect(m.fadeInSec).toBe(0.5)
        expect(m.fadeOutSec).toBe(0.7)
    })
    test("merge drops A's fade-out when B has none", () => {
        const a = clip("a", 0, 2, { sourceGuid: "s", fadeOutSec: 0.3 })
        const b = clip("b", 2, 2, { sourceIn: 2, sourceGuid: "s" })
        const m = mergeClips([track(a, b)], "a", "b")![0].clips[0]
        expect(m.fadeOutSec).toBe(undefined)
    })
})

// setClipSpeed

describe("timelineOps - setClipSpeed", () => {
    test("keeps source span; duration = span/speed", () => {
        const tracks = [track(clip("a", 0, 2, { sourceIn: 0, speed: 1 }))]
        const out = setClipSpeed(tracks, "a", 2)
        const a = out![0].clips[0]
        expect(a.speed).toBe(2)
        expect(a.duration).toBe(1)  // span 2 / speed 2
    })
    test("clamps duration to the gap before the next clip", () => {
        const tracks = [track(clip("a", 0, 2, { speed: 1 }), clip("b", 3, 1))]
        const out = setClipSpeed(tracks, "a", 0.5)  // wants duration 4, gap is 3
        expect(out![0].clips[0].duration).toBe(3)
    })
    test("null when speed <= 0 or unknown", () => {
        const tracks = [track(clip("a", 0, 2))]
        expect(setClipSpeed(tracks, "a", 0)).toBe(null)
        expect(setClipSpeed(tracks, "a", -1)).toBe(null)
        expect(setClipSpeed(tracks, "x", 2)).toBe(null)
    })
})

// queries + snapping

describe("timelineOps - queries + snapping", () => {
    test("findClip locates across tracks", () => {
        const tracks = [track(clip("a", 0, 1)), track(clip("b", 0, 1))]
        expect(findClip(tracks, "b")).toEqual({ trackIndex: 1, clipIndex: 0, clip: tracks[1].clips[0] })
        expect(findClip(tracks, "z")).toBe(null)
    })
    test("computeCompositionDuration = latest end (0 when empty)", () => {
        expect(computeCompositionDuration([track(), track()])).toBe(0)
        expect(computeCompositionDuration([track(clip("a", 0, 2)), track(clip("b", 3, 4))])).toBe(7)
    })
    test("collectSnapCandidates: 0 + edges + extra, sorted unique", () => {
        const tracks = [track(clip("a", 1, 2)), track(clip("b", 3, 1))]
        expect(collectSnapCandidates(tracks)).toEqual([0, 1, 3, 4])  // 0, a[1,3], b[3,4]
        expect(collectSnapCandidates(tracks, { extra: [3, 10] })).toEqual([0, 1, 3, 4, 10])  // 3 deduped
    })
    test("collectSnapCandidates leaves out the dragged clip's own edges", () => {
        const tracks = [track(clip("a", 1, 2)), track(clip("b", 3, 1))]
        expect(collectSnapCandidates(tracks, { excludeClipIds: ["a"] })).toEqual([0, 3, 4])
        expect(collectSnapCandidates(tracks, { excludeClipIds: ["a", "b"], extra: [2] })).toEqual([0, 2])
    })
    test("snapTime snaps within threshold, else identity", () => {
        const cands = [0, 5, 10]
        expect(snapTime(5.2, cands, 0.5)).toBe(5)
        expect(snapTime(5.2, cands, 0.1)).toBe(5.2)  // outside threshold
        expect(snapTime(7.5, cands, 1)).toBe(7.5)    // nearest (5 or 10) is 2.5 away
    })
})

// videoTimeline node: executor + registration

function videoInput(guid: string, path = `/tmp/${guid}.mp4`): NodeOutput {
    return {
        type: "video",
        descriptor: {
            width: 64, height: 36, fps: 8, duration: 2,
            tracks: [{ clips: [{ sourceRef: { path, guid }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
        },
    }
}

function makeContext(inputs: Record<string, NodeOutput | null>): ExecutionContext {
    return createMockContext({
        nodeId: "vt-test",
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 1024, height: 1024 },
    })
}

describe("timelineOps - audio + tracks (#415)", () => {
    test("normalizeKind: absent = video", () => {
        expect(normalizeKind(undefined)).toBe("video")
        expect(normalizeKind("video")).toBe("video")
        expect(normalizeKind("audio")).toBe("audio")
    })

    test("placeClip accepts any clip kind on any lane (universal tracks, #415 rev)", () => {
        const tracks = [track(), track()]
        expect(placeClip(tracks, 0, clip("v", 0, 1))).not.toBe(null)                     // video clip
        expect(placeClip(tracks, 1, clip("a", 0, 1, { kind: "audio" }))).not.toBe(null)  // audio clip, same model
    })

    test("setClipVolume clamps 0..2", () => {
        const t = [track(clip("a", 0, 2))]
        expect(setClipVolume(t, "a", 0.5)![0].clips[0].volume).toBe(0.5)
        expect(setClipVolume(t, "a", -1)![0].clips[0].volume).toBe(0)
        expect(setClipVolume(t, "a", 5)![0].clips[0].volume).toBe(2)
        expect(setClipVolume(t, "missing", 1)).toBe(null)
    })

    test("setClipMuted / setTrackMuted / setTrackSolo", () => {
        const t = [track(clip("a", 0, 2))]
        expect(setClipMuted(t, "a", true)![0].clips[0].muted).toBe(true)
        expect(setTrackMuted(t, 0, true)![0].muted).toBe(true)
        expect(setTrackSolo(t, 0, true)![0].solo).toBe(true)
        expect(setTrackMuted(t, 5, true)).toBe(null)
    })

    test("addTrack appends an empty top lane (universal, #415 rev)", () => {
        const start: TimelineTrack[] = [track(), track()]
        expect(addTrack(start).length).toBe(3)
        expect(addTrack(start)[2].clips).toEqual([])
    })

    test("audio timing stays seconds-based: a 0.013s trim survives exactly (no frame quantization)", () => {
        const trimmed = trimClipEnd([track(clip("a", 0, 2))], "a", 0.013)!
        expect(trimmed[0].clips[0].duration).toBe(0.013)
    })
})

describe("timelineOps - detach + track management (#419 V1e)", () => {
    test("rippleDeleteClip closes the gap: later clips shift left, earlier untouched (#415 A3)", () => {
        const tracks = [track(clip("A", 0, 2), clip("B", 3, 2), clip("C", 6, 1))]
        const out = rippleDeleteClip(tracks, 0, "B")   // B has duration 2
        expect(out).not.toBe(null)
        expect(findClip(out!, "B")).toBe(null)
        expect(findClip(out!, "A")!.clip.timelineStart).toBe(0)   // earlier untouched
        expect(findClip(out!, "C")!.clip.timelineStart).toBe(4)   // 6 - 2 (gap closed)
    })

    test("rippleDeleteClip acts on the SINGLE clip; a legacy linkId clip is independent (#419 V1e)", () => {
        // Even with a legacy linkId, ripple-delete no longer cascades to a partner.
        const tracks = [
            track(clip("V", 2, 4, { linkId: "L" }), clip("Vlater", 8, 1)),
            track(clip("A", 2, 4, { kind: "audio", linkId: "L" }), clip("Alater", 8, 1)),
        ]
        const out = rippleDeleteClip(tracks, 0, "V")   // deletes ONLY V (dur 4)
        expect(out).not.toBe(null)
        expect(findClip(out!, "V")).toBe(null)
        expect(findClip(out!, "A")).not.toBe(null)                     // partner untouched
        expect(findClip(out!, "Vlater")!.clip.timelineStart).toBe(4)   // 8 - 4 (V's lane rippled)
        expect(findClip(out!, "Alater")!.clip.timelineStart).toBe(8)   // A's lane NOT rippled
    })

    test("setClipFit sets a mode + prunes the 'fit' default; no-op on audio (#419 V1)", () => {
        const t = [track(clip("v", 0, 4)), track(clip("a", 0, 4, { kind: "audio" }))]
        expect(findClip(setClipFit(t, "v", "fill")!, "v")!.clip.fit).toBe("fill")
        const filled = setClipFit(t, "v", "fill")!
        expect(findClip(setClipFit(filled, "v", "fit")!, "v")!.clip.fit).toBe(undefined)   // default pruned
        expect(findClip(setClipFit(t, "a", "fill")!, "a")!.clip.fit).toBe(undefined)        // audio: no-op
    })

    test("setClipTransform partial-merges + prunes identity; drops empty transform; no-op on audio (#419 V1)", () => {
        const t = [track(clip("v", 0, 4)), track(clip("a", 0, 4, { kind: "audio" }))]
        const scaled = setClipTransform(t, "v", { scale: 0.5 })!
        expect(findClip(scaled, "v")!.clip.transform).toEqual({ scale: 0.5 })
        const both = setClipTransform(scaled, "v", { x: 0.1 })!
        expect(findClip(both, "v")!.clip.transform).toEqual({ x: 0.1, scale: 0.5 })          // merged (pruned key order)
        expect(findClip(setClipTransform(both, "v", { scale: 1, x: 0 })!, "v")!.clip.transform).toBe(undefined)  // identity -> dropped
        expect(findClip(setClipTransform(t, "v", { opacity: 1 })!, "v")!.clip.transform).toBe(undefined)         // opacity 1 identity
        expect(findClip(setClipTransform(t, "v", { opacity: 0.5 })!, "v")!.clip.transform).toEqual({ opacity: 0.5 })
        expect(findClip(setClipTransform(t, "a", { scale: 0.5 })!, "a")!.clip.transform).toBe(undefined)         // audio: no-op
    })

    test("setClipFades clamps (>=0, combined <= duration); undefined leaves a side unchanged (#419 V1)", () => {
        const t = [track(clip("v", 0, 4))]
        const faded = setClipFades(t, "v", 1, 1.5)!
        expect(findClip(faded, "v")!.clip.fadeInSec).toBe(1)
        expect(findClip(faded, "v")!.clip.fadeOutSec).toBe(1.5)
        const over = setClipFades(t, "v", 3, 3)!   // dur 4: fi=3, fo=min(3, 4-3)=1
        expect(findClip(over, "v")!.clip.fadeInSec).toBe(3)
        expect(findClip(over, "v")!.clip.fadeOutSec).toBe(1)
        expect(findClip(setClipFades(t, "v", -1, undefined)!, "v")!.clip.fadeInSec).toBe(undefined)  // negative -> pruned
        const keep = setClipFades(faded, "v", undefined, 0.5)!  // fadeIn stays 1
        expect(findClip(keep, "v")!.clip.fadeInSec).toBe(1)
        expect(findClip(keep, "v")!.clip.fadeOutSec).toBe(0.5)
    })

    test("setClipFades acts on the SINGLE clip (no linked mirror); ops are immutable (#419 V1e)", () => {
        const t = [
            track(clip("v", 0, 4, { linkId: "L" })),
            track(clip("a", 0, 4, { kind: "audio", linkId: "L" })),
        ]
        const out = setClipFades(t, "v", 1, 0.5)!
        expect(findClip(out, "v")!.clip.fadeInSec).toBe(1)
        expect(findClip(out, "a")!.clip.fadeInSec).toBe(undefined)   // partner NOT mirrored (de-linked)
        const before = snap(t)
        setClipFit(t, "v", "fill"); setClipTransform(t, "v", { scale: 0.5 }); setClipFades(t, "v", 1, 1)
        expect(snap(t)).toBe(before)                            // input not mutated
    })

    test("rippleDeleteClip: null for unknown; immutable; plain deleteClip does NOT ripple (#415 A3)", () => {
        const tracks = [track(clip("A", 0, 2), clip("B", 3, 2), clip("C", 6, 1))]
        expect(rippleDeleteClip(tracks, 0, "nope")).toBe(null)
        const before = snap(tracks)
        rippleDeleteClip(tracks, 0, "A")
        expect(snap(tracks)).toBe(before)                          // input not mutated
        expect(findClip(deleteClip(tracks, "B")!, "C")!.clip.timelineStart).toBe(6)  // plain delete leaves the gap
    })

    test("detachAudio inserts a NEW track directly below (lower lane index) + an INDEPENDENT audio clip; silences the video (#419 V1f)", () => {
        const t = [track(clip("v", 2, 4)), track(clip("other", 0, 1))]
        const out = detachAudio(t, "v")!
        expect(out.length).toBe(3)                       // grew a lane
        const v = findClip(out, "v")!
        // Video shifts UP one lane; the audio lands directly BELOW it. "Below" =
        // a LOWER lane index (computeTimelineLaneLayout puts the highest index at
        // the top), so the detached audio must sit at a smaller index than the
        // video (#419 V1f - the user reported it landing above).
        expect(v.trackIndex).toBe(1)                     // video pushed up by the inserted lane
        expect(v.clip.audioEnabled).toBe(false)         // embedded audio silenced
        expect(v.clip.linkId).toBe(undefined)           // NO linkId (independent)
        const audio = out[0].clips[0]                    // NEW track directly BELOW the video
        expect(normalizeKind(audio.kind)).toBe("audio")
        expect(audio.linkId).toBe(undefined)            // independent
        expect(audio.timelineStart).toBe(2)
        expect(audio.duration).toBe(4)
        const audioIndex = findClip(out, audio.id)!.trackIndex
        expect(audioIndex < v.trackIndex).toBe(true)     // audio is BELOW the video
        expect(findClip(out, "other")!.trackIndex).toBe(2)   // old track 1 shifted up, clips untouched
    })

    test("detachAudio is a no-op on audio-kind + at the track cap (#419 V1e)", () => {
        const audioT = [track(clip("a", 0, 4, { kind: "audio" }))]
        expect(detachAudio(audioT, "a")).toBe(audioT)    // audio-kind: unchanged reference
        const full = [track(clip("v", 0, 4)), track(), track()]   // 3 lanes, cap 3
        expect(detachAudio(full, "v", 3)).toBe(full)     // at cap: unchanged (UI toasts)
    })

    test("insertTrackAt inserts an empty lane + shifts later tracks; clamped (#419 V1e)", () => {
        const t = [track(clip("a", 0, 1)), track(clip("b", 0, 1))]
        const out = insertTrackAt(t, 1)
        expect(out.length).toBe(3)
        expect(out[0].clips[0].id).toBe("a")
        expect(out[1].clips.length).toBe(0)              // new empty lane
        expect(out[2].clips[0].id).toBe("b")             // shifted down
        expect(insertTrackAt(t, 99).length).toBe(3)      // clamped to end
    })

    test("removeTrackAt removes the lane + its clips; never below one lane (#419 V1e)", () => {
        const t = [track(clip("a", 0, 1)), track(clip("b", 0, 1))]
        const out = removeTrackAt(t, 0)
        expect(out.length).toBe(1)
        expect(out[0].clips[0].id).toBe("b")
        expect(removeTrackAt([track(clip("x", 0, 1))], 0).length).toBe(1)   // keeps at least one
        expect(removeTrackAt(t, 5)).toBe(t)              // out of range: unchanged
    })

    test("setTrackEnabled toggles the flag; enabling prunes it back to default (#419 V1e)", () => {
        const t = [track(clip("a", 0, 1))]
        expect(setTrackEnabled(t, 0, false)![0].enabled).toBe(false)
        const disabled = setTrackEnabled(t, 0, false)!
        expect(setTrackEnabled(disabled, 0, true)![0].enabled).toBe(undefined)   // pruned
        expect(setTrackEnabled(t, 9, false)).toBe(null)  // out of range
    })
})

describe("videoTimeline node — double-audio bake (#415 A2)", () => {
    test("bakes audioEnabled=false on a linked video clip; audio partner keeps its gain", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [clip("v", 0, 2, { sourceGuid: "gA", linkId: "L" })] },
                { clips: [clip("a", 0, 2, { sourceGuid: "gA", kind: "audio", linkId: "L", volume: 0.5 })] },
            ],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        const vClip = out.descriptor.tracks[0].clips[0]
        const aClip = out.descriptor.tracks[1].clips[0]
        expect(vClip.audioEnabled).toBe(false)                                  // double-audio rule
        expect(aClip.volume).toBe(0.5)                                          // partner carries gain
        expect((aClip as Record<string, unknown>).audioEnabled).toBe(undefined) // rule touches VIDEO only
    })

    test("no linkId -> audioEnabled untouched, so detach/delete recovers embedded audio", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("v", 0, 2, { sourceGuid: "gA" })] }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect((out.descriptor.tracks[0].clips[0] as Record<string, unknown>).audioEnabled).toBe(undefined)
    })

    test("detached + offset pair bakes ONE audio source (video clip stays silenced) (#415 A2c echo repro)", async () => {
        // Post-detach state: linkId cleared, the video clip carries the stored
        // audioEnabled=false detachLink persisted, the audio clip is OFFSET (+1s)
        // so an echo would be audible. The bake keeps the video silenced -> only
        // the audio clip contributes sound.
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [clip("v", 0, 2, { sourceGuid: "gA", audioEnabled: false })] },
                { clips: [clip("a", 1, 2, { sourceGuid: "gA", kind: "audio", volume: 0.9 })] },
            ],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips[0].audioEnabled).toBe(false)  // persisted; no embedded audio
        expect(out.descriptor.tracks[1].clips[0].volume).toBe(0.9)          // the audio clip is the sole sound
    })
})

describe("videoTimeline node — V1 transforms/fit/fades bake (#419)", () => {
    test("pre-V1 clip emits a byte-identical descriptor (no V1 keys)", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("v", 0, 2, { sourceGuid: "gA", volume: 0.8 })] }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        const vClip = out.descriptor.tracks[0].clips[0] as Record<string, unknown>
        // Exactly the pre-V1 key set, no V1 keys (old-doc byte-identical).
        expect(Object.keys(vClip).sort()).toEqual(["duration", "sourceIn", "sourceRef", "speed", "timelineStart", "volume"])
        for (const k of ["fit", "transform", "fadeInSec", "fadeOutSec"]) expect(k in vClip).toBe(false)
    })

    test("V1 fields pass through only when set", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("v", 0, 2, { sourceGuid: "gA", fit: "fill", transform: { scale: 0.5, opacity: 0.5 }, fadeInSec: 1, fadeOutSec: 0.5 })] }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        const vClip = out.descriptor.tracks[0].clips[0]
        expect(vClip.fit).toBe("fill")
        expect(vClip.transform).toEqual({ scale: 0.5, opacity: 0.5 })
        expect(vClip.fadeInSec).toBe(1)
        expect(vClip.fadeOutSec).toBe(0.5)
    })

    test("a video clip's volume/muted bake onto its EMBEDDED audio (combined A/V, #419 V1d)", async () => {
        // Combined-clip model: a video clip (audio audible) carries volume/muted for
        // its embedded audio; the descriptor forwards them and native applies them to
        // the video clip's audio insert (the AVAudioMix step-volume path).
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("v", 0, 2, { sourceGuid: "gA", volume: 0.6, muted: true })] }],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        const c = out.descriptor.tracks[0].clips[0]
        expect(c.volume).toBe(0.6)   // embedded-audio gain rides the descriptor
        expect(c.muted).toBe(true)
        expect(c.audioEnabled).toBe(undefined)  // audible (no detach): embedded audio plays at that gain
    })

    test("a DISABLED track's clips are dropped from the baked descriptor (#419 V1e)", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [clip("v", 0, 2, { sourceGuid: "gA" })] },
                { clips: [clip("w", 0, 2, { sourceGuid: "gA" })], enabled: false },
            ],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips.length).toBe(1)   // enabled lane keeps its clip
        expect(out.descriptor.tracks[1].clips.length).toBe(0)   // disabled lane dropped entirely
    })

    test("a legacy linkId doc still bakes the double-audio silence (tolerated, #419 V1e)", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [
                { clips: [clip("v", 0, 2, { sourceGuid: "gA", linkId: "legacy" })] },
                { clips: [clip("a", 0, 2, { sourceGuid: "gA", kind: "audio", linkId: "legacy", volume: 0.7 })] },
            ],
        }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips[0].audioEnabled).toBe(false)  // legacy linked video silenced
        expect(out.descriptor.tracks[1].clips[0].volume).toBe(0.7)          // the audio clip carries the sound
    })
})

describe("videoTimeline node", () => {
    test("is registered as a BLEND node with 6 video + 6 image + 3 signal inputs and 1 output", () => {
        const def = getNodeRegistry().get("videoTimeline")
        expect(def !== undefined).toBe(true)
        expect(def?.displayName).toBe("Video Timeline")
        expect(def?.category).toBe("BLEND")
        // 6 fixed video inputs, 6 image inputs for stills (video/still.ts),
        // plus the 3 signal inputs a clip binding names (docs/signal-design.md).
        expect(videoTimelineNode.ports.inputs.filter(p => p.type === "video").length).toBe(6)
        expect(videoTimelineNode.ports.inputs.filter(p => p.type === "image").length).toBe(6)
        expect(videoTimelineNode.ports.inputs.filter(p => p.type === "signal").length).toBe(3)
        expect(videoTimelineNode.ports.inputs.length).toBe(15)
        expect(videoTimelineNode.ports.outputs.length).toBe(1)
        expect(videoTimelineNode.ports.outputs[0].type).toBe("video")
    })

    test("resolves guids, drops unresolved clips, strips ids, computes duration", async () => {
        const params: VideoTimelineParams = {
            width: 1920, height: 1080, fps: 24,
            tracks: [
                { clips: [clip("a", 0, 1, { sourceGuid: "gA" }), clip("b", 1, 1, { sourceGuid: "gMissing" })] },
                { clips: [clip("c", 0, 2, { sourceGuid: "gB" })] },
            ],
        }
        const ctx = makeContext({ "in-video-1": videoInput("gA"), "in-video-2": videoInput("gB") })
        const out = (await videoTimelineNode.execute(params, ctx))[0].output
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.tracks[0].clips.length).toBe(1)  // "b" (gMissing) dropped
        expect(out.descriptor.tracks[1].clips.length).toBe(1)
        const resolved = out.descriptor.tracks[0].clips[0]
        expect((resolved as Record<string, unknown>).id).toBe(undefined)  // id stripped
        expect(resolved.sourceRef.guid).toBe("gA")
        expect(out.descriptor.duration).toBe(2)   // latest resolved end (track 1, "c")
        expect(out.descriptor.width).toBe(1920)
        expect(out.descriptor.height).toBe(1080)
        expect(out.descriptor.fps).toBe(24)
    })

    test("later input ports win guid collisions", async () => {
        const params: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("a", 0, 1, { sourceGuid: "dup" })] }],
        }
        const ctx = makeContext({
            "in-video-1": videoInput("dup", "/tmp/first.mp4"),
            "in-video-3": videoInput("dup", "/tmp/third.mp4"),
        })
        const out = (await videoTimelineNode.execute(params, ctx))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips[0].sourceRef.path).toBe("/tmp/third.mp4")
    })

    test("outputs empty when nothing resolves / no inputs", async () => {
        const unresolved: VideoTimelineParams = {
            width: 1280, height: 720, fps: 30,
            tracks: [{ clips: [clip("a", 0, 1, { sourceGuid: "gX" })] }],
        }
        expect((await videoTimelineNode.execute(unresolved, makeContext({ "in-video-1": videoInput("gOther") })))[0].output.type).toBe("empty")
        expect((await videoTimelineNode.execute(videoTimelineNode.getDefaultParams(), makeContext({})))[0].output.type).toBe("empty")
    })

    test("emits schemaVersion 2; pre-audio params yield an otherwise-identical descriptor (#415)", async () => {
        const params: VideoTimelineParams = { width: 1280, height: 720, fps: 30, tracks: [{ clips: [clip("a", 0, 2, { sourceGuid: "gA" })] }] }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.schemaVersion).toBe(2)
        const c = out.descriptor.tracks[0].clips[0] as Record<string, unknown>
        expect(c.kind).toBe(undefined)
        expect(c.volume).toBe(undefined)
        expect(c.muted).toBe(undefined)
        expect(c.audioEnabled).toBe(undefined)
        expect((out.descriptor.tracks[0] as Record<string, unknown>).kind).toBe(undefined)
    })

    test("passes audio clip fields (kind/volume/muted) through; no track kind (#415 rev)", async () => {
        const params: VideoTimelineParams = { width: 64, height: 36, fps: 8, tracks: [
            { clips: [clip("a", 0, 2, { sourceGuid: "gA", kind: "audio", volume: 0.5, muted: false })] },
        ] }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        const c = out.descriptor.tracks[0].clips[0]
        expect(c.kind).toBe("audio")
        expect(c.volume).toBe(0.5)
        expect(c.muted).toBe(false)
        // Universal tracks: no track kind is emitted.
        expect((out.descriptor.tracks[0] as Record<string, unknown>).kind).toBe(undefined)
    })

    test("bakes lane mute: a muted lane drops its AUDIO clips, keeps video (#415 rev)", async () => {
        // One universal lane with both a video clip and an audio clip; muted.
        const params: VideoTimelineParams = { width: 64, height: 36, fps: 8, tracks: [
            { muted: true, clips: [clip("v", 0, 2, { sourceGuid: "gV" }), clip("a", 3, 2, { sourceGuid: "gA", kind: "audio" })] },
        ] }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gV"), "in-video-2": videoInput("gA") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips.length).toBe(1)               // only the video clip survives
        expect(out.descriptor.tracks[0].clips[0].kind).toBe(undefined)      // it's the video clip
    })

    test("bakes solo union: non-solo lanes' audio clips are silenced, video kept (#415 rev)", async () => {
        const params: VideoTimelineParams = { width: 64, height: 36, fps: 8, tracks: [
            { solo: true, clips: [clip("a1", 0, 2, { sourceGuid: "gA", kind: "audio" })] },
            { clips: [clip("v", 0, 2, { sourceGuid: "gV" }), clip("a2", 3, 2, { sourceGuid: "gB", kind: "audio" })] },
        ] }
        const out = (await videoTimelineNode.execute(params, makeContext({ "in-video-1": videoInput("gA"), "in-video-2": videoInput("gV"), "in-video-3": videoInput("gB") })))[0].output
        if (out.type !== "video") throw new Error("expected video")
        expect(out.descriptor.tracks[0].clips.length).toBe(1)  // solo lane's audio kept
        expect(out.descriptor.tracks[1].clips.length).toBe(1)  // non-solo: audio dropped, VIDEO kept
        expect(out.descriptor.tracks[1].clips[0].kind).toBe(undefined)  // the surviving one is video
    })
})
