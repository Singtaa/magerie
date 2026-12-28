// Pixel reads (#922 M16): one reader for textures, one for the screen, and
// the checks tests kept writing by hand (ink bounds, a pixel diff, the
// largest neighbour step), in place of a helper per file. Reads throw where
// the copies returned undefined or null, so a missed read cannot pass a `>`
// check or skip an `if`, and a read past the window names the frame's size.

import { expect, type Colour } from "./test"
import { getRect } from "./utils"

export interface RGBA { r: number; g: number; b: number; a: number }
export interface Area { x: number; y: number; width: number; height: number }

/** RGBA8 rows: a texture's texels, or a screen area's pixels. */
export class Pixels {
    constructor(
        readonly width: number,
        readonly height: number,
        readonly data: Uint8Array,
        /** Where they came from, for messages. */
        readonly source: string,
        /** Pixels per logical point: a device read's ratio, else 1. */
        readonly scale = 1,
    ) {}

    /** The pixel at whole (x, y); throws off the grid. */
    at(x: number, y: number): RGBA {
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= this.width || y >= this.height) {
            throw new Error(`${this.source}: no pixel at (${x}, ${y}) in ${this.width}x${this.height}`)
        }
        const i = (y * this.width + x) * 4
        const d = this.data
        return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] }
    }

    /** One channel, row by row. */
    channel(k: keyof RGBA): number[] {
        const off = k === "r" ? 0 : k === "g" ? 1 : k === "b" ? 2 : 3
        const out = new Array<number>(this.width * this.height)
        for (let i = 0; i < out.length; i++) out[i] = this.data[i * 4 + off]
        return out
    }
}

/** Straight RGBA floats, row by row: a float picture file's pixels (#1250). */
export class FloatPixels {
    constructor(
        readonly width: number,
        readonly height: number,
        readonly data: Float32Array,
        readonly source: string,
    ) {}

    /** One channel of one row. */
    row(y: number, k: keyof RGBA): number[] {
        if (!Number.isInteger(y) || y < 0 || y >= this.height) throw new Error(`${this.source}: no row ${y} in ${this.width}x${this.height}`)
        const off = k === "r" ? 0 : k === "g" ? 1 : k === "b" ? 2 : 3
        const out = new Array<number>(this.width)
        for (let x = 0; x < this.width; x++) out[x] = this.data[(y * this.width + x) * 4 + off]
        return out
    }
}

/** A picture file decoded to floats, past 8 bits (an EXR). Throws where the
 *  platform has no float decode (Windows) or the file does not read. */
export function readFloatImageFile(path: string): FloatPixels {
    const read = magerie.gpu?._readFloatImageForTests
    if (!read) throw new Error("readFloatImageFile: this platform has no float decode")
    const img = read(path)
    if (!img) throw new Error(`readFloatImageFile: ${path} did not read`)
    return new FloatPixels(img.width, img.height, img.data, path)
}

/** A texture's texels. Throws when the run has no GPU or the texture is gone. */
export function readTexture(textureId: string | null | undefined): Pixels {
    if (!textureId) throw new Error(`readTexture: no texture id (${String(textureId)})`)
    if (!magerie.gpu?.readbackTexture) throw new Error("readTexture: this run has no GPU readback")
    const rb = magerie.gpu.readbackTexture(textureId)
    if (!rb) throw new Error(`readTexture: no texture ${textureId}`)
    return new Pixels(rb.width, rb.height, rb.data, `texture ${textureId}`)
}

/** A texture's texels as floats, past 8 bits (a Bit Depth 32 chain): as
 *  stored, premultiplied; an 8-bit texture reads as byte / 255. Throws when
 *  the run has no GPU or the texture is gone. */
export function readTextureFloat(textureId: string | null | undefined): FloatPixels {
    if (!textureId) throw new Error(`readTextureFloat: no texture id (${String(textureId)})`)
    if (!magerie.gpu?.readbackTextureFloat) throw new Error("readTextureFloat: this run has no GPU readback")
    const rb = magerie.gpu.readbackTextureFloat(textureId)
    if (!rb) throw new Error(`readTextureFloat: no texture ${textureId}`)
    return new FloatPixels(rb.width, rb.height, rb.data, `texture ${textureId}`)
}

/**
 * The screen under an element or a logical area, freshly rendered. By default
 * one pixel per logical point, the one readPixel reads (the point's top-left
 * device pixel), so coordinates are points from the area's corner; with
 * `device` every device pixel, `scale` per point.
 */
