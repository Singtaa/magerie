// Cap-trim multi-line box reservation — regression tests for #420
// item 2 (finding B).
//
// Natural cap-trim (the default <Text> mode) used to reserve
// capHeight * lineCount for wrapped/multi-line text while Draw advanced
// baselines at the natural ascent+descent stride, so every extra line
// spilled ~6px (at fs13) past the Yoga box onto whatever sat below.
// The engine now reserves capHeight + (N-1) * (ascent + descent):
// cap top of the first line to the last baseline. The final descender
// still paints below the box, matching single-line capTrim semantics.
//
// Runs on both platforms: DirectWriteEngine now mirrors CoreText's reservation
// (#420 Windows follow-up), deriving the baseline span from the layout's
// UNIFORM line stride. Width-pinched single-line labels are guarded at the
// source with numberOfLines:1, so the engine no longer keeps single-line height
// for natural capTrim wraps.

import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    mountTestHarness,
} from "./framework"

function CapTrimHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#101018", padding: 20, gap: 16 }}>
            <Text testID="one-line" style={{ fontSize: 13, color: "#ffffff" }}>
                Alpha
            </Text>
            <Text testID="two-lines" style={{ fontSize: 13, color: "#ffffff" }}>
                {"Alpha\nBravo"}
            </Text>
            <Text testID="three-lines" style={{ fontSize: 13, color: "#ffffff" }}>
                {"Alpha\nBravo\nCharlie"}
            </Text>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<CapTrimHarness />)
    advanceFrames(2)
}

describe("Text capTrim multi-line box reservation", () => {
    beforeEach(() => {
        ensureMounted()
    })

    // Yoga force-ceils text rects to the pixel grid, so allow ~1.5px slack.
    const TOLERANCE = 1.5

    test("single-line capTrim box stays capHeight", () => {
        const fm = magerie.getFontMetrics({ fontSize: 13 })
        const h = getElement("one-line").getScreenRect().height
        expect(Math.abs(h - fm.capHeight)).toBeLessThan(TOLERANCE)
    })

    test("N-line capTrim box reserves capHeight + the frame's baseline span", () => {
        const fm = magerie.getFontMetrics({ fontSize: 13 })
        const stride = fm.ascent + fm.descent
        // The framesetter's per-line advance is ascent + descent + LEADING,
        // and leading is not exposed via getFontMetrics (~2.3px at fs13
        // SF Pro), so assert a window: at least ascent+descent per extra
        // line, at most that plus a generous leading allowance.
        const LEADING_ALLOWANCE = 4

        const h2 = getElement("two-lines").getScreenRect().height
        expect(h2).toBeGreaterThan(fm.capHeight + stride - TOLERANCE)
        expect(h2).toBeLessThan(fm.capHeight + stride + LEADING_ALLOWANCE + TOLERANCE)

        const h3 = getElement("three-lines").getScreenRect().height
        expect(h3).toBeGreaterThan(fm.capHeight + 2 * stride - TOLERANCE)
        expect(h3).toBeLessThan(fm.capHeight + 2 * (stride + LEADING_ALLOWANCE) + TOLERANCE)

        // Strictly taller than the old capHeight * N reservation — the exact
        // under-reservation that made wrapped default-<Text> spill onto the
        // element below.
        expect(h2).toBeGreaterThan(2 * fm.capHeight + 1)
        expect(h3).toBeGreaterThan(3 * fm.capHeight + 1)
    })
})
