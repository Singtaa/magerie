// imageRendering: "pixelated" — crisp magnification (#336).
//
// When a texture is magnified far past its native resolution, the
// `imageRendering: "pixelated"` style must sample nearest-neighbor so
// individual texels stay sharp, instead of the bilinear blur that the
// board showed before. The board image-node display opts into this so
// close-up zooms show crisp pixels (from 4 device px per texel).
//
// Strategy: build a 4x4 texture split black | white down the middle, then
// stretch it into a 200x200 Image (50x magnification). With nearest the
// black->white boundary is a 1-pixel hard step; with bilinear it ramps
// across ~50px (texel-center to texel-center). Counting mid-gray pixels in
// a window around the boundary distinguishes the two unambiguously, and a
// hard step is only possible under nearest at this magnification.

import { View, Image } from "magerie-react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"

// Build a 4x4 texture: left 2 columns black, right 2 columns white.
// Returns the texture id (caller releases).
function makeSplitTexture(): string {
    const gpu = magerie.gpu!
    const tex = gpu.createBlankTexture(4, 4, 0, 0, 0, 1)        // all black
    const white = gpu.createBlankTexture(2, 4, 1, 1, 1, 1)      // 2x4 white
    // Blit the white block into the right half (dstX=2).
    gpu.blitTexture(tex, white, 2, 0, 0, 0, 2, 4, 0, 1.0)
    gpu.releaseTexture(white)
    return tex
}

// Alternating 1-texel columns, black | white | black ...: under nearest every
// device pixel is pure black or white at any magnification; under bilinear
// at a non-integer magnification almost every pixel mixes two columns.
function makeStripeTexture(w: number, h: number): string {
    const gpu = magerie.gpu!
    const tex = gpu.createBlankTexture(w, h, 0, 0, 0, 1)
    const white = gpu.createBlankTexture(1, h, 1, 1, 1, 1)
    for (let x = 1; x < w; x += 2) gpu.blitTexture(tex, white, x, 0, 0, 0, 1, h, 0, 1.0)
    gpu.releaseTexture(white)
    return tex
}

/** Mounts the stripes at `mag` device pixels per texel and counts pure and
 *  mixed pixels along the middle row. */
function scanStripesAt(mag: number): { pure: number; mixed: number } {
    const texW = 64, texH = 8
    const tex = makeStripeTexture(texW, texH)
    const dpr = magerie.getDevicePixelRatio()
    const w = texW * mag / dpr, h = texH * mag / dpr
    mountTestHarness(
        <View style={{ position: "absolute", left: 0, top: 0, width: 400, height: 100, backgroundColor: "#ff0000" }}>
            <Image
                testID="stripes-image"
                textureId={tex}
                resizeMode="stretch"
                style={{ position: "absolute", left: 0, top: 0, width: w, height: h, imageRendering: "pixelated" }}
            />
        </View>
    )
    advanceFrames(2)
    magerie.flushLayout()
    magerie.forceRender()
    let pure = 0, mixed = 0
    // Clear of the two outer columns, where the edge clamps.
    for (let x = Math.ceil(w * 0.1); x < Math.floor(w * 0.9); x++) {
        const px = magerie.readPixel(x, Math.floor(h / 2))
        if (!px) continue
        const lum = (px.r + px.g + px.b) / 3
        if (lum < 20 || lum > 235) pure++
        else mixed++
    }
    magerie.gpu!.releaseTexture(tex)
    return { pure, mixed }
}

// Count black / white / mid-gray pixels along a horizontal scan across the
// boundary. The texture's black|white split is at texel x=2, which under a
// 4->200 stretch lands at screen x = 100.
function scanBoundary(): { black: number; white: number; mid: number } {
    let black = 0, white = 0, mid = 0
    const y = 100
    for (let x = 70; x <= 130; x++) {
        const px = magerie.readPixel(x, y)
        if (!px) continue
        const lum = (px.r + px.g + px.b) / 3
        if (lum < 40) black++
        else if (lum > 215) white++
        else if (lum >= 80 && lum <= 175) mid++
    }
    return { black, white, mid }
}

describe("imageRendering pixelated (#336)", () => {
    test("pixelated keeps a magnified texel edge crisp (hard step, no gradient)", () => {
        const tex = makeSplitTexture()
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 220, height: 220, backgroundColor: "#000000" }}>
                <Image
                    testID="pixelated-image"
                    textureId={tex}
                    resizeMode="stretch"
                    style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, imageRendering: "pixelated" }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        const { black, white, mid } = scanBoundary()
        // The texture actually rendered: both sides present.
        expect(black).toBeGreaterThan(10)
        expect(white).toBeGreaterThan(10)
        // Nearest-neighbor => the black->white transition is a hard step, so
        // essentially no mid-gray pixels. Bilinear would smear ~50px of gray.
        expect(mid).toBeLessThanOrEqual(2)

        magerie.gpu!.releaseTexture(tex)
    })

    test("default (auto) bilinear smears the same edge into a gradient", () => {
        // Control: without imageRendering, the magnified edge ramps through
        // many mid-gray pixels. (On the Mac test display DPR=2, the legacy
        // default sampler is linear.) This proves the prop actually changes
        // the sampler rather than the crisp result being incidental.
        const tex = makeSplitTexture()
        mountTestHarness(
            <View style={{ position: "absolute", left: 0, top: 0, width: 220, height: 220, backgroundColor: "#000000" }}>
                <Image
                    testID="auto-image"
                    textureId={tex}
                    resizeMode="stretch"
                    style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200 }}
                />
            </View>
        )
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()

        const { black, white, mid } = scanBoundary()
        expect(black).toBeGreaterThan(5)
        expect(white).toBeGreaterThan(5)
        // Bilinear ramp => many intermediate-luminance pixels around the edge.
        expect(mid).toBeGreaterThan(10)

        magerie.gpu!.releaseTexture(tex)
    })
})

// Crisp only at close-up zooms, from kPixelatedMagnificationThreshold (4
// device px per texel) up, as Photoshop does. Nearest from 1x up
// (58baf3a55) drew painted strokes as texel blocks at every zoom past 100% on
// a 2x display.
describe("imageRendering pixelated from 4 device px per texel up", () => {
    test("at 4x on screen every pixel is a whole texel, no mixed columns", () => {
        const { pure, mixed } = scanStripesAt(4)
        expect(pure).toBeGreaterThan(20)
        expect(mixed).toBe(0)
    })

    // 3.75, not 3.9: this Image is sized by layout, and 8 texels at 3.9x
    // (15.6 pt) round to 16 pt, which is 4x. The board scales by transform.
    test("at 1.5x and 3.75x it stays smooth: the stripes blend", () => {
        for (const mag of [1.5, 3.75]) {
            const { pure, mixed } = scanStripesAt(mag)
            expect(pure + mixed).toBeGreaterThan(10)
            expect(mixed).toBeGreaterThan(pure)
        }
    })

    test("zoomed out (0.75x) it stays smooth, so the stripes blend instead of aliasing", () => {
        const { pure, mixed } = scanStripesAt(0.75)
        expect(pure + mixed).toBeGreaterThan(10)
        expect(mixed).toBeGreaterThan(pure)
    })
})

