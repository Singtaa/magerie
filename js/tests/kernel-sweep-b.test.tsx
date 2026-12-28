// Single-source node kernels, sweep batch B (js/src/nodes/_kernel.ts):
// alphaMerge, ambientOcclusion, autoLevels, channelMath, channelMix,
// channelShuffle, colorBalance, colorKey, colorSpaceCompose,
// colorSpaceDecompose, curvature, curves, directionalWarp, edgeDetect,
// floodFill, floodFillToRandomColor. (floodFillToBBoxSize, floodFillToGradient
// and floodFillToPosition left with their lookup kernels for
// gpu.applyKeyRegions, #1306.)
//
// Each node used to ship two hand-written string constants (MSL + HLSL).
// Those retired sources are kept VERBATIM below as the reference: the emitted
// `kernel.msl` must render byte-identical pixels to the old MSL on Mac, and
// the emitted `kernel.hlsl` byte-identical pixels to the old HLSL on Windows
// (that block is platform-gated and runs on the Windows box). A GPU-free
// block pins the dialect hygiene of the emitted text per kernel.
//
// Harness: js/tests/test-helpers/kernelParity.ts (shared by every sweep batch).

import { describe, describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import type { FilterKernel } from "../src/nodes/_kernel"
import {
    runKernelParityCases, gradientInput, stripeInput, PARITY_W, PARITY_H,
    type KernelParityCase,
} from "./test-helpers/kernelParity"
import { ALPHA_MERGE_KERNEL } from "../src/nodes/filters/alphaMerge/definition"
import { AO_KERNEL } from "../src/nodes/filters/ambientOcclusion/definition"
import { REMAP_KERNEL } from "../src/nodes/filters/autoLevels/definition"
import { CHANNEL_MATH_KERNEL } from "../src/nodes/filters/channelMath/definition"
import { CHANNEL_MIX_KERNEL } from "../src/nodes/filters/channelMix/definition"
import { CHANNEL_SHUFFLE_KERNEL } from "../src/nodes/filters/channelShuffle/definition"
import { COLOR_BALANCE_KERNEL } from "../src/nodes/filters/colorBalance/definition"
import { COLOR_KEY_KERNEL } from "../src/nodes/filters/colorKey/definition"
import { COLOR_SPACE_COMPOSE_KERNEL } from "../src/nodes/filters/colorSpaceCompose/definition"
import { COLOR_SPACE_DECOMPOSE_KERNEL } from "../src/nodes/filters/colorSpaceDecompose/definition"
import { CURVATURE_KERNEL } from "../src/nodes/filters/curvature/definition"
import { CURVES_LUT_KERNEL } from "../src/nodes/filters/curves/definition"
import { DIRECTIONAL_WARP_KERNEL } from "../src/nodes/filters/directionalWarp/definition"
import { EDGE_DETECT_KERNEL } from "../src/nodes/filters/edgeDetect/definition"
import { FF_COLORISE_KERNEL } from "../src/nodes/filters/floodFill/definition"
import { FF_RANDOM_COLOR_KERNEL } from "../src/nodes/filters/floodFillToRandomColor/definition"

// Retired hand-written sources (verbatim from the definitions before the
// conversion). Do not edit: they are the reference the emitter is pinned to.

// Shared preludes the retired sources interpolated. `LUMA_PRELUDE_*` still
// live in _luma.ts for the hand-written kernels; the copies here are frozen
// so this reference cannot move with that file.
const LUMA_PRELUDE_MSL = `\
inline float luma(float3 rgb) {
    return dot(rgb, float3(0.299, 0.587, 0.114));
}
`

const LUMA_PRELUDE_HLSL = `\
float luma(float3 rgb) {
    return dot(rgb, float3(0.299, 0.587, 0.114));
}
`

// colorKey's local constant (interpolated into both of its retired sources).
const INV_SQRT3 = 0.57735027

// alphaMerge
const OLD_ALPHA_MERGE_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}
kernel void shaderMain(
    texture2d<float, access::read>   inTex        [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write>  outTex       [[texture(2)]],
    texture2d<float, access::sample> alphaTex     [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x + 0.5);
    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float4 aSrc = alphaTex.sample(samp, uv);
    float alpha = mode == 1 ? aSrc.r : (mode == 2 ? aSrc.a : luma(aSrc.rgb));
    float3 rgb = inTexSampled.sample(samp, uv).rgb;
    // RGB from the first input, alpha from the second; premultiplied by the new alpha.
    outTex.write(float4(rgb * alpha, alpha), gid);
}
`

const OLD_ALPHA_MERGE_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
Texture2D<float4>   alphaTex     : register(t3);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x + 0.5);
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float4 aSrc = alphaTex.SampleLevel(samp, uv, 0);
    float alpha = mode == 1 ? aSrc.r : (mode == 2 ? aSrc.a : luma(aSrc.rgb));
    float3 rgb = inTexSampled.SampleLevel(samp, uv, 0).rgb;
    outTex[gid.xy] = float4(rgb * alpha, alpha);
}
`

// ambientOcclusion
const OLD_AO_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);

    float radius = params.x;
    float intensity = params.y;
    int numSamples = int(params.z);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    float centerH = luma(inTexSampled.sample(linearSampler, uv).rgb);

    float occlusion = 0.0;
    float pi = 3.14159265;

    // Per-pixel rotation of the direction set (#589). Every pixel used the
    // SAME N directions, so the sample pattern itself became the image: rounded
    // SDF corners fanned into visible spokes and a long thin recess darkened
    // into bowtie wedges at its short ends. Rotating by interleaved gradient
    // noise turns that coherent structure into high-frequency noise, which is
    // what HBAO/GTAO implementations do - and it usually lets the sample count
    // come DOWN rather than forcing it up.
    float ign = fract(52.9829189 * fract(0.06711056 * float(gid.x) + 0.00583715 * float(gid.y)));
    float angleStep = 2.0 * pi / float(numSamples);
    float rotation = ign * angleStep;
    // Offset the first step too, so the radial sample positions do not line up
    // into rings across neighbouring pixels.
    float stepJitter = ign;

    // Trace horizon in N directions
    for (int d = 0; d < numSamples; d++) {
        float angle = float(d) * angleStep + rotation;
        float2 dir = float2(cos(angle), sin(angle));

        // Actual distance per step in normalized UV space, accounting for aspect ratio
        float dirLen = length(dir * texel);

        float maxAngle = 0.0;

        // Step along direction, checking height difference
        int steps = max(1, int(radius));
        for (int s = 1; s <= steps; s++) {
            float t = (float(s) - 1.0 + stepJitter) / float(steps);
            t = max(t, 1.0 / float(steps) * 0.25);
            float2 sampleUV = uv + dir * texel * radius * t;

            float sampleH = luma(inTexSampled.sample(linearSampler, sampleUV).rgb);
            float heightDiff = sampleH - centerH;
            float dist = radius * t;

            // Angle from horizontal to the sample point
            // Use actual UV distance (accounts for aspect ratio)
            float horizonAngle = atan2(heightDiff, dist * dirLen);
            maxAngle = max(maxAngle, horizonAngle);
        }

        // Convert max horizon angle to occlusion contribution
        // sin(angle) gives the fraction of hemisphere blocked in this direction
        occlusion += sin(clamp(maxAngle, 0.0, pi * 0.5));
    }

    occlusion /= float(numSamples);
    float ao = 1.0 - occlusion * intensity;
    ao = saturate(ao);

    outTex.write(float4(float3(ao), 1.0), gid);
}
`

const OLD_AO_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    float radius = params.x;
    float intensity = params.y;
    int numSamples = int(params.z);

    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float centerH = luma(inTexSampled.SampleLevel(samp, uv, 0).rgb);
    float occlusion = 0.0;
    float pi = 3.14159265;

    // Per-pixel rotation of the direction set (#589). Every pixel used the
    // SAME N directions, so the sample pattern itself became the image: rounded
    // SDF corners fanned into visible spokes and a long thin recess darkened
    // into bowtie wedges at its short ends. Rotating by interleaved gradient
    // noise turns that coherent structure into high-frequency noise, which is
    // what HBAO/GTAO implementations do - and it usually lets the sample count
    // come DOWN rather than forcing it up.
    float ign = frac(52.9829189 * frac(0.06711056 * float(gid.x) + 0.00583715 * float(gid.y)));
    float angleStep = 2.0 * pi / float(numSamples);
    float rotation = ign * angleStep;
    float stepJitter = ign;

    [loop] for (int d = 0; d < numSamples; d++) {
        float angle = float(d) * angleStep + rotation;
        float2 dir = float2(cos(angle), sin(angle));
        float dirLen = length(dir * texel);
        float maxAngle = 0.0;
        int steps = max(1, int(radius));
        [loop] for (int s = 1; s <= steps; s++) {
            float t = (float(s) - 1.0 + stepJitter) / float(steps);
            t = max(t, 1.0 / float(steps) * 0.25);
            float2 sampleUV = uv + dir * texel * radius * t;
            float sampleH = luma(inTexSampled.SampleLevel(samp, sampleUV, 0).rgb);
            float heightDiff = sampleH - centerH;
            float dist = radius * t;
            float horizonAngle = atan2(heightDiff, dist * dirLen);
            maxAngle = max(maxAngle, horizonAngle);
        }
        occlusion += sin(clamp(maxAngle, 0.0, pi * 0.5));
    }

    occlusion /= float(numSamples);
    float ao = 1.0 - occlusion * intensity;
    ao = saturate(ao);
    outTex[gid.xy] = float4(ao, ao, ao, 1.0);
}
`

