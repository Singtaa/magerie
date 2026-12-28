// Engine: Text-level `backgroundEdge` prop (#112).
//
// "extent" (default) paints the bg around the layout box (lineHeight slot)
// — what every existing call site has used. "cap-alphabetic" paints the bg
// from cap line to baseline so the rect reads as visually centred on the
// letter mass instead of leaving an empty descent zone below the baseline.
//
// Pins the new engine behavior with a framebuffer scan: render a Text with
// each edge mode on a black background and assert the bg's vertical extent
// matches expectations relative to cap-line / baseline / layout box.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getRect } from "./framework"

const FONT_SIZE = 15
const LINE_HEIGHT = 20
// SF Pro 15 metrics (from CTFontGet*). Used for cross-checks; the test
// also reads the engine's getFontMetrics so the assertions track the
// actual font.

function findBgRange(x: number, yStart: number, yEnd: number): { top: number; bottom: number } | null {
    let top = -1, bottom = -1
    for (let y = yStart; y <= yEnd; y++) {
        const p = magerie.readPixel(x, y)
        if (!p) continue
        const lum = p.r + p.g + p.b
        // Bg is translucent cyan over black — sum hits ~140-160 at full
        // bg, glyph (white) hits 765. Filter to bg-only rows.
        if (lum >= 50 && lum < 300) {
            if (top < 0) top = y
            bottom = y
        }
    }
    if (top < 0) return null
    return { top, bottom }
}

// Find the first column inside the rect that contains only bg pixels (no
// glyph). The bg starts to the LEFT of the first glyph thanks to
// backgroundPaddingX, and the layout rect starts at the bg's left edge.
function findBgOnlyColumn(rect: { x: number; y: number; width: number; height: number }, yStart: number, yEnd: number): number | null {
    for (let dx = 0; dx < Math.round(rect.width); dx++) {
        const x = Math.round(rect.x + dx)
        let bgFound = false
        let glyphFound = false
        for (let y = yStart; y <= yEnd; y++) {
            const p = magerie.readPixel(x, y)
            if (!p) continue
            const lum = p.r + p.g + p.b
            if (lum >= 300) { glyphFound = true; break }
            if (lum >= 50) bgFound = true
        }
        if (bgFound && !glyphFound) return x
    }
    return null
}

describe("Text backgroundEdge:'cap-alphabetic' (#112)", () => {
    test("bg spans cap line to baseline + symmetric padding", () => {
        const PAD_Y = 3
        mountTestHarness(
            <View style={{ padding: 30, backgroundColor: "#000", flexDirection: "row" }}>
                <Text
                    testID="t"
                    style={{
                        fontSize: FONT_SIZE,
                        color: "#ffffff",
                        lineHeight: LINE_HEIGHT,
                        textBoxTrim: "none",
                        backgroundColor: "rgba(115, 199, 255, 0.5)",
                        backgroundEdge: "cap-alphabetic",
                        backgroundPaddingX: 6,
                        backgroundPaddingY: PAD_Y,
                    }}
                >
                    Brush
                </Text>
            </View>
        )
        magerie.forceRender()

        const rect = getRect("t")
        const fm = magerie.getFontMetrics({ fontSize: FONT_SIZE })
        // Cap-mass-centered leading: cap-line at (lineHeight - capHeight)/2,
        // baseline at (lineHeight + capHeight)/2. Engine puts the cap-mass
        // visual centre at the line-slot centre for every font.
        const capLeading = Math.max(0, (LINE_HEIGHT - fm.capHeight) / 2)
        const expectedCapLineY = rect.y + capLeading
        const expectedBaselineY = rect.y + capLeading + fm.capHeight
        const expectedBgTop = expectedCapLineY - PAD_Y
        const expectedBgBottom = expectedBaselineY + PAD_Y

        // Bg can extend past the layout rect when natural metrics exceed
        // lineHeight (e.g., Windows fontScale>1 inflates ascent past the
        // requested lh slot). Size the scan window from the expected bg
        // bounds, not the layout box, so we don't truncate.
        const yStart = Math.floor(Math.min(rect.y - 6, expectedBgTop - 6))
        const yEnd = Math.ceil(Math.max(rect.y + rect.height + 6, expectedBgBottom + 6))
        const bgX = findBgOnlyColumn(rect, yStart, yEnd)
        expect(bgX).not.toBeNull()
        if (bgX === null) return

        const range = findBgRange(bgX, yStart, yEnd)
        expect(range).not.toBeNull()
        if (range === null) return

        // ±1.5px slack: subpixel rasterisation at 2x retina; engine math
        // uses non-integer cap-line offsets that round to nearest pixel
        // when the rect is filled.
        expect(Math.abs(range.top - expectedBgTop)).toBeLessThanOrEqual(1.5)
        expect(Math.abs(range.bottom - expectedBgBottom)).toBeLessThanOrEqual(1.5)
    })

    test("bg with edge:'extent' fills the layout box (default behavior)", () => {
        // Pin the existing default so future changes to the engine don't
        // accidentally flip behavior.
        const PAD_Y = 0
        mountTestHarness(
            <View style={{ padding: 30, backgroundColor: "#000", flexDirection: "row" }}>
                <Text
                    testID="t"
                    style={{
                        fontSize: FONT_SIZE,
                        color: "#ffffff",
                        lineHeight: LINE_HEIGHT,
                        textBoxTrim: "none",
                        backgroundColor: "rgba(115, 199, 255, 0.5)",
                        backgroundPaddingX: 6,
                        backgroundPaddingY: PAD_Y,
                        // No backgroundEdge → defaults to "extent".
                    }}
                >
                    Brush
                </Text>
            </View>
        )
        magerie.forceRender()

        const rect = getRect("t")
        const yStart = Math.floor(rect.y - 6)
        const yEnd = Math.ceil(rect.y + rect.height + 6)
        const bgX = findBgOnlyColumn(rect, yStart, yEnd)
        expect(bgX).not.toBeNull()
        if (bgX === null) return

        const range = findBgRange(bgX, yStart, yEnd)
        expect(range).not.toBeNull()
        if (range === null) return

        // Extent mode covers the full layout box.
        expect(Math.abs(range.top - rect.y)).toBeLessThanOrEqual(1)
        expect(Math.abs(range.bottom - (rect.y + rect.height - 1))).toBeLessThanOrEqual(1)
    })
})
