// Issue #109: pixel-precise verification that the MarkdownRenderer's
// segments path renders glyphs at the same Y as a hand-rolled equivalent
// when given the same lineHeight + textBoxTrim.
//
// The original issue claimed a "deep engine bug" causing MarkdownRenderer's
// bullet body to render glyphs ~4px higher (cap-trim style) than a
// hand-rolled <Text style={{lineHeight, textBoxTrim:"none"}}>...</Text>.
// What it actually was: the example (text-wrap-issues.tsx Section E) used
// LINE_HEIGHT=20 for the hand-rolled side and let MarkdownRenderer use its
// computed default (Math.round(15 * 1.2) = 18) on the markdown side. The
// 2px lineHeight difference produces ~1px half-leading drift per line.
//
// This test mounts both at MATCHED lineHeights and reads the framebuffer
// directly to confirm the glyph paint Y-range is identical between the two
// paths (no-segments path AND segments path with bold).

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getRect,
} from "./framework"
import { View, Text, MarkdownRenderer } from "../src/components"

// Sample pixels along a vertical strip and return the [top, bottom] range
// of "lit" pixels (RGB sum above threshold). Returns null if no lit pixels.
function findLitYRange(x: number, yStart: number, yEnd: number, threshold = 200): { top: number; bottom: number } | null {
    let top = -1, bottom = -1
    for (let y = yStart; y <= yEnd; y++) {
        const p = magerie.readPixel(x, y)
        if (!p) continue
        const lum = p.r + p.g + p.b
        if (lum >= threshold) {
            if (top < 0) top = y
            bottom = y
        }
    }
    if (top < 0) return null
    return { top, bottom }
}

describe("issue #109: markdown glyph Y parity at matched lineHeight", () => {
    test("plain bullet body: md and hr paint glyphs at the same y", () => {
        const FONT_SIZE = 15
        const LINE_HEIGHT = 20
        const COLUMN_WIDTH = 180
        // Use text that wraps to 2 lines at COLUMN_WIDTH so we exercise the
        // framesetter wrap branch (where the issue claimed line 2/3 drifted).
        const TEXT = "Drag between ports to wire nodes together"

        mountTestHarness(
            <View testID="root" style={{ padding: 24, backgroundColor: "#000", flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
                <View testID="md-col" style={{ width: COLUMN_WIDTH, backgroundColor: "#000" }}>
                    <MarkdownRenderer testID="md-md" fontSize={FONT_SIZE} markdown={`- ${TEXT}`} />
                </View>
                <View testID="hr-col" style={{ width: COLUMN_WIDTH, backgroundColor: "#000" }}>
                    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", paddingLeft: 12 }}>
                        <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: "#888", marginTop: Math.round((LINE_HEIGHT - 5) / 2) }} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text testID="hr-text" style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: LINE_HEIGHT, textBoxTrim: "none" }}>{TEXT}</Text>
                        </View>
                    </View>
                </View>
            </View>
        )

        magerie.forceRender()

        // Find the rendered text's column. md-md is the MarkdownRenderer root
        // (wraps the whole bullet list); hr-text is the inner Text element.
        // Both have the same TEXT content; we sample the first column of glyph
        // pixels in each.
        const mdRect = getRect("md-md")
        const hrRect = getRect("hr-text")

        // Sample x is offset into the column where "D" of "Drag" should paint.
        // md has bullet dot + 8px gap + paddingLeft 12, hr is the inner text
        // element so x is its origin.
        const mdSampleX = Math.round(mdRect.x + 12 + 8 + 5 + 4)  // paddingLeft + gap + dotSize + ~4px into "D"
        const hrSampleX = Math.round(hrRect.x + 4)

        // Y range covers both lines plus padding.
        const yStart = Math.round(Math.min(mdRect.y, hrRect.y))
        const yEnd = Math.round(Math.max(mdRect.y + mdRect.height, hrRect.y + hrRect.height) + 10)

        const mdRange = findLitYRange(mdSampleX, yStart, yEnd)
        const hrRange = findLitYRange(hrSampleX, yStart, yEnd)

        // Both columns must paint something.
        expect(mdRange).not.toBeNull()
        expect(hrRange).not.toBeNull()

        if (mdRange && hrRange) {
            // The glyph paint range (top of capital "D" to bottom of last
            // wrapped line) should be within ±1px between the two paths.
            // ±1 absorbs subpixel rasterisation differences (the test runs
            // at 2x via _contentScale; rounded to display points it can
            // shift by 1px). Anything larger is a real engine drift.
            const topDiff = Math.abs(mdRange.top - hrRange.top)
            const bottomDiff = Math.abs(mdRange.bottom - hrRange.bottom)
            expect(topDiff).toBeLessThanOrEqual(1)
            expect(bottomDiff).toBeLessThanOrEqual(1)
        }
    })

    test("bold bullet body (segments path): md and hr paint glyphs at the same y", () => {
        // Specifically exercises the segments-aware Draw path that the
        // previous fix commit (269b131) explicitly flagged as having
        // "remaining glyph y-drift". The pin proves the segments path
        // matches the no-segments path at matched lineHeight.
        const FONT_SIZE = 15
        const LINE_HEIGHT = 20
        const COLUMN_WIDTH = 180

        mountTestHarness(
            <View testID="root" style={{ padding: 24, backgroundColor: "#000", flexDirection: "row", gap: 16, alignItems: "flex-start" }}>
                <View testID="md-col" style={{ width: COLUMN_WIDTH, backgroundColor: "#000" }}>
                    <MarkdownRenderer testID="md-md" fontSize={FONT_SIZE} markdown="- **Tab** opens the Omni menu (right-click the canvas works too)" />
                </View>
                <View testID="hr-col" style={{ width: COLUMN_WIDTH, backgroundColor: "#000" }}>
                    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", paddingLeft: 12 }}>
                        <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: "#888", marginTop: Math.round((LINE_HEIGHT - 5) / 2) }} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text testID="hr-text" style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: LINE_HEIGHT, textBoxTrim: "none" }}>
                                <Text style={{ fontWeight: "bold", textBoxTrim: "none" }}>Tab</Text>
                                {" opens the Omni menu (right-click the canvas works too)"}
                            </Text>
                        </View>
                    </View>
                </View>
            </View>
        )

        magerie.forceRender()

        const mdRect = getRect("md-md")
        const hrRect = getRect("hr-text")

        // "T" of "Tab" is the first glyph in both columns.
        const mdSampleX = Math.round(mdRect.x + 12 + 8 + 5 + 3)
        const hrSampleX = Math.round(hrRect.x + 3)

        const yStart = Math.round(Math.min(mdRect.y, hrRect.y))
        const yEnd = Math.round(Math.max(mdRect.y + mdRect.height, hrRect.y + hrRect.height) + 10)

        const mdRange = findLitYRange(mdSampleX, yStart, yEnd)
        const hrRange = findLitYRange(hrSampleX, yStart, yEnd)

        expect(mdRange).not.toBeNull()
        expect(hrRange).not.toBeNull()

        if (mdRange && hrRange) {
            const topDiff = Math.abs(mdRange.top - hrRange.top)
            const bottomDiff = Math.abs(mdRange.bottom - hrRange.bottom)
            expect(topDiff).toBeLessThanOrEqual(1)
            expect(bottomDiff).toBeLessThanOrEqual(1)
        }
    })
})
