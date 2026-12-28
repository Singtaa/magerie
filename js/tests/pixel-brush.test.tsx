// The Pixel brush lays hard, whole-pixel marks (docs/brush-pixel.md): no
// antialiasing, dabs snapped to the canvas pixel grid, one pixel per step on
// a line at any angle (Bresenham between dabs plus the pixel-perfect corner
// drop, in Canvas::Dab), and a size that is a whole-pixel diameter.
//
// Driven at the native canvas (beginStroke / dab / commitStroke), the layer
// every board stroke lands on, and read back byte for byte.

import { describe, test, expect, describeIf } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import type { CanvasStrokeOpts } from "../src/magerie"

const W = 32
const H = 32
const COLOR = { r: 200 / 255, g: 100 / 255, b: 50 / 255, a: 1 }

/** x, y, radius (canvas px), opacity. */
type PixelDab = [number, number, number, number?]

function pixelOpts(extra: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts {
    return {
        size: 1, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
        blendMode: "normal", color: COLOR, pixelShape: "round",
        ...extra,
    }
}

/** Each stroke painted live on one fresh layer; the layer's bytes. */
function paint(strokes: PixelDab[][], opts: CanvasStrokeOpts = pixelOpts()): Uint8Array {
    const h = magerie.canvas!.create(W, H)!
    const layer = h.addLayer()
    const tex = h.layerTextureId(layer)
    for (const dabs of strokes) {
        if (!h.beginStroke(layer, opts)) { h.release(); throw new Error("beginStroke failed") }
        for (const [x, y, r, o] of dabs) h.dab(x, y, r, o ?? 1, 0)
        if (h.commitStroke() === null) { h.release(); throw new Error("commitStroke returned null") }
    }
    const rb = magerie.gpu!.readbackTexture(tex)
    h.release()
    if (!rb) throw new Error("readback failed")
    return new Uint8Array(rb.data)
}

/** The same dabs through renderDabs, the brush preview and thumbnail path. */
function paintOffscreen(dabs: PixelDab[], opts: CanvasStrokeOpts = pixelOpts()): Uint8Array {
    const h = magerie.canvas!.create(W, H)!
    const layer = h.addLayer()
    const tex = h.layerTextureId(layer)
    const packed = new Float32Array(dabs.length * 5)
    dabs.forEach(([x, y, r, o], i) => {
        packed[i * 5] = x; packed[i * 5 + 1] = y; packed[i * 5 + 2] = r
        packed[i * 5 + 3] = o ?? 1; packed[i * 5 + 4] = 0
    })
    if (h.renderDabs(layer, packed, opts) === false) { h.release(); throw new Error("renderDabs failed") }
    const rb = magerie.gpu!.readbackTexture(tex)
    h.release()
    if (!rb) throw new Error("readback failed")
    return new Uint8Array(rb.data)
}

/** Dabs every `step` px from (x0, y0) to (x1, y1), both ends included. */
function line(x0: number, y0: number, x1: number, y1: number, step: number, radius = 0.5): PixelDab[] {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step))
    const out: PixelDab[] = []
    for (let i = 0; i <= n; i++) out.push([x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, radius])
    return out
}

function touched(px: Uint8Array): Array<[number, number]> {
    const out: Array<[number, number]> = []
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 0) out.push([x, y])
    }
    return out
}

/** Every pixel either the exact brush colour or untouched (0,0,0,0). */
function expectWholePixels(px: Uint8Array, label: string): void {
    for (let i = 0; i < W * H; i++) {
        const [r, g, b, a] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]]
        if (a === 0 && r === 0 && g === 0 && b === 0) continue
        if (r !== 200 || g !== 100 || b !== 50 || a !== 255) {
            throw new Error(`${label}: pixel (${i % W}, ${(i / W) | 0}) is ${r},${g},${b},${a}, not 200,100,50,255 or empty`)
        }
    }
}

/** A thin line: one pixel per step along its major axis, each step at most
 *  one pixel across. A doubled pixel (an L corner) or a gap breaks it. */
