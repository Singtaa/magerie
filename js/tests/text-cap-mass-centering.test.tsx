// Pins the cap-mass-centered layout model. The bug we are guarding against:
// before this fix, single-line text in a flex-centered container had its
// rect centered correctly, but the cap visual centre sat above the
// container's centre for fonts whose cap-height is near the top of their
// ascent zone (Segoe UI does this; SF Pro doesn't). The fix: size the
// text's layout box so the cap-mass visual centre coincides with the box
// vertical centre. Then flex-centering puts the cap-mass at the container
// centre for every font.
//
// Sampling: a capital "H" has a thick stem (so center-sample hits its mass)
// and well-defined cap-top + baseline (the two horizontal extents of the
// stem). We scan the column under the stem and take the first / last lit
// rows to derive cap-top and baseline, then check that their midpoint
// aligns with the container's vertical centre.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getElement } from "./framework"

// Scan a vertical strip across many X columns inside the text rect and find
// the column with the longest lit run. That's the column running through
// the glyph stem (where cap-top and baseline land at well-defined rows).
// Returns the lit range for that best column. Falls back to null if no
// column has any lit pixels above threshold.
function findGlyphRange(rect: { x: number; y: number; width: number; height: number },
                        yStart: number, yEnd: number, threshold = 150): { top: number; bottom: number } | null {
    let best: { top: number; bottom: number } | null = null
    const xStart = Math.round(rect.x)
    const xEnd = Math.round(rect.x + rect.width)
    for (let x = xStart; x < xEnd; x++) {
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
        if (top >= 0) {
            const run = bottom - top
            if (best === null || run > best.bottom - best.top) {
                best = { top, bottom }
            }
        }
    }
    return best
}

describe("cap-mass-centered layout (single-line in fixed-height containers)", () => {
    // Sizes chosen to span small UI (toolbar 24px), medium (button 32px), and
    // large (header row 48px). Font sizes representative of the codebase.
    const cases = [
        { containerH: 24, fontSize: 11 },
        { containerH: 28, fontSize: 13 },
        { containerH: 32, fontSize: 14 },
        { containerH: 40, fontSize: 16 },
        { containerH: 48, fontSize: 20 },
    ]

    for (const { containerH, fontSize } of cases) {
        test(`cap visual centre aligns with container centre (${containerH}px container, ${fontSize}px text)`, () => {
            mountTestHarness(
                <View style={{ padding: 30, backgroundColor: "#000" }}>
                    <View
                        testID="c"
                        style={{
                            height: containerH,
                            width: 80,
                            justifyContent: "center",
                            alignItems: "center",
                            backgroundColor: "#111",
                        }}
                    >
                        <Text testID="t" style={{ fontSize, color: "#fff" }}>H</Text>
                    </View>
                </View>
            )
            magerie.forceRender()

            const cr = getElement("c").getScreenRect()
            const tr = getElement("t").getScreenRect()

            const yStart = Math.floor(cr.y - 2)
            const yEnd = Math.ceil(cr.y + cr.height + 2)
            const litRange = findGlyphRange(tr, yStart, yEnd)
            expect(litRange).not.toBeNull()
            if (litRange === null) return

            const capCentre = (litRange.top + litRange.bottom) / 2
            const containerCentre = cr.y + cr.height / 2

            // ±1.5px tolerance absorbs subpixel rasterisation rounding (the
            // readPixel scan walks integer rows, anti-aliased glyph edges
            // measure off by ~1px) and the ceil() in Measure that adds up to
            // 0.5px asymmetric padding below the glyph. Anything beyond this
            // means the cap-mass is *visibly* off-centre — the bug the
            // refactor was meant to fix.
            expect(Math.abs(capCentre - containerCentre)).toBeLessThanOrEqual(1.5)
        })
    }
})
