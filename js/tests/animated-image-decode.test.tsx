// Animated WebP and APNG decode to whole-canvas frames on both platforms
// (#922 M2): ImageIO on the Mac; libwebp and a chunk reader over WIC on Windows,
// where WIC alone reads one frame. Hand-built 1-row images, read back per pixel.

import { describe, test, expect, skip, missing } from "./framework"
import { PNG_SIGNATURE, pngChunk, rgbaScanlines, u32be, zlibStored } from "./test-helpers"

type Rgba = [number, number, number, number]
const RED: Rgba = [255, 0, 0, 255], BLUE: Rgba = [0, 0, 255, 255], GREEN: Rgba = [0, 255, 0, 255]
const WHITE: Rgba = [255, 255, 255, 255], CLEAR: Rgba = [0, 0, 0, 0]

interface ApngFrame { x: number; w: number; pixels: Rgba[]; delay: [number, number]; dispose: 0 | 1 | 2; blend: 0 | 1 }

/** A 1-row APNG; frame 0 is the IDAT (its fcTL comes first), the rest fdAT. */
function apng(width: number, frames: ApngFrame[]): ArrayBuffer {
    const u16 = (v: number) => [(v >> 8) & 255, v & 255]
    let seq = 0
    const out = [...PNG_SIGNATURE, ...pngChunk("IHDR", [...u32be(width), ...u32be(1), 8, 6, 0, 0, 0]),
        ...pngChunk("acTL", [...u32be(frames.length), ...u32be(0)])]
    frames.forEach((f, i) => {
        out.push(...pngChunk("fcTL", [...u32be(seq++), ...u32be(f.w), ...u32be(1), ...u32be(f.x), ...u32be(0),
            ...u16(f.delay[0]), ...u16(f.delay[1]), f.dispose, f.blend]))
        const z = zlibStored(rgbaScanlines(f.w, f.pixels))
        out.push(...(i === 0 ? pngChunk("IDAT", z) : pngChunk("fdAT", [...u32be(seq++), ...z])))
    })
    out.push(...pngChunk("IEND", []))
    return new Uint8Array(out).buffer
}

/** VP8L of one solid colour: four one-symbol prefix codes, so no pixel bits. */
function vp8lSolid(w: number, h: number, [r, g, b, a]: Rgba): number[] {
    const bytes: number[] = []
    let acc = 0, n = 0
    const put = (v: number, bits: number) => {
        for (let i = 0; i < bits; i++) {
            acc |= ((v >> i) & 1) << n
            if (++n === 8) { bytes.push(acc); acc = 0; n = 0 }
        }
    }
    put(0x2f, 8); put(w - 1, 14); put(h - 1, 14); put(1, 1); put(0, 3)
    put(0, 1); put(0, 1); put(0, 1)   // no transform, no colour cache, no meta codes
    for (const v of [g, r, b, a]) { put(1, 1); put(0, 1); put(1, 1); put(v, 8) }
    put(1, 1); put(0, 1); put(0, 1); put(0, 1)   // distance: symbol 0
    if (n) bytes.push(acc)
    return bytes
}

interface WebPFrame { x: number; w: number; colour: Rgba; durationMs: number; disposeToBackground: boolean }

/** A 1-row animated WebP; frames never blend (x must be even). */
function animatedWebP(width: number, frames: WebPFrame[]): ArrayBuffer {
    const le = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v >> (8 * i)) & 255)
    const riffChunk = (type: string, data: number[]) =>
        [...[...type].map(c => c.charCodeAt(0)), ...le(data.length, 4), ...data, ...(data.length & 1 ? [0] : [])]
    const body = [...riffChunk("VP8X", [0x12, 0, 0, 0, ...le(width - 1, 3), ...le(0, 3)]),
        ...riffChunk("ANIM", [0, 0, 0, 0, 0, 0])]
    for (const f of frames) {
        body.push(...riffChunk("ANMF", [...le(f.x / 2, 3), ...le(0, 3), ...le(f.w - 1, 3), ...le(0, 3),
            ...le(f.durationMs, 3), 0x02 | (f.disposeToBackground ? 1 : 0), ...riffChunk("VP8L", vp8lSolid(f.w, 1, f.colour))]))
    }
    return new Uint8Array([..."RIFF"].map(c => c.charCodeAt(0)).concat(le(4 + body.length, 4), [..."WEBP"].map(c => c.charCodeAt(0)), body)).buffer
}

