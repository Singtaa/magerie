// Design v2: straight RGBA8 as a picture file's bytes
// (magerie.imaging.encodeStraightRGBA8, renderer/StraightEncode.h), the
// inverse of decodeFileStraightRGBA8. Pinned: PNG, TIFF and WebP keep every
// sample at every alpha, alpha 0 and 1 included (read back by the straight
// decode, which converts nothing); the RGB path when every alpha is 255;
// Display P3's profile is embedded and read back as display-p3, and the
// board's own import (which colour-manages, #790) takes it as P3; a JPEG is
// opaque only, its colour within its compression, its profile read back;
// and every refusal is in words.
import { describeIf, test, expect } from "./framework"

type Encoded = { bytes: ArrayBuffer } | { error: string }
type Format = "png" | "jpeg" | "tiff" | "webp"

const encode = (rgba: number[] | Uint8Array, w: number, h: number, format: Format, options?: { quality?: number; colorSpace?: "srgb" | "display-p3" }): Encoded =>
    magerie.imaging!.encodeStraightRGBA8(rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba), w, h, format, options)

let fileCount = 0
function writeBytes(bytes: ArrayBuffer, ext: string): string {
    const path = `${magerie.fs.tempDir}/straight-encode-${fileCount++}.${ext}`
    const ok = magerie.fs.writeFileBuffer(path, bytes)
    if (!ok.ok) throw new Error(ok.error.message)
    return path
}
const EXT: Record<Format, string> = { png: "png", jpeg: "jpg", tiff: "tif", webp: "webp" }

/** Encode, write, read back with the straight decode. */
function roundTrip(rgba: number[], w: number, h: number, format: Format, colorSpace?: "srgb" | "display-p3") {
    const e = encode(rgba, w, h, format, colorSpace ? { colorSpace } : undefined)
    if ("error" in e) return { error: e.error, bytes: new Uint8Array(0), colorSpace: "", data: [] as number[] }
    const r = magerie.imaging!.decodeFileStraightRGBA8(writeBytes(e.bytes, EXT[format]), 4096)
    if ("error" in r) return { error: r.error, bytes: new Uint8Array(e.bytes), colorSpace: "", data: [] as number[] }
    return { error: "", bytes: new Uint8Array(e.bytes), colorSpace: r.colorSpace as string, data: Array.from(new Uint8Array(r.data)), width: r.width, height: r.height }
}

// Straight RGBA under every alpha band; colours no divide or clamp gives back.
const PIXELS = [
    [240, 120, 30, 128], [200, 100, 50, 255], [60, 140, 200, 127], [250, 10, 90, 2],
    [17, 33, 249, 1], [90, 180, 30, 0], [255, 255, 255, 64], [0, 0, 0, 200],
    [128, 64, 32, 254], [3, 250, 7, 5], [77, 77, 77, 0], [1, 2, 3, 1],
]
const SIGNATURE: Record<Format, number[]> = {
    png: [0x89, 0x50, 0x4e, 0x47], jpeg: [0xff, 0xd8, 0xff], tiff: [0x49, 0x49, 42, 0], webp: [0x52, 0x49, 0x46, 0x46],
}
const begins = (bytes: Uint8Array, sig: number[]) => sig.every((b, i) => bytes[i] === b)