export function readRegion(area: string | Area, options?: { device?: boolean }): Pixels {
    const r = typeof area === "string" ? getRect(area) : area
    const source = typeof area === "string" ? `screen "${area}"` : `screen (${r.x}, ${r.y}) ${r.width}x${r.height}`
    const s = magerie.getDevicePixelRatio()
    // Whole points: readPixel truncates its point to the device pixel too.
    const lx = Math.floor(r.x), ly = Math.floor(r.y)
    const lw = Math.ceil(r.x + r.width) - lx, lh = Math.ceil(r.y + r.height) - ly
    const px = Math.trunc(lx * s), py = Math.trunc(ly * s)
    const pw = Math.trunc((lx + lw) * s) - px, ph = Math.trunc((ly + lh) * s) - py
    magerie.forceRender()
    const rb = readScreenRegion(source, px, py, pw, ph)
    if (options?.device) return new Pixels(pw, ph, rb.data, source, s)
    const data = new Uint8Array(lw * lh * 4)
    for (let y = 0; y < lh; y++) {
        const dy = Math.trunc((ly + y) * s) - py
        for (let x = 0; x < lw; x++) {
            const dx = Math.trunc((lx + x) * s) - px
            const i = (dy * pw + dx) * 4
            data.set(rb.data.subarray(i, i + 4), (y * lw + x) * 4)
        }
    }
    return new Pixels(lw, lh, data, source)
}