function decodeFrames(bytes: ArrayBuffer): { delays: number[]; pixels: Rgba[][] } {
    const decoded = magerie.gpu!.decodeAnimatedImage!(bytes)
    expect(!!decoded).toBe(true)
    const out = { delays: [] as number[], pixels: [] as Rgba[][] }
    for (const f of decoded!.frames) {
        const rb = magerie.gpu!.readbackTexture(f.textureId)!
        const px: Rgba[] = []
        for (let i = 0; i < rb.width * rb.height; i++) px.push([...rb.data.slice(i * 4, i * 4 + 4)] as Rgba)
        out.delays.push(Math.round(f.delayMs))
        out.pixels.push(px)
        magerie.gpu!.releaseTexture(f.textureId)
    }
    return out
}

describe("animated image decode: APNG and WebP (#922 M2)", () => {
    const available = () => typeof magerie !== "undefined" && !!magerie.gpu?.decodeAnimatedImage

    test("APNG: two frames, the second drawn over the first, delays from num/den", () => {
        if (!available()) return skip(missing("gpu"))
        const d = decodeFrames(apng(2, [
            { x: 0, w: 2, pixels: [RED, RED], delay: [1, 10], dispose: 0, blend: 0 },
            { x: 1, w: 1, pixels: [BLUE], delay: [1, 4], dispose: 0, blend: 1 },
        ]))
        expect(d.pixels).toEqual([[RED, RED], [RED, BLUE]])
        expect(d.delays).toEqual([100, 250])
    })

    test("APNG: dispose to background clears the frame's rect; blend source replaces, over keeps", () => {
        if (!available()) return skip(missing("gpu"))
        const disposed = decodeFrames(apng(2, [
            { x: 0, w: 2, pixels: [RED, RED], delay: [1, 10], dispose: 1, blend: 0 },
            { x: 1, w: 1, pixels: [BLUE], delay: [1, 10], dispose: 0, blend: 1 },
        ]))
        expect(disposed.pixels[1]).toEqual([CLEAR, BLUE])
        const clearPixel: Rgba = [0, 0, 255, 0]
        const over = decodeFrames(apng(2, [
            { x: 0, w: 2, pixels: [RED, RED], delay: [1, 10], dispose: 0, blend: 0 },
            { x: 1, w: 1, pixels: [clearPixel], delay: [1, 10], dispose: 0, blend: 1 },
        ]))
        expect(over.pixels[1]).toEqual([RED, RED])
        const source = decodeFrames(apng(2, [
            { x: 0, w: 2, pixels: [RED, RED], delay: [1, 10], dispose: 0, blend: 0 },
            { x: 1, w: 1, pixels: [clearPixel], delay: [1, 10], dispose: 0, blend: 0 },
        ]))
        expect(source.pixels[1]).toEqual([RED, CLEAR])
    })

    test("WebP: two frames on the canvas, durations as delays", () => {
        if (!available()) return skip(missing("gpu"))
        const d = decodeFrames(animatedWebP(4, [
            { x: 0, w: 4, colour: GREEN, durationMs: 100, disposeToBackground: false },
            { x: 2, w: 2, colour: WHITE, durationMs: 300, disposeToBackground: false },
        ]))
        expect(d.pixels).toEqual([[GREEN, GREEN, GREEN, GREEN], [GREEN, GREEN, WHITE, WHITE]])
        expect(d.delays).toEqual([100, 300])
    })

    test("WebP: dispose to background clears the frame's rect", () => {
        if (!available()) return skip(missing("gpu"))
        const d = decodeFrames(animatedWebP(4, [
            { x: 0, w: 4, colour: GREEN, durationMs: 100, disposeToBackground: true },
            { x: 2, w: 2, colour: WHITE, durationMs: 100, disposeToBackground: false },
        ]))
        expect(d.pixels[1]).toEqual([CLEAR, CLEAR, WHITE, WHITE])
    })
})
