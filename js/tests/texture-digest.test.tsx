// magerie._textureDigestForTests: a texture's 8-bit readback hashed natively
// (TextureTestBindings.cpp). The determinism sweep compares images by it, so
// it must name the bytes exactly: the same pixels the same digest, one
// channel of one pixel moved a different one, and the digest of the bytes
// readbackTexture returns.

import { describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

function fnv(data: Uint8Array): string {
    let h = 0x811c9dc5
    for (let i = 0; i < data.length; i++) {
        h ^= data[i]
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(16)
}

function pattern(w: number, h: number): Uint8Array {
    const px = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        px[i * 4] = (i * 7) & 255
        px[i * 4 + 1] = (i * 13) & 255
        px[i * 4 + 2] = (i * 29) & 255
        px[i * 4 + 3] = 255
    }
    return px
}

describeIf(isGPUAvailable(), "a texture's digest names its bytes", () => {
    const gpu = () => magerie.gpu!

    test("the same pixels give the same digest, one channel of one pixel moved another, and it is the readback's FNV-1a", () => {
        const w = 37, h = 19
        const a = pattern(w, h)
        const b = pattern(w, h)
        b[(5 * w + 11) * 4 + 1] ^= 1
        const ids = [a, pattern(w, h), b].map((px) => gpu().createTextureFromRGBA(px, w, h))
        try {
            const [da, dSame, dMoved] = ids.map((id) => magerie._textureDigestForTests(id))
            expect(da?.width).toBe(w)
            expect(da?.height).toBe(h)
            expect(dSame?.digest).toBe(da?.digest)
            expect(dMoved?.digest).not.toBe(da?.digest)
            const rb = gpu().readbackTexture(ids[0])
            expect(rb).toBeDefined()
            expect(da?.digest).toBe(fnv(rb!.data))
        } finally {
            for (const id of ids) gpu().releaseTexture(id)
        }
    })

    test("no such texture: undefined", () => {
        expect(magerie._textureDigestForTests("tex_no_such")).toBeUndefined()
    })
})
