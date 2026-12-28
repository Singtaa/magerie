// Pins single-line TextInput cap-mass centering. Sister test to
// text-cap-mass-centering.test.tsx but on <TextInput>. Catches the regression
// where TextInputElement's single-line render path used the old
// "ascent-top" draw-origin formula (rect.y + (rect.height - capHeight)/2 -
// (ascent - capHeight)) after the engine moved to cap-mass-centered geometry
// — for fonts where descent > ascent - capHeight (SF Pro at fs=16/18) the
// rendered text drifted ~2.8px below container centre. Layout-rect tests
// (text-textinput-baseline.test.tsx) couldn't catch it because the rect
// itself was always centered — only the glyphs inside drifted.
//
// Cases include the two real-world bug sites: ChatBox input bar (fs=16) and
// OmniMenu search (fs=18). Both have SF Pro descent > aboveCap by ~1–3px.

import React from "react"
import { View, TextInput } from "magerie-react"
import { describe, test, expect, mountTestHarness, getElement } from "./framework"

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

describe("TextInput cap-mass centering (single-line)", () => {
    const cases = [
        { containerH: 24, fontSize: 11 },  // dense panel control
        { containerH: 28, fontSize: 13 },  // baseline UI input
        { containerH: 34, fontSize: 16 },  // chat input bar — bug site
        { containerH: 40, fontSize: 18 },  // omni-menu search — bug site
    ]

    for (const { containerH, fontSize } of cases) {
        test(`cap centre aligns with container centre (${containerH}px container, fs=${fontSize})`, () => {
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
                        <TextInput
                            testID="ti"
                            defaultValue="H"
                            style={{
                                width: 40,
                                fontSize,
                                color: "#fff",
                                paddingHorizontal: 0,
                                paddingVertical: 0,
                                backgroundColor: "transparent",
                                focusedBorderColor: "transparent",
                            }}
                        />
                    </View>
                </View>
            )
            magerie.forceRender()

            const cr = getElement("c").getScreenRect()
            const tr = getElement("ti").getScreenRect()

            const yStart = Math.floor(cr.y - 2)
            const yEnd = Math.ceil(cr.y + cr.height + 2)
            const litRange = findGlyphRange(tr, yStart, yEnd)
            expect(litRange).not.toBeNull()
            if (litRange === null) return

            const capCentre = (litRange.top + litRange.bottom) / 2
            const containerCentre = cr.y + cr.height / 2

            // ±1.5px tolerance matches text-cap-mass-centering.test.tsx — see
            // that file for the rationale (subpixel AA + ceil rounding).
            expect(Math.abs(capCentre - containerCentre)).toBeLessThanOrEqual(1.5)
        })
    }
})