function readScreenRegion(source: string, px: number, py: number, pw: number, ph: number): { data: Uint8Array } {
    let rb: ReturnType<typeof magerie.readScreenRegion>
    try {
        rb = magerie.readScreenRegion(px, py, pw, ph)
    } catch (e) {
        throw new Error(`${source}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!rb) throw new Error(`${source}: no frame was read back`)
    return rb
}

/** The screen pixel at logical (x, y), freshly rendered, as readPixel reads it. */
export function pixelAt(x: number, y: number): RGBA {
    magerie.forceRender()
    const p = magerie.readPixel(x, y)
    if (p) return p
    // Off the frame: the region read's RangeError names the frame's size.
    const s = magerie.getDevicePixelRatio()
    readScreenRegion(`pixelAt(${x}, ${y})`, Math.trunc(Math.trunc(x) * s), Math.trunc(Math.trunc(y) * s), 1, 1)
    throw new Error(`pixelAt(${x}, ${y}): no frame was read back`)
}

/** `expect` for one pixel of a read: toBeNear compares per channel, alpha
 *  only when `expected` has it, and the message names the read and the pixel. */
export function expectPixel(pixels: Pixels, x: number, y: number): { toBeNear(expected: Colour, tolerance?: number): void } {
    return {
        toBeNear(expected: Colour, tolerance = 2) {
            expect(pixels.at(x, y), `${pixels.source} (${x}, ${y})`).toBeWithin(expected, tolerance)
        },
    }
}

function channelDelta(d: Uint8Array, i: number, c: { r: number; g: number; b: number; a: number }): number {
    return Math.max(Math.abs(d[i] - c.r), Math.abs(d[i + 1] - c.g), Math.abs(d[i + 2] - c.b), Math.abs(d[i + 3] - c.a))
}

/**
 * The box of the pixels that differ from the background by more than
 * `tolerance` in some channel, in the read's own coordinates; null when none
 * do. The background defaults to the read's top-left pixel; alpha counts only
 * when `background` gives it.
 */
export function inkBounds(source: Pixels | string | Area, options?: { background?: Colour; tolerance?: number }): Area | null {
    const p = source instanceof Pixels ? source : readRegion(source)
    const bg = options?.background ?? p.at(0, 0)
    const withAlpha = bg.a !== undefined
    const c = { r: bg.r, g: bg.g, b: bg.b, a: bg.a ?? 0 }
    const tol = options?.tolerance ?? 0
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1
    for (let y = 0; y < p.height; y++) {
        for (let x = 0; x < p.width; x++) {
            const i = (y * p.width + x) * 4
            const d = withAlpha ? channelDelta(p.data, i, c)
                : Math.max(Math.abs(p.data[i] - c.r), Math.abs(p.data[i + 1] - c.g), Math.abs(p.data[i + 2] - c.b))
            if (d <= tol) continue
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
        }
    }
    return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}

/** Two reads of one size: how many pixels differ by more than `tolerance`
 *  in some channel, the largest channel difference, and their box. */
export function diffPixels(a: Pixels, b: Pixels, tolerance = 0): { count: number; maxDelta: number; bounds: Area | null } {
    if (a.width !== b.width || a.height !== b.height) {
        throw new Error(`diffPixels: ${a.source} is ${a.width}x${a.height} against ${b.width}x${b.height} (${b.source})`)
    }
    // The channels unrolled, no Math calls: QuickJS runs this loop on every
    // pixel, about 0.3 s a 1080p frame on the Mac against 0.65 s as a loop
    // of Math.max(Math.abs()).
    const A = a.data, B = b.data, w = a.width, h = a.height
    let count = 0, maxDelta = 0
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1
    for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i += 4) {
            let d = A[i] - B[i]; if (d < 0) d = -d
            let e = A[i + 1] - B[i + 1]; if (e < 0) e = -e; if (e > d) d = e
            e = A[i + 2] - B[i + 2]; if (e < 0) e = -e; if (e > d) d = e
            e = A[i + 3] - B[i + 3]; if (e < 0) e = -e; if (e > d) d = e
            if (d > maxDelta) maxDelta = d
            if (d <= tolerance) continue
            count++
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
        }
    }
    return { count, maxDelta, bounds: maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } }
}

/** diffPixels' counts for several tolerances in one pass: `counts[k]` is
 *  how many pixels differ by more than `tolerances[k]` in some channel.
 *  For a whole-frame compare at two bounds, half the work of two calls. */
export function diffCounts(a: Pixels, b: Pixels, tolerances: readonly number[]): { counts: number[]; maxDelta: number } {
    if (a.width !== b.width || a.height !== b.height) {
        throw new Error(`diffCounts: ${a.source} is ${a.width}x${a.height} against ${b.width}x${b.height} (${b.source})`)
    }
    // How many pixels differ by exactly d, then summed above each tolerance.
    const byDelta = new Float64Array(256)
    const A = a.data, B = b.data, n = A.length
    let maxDelta = 0
    for (let i = 0; i < n; i += 4) {
        let d = A[i] - B[i]; if (d < 0) d = -d
        let e = A[i + 1] - B[i + 1]; if (e < 0) e = -e; if (e > d) d = e
        e = A[i + 2] - B[i + 2]; if (e < 0) e = -e; if (e > d) d = e
        e = A[i + 3] - B[i + 3]; if (e < 0) e = -e; if (e > d) d = e
        if (d === 0) continue
        byDelta[d]++
        if (d > maxDelta) maxDelta = d
    }
    const counts = tolerances.map(t => {
        let c = 0
        for (let d = Math.max(0, Math.floor(t)) + 1; d <= maxDelta; d++) c += byDelta[d]
        return c
    })
    return { counts, maxDelta }
}

/** diffPixels over two textures' texels. */
export function diffTextures(a: string, b: string, tolerance = 0): { count: number; maxDelta: number; bounds: Area | null } {
    return diffPixels(readTexture(a), readTexture(b), tolerance)
}

/** The largest jump between horizontal neighbours, over rows of `width`
 *  values (one row by default): a banding or seam check. */
export function maxAdjacentStep(values: ArrayLike<number>, width = values.length): number {
    if (width <= 0 || values.length % width !== 0) {
        throw new Error(`maxAdjacentStep: ${values.length} values do not fill rows of ${width}`)
    }
    let worst = 0
    for (let row = 0; row < values.length; row += width) {
        for (let x = 1; x < width; x++) worst = Math.max(worst, Math.abs(values[row + x] - values[row + x - 1]))
    }
    return worst
}

/** A texel within `tolerance` per channel; alpha only when `expected` has it. */
export function assertGPUPixel(textureId: string, x: number, y: number, expected: Colour, tolerance = 2): void {
    expect(readTexture(textureId).at(x, y), `texel (${x}, ${y}) of ${textureId}`).toBeWithin(expected, tolerance)
}

/** The screen pixel at logical (x, y), as assertGPUPixel. */
export function assertPixelColor(x: number, y: number, expected: Colour, tolerance = 5): void {
    expect(pixelAt(x, y), `screen pixel (${x}, ${y})`).toBeWithin(expected, tolerance)
}

/** The screen pixel at an element's centre, as assertPixelColor. */
export function assertElementColor(testId: string, expected: Colour, tolerance = 5): void {
    const r = getRect(testId)
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
    expect(pixelAt(x, y), `screen pixel (${x}, ${y}) at the centre of "${testId}"`).toBeWithin(expected, tolerance)
}
