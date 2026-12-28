// Regression: MarkdownRenderer's bullet dot sits at the OPTICAL mid of the
// first line's text (the cap-line/baseline midpoint), not at the layout-box
// mid. CSS half-leading post-#110 centres glyph EXTENT in the box, but the
// visible "letter mass" sits above extent mid because ascent > descent on
// most fonts. The fix uses magerie.getFontMetrics to compute the optical
// mid per font and anchors the dot there.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, getRect } from "./framework"
import { MarkdownRenderer } from "../src/components"

function findFirstLitY(x: number, yStart: number, yEnd: number, threshold = 100): number | null {
    for (let y = yStart; y <= yEnd; y++) {
        const p = magerie.readPixel(x, y)
        if (!p) continue
        if (p.r + p.g + p.b >= threshold) return y
    }
    return null
}

function findLastLitY(x: number, yStart: number, yEnd: number, threshold = 100): number | null {
    for (let y = yEnd; y >= yStart; y--) {
        const p = magerie.readPixel(x, y)
        if (!p) continue
        if (p.r + p.g + p.b >= threshold) return y
    }
    return null
}

describe("MarkdownRenderer bullet dot optical alignment (#111)", () => {
    test("getFontMetrics returns sensible font metrics", () => {
        // Sanity check on the binding before relying on its output below.
        // The reported values reflect what's actually rendered, so they
        // include the OS font-scale factor — 1.0 on Mac by default, but >1x
        // on high-DPI / accessibility-sized Windows systems. Assert
        // proportions rather than absolute SF-Pro pixel values so the test
        // pins the *shape* of valid metrics across both platforms.
        const fm = magerie.getFontMetrics({ fontSize: 15 })
        expect(fm.ascent).toBeGreaterThan(0)
        expect(fm.descent).toBeGreaterThan(0)
        expect(fm.capHeight).toBeGreaterThan(0)
        expect(fm.xHeight).toBeGreaterThan(0)
        expect(fm.ascent).toBeGreaterThan(fm.descent)
        expect(fm.capHeight).toBeGreaterThan(fm.xHeight)
        // capHeight should be most of the ascent (70-95% typical for Latin).
        expect(fm.capHeight / fm.ascent).toBeGreaterThan(0.5)
        expect(fm.capHeight / fm.ascent).toBeLessThan(1.0)
    })

    test("bullet dot center aligns with text optical mid (cap-to-baseline)", () => {
        const FONT_SIZE = 15
        mountTestHarness(
            <View style={{ padding: 30, backgroundColor: "#000", width: 320 }}>
                <MarkdownRenderer testID="md" fontSize={FONT_SIZE} markdown="- Tab opens menu" />
            </View>
        )
        magerie.forceRender()

        const mdRect = getRect("md")
        const yStart = Math.floor(mdRect.y - 4)
        const yEnd = Math.ceil(mdRect.y + 32)

        // The dot is the only thing painted in the first ~12px of x — the
        // bulletList container has paddingLeft 12, then the dot view, then
        // an 8px gap, then the text. Sample columns inside the dot to find
        // its top and bottom lit rows.
        const dotXStart = Math.round(mdRect.x + 13)
        const dotTops: number[] = []
        const dotBottoms: number[] = []
        for (let dx = 0; dx < 6; dx++) {
            const x = dotXStart + dx
            const top = findFirstLitY(x, yStart, yEnd)
            const bot = findLastLitY(x, yStart, yEnd)
            if (top !== null) dotTops.push(top)
            if (bot !== null) dotBottoms.push(bot)
        }
        expect(dotTops.length).toBeGreaterThan(0)
        expect(dotBottoms.length).toBeGreaterThan(0)
        const dotTop = Math.min(...dotTops)
        const dotBottom = Math.max(...dotBottoms)
        const dotCenter = (dotTop + dotBottom) / 2

        // The text "Tab" starts after dot + 8px gap. "T" has a flat top at
        // the cap line, baseline is the bottom of the vertical stroke.
        // Sample inside "T" to find cap line and baseline pixel rows.
        const textXStart = Math.round(mdRect.x + 12 + 5 + 8 + 3)  // padding + dot + gap + into "T"
        const textTops: number[] = []
        const textBottoms: number[] = []
        for (let dx = 0; dx < 6; dx++) {
            const x = textXStart + dx
            const top = findFirstLitY(x, yStart, yEnd)
            const bot = findLastLitY(x, yStart, yEnd)
            if (top !== null) textTops.push(top)
            if (bot !== null) textBottoms.push(bot)
        }
        expect(textTops.length).toBeGreaterThan(0)
        expect(textBottoms.length).toBeGreaterThan(0)
        const capTop = Math.min(...textTops)
        const baseline = Math.max(...textBottoms)
        const opticalMid = (capTop + baseline) / 2

        // Dot center should sit on the cap-to-baseline midpoint within 1px.
        // Pre-fix the dot landed at glyph EXTENT mid which is ~1.5px below
        // optical mid for SF Pro at lh=20.
        expect(Math.abs(dotCenter - opticalMid)).toBeLessThanOrEqual(1)
    })
})
