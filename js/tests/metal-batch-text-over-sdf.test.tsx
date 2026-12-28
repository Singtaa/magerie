// Text over a rounded background survives an atlas page switch mid-string
// (#619 field bug, 2026-09-08).
//
// The hierarchy panel's selected row lost its label after ten seconds of
// panning: the tooltip HUD's text had opened a second glyph-atlas page, the
// re-laid-out row's remove glyph landed there, and the resulting texture-key
// change inside the row flushed the label's quads while the row's rounded
// highlight (SDF batch, submitted earlier) was still pending. At the clip
// boundary the SDF batch flushed AFTER the label and painted over it.
//
// AddTexturedQuadUV now flushes the earlier batches before the textured one
// on a key change (the PushClip / PopClip order). This pins it with the same
// mechanism: a tiny atlas page forces a page switch inside one label.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, advanceFrames, getRect } from "./framework"
import { View, Text } from "../src/magerie-react"

const HAS_ATLAS = typeof magerie.debugGlyphAtlas === "function" && magerie.debugGlyphAtlas() !== null

function litPixels(rect: { x: number; y: number; width: number; height: number }, x0: number, x1: number): number {
    let n = 0
    for (let x = rect.x + x0; x < rect.x + x1; x += 2) {
        for (let y = rect.y; y < rect.y + rect.height; y += 2) {
            const px = magerie.readPixel(x, y)
            if (px && px.r > 200 && px.g > 200 && px.b > 200) n++
        }
    }
    return n
}

describeIf(HAS_ATLAS, "metal batch - text over a rounded background across an atlas page switch", () => {
    test("every glyph of the label stays visible", () => {
        try {
            // 96px pages: at fontSize 34 a page holds a couple of glyphs, so
            // the label below spans several pages = several texture switches
            // inside one text draw, with the row's SDF highlight pending.
            expect(magerie.debugConfigureGlyphAtlas(96, 8)).toBe(true)
            mountTestHarness(
                <View testID="root" style={{ flex: 1, backgroundColor: "#101010", padding: 20 }}>
                    <View testID="list" style={{ width: 400, height: 120, overflow: "hidden" }} scrollEnabled contentSize={{ width: 0, height: 400 }}>
                        <View testID="row" style={{ position: "absolute", left: 0, top: 20, right: 0, height: 60, borderRadius: 6, backgroundColor: "#3a3a3a", flexDirection: "row", alignItems: "center", paddingLeft: 10 }}>
                            <View style={{ width: 16, height: 16, borderRadius: 4, backgroundColor: "#ff8800", marginRight: 10 }} />
                            <Text testID="label" style={{ color: "#ffffff", fontSize: 34 }}>WHMKQBDG</Text>
                        </View>
                    </View>
                </View>,
            )
            advanceFrames(3)
            magerie.forceRender()
            magerie.forceRender()
            const stats = magerie.debugGlyphAtlas()!
            // Liveness: the label really did spill across pages.
            expect(stats.pageCount).toBeGreaterThan(1)
            const rect = getRect("label")
            expect(rect.width > 100).toBe(true)
            const left = litPixels(rect, 0, 40)
            const right = litPixels(rect, rect.width - 40, rect.width)
            // Bug mode: the glyphs before the first page switch were flushed
            // under the highlight -> the left end reads as background.
            expect(left > 0).toBe(true)
            expect(right > 0).toBe(true)
        } finally {
            magerie.debugConfigureGlyphAtlas(2048, 8)
        }
    })
}, { platformGated: magerie.platform !== "macos" })
