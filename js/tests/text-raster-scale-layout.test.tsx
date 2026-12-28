// A Text's layout height does not depend on the text raster scale (#737).
//
// The raster scale is a QUALITY knob: a zoomed board sets it (500 ms after a
// zoom stops) so glyphs rasterize crisply, and it is process-global, so every
// Text made after a zoom, screen-space UI included, is measured while it is
// set. TextElement's measure quantized the height it hands Yoga to a grid of
// the raster scale, while Yoga rounds on its own grid (its point scale factor,
// fixed at startup). Two different grids: a 15 px label measured 11 px at
// scale 1, 12 at 1.05, 11 at 1.3, 12 at 1.5 (Mac, DPR 2), and a context menu of
// 11 such rows came out 5 px taller after a pinch. The height now quantizes to
// Yoga's grid, the one it is actually laid out on.

import React from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, flushAll, mountTestHarness, afterEach } from "./framework"
import { getRect } from "./framework/utils"
import { BodyText } from "../src/components"

const SCALES = [1, 1.05, 1.3, 1.5, 2, 3.7]

/** A fresh element's height: a Text already laid out keeps its size, so each
 *  reading mounts anew. */
function freshHeight(node: React.ReactElement, testID: string): number {
    mountTestHarness(<View style={{ width: 900, height: 600 }}>{node}</View>)
    flushAll()
    magerie.flushLayout()
    return getRect(testID).height
}

const label = <Text testID="raster-label" style={{ fontSize: 15 }}>Copy</Text>
const small = <Text testID="raster-small" style={{ fontSize: 11 }}>Rename node</Text>
const paragraph = (
    <View style={{ width: 160 }}>
        <BodyText testID="raster-body" style={{ fontSize: 13 }}>A wrapped description that runs onto a few lines of copy</BodyText>
    </View>
)

describe("text layout height ignores the text raster scale (#737)", () => {
    afterEach(() => { magerie.setTextRasterScale(1) })

    for (const [name, node, id] of [["a 15 px label", label, "raster-label"], ["an 11 px label", small, "raster-small"], ["a wrapped BodyText", paragraph, "raster-body"]] as const) {
        test(`${name} measures the same at every raster scale`, () => {
            const heights: string[] = []
            for (const s of SCALES) {
                magerie.setTextRasterScale(s)
                // Liveness: the scale really is set (clamped to 1..8).
                expect(Math.abs(magerie.getTextRasterScale() - s) < 1e-4).toBe(true)
                heights.push(`${s}:${freshHeight(node, id)}`)
            }
            magerie.setTextRasterScale(1)
            const base = freshHeight(node, id)
            expect(base > 0).toBe(true)
            expect(heights.join(" ")).toBe(SCALES.map(s => `${s}:${base}`).join(" "))
        })
    }
})
