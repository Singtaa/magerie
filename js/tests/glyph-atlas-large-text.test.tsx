// Large text and the glyph atlas (#1508, macOS: DirectWrite has no atlas).
//
// Letters are rasterized at twice the text raster scale into at most eight
// 2048 px pages. Zoomed in on a headline one letter filled a page, a word
// needed more pages than there are, and an evicted page was written over
// while quads of the same frame still pointed at it: "NOCTURNES" read
// "UESNOTURS" until the view settled. A letter larger than a page did not
// draw at all.

import React from "react"
import { describeIf, test, expect, mountTestHarness, advanceFrames, afterEach, readRegion, diffPixels, inkBounds } from "./framework"
import { View, Text } from "../src/magerie-react"

const HAS_ATLAS = typeof magerie.debugGlyphAtlas === "function" && magerie.debugGlyphAtlas() !== null
const HEADLINE = "NOCTURNES DEBUSSY PARIS"

/** Text at `fontSize` in a 600 x 200 window onto it, shown at `zoom`. */
function mountHeadline(text: string, fontSize: number, zoom: number, left = 0) {
    mountTestHarness(
        <View style={{ flex: 1, backgroundColor: "black" }}>
            <View testID="window" style={{ width: 600, height: 200, overflow: "hidden", backgroundColor: "black" }}>
                <View style={{ position: "absolute", left, top: 0, width: 4000, height: 600, transform: [{ scale: zoom }], transformOrigin: [0, 0] }}>
                    <Text style={{ color: "white", fontSize }}>{text}</Text>
                </View>
            </View>
        </View>,
    )
    advanceFrames(3)
}

/** The window as it shows with text rasterized at `scale` times. */
function shownAt(scale: number) {
    magerie.setTextRasterScale(scale)
    return readRegion("window")
}

describeIf(HAS_ATLAS, "large text on the glyph atlas (#1508)", () => {
    afterEach(() => {
        magerie.setTextRasterScale(1)
        magerie.debugConfigureGlyphAtlas(2048, 8)
    })

    test("a frame that needs more pages than there are still draws every letter as itself", () => {
        mountTestHarness(
            <View testID="lines" style={{ width: 760, height: 400, backgroundColor: "black" }}>
                {[30, 31, 32, 33].map(fontSize => (
                    <Text key={fontSize} style={{ color: "white", fontSize }}>abcdefghijklmnopqrstuvwxyzABCDEFGHIJ</Text>
                ))}
            </View>,
        )
        advanceFrames(3)
        magerie.debugConfigureGlyphAtlas(2048, 8)
        const roomy = readRegion("lines")
        expect(inkBounds(roomy)).not.toBeNull()

        magerie.debugConfigureGlyphAtlas(256, 2)
        const tight = readRegion("lines")
        expect(magerie.debugGlyphAtlas()!.evictionCount).toBeGreaterThan(0)
        expect(diffPixels(roomy, tight, 24).count).toBe(0)
    })

    test("a headline seen small, before the raster scale has followed the zoom, keeps its letters", () => {
        mountHeadline(HEADLINE, 130, 0.25)
        const settled = shownAt(1)
        const during = shownAt(8)
        expect(diffPixels(settled, during, 64).count).toBeLessThan(60)
        expect(magerie.debugGlyphAtlas()!.evictionCount).toBe(0)
    })

    test("zoomed in on a headline, the letters shown are right and the ones off screen take no room", () => {
        mountHeadline(HEADLINE, 120, 4, -1200)
        // Raster scale 4 is as crisp here and fits the pages without the fix.
        const settled = shownAt(4)
        const closer = shownAt(8)
        expect(diffPixels(settled, closer, 128).count).toBeLessThan(200)
        const before = magerie.debugGlyphAtlas()!.evictionCount
        magerie.forceRender()
        expect(magerie.debugGlyphAtlas()!.evictionCount).toBe(before)
    })

    test("a letter larger than an atlas page draws", () => {
        mountHeadline("H", 300, 0.5)
        const settled = shownAt(1)
        const during = shownAt(8)
        expect(inkBounds(settled)).not.toBeNull()
        expect(diffPixels(settled, during, 64).count).toBeLessThan(60)
    })
}, { platformGated: magerie.platform !== "macos" })
