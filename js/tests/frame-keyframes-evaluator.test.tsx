// Frame Keyframes K-P0 (#631): the evaluator pins. This is the ONE evaluator
// the board preview, the raster and the bake share in Keyframes mode, so
// these pins are the bake==Play contract for the second animation mode.

import { describe, test, expect } from "./framework"
import {
    cubicBezierEase, easeProgress, EASE_IN_OUT, sampleKeys, evaluateTracks, keyframesDuration, keyframesClock,
    resolveFrameAnimation, frameAnimationMode, frameIsAnimated, frameAnimationDuration,
} from "../src/pipeline-core"
import type { FrameKeyframes, VectorFrameParams } from "../src/node-types"

function near(a: number, b: number, eps = 1e-6) {
    expect(Math.abs(a - b) < eps).toBe(true)
}

describe("frame-keyframes evaluator: cubic bezier easing", () => {
    test("endpoints are exact and linear is the identity", () => {
        const lin = cubicBezierEase(0, 0, 1, 1)
        near(lin(0), 0); near(lin(1), 1); near(lin(0.3), 0.3)
        near(easeProgress({ kind: "linear" }, 0.25), 0.25)
    })

    test("ease-in-out is symmetric about the midpoint and slow at the ends", () => {
        const e = cubicBezierEase(0.42, 0, 0.58, 1)
        near(e(0.5), 0.5, 1e-4)
        near(e(0.2) + e(0.8), 1, 1e-4)
        expect(e(0.1) < 0.1).toBe(true)
        expect(e(0.9) > 0.9).toBe(true)
        // The default ease IS ease-in-out.
        near(easeProgress(undefined, 0.5), easeProgress(EASE_IN_OUT, 0.5))
    })

    test("a handle with y past 1 overshoots (bounce is authorable)", () => {
        const e = cubicBezierEase(0.34, 1.56, 0.64, 1)
        let max = 0
        for (let i = 0; i <= 100; i++) max = Math.max(max, e(i / 100))
        expect(max > 1.05).toBe(true)
        near(e(1), 1)
    })

    test("hold stays at 0 until the next key", () => {
        expect(easeProgress({ kind: "hold" }, 0.999)).toBe(0)
        expect(easeProgress({ kind: "hold" }, 1)).toBe(1)
    })

    test("x is solved monotonically (no reversal for a steep curve)", () => {
        const e = cubicBezierEase(0.9, 0, 0.1, 1)
        let prev = -1
        for (let i = 0; i <= 200; i++) {
            const y = e(i / 200)
            expect(y >= prev - 1e-9).toBe(true)
            prev = y
        }
    })
})

describe("frame-keyframes evaluator: sampling", () => {
    const lerp = (a: number, b: number, s: number) => a + (b - a) * s

    test("holds the first value before the first key and the last after the last", () => {
        const keys = [{ t: 1, v: 10 }, { t: 2, v: 20 }]
        expect(sampleKeys(keys, 0, lerp)).toBe(10)
        expect(sampleKeys(keys, 5, lerp)).toBe(20)
        expect(sampleKeys([], 1, lerp)).toBe(undefined)
    })

    test("a linear segment interpolates; a hold segment does not", () => {
        near(sampleKeys([{ t: 0, v: 0, ease: { kind: "linear" } }, { t: 2, v: 10 }], 0.5, lerp)!, 2.5)
        expect(sampleKeys([{ t: 0, v: 0, ease: { kind: "hold" } }, { t: 2, v: 10 }], 1.99, lerp)).toBe(0)
        expect(sampleKeys([{ t: 0, v: 0, ease: { kind: "hold" } }, { t: 2, v: 10 }], 2, lerp)).toBe(10)
    })

    test("easing lives on the EARLIER key of a segment", () => {
        const keys = [{ t: 0, v: 0, ease: { kind: "linear" as const } }, { t: 1, v: 10, ease: { kind: "hold" as const } }, { t: 2, v: 20 }]
        near(sampleKeys(keys, 0.5, lerp)!, 5)     // linear segment
        near(sampleKeys(keys, 1.5, lerp)!, 10)    // hold segment
    })
})

function kf(tracks: FrameKeyframes["tracks"], extra: Partial<FrameKeyframes> = {}): FrameKeyframes {
    return { tracks, ...extra }
}

