// AGR P4.4b (#319): async, deduped image decode.
//
// gpu.loadImageFromBytesAsync decodes PNG bytes on a worker thread and uploads
// on the main thread, keeping the per-Image-node decode + GPU upload off the
// frame budget during document open. A TextureRegistry decode cache keyed by
// the assetRef string guarantees the same asset is never decoded twice — both
// a sequential re-request (cache hit) and concurrent same-key requests
// (in-flight coalescing). This kills the ImageControl duplicate decode (B12).
//
// These tests use the real GPU binding. Behavioral signal for dedup: a cache
// hit / coalesced request returns the SAME textureId, while a genuine fresh
// decode mints a new id — so "same id" proves the asset was not re-decoded.

import { describeIf, test, expect, settle, wallSleep } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>
type Decoded = { textureId: string; width: number; height: number } | null

// Build real PNG bytes for a w×h solid-color image by round-tripping a GPU
// texture through the PNG encoder.
function makePng(gpu: Gpu, w: number, h: number, r: number, g: number, b: number): ArrayBuffer {
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4 + 0] = r
        rgba[i * 4 + 1] = g
        rgba[i * 4 + 2] = b
        rgba[i * 4 + 3] = 255
    }
    const texId = gpu.createTextureFromRGBA(rgba, w, h)
    const png = gpu.encodeTextureToPng!(texId)!
    gpu.releaseTexture(texId)
    // Copy out the exact PNG bytes (the view may sit inside a larger buffer).
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)
}

// Kick off an async decode and resolve once it settles, driving real frames.
async function decode(gpu: Gpu, bytes: ArrayBuffer, key: string): Promise<Decoded> {
    let settled = false
    let value: Decoded = null
    void gpu.loadImageFromBytesAsync(bytes, key).then((r) => {
        settled = true
        value = r
    })
    await settle(`async decode for key "${key}"`, () => settled)
    return value
}

describeIf(isGPUAvailable(), "AGR P4.4b: async image decode (#319)", () => {
    test("decodes PNG bytes off-thread into a valid GPU texture", async () => {
        const gpu = createGPUContext()!
        const bytes = makePng(gpu, 8, 8, 200, 100, 50)

        const result = await decode(gpu, bytes, "assets/async-basic")
        expect(result).not.toBe(null)
        expect(result!.width).toBe(8)
        expect(result!.height).toBe(8)
        expect(gpu.hasTexture(result!.textureId)).toBe(true)

        gpu.releaseTexture(result!.textureId)
    })

    test("re-request of a cached key hits the cache (no re-decode, same texture)", async () => {
        const gpu = createGPUContext()!
        const bytes = makePng(gpu, 8, 8, 10, 20, 30)
        const key = "assets/async-cache-hit"

        const first = await decode(gpu, bytes, key)
        const second = await decode(gpu, bytes, key)

        expect(first).not.toBe(null)
        expect(second).not.toBe(null)
        // Same id ⇒ served from the decode cache, not decoded again.
        expect(second!.textureId).toBe(first!.textureId)

        gpu.releaseTexture(first!.textureId)
        gpu.releaseTexture(second!.textureId)
    })

    test("concurrent same-key requests coalesce onto one decode", async () => {
        const gpu = createGPUContext()!
        const bytes = makePng(gpu, 8, 8, 40, 50, 60)
        const key = "assets/async-coalesce"

        // Issue both before any frame ticks, so the second finds the first's
        // decode in-flight and attaches to it instead of decoding again.
        let aDone = false, bDone = false
        let a: Decoded = null, b: Decoded = null
        void gpu.loadImageFromBytesAsync(bytes, key).then((r) => { aDone = true; a = r })
        void gpu.loadImageFromBytesAsync(bytes, key).then((r) => { bDone = true; b = r })

        await settle("aDone && bDone", () => aDone && bDone)
        expect(a).not.toBe(null)
        expect(b).not.toBe(null)
        // Same id ⇒ one decode shared by both waiters.
        expect(b!.textureId).toBe(a!.textureId)

        gpu.releaseTexture(a!.textureId)
        gpu.releaseTexture(b!.textureId)
    })

    test("different keys decode independently (distinct textures)", async () => {
        const gpu = createGPUContext()!
        const bytesA = makePng(gpu, 8, 8, 1, 2, 3)
        const bytesB = makePng(gpu, 16, 16, 4, 5, 6)

        const a = await decode(gpu, bytesA, "assets/async-distinct-A")
        const b = await decode(gpu, bytesB, "assets/async-distinct-B")

        expect(a).not.toBe(null)
        expect(b).not.toBe(null)
        expect(b!.textureId).not.toBe(a!.textureId)
        expect(b!.width).toBe(16)

        gpu.releaseTexture(a!.textureId)
        gpu.releaseTexture(b!.textureId)
    })

    test("same key, new bytes: decodes the new bytes, not the cached image (#753)", async () => {
        // A re-saved canvas keeps its asset name (`assets/canvas-<node>-<layer>.png`),
        // so the name alone must not serve the image decoded before the save.
        const gpu = createGPUContext()!
        const key = "assets/async-resaved"
        const before = await decode(gpu, makePng(gpu, 8, 8, 200, 0, 0), key)
        const after = await decode(gpu, makePng(gpu, 8, 8, 0, 0, 200), key)

        expect(before).not.toBe(null)
        expect(after).not.toBe(null)
        const px = gpu.readbackTexture(after!.textureId)!.data
        expect([px[0], px[1], px[2]]).toEqual([0, 0, 200])

        gpu.releaseTexture(before!.textureId)
        gpu.releaseTexture(after!.textureId)
    })

    test("empty cacheKey skips the cache (each call decodes fresh)", async () => {
        const gpu = createGPUContext()!
        const bytes = makePng(gpu, 8, 8, 7, 8, 9)

        const first = await decode(gpu, bytes, "")
        const second = await decode(gpu, bytes, "")

        expect(first).not.toBe(null)
        expect(second).not.toBe(null)
        // No key ⇒ no dedup ⇒ two independent textures.
        expect(second!.textureId).not.toBe(first!.textureId)

        gpu.releaseTexture(first!.textureId)
        gpu.releaseTexture(second!.textureId)
    })
})
