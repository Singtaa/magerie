// #596 - a rotated element's shadow must rotate with it.
//
// MetalRenderer's FillRoundedRectGlow and FillRoundedRectShadow used to pass
// ApplyCurrentTransform(rect) - the AABB of the ROTATED rect - together with an
// IDENTITY inverse-transform matrix. The SDF shader uses that matrix to map
// each fragment back into local space before evaluating the distance field, so
// identity meant it evaluated against an unrotated box: the body rotated, the
// shadow stayed axis-aligned, and it was inflated to the bounding box on top.
//
// WHY THIS ASSERTS DIRECTION AND NOT INTENSITY (2026-08-27, after it went red
// on Windows). The first version thresholded absolute red values tuned on
// Metal's SDF glow. D2D's glow is a different construction entirely - a stack
// of six expanding rounded rects, `glowSteps = min(glow.radius, 10)` so a
// radius-15 glow only reaches 10pt, with each layer's alpha scaled by 0.2 - so
// the same probe that reads 145 on Mac reads a fraction of that on Windows and
// the suite failed 0/3 there, INCLUDING the unrotated control. That last part
// was the tell: rotation was not the variable, the thresholds were.
//
// So the assertions below compare the shadow's DIRECTION, which is exactly the
// #596 claim and is true under either renderer, instead of its brightness,
// which is a Metal implementation detail. Same lesson as glow-vs-blur one
// commit earlier, one level up: two renderers need an assertion shape that
// survives both.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness } from "./framework"

const C = 200
const S = Math.SQRT1_2

/**
 * Brightest shadow-coloured pixel along a direction, scanning outward from
 * `from` to `to` points off centre. The white body is excluded by its green
 * channel, so this measures shadow ink only.
 */
function maxShadowAlong(dx: number, dy: number, from: number, to: number): number {
    let peak = 0
    for (let d = from; d <= to; d++) {
        const p = magerie.readPixel(Math.round(C + dx * d), Math.round(C + dy * d))
        if (p && p.g < 100 && p.r > peak) peak = p.r
    }
    return peak
}

/** Along the bar's own long axis (the 45-degree diagonal once rotated). */
const alongBarAxis = (from: number, to: number) => maxShadowAlong(S, S, from, to)
/** Along the screen x-axis - where an axis-aligned shadow would spill. */
const alongScreenAxis = (from: number, to: number) => maxShadowAlong(1, 0, from, to)

function mountBar(style: Record<string, unknown>) {
    magerie.setWindowSize?.(400, 400)
    // 120x40 centred at (200,200): half-length 60 along its own long axis,
    // half-height 20 across it. At 45 degrees its AABB is ~113 square, so a
    // bounding-box shadow and a rotated one point in different directions.
    mountTestHarness(
        <View style={{ flex: 1, backgroundColor: "#000000" }}>
            <View style={{
                position: "absolute", left: 140, top: 180, width: 120, height: 40,
                backgroundColor: "#ffffff", ...style,
            }} />
        </View>
    )
    magerie.forceRender()
}

// Scan band: starts past the body's tip (half-length 60) and ends past every
// renderer's reach (Metal 15pt, D2D's capped 10pt).
const PAST_TIP = 62
const BEYOND_REACH = 78

// MEASURED on both platforms, peak red over the 62..78 band, so the thresholds
// below are chosen against real numbers rather than one renderer's:
//
//                        Mac (SDF)              Windows (D2D ring stack)
//   glow rotated, bar    235 64 145 74 4        67 54 19 5 0     peak 67
//   glow rotated, scrX   all 0                  all 0
//   glow flat,    scrX   240 205 159 61 2       67 40 19 0 0     peak 67
//   glow flat,    bar    all 0                  all 0
//   shadow rot,   bar    95 78 47 21 1          96 77 27 7 0     peak 96
//   shadow rot,   scrX   all 0                  all 0
//
// The STRUCTURE is identical - ink on the bar's axis, exactly 0 off it, and the
// unrotated case mirrored - which is what confirms D2D honours rotation. Only
// the magnitudes differ: D2D's glow is ~3.5x dimmer at matched distances and
// dies about 4pt earlier. (That gap is a real cross-platform visual-parity
// question, but it is not a #596 one, and it is deliberately NOT what these
// tests pin - pinning it here is what made them Mac-only in the first place.)
//
// Windows figures measured on hardware, 2026-08-27. Since #601 D2D draws
// Metal's distance field too, so its glow column above is history;
// glow-falloff.test.tsx pins the magnitude on both platforms.

/** Shadow ink is present at all. Comfortably under the Windows peak of 67,
 *  well over the 0 on the empty side. Deliberately not near 40: D2D's flat
 *  glow reads exactly 40 at d=64, so a threshold there would be a coin flip. */
const PRESENT = 15
/** Effectively background. Both renderers read exactly 0 off-axis. */
const ABSENT = 6

describe("rotated elements keep their shadow attached (#596)", () => {
    test("a glow follows the rotated bar instead of ringing its bounding box", () => {
        mountBar({ transform: [{ rotate: "45deg" }], glow: { radius: 15, color: "#ff0000" } })

        const onBar = alongBarAxis(PAST_TIP, BEYOND_REACH)
        const offBar = alongScreenAxis(PAST_TIP, BEYOND_REACH)

        // Liveness: a glow rendered at all. Without this every "absent"
        // assertion below would pass on an empty frame.
        expect(onBar).toBeGreaterThan(PRESENT)

        // The claim: the glow extends past the bar's TIP, along the bar's own
        // axis. Broken, this direction was empty - the AABB swallowed it and
        // an outer-only glow draws nothing inside.
        // The counter-claim, and the sharper half: nothing 45 degrees off the
        // bar, where the bounding-box ring used to be brightest.
        expect(offBar).toBeLessThan(ABSENT)
        expect(onBar).toBeGreaterThan(offBar * 5)
    })

    test("a drop shadow rotates with the element too", () => {
        // boxShadow travels the same code path (FillRoundedRectShadow) and had
        // the identical identity-matrix defect.
        mountBar({ transform: [{ rotate: "45deg" }], boxShadow: "0 0 15px #ff0000" })

        const onBar = alongBarAxis(PAST_TIP, BEYOND_REACH)
        const offBar = alongScreenAxis(PAST_TIP, BEYOND_REACH)

        expect(onBar).toBeGreaterThan(PRESENT)
        expect(offBar).toBeLessThan(ABSENT)
        expect(onBar).toBeGreaterThan(offBar * 5)
    })

    test("an unrotated element puts its glow on the screen axis - the mirror image", () => {
        // Guards the other direction: the rewrite must not disturb the common
        // case. Unrotated, the bar's long axis IS the screen x-axis, so the
        // two measurements swap. Asserting the mirror rather than merely "a
        // shadow exists" makes this a real control - a renderer that ignored
        // rotation entirely would pass the rotated tests' liveness check but
        // fail to produce this inversion.
        mountBar({ glow: { radius: 15, color: "#ff0000" } })

        const onScreenAxis = alongScreenAxis(PAST_TIP, BEYOND_REACH)
        const offAxis = alongBarAxis(PAST_TIP, BEYOND_REACH)

        expect(onScreenAxis).toBeGreaterThan(PRESENT)
        expect(offAxis).toBeLessThan(ABSENT)
        expect(onScreenAxis).toBeGreaterThan(offAxis * 5)
    })
})
