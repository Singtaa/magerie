// One PNG encoder for every platform (store-once).
//
// The Mac encoded through AppKit and Windows through WIC: different bytes
// for the same pixels, and always 8-bit RGBA, so an opaque 2.6 MB photo's
// layer was saved as 3.2 MB. Now both run src/core/renderer/PngEncoder.cpp:
// RGB when opaque, straight alpha otherwise, an adaptive filter per row,
// libdeflate at level 3, an sRGB chunk.
//
// Pinned here, through gpu.encodeTextureToPng (the encoder every save,
// layer file and timelapse patch uses) and the platform's own decode:
//  - an opaque picture is RGB, carries sRGB, and decodes back exactly;
//  - every (alpha, premultiplied value) pair decodes back exactly;
//  - the same pixels give the same bytes, the same on the Mac and on
//    Windows (a hash pin both platforms must meet).

import { describeIf, test, expect, afterEach } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

/** Opaque noise in every channel: no filter flattens it. */
function noiseRGBA(w: number, h: number): Uint8Array {
    const rgba = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const n = Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663)
            rgba[i] = n & 255
            rgba[i + 1] = (n >>> 8) & 255
            rgba[i + 2] = (n >>> 16) & 255
            rgba[i + 3] = 255
        }
    }
    return rgba
}

/** Every alpha (rows) against every premultiplied value up to it (columns),
 *  in all three channels at once: 256 x 256. */
function alphaGridRGBA(): Uint8Array {
    const rgba = new Uint8Array(256 * 256 * 4)
    for (let a = 0; a < 256; a++) {
        for (let p = 0; p < 256; p++) {
            const i = (a * 256 + p) * 4
            const v = Math.min(p, a)
            rgba[i] = v
            rgba[i + 1] = Math.min(255 - p, a)
            rgba[i + 2] = Math.min((p * 7) & 255, a)
            rgba[i + 3] = a
        }
    }
    return rgba
}

interface Chunk { type: string; data: Uint8Array }

function chunks(png: Uint8Array): Chunk[] {
    const out: Chunk[] = []
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
    for (let o = 8; o + 8 <= png.length;) {
        const length = view.getUint32(o)
        const type = String.fromCharCode(png[o + 4], png[o + 5], png[o + 6], png[o + 7])
        out.push({ type, data: png.subarray(o + 8, o + 8 + length) })
        o += 12 + length
    }
    return out
}

describeIf(isGPUAvailable(), "One PNG encoder for every platform", () => {
    const textures: string[] = []
    afterEach(() => {
        for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
    })

    function encode(rgba: Uint8Array, w: number, h: number): Uint8Array {
        const gpu = createGPUContext()!
        const tex = gpu.createTextureFromRGBA(rgba, w, h)
        textures.push(tex)
        // Liveness: the texture holds exactly what went in.
        expect<Uint8Array>(new Uint8Array(magerie.gpu!.readbackTexture(tex)!.data)).toEqual(rgba)
        const png = magerie.gpu!.encodeTextureToPng(tex)
        expect(!!png && png.length > 0).toBe(true)
        return png!
    }

    function decode(png: Uint8Array): Uint8Array {
        const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
        const loaded = magerie.gpu!.loadImageFromBytes(bytes)
        expect(!!loaded).toBe(true)
        textures.push(loaded!.textureId)
        return new Uint8Array(magerie.gpu!.readbackTexture(loaded!.textureId)!.data)
    }

    test("an opaque picture is written as RGB with an sRGB chunk, and decodes back exactly", () => {
        const rgba = noiseRGBA(192, 128)
        const png = encode(rgba, 192, 128)
        const list = chunks(png)
        const ihdr = list.find(c => c.type === "IHDR")!
        expect(ihdr.data[8]).toBe(8)    // bit depth
        expect(ihdr.data[9]).toBe(2)    // colour type: RGB
        expect(list.some(c => c.type === "sRGB")).toBe(true)
        expect(decode(png)).toEqual(rgba)
    })

    test("every premultiplied value decodes back exactly, at every alpha", () => {
        const rgba = alphaGridRGBA()
        const png = encode(rgba, 256, 256)
        expect(chunks(png).find(c => c.type === "IHDR")!.data[9]).toBe(6)   // RGBA
        const back = decode(png)
        let first = -1
        for (let i = 0; i < rgba.length && first < 0; i++) if (back[i] !== rgba[i]) first = i
        const at = first < 0 ? "" : `alpha ${rgba[(first & ~3) + 3]}, channel ${first & 3}: ${rgba[first]} came back ${back[first]}`
        expect(at).toBe("")
    })

    test("the same pixels give the same bytes, on every platform", () => {
        const opaque = encode(noiseRGBA(64, 48), 64, 48)
        const alpha = encode(alphaGridRGBA(), 256, 256)
        // Measured on the Mac (2026-10-17); Windows must give the same bytes.
        expect(`${opaque.length}:${magerie.crypto.sha256(opaque)}`).toBe(OPAQUE_PNG)
        expect(`${alpha.length}:${magerie.crypto.sha256(alpha)}`).toBe(ALPHA_PNG)
    })
})

const OPAQUE_PNG = "7844:17a478de54417cfb0751d0e558068f92331f198b269c5c21ddbe6fe594846c29"
const ALPHA_PNG = "29712:982eb7286e8a358b425ae34b7e9fba811d5f8c57ee4355e4a47170581b6d6343"
