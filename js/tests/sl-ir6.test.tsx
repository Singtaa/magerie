// A texture's own sampler, its size and one texel (onejs-sl 0.9.0, IR 6), as
// the Shader node draws them: `[Wrap(Repeat)]`, `[Wrap(Mirror)]`,
// `[Filter(Point)]`, `textureSize` and `tex2Dfetch`.
//
// The package's anchors (fetch, filter-point, wrap-mirror, wrap-repeat) run in
// sl-parity on its 8 x 8 texture. This file reads a 5 x 3 image: a tile edge
// that no power of two hides (the wrap is floor maths, which a fast-math
// divide can put one tile off), and a width that is not the height, so a
// swapped axis shows. The expected texel is worked out with uv's y up, as SL
// defines it, not in the kernel's rows from the top.

// @js-twin generators/sl/kernel

import { describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { compileSL } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"
import { slMipChain } from "../src/nodes/generators/sl/mipChain"

const W = 5
const H = 3

/** Texel (x, y), rows from the top as stored: opaque, no two alike. */
function texel(x: number, y: number): number[] {
    return [40 + 40 * x, 60 + 80 * y, (x + y) % 2 ? 220 : 30, 255]
}

function inputBytes(): Uint8Array {
    const bytes = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) bytes.set(texel(x, y), (y * W + x) * 4)
    return bytes
}

/** The byte the kernel stores for a linear value (kernel.ts slm_encode). */
function srgbByte(linear: number): number {
    const s = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055
    return Math.round(s * 255)
}

/** Every output pixel's RGBA bytes, rows from the top, drawn through the
 *  Shader node's kernel with the 5 x 3 image bound to the one texture (and
 *  its mip chain, when the program reads it at a level). `uniforms` is the
 *  blob, a float4 per uniform. */
function draw(source: string, outW: number, outH: number, uniforms: number[] = []): number[][] {
    const compiled = compileSL(source)
    if (!compiled.ok) throw new Error(`does not compile: ${compiled.error.message}`)
    const built = slKernel(compiled.program)
    if (!built.ok) throw new Error(built.error)
    const gpu = createGPUContext()!
    const input = gpu.createTextureFromRGBA(inputBytes(), W, H)
    const chains = built.lodSlots.map(() => slMipChain(gpu, { textureId: input, width: W, height: H }))
    try {
        if (chains.some(c => !c)) throw new Error("no mip chain")
        const result = gpu.compileAndRunShader(built.kernel.forPlatform(), "", outW, outH, 0, 0, 0, 0, [input, ...chains], uniforms)
        if (!result || !result.textureId) throw new Error(`kernel did not run: ${result?.error ?? "no result"}`)
        const read = gpu.readbackTexture(result.textureId)
        gpu.releaseTexture(result.textureId)
        if (!read) throw new Error("no readback")
        const out: number[][] = []
        for (let i = 0; i < outW * outH; i++) out.push([0, 1, 2, 3].map(c => read.data[i * 4 + c]))
        return out
    } finally {
        gpu.releaseTexture(input)
        for (const c of chains) if (c) gpu.releaseTexture(c)
    }
}

/** The pixels further than `tolerance` from `want(i)` in any channel, the first few. */
function off(pixels: number[][], want: (i: number) => number[], tolerance: number): string[] {
    const bad: string[] = []
    pixels.forEach((p, i) => {
        const w = want(i)
        if (bad.length < 4 && p.some((v, c) => Math.abs(v - w[c]) > tolerance)) bad.push(`pixel ${i}: [${p.join(", ")}], expected [${w.join(", ")}]`)
    })
    return bad
}

type Wrap = "repeat" | "mirror"

/** Texel index `i` held inside 0..n-1: repeat tiles, mirror flips every odd tile. */
function wrapped(i: number, n: number, wrap: Wrap): number {
    const tile = Math.floor(i / n)
    const within = i - tile * n
    return wrap === "mirror" && tile % 2 !== 0 ? n - 1 - within : within
}

/** What a point-filtered read at `uv * scale + shift` takes for output pixel
 *  `i`: the texel holding that point, with x and y counted as SL counts them
 *  (y up), then turned into the stored row. */
function pointRead(i: number, outW: number, outH: number, scale: number, shift: number, wrap: Wrap): number[] {
    const u = ((i % outW) + 0.5) / outW
    const v = 1 - (Math.floor(i / outW) + 0.5) / outH
    const tx = wrapped(Math.floor((u * scale + shift) * W), W, wrap)
    const ty = wrapped(Math.floor((v * scale + shift) * H), H, wrap)
    return texel(tx, H - 1 - ty)
}

describeIf(isGPUAvailable(), "SL IR 6 in the Shader node: a texture's sampler, size and texels", () => {
    test("textureSize is the wired image's width and height, in pixels", () => {
        const pixels = draw("texture2D t;\nfloat4 main() {\n    float2 s = textureSize(t);\n    return float4(s / 8.0, 0, 1);\n}\n", 4, 4)
        expect(off(pixels, () => [srgbByte(5 / 8), srgbByte(3 / 8), 0, 255], 1)).toEqual([])
    })

    test("tex2Dfetch at each pixel reads the image back as it is", () => {
        const pixels = draw("texture2D t;\nfloat4 main() { return tex2Dfetch(t, uv * textureSize(t)); }\n", W, H)
        expect(off(pixels, i => texel(i % W, Math.floor(i / W)), 0)).toEqual([])
    })

    test("tex2Dfetch's pixel (0, 0) is the bottom left, and past an edge it reads the edge", () => {
        const corner = draw("texture2D t;\nfloat4 main() { return tex2Dfetch(t, float2(0, 0)); }\n", 2, 2)
        expect(off(corner, () => texel(0, H - 1), 0)).toEqual([])
        const past = draw("texture2D t;\nfloat4 main() { return tex2Dfetch(t, float2(-3, 7)); }\n", 2, 2)
        expect(off(past, () => texel(0, 0), 0)).toEqual([])
    })

    test("[Wrap(Repeat)] [Filter(Point)] tiles the image whole, three times each way", () => {
        const pixels = draw("[Wrap(Repeat)] [Filter(Point)] texture2D t;\nfloat4 main() { return tex2D(t, uv * 3.0); }\n", 3 * W, 3 * H)
        expect(off(pixels, i => pointRead(i, 3 * W, 3 * H, 3, 0, "repeat"), 1)).toEqual([])
    })

    test("[Wrap(Mirror)] [Filter(Point)] flips the tiles either side of the middle one", () => {
        const pixels = draw("[Wrap(Mirror)] [Filter(Point)] texture2D t;\nfloat4 main() { return tex2D(t, uv * 3.0 - 1.0); }\n", 3 * W, 3 * H)
        expect(off(pixels, i => pointRead(i, 3 * W, 3 * H, 3, -1, "mirror"), 1)).toEqual([])
    })

    // A uniform level is not provably whole, so the package asks for the
    // levels below and above it: the chain's level 0 here, read the same way.
    test("tex2Dlod reads the mip chain with the texture's own sampler", () => {
        const pixels = draw("[Wrap(Repeat)] [Filter(Point)] texture2D t;\nuniform float lod = 0;\nfloat4 main() { return tex2Dlod(t, uv * 3.0, lod); }\n", 3 * W, 3 * H, [0, 0, 0, 0])
        expect(off(pixels, i => pointRead(i, 3 * W, 3 * H, 3, 0, "repeat"), 1)).toEqual([])
    })
})