function expectOnePixelLine(px: Uint8Array, xMajor: boolean, label: string): number {
    const pts = touched(px)
    const byMajor = new Map<number, number[]>()
    for (const [x, y] of pts) {
        const k = xMajor ? x : y
        byMajor.set(k, [...(byMajor.get(k) ?? []), xMajor ? y : x])
    }
    const keys = [...byMajor.keys()].sort((a, b) => a - b)
    for (let i = 0; i < keys.length; i++) {
        const minors = byMajor.get(keys[i])!
        if (minors.length !== 1) throw new Error(`${label}: ${minors.length} pixels at ${xMajor ? "x" : "y"}=${keys[i]} (${minors.join(",")})`)
        if (i > 0) {
            if (keys[i] !== keys[i - 1] + 1) throw new Error(`${label}: gap after ${xMajor ? "x" : "y"}=${keys[i - 1]}`)
            const jump = Math.abs(minors[0] - byMajor.get(keys[i - 1])![0])
            if (jump > 1) throw new Error(`${label}: a ${jump} px jump at ${xMajor ? "x" : "y"}=${keys[i]}`)
        }
    }
    return pts.length
}

describeIf(isGPUAvailable(), "the Pixel brush lays whole pixels", () => {
    test("a soft brush antialiases the same 1 px diagonal (liveness)", () => {
        // Without pixelShape the round stamp's rim smoothstep leaves partial
        // alpha: the assertions below would fail on today's stamp.
        const px = paint([line(4.3, 4.6, 27.1, 19.2, 0.2)], pixelOpts({ pixelShape: undefined }))
        const partial = touched(px).filter(([x, y]) => px[(y * W + x) * 4 + 3] < 255)
        expect(partial.length).toBeGreaterThan(0)
    })

    test("a 1 px line stays one pixel per step at any angle", () => {
        for (const deg of [0, 7, 22.5, 30, 45, 60, 67.5, 83, 90]) {
            const a = deg * Math.PI / 180
            const x0 = 4.3, y0 = 4.6
            const px = paint([line(x0, y0, x0 + 23 * Math.cos(a), y0 + 23 * Math.sin(a), 0.2)])
            expectWholePixels(px, `${deg} deg`)
            const n = expectOnePixelLine(px, Math.abs(Math.cos(a)) >= Math.abs(Math.sin(a)), `${deg} deg`)
            // One pixel per step along the longer axis: 23 cos 45 spans 17.
            expect(n).toBeGreaterThan(16)
            // On a diagonal both axes hold: no doubled pixel in a row either.
            if (deg === 45) expectOnePixelLine(px, false, "45 deg, rows")
        }
    })

    test("a slow curve has no doubled pixels and no gaps", () => {
        // Sub-pixel steps along a curve shallower than 45 degrees everywhere
        // (slope at most 0.94): each column holds exactly one pixel.
        const dabs: PixelDab[] = []
        for (let x = 2.2; x <= 29.8; x += 0.05) dabs.push([x, 16.3 + 3 * Math.sin(x / 3.2), 0.5])
        const px = paint([dabs])
        expectWholePixels(px, "slow curve")
        expect(expectOnePixelLine(px, true, "slow curve")).toBe(28)
    })

    test("a fast stroke leaves no gap between its dabs", () => {
        const px = paint([line(3.5, 5.5, 28.5, 26.5, 6)])
        expectWholePixels(px, "fast stroke")
        expectOnePixelLine(px, true, "fast stroke")
        expect(touched(px).length).toBe(26)
    })

    test("the last pixel lands at lift", () => {
        expect(touched(paint([[[10.6, 10.4, 0.5]]]))).toEqual([[10, 10]])
        expect(touched(paint([line(5.5, 5.5, 8.5, 5.5, 1)]))).toEqual([[5, 5], [6, 5], [7, 5], [8, 5]])
    })

    test("size is a whole-pixel diameter", () => {
        // [radius, diameter, round count]: d = max(1, round(2r)), the pixels
        // whose centres lie inside the d-wide disc.
        const cases: Array<[number, number, number]> = [
            [0.2, 1, 1], [0.5, 1, 1], [1, 2, 4], [1.2, 2, 4], [1.3, 3, 9],
            [1.5, 3, 9], [2, 4, 12], [2.5, 5, 21], [3, 6, 32],
        ]
        for (const [r, d, count] of cases) {
            const px = paint([[[16.37, 15.81, r]]])
            expectWholePixels(px, `r=${r}`)
            const pts = touched(px)
            expect(pts.length).toBe(count)
            const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
            expect(Math.max(...xs) - Math.min(...xs) + 1).toBe(d)
            expect(Math.max(...ys) - Math.min(...ys) + 1).toBe(d)
        }
    })

    test("an odd size centres on a pixel, an even one on a pixel corner", () => {
        expect(touched(paint([[[10.6, 10.4, 0.5]]]))).toEqual([[10, 10]])
        expect(touched(paint([[[10.6, 10.4, 1]]]))).toEqual([[10, 9], [11, 9], [10, 10], [11, 10]])
        expect(touched(paint([[[10.6, 10.4, 1.5]]])).length).toBe(9)
        expect(touched(paint([[[10.6, 10.4, 1.5]]]))[0]).toEqual([9, 9])
    })

    test("the square tip fills its whole d x d box", () => {
        for (const [r, d] of [[0.5, 1], [1, 2], [1.5, 3], [2, 4], [3, 6]]) {
            const px = paint([[[16.37, 15.81, r]]], pixelOpts({ pixelShape: "square" }))
            expectWholePixels(px, `square r=${r}`)
            expect(touched(px).length).toBe(d * d)
        }
    })

    test("a pressure ramp steps in whole pixels", () => {
        const dabs: PixelDab[] = []
        for (let x = 3; x <= 28; x += 0.25) dabs.push([x, 16, 0.5 + 2.5 * (x - 3) / 25])
        const px = paint([dabs])
        expectWholePixels(px, "pressure ramp")
        const heights: number[] = []
        for (let x = 0; x < W; x++) {
            let n = 0
            for (let y = 0; y < H; y++) if (px[(y * W + x) * 4 + 3] > 0) n++
            if (n > 0) heights.push(n)
        }
        expect(heights[0]).toBe(1)
        expect(Math.max(...heights)).toBeGreaterThan(4)
        for (let i = 1; i < heights.length - 3; i++) {
            if (heights[i] < heights[i - 1]) throw new Error(`the ramp narrows at column ${i}: ${heights.join(",")}`)
        }
    })

    test("a stroke that crosses itself does not build up", () => {
        // Flow 0.5 everywhere, a loop over its own start: the crossing must
        // hold the same alpha as the rest (Glaze keeps the first-down max).
        const dabs: PixelDab[] = []
        for (let t = 0; t <= 2.2 * Math.PI; t += 0.02) {
            dabs.push([16 + 9 * Math.sin(2 * t), 16 + 9 * Math.sin(t), 1.5, 0.5])
        }
        const px = paint([dabs])
        const pts = touched(px)
        expect(pts.length).toBeGreaterThan(60)
        const [x0, y0] = pts[0]
        const ref = Array.from(px.subarray((y0 * W + x0) * 4, (y0 * W + x0) * 4 + 4))
        expect(ref[3]).toBeGreaterThan(110)
        expect(ref[3]).toBeLessThan(145)
        for (const [x, y] of pts) {
            const got = Array.from(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4))
            if (got.join(",") !== ref.join(",")) throw new Error(`(${x}, ${y}) is ${got.join(",")}, not ${ref.join(",")}`)
        }
    })

    test("a preview lays the same pixels as the live stroke", () => {
        const dabs: PixelDab[] = []
        for (let x = 2.2; x <= 29.8; x += 0.3) dabs.push([x, 16.3 + 6 * Math.sin(x / 4), 0.5 + (x % 3) / 2])
        const live = paint([dabs])
        const offscreen = paintOffscreen(dabs)
        expect(touched(live).length).toBeGreaterThan(40)
        for (let i = 0; i < live.length; i++) {
            if (live[i] !== offscreen[i]) {
                const p = i >>> 2
                throw new Error(`preview differs at (${p % W}, ${(p / W) | 0}): live ${live[i]}, preview ${offscreen[i]}`)
            }
        }
    })
})