// autoLevels
const OLD_REMAP_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read>  redTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x + 0.5);
    float4 px = inTex.read(gid);
    float4 mins = redTex.read(uint2(0, 0));
    float4 maxs = redTex.read(uint2(1, 0));

    if (mode == 0) {
        float lmin = mins.r;
        float lmax = maxs.r;
        float range = lmax - lmin;
        float3 out;
        if (range < 1.0 / 1024.0) {
            // Flat input -> mid-gray (matches CPU semantics).
            out = float3(0.5);
        } else {
            out = clamp((px.rgb - lmin) / range, 0.0, 1.0);
        }
        outTex.write(float4(out, px.a), gid);
    } else {
        float3 lo = mins.rgb;
        float3 hi = maxs.rgb;
        // Match CPU's Math.max(1, rmax - rmin): floor at 1/255 to avoid
        // divide-by-zero while keeping near-flat channels mostly identity.
        float3 range = max(hi - lo, float3(1.0 / 255.0));
        float3 out = clamp((px.rgb - lo) / range, 0.0, 1.0);
        outTex.write(float4(out, px.a), gid);
    }
}
`

const OLD_REMAP_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
Texture2D<float4>   redTex : register(t3);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x + 0.5);
    float4 px = inTex.Load(int3(gid.xy, 0));
    float4 mins = redTex.Load(int3(0, 0, 0));
    float4 maxs = redTex.Load(int3(1, 0, 0));

    if (mode == 0) {
        float lmin = mins.r;
        float lmax = maxs.r;
        float range = lmax - lmin;
        float3 outc;
        if (range < 1.0 / 1024.0) {
            outc = float3(0.5, 0.5, 0.5);
        } else {
            outc = clamp((px.rgb - lmin) / range, 0.0, 1.0);
        }
        outTex[gid.xy] = float4(outc, px.a);
    } else {
        float3 lo = mins.rgb;
        float3 hi = maxs.rgb;
        float3 range = max(hi - lo, float3(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0));
        float3 outc = clamp((px.rgb - lo) / range, 0.0, 1.0);
        outTex[gid.xy] = float4(outc, px.a);
    }
}
`

// channelMath
const OLD_CHANNEL_MATH_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inA    [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read>  inB    [[texture(3)]],
    constant float4& params [[buffer(0)]],
    constant float4* mask   [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int op = int(params.x + 0.5);

    float4 a = inA.read(gid);
    // Clamp B's coords so mismatched sizes don't read out of bounds.
    float4 b = inB.read(uint2(min(gid.x, uint(inB.get_width()  - 1)),
                              min(gid.y, uint(inB.get_height() - 1))));

    float4 r;
    if (op == 0)      r = a + b;
    else if (op == 1) r = a - b;
    else if (op == 2) r = a * b;
    else if (op == 3) r = float4(1.0) - (float4(1.0) - a) * (float4(1.0) - b);
    else if (op == 4) r = mix(2.0 * a * b,
                              float4(1.0) - 2.0 * (float4(1.0) - a) * (float4(1.0) - b),
                              step(0.5, a));
    else if (op == 5) r = abs(a - b);
    else /* divide */ r = select(min(a / max(b, float4(1.0/255.0)), float4(1.0)),
                                  float4(1.0), b < float4(0.5/255.0));

    r = clamp(r, 0.0, 1.0);

    // mask = (1,1,1,0) for "rgb", (1,1,1,1) for "rgba", etc.
    outTex.write(mix(a, r, mask[0]), gid);
}
`

const OLD_CHANNEL_MATH_SHADER_HLSL = `\
Texture2D<float4>   inA    : register(t0);
RWTexture2D<float4> outTex : register(u0);
Texture2D<float4>   inB    : register(t3);
cbuffer Params : register(b0) { float4 params; };
cbuffer Mask   : register(b1) { float4 mask0; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int op = int(params.x + 0.5);
    float4 one = float4(1.0, 1.0, 1.0, 1.0);

    float4 a = inA.Load(int3(gid.xy, 0));
    uint bw, bh;
    inB.GetDimensions(bw, bh);
    float4 b = inB.Load(int3(int(min(gid.x, bw - 1)), int(min(gid.y, bh - 1)), 0));

    float4 r;
    if (op == 0)      r = a + b;
    else if (op == 1) r = a - b;
    else if (op == 2) r = a * b;
    else if (op == 3) r = one - (one - a) * (one - b);
    else if (op == 4) r = lerp(2.0 * a * b, one - 2.0 * (one - a) * (one - b), step(0.5, a));
    else if (op == 5) r = abs(a - b);
    else              r = lerp(min(a / max(b, one / 255.0), one), one, (float4)(b < (one * 0.5 / 255.0)));

    r = clamp(r, 0.0, 1.0);
    outTex[gid.xy] = lerp(a, r, mask0);
}
`

// channelMix
const OLD_CHANNEL_MIX_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex   [[texture(0)]],
    texture2d<float, access::write> outTex  [[texture(2)]],
    constant float4& rowR [[buffer(0)]],
    constant float4* rowsGB [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.read(gid);
    float3 c = px.rgb;
    float r = dot(c, rowR.xyz);
    float g = dot(c, rowsGB[0].xyz);
    float b = dot(c, rowsGB[1].xyz);
    outTex.write(float4(clamp(float3(r, g, b), 0.0, 1.0), px.a), gid);
}
`

const OLD_CHANNEL_MIX_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 rowR; };
cbuffer RowsGB : register(b1) { float4 rowsGB[2]; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float4 px = inTex.Load(int3(gid.xy, 0));
    float3 c = px.rgb;
    float r = dot(c, rowR.xyz);
    float g = dot(c, rowsGB[0].xyz);
    float b = dot(c, rowsGB[1].xyz);
    outTex[gid.xy] = float4(clamp(float3(r, g, b), 0.0, 1.0), px.a);
}
`

// channelShuffle
const OLD_CHANNEL_SHUFFLE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& sel [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.read(gid);
    float vals[6] = { px.r, px.g, px.b, px.a, 0.0, 1.0 };

    int sR = clamp(int(sel.x + 0.5), 0, 5);
    int sG = clamp(int(sel.y + 0.5), 0, 5);
    int sB = clamp(int(sel.z + 0.5), 0, 5);
    int sA = clamp(int(sel.w + 0.5), 0, 5);

    outTex.write(float4(vals[sR], vals[sG], vals[sB], vals[sA]), gid);
}
`

const OLD_CHANNEL_SHUFFLE_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 sel; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.Load(int3(gid.xy, 0));
    float vals[6] = { px.r, px.g, px.b, px.a, 0.0, 1.0 };

    int sR = clamp(int(sel.x + 0.5), 0, 5);
    int sG = clamp(int(sel.y + 0.5), 0, 5);
    int sB = clamp(int(sel.z + 0.5), 0, 5);
    int sA = clamp(int(sel.w + 0.5), 0, 5);

    outTex[gid.xy] = float4(vals[sR], vals[sG], vals[sB], vals[sA]);
}
`

// colorBalance
const OLD_COLOR_BALANCE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

float3 unpackRGB(float packed) {
    int ip = int(packed);
    float r = float((ip >> 16) & 0xFF) / 255.0 * 2.0 - 1.0;
    float g = float((ip >> 8) & 0xFF) / 255.0 * 2.0 - 1.0;
    float b = float(ip & 0xFF) / 255.0 * 2.0 - 1.0;
    return float3(r, g, b);
}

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

    float3 shadow = unpackRGB(params.x);
    float3 midtone = unpackRGB(params.y);
    float3 highlight = unpackRGB(params.z);
    float preserveLum = params.w;

    float4 color = inTex.read(gid);
    float L = dot(color.rgb, float3(0.2126, 0.7152, 0.0722));

    float shadows = saturate(1.0 - L * 2.0);
    float highlights = saturate(L * 2.0 - 1.0);
    float midtones = 1.0 - shadows - highlights;

    float3 adjust = shadow * shadows + midtone * midtones + highlight * highlights;
    float3 result = saturate(color.rgb + adjust);

    if (preserveLum > 0.5) {
        float newL = dot(result, float3(0.2126, 0.7152, 0.0722));
        if (newL > 0.001) {
            result *= L / newL;
            result = saturate(result);
        }
    }

    outTex.write(float4(result, color.a), gid);
}
`

const OLD_COLOR_BALANCE_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };

float3 unpackRGB(float packed) {
    int ip = int(packed);
    float r = float((ip >> 16) & 0xFF) / 255.0 * 2.0 - 1.0;
    float g = float((ip >> 8) & 0xFF) / 255.0 * 2.0 - 1.0;
    float b = float(ip & 0xFF) / 255.0 * 2.0 - 1.0;
    return float3(r, g, b);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float3 shadow = unpackRGB(params.x);
    float3 midtone = unpackRGB(params.y);
    float3 highlight = unpackRGB(params.z);
    float preserveLum = params.w;

    float4 color = inTex.Load(int3(gid.xy, 0));
    float L = dot(color.rgb, float3(0.2126, 0.7152, 0.0722));

    float shadows = saturate(1.0 - L * 2.0);
    float highlights = saturate(L * 2.0 - 1.0);
    float midtones = 1.0 - shadows - highlights;

    float3 adjust = shadow * shadows + midtone * midtones + highlight * highlights;
    float3 result = saturate(color.rgb + adjust);

    if (preserveLum > 0.5) {
        float newL = dot(result, float3(0.2126, 0.7152, 0.0722));
        if (newL > 0.001) {
            result *= L / newL;
            result = saturate(result);
        }
    }
    outTex[gid.xy] = float4(result, color.a);
}
`

// colorKey
const OLD_COLOR_KEY_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    constant float4* keyU   [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float tolerance = params.x;
    float softness  = params.y;
    int   metric    = int(params.z + 0.5);
    float despill   = params.w;
    float3 key      = keyU[0].xyz;
    float  invert   = keyU[0].w;
    int    outMode  = int(keyU[1].x + 0.5);

    float4 px = inTex.read(gid);
    // Stored RGB is PREMULTIPLIED (the pipeline's image convention), but both
    // the key distance and the despill unmix are defined on straight color.
    // No-op at alpha 1; the write below re-premultiplies.
    float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0);

    float d;
    if (metric == 1) {
        float3 ad = abs(c - key);
        d = max(max(ad.r, ad.g), ad.b);
    } else if (metric == 2) {
        float cy = luma(c);
        float ky = luma(key);
        d = length(float2(c.r - cy, c.b - cy) - float2(key.r - ky, key.b - ky));
    } else {
        d = length(c - key) * ${INV_SQRT3};
    }

    float a = clamp((d - tolerance) / max(softness, 1e-5), 0.0, 1.0);
    if (invert > 0.5) a = 1.0 - a;

    // Despill: the fringe is key composited over the subject, so recovering the
    // subject is (c - (1-a)*key) / a. Blend by the despill amount. Skipped under
    // invert, where the kept region IS the key color and the unmix is meaningless.
    float3 rgb = c;
    if (despill > 0.0 && invert < 0.5 && a > 0.0039) {
        float3 unmixed = clamp((c - (1.0 - a) * key) / a, 0.0, 1.0);
        rgb = mix(c, unmixed, despill);
    }

    a *= px.a;
    if (outMode == 1) {
        outTex.write(float4(a, a, a, 1.0), gid);
    } else {
        outTex.write(float4(rgb * a, a), gid);
    }
}
`

const OLD_COLOR_KEY_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
cbuffer KeyU   : register(b1) { float4 keyU[2]; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float tolerance = params.x;
    float softness  = params.y;
    int   metric    = int(params.z + 0.5);
    float despill   = params.w;
    float3 key      = keyU[0].xyz;
    float  invert   = keyU[0].w;
    int    outMode  = int(keyU[1].x + 0.5);

    float4 px = inTex.Load(int3(gid.xy, 0));
    // Stored RGB is PREMULTIPLIED; key distance and despill want straight color.
    float3 c = px.a > 0.0 ? clamp(px.rgb / px.a, 0.0, 1.0) : float3(0.0, 0.0, 0.0);

    float d;
    if (metric == 1) {
        float3 ad = abs(c - key);
        d = max(max(ad.r, ad.g), ad.b);
    } else if (metric == 2) {
        float cy = luma(c);
        float ky = luma(key);
        d = length(float2(c.r - cy, c.b - cy) - float2(key.r - ky, key.b - ky));
    } else {
        d = length(c - key) * ${INV_SQRT3};
    }

    float a = clamp((d - tolerance) / max(softness, 1e-5), 0.0, 1.0);
    if (invert > 0.5) a = 1.0 - a;

    float3 rgb = c;
    if (despill > 0.0 && invert < 0.5 && a > 0.0039) {
        float3 unmixed = clamp((c - (1.0 - a) * key) / a, 0.0, 1.0);
        rgb = lerp(c, unmixed, despill);
    }

    a *= px.a;
    if (outMode == 1) {
        outTex[gid.xy] = float4(a, a, a, 1.0);
    } else {
        outTex[gid.xy] = float4(rgb * a, a);
    }
}
`

// colorSpaceCompose
const OLD_COLOR_SPACE_COMPOSE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static inline float hue2rgb(float p, float q, float t) {
    t = fract(t + 1.0);
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5)     return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}

static inline float3 hslToRgb(float h, float s, float l) {
    if (s < 1e-6) return float3(l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return float3(
        hue2rgb(p, q, h + 1.0/3.0),
        hue2rgb(p, q, h),
        hue2rgb(p, q, h - 1.0/3.0)
    );
}

static inline float3 hsvToRgb(float h, float s, float v) {
    int i = int(floor(h * 6.0));
    float f = h * 6.0 - float(i);
    float p = v * (1.0 - s);
    float q = v * (1.0 - f * s);
    float t = v * (1.0 - (1.0 - f) * s);
    int idx = ((i % 6) + 6) % 6;  // safe modulo for negative i
    if (idx == 0) return float3(v, t, p);
    if (idx == 1) return float3(q, v, p);
    if (idx == 2) return float3(p, v, t);
    if (idx == 3) return float3(p, q, v);
    if (idx == 4) return float3(t, p, v);
    return float3(v, p, q);
}

static inline float delinearize(float c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

static inline float3 labToRgb(float L, float a, float bChan) {
    float Lscaled = L * 100.0;
    float aScaled = a * 255.0 - 128.0;
    float bScaled = bChan * 255.0 - 128.0;

    float fy = (Lscaled + 16.0) / 116.0;
    float fx = aScaled / 500.0 + fy;
    float fz = fy - bScaled / 200.0;

    float invFx = fx > 0.206897 ? fx*fx*fx : (fx - 16.0/116.0) / 7.787;
    float invFy = fy > 0.206897 ? fy*fy*fy : (fy - 16.0/116.0) / 7.787;
    float invFz = fz > 0.206897 ? fz*fz*fz : (fz - 16.0/116.0) / 7.787;

    float x = 0.95047 * invFx;
    float y = 1.0     * invFy;
    float z = 1.08883 * invFz;

    float rl =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    float gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
    float bl =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}

static inline float3 oklchToRgb(float L, float C, float H) {
    float Cscaled = C * 0.4;
    float angle = H * 2.0 * 3.14159265359;
    float a = Cscaled * cos(angle);
    float b = Cscaled * sin(angle);

    float l3 = L + 0.3963377774 * a + 0.2158037573 * b;
    float m3 = L - 0.1055613458 * a - 0.0638541728 * b;
    float s3 = L - 0.0894841775 * a - 1.2914855480 * b;

    float l_ = l3*l3*l3, m_ = m3*m3*m3, s_ = s3*s3*s3;

    float rl =  4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_;
    float gl = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_;
    float bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_;

    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}

kernel void shaderMain(
    texture2d<float, access::read>  inC1   [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read>  inC2   [[texture(3)]],
    texture2d<float, access::read>  inC3   [[texture(4)]],
    texture2d<float, access::read>  inA    [[texture(5)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    // Channel inputs are grayscale; read .r from each.
    float v1 = inC1.read(gid).r;
    float v2 = inC2.read(gid).r;
    float v3 = inC3.read(gid).r;
    float alpha = inA.read(gid).r;

    int cs = int(params.x + 0.5);
    float3 rgb;
    if (cs == 0)      rgb = hslToRgb(v1, v2, v3);
    else if (cs == 1) rgb = hsvToRgb(v1, v2, v3);
    else if (cs == 2) rgb = labToRgb(v1, v2, v3);
    else              rgb = oklchToRgb(v1, v2, v3);

    outTex.write(float4(clamp(rgb, 0.0, 1.0), alpha), gid);
}
`

