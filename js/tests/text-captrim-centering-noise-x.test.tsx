// Diagnostic test mirroring the Noise node's X label setup: a 24px-tall
// dark rounded rectangle with a `textBoxTrim:"cap"` Text label, font-size
// 15, centered via alignItems. User reported the cap visual centre lands
// ~1.5 logical px above container centre in 4K (2x scale) screenshots.
// This test reads pixel rows so we can see the actual rendered position
// and triage where the asymmetry comes from.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getElement } from "./framework"

function findLitRange(x: number, yStart: number, yEnd: number, threshold = 150): { top: number; bottom: number } | null {
    let top = -1
    let bottom = -1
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

describe("textBoxTrim:'cap' centering in NumberControl-style container", () => {
    test("X label in a 24px-tall dark bar — measure rendered cap-line / baseline vs container edges", () => {
        const FONT_SIZE = 15
        const BAR_H = 24
        mountTestHarness(
            <View style={{ padding: 30, backgroundColor: "#000" }}>
                <View
                    testID="bar"
                    style={{
                        height: BAR_H,
                        width: 120,
                        backgroundColor: "#222",
                        borderRadius: 4,
                        overflow: "hidden",
                    }}
                >
                    <View
                        style={{
                            position: "absolute",
                            left: 0, right: 0, top: 0, bottom: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            paddingHorizontal: 8,
                            justifyContent: "space-between",
                        }}
                    >
                        <Text testID="x" style={{ fontSize: FONT_SIZE, color: "#fff", textBoxTrim: "cap" }}>X</Text>
                    </View>
                </View>
            </View>
        )
        magerie.forceRender()

        const fm = magerie.getFontMetrics({ fontSize: FONT_SIZE })
        const bar = getElement("bar").getScreenRect()
        const xRect = getElement("x").getScreenRect()

        // Sample multiple X columns and find the longest lit run — that's the
        // column through the X's diagonals (which span full cap-line to
        // baseline).
        let best: { top: number; bottom: number; x: number } | null = null
        for (let dx = 0; dx < Math.round(xRect.width); dx++) {
            const x = Math.round(xRect.x + dx)
            const r = findLitRange(x, Math.floor(bar.y - 4), Math.ceil(bar.y + bar.height + 4))
            if (r === null) continue
            const run = r.bottom - r.top
            if (best === null || run > best.bottom - best.top) best = { ...r, x }
        }
        expect(best).not.toBeNull()
        if (best === null) return

        const expectedCapTop = xRect.y  // textBoxTrim:"cap" → cap-line at rect top
        const expectedBaseline = xRect.y + xRect.height  // baseline at rect bottom
        const aboveCap = best.top - bar.y
        const belowBase = (bar.y + bar.height) - best.bottom

        // Pin the symmetric centering. Pre-fix the asymmetry was 2 logical
        // pixels CONTINUOUS (cap visual centre sat well above the bar centre).
        // Since the ui-audit baseline work (grid-quantized Yoga text heights +
        // atlas baseline snapping), the continuous asymmetry here is 0.76px -
        // but the snapped baseline sits exactly ON a device-grid line, so the
        // row-quantized reading of "last lit row" can report |a-b| = 2 for a
        // sub-pixel truth (ink bottom lands a hair above the line, top a hair
        // below). <=2 in row units still catches the original bug, which read
        // 3+ under this detection once the ink truly sat 1.5px+ off-centre;
        // the cross-text alignment that users actually see is pinned at
        // EXACT zero in ui-audit-ink.test.tsx (TB5c/TB5d) and
        // ui-audit-gallery.test.tsx (TB5 rows).
        expect(Math.abs(aboveCap - belowBase)).toBeLessThanOrEqual(2)
        // Sanity check the engine metrics didn't shift unexpectedly.
        expect(xRect.height).toBeGreaterThan(fm.capHeight - 1)
        expect(xRect.height).toBeLessThan(fm.capHeight + 3)
        // Suppress unused-variable warnings on the helper values; keeping
        // them named documents the geometry for the next reader.
        void expectedCapTop; void expectedBaseline
        void best.x
    })
})
