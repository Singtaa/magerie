// copyTexture is safe on a pipeline texture: TextureRegistry registers an id
// only once its texture exists, and the copy runs on the writing kernel's
// queue. A fresh kernel output, copied before any read, must equal the source
// and the blendTextures clone pixel for pixel.

import { describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

const PERLIN = 0
const W = 128, H = 96

function pixels(textureId: string): Uint8Array {
    const rb = magerie.gpu!.readbackTexture(textureId)
    expect(rb).toBeTruthy()
    expect(rb!.width).toBe(W)
    expect(rb!.height).toBe(H)
    return rb!.data
}

function firstDifference(a: Uint8Array, b: Uint8Array): number {
    if (a.length !== b.length) return 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i
    return -1
}

describeIf(isGPUAvailable(), "copyTexture on a pipeline texture", () => {
    test("a texture a kernel just wrote copies exactly, before anything reads it", () => {
        const gpu = magerie.gpu!
        const noise = gpu.createNoiseTexture(W, H, PERLIN, 6, 11, 3, 0.5)
        expect(noise).toBeTruthy()
        // Copied straight away: no readback, no frame between.
        const inverted = gpu.applyInvert(noise, 0b0111)
        expect(inverted).toBeTruthy()
        const copy = gpu.copyTexture(inverted)
        expect(copy).toBeTruthy()
        expect(copy).not.toBe(inverted)
        const transparent = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const cloned = gpu.blendTextures(inverted, transparent, 0, 1.0)
        expect(cloned).toBeTruthy()
        try {
            const src = pixels(inverted)
            // Liveness: the kernel wrote real content.
            expect(src.some(v => v !== 0 && v !== 255)).toBe(true)
            expect(firstDifference(pixels(copy), src)).toBe(-1)
            expect(firstDifference(pixels(cloned), src)).toBe(-1)
        } finally {
            for (const id of [noise, inverted, copy, transparent, cloned]) if (id) gpu.releaseTexture(id)
        }
    })

    test("the copy is its own texture: releasing the source leaves it intact", () => {
        const gpu = magerie.gpu!
        const noise = gpu.createNoiseTexture(W, H, PERLIN, 4, 3, 2, 0.5)
        const inverted = gpu.applyInvert(noise, 0b0111)
        const copy = gpu.copyTexture(inverted)
        try {
            const before = pixels(inverted).slice()
            gpu.releaseTexture(inverted)
            expect(gpu.hasTexture(inverted)).toBe(false)
            expect(gpu.hasTexture(copy)).toBe(true)
            expect(firstDifference(pixels(copy), before)).toBe(-1)
        } finally {
            for (const id of [noise, copy]) if (id) gpu.releaseTexture(id)
        }
    })
})