const OLD_COLOR_SPACE_COMPOSE_SHADER_HLSL = `\
Texture2D<float4>   inC1   : register(t0);
RWTexture2D<float4> outTex : register(u0);
Texture2D<float4>   inC2   : register(t3);
Texture2D<float4>   inC3   : register(t4);
Texture2D<float4>   inA    : register(t5);
cbuffer Params : register(b0) { float4 params; };

float hue2rgb(float p, float q, float t) {
    t = frac(t + 1.0);
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5)     return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}
float3 hslToRgb(float h, float s, float l) {
    if (s < 1e-6) return float3(l, l, l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return float3(hue2rgb(p, q, h + 1.0/3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0/3.0));
}
float3 hsvToRgb(float h, float s, float v) {
    int i = int(floor(h * 6.0));
    float f = h * 6.0 - float(i);
    float p = v * (1.0 - s);
    float q = v * (1.0 - f * s);
    float t = v * (1.0 - (1.0 - f) * s);
    int idx = ((i % 6) + 6) % 6;
    if (idx == 0) return float3(v, t, p);
    if (idx == 1) return float3(q, v, p);
    if (idx == 2) return float3(p, v, t);
    if (idx == 3) return float3(p, q, v);
    if (idx == 4) return float3(t, p, v);
    return float3(v, p, q);
}
float delinearize(float c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}
float3 labToRgb(float L, float a, float bChan) {
    float Lscaled = L * 100.0;
    float aScaled = a * 255.0 - 128.0;
    float bScaled = bChan * 255.0 - 128.0;
    float fy = (Lscaled + 16.0) / 116.0;
    float fx = aScaled / 500.0 + fy;
    float fz = fy - bScaled / 200.0;
    float invFx = fx > 0.206897 ? fx*fx*fx : (fx - 16.0/116.0) / 7.787;
    float invFy = fy > 0.206897 ? fy*fy*fy : (fy - 16.0/116.0) / 7.787;
    float invFz = fz > 0.206897 ? fz*fz*fz : (fz - 16.0/116.0) / 7.787;
    float x = 0.95047 * invFx;
    float y = 1.0     * invFy;
    float z = 1.08883 * invFz;
    float rl =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    float gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
    float bl =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}
float3 oklchToRgb(float L, float C, float H) {
    float Cscaled = C * 0.4;
    float angle = H * 2.0 * 3.14159265359;
    float a = Cscaled * cos(angle);
    float b = Cscaled * sin(angle);
    float l3 = L + 0.3963377774 * a + 0.2158037573 * b;
    float m3 = L - 0.1055613458 * a - 0.0638541728 * b;
    float s3 = L - 0.0894841775 * a - 1.2914855480 * b;
    float l_ = l3*l3*l3, m_ = m3*m3*m3, s_ = s3*s3*s3;
    float rl =  4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_;
    float gl = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_;
    float bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_;
    return float3(delinearize(rl), delinearize(gl), delinearize(bl));
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float v1 = inC1.Load(int3(gid.xy, 0)).r;
    float v2 = inC2.Load(int3(gid.xy, 0)).r;
    float v3 = inC3.Load(int3(gid.xy, 0)).r;
    float alpha = inA.Load(int3(gid.xy, 0)).r;

    int cs = int(params.x + 0.5);
    float3 rgb;
    if (cs == 0)      rgb = hslToRgb(v1, v2, v3);
    else if (cs == 1) rgb = hsvToRgb(v1, v2, v3);
    else if (cs == 2) rgb = labToRgb(v1, v2, v3);
    else              rgb = oklchToRgb(v1, v2, v3);

    outTex[gid.xy] = float4(clamp(rgb, 0.0, 1.0), alpha);
}
`

// colorSpaceDecompose
const OLD_COLOR_SPACE_DECOMPOSE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static inline float3 rgbToHsl(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float l = (mx + mn) * 0.5;
    if (abs(mx - mn) < 1e-6) return float3(0.0, 0.0, l);
    float d = mx - mn;
    float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, l);
}

static inline float3 rgbToHsv(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float v = mx;
    if (mx < 1e-6) return float3(0.0, 0.0, v);
    float d = mx - mn;
    float s = d / mx;
    if (d < 1e-6) return float3(0.0, 0.0, v);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, v);
}

static inline float linearize(float c) {
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}

static inline float fLab(float t) {
    return t > 0.008856 ? pow(t, 1.0 / 3.0) : 7.787 * t + 16.0 / 116.0;
}

static inline float3 rgbToLab(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);

    float x = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl;
    float y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    float z = 0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl;

    x /= 0.95047;
    z /= 1.08883;

    float fx = fLab(x), fy = fLab(y), fz = fLab(z);
    float L = (116.0 * fy - 16.0) / 100.0;
    float a = ((500.0 * (fx - fy)) + 128.0) / 255.0;
    float bChan = ((200.0 * (fy - fz)) + 128.0) / 255.0;
    return float3(L, a, bChan);
}

static inline float3 rgbToOklch(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);

    float l_ = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
    float m_ = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
    float s_ = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;

    // cbrt — sign-preserving via abs() + sign().
    float l3 = sign(l_) * pow(abs(l_), 1.0 / 3.0);
    float m3 = sign(m_) * pow(abs(m_), 1.0 / 3.0);
    float s3 = sign(s_) * pow(abs(s_), 1.0 / 3.0);

    float L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
    float a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
    float bChan = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;

    float C = sqrt(a * a + bChan * bChan);
    float h = fract(atan2(bChan, a) / (2.0 * 3.14159265359) + 1.0);
    return float3(L, min(C / 0.4, 1.0), h);
}

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.read(gid);
    int colorSpace = int(params.x + 0.5);
    int channel    = int(params.y + 0.5);

    float v;
    if (channel == 3) {
        v = px.a;
    } else {
        float3 conv;
        if (colorSpace == 0)      conv = rgbToHsl(px.rgb);
        else if (colorSpace == 1) conv = rgbToHsv(px.rgb);
        else if (colorSpace == 2) conv = rgbToLab(px.rgb);
        else                       conv = rgbToOklch(px.rgb);
        v = (channel == 0) ? conv.x : (channel == 1) ? conv.y : conv.z;
    }

    outTex.write(float4(v, v, v, 1.0), gid);
}
`

const OLD_COLOR_SPACE_DECOMPOSE_SHADER_HLSL = `\
Texture2D<float4> inTex : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };

static float linearize(float c) {
    return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}

static float3 rgbToHsl(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float l = (mx + mn) * 0.5;
    if (abs(mx - mn) < 1e-6) return float3(0.0, 0.0, l);
    float d = mx - mn;
    float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, l);
}

static float3 rgbToHsv(float3 c) {
    float mx = max(max(c.r, c.g), c.b);
    float mn = min(min(c.r, c.g), c.b);
    float v = mx;
    if (mx < 1e-6) return float3(0.0, 0.0, v);
    float d = mx - mn;
    float s = d / mx;
    if (d < 1e-6) return float3(0.0, 0.0, v);
    float h;
    if (mx == c.r)      h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) / 6.0;
    else if (mx == c.g) h = ((c.b - c.r) / d + 2.0) / 6.0;
    else                h = ((c.r - c.g) / d + 4.0) / 6.0;
    return float3(h, s, v);
}

static float fLab(float t) {
    return t > 0.008856 ? pow(t, 1.0 / 3.0) : 7.787 * t + 16.0 / 116.0;
}

static float3 rgbToLab(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);
    float x = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl;
    float y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    float z = 0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl;
    x /= 0.95047;
    z /= 1.08883;
    float fx = fLab(x), fy = fLab(y), fz = fLab(z);
    float L = (116.0 * fy - 16.0) / 100.0;
    float a = ((500.0 * (fx - fy)) + 128.0) / 255.0;
    float bChan = ((200.0 * (fy - fz)) + 128.0) / 255.0;
    return float3(L, a, bChan);
}

static float3 rgbToOklch(float3 c) {
    float rl = linearize(c.r);
    float gl = linearize(c.g);
    float bl = linearize(c.b);
    float l_ = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
    float m_ = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
    float s_ = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;
    float l3 = sign(l_) * pow(abs(l_), 1.0 / 3.0);
    float m3 = sign(m_) * pow(abs(m_), 1.0 / 3.0);
    float s3 = sign(s_) * pow(abs(s_), 1.0 / 3.0);
    float L = 0.2104542553 * l3 + 0.7936177850 * m3 - 0.0040720468 * s3;
    float a = 1.9779984951 * l3 - 2.4285922050 * m3 + 0.4505937099 * s3;
    float bChan = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.8086757660 * s3;
    float C = sqrt(a * a + bChan * bChan);
    float h = frac(atan2(bChan, a) / (2.0 * 3.14159265359) + 1.0);
    return float3(L, min(C / 0.4, 1.0), h);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.Load(int3(gid.xy, 0));
    int colorSpace = int(params.x + 0.5);
    int channel    = int(params.y + 0.5);

    float v;
    if (channel == 3) {
        v = px.a;
    } else {
        float3 conv;
        if (colorSpace == 0)      conv = rgbToHsl(px.rgb);
        else if (colorSpace == 1) conv = rgbToHsv(px.rgb);
        else if (colorSpace == 2) conv = rgbToLab(px.rgb);
        else                       conv = rgbToOklch(px.rgb);
        v = (channel == 0) ? conv.x : (channel == 1) ? conv.y : conv.z;
    }

    outTex[gid.xy] = float4(v, v, v, 1.0);
}
`

const OLD_CURVATURE_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);

    float intensity = params.x;
    // mode: 0=both, 1=convex, 2=concave
    int mode = int(params.y);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Sample cross neighborhood for Laplacian
    float c = luma(inTexSampled.sample(linearSampler, uv).rgb);
    float t = luma(inTexSampled.sample(linearSampler, uv + float2(0, -texel.y)).rgb);
    float b = luma(inTexSampled.sample(linearSampler, uv + float2(0,  texel.y)).rgb);
    float l = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x, 0)).rgb);
    float r = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x, 0)).rgb);

    // Also sample diagonals for better quality
    float tl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x, -texel.y)).rgb);
    float tr = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x, -texel.y)).rgb);
    float bl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x,  texel.y)).rgb);
    float br = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x,  texel.y)).rgb);

    // Extended Laplacian (weighted 3x3)
    // Weights: corners=1, edges=2, center=-12 (sum=0)
    float laplacian = (tl + 2.0*t + tr + 2.0*l - 12.0*c + 2.0*r + bl + 2.0*b + br);

    // Apply intensity
    laplacian *= intensity;

    float result = 0.0;
    if (mode == 0) {
        // Both: map [-1,1] to [0,1] centered at 0.5
        // Negate so convex (peaks) > 0.5, concave (valleys) < 0.5
        result = -laplacian * 0.5 + 0.5;
    } else if (mode == 1) {
        // Convex only: peaks/ridges (negative Laplacian = brighter than neighbors)
        result = max(0.0, -laplacian);
    } else {
        // Concave only: valleys/crevices (positive Laplacian = darker than neighbors)
        result = max(0.0, laplacian);
    }

    result = saturate(result);
    outTex.write(float4(float3(result), 1.0), gid);
}
`