describeIf(!!magerie.imaging?.encodeStraightRGBA8, "straight RGBA8 into a picture file (design v2)", () => {
    test("PNG, TIFF and WebP keep every sample at every alpha, untagged and tagged Display P3", () => {
        for (const format of ["png", "tiff", "webp"] as const) {
            for (const space of ["srgb", "display-p3"] as const) {
                const r = roundTrip(PIXELS.flat(), 4, 3, format, space)
                expect(`${format} ${space}: ${r.error || "read"}`).toBe(`${format} ${space}: read`)
                expect(`${format}: ${begins(r.bytes, SIGNATURE[format])}`).toBe(`${format}: true`)
                expect(`${format} ${space}: ${r.colorSpace}`).toBe(`${format} ${space}: ${space}`)
                expect(`${format} ${space}: ${r.data.join(",")}`).toBe(`${format} ${space}: ${PIXELS.flat().join(",")}`)
            }
        }
    })

    test("an opaque picture takes the RGB path and still reads back exactly", () => {
        const opaque = PIXELS.map(([r, g, b]) => [r, g, b, 255]).flat()
        for (const format of ["png", "tiff", "webp"] as const) {
            const r = roundTrip(opaque, 6, 2, format)
            expect(`${format}: ${r.error || "read"}`).toBe(`${format}: read`)
            expect(r.data).toEqual(opaque)
        }
        // PNG colour type 2 (RGB) in IHDR, byte 25; TIFF 3 samples a pixel.
        const png = encode(opaque, 6, 2, "png")
        expect("error" in png ? png.error : new Uint8Array(png.bytes)[25]).toBe(2)
        const rgba = encode(PIXELS.flat(), 4, 3, "png")
        expect("error" in rgba ? rgba.error : new Uint8Array(rgba.bytes)[25]).toBe(6)
    })

    test("the board's own import takes the embedded profile as Display P3 (it converts to sRGB)", () => {
        const gpu = magerie.gpu!
        // A saturated P3 green: in sRGB its red falls well under the stored 40.
        const green = [40, 200, 60, 255]
        const imported = (space: "srgb" | "display-p3") => {
            const e = encode(green, 1, 1, "png", { colorSpace: space })
            if ("error" in e) throw new Error(e.error)
            const loaded = gpu.loadImageFromBytes(e.bytes)
            if (!loaded) throw new Error("the import refused it")
            const read = gpu.readStraightRGBA8(loaded.textureId)
            gpu.releaseTexture(loaded.textureId)
            if ("error" in read) throw new Error(read.error)
            return Array.from(new Uint8Array(read.data))
        }
        expect(imported("srgb")).toEqual(green)
        const p3 = imported("display-p3")
        expect(p3[0] < 20 && p3[1] > 200 ? "converted from P3" : `as stored? ${p3.join(",")}`).toBe("converted from P3")
    })

    test("a JPEG: opaque only, colour within its compression, the profile read back", () => {
        // One flat colour a picture: a decoder that interpolates chroma
        // across blocks (WIC does) smears any edge, even one on a 16-pixel
        // boundary, so only flat colour pins the encode.
        const W = 32, H = 16
        for (const colour of [[200, 100, 50], [40, 160, 220]]) {
            const px: number[] = []
            for (let i = 0; i < W * H; i++) px.push(...colour, 255)
            for (const space of ["srgb", "display-p3"] as const) {
                const r = roundTrip(px, W, H, "jpeg", space)
                expect(`${space}: ${r.error || "read"} ${r.colorSpace}`).toBe(`${space}: read ${space}`)
                expect(begins(r.bytes, SIGNATURE.jpeg)).toBe(true)
                let worst = 0
                for (let i = 0; i < px.length; i++) worst = Math.max(worst, Math.abs(r.data[i] - px[i]))
                expect(`${colour.join(",")} ${space}: ${worst <= 4 ? "within 4" : `off by ${worst}`}`).toBe(`${colour.join(",")} ${space}: within 4`)
            }
        }
        const refused = encode(PIXELS.flat(), 4, 3, "jpeg")
        expect("error" in refused ? refused.error : "encoded").toBe("A JPEG stores no transparency; 11 pixels are not opaque.")
    })

    test("refused in words: a format, a colour space, a length, a size, the options", () => {
        const four = [1, 2, 3, 4]
        const said = (e: Encoded) => "error" in e ? e.error : "encoded"
        expect(said(magerie.imaging!.encodeStraightRGBA8(new Uint8Array(four), 1, 1, "bmp" as never))).toBe("\"bmp\" is not a format Magerie writes: png, jpeg, tiff or webp.")
        expect(said(encode(four, 1, 1, "png", { colorSpace: "adobe-rgb" as never }))).toBe("\"adobe-rgb\" is not a colour space Magerie tags: srgb or display-p3.")
        expect(said(encode([1, 2, 3, 4, 5], 1, 1, "png"))).toBe("rgba holds 5 bytes; a 1x1 picture is 4.")
        expect(said(encode(new Uint8Array(16384 * 4), 16384, 1, "webp"))).toBe("A webp is 1 to 16383 pixels a side; this one is 16384x1.")
        expect(said(encode(four, 0, 1, "png"))).toContain("a width and a height in whole pixels")
        expect(said(encode(four, 1, 1, "jpeg", { quality: 0 }))).toContain("quality: 1 to 100")
        // Liveness: the same 16384-wide row as a PNG, and an ArrayBuffer in.
        expect(said(encode(new Uint8Array(16384 * 4), 16384, 1, "png"))).toBe("encoded")
        expect(said(magerie.imaging!.encodeStraightRGBA8(new Uint8Array(four).buffer, 1, 1, "png"))).toBe("encoded")
    })
})
