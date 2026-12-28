// Design v2 step 4: a picture file's pixels as the file stores them
// (magerie.imaging.decodeFileStraightRGBA8, renderer/StraightDecode.h), for a
// script's pixels({ file }). Pinned: straight values read back exactly (low
// alpha keeps its colour, where the board's premultiplied copy rounds it);
// no colour conversion, the profile named instead (srgb, display-p3,
// other); 16 bits round to 8 as (v * 255 + 32767) / 65535; grey, grey and
// alpha, a palette with tRNS and 2-bit grey expand to RGBA exactly; each of
// the 8 EXIF orientations is applied as the Mac board applies it; and a file
// past maxSide (from its header alone, before a pixel is decoded), a file
// that is not a picture and bad arguments are refused in words. The PNGs are built here byte by byte, as import-wide-gamut's are.
import { describeIf, test, expect } from "./framework"
import { PNG_SIGNATURE, pngChunk, u32be, zlibStored } from "./test-helpers"
import { ADOBE_RGB, DISPLAY_P3, SRGB, ascii, iccProfile } from "./test-helpers/iccProfile"

type Read = { width: number; height: number; colorSpace: string; data: ArrayBuffer } | { error: string }

const decode = (path: string, maxSide = 4096): Read => magerie.imaging!.decodeFileStraightRGBA8(path, maxSide)
const bytesOf = (r: Read) => "error" in r ? r.error : Array.from(new Uint8Array(r.data))

