// Native ops must not collapse a 16F chain back to 8-bit (#574).
//
// #429 gave compileAndRunShader an opt-in 16F output so data intermediates
// (bevel/distance height ramps) stop banding under an amplifier. That only
// helps while the chain STAYS 16F, and roughly half the native ops allocated
// their output at a hardcoded RGBA8 instead of the input's format - so
// bevel -> transform silently re-quantized and threw the precision away.
//
// The pin is behavioural rather than a format read, because readbackTexture
// converts to 8 bits by design: write a ramp spanning exactly ONE 8-bit level,
// push it through a native op, amplify, and measure the largest adjacent-pixel
// jump. A preserved 16F chain resolves the ramp into small steps; a collapsed
// one becomes a single ~200-byte cliff at the quantization boundary.
//
// applyLevels is the CONTROL arm: it always preserved inputTex.pixelFormat, so
// it proves the harness itself is live. If the control ever starts reporting a
// cliff too, the ramp is not 16F and the test arm's result means nothing.

import { describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import { isWindowsPlatform } from "../src/utils"

// A grayscale ramp spanning exactly one 8-bit level (1/255), centred at 0.5.
// RGBA8 collapses it to a single 127->128 step; 16F resolves it.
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

// Amplifies deviation from 0.5 by 200x, writing RGBA8 so it can be read back.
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
    float amp = clamp(0.5 + (v - 0.5) * 200.0, 0.0, 1.0);
    outTex.write(float4(amp, amp, amp, 1.0), gid);
}
`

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
    float amp = clamp(0.5 + (v - 0.5) * 200.0, 0.0, 1.0);
    outTex[gid.xy] = float4(amp, amp, amp, 1.0);
}
`

// Identity hop. Names NO output format, so it takes compileAndRunShader's
// default - which is the thing Phase B changes.
const PASSTHROUGH_MSL = `\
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
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    outTex.write(inTex.read(gid), gid);
}
`

