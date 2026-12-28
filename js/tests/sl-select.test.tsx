// A Shader program's `?:` takes one side (onejs-sl 0.9.1).
//
// Up to 0.9.0 the package emitted `c ? t : f` as lerp(f, t, step(0.5, c)):
// a blend that only looks like a choice. Beside an infinity not taken, the
// blend is NaN, so `hit ? 0.25 : 1 / zero` drew 0 where the program picked
// 0.25. A huge (1e9) or NaN side not taken depends on how the GPU spells
// lerp: the package found them wrong on some GPUs, and Magerie's Metal kernel
// drew both right on 0.7.0, so here the infinity is the case that was red.
// 0.9.1 emits a real choice per channel.
// The package's anchor (select-extremes.sl, also in sl-parity) runs here
// whole; the rest are the shapes a Magerie user writes, through the Shader
// node's kernel (Metal here, HLSL on Windows). `zero` comes from uv, so no
// compiler can fold the infinity or NaN away.

// @js-twin generators/sl/kernel

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { compileSL, emitSLBody } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"

const W = 8
const H = 4

// uv.x is under 1 everywhere, so every `uv.x < 2.0 ? a : b` takes a.
const PICK_SCALAR = `float4 main() {
    float r = uv.x < 2.0 ? 0.5 : 1e9;
    return float4(r, 0, 0, 1);
}
`
const PICK_VECTOR = `float4 main() {
    float3 c = uv.x < 2.0 ? float3(0.5, 0.25, 1.0) : float3(1e9, 1e9, 1e9);
    return float4(c, 1);
}
`
const PICK_PAST_INFINITY = `float4 main() {
    float zero = floor(uv.x * 0.5);
    float i = uv.x < 2.0 ? 0.25 : 1 / zero;
    return float4(i, 0, 0, 1);
}
`
const PICK_PAST_NAN = `float4 main() {
    float zero = floor(uv.x * 0.5);
    float n = uv.x < 2.0 ? 0.5 : zero / zero;
    return float4(0, n, 0, 1);
}
`
// onejs-sl 0.9.1 goldens select-extremes.sl, verbatim but for its comments:
// white wherever each ?: let only its chosen value through.
const SELECT_EXTREMES = `float4 main() {
    bool right = uv.x > 0.5;
    bool top = uv.y > 0.5;
    float zero = floor(uv.x * 0.5);
    float t = uv.x > 0.5 ? 0.75 : 1e9;
    float r = min(saturate(t + 0.25), right && t == 0.75 || !right && t == 1e9 ? 1 : 0);
    float3 v = uv.y > 0.5 ? float3(0.1, 0.2, 0.3) : float3(1e9, -1e9, 1e9);
    float3 vSum = saturate(abs(v) + float3(0.9, 0.8, 0.7));
    bool vSame = top && v.x == 0.1 && v.y == 0.2 && v.z == 0.3 || !top && v.x == 1e9 && v.y == -1e9 && v.z == 1e9;
    float g = min(min(vSum.x, vSum.y), min(vSum.z, vSame ? 1 : 0));
    float i = uv.x > 0.5 ? 0.25 : 1 / zero;
    float b = right ? min(saturate(i + 0.75), i == 0.25 ? 1 : 0) : 1;
    float n = uv.y > 0.5 ? zero / zero : 0.5;
    float a = top ? 1 : min(saturate(n + 0.5), n == 0.5 ? 1 : 0);
    return float4(r, g, b, a);
}
`

/** The byte the kernel stores for a linear value (kernel.ts slm_encode). */
function srgbByte(linear: number): number {
    const s = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055
    return Math.round(s * 255)
}

function compiled(source: string) {
    const r = compileSL(source)
    if (!r.ok) throw new Error(`does not compile: ${r.error.message}`)
    return r.program
}

/** Every pixel's RGBA bytes, drawn through the Shader node's kernel. */
function draw(source: string): number[][] {
    const program = compiled(source)
    const built = slKernel(program)
    if (!built.ok) throw new Error(built.error)
    const gpu = createGPUContext()!
    const result = gpu.compileAndRunShader(built.kernel.forPlatform(), "", W, H, 0, 0, 0, 0, [], [])
    if (!result || !result.textureId) throw new Error(`kernel did not run: ${result?.error ?? "no result"}`)
    const read = gpu.readbackTexture(result.textureId)
    gpu.releaseTexture(result.textureId)
    if (!read) throw new Error("no readback")
    const out: number[][] = []
    for (let i = 0; i < W * H; i++) out.push([0, 1, 2, 3].map(c => read.data[i * 4 + c]))
    return out
}

/** The pixels further than 2 levels from `want` in any channel, the first few. */
function off(pixels: number[][], want: number[]): string[] {
    const bad: string[] = []
    pixels.forEach((p, i) => {
        if (bad.length < 4 && p.some((v, c) => Math.abs(v - want[c]) > 2)) bad.push(`pixel ${i}: [${p.join(", ")}], expected [${want.join(", ")}]`)
    })
    return bad
}

describe("SL ?: in the Shader node's body (onejs-sl 0.9.1)", () => {
    test("?: is emitted as a choice, not as a lerp by a step", () => {
        const emitted = emitSLBody(compiled(PICK_SCALAR))
        if (!emitted.ok) throw new Error(emitted.error)
        // 0.9.0 and before: lerp(f, t, step(0.5, c)). The comparison itself
        // stays a step (1 - step(2.0, uv.x)); only the choice changes.
        expect(emitted.body.text.includes("lerp(")).toBe(false)
        expect(/>= 0\.5 \? /.test(emitted.body.text)).toBe(true)
    })
})

describeIf(isGPUAvailable(), "SL ?: draws the side it picks (onejs-sl 0.9.1)", () => {
    test("a float ?: with a huge side not taken draws the side taken", () => {
        expect(off(draw(PICK_SCALAR), [srgbByte(0.5), 0, 0, 255])).toEqual([])
    })

    test("a float3 ?: picks each channel whole", () => {
        expect(off(draw(PICK_VECTOR), [srgbByte(0.5), srgbByte(0.25), 255, 255])).toEqual([])
    })

    test("beside an infinity not taken, the side taken comes through", () => {
        expect(off(draw(PICK_PAST_INFINITY), [srgbByte(0.25), 0, 0, 255])).toEqual([])
    })

    test("beside a NaN not taken, the side taken comes through", () => {
        expect(off(draw(PICK_PAST_NAN), [0, srgbByte(0.5), 0, 255])).toEqual([])
    })

    test("the package's anchor, select-extremes.sl, draws white", () => {
        expect(off(draw(SELECT_EXTREMES), [255, 255, 255, 255])).toEqual([])
    })
})
