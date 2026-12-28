// Real control flow draws through Magerie's own kernel (onejs-sl 0.5.0).
//
// 0.5.0 lets a program branch, loop, leave early, switch and do int maths, and
// the body it emits carries all of that into the Shader node's compute kernel
// (sl/body.ts, nodes/generators/sl/kernel.ts): Metal here, HLSL on Windows.
// The parity suite holds the package's own corpus to OneJS's goldens; these
// are the shapes a Magerie user writes, each checked pixel by pixel against
// the same logic in JavaScript. Every program draws 0 or 1 per channel, so the
// sRGB encode on write is exact and a pixel reads as one bit per channel.

// @js-twin generators/sl/kernel
// Cross-platform fixture: the same programs and references run on both
// dialects, so an HLSL or MSL spelling the body needs cannot go missing on one.

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { compileSL } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"

const W = 64
const H = 16

/** The kernel's uv for a pixel (kernel.ts SL_UV): texel centres, y up. */
const uvOf = (x: number, y: number) => [(x + 0.5) / W, 1 - (y + 0.5) / H] as const

/** Run a program through the Shader node's kernel and read each pixel's
 *  channels back as bits (a channel at or over half is 1). */
function draw(source: string): number[][] {
    const compiled = compileSL(source)
    if (!compiled.ok) throw new Error(`does not compile: ${compiled.error.message}`)
    const built = slKernel(compiled.program)
    if (!built.ok) throw new Error(built.error)
    const gpu = createGPUContext()!
    const blob = compiled.program.uniforms.flatMap(u => [0, 1, 2, 3].map(c => (c < u.type ? (u.value[c] ?? 0) : 0)))
    const result = gpu.compileAndRunShader(built.kernel.forPlatform(), "", W, H, 0, 0, 0, 0, [], blob)
    if (!result || !result.textureId) throw new Error(`kernel did not run: ${result?.error ?? "no result"}`)
    const read = gpu.readbackTexture(result.textureId)
    gpu.releaseTexture(result.textureId)
    if (!read) throw new Error("no readback")
    const out: number[][] = []
    for (let i = 0; i < W * H; i++) out.push([0, 1, 2, 3].map(c => (read.data[i * 4 + c] >= 128 ? 1 : 0)))
    return out
}

/** Every pixel against `expected(uv)`; the first few mismatches, named. */
function mismatches(got: number[][], expected: (u: number, v: number) => number[], skip?: (u: number, v: number) => boolean): string[] {
    const bad: string[] = []
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const [u, v] = uvOf(x, y)
            if (skip?.(u, v)) continue
            const want = expected(u, v).join("")
            const have = got[y * W + x].join("")
            if (want !== have && bad.length < 5) bad.push(`(${x}, ${y}) uv (${u.toFixed(3)}, ${v.toFixed(3)}): rgba ${have}, expected ${want}`)
        }
    }
    return bad
}

describe("SL control flow: the programs compile (onejs-sl 0.5.0)", () => {
    test("while, break, continue, switch, return anywhere and int maths are the language now", () => {
        const programs = [PROGRAMS.loopBreak, PROGRAMS.switchBands, PROGRAMS.intMaths, PROGRAMS.raymarch, PROGRAMS.turnCap]
        expect(programs.map(p => { const r = compileSL(p); return r.ok ? "ok" : r.error.message })).toEqual(programs.map(() => "ok"))
    })
})

const PROGRAMS = {
    // Count up to the first i past uv.x * 16, leaving the loop there.
    loopBreak: `float4 main() {
    int n = 0;
    for (int i = 0; i < 64; i++) {
        if (float(i) >= uv.x * 16.0) break;
        n++;
    }
    float odd = (n % 2 == 1) ? 1.0 : 0.0;
    return float4(odd, 1.0 - odd, 0, 1);
}
`,
    // Four bands, each a case; the last falls to default.
    switchBands: `float4 main() {
    int band = int(uv.x * 4.0);
    float3 c = float3(0, 0, 0);
    switch (band) {
        case 0: c = float3(1, 0, 0); break;
        case 1: c = float3(0, 1, 0); break;
        case 2: c = float3(0, 0, 1); break;
        default: c = float3(1, 1, 1); break;
    }
    return float4(c, 1);
}
`,
    // Integer division toward zero, remainder and a bit mask.
    intMaths: `float4 main() {
    int x = int(uv.x * 64.0);
    int q = x / 3;
    int r = x % 3;
    uint b = uint(x) & 4u;
    return float4(r == 0 ? 1.0 : 0.0, (q % 2) == 1 ? 1.0 : 0.0, b != 0u ? 1.0 : 0.0, 1);
}
`,
    // A sphere traced by marching; a hit returns from inside the loop.
    raymarch: `float map(float3 p) { return length(p) - 0.4; }
float4 main() {
    float3 ro = float3(uv.x - 0.5, uv.y - 0.5, -2.0);
    float3 rd = float3(0, 0, 1);
    float t = 0;
    for (int i = 0; i < 200; i++) {
        float d = map(ro + rd * t);
        if (d < 0.0005) return float4(1, 1, 1, 1);
        t += d;
        if (t > 5.0) break;
    }
    return float4(0, 0, 0, 1);
}
`,
    // A loop with no bound of its own stops at the 1024-turn limit.
    turnCap: `float4 main() {
    int i = 0;
    while (true) { i++; }
    return float4(i >= 1024 ? 1.0 : 0.0, i >= 1025 ? 1.0 : 0.0, 0, 1);
}
`,
}

describeIf(isGPUAvailable(), "SL control flow: Magerie's kernel draws what the program says", () => {
    test("a loop that breaks early counts to where it left", () => {
        const got = draw(PROGRAMS.loopBreak)
        const bad = mismatches(got, u => {
            let n = 0
            for (let i = 0; i < 64; i++) { if (i >= u * 16) break; n++ }
            return n % 2 === 1 ? [1, 0, 0, 1] : [0, 1, 0, 1]
        })
        expect(bad).toEqual([])
    })

    test("a switch picks one case per band, default included", () => {
        const got = draw(PROGRAMS.switchBands)
        const colours = [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1], [1, 1, 1, 1]]
        expect(mismatches(got, u => colours[Math.min(3, Math.trunc(u * 4))])).toEqual([])
    })

    test("int maths: division toward zero, remainder and a bit mask", () => {
        const got = draw(PROGRAMS.intMaths)
        expect(mismatches(got, u => {
            const x = Math.trunc(u * 64)
            const q = Math.trunc(x / 3)
            return [x % 3 === 0 ? 1 : 0, q % 2 === 1 ? 1 : 0, (x & 4) !== 0 ? 1 : 0, 1]
        })).toEqual([])
    })

    test("a raymarch that returns from inside its loop draws the sphere", () => {
        const got = draw(PROGRAMS.raymarch)
        const r = (u: number, v: number) => Math.hypot(u - 0.5, v - 0.5)
        // Liveness: both a hit and a miss are on the grid.
        expect(got.some(p => p[0] === 1) && got.some(p => p[0] === 0)).toBe(true)
        // A pixel within a hair of the rim is either; every other is decided.
        expect(mismatches(got, (u, v) => (r(u, v) < 0.4 ? [1, 1, 1, 1] : [0, 0, 0, 1]), (u, v) => Math.abs(r(u, v) - 0.4) < 0.01)).toEqual([])
    })

    test("a loop with no bound stops at its turn limit, and the GPU comes back", () => {
        const got = draw(PROGRAMS.turnCap)
        expect(mismatches(got, () => [1, 0, 0, 1])).toEqual([])
    })
})