const PASSTHROUGH_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    outTex[gid.xy] = inTex.Load(int3(gid.xy, 0));
}
`

const PASSTHROUGH = isWindowsPlatform() ? PASSTHROUGH_HLSL : PASSTHROUGH_MSL

const SHALLOW_RAMP = isWindowsPlatform() ? SHALLOW_RAMP_HLSL : SHALLOW_RAMP_MSL
const AMPLIFY = isWindowsPlatform() ? AMPLIFY_HLSL : AMPLIFY_MSL

const W = 64, H = 1

describeIf(isGPUAvailable(), "native op format preservation (#574)", () => {
    /** Largest adjacent-pixel jump after: 16F ramp -> `op` -> amplify -> readback. */
    type GPUCtx = NonNullable<ReturnType<typeof createGPUContext>>
    const cliffThrough = (op: (gpu: GPUCtx, id: string) => string | null): number => {
        const gpu = createGPUContext()!
        const dummyIn = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const ramp = gpu.compileAndRunShader(
            SHALLOW_RAMP, dummyIn, W, H, 0, 0, 0, 0, undefined, undefined, ShaderOutputFormat.RGBA16F,
        )!
        const hopped = op(gpu, ramp.textureId)!
        const amp = gpu.compileAndRunShader(AMPLIFY, hopped, W, H, 0, 0, 0, 0)!
        const rb = gpu.readbackTexture(amp.textureId)!
        gpu.releaseTexture(ramp.textureId)
        if (hopped !== ramp.textureId) gpu.releaseTexture(hopped)
        gpu.releaseTexture(amp.textureId)
        gpu.releaseTexture(dummyIn)
        let maxDelta = 0
        for (let x = 1; x < W; x++) {
            const d = Math.abs(rb.data[x * 4] - rb.data[(x - 1) * 4])
            if (d > maxDelta) maxDelta = d
        }
        return maxDelta
    }

    test("a 16F chain survives an identity hop through every native op", () => {
        const noHop = cliffThrough((_gpu, id) => id)
        const control = cliffThrough((gpu, id) => gpu.applyLevels(id, 0, 1, 1, 0, 1))
        const identityTransform = cliffThrough((gpu, id) => gpu.applyTransform(id, 0, 0, 1, 0, false, false))
        const identityColorAdjust = cliffThrough((gpu, id) => gpu.applyColorAdjust(id, 0, 1, 1, 0))
        const zeroSharpen = cliffThrough((gpu, id) => gpu.applySharpen(id, 0, 1))
        // Crop and Resize: on Windows their compute kernels rejected every
        // non-RGBA8 input and fell to the 8-bit CPU readback path, so a
        // Distance/Bevel -> Crop chain silently re-quantized (Mac preserved
        // the float format). A full-extent crop and a same-size resize are
        // identity hops on the ramp.
        const fullCrop = cliffThrough((gpu, id) => gpu.applyCrop(id, 0, 0, 1, 1)?.textureId ?? null)
        const sameSizeResize = cliffThrough((gpu, id) => gpu.resizeTexture(id, W, H))
        console.log(`FMT574 noHop=${noHop} levels=${control} transform=${identityTransform} `
            + `colorAdjust=${identityColorAdjust} sharpen=${zeroSharpen} crop=${fullCrop} resize=${sameSizeResize}`)

        expect(noHop).toBeLessThan(60)
        expect(control).toBeLessThan(60)
        expect(identityTransform).toBeLessThan(60)
        expect(identityColorAdjust).toBeLessThan(60)
        expect(zeroSharpen).toBeLessThan(60)
        expect(fullCrop).toBeLessThan(60)
        expect(sameSizeResize).toBeLessThan(60)
    })
})

describeIf(isGPUAvailable(), "filters default to MatchInput (#574 Phase B)", () => {
    // Phase A stopped the NATIVE ops collapsing a 16F chain. A JS-shader filter
    // hop still collapsed it, because compileAndRunShader defaulted to RGBA8 and
    // 55 of 61 node files take that default.
    //
    // MatchInput is safe as a blanket default rather than a per-node opt-in:
    // with an 8-bit input it resolves to RGBA8, so every existing chain is
    // byte-identical, and with no input at all (the generators) the native side
    // falls back to RGBA8 too. The ONLY behaviour change is the intended one -
    // a float input keeps its precision across the hop.
    test("a 16F chain survives a shader hop that names no output format", () => {
        const gpu = createGPUContext()!
        const dummyIn = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const ramp = gpu.compileAndRunShader(
            SHALLOW_RAMP, dummyIn, W, H, 0, 0, 0, 0, undefined, undefined, ShaderOutputFormat.RGBA16F,
        )!
        // PASSTHROUGH names no format, so it takes the default - this is the
        // line under test.
        const hop = gpu.compileAndRunShader(PASSTHROUGH, ramp.textureId, W, H, 0, 0, 0, 0)!
        const amp = gpu.compileAndRunShader(AMPLIFY, hop.textureId, W, H, 0, 0, 0, 0)!
        const rb = gpu.readbackTexture(amp.textureId)!
        gpu.releaseTexture(ramp.textureId)
        gpu.releaseTexture(hop.textureId)
        gpu.releaseTexture(amp.textureId)
        gpu.releaseTexture(dummyIn)
        let maxDelta = 0
        for (let x = 1; x < W; x++) {
            const d = Math.abs(rb.data[x * 4] - rb.data[(x - 1) * 4])
            if (d > maxDelta) maxDelta = d
        }
        // 25 is the resolved 16F ramp; 200 is the quantization cliff.
        expect(maxDelta).toBeLessThan(60)
    })

    test("an 8-bit chain is byte-identical under the new default", () => {
        // The safety half. MatchInput on an RGBA8 input must resolve to RGBA8,
        // so a plain 8-bit hop still quantizes exactly as before - otherwise the
        // default flip would be a silent change to every existing graph.
        const gpu = createGPUContext()!
        const dummyIn = gpu.createBlankTexture(W, H, 0, 0, 0, 1)
        const ramp8 = gpu.compileAndRunShader(SHALLOW_RAMP, dummyIn, W, H, 0, 0, 0, 0)!
        const hop = gpu.compileAndRunShader(PASSTHROUGH, ramp8.textureId, W, H, 0, 0, 0, 0)!
        const amp = gpu.compileAndRunShader(AMPLIFY, hop.textureId, W, H, 0, 0, 0, 0)!
        const rb = gpu.readbackTexture(amp.textureId)!
        gpu.releaseTexture(ramp8.textureId)
        gpu.releaseTexture(hop.textureId)
        gpu.releaseTexture(amp.textureId)
        gpu.releaseTexture(dummyIn)
        let maxDelta = 0
        for (let x = 1; x < W; x++) {
            const d = Math.abs(rb.data[x * 4] - rb.data[(x - 1) * 4])
            if (d > maxDelta) maxDelta = d
        }
        // Still the 8-bit cliff. This arm must NOT improve.
        expect(maxDelta).toBeGreaterThan(100)
    })
})
