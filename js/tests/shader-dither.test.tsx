// Ordered dither at the 8-bit boundary (#574 Phase A).
//
// 8-bit storage turns a shallow gradient into flat bands: #574 measured a
// 1024px ramp from 0.10 to 0.16 luma landing in 16 bands 68px wide. The
// property that makes it VISIBLE is the run length - long stretches of
// identical bytes with a hard step between them. Dithering does not add
// levels; it breaks the edges, so the step dissolves into a stipple.
//
// So the pin counts BAND EDGES (adjacent pixels that differ), not levels and
// not run length. Measured here: an undithered ramp changes value 15 times
// across 256px - one hard step per band - while the dithered one changes 132
// times. Run length is the wrong metric on its own: a 4x4 Bayer has only 4
// phases along a row, so a band's flat interior partly survives (17px -> 10px)
// even though the edge has been broken into 4 steps, which is what the eye
// actually integrates.
//
// Asserts BOTH directions: the undithered arm must still band (otherwise the
// ramp is too steep and the dithered arm proves nothing), and the mean must
// not move (a dither that brightens the image is a bug, not a fix - measured
// 33.168 vs 32.953, a fifth of one level).

import { describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { DITHER_PRELUDE_MSL, DITHER_PRELUDE_HLSL } from "../src/nodes"
import { isWindowsPlatform } from "../src/utils"

const W = 256, H = 4
// 0.10 -> 0.16 luma across the width: ~15 eight-bit levels over 256px, so
// undithered it lands in ~17px flat runs. Same shape as the issue's measurement.
const LO = 0.10, HI = 0.16

const rampMSL = (dither: boolean) => `\
#include <metal_stdlib>
using namespace metal;
${dither ? DITHER_PRELUDE_MSL : ""}
kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    if (gid.x >= w) return;
    float v = ${LO} + (float(gid.x) / float(w - 1)) * ${HI - LO};
    float3 c = float3(v, v, v);
    ${dither ? "c = magerieDither8(c, gid);" : ""}
    outTex.write(float4(c, 1.0), gid);
}
`

const rampHLSL = (dither: boolean) => `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
${dither ? DITHER_PRELUDE_HLSL : ""}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float v = ${LO} + (float(gid.x) / float(w - 1)) * ${HI - LO};
    float3 c = float3(v, v, v);
    ${dither ? "c = magerieDither8(c, gid.xy);" : ""}
    outTex[gid.xy] = float4(c, 1.0);
}
`

const ramp = (d: boolean) => (isWindowsPlatform() ? rampHLSL(d) : rampMSL(d))

describeIf(isGPUAvailable(), "ordered dither at the 8-bit boundary (#574)", () => {
    /** Band edges, longest flat run, and mean of the red channel along row 0. */
    const measure = (dither: boolean): { longestRun: number; mean: number; changes: number } => {
        const gpu = createGPUContext()!
        const dummy = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const out = gpu.compileAndRunShader(ramp(dither), dummy, W, H, 0, 0, 0, 0)!
        const rb = gpu.readbackTexture(out.textureId)!
        gpu.releaseTexture(out.textureId)
        gpu.releaseTexture(dummy)
        let longest = 1, run = 1, sum = rb.data[0], changes = 0
        for (let x = 1; x < W; x++) {
            const cur = rb.data[x * 4], prev = rb.data[(x - 1) * 4]
            sum += cur
            if (cur !== prev) changes++
            run = cur === prev ? run + 1 : 1
            if (run > longest) longest = run
        }
        return { longestRun: longest, mean: sum / W, changes }
    }

    test("dithering breaks the bands without shifting the mean", () => {
        const plain = measure(false)
        const dithered = measure(true)

        // LIVENESS: the undithered ramp must actually band. If this ever stops
        // holding, the ramp got steep enough to change every pixel and the
        // dithered arm below would pass for free.
        expect(plain.longestRun).toBeGreaterThan(8)
        expect(plain.changes).toBeLessThan(30)

        // THE FIX: the band EDGES multiply. One hard step per band becomes
        // several small ones, which is what dissolves the edge.
        expect(dithered.changes).toBeGreaterThan(plain.changes * 2)

        // ...and does not lift or darken the image. +/-0.5 LSB centred on zero,
        // so the means must agree well inside one 8-bit level.
        expect(Math.abs(dithered.mean - plain.mean)).toBeLessThan(1)
    })

    test("dithering is deterministic - the same pixel dithers the same way", () => {
        // Ordered, position-only. Two runs must be byte-identical, or parity
        // fixtures and readPixel pins downstream become irreproducible.
        const a = measure(true)
        const b = measure(true)
        expect(a.longestRun).toBe(b.longestRun)
        expect(a.mean).toBe(b.mean)
    })
})

describeIf(isGPUAvailable(), "native generators dither at the 8-bit store (#574)", () => {
    // #574 measured its banding on the GRADIENT, which is the native
    // gpu.createGradientTexture rather than a JS shader - so the JS prelude
    // above does not reach it. These pin the C++ twin in MetalRenderer.mm.
    const GW = 256

    /** Band edges and premultiplied violations along row 0. */
    const scanRow = (gpu: NonNullable<ReturnType<typeof createGPUContext>>, texId: string) => {
        const rb = gpu.readbackTexture(texId)!
        let changes = 0, premulViolations = 0
        for (let x = 0; x < GW; x++) {
            const i = x * 4
            const r = rb.data[i], a = rb.data[i + 3]
            if (r > a) premulViolations++
            if (x > 0 && r !== rb.data[i - 4]) changes++
        }
        return { changes, premulViolations }
    }

    test("a shallow gradient comes out stippled, not banded", () => {
        const gpu = createGPUContext()!
        // 0.10 -> 0.16 luma: ~15 eight-bit levels over 256px. Undithered this
        // is 15 hard steps; dithered the edges multiply.
        const t = gpu.createGradientTexture(GW, 4, 0, 0, 0.5, 0.5,
            [0, 0.10, 0.10, 0.10, 1, 1, 0.16, 0.16, 0.16, 1])
        try {
            const { changes } = scanRow(gpu, t)
            // Undithered this row changes ~15 times. Assert well clear of that
            // so the pin fails if the native dither is ever dropped.
            expect(changes).toBeGreaterThan(60)
        } finally {
            gpu.releaseTexture(t)
        }
    })

    test("a fade to transparent keeps RGB <= alpha (premultiplied clamp)", () => {
        const gpu = createGPUContext()!
        // The dither must not push RGB above alpha. Without the clamp, the
        // clear end of this ramp picks up rgb=1/255 at a=0 - an invalid
        // premultiplied pixel that renders as faint specks.
        const t = gpu.createGradientTexture(GW, 4, 0, 0, 0.5, 0.5,
            [0, 1, 1, 1, 1, 1, 1, 1, 1, 0])
        try {
            const { premulViolations } = scanRow(gpu, t)
            expect(premulViolations).toBe(0)
        } finally {
            gpu.releaseTexture(t)
        }
    })
})

describeIf(isGPUAvailable(), "a flat fill is never dithered (#574 regression)", () => {
    // solidColor IS createGradientTexture with identical stops
    // (generators/solidColor/definition.ts), so the gradient dither perturbed
    // every solid fill by half a level. Its output is DATA - a Levels histogram
    // of a solid fill must land every pixel in ONE bin - and the #508 histogram
    // pin caught it on Windows at 60 of 64.
    //
    // The Mac suite ran that same pin and PASSED, which is why this exists.
    // #508 asserts on #808080, and 128/255 plus the Bayer range stays inside a
    // single rounding interval, so the perturbation is invisible at exactly
    // that constant. Measured on Mac at the time of the fix:
    //
    //     lvl 128 -> {128: 64}        lvl 200 -> {199: 4, 200: 60}
    //     lvl 100 -> {100: 64}        lvl  77 -> {77: 64}
    //
    // 200 reproduces Windows' 60-of-64 exactly. So this sweeps SEVERAL levels
    // rather than trusting one constant - a single-colour pin is what let this
    // through, and picking a different single colour would only move the blind
    // spot.
    test("solid fills of many levels come back perfectly flat", () => {
        const gpu = createGPUContext()!
        for (const lvl of [0, 33, 77, 100, 128, 199, 200, 201, 254, 255]) {
            const c = { r: lvl / 255, g: lvl / 255, b: lvl / 255, a: 1 }
            const t = gpu.createGradientTexture(8, 8, 0, 0, 0.5, 0.5, [0, c.r, c.g, c.b, c.a, 1, c.r, c.g, c.b, c.a])
            try {
                const rb = gpu.readbackTexture(t)!
                const first = rb.data[0]
                let distinct = 0
                for (let i = 0; i < 64; i++) if (rb.data[i * 4] !== first) distinct++
                expect(distinct).toBe(0)
            } finally {
                gpu.releaseTexture(t)
            }
        }
    })

    test("a true gradient is still dithered", () => {
        // The other direction. Without this, disabling the dither wholesale
        // would satisfy the flat-fill test above and silently undo #574.
        const gpu = createGPUContext()!
        const t = gpu.createGradientTexture(256, 4, 0, 0, 0.5, 0.5,
            [0, 0.10, 0.10, 0.10, 1, 1, 0.16, 0.16, 0.16, 1])
        try {
            const rb = gpu.readbackTexture(t)!
            let changes = 0
            for (let x = 1; x < 256; x++) if (rb.data[x * 4] !== rb.data[(x - 1) * 4]) changes++
            expect(changes).toBeGreaterThan(60)
        } finally {
            gpu.releaseTexture(t)
        }
    })
})