const OLD_CURVATURE_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    float intensity = params.x;
    int mode = int(params.y);

    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float c  = luma(inTexSampled.SampleLevel(samp, uv, 0).rgb);
    float t  = luma(inTexSampled.SampleLevel(samp, uv + float2(0.0, -texel.y), 0).rgb);
    float b  = luma(inTexSampled.SampleLevel(samp, uv + float2(0.0,  texel.y), 0).rgb);
    float l  = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x, 0.0), 0).rgb);
    float r  = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x, 0.0), 0).rgb);
    float tl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x, -texel.y), 0).rgb);
    float tr = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x, -texel.y), 0).rgb);
    float bl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x,  texel.y), 0).rgb);
    float br = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x,  texel.y), 0).rgb);

    float laplacian = (tl + 2.0*t + tr + 2.0*l - 12.0*c + 2.0*r + bl + 2.0*b + br);
    laplacian *= intensity;

    float result = 0.0;
    if (mode == 0) {
        result = -laplacian * 0.5 + 0.5;
    } else if (mode == 1) {
        result = max(0.0, -laplacian);
    } else {
        result = max(0.0, laplacian);
    }

    result = saturate(result);
    outTex[gid.xy] = float4(result, result, result, 1.0);
}
`

const OLD_CURVES_LUT_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read> lutTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x);
    float4 color = inTex.read(gid);

    uint ir = uint(clamp(color.r * 255.0, 0.0, 255.0));
    uint ig = uint(clamp(color.g * 255.0, 0.0, 255.0));
    uint ib = uint(clamp(color.b * 255.0, 0.0, 255.0));
    if (mode == 0 || mode == 1) color.r = lutTex.read(uint2(ir, 0)).r;
    if (mode == 0 || mode == 2) color.g = lutTex.read(uint2(ig, 0)).r;
    if (mode == 0 || mode == 3) color.b = lutTex.read(uint2(ib, 0)).r;

    outTex.write(color, gid);
}
`

const OLD_CURVES_LUT_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
Texture2D<float4>   lutTex : register(t3);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int mode = int(params.x);
    float4 color = inTex.Load(int3(gid.xy, 0));

    uint ir = (uint)clamp(color.r * 255.0, 0.0, 255.0);
    uint ig = (uint)clamp(color.g * 255.0, 0.0, 255.0);
    uint ib = (uint)clamp(color.b * 255.0, 0.0, 255.0);
    if (mode == 0 || mode == 1) color.r = lutTex.Load(int3(ir, 0, 0)).r;
    if (mode == 0 || mode == 2) color.g = lutTex.Load(int3(ig, 0, 0)).r;
    if (mode == 0 || mode == 3) color.b = lutTex.Load(int3(ib, 0, 0)).r;

    outTex[gid.xy] = color;
}
`

// directionalWarp
const OLD_DIRECTIONAL_WARP_SHADER = `\
#include <metal_stdlib>
using namespace metal;

constant float DEG_TO_RAD = 3.14159265358979 / 180.0;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> intensityTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));

    float angleRad = params.x * DEG_TO_RAD;
    float maxIntensity = params.y;

    float2 dir = float2(cos(angleRad), sin(angleRad));
    float intensityValue = intensityTex.sample(samp, uv).r;
    float2 displacement = dir * intensityValue * maxIntensity * texel;

    float4 c = inTexSampled.sample(samp, uv + displacement);
    outTex.write(c, gid);
}
`

const OLD_DIRECTIONAL_WARP_SHADER_HLSL = `\
static const float DEG_TO_RAD = 3.14159265358979 / 180.0;
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
Texture2D<float4>   intensityTex : register(t3);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));

    float angleRad = params.x * DEG_TO_RAD;
    float maxIntensity = params.y;

    float2 dir = float2(cos(angleRad), sin(angleRad));
    float intensityValue = intensityTex.SampleLevel(samp, uv, 0).r;
    float2 displacement = dir * intensityValue * maxIntensity * texel;

    outTex[gid.xy] = inTexSampled.SampleLevel(samp, uv + displacement, 0);
}
`

// edgeDetect
const OLD_EDGE_DETECT_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);

    // params.x = method (0=sobel, 1=prewitt, 2=laplacian)
    // params.y = threshold
    // params.z = overlay (0=no, 1=yes)
    int method = int(params.x);
    float threshold = params.y;
    float overlay = params.z;

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Sample 3x3 neighborhood luminance
    float tl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x, -texel.y)).rgb);
    float t  = luma(inTexSampled.sample(linearSampler, uv + float2(       0, -texel.y)).rgb);
    float tr = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x, -texel.y)).rgb);
    float l  = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x,        0)).rgb);
    float c  = luma(inTexSampled.sample(linearSampler, uv).rgb);
    float r  = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x,        0)).rgb);
    float bl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x,  texel.y)).rgb);
    float b  = luma(inTexSampled.sample(linearSampler, uv + float2(       0,  texel.y)).rgb);
    float br = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x,  texel.y)).rgb);

    float edge = 0.0;

    if (method == 0) {
        // Sobel
        float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
        float gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else if (method == 1) {
        // Prewitt
        float gx = (tr + r + br) - (tl + l + bl);
        float gy = (bl + b + br) - (tl + t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else {
        // Laplacian
        edge = abs(t + b + l + r - 4.0 * c);
    }

    // Apply threshold
    edge = edge > threshold ? edge : 0.0;
    edge = saturate(edge);

    float4 color;
    if (overlay > 0.5) {
        float4 original = inTexSampled.sample(linearSampler, uv);
        color = float4(mix(original.rgb, float3(1.0), edge), original.a);
    } else {
        color = float4(float3(edge), 1.0);
    }

    outTex.write(color, gid);
}
`

const OLD_EDGE_DETECT_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    int method = int(params.x);
    float threshold = params.y;
    float overlay = params.z;

    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float tl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x, -texel.y), 0).rgb);
    float t  = luma(inTexSampled.SampleLevel(samp, uv + float2(     0.0, -texel.y), 0).rgb);
    float tr = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x, -texel.y), 0).rgb);
    float l  = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x,      0.0), 0).rgb);
    float c  = luma(inTexSampled.SampleLevel(samp, uv, 0).rgb);
    float r  = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x,      0.0), 0).rgb);
    float bl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x,  texel.y), 0).rgb);
    float b  = luma(inTexSampled.SampleLevel(samp, uv + float2(     0.0,  texel.y), 0).rgb);
    float br = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x,  texel.y), 0).rgb);

    float edge = 0.0;
    if (method == 0) {
        float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
        float gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else if (method == 1) {
        float gx = (tr + r + br) - (tl + l + bl);
        float gy = (bl + b + br) - (tl + t + tr);
        edge = sqrt(gx * gx + gy * gy);
    } else {
        edge = abs(t + b + l + r - 4.0 * c);
    }

    edge = edge > threshold ? edge : 0.0;
    edge = saturate(edge);

    float4 color;
    if (overlay > 0.5) {
        float4 original = inTexSampled.SampleLevel(samp, uv, 0);
        color = float4(lerp(original.rgb, float3(1.0, 1.0, 1.0), edge), original.a);
    } else {
        color = float4(edge, edge, edge, 1.0);
    }
    outTex[gid.xy] = color;
}
`

// floodFill
const OLD_FF_COLORISE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static inline uint mulberry32_next(thread uint& s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

static inline uint decodeLabel(float4 px) {
    uint r = uint(px.r * 255.0 + 0.5);
    uint g = uint(px.g * 255.0 + 0.5);
    uint b = uint(px.b * 255.0 + 0.5);
    uint a = uint(px.a * 255.0 + 0.5);
    return r | (g << 8) | (b << 16) | (a << 24);
}

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    uint label = decodeLabel(inTex.read(gid));
    if (label == 0u) {
        outTex.write(float4(0.0, 0.0, 0.0, 0.0), gid);
        return;
    }

    uint seed = uint(params.x + 0.5);
    uint canonical = label - 1u;
    uint state = (seed * 0xF3A1u) ^ (canonical * 0x9E3779B1u);
    mulberry32_next(state);
    uint r = mulberry32_next(state) & 0xFFu;
    uint g = mulberry32_next(state) & 0xFFu;
    uint b = mulberry32_next(state) & 0xFFu;
    outTex.write(float4(
        float(r) / 255.0,
        float(g) / 255.0,
        float(b) / 255.0,
        1.0
    ), gid);
}
`

