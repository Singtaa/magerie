// An Image node draws its canvas smooth at ordinary zooms and crisp only at
// close-ups, from 4 device pixels per canvas pixel: at very high zoom the
// individual pixels must show through, as in Photoshop. Nearest from 1x up
// (58baf3a55) drew each canvas texel as a hard block at every zoom past 100%
// on a 2x display: a solid stroke's anti-aliased edge became stair steps and
// the Pencil's grain square speckles ("the brushes are kinda pixelated and
// grainy").
//
// Strategy: alternating 1-texel black | white columns in the node's own
// ImageControl, scaled as the board zoom scales it, to `mag` device pixels
// per texel. Filtered, most pixels along a row mix two columns; nearest,
// every pixel is pure black or white.

import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, advanceFrames, readRegion } from "./framework"
import { ImageControl } from "../src/node-graph/controls"

const TEX_W = 32
const TEX_H = 8

function makeStripeTexture(): string {
    const gpu = magerie.gpu!
    const tex = gpu.createBlankTexture(TEX_W, TEX_H, 0, 0, 0, 1)
    const white = gpu.createBlankTexture(1, TEX_H, 1, 1, 1, 1)
    for (let x = 1; x < TEX_W; x += 2) gpu.blitTexture(tex, white, x, 0, 0, 0, 1, TEX_H, 0, 1.0)
    gpu.releaseTexture(white)
    return tex
}

/** Mounts the stripes in an ImageControl at `mag` device pixels per texel
 *  and reads the middle row, one value per DEVICE pixel: its luminance. */
function rowAt(mag: number): number[] {
    const tex = makeStripeTexture()
    const dpr = magerie.getDevicePixelRatio()
    // Contain never upscales: at TEX_W x TEX_H points the texture draws one
    // texel per point (dpr device pixels), then the board-zoom scale.
    const scale = mag / dpr
    mountTestHarness(
        <View style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800 }}>
            <View style={{ position: "absolute", left: 0, top: 0, width: TEX_W, height: TEX_H, transformOrigin: [0, 0], transform: [{ scale }] }}>
                <ImageControl label="t" value="" outputTextureId={tex} imageTestID="stripes" displaySize={{ width: TEX_W, height: TEX_H }} />
            </View>
        </View>
    )
    advanceFrames(2)
    magerie.flushLayout()
    magerie.forceRender()
    const shot = readRegion({ x: 0, y: Math.floor(TEX_H * scale / 2), width: TEX_W * scale, height: 1 }, { device: true })
    magerie.gpu!.releaseTexture(tex)
    const w = Math.round(TEX_W * mag)
    const row: number[] = []
    for (let x = 0; x < w; x++) {
        const px = shot.at(x, 0)
        row.push((px.r + px.g + px.b) / 3)
    }
    return row
}

/** Pure and mixed device pixels, clear of the two outer columns where the
 *  edge clamps. */
function classify(row: number[]): { pure: number; mixed: number } {
    let pure = 0, mixed = 0
    for (let x = Math.ceil(row.length * 0.1); x < Math.floor(row.length * 0.9); x++) {
        const lum = row[x]
        if (lum < 20 || lum > 235) pure++
        else mixed++
    }
    return { pure, mixed }
}

describe("Image node canvas: smooth at ordinary zooms, crisp pixels at close-ups", () => {
    for (const mag of [1.5, 2, 3.9]) {
        test(`at ${mag} device px per canvas pixel the columns blend (filtered)`, () => {
            const { pure, mixed } = classify(rowAt(mag))
            // Liveness: the stripes are on screen.
            expect(pure + mixed).toBeGreaterThan(20)
            expect(mixed).toBeGreaterThan(pure)
        })
    }

    for (const mag of [4, 10]) {
        test(`at ${mag} device px per canvas pixel every pixel is one whole column (nearest)`, () => {
            const { pure, mixed } = classify(rowAt(mag))
            expect(pure).toBeGreaterThan(20)
            expect(mixed).toBe(0)
        })
    }

    test("at 10x each canvas pixel is exactly 10 device pixels, its edges on device pixel boundaries", () => {
        const row = rowAt(10)
        const dark = row.map(l => l < 128)
        // Run lengths of one colour, between the first and last change, so
        // the clamped outer columns do not count.
        const runs: number[] = []
        let start = -1
        for (let x = 1; x < dark.length; x++) {
            if (dark[x] === dark[x - 1]) continue
            if (start >= 0) runs.push(x - start)
            start = x
        }
        // Liveness: most of the 32 columns read.
        expect(runs.length).toBeGreaterThan(20)
        for (const r of runs) expect(r).toBe(10)
    })
})