let fileCount = 0
function write(bytes: number[] | Uint8Array, ext = "png"): string {
    const path = `${magerie.fs.tempDir}/file-pixels-${fileCount++}.${ext}`
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    const ok = magerie.fs.writeFileBuffer(path, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
    if (!ok.ok) throw new Error(ok.error.message)
    return path
}

/** A PNG of `rows` (each row's samples, no filter byte), any colour type and
 *  depth, with extra chunks before IDAT (iCCP, PLTE, tRNS). */
function png(w: number, h: number, depth: number, colourType: number, rows: number[][], extra: number[] = []): number[] {
    const raw: number[] = []
    for (const row of rows) raw.push(0, ...row)
    return [
        ...PNG_SIGNATURE,
        ...pngChunk("IHDR", [...u32be(w), ...u32be(h), depth, colourType, 0, 0, 0]),
        ...extra,
        ...pngChunk("IDAT", zlibStored(raw)),
        ...pngChunk("IEND", []),
    ]
}
const iccp = (profile: number[]) => pngChunk("iCCP", [...ascii("ICC Profile"), 0, 0, ...zlibStored(profile)])

// Straight RGBA, every alpha band, colour kept at alpha 0 and 1.
const PIXELS = [
    [200, 100, 50, 255], [60, 140, 200, 128], [250, 10, 90, 3], [17, 33, 249, 1],
    [90, 180, 30, 0], [255, 255, 255, 64], [0, 0, 0, 200], [128, 64, 32, 254],
]
const rgbaPng = (extra: number[] = []) => png(PIXELS.length, 1, 8, 6, [PIXELS.flat()], extra)

describeIf(!!magerie.imaging?.decodeFileStraightRGBA8, "a picture file's stored pixels (design v2)", () => {
    test("an 8-bit RGBA file reads back exactly as stored, low alpha and alpha 0 keeping their colour", () => {
        const r = decode(write(rgbaPng()))
        expect("error" in r ? r.error : `${r.width}x${r.height} ${r.colorSpace}`).toBe(`${PIXELS.length}x1 srgb`)
        expect(bytesOf(r)).toEqual(PIXELS.flat())
    })

    test("no colour conversion: a Display P3, an sRGB and an Adobe RGB profile are named, the numbers kept", () => {
        const spaces: Array<[string, number[]]> = [["display-p3", iccProfile(DISPLAY_P3)], ["srgb", iccProfile(SRGB)], ["other", iccProfile(ADOBE_RGB)]]
        for (const [want, profile] of spaces) {
            const r = decode(write(rgbaPng(iccp(profile))))
            expect("error" in r ? r.error : r.colorSpace).toBe(want)
            expect(bytesOf(r)).toEqual(PIXELS.flat())
        }
    })

    test("16 bits a channel round to 8 as (v * 255 + 32767) / 65535", () => {
        // Each 16-bit value just either side of a rounding edge.
        const values = [0, 128, 129, 257, 32767, 32768, 65407, 65408, 65535, 1000, 40000, 12345]
        const row = values.flatMap(v => [(v >> 8) & 255, v & 255])
        const r = decode(write(png(values.length / 4, 1, 16, 6, [row])))
        expect(bytesOf(r)).toEqual(values.map(v => Math.floor((v * 255 + 32767) / 65535)))
    })

    test("grey, grey and alpha, a palette with tRNS and 2-bit grey expand to RGBA exactly", () => {
        const grey = decode(write(png(3, 1, 8, 0, [[0, 77, 255]])))
        expect(bytesOf(grey)).toEqual([0, 0, 0, 255, 77, 77, 77, 255, 255, 255, 255, 255])
        const greyAlpha = decode(write(png(2, 1, 8, 4, [[90, 10, 200, 255]])))
        expect(bytesOf(greyAlpha)).toEqual([90, 90, 90, 10, 200, 200, 200, 255])
        const palette = decode(write(png(3, 1, 8, 3, [[2, 0, 1]], [
            ...pngChunk("PLTE", [255, 0, 0, 10, 200, 30, 7, 8, 9]),
            ...pngChunk("tRNS", [255, 40]),
        ])))
        expect(bytesOf(palette)).toEqual([7, 8, 9, 255, 255, 0, 0, 255, 10, 200, 30, 40])
        // 2 bits: 0, 1, 2, 3 packed in one byte, each scaled by 85.
        const twoBit = decode(write(png(4, 1, 2, 0, [[0b00011011]])))
        expect(bytesOf(twoBit)).toEqual([0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255, 255, 255, 255, 255])
    })

    test("each EXIF orientation is applied: the picture comes out as it is shown", () => {
        const gpu = magerie.gpu!
        // Four flat quadrants, 32 x 16 stored: red, green / blue, white.
        const W = 32, H = 16, px = new Uint8Array(W * H * 4)
        const quad = (x: number, y: number) => (y < H / 2 ? (x < W / 2 ? [255, 0, 0] : [0, 255, 0]) : (x < W / 2 ? [0, 0, 255] : [255, 255, 255]))
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([...quad(x, y), 255], (y * W + x) * 4)
        const tex = gpu.createTextureFromRGBA(px, W, H)
        const jpeg = gpu.encodeTextureToBytes(tex, "jpeg", 100)
        gpu.releaseTexture(tex)
        expect(jpeg === undefined ? "no JPEG encoder" : "jpeg").toBe("jpeg")
        // The colour each quadrant of the SHOWN picture holds (top-left,
        // top-right, bottom-left, bottom-right), per EXIF's eight cases.
        const R = "red", G = "green", B = "blue", Wh = "white"
        const shown: Record<number, string[]> = {
            1: [R, G, B, Wh], 2: [G, R, Wh, B], 3: [Wh, B, G, R], 4: [B, Wh, R, G],
            5: [R, B, G, Wh], 6: [B, R, Wh, G], 7: [Wh, G, B, R], 8: [G, Wh, R, B],
        }
        const name = (p: number[]) => p[0] > 200 && p[1] > 200 ? Wh : p[0] > 200 ? R : p[1] > 200 ? G : p[2] > 200 ? B : `?${p.join(",")}`
        for (let o = 1; o <= 8; o++) {
            // APP1 Exif, big-endian TIFF, one IFD entry: Orientation (0x0112), SHORT, o.
            const app1 = [0xff, 0xe1, 0, 34, ...ascii("Exif"), 0, 0, ...ascii("MM"), 0, 0x2a, ...u32be(8), 0, 1, 0x01, 0x12, 0, 3, ...u32be(1), 0, o, 0, 0, ...u32be(0)]
            const file = new Uint8Array(jpeg!.length + app1.length)
            file.set(jpeg!.subarray(0, 2), 0)
            file.set(app1, 2)
            file.set(jpeg!.subarray(2), 2 + app1.length)
            const r = decode(write(file, "jpg"))
            if ("error" in r) throw new Error(r.error)
            const swap = o >= 5
            const at = (x: number, y: number) => Array.from(new Uint8Array(r.data, (y * r.width + x) * 4, 3))
            const w = r.width, h = r.height
            const got = [at(w / 4, h / 4), at((3 * w) / 4, h / 4), at(w / 4, (3 * h) / 4), at((3 * w) / 4, (3 * h) / 4)].map(name)
            expect(`${o}: ${w}x${h} ${got.join(" ")}`).toBe(`${o}: ${swap ? H : W}x${swap ? W : H} ${shown[o].join(" ")}`)
        }
    })

    test("refused in words: past maxSide (from the header), not a picture, bad arguments", () => {
        const path = write(png(20, 10, 8, 2, Array.from({ length: 10 }, () => new Array(60).fill(90))))
        const big = decode(path, 16)
        expect("error" in big ? big.error : "read").toContain("is 20x10; a read is up to 16 a side.")
        // Liveness: the same file reads at its own size.
        const fits = decode(path, 20)
        expect("error" in fits ? fits.error : `${fits.width}x${fits.height}`).toBe("20x10")
        // A sound header and pixel data that cannot decode (an IDAT that is no
        // zlib stream): only a read of the header can name its size.
        const headerOnly = write([...PNG_SIGNATURE, ...pngChunk("IHDR", [...u32be(20), ...u32be(10), 8, 2, 0, 0, 0]),
            ...pngChunk("IDAT", [1, 2, 3, 4, 5, 6, 7, 8]), ...pngChunk("IEND", [])])
        const fromHeader = decode(headerOnly, 16)
        expect("error" in fromHeader ? fromHeader.error : "read").toContain("is 20x10; a read is up to 16 a side.")
        // A real 2000 x 2000 file (one flat colour, so small on disk): its
        // refusal at 1024 reads only the header. A refusal after a decode
        // would cost at least the decode, so the best of three refusals
        // under half the best of three decodes tells the two apart (WIC
        // decodes this flat file in about 15 ms and opens it in about 4).
        const gpu = magerie.gpu!
        const flat = gpu.createBlankTexture(2000, 2000, 0.2, 0.4, 0.6, 1)
        const encoded = gpu.encodeTextureToPng(flat)
        gpu.releaseTexture(flat)
        expect(encoded === undefined ? "no PNG encoder" : "png").toBe("png")
        const large = write(encoded!)
        const best = (side: number) => {
            let ms = Infinity, last: ReturnType<typeof decode> = { error: "not run" }
            for (let i = 0; i < 3; i++) {
                const t = Date.now()
                last = decode(large, side)
                ms = Math.min(ms, Date.now() - t)
            }
            return { ms, last }
        }
        const refused = best(1024), full = best(2048)
        expect("error" in refused.last ? refused.last.error : "read").toContain("is 2000x2000; a read is up to 1024 a side.")
        expect("error" in full.last ? full.last.error : `${full.last.width}x${full.last.height}`).toBe("2000x2000")
        expect(refused.ms * 2 < full.ms ? "the header alone" : `refused in ${refused.ms} ms, decoded in ${full.ms} ms`).toBe("the header alone")
        const text = write(ascii("just some text, not a picture"), "png")
        const notPicture = decode(text)
        expect("error" in notPicture ? notPicture.error : "read").toContain("is not a picture Magerie reads.")
        const bad = magerie.imaging!.decodeFileStraightRGBA8(path, 0.5)
        expect("error" in bad ? bad.error : "read").toContain("a largest side in whole pixels")
    })
})