const OLD_FF_COLORISE_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };

uint mulberry32_next(inout uint s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

uint decodeLabel(float4 px) {
    uint r = uint(px.r * 255.0 + 0.5);
    uint g = uint(px.g * 255.0 + 0.5);
    uint b = uint(px.b * 255.0 + 0.5);
    uint a = uint(px.a * 255.0 + 0.5);
    return r | (g << 8) | (b << 16) | (a << 24);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    uint label = decodeLabel(inTex.Load(int3(gid.xy, 0)));
    if (label == 0u) {
        outTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
        return;
    }

    uint seed = uint(params.x + 0.5);
    uint canonical = label - 1u;
    uint state = (seed * 0xF3A1u) ^ (canonical * 0x9E3779B1u);
    mulberry32_next(state);
    uint r = mulberry32_next(state) & 0xFFu;
    uint g = mulberry32_next(state) & 0xFFu;
    uint b = mulberry32_next(state) & 0xFFu;
    outTex[gid.xy] = float4(float(r) / 255.0, float(g) / 255.0, float(b) / 255.0, 1.0);
}
`

// floodFillToRandomColor
const OLD_FF_RANDOM_COLOR_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static inline uint mulberry32_next(thread uint& s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

static inline float hue2rgb(float p, float q, float t) {
    t = fract(t + 1.0);
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5)     return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}

static inline float3 hslToRgb(float h, float s, float l) {
    if (s < 1e-6) return float3(l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return float3(
        hue2rgb(p, q, h + 1.0/3.0),
        hue2rgb(p, q, h),
        hue2rgb(p, q, h - 1.0/3.0)
    );
}

kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& bias   [[buffer(0)]],
    constant float4* ranges [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float4 pixel = inTex.read(gid);
    if (pixel.a < (0.5 / 255.0)) {
        outTex.write(float4(0.0), gid);
        return;
    }

    uint r = uint(pixel.r * 255.0 + 0.5);
    uint g = uint(pixel.g * 255.0 + 0.5);
    uint b = uint(pixel.b * 255.0 + 0.5);
    uint key = (r << 16) | (g << 8) | b;
    uint seed = uint(bias.w + 0.5);

    uint state = (seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
    mulberry32_next(state);

    float u1 = float(mulberry32_next(state)) / 4294967296.0;
    float u2 = float(mulberry32_next(state)) / 4294967296.0;
    float u3 = float(mulberry32_next(state)) / 4294967296.0;

    float hueRange   = ranges[0].x;
    float satRange   = ranges[0].y;
    float lightRange = ranges[0].z;

    // Hue wraps modulo 1; saturation / lightness clamp to [0,1].
    float hh = fract(bias.x - hueRange * 0.5 + u1 * hueRange + 1.0);
    float ss = clamp(bias.y - satRange   * 0.5 + u2 * satRange,   0.0, 1.0);
    float ll = clamp(bias.z - lightRange * 0.5 + u3 * lightRange, 0.0, 1.0);

    float3 rgb = hslToRgb(hh, ss, ll);
    outTex.write(float4(rgb, 1.0), gid);
}
`

const OLD_FF_RANDOM_COLOR_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 bias; };
cbuffer Ranges : register(b1) { float4 ranges0; };

uint mulberry32_next(inout uint s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

float hue2rgb(float p, float q, float t) {
    t = frac(t + 1.0);
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 0.5)     return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}

