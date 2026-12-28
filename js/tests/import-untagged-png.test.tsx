// An untagged PNG imports with its exact pixel values (#744).
//
// An untagged image means sRGB: that is what PNG readers, browsers and paint
// apps assume when a file carries no sRGB, gAMA, cHRM or iCCP chunk, and what
// Magerie's own exports are tagged as. axo_pond_outline.png (untagged,
// 8-bit RGB) came in darker: grey 100 became 81, 180 became 167, a gamma
// 1.8 -> 2.2 curve. The Mac decoders drew every image into an NSCalibratedRGB
// (Generic RGB, gamma 1.8) bitmap, so an untagged file was colour-matched as
// Generic RGB into sRGB (08f94cdaf moved them to an sRGB bitmap for the
// save/reopen drift, #752; nothing pinned an untagged import).
//
// The PNG is built here, byte by byte (stored deflate blocks, so no zlib),
// with only IHDR, IDAT and IEND: untagged by construction. Every still-image
// decode entry point must return the file's bytes exactly: loadImageFromFile
// (a dropped file's path), loadImageFromBytes and loadImageFromBytesAsync
// (an embedded asset, the Image executor's decode), and decodeAnimatedImage
// (a drop that might be animated; one frame for a still PNG).
//
// Windows (by reading, not run here): the WIC decoders convert the pixel
// format only (IWICFormatConverter, no IWICColorTransform), so an untagged
// file passes through unchanged there too.

import { describeIf, test, expect, skip, missing } from "./framework"
import { PNG_SIGNATURE, pngChunk, u32be, zlibStored } from "./test-helpers"

const W = 16
const H = 2
/** Row 0: 16 greys across the range (100 and 180 among them). Row 1: colours. */
const GREYS = [0, 16, 32, 48, 64, 80, 100, 120, 140, 160, 180, 200, 220, 235, 250, 255]
const COLOURS: Array<[number, number, number]> = [
    [209, 147, 60], [30, 90, 200], [255, 0, 0], [0, 255, 0], [0, 0, 255], [128, 64, 32], [12, 200, 180], [250, 250, 5],
    [77, 77, 160], [200, 30, 120], [1, 2, 3], [254, 253, 252], [100, 150, 200], [60, 60, 60], [180, 100, 40], [90, 0, 90],
]

/** An untagged 8-bit PNG: colour type 2 (RGB) or 6 (RGBA, alpha 255). */
function untaggedPng(alpha: boolean): ArrayBuffer {
    const raw: number[] = []
    for (let y = 0; y < H; y++) {
        raw.push(0)   // filter: none
        for (let x = 0; x < W; x++) {
            const [r, g, b] = y === 0 ? [GREYS[x], GREYS[x], GREYS[x]] : COLOURS[x]
            raw.push(r, g, b)
            if (alpha) raw.push(255)
        }
    }
    const png = [
        ...PNG_SIGNATURE,
        ...pngChunk("IHDR", [...u32be(W), ...u32be(H), 8, alpha ? 6 : 2, 0, 0, 0]),
        ...pngChunk("IDAT", zlibStored(raw)),
        ...pngChunk("IEND", []),
    ]
    return new Uint8Array(png).buffer
}

/** The texture's pixels as [r, g, b] per pixel, whatever the byte order
 *  (RGBA or BGRA: row 1's colours tell them apart). */
function pixelsOf(textureId: string): Array<[number, number, number]> {
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb || rb.width !== W || rb.height !== H) throw new Error(`readback ${rb?.width}x${rb?.height}, expected ${W}x${H}`)
    const out: Array<[number, number, number]> = []
    for (let i = 0; i < W * H; i++) out.push([rb.data[i * 4], rb.data[i * 4 + 1], rb.data[i * 4 + 2]])
    const bgra = out[W][0] === COLOURS[0][2] && out[W][2] === COLOURS[0][0]
    return bgra ? out.map(([b, g, r]) => [r, g, b]) : out
}

/** Every pixel that differs from the file, as "x,y: got r,g,b want r,g,b". */
function diffs(textureId: string): string[] {
    const got = pixelsOf(textureId)
    const out: string[] = []
    for (let i = 0; i < W * H; i++) {
        const x = i % W, y = Math.floor(i / W)
        const want = y === 0 ? [GREYS[x], GREYS[x], GREYS[x]] : COLOURS[x]
        if (got[i].some((v, c) => v !== want[c])) out.push(`${x},${y}: got ${got[i].join(",")} want ${want.join(",")}`)
    }
    return out
}

const verdict = (d: string[]) => (d.length === 0 ? "exact" : `${d.length} px off: ${d.slice(0, 6).join("; ")}`)

describeIf(!!magerie.gpu, "an untagged PNG imports with its exact pixel values (#744)", () => {
    for (const alpha of [false, true]) {
        const kind = alpha ? "RGBA" : "RGB"

        test(`${kind}: loadImageFromBytes`, () => {
            const t = magerie.gpu!.loadImageFromBytes(untaggedPng(alpha))
            if (!t) throw new Error("decode failed")
            try { expect(verdict(diffs(t.textureId))).toBe("exact") } finally { magerie.gpu!.releaseTexture(t.textureId) }
        })

        test(`${kind}: loadImageFromFile`, () => {
            const path = magerie.fs.join(magerie.fs.tempDir, `magerie-744-untagged-${kind}-${Date.now()}.png`)
            const w = magerie.fs.writeFileBuffer(path, untaggedPng(alpha))
            if (!w.ok) throw new Error(`write ${path}: ${w.error.message}`)
            try {
                const t = magerie.gpu!.loadImageFromFile(path)
                if (!t) throw new Error("decode failed")
                try { expect(verdict(diffs(t.textureId))).toBe("exact") } finally { magerie.gpu!.releaseTexture(t.textureId) }
            } finally {
                magerie.fs.delete(path)
            }
        })

        test(`${kind}: decodeAnimatedImage (one frame)`, () => {
            const d = magerie.gpu!.decodeAnimatedImage(untaggedPng(alpha))
            if (!d) return skip(missing("animated-decoder"))
            try {
                expect(d.frames.length).toBe(1)
                expect(verdict(diffs(d.frames[0].textureId))).toBe("exact")
            } finally {
                for (const fr of d.frames) magerie.gpu!.releaseTexture(fr.textureId)
            }
        })

        test(`${kind}: loadImageFromBytesAsync (the Image executor's decode)`, async () => {
            const t = await new Promise<{ textureId: string } | null>(resolve =>
                magerie.gpu!.loadImageFromBytesAsync(untaggedPng(alpha), "", resolve))
            if (!t) throw new Error("decode failed")
            try { expect(verdict(diffs(t.textureId))).toBe("exact") } finally { magerie.gpu!.releaseTexture(t.textureId) }
        })
    }
})
