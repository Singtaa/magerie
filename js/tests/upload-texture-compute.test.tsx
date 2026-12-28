// An uploaded texture is written in place on the GPU, like a canvas's (#801).
//
// On Windows, createTextureFromRGBA made a D2D bitmap with no UAV: an op that
// writes in place (a blit into it, a masked region blend) could not bind it,
// so it fell back to the CPU or returned false, and a GPU test built on it
// could pass on the CPU fallback. Uploads now make the same kind of bitmap
// createBlankTexture does. Metal textures were always writable, so this is
// red on Windows only.
//
// Each op runs twice: on an uploaded dest, and on a canvas-like dest
// (createBlankTexture, then a normal blit of the same bytes). The bytes must
// match, and no write may be refused along the way.

import { describe, test, expect, skip, missing } from "./framework"

type Gpu = NonNullable<typeof magerie.gpu>
type RGBA = [number, number, number, number]

const N = 8

/** w x h bytes, each pixel `at(x, y)` (premultiplied RGBA). */
function bytesOf(w: number, h: number, at: (x: number, y: number) => RGBA): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(at(x, y), (y * w + x) * 4)
    return out
}
const uniformBytes = (r: number, g: number, b: number, a: number, w: number, h: number) => bytesOf(w, h, () => [r, g, b, a])

/** The bytes as a canvas holds them: a blank texture, then a normal blit. */
function canvasLike(gpu: Gpu, bytes: Uint8Array): string {
    const src = gpu.createTextureFromRGBA(bytes, N, N)
    const id = gpu.createBlankTexture(N, N, 0, 0, 0, 0)
    gpu.blitTexture(id, src, 0, 0, 0, 0, N, N, 0, 1)
    gpu.releaseTexture(src)
    return id
}

describe("an uploaded texture is written in place on the GPU (#801)", () => {
    const BASES: [string, Uint8Array][] = [
        ["opaque stripes", bytesOf(N, N, x => (x >> 1) & 1 ? [255, 255, 255, 255] : [0, 0, 0, 255])],
        ["a translucent ramp", bytesOf(N, N, x => { const v = Math.round(x / (N - 1) * 255); return [v, 0, 0, v] })],
    ]

    /** Each in-place op, given its dest. False when the op refused. */
    const OPS: [string, (gpu: Gpu, dest: string) => boolean][] = [
        ["blitTexture, multiply at 0.6", (gpu, dest) => {
            const src = gpu.createTextureFromRGBA(uniformBytes(200, 40, 90, 200, 4, 4), 4, 4)
            gpu.blitTexture(dest, src, 3, 2, 0, 0, 4, 4, 1, 0.6)
            gpu.releaseTexture(src)
            return true
        }],
        ["blitTextureAffine, a turned rect", (gpu, dest) => {
            const src = gpu.createBlankTexture(1, 1, 40 / 255, 200 / 255, 120 / 255, 160 / 255)
            gpu.blitTextureAffine(dest, src, 1, 1, 6, 6, 4.6, 3.3, 0.35, 0, 0.9)
            gpu.releaseTexture(src)
            return true
        }],
        ["blendTexturesMaskedRegion, a mask ramp", (gpu, dest) => {
            const top = gpu.createTextureFromRGBA(uniformBytes(30, 160, 220, 255, 4, 4), 4, 4)
            const mask = gpu.createMaskTexture(new Uint8Array(16).map((_, i) => i * 17), 4, 4)
            const ran = gpu.blendTexturesMaskedRegion(dest, top, mask, 0, 0.8, 0, 2, 3)
            gpu.releaseTexture(top)
            gpu.releaseTexture(mask)
            return ran
        }],
    ]

    for (const [baseName, base] of BASES) {
        for (const [opName, op] of OPS) {
            test(`${opName}, over ${baseName}`, () => {
                const gpu = magerie.gpu
                if (!gpu) return skip(missing("gpu"))
                const want = canvasLike(gpu, base)
                const uploaded = gpu.createTextureFromRGBA(base, N, N)
                try {
                    expect(`canvas-like dest: ${op(gpu, want) ? "ran" : "refused"}`).toBe("canvas-like dest: ran")
                    const before = gpu._computeWriteRefusalsForTests()
                    const ran = op(gpu, uploaded)
                    const refused = gpu._computeWriteRefusalsForTests() - before
                    expect(`uploaded dest: ${ran ? "ran" : "refused"}, ${refused} write(s) refused`).toBe("uploaded dest: ran, 0 write(s) refused")
                    const a = gpu.readbackTexture(uploaded)!.data
                    const b = gpu.readbackTexture(want)!.data
                    let off = 0, first = ""
                    for (let i = 0; i < a.length; i++) {
                        if (a[i] === b[i]) continue
                        if (!first) first = `(${(i >> 2) % N}, ${Math.floor((i >> 2) / N)}) ch ${i & 3}: ${a[i]} vs ${b[i]}`
                        off++
                    }
                    // Liveness: the op changed the dest.
                    let changed = 0
                    for (let i = 0; i < a.length; i++) if (a[i] !== base[i]) changed++
                    expect(`bytes the op changed: ${changed > 0}`).toBe("bytes the op changed: true")
                    expect(`bytes that differ from the canvas-like dest: ${off}${first ? `, first ${first}` : ""}`).toBe("bytes that differ from the canvas-like dest: 0")
                } finally {
                    gpu.releaseTexture(want)
                    gpu.releaseTexture(uploaded)
                }
            })
        }
    }
})
