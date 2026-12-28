// gpu.compileAndRunShader 16F opt-in output format (#429).
//
// The banding fixed by #429 is: an 8-bit compute intermediate quantizes a shallow
// data ramp (a bevel/distance height slope) into discrete steps, and a downstream
// amplifier (the metallic specular exponent) turns each step into a visible facet.
// This pins the mechanism directly: write a ramp spanning ONE 8-bit level, run it
// through an amplifier once via an RGBA8 intermediate and once via RGBA16F, and
// compare the max adjacent-pixel jump. The 8-bit path has a big discrete jump at
// the quantization boundary; the 16F path stays smooth. Real GPU on both
// platforms (MSL + HLSL twins, switched like the node executors).

import { skip, describe, test, expect, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import { isWindowsPlatform } from "../src/utils"

// Writes a grayscale ramp spanning exactly one 8-bit level (1/255) across the
// width, centered at 0.5 - so RGBA8 collapses it to a single 127->128 step.
const SHALLOW_RAMP_MSL = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    if (gid.x >= w) return;
    float v = 0.5 + (float(gid.x) / float(w) - 0.5) * (1.0 / 255.0);
    outTex.write(float4(v, v, v, 1.0), gid);
}
`

const SHALLOW_RAMP_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float v = 0.5 + (float(gid.x) / float(w) - 0.5) * (1.0 / 255.0);
    outTex[gid.xy] = float4(v, v, v, 1.0);
}
`

// Amplifies deviation from 0.5 by 200x (stand-in for the specular exponent),
// writing an RGBA8 result so it can be read back.
const AMPLIFY_MSL = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::nearest);
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float v = inTexSampled.sample(samp, uv).r;
    float amp = 0.5 + (v - 0.5) * 200.0;
    amp = clamp(amp, 0.0, 1.0);
    outTex.write(float4(amp, amp, amp, 1.0), gid);
}
`

// Windows binds the same input at t0 (Load) and t1 (sample); a NEAREST sample at
// the pixel-centre UV is the same texel the MSL reads, so Load(t0) matches.
const AMPLIFY_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float v = inTex.Load(int3(gid.xy, 0)).r;
    float amp = 0.5 + (v - 0.5) * 200.0;
    amp = clamp(amp, 0.0, 1.0);
    outTex[gid.xy] = float4(amp, amp, amp, 1.0);
}
`

const SHALLOW_RAMP = isWindowsPlatform() ? SHALLOW_RAMP_HLSL : SHALLOW_RAMP_MSL
const AMPLIFY = isWindowsPlatform() ? AMPLIFY_HLSL : AMPLIFY_MSL

describe("shader output format (#429)", () => {
    test("a 16F intermediate stays smooth through an amplifier; the 8-bit one bands", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const W = 64, H = 1
        const dummyIn = gpu.createBlankTexture(W, H, 0, 0, 0, 1)

        const maxAdjacentDelta = (intermediateFormat: number): number => {
            const ramp = gpu.compileAndRunShader(
                SHALLOW_RAMP, dummyIn, W, H, 0, 0, 0, 0, undefined, undefined, intermediateFormat,
            )!
            const amp = gpu.compileAndRunShader(AMPLIFY, ramp.textureId, W, H, 0, 0, 0, 0)!
            const rb = gpu.readbackTexture(amp.textureId)!
            gpu.releaseTexture(ramp.textureId)
            gpu.releaseTexture(amp.textureId)
            let maxDelta = 0
            for (let x = 1; x < W; x++) {
                const d = Math.abs(rb.data[x * 4] - rb.data[(x - 1) * 4])
                if (d > maxDelta) maxDelta = d
            }
            return maxDelta
        }

        const delta8 = maxAdjacentDelta(ShaderOutputFormat.RGBA8)
        const delta16 = maxAdjacentDelta(ShaderOutputFormat.RGBA16F)
        gpu.releaseTexture(dummyIn)

        // 8-bit collapses the shallow ramp to a single 127->128 step, so the
        // amplifier turns it into one ~200-byte jump (the banding facet). 16F near
        // 0.5 has ~2^-11 granularity, resolving the ramp into ~8 small steps, so the
        // largest amplified jump is far smaller. Assert the 16F path is markedly
        // smoother, not merely different.
        expect(delta8).toBeGreaterThan(100)
        expect(delta16).toBeLessThan(60)
        expect(delta8).toBeGreaterThan(delta16 * 3)
    })

    test("readback of a 16F texture converts to 8-bit rather than failing", () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const dummyIn = gpu.createBlankTexture(8, 8, 0, 0, 0, 1)
        // A mid-gray 16F output; readback must convert (not reject) so node
        // thumbnails / CPU fallbacks over a 16F intermediate keep working.
        const out = gpu.compileAndRunShader(
            SHALLOW_RAMP, dummyIn, 8, 8, 0, 0, 0, 0, undefined, undefined, ShaderOutputFormat.RGBA16F,
        )!
        const rb = gpu.readbackTexture(out.textureId)
        gpu.releaseTexture(out.textureId)
        gpu.releaseTexture(dummyIn)
        expect(rb).toBeTruthy()
        expect(rb!.data.length).toBe(8 * 8 * 4)
        expect(rb!.data[0]).toBeGreaterThan(100)   // ~0.5 gray -> ~127
        expect(rb!.data[0]).toBeLessThan(160)
    })
})