float3 hslToRgb(float h, float s, float l) {
    if (s < 1e-6) return float3(l, l, l);
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return float3(hue2rgb(p, q, h + 1.0/3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0/3.0));
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float4 pixel = inTex.Load(int3(gid.xy, 0));
    if (pixel.a < (0.5 / 255.0)) {
        outTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
        return;
    }

    uint r = uint(pixel.r * 255.0 + 0.5);
    uint g = uint(pixel.g * 255.0 + 0.5);
    uint b = uint(pixel.b * 255.0 + 0.5);
    uint key = (r << 16) | (g << 8) | b;
    uint seed = uint(bias.w + 0.5);

    uint state = (seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
    mulberry32_next(state);

    float u1 = float(mulberry32_next(state)) / 4294967296.0;
    float u2 = float(mulberry32_next(state)) / 4294967296.0;
    float u3 = float(mulberry32_next(state)) / 4294967296.0;

    float hueRange   = ranges0.x;
    float satRange   = ranges0.y;
    float lightRange = ranges0.z;

    float hh = frac(bias.x - hueRange * 0.5 + u1 * hueRange + 1.0);
    float ss = clamp(bias.y - satRange   * 0.5 + u2 * satRange,   0.0, 1.0);
    float ll = clamp(bias.z - lightRange * 0.5 + u3 * lightRange, 0.0, 1.0);

    float3 rgb = hslToRgb(hh, ss, ll);
    outTex[gid.xy] = float4(rgb, 1.0);
}
`

// Inputs beyond the harness defaults

const W = PARITY_W
const H = PARITY_H

/** autoLevels reads its 2x1 stats texture at (0,0) = mins and (1,0) = maxs;
 *  the harness makes every extra input W x H, so plant them in row 0. */
function reductionInput(mins: [number, number, number], maxs: [number, number, number]): Uint8Array {
    const d = stripeInput()
    d.set([mins[0], mins[1], mins[2], 255], 0)
    d.set([maxs[0], maxs[1], maxs[2], 255], 4)
    return d
}

/** curves indexes its LUT by the 0..255 channel value along x. The extra
 *  input is only W wide, so keep every channel below W to stay in-bounds. */
function lowRangeInput(): Uint8Array {
    const d = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            d[i] = x
            d[i + 1] = y
            d[i + 2] = (x + y) & 31
            d[i + 3] = x === 0 ? 0 : Math.round(((x + y) / (W + H - 2)) * 255)
        }
    }
    return d
}

/** A LUT whose row 0 is a non-monotone ramp (so the remap is visible). */
function lutInput(): Uint8Array {
    const d = stripeInput()
    for (let x = 0; x < W; x++) {
        const i = x * 4
        d[i] = (255 - x * 8) & 255
        d[i + 1] = (x * 8) & 255
        d[i + 2] = 128
        d[i + 3] = 255
    }
    return d
}

/** floodFill* key tables: eight RGB keys, a FloodFill-style label image whose
 *  pixels carry one of them (column 0 transparent = BG, bottom rows carry a
 *  key that is NOT in the table = no match). */
const KEYS: [number, number, number][] = [
    [30, 225, 0], [60, 195, 50], [90, 165, 100], [120, 135, 150],
    [150, 105, 200], [180, 75, 250], [210, 45, 44], [240, 15, 94],
]

function keyedLabelInput(): Uint8Array {
    const d = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            const k = y >= H - 4 ? [1, 2, 3] : KEYS[((x >> 2) + (y >> 2)) % KEYS.length]
            d[i] = k[0]
            d[i + 1] = k[1]
            d[i + 2] = k[2]
            d[i + 3] = x === 0 ? 0 : 255
        }
    }
    return d
}

/** colorBalance packs a -1..1 RGB triple into one float as 0xRRGGBB. */
function packBalance(r: number, g: number, b: number): number {
    const q = (v: number) => Math.round(((v + 1) / 2) * 255)
    return (q(r) << 16) | (q(g) << 8) | q(b)
}

// Cases: one row per (kernel, params) the parity harness runs.

interface Row {
    label: string
    kernel: FilterKernel
    oldMSL: string
    oldHLSL: string
    params: [number, number, number, number]
    uniforms?: number[]
    extraInputs?: () => Uint8Array[]
    input?: () => Uint8Array
    outputFormat?: number
}

const ROWS: Row[] = [
    // alphaMerge: mode 0 luma / 1 red / 2 alpha of the t3 input
    ...[0, 1, 2].map((mode): Row => ({
        label: `alphaMerge mode=${mode}`, kernel: ALPHA_MERGE_KERNEL,
        oldMSL: OLD_ALPHA_MERGE_SHADER, oldHLSL: OLD_ALPHA_MERGE_SHADER_HLSL,
        params: [mode, 0, 0, 0], extraInputs: () => [stripeInput()],
    })),
    // ambientOcclusion: radius, intensity, samples (dynamic loop trip counts)
    { label: "ambientOcclusion r=4 i=1 n=8", kernel: AO_KERNEL, oldMSL: OLD_AO_SHADER, oldHLSL: OLD_AO_SHADER_HLSL, params: [4, 1, 8, 0] },
    { label: "ambientOcclusion r=2 i=0.7 n=4", kernel: AO_KERNEL, oldMSL: OLD_AO_SHADER, oldHLSL: OLD_AO_SHADER_HLSL, params: [2, 0.7, 4, 0] },
    // autoLevels remap: luminance mode, per-channel mode, flat-input branch
    { label: "autoLevels luminance", kernel: REMAP_KERNEL, oldMSL: OLD_REMAP_SHADER, oldHLSL: OLD_REMAP_SHADER_HLSL, params: [0, 0, 0, 0], extraInputs: () => [reductionInput([20, 30, 40], [230, 200, 210])] },
    { label: "autoLevels perChannel", kernel: REMAP_KERNEL, oldMSL: OLD_REMAP_SHADER, oldHLSL: OLD_REMAP_SHADER_HLSL, params: [1, 0, 0, 0], extraInputs: () => [reductionInput([20, 30, 40], [230, 200, 210])] },
    { label: "autoLevels luminance flat input", kernel: REMAP_KERNEL, oldMSL: OLD_REMAP_SHADER, oldHLSL: OLD_REMAP_SHADER_HLSL, params: [0, 0, 0, 0], extraInputs: () => [reductionInput([100, 100, 100], [100, 100, 100])] },
    // channelMath: every op, rgb mask; divide again with the rgba mask
    ...["add", "subtract", "multiply", "screen", "overlay", "difference", "divide"].map((op, i): Row => ({
        label: `channelMath ${op} rgb`, kernel: CHANNEL_MATH_KERNEL,
        oldMSL: OLD_CHANNEL_MATH_SHADER, oldHLSL: OLD_CHANNEL_MATH_SHADER_HLSL,
        params: [i, 0, 0, 0], uniforms: [1, 1, 1, 0], extraInputs: () => [stripeInput()],
    })),
    { label: "channelMath divide rgba", kernel: CHANNEL_MATH_KERNEL, oldMSL: OLD_CHANNEL_MATH_SHADER, oldHLSL: OLD_CHANNEL_MATH_SHADER_HLSL, params: [6, 0, 0, 0], uniforms: [1, 1, 1, 1], extraInputs: () => [stripeInput()] },
    // channelMix: R row in params, G / B rows in uniforms
    { label: "channelMix warm", kernel: CHANNEL_MIX_KERNEL, oldMSL: OLD_CHANNEL_MIX_SHADER, oldHLSL: OLD_CHANNEL_MIX_SHADER_HLSL, params: [0.5, 0.3, 0.2, 0], uniforms: [0.1, 0.8, 0.1, 0, 0.2, 0.2, 0.6, 0] },
    { label: "channelMix overdriven", kernel: CHANNEL_MIX_KERNEL, oldMSL: OLD_CHANNEL_MIX_SHADER, oldHLSL: OLD_CHANNEL_MIX_SHADER_HLSL, params: [1.2, -0.3, 0.1, 0], uniforms: [0, 1, 0, 0, 0, 0, 1, 0] },
    // channelShuffle: selectors incl. the constant 0 / 1 slots
    { label: "channelShuffle b,r,one,a", kernel: CHANNEL_SHUFFLE_KERNEL, oldMSL: OLD_CHANNEL_SHUFFLE_SHADER, oldHLSL: OLD_CHANNEL_SHUFFLE_SHADER_HLSL, params: [2, 0, 5, 3] },
    { label: "channelShuffle g,g,zero,a", kernel: CHANNEL_SHUFFLE_KERNEL, oldMSL: OLD_CHANNEL_SHUFFLE_SHADER, oldHLSL: OLD_CHANNEL_SHUFFLE_SHADER_HLSL, params: [1, 1, 4, 3] },
    // colorBalance: packed shadow / midtone / highlight, preserveLum off + on
    { label: "colorBalance", kernel: COLOR_BALANCE_KERNEL, oldMSL: OLD_COLOR_BALANCE_SHADER, oldHLSL: OLD_COLOR_BALANCE_SHADER_HLSL, params: [packBalance(0.3, -0.2, 0.1), packBalance(-0.1, 0.25, 0), packBalance(0.05, 0, -0.3), 0] },
    { label: "colorBalance preserveLum", kernel: COLOR_BALANCE_KERNEL, oldMSL: OLD_COLOR_BALANCE_SHADER, oldHLSL: OLD_COLOR_BALANCE_SHADER_HLSL, params: [packBalance(0.3, -0.2, 0.1), packBalance(-0.1, 0.25, 0), packBalance(0.05, 0, -0.3), 1] },
    // colorKey: three metrics, despill, invert, matte output
    { label: "colorKey rgb despill", kernel: COLOR_KEY_KERNEL, oldMSL: OLD_COLOR_KEY_SHADER, oldHLSL: OLD_COLOR_KEY_SHADER_HLSL, params: [0.2, 0.3, 0, 0.5], uniforms: [0.2, 0.8, 0.3, 0, 0, 0, 0, 0] },
    { label: "colorKey max", kernel: COLOR_KEY_KERNEL, oldMSL: OLD_COLOR_KEY_SHADER, oldHLSL: OLD_COLOR_KEY_SHADER_HLSL, params: [0.2, 0.3, 1, 0.5], uniforms: [0.2, 0.8, 0.3, 0, 0, 0, 0, 0] },
    { label: "colorKey chroma", kernel: COLOR_KEY_KERNEL, oldMSL: OLD_COLOR_KEY_SHADER, oldHLSL: OLD_COLOR_KEY_SHADER_HLSL, params: [0.1, 0.2, 2, 0], uniforms: [0.2, 0.8, 0.3, 0, 0, 0, 0, 0] },
    { label: "colorKey invert", kernel: COLOR_KEY_KERNEL, oldMSL: OLD_COLOR_KEY_SHADER, oldHLSL: OLD_COLOR_KEY_SHADER_HLSL, params: [0.2, 0.3, 0, 0.5], uniforms: [0.2, 0.8, 0.3, 1, 0, 0, 0, 0] },
    { label: "colorKey matte", kernel: COLOR_KEY_KERNEL, oldMSL: OLD_COLOR_KEY_SHADER, oldHLSL: OLD_COLOR_KEY_SHADER_HLSL, params: [0.2, 0.3, 0, 0.5], uniforms: [0.2, 0.8, 0.3, 0, 1, 0, 0, 0] },
    // colorSpaceCompose: hsl / hsv / lab / oklch from three extra channels
    ...["hsl", "hsv", "lab", "oklch"].map((cs, i): Row => ({
        label: `colorSpaceCompose ${cs}`, kernel: COLOR_SPACE_COMPOSE_KERNEL,
        oldMSL: OLD_COLOR_SPACE_COMPOSE_SHADER, oldHLSL: OLD_COLOR_SPACE_COMPOSE_SHADER_HLSL,
        params: [i, 0, 0, 0], extraInputs: () => [stripeInput(), stripeInput(W, H, 2), stripeInput(W, H, 5)],
    })),
    // colorSpaceDecompose: (space, channel) incl. the alpha channel short-cut
    ...([[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [2, 0], [2, 2], [3, 1], [3, 2], [0, 3]] as [number, number][]).map(([cs, ch]): Row => ({
        label: `colorSpaceDecompose space=${cs} channel=${ch}`, kernel: COLOR_SPACE_DECOMPOSE_KERNEL,
        oldMSL: OLD_COLOR_SPACE_DECOMPOSE_SHADER, oldHLSL: OLD_COLOR_SPACE_DECOMPOSE_SHADER_HLSL,
        params: [cs, ch, 0, 0],
    })),
    // curvature: both / convex / concave
    ...[0, 1, 2].map((mode): Row => ({
        label: `curvature mode=${mode}`, kernel: CURVATURE_KERNEL,
        oldMSL: OLD_CURVATURE_SHADER, oldHLSL: OLD_CURVATURE_SHADER_HLSL, params: [2, mode, 0, 0],
    })),
    // curves: LUT at t3, channel mode 0..3, MatchInput output like the node
    ...[0, 1, 2, 3].map((mode): Row => ({
        label: `curves mode=${mode}`, kernel: CURVES_LUT_KERNEL,
        oldMSL: OLD_CURVES_LUT_SHADER, oldHLSL: OLD_CURVES_LUT_SHADER_HLSL,
        params: [mode, 0, 0, 0], input: lowRangeInput, extraInputs: () => [lutInput()],
        outputFormat: ShaderOutputFormat.MatchInput,
    })),
    // directionalWarp: angle (deg) + max intensity, intensity map at t3
    { label: "directionalWarp 37deg x12", kernel: DIRECTIONAL_WARP_KERNEL, oldMSL: OLD_DIRECTIONAL_WARP_SHADER, oldHLSL: OLD_DIRECTIONAL_WARP_SHADER_HLSL, params: [37, 12, 0, 0], extraInputs: () => [stripeInput()] },
    { label: "directionalWarp 200deg x4", kernel: DIRECTIONAL_WARP_KERNEL, oldMSL: OLD_DIRECTIONAL_WARP_SHADER, oldHLSL: OLD_DIRECTIONAL_WARP_SHADER_HLSL, params: [200, 4, 0, 0], extraInputs: () => [stripeInput()] },
    // edgeDetect: sobel / prewitt / laplacian, threshold, overlay
    { label: "edgeDetect sobel", kernel: EDGE_DETECT_KERNEL, oldMSL: OLD_EDGE_DETECT_SHADER, oldHLSL: OLD_EDGE_DETECT_SHADER_HLSL, params: [0, 0.1, 0, 0] },
    { label: "edgeDetect prewitt overlay", kernel: EDGE_DETECT_KERNEL, oldMSL: OLD_EDGE_DETECT_SHADER, oldHLSL: OLD_EDGE_DETECT_SHADER_HLSL, params: [1, 0.1, 1, 0] },
    { label: "edgeDetect laplacian", kernel: EDGE_DETECT_KERNEL, oldMSL: OLD_EDGE_DETECT_SHADER, oldHLSL: OLD_EDGE_DETECT_SHADER_HLSL, params: [2, 0.05, 0, 0] },
    { label: "edgeDetect sobel overlay", kernel: EDGE_DETECT_KERNEL, oldMSL: OLD_EDGE_DETECT_SHADER, oldHLSL: OLD_EDGE_DETECT_SHADER_HLSL, params: [0, 0.1, 1, 0] },
    // floodFill colorise: label -> hashed colour, two seeds
    { label: "floodFill colorise seed=7", kernel: FF_COLORISE_KERNEL, oldMSL: OLD_FF_COLORISE_SHADER, oldHLSL: OLD_FF_COLORISE_SHADER_HLSL, params: [7, 0, 0, 0] },
    { label: "floodFill colorise seed=123", kernel: FF_COLORISE_KERNEL, oldMSL: OLD_FF_COLORISE_SHADER, oldHLSL: OLD_FF_COLORISE_SHADER_HLSL, params: [123, 0, 0, 0] },
    // floodFillToRandomColor: bias in params, ranges in uniforms
    { label: "floodFillToRandomColor seed=7", kernel: FF_RANDOM_COLOR_KERNEL, oldMSL: OLD_FF_RANDOM_COLOR_SHADER, oldHLSL: OLD_FF_RANDOM_COLOR_SHADER_HLSL, params: [0.3, 0.6, 0.5, 7], uniforms: [0.4, 0.3, 0.2, 0] },
    { label: "floodFillToRandomColor seed=99 keyed", kernel: FF_RANDOM_COLOR_KERNEL, oldMSL: OLD_FF_RANDOM_COLOR_SHADER, oldHLSL: OLD_FF_RANDOM_COLOR_SHADER_HLSL, params: [0.9, 0.2, 0.8, 99], uniforms: [1, 0.5, 0.5, 0], input: keyedLabelInput },
]

function toCases(dialect: "msl" | "hlsl"): KernelParityCase[] {
    return ROWS.map(r => ({
        label: r.label,
        oldSource: dialect === "msl" ? r.oldMSL : r.oldHLSL,
        newSource: dialect === "msl" ? r.kernel.msl : r.kernel.hlsl,
        params: r.params,
        uniforms: r.uniforms,
        extraInputs: r.extraInputs?.(),
        input: r.input?.(),
        outputFormat: r.outputFormat,
    }))
}

const CASES_MSL = toCases("msl")
const CASES_HLSL = toCases("hlsl")

// Mac: old MSL vs emitted MSL

describeIf(!isWindowsPlatform() && isGPUAvailable(), "kernel sweep B: MSL parity", () => {
    runKernelParityCases("msl", CASES_MSL)
}, { platformGated: magerie.platform !== "macos" })

// Windows: old HLSL vs emitted HLSL (runs on the Windows box)

describeIf(isWindowsPlatform() && isGPUAvailable(), "kernel sweep B: HLSL parity", () => {
    runKernelParityCases("hlsl", CASES_HLSL)
}, { platformGated: magerie.platform !== "windows" })

// Dialect hygiene of the emitted text (no GPU needed)

const KERNELS: FilterKernel[] = [
    ALPHA_MERGE_KERNEL, AO_KERNEL, REMAP_KERNEL, CHANNEL_MATH_KERNEL, CHANNEL_MIX_KERNEL, CHANNEL_SHUFFLE_KERNEL, COLOR_BALANCE_KERNEL, COLOR_KEY_KERNEL, COLOR_SPACE_COMPOSE_KERNEL, COLOR_SPACE_DECOMPOSE_KERNEL, CURVATURE_KERNEL, CURVES_LUT_KERNEL, DIRECTIONAL_WARP_KERNEL, EDGE_DETECT_KERNEL, FF_COLORISE_KERNEL, FF_RANDOM_COLOR_KERNEL,
]

const MSL_ONLY_TOKENS = ["[[", "metal_stdlib", ".read(", "get_width", "kernel void"]
const HLSL_ONLY_TOKENS = ["register(", "numthreads", "SV_DispatchThreadID", "GetDimensions", ".Load("]

describe("kernel sweep B: emitted text keeps the native contract", () => {
    test("every kernel in the batch has a parity row", () => {
        const covered = new Set(ROWS.map(r => r.kernel.name))
        for (const k of KERNELS) expect(covered.has(k.name)).toBe(true)
        expect(covered.size).toBe(KERNELS.length)
    })

    for (const k of KERNELS) {
        test(`${k.name}: hlsl contains no MSL-only tokens`, () => {
            expect(k.hlsl).toContain("[numthreads(8, 8, 1)]")
            expect(k.hlsl).toContain("void shaderMain(")
            expect(k.hlsl).toContain("register(u0)")
            for (const tok of MSL_ONLY_TOKENS) expect(k.hlsl.includes(tok)).toBe(false)
        })

        test(`${k.name}: msl contains no HLSL-only tokens`, () => {
            expect(k.msl).toContain("kernel void shaderMain(")
            expect(k.msl).toContain("[[thread_position_in_grid]]")
            for (const tok of HLSL_ONLY_TOKENS) expect(k.msl.includes(tok)).toBe(false)
        })
    }

    test("both dialects carry the bounds check, the body markers and the write", () => {
        for (const k of KERNELS) {
            for (const src of [k.msl, k.hlsl]) {
                expect(src).toContain("if (gid.x >= _outW || gid.y >= _outH) return;")
                expect(src).toContain("// === KERNEL BODY ===")
                expect(src).toContain("WRITE_OUTPUT(")
            }
        }
    })

    test("prelude helpers land in both dialects, before the entry point", () => {
        for (const [k, helper] of [
            [ALPHA_MERGE_KERNEL, "float luma(float3 rgb)"],
            [COLOR_BALANCE_KERNEL, "float3 unpackRGB(float packed)"],
            [FF_COLORISE_KERNEL, "uint decodeLabel(float4 px)"],
            [COLOR_SPACE_DECOMPOSE_KERNEL, "float3 rgbToOklch(float3 c)"],
        ] as [FilterKernel, string][]) {
            expect(k.msl.indexOf(helper)).toBeGreaterThan(-1)
            expect(k.msl.indexOf(helper)).toBeLessThan(k.msl.indexOf("kernel void shaderMain("))
            expect(k.hlsl.indexOf(helper)).toBeGreaterThan(-1)
            expect(k.hlsl.indexOf(helper)).toBeLessThan(k.hlsl.indexOf("void shaderMain("))
        }
    })

    test("batch-B macros expand to the native spelling per dialect", () => {
        // INOUT: by-reference helper parameter.
        expect(FF_COLORISE_KERNEL.msl).toContain("#define INOUT(_t) thread _t&")
        expect(FF_COLORISE_KERNEL.hlsl).toContain("#define INOUT(_t) inout _t")
        // LOOP: HLSL loop hint only.
        expect(AO_KERNEL.hlsl).toContain("#define LOOP [loop]")
        expect(AO_KERNEL.msl).toContain("#define LOOP\n")
        // INPUT_N_DIMS / SELECT (channelMath).
        expect(CHANNEL_MATH_KERNEL.msl).toContain("inTex##_n.get_width()")
        expect(CHANNEL_MATH_KERNEL.hlsl).toContain("inTex##_n.GetDimensions(_w, _h)")
        expect(CHANNEL_MATH_KERNEL.msl).toContain("select((_a), (_b), (_c))")
        expect(CHANNEL_MATH_KERNEL.hlsl).toContain("((_c) ? (_b) : (_a))")
    })

    test("slot declarations follow extraInputs / uniforms", () => {
        expect(COLOR_SPACE_COMPOSE_KERNEL.msl).toContain("[[texture(5)]]")
        expect(COLOR_SPACE_COMPOSE_KERNEL.hlsl).toContain("register(t5)")
        expect(COLOR_KEY_KERNEL.hlsl).toContain("float4 uniforms[2]")
        expect(CHANNEL_SHUFFLE_KERNEL.msl.includes("[[buffer(1)]]")).toBe(false)
        expect(CHANNEL_SHUFFLE_KERNEL.hlsl.includes("register(b1)")).toBe(false)
    })

    test("forPlatform() picks the running platform's dialect", () => {
        for (const k of KERNELS) {
            expect(k.forPlatform()).toBe(isWindowsPlatform() ? k.hlsl : k.msl)
        }
    })
})
