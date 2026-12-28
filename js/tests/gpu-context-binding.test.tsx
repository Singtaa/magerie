// createGPUContext copies the binding's functions, so they run with `this` = the
// context, not magerie.gpu. Calling them detached (`this` undefined) fails loudly
// if a native gpu function ever starts reading `this`.

import { describe, test, expect } from "./framework"
import { createGPUContext } from "../src/pipeline"

describe("GPUContext: the binding itself, minus the adapters", () => {
    test("binding methods work detached from any object", () => {
        const gpu = createGPUContext()!
        const { createBlankTexture, hasTexture, getTextureSize, releaseTexture } = gpu
        const id = createBlankTexture(4, 3, 0, 0, 0, 1)
        expect(hasTexture(id)).toBe(true)
        expect(getTextureSize(id)).toEqual({ width: 4, height: 3 })
        releaseTexture(id)
        expect(hasTexture(id)).toBe(false)
    })

    test("a spread copy keeps every method (tests wrap the context this way)", () => {
        const gpu = createGPUContext()!
        const copy = { ...gpu }
        expect(typeof copy.blendTextures).toBe("function")
        expect(typeof copy.compileAndRunShader).toBe("function")
        expect(Object.keys(copy).length).toBe(Object.keys(gpu).length)
    })

    test("an adapter still converts for the binding", () => {
        const gpu = createGPUContext()!
        const src = gpu.createBlankTexture(4, 4, 1, 0, 0, 1)
        const out = gpu.rotateTexture90(src, true)
        expect(typeof out === "string" && gpu.hasTexture(out)).toBe(true)
        gpu.releaseTexture(src)
        if (out) gpu.releaseTexture(out)
    })
})