describe("frame-keyframes evaluator: tracks", () => {
    test("duration is auto = the latest key, or explicit", () => {
        const k = kf({ a: { translate: [{ t: 0, v: { x: 0, y: 0 } }, { t: 1.5, v: { x: 10, y: 0 } }] }, b: { opacity: [{ t: 0, v: 1 }, { t: 2.25, v: 0 }] } })
        near(keyframesDuration(k), 2.25)
        near(keyframesDuration(kf(k.tracks, { duration: 4 })), 4)
        expect(keyframesDuration(kf({}))).toBe(0)
    })

    test("loop wraps the clock; no loop clamps", () => {
        const k = kf({ a: { rotation: [{ t: 0, v: 0 }, { t: 2, v: 1 }] } })
        near(keyframesClock(k, 5), 1)
        near(keyframesClock(kf(k.tracks, { loop: false }), 5), 2)
        expect(keyframesClock(kf({}), 3)).toBe(0)
        // The authoring playhead never wraps: parked on the end it shows the end.
        near(keyframesClock(k, 2, "playhead"), 2)
        near(keyframesClock(k, 5, "playhead"), 2)
    })

    test("resolves TRS + opacity + visible per member; unkeyed members are identity", () => {
        const k = kf({
            a: {
                pivot: { x: 50, y: 50 },
                translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 100, y: 0 } }],
                opacity: [{ t: 0, v: 1, ease: { kind: "linear" } }, { t: 1, v: 0 }],
                visible: [{ t: 0, v: true }, { t: 0.75, v: false }],
            },
        })
        const r = evaluateTracks({ keyframes: k, t: 0.5, elementIds: ["a", "b"] })
        const a = r.get("a")!
        near(a.transform.translate.x, 50)
        near(a.transform.pivot.x, 50)
        near(a.opacity, 0.5)
        expect(a.visible).toBe(true)
        expect(evaluateTracks({ keyframes: k, t: 0.8, elementIds: ["a"] }).get("a")!.visible).toBe(false)
        const b = r.get("b")!
        expect(b.transform.translate).toEqual({ x: 0, y: 0 })
        expect(b.transform.scale).toEqual({ x: 1, y: 1 })
        expect(b.opacity).toBe(1)
    })

    test("the stored track pivot is authoritative over a member pivot", () => {
        const k = kf({ a: { pivot: { x: 10, y: 10 }, scale: [{ t: 0, v: { x: 1, y: 1 } }, { t: 1, v: { x: 2, y: 2 } }] } })
        const r = evaluateTracks({ keyframes: k, t: 1, elementIds: ["a"], pivots: new Map([["a", { x: 99, y: 99 }]]) })
        expect(r.get("a")!.transform.pivot).toEqual({ x: 10, y: 10 })
        // A track WITHOUT a stored pivot takes the member's.
        const k2 = kf({ a: { opacity: [{ t: 0, v: 1 }, { t: 1, v: 0 }] } })
        const r2 = evaluateTracks({ keyframes: k2, t: 1, elementIds: ["a"], pivots: new Map([["a", { x: 99, y: 99 }]]) })
        expect(r2.get("a")!.transform.pivot).toEqual({ x: 99, y: 99 })
    })

    test("opacity clamps after an overshooting ease; translate does not", () => {
        const bounce = { kind: "bezier" as const, x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 }
        const k = kf({ a: {
            translate: [{ t: 0, v: { x: 0, y: 0 }, ease: bounce }, { t: 1, v: { x: 100, y: 0 } }],
            opacity: [{ t: 0, v: 0, ease: bounce }, { t: 1, v: 1 }],
        } })
        let maxX = 0
        let maxO = 0
        for (let i = 0; i <= 50; i++) {
            const r = evaluateTracks({ keyframes: k, t: i / 50, elementIds: ["a"] }).get("a")!
            maxX = Math.max(maxX, r.transform.translate.x)
            maxO = Math.max(maxO, r.opacity)
        }
        expect(maxX > 105).toBe(true)
        expect(maxO <= 1).toBe(true)
    })
})

describe("frame-keyframes evaluator: mode seam", () => {
    const base: VectorFrameParams = { width: 300, height: 300 }
    const keyed: VectorFrameParams = {
        ...base,
        keyframes: kf({ m1: { translate: [{ t: 0, v: { x: 0, y: 0 }, ease: { kind: "linear" } }, { t: 1, v: { x: 40, y: 0 } }] } }, { playhead: 0.5 }),
    }

    test("mode derives from content; explicit animationMode wins", () => {
        expect(frameAnimationMode(base)).toBe(undefined)
        expect(frameAnimationMode({ ...base, states: [{ id: "s0", holdSec: 0.5, overrides: {} }] })).toBe("states")
        expect(frameAnimationMode(keyed)).toBe("keyframes")
        expect(frameAnimationMode({ ...base, keyframes: { tracks: {}, playhead: 1 } })).toBe("keyframes")
        expect(frameAnimationMode({ ...keyed, states: [{ id: "s0", holdSec: 0.5, overrides: {} }], animationMode: "states" })).toBe("states")
    })

    test("animated + duration are mode-aware", () => {
        expect(frameIsAnimated(base)).toBe(false)
        expect(frameIsAnimated(keyed)).toBe(true)
        expect(frameIsAnimated({ ...base, keyframes: { tracks: {} } })).toBe(false)
        near(frameAnimationDuration(keyed), 1)
    })

    test("idle Keyframes resolve at the PLAYHEAD; playing resolves at the clock", () => {
        const idle = resolveFrameAnimation(keyed, { playing: false, time: 0.9, elementIds: ["m1"] })!
        near(idle.get("m1")!.transform.translate.x, 20)
        const playing = resolveFrameAnimation(keyed, { playing: true, time: 0.25, elementIds: ["m1"] })!
        near(playing.get("m1")!.transform.translate.x, 10)
        // Idle at exactly the duration renders the LAST key (clamp), while
        // playback at the duration wraps to the first (loop).
        const parked = { ...keyed, keyframes: { ...keyed.keyframes!, playhead: 1 } }
        near(resolveFrameAnimation(parked, { playing: false, time: 0, elementIds: ["m1"] })!.get("m1")!.transform.translate.x, 40)
        near(resolveFrameAnimation(parked, { playing: true, time: 1, elementIds: ["m1"] })!.get("m1")!.transform.translate.x, 0)
        // A plain frame resolves nothing (the cheap path).
        expect(resolveFrameAnimation(base, { playing: true, time: 1, elementIds: ["m1"] })).toBe(undefined)
    })
})
