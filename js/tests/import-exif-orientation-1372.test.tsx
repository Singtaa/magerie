// #1372: a photo's EXIF orientation is applied on import, on both platforms,
// as the board shows it on the Mac: a phone photo taken in portrait (tag 6)
// lands upright on Windows too, through the WIC import paths reading the
// tag. Pinned: each of the 8 orientations through the Image import paths
// (bytes, file, and the async decode the Image executor runs) gives the
// shown size and the shown quadrants, and the drop's size probe gives the
// shown size too (#1084: the probe sizes the node before the decode lands).
//
// Not decodeAnimatedImage: it only makes a Flipbook from a multi-frame
// GIF, WebP or APNG (animatedImageToFlipbook.ts); a one-frame photo goes to
// the paths above. It applies no orientation on either platform (Core
// Graphics' frames and WIC's both come as stored), and those formats carry
// none in practice.
import { describeIf, test, expect, readTexture } from "./framework"
import { u32be } from "./test-helpers"
import { ascii } from "./test-helpers/iccProfile"

// Four flat quadrants, 32 x 16 stored: red, green / blue, white.
const W = 32, H = 16
const R = "red", G = "green", B = "blue", Wh = "white"
// The colour each quadrant of the SHOWN picture holds (top-left, top-right,
// bottom-left, bottom-right), per EXIF's eight cases.
const SHOWN: Record<number, string[]> = {
    1: [R, G, B, Wh], 2: [G, R, Wh, B], 3: [Wh, B, G, R], 4: [B, Wh, R, G],
    5: [R, B, G, Wh], 6: [B, R, Wh, G], 7: [Wh, G, B, R], 8: [G, Wh, R, B],
}
const shownSize = (o: number) => o >= 5 ? `${H}x${W}` : `${W}x${H}`

let base: Uint8Array | null = null
/** The quadrant JPEG, encoded once. */
function quadrantJpeg(): Uint8Array {
    if (base) return base
    const gpu = magerie.gpu!
    const px = new Uint8Array(W * H * 4)
    const quad = (x: number, y: number) => (y < H / 2 ? (x < W / 2 ? [255, 0, 0] : [0, 255, 0]) : (x < W / 2 ? [0, 0, 255] : [255, 255, 255]))
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set([...quad(x, y), 255], (y * W + x) * 4)
    const tex = gpu.createTextureFromRGBA(px, W, H)
    const jpeg = gpu.encodeTextureToBytes(tex, "jpeg", 100)
    gpu.releaseTexture(tex)
    if (!jpeg) throw new Error("no JPEG encoder")
    base = jpeg
    return jpeg
}

/** The JPEG with an APP1 Exif segment right after SOI: big-endian TIFF, one
 *  IFD entry, Orientation (0x0112), SHORT, `o`. */
function taggedJpeg(o: number): ArrayBuffer {
    const jpeg = quadrantJpeg()
    const app1 = [0xff, 0xe1, 0, 34, ...ascii("Exif"), 0, 0, ...ascii("MM"), 0, 0x2a, ...u32be(8), 0, 1, 0x01, 0x12, 0, 3, ...u32be(1), 0, o, 0, 0, ...u32be(0)]
    const file = new Uint8Array(jpeg.length + app1.length)
    file.set(jpeg.subarray(0, 2), 0)
    file.set(app1, 2)
    file.set(jpeg.subarray(2), 2 + app1.length)
    return file.buffer
}

let fileCount = 0
function writeTemp(bytes: ArrayBuffer): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-1372-${Date.now()}-${fileCount++}.jpg`)
    const w = magerie.fs.writeFileBuffer(path, bytes)
    if (!w.ok) throw new Error(`write ${path}: ${w.error.message}`)
    return path
}

const colourName = (p: { r: number; g: number; b: number }) =>
    p.r > 200 && p.g > 200 ? Wh : p.r > 200 ? R : p.g > 200 ? G : p.b > 200 ? B : `?${p.r},${p.g},${p.b}`

/** "WxH tl tr bl br" of a texture, sampled at each quadrant's centre. */
function described(textureId: string): string {
    const p = readTexture(textureId)
    const w = p.width, h = p.height
    const q = [[w / 4, h / 4], [(3 * w) / 4, h / 4], [w / 4, (3 * h) / 4], [(3 * w) / 4, (3 * h) / 4]]
    return `${w}x${h} ${q.map(([x, y]) => colourName(p.at(x, y))).join(" ")}`
}

type Decode = (jpeg: ArrayBuffer) => Promise<string>

const DECODERS: Array<[string, Decode]> = [
    ["loadImageFromBytes", async (jpeg) => {
        const t = magerie.gpu!.loadImageFromBytes(jpeg)
        if (!t) throw new Error("decode failed")
        try { return described(t.textureId) } finally { magerie.gpu!.releaseTexture(t.textureId) }
    }],
    ["loadImageFromFile", async (jpeg) => {
        const path = writeTemp(jpeg)
        try {
            const t = magerie.gpu!.loadImageFromFile(path)
            if (!t) throw new Error("decode failed")
            try { return described(t.textureId) } finally { magerie.gpu!.releaseTexture(t.textureId) }
        } finally {
            magerie.fs.delete(path)
        }
    }],
    ["loadImageFromBytesAsync (the Image executor's decode)", async (jpeg) => {
        const t = await new Promise<{ textureId: string } | null>(resolve => magerie.gpu!.loadImageFromBytesAsync(jpeg, "", resolve))
        if (!t) throw new Error("decode failed")
        try { return described(t.textureId) } finally { magerie.gpu!.releaseTexture(t.textureId) }
    }],
]

describeIf(!!magerie.gpu, "a photo's EXIF orientation is applied on import (#1372)", () => {
    for (const [entry, decode] of DECODERS) {
        test(`${entry}: each of the 8 orientations comes in as it is shown`, async () => {
            const got: string[] = []
            for (let o = 1; o <= 8; o++) {
                got.push(`${o}: ${await decode(taggedJpeg(o))}`)
            }
            expect(got.join("\n")).toBe([1, 2, 3, 4, 5, 6, 7, 8].map(o => `${o}: ${shownSize(o)} ${SHOWN[o].join(" ")}`).join("\n"))
        })
    }

    test("the drop's size probe gives the shown size (a portrait photo's node is portrait)", () => {
        const got: string[] = []
        for (let o = 1; o <= 8; o++) {
            const path = writeTemp(taggedJpeg(o))
            try {
                const s = magerie.gpu!.probeImageSize!(path)
                got.push(`${o}: ${s ? `${s.width}x${s.height}` : "no size"}`)
            } finally {
                magerie.fs.delete(path)
            }
        }
        expect(got.join("\n")).toBe([1, 2, 3, 4, 5, 6, 7, 8].map(o => `${o}: ${shownSize(o)}`).join("\n"))
    })
})
