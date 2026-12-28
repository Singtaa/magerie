// Cap-mass-centered leading (replaces former CSS half-leading rule per
// issue #110 follow-up). The layout box is sized so the cap-mass visual
// centre always coincides with the box vertical centre, regardless of font:
//
//   cap-line at (lineHeight - capHeight) / 2  (explicit lineHeight)
//   cap-line at max(ascent - capHeight, descent)  (natural / no lineHeight)
//
// This deviates from CSS half-leading on purpose. CSS distributes
// (lineHeight - natural) symmetrically above ascent and below descent, which
// leaves fonts with high ascent-to-cap ratios (Segoe UI's cap sits near the
// top of its ascent zone) visually top-leaning when flex-centered. Cap-
// centered leading puts the cap-mass at the box centre on every font.
//
// Sampling: render <Text>T</Text> on black. The capital "T" has its
// horizontal bar at the cap-line, so the first lit pixel below rect.y is
// the cap-line top. Compare against the cap-centered formula.

import React from "react"
import { describe, test, expect, mountTestHarness, getRect } from "./framework"
import { View, Text } from "../src/components"

const FONT_SIZE = 15
function getMetrics() {
    const fm = magerie.getFontMetrics({ fontSize: FONT_SIZE })
    return {
        ascent: fm.ascent,
        descent: fm.descent,
        capHeight: fm.capHeight,
        natural: fm.ascent + fm.descent,
    }
}

// Scan a vertical strip top-down, return Y of the first row with a lit
// pixel above threshold. Threshold sums RGB so anti-aliased edges count.
function findFirstLitY(x: number, yStart: number, yEnd: number, threshold = 150): number | null {
    for (let y = yStart; y <= yEnd; y++) {
        const p = magerie.readPixel(x, y)
        if (!p) continue
        const lum = p.r + p.g + p.b
        if (lum >= threshold) return y
    }
    return null
}

describe("textBoxTrim:'none' uses cap-mass-centered leading", () => {
    // lh=18, 22, 26 cover the range from "barely above natural" to "well
    // above natural". Under cap-centered leading the cap-top is at
    // rect.y + (lh - capHeight) / 2 regardless — the formula doesn't change
    // with the font's ascent/descent ratio. Pre-fix CSS half-leading would
    // place the cap at rect.y + (lh - natural)/2 + (ascent - capHeight),
    // which drifts with the font's metrics.
    for (const lh of [18, 22, 26]) {
        test(`single-line lineHeight=${lh}: cap-line at cap-centered position`, () => {
            mountTestHarness(
                <View style={{ padding: 20, backgroundColor: "#000" }}>
                    <Text testID="t" style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: lh, textBoxTrim: "none" }}>T</Text>
                </View>
            )
            magerie.forceRender()

            const { capHeight } = getMetrics()
            const rect = getRect("t")
            const expectedCapTopY = rect.y + Math.max(0, (lh - capHeight) / 2)

            // "T" is ~9px wide at fontSize 15; sample 4px in to land on the
            // horizontal bar.
            const sampleX = Math.round(rect.x + 4)
            const yStart = Math.floor(rect.y - 2)
            const yEnd = Math.ceil(rect.y + rect.height + 2)

            const observedCapTopY = findFirstLitY(sampleX, yStart, yEnd)
            expect(observedCapTopY).not.toBeNull()

            if (observedCapTopY !== null) {
                // ±1.5px absorbs subpixel rasterisation rounding (texture path
                // runs at 2x for retina; D2D rasterises at 1x).
                expect(Math.abs(observedCapTopY - expectedCapTopY)).toBeLessThanOrEqual(1.5)
            }
        })
    }

    test("wrap path lineHeight=22: cap-line at cap-centered position", () => {
        // Force the wrap path with a narrow column. Both lines should sit
        // on the cap-centered rhythm. Catches regressions where only the
        // single-line path got the cap-centered fix.
        const lh = 22
        mountTestHarness(
            <View style={{ padding: 20, backgroundColor: "#000", width: 60 }}>
                <Text testID="t" style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: lh, textBoxTrim: "none" }}>TT TT TT TT TT</Text>
            </View>
        )
        magerie.forceRender()

        const { capHeight } = getMetrics()
        const rect = getRect("t")
        const expectedFirstCapTop = rect.y + Math.max(0, (lh - capHeight) / 2)

        const sampleX = Math.round(rect.x + 4)
        const yStart = Math.floor(rect.y - 2)
        const yEnd = Math.ceil(rect.y + lh + 2)

        const observedFirstCapTop = findFirstLitY(sampleX, yStart, yEnd)
        expect(observedFirstCapTop).not.toBeNull()
        if (observedFirstCapTop !== null) {
            expect(Math.abs(observedFirstCapTop - expectedFirstCapTop)).toBeLessThanOrEqual(1.5)
        }
    })
})
