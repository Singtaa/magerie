// Single-source node kernels, sweep batch A (js/src/nodes/_kernel.ts): parity
// pins for the hand-written MSL + HLSL pairs converted to defineFilterKernel
// in _floodFillSeed, _gaussianBlur, _jfaDistance (6), filters/_innerEffect
// (2), filters/dropShadow (2), material/materialBlend (2),
// material/litPreview, generators/splatterCircular (2) and generators/pattern:
// eighteen. (The two _gpuCCL kernels left on 24 Nov 2026, with the file:
// Flood Fill's labels are native now, gpu.labelComponents.)
//
// Every retired source is kept VERBATIM below as the reference. The emitted
// `kernel.msl` must render byte-identical pixels to the old MSL on Mac, and
// the emitted `kernel.hlsl` byte-identical pixels to the old HLSL on Windows
// (that block is platform-gated here and runs on the Windows box). The
// multi-pass helper (JFA) is additionally pinned per pass inside a
// representative chain: the retired pass and the emitted pass are swapped
// into the same seed -> step -> remap sequence and the final readback must
// match. A GPU-free block pins the dialect hygiene of the emitted text.

import { describe, describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import { LUMA_PRELUDE_MSL, LUMA_PRELUDE_HLSL } from "../src/nodes/_luma"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import type { FilterKernel } from "../src/nodes/_kernel"
import {
    runKernelParityCases, expectByteIdentical, gpu, gradientInput, stripeInput, PARITY_W, PARITY_H,
} from "./test-helpers/kernelParity"
import type { KernelParityCase } from "./test-helpers/kernelParity"
import { FILL_MASK_KERNEL } from "../src/nodes/_floodFillSeed"
import { GAUSSIAN_KERNEL } from "../src/nodes/_gaussianBlur"
import {
    JFA_SEED_KERNEL, JFA_STEP_KERNEL, JFA_DISTANCE_REMAP_KERNEL, JFA_BEVEL_NORMAL_KERNEL,
    BEVEL_DIST_HEIGHT_KERNEL, BEVEL_DIST_NORMAL_KERNEL,
} from "../src/nodes/_jfaDistance"
import { INNER_INVERT_KERNEL, INNER_COMPOSITE_KERNEL } from "../src/nodes/filters/_innerEffect"
import { SHADOW_ALPHA_KERNEL, SHADOW_COMPOSITE_KERNEL } from "../src/nodes/filters/dropShadow/definition"
import { ALBEDO_MASK_LERP_KERNEL, NORMAL_RNM_KERNEL } from "../src/nodes/material/materialBlend/definition"
import { MATERIAL_LIT_KERNEL } from "../src/nodes/material/litPreview"
import { LUMA_TO_ALPHA_KERNEL, DISTANCE_ISO_REMAP_KERNEL } from "../src/nodes/generators/splatterCircular/definition"
import { PATTERN_KERNEL } from "../src/nodes/generators/pattern/definition"

// Retired hand-written sources (verbatim from the files before the
// conversion, including their `${LUMA_PRELUDE_*}` interpolations). Do not
// edit: they are the reference the emitter is pinned to.

// js/src/nodes/_floodFillSeed.ts

const OLD_MASK_SHADER = `\
#include <metal_stdlib>
using namespace metal;

inline float decodeBottleneck(float4 px) {
    uint lo = uint(px.r * 255.0 + 0.5);
    uint hi = uint(px.g * 255.0 + 0.5);
    uint packed = lo | (hi << 8);
    return float(packed) / 65535.0;
}

kernel void shaderMain(
    texture2d<float, access::read>  inTex      [[texture(0)]],
    texture2d<float, access::write> outTex     [[texture(2)]],
    constant float4& params                     [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float threshold = params.x;
    float feather = max(params.y, 1.0 / 512.0);

    float b = decodeBottleneck(inTex.read(gid));
    float mask = 1.0 - smoothstep(threshold - feather, threshold, b);
    outTex.write(float4(mask, mask, mask, mask), gid);
}
`

const OLD_MASK_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };

float decodeBottleneck(float4 px) {
    uint lo = uint(px.r * 255.0 + 0.5);
    uint hi = uint(px.g * 255.0 + 0.5);
    uint packed = lo | (hi << 8);
    return float(packed) / 65535.0;
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float threshold = params.x;
    float feather = max(params.y, 1.0 / 512.0);

    float b = decodeBottleneck(inTex.Load(int3(gid.xy, 0)));
    float mask = 1.0 - smoothstep(threshold - feather, threshold, b);
    outTex[gid.xy] = float4(mask, mask, mask, mask);
}
`

// js/src/nodes/_gaussianBlur.ts

const OLD_GAUSSIAN_MSL = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    int w = int(outTex.get_width());
    int h = int(outTex.get_height());
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    int radius = int(params.x + 0.5);
    int axis = int(params.y + 0.5);        // 0 = horizontal, 1 = vertical
    float sigma = max(params.z, 0.5);
    float4 acc = float4(0.0);
    float wsum = 0.0;
    for (int i = -radius; i <= radius; i++) {
        int sx = clamp(int(gid.x) + (axis == 0 ? i : 0), 0, w - 1);
        int sy = clamp(int(gid.y) + (axis == 0 ? 0 : i), 0, h - 1);
        float weight = exp(-float(i * i) / (2.0 * sigma * sigma));
        acc += inTex.read(uint2(uint(sx), uint(sy))) * weight;
        wsum += weight;
    }
    outTex.write(acc / wsum, gid);
}
`

const OLD_GAUSSIAN_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint wu, hu;
    outTex.GetDimensions(wu, hu);
    int w = int(wu); int h = int(hu);
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    int radius = int(params.x + 0.5);
    int axis = int(params.y + 0.5);
    float sigma = max(params.z, 0.5);
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);
    float wsum = 0.0;
    for (int i = -radius; i <= radius; i++) {
        int sx = clamp(int(gid.x) + (axis == 0 ? i : 0), 0, w - 1);
        int sy = clamp(int(gid.y) + (axis == 0 ? 0 : i), 0, h - 1);
        float weight = exp(-float(i * i) / (2.0 * sigma * sigma));
        acc += inTex.Load(int3(sx, sy, 0)) * weight;
        wsum += weight;
    }
    outTex[gid.xy] = acc / wsum;
}
`

// js/src/nodes/_jfaDistance.ts

const OLD_JFA_SEED_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}

// AEDT seed pass (#430): a pixel is a seed if it's in the seed region (BG for
// "inside", FG for "outside"). Boundary seed pixels store the SUB-PIXEL edge
// crossing so the propagated distance field is smooth on curved edges; interior
// seed pixels store their own integer coords. RG = seed pos, B = valid flag.
// params.x = threshold (0..1, luma)
// params.y = mode (0 = "inside" -> BG pixels become seeds; 1 = "outside" -> FG)
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    int w = int(outTex.get_width());
    int h = int(outTex.get_height());
    if (int(gid.x) >= w || int(gid.y) >= h) return;

    float thresh = params.x;
    int mode = int(params.y + 0.5);

    float l = luma(inTex.read(gid).rgb);
    bool isForeground = l >= thresh;
    bool isSeed = (mode == 0) ? !isForeground : isForeground;

    if (!isSeed) {
        outTex.write(float4(0.0, 0.0, 0.0, 1.0), gid);  // B = 0 -> not a seed
        return;
    }

    // Clamped 4-neighbour luma for the boundary test + gradient.
    int xl = max(int(gid.x) - 1, 0);
    int xr = min(int(gid.x) + 1, w - 1);
    int yu = max(int(gid.y) - 1, 0);
    int yd = min(int(gid.y) + 1, h - 1);
    float lL = luma(inTex.read(uint2(uint(xl), gid.y)).rgb);
    float lR = luma(inTex.read(uint2(uint(xr), gid.y)).rgb);
    float lU = luma(inTex.read(uint2(gid.x, uint(yu))).rgb);
    float lD = luma(inTex.read(uint2(gid.x, uint(yd))).rgb);

    bool boundary = (l > 0.0 && l < 1.0)
        || ((lL >= thresh) != isForeground) || ((lR >= thresh) != isForeground)
        || ((lU >= thresh) != isForeground) || ((lD >= thresh) != isForeground);

    float2 seedPos = float2(gid);
    if (boundary) {
        // Sub-pixel iso-crossing: p + grad * (thresh - l) / |grad|^2 lands on
        // the luma == threshold line (first-order). Clamp so a near-flat
        // gradient can't fling the seed far.
        float2 grad = float2((lR - lL) * 0.5, (lD - lU) * 0.5);
        float gl2 = dot(grad, grad);
        if (gl2 > 1e-8) {
            float2 off = grad * ((thresh - l) / gl2);
            // Clamp to half a pixel: the iso-crossing for an edge pixel is within
            // its own cell, so the seed never crosses a neighbour's centre. Also
            // caps the overshoot on a hard (non-AA) edge where central differences
            // underestimate the gradient magnitude.
            off = clamp(off, float2(-0.5), float2(0.5));
            seedPos += off;
        }
    }

    outTex.write(float4(seedPos.x, seedPos.y, 1.0, 1.0), gid);  // B = 1 -> seed
}
`

const OLD_JFA_SEED_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint wu, hu;
    outTex.GetDimensions(wu, hu);
    int w = int(wu);
    int h = int(hu);
    if (int(gid.x) >= w || int(gid.y) >= h) return;

    float thresh = params.x;
    int mode = int(params.y + 0.5);

    float l = luma(inTex.Load(int3(gid.xy, 0)).rgb);
    bool isForeground = l >= thresh;
    bool isSeed = (mode == 0) ? !isForeground : isForeground;

    if (!isSeed) {
        outTex[gid.xy] = float4(0.0, 0.0, 0.0, 1.0);  // B = 0 -> not a seed
        return;
    }

    // Clamped 4-neighbour luma for the boundary test + gradient.
    int xl = max(int(gid.x) - 1, 0);
    int xr = min(int(gid.x) + 1, w - 1);
    int yu = max(int(gid.y) - 1, 0);
    int yd = min(int(gid.y) + 1, h - 1);
    float lL = luma(inTex.Load(int3(xl, int(gid.y), 0)).rgb);
    float lR = luma(inTex.Load(int3(xr, int(gid.y), 0)).rgb);
    float lU = luma(inTex.Load(int3(int(gid.x), yu, 0)).rgb);
    float lD = luma(inTex.Load(int3(int(gid.x), yd, 0)).rgb);

    bool boundary = (l > 0.0 && l < 1.0)
        || ((lL >= thresh) != isForeground) || ((lR >= thresh) != isForeground)
        || ((lU >= thresh) != isForeground) || ((lD >= thresh) != isForeground);

    float2 seedPos = float2(gid.xy);
    if (boundary) {
        // Sub-pixel iso-crossing: p + grad * (thresh - l) / |grad|^2 lands on
        // the luma == threshold line (first-order). Clamp so a near-flat
        // gradient can't fling the seed far.
        float2 grad = float2((lR - lL) * 0.5, (lD - lU) * 0.5);
        float gl2 = dot(grad, grad);
        if (gl2 > 1e-8) {
            float2 off = grad * ((thresh - l) / gl2);
            // Clamp to half a pixel: the iso-crossing for an edge pixel is within
            // its own cell, so the seed never crosses a neighbour's centre. Also
            // caps the overshoot on a hard (non-AA) edge where central differences
            // underestimate the gradient magnitude.
            off = clamp(off, float2(-0.5, -0.5), float2(0.5, 0.5));
            seedPos += off;
        }
    }

    outTex[gid.xy] = float4(seedPos.x, seedPos.y, 1.0, 1.0);  // B = 1 -> seed
}
`

const OLD_JFA_STEP_SHADER = `\
#include <metal_stdlib>
using namespace metal;

// Step pass (#430 float coords): sample 9 neighbours at offset ±step and keep
// the closest FLOAT seed found so far. RG = seed pos, B = valid flag.
// params.x = step size in pixels.
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    int w = int(outTex.get_width());
    int h = int(outTex.get_height());
    if (int(gid.x) >= w || int(gid.y) >= h) return;

    int step = int(params.x + 0.5);
    float2 p = float2(gid);

    float2 bestSeed = float2(0.0);
    bool haveSeed = false;
    float bestDist2 = 1e30;

    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int nx = clamp(int(gid.x) + dx * step, 0, w - 1);
            int ny = clamp(int(gid.y) + dy * step, 0, h - 1);
            float4 nb = inTex.read(uint2(uint(nx), uint(ny)));
            if (nb.b < 0.5) continue;   // not a seed
            float2 seed = nb.rg;
            float2 d = seed - p;
            float d2 = dot(d, d);
            if (d2 < bestDist2) {
                bestDist2 = d2;
                bestSeed = seed;
                haveSeed = true;
            }
        }
    }

    outTex.write(float4(bestSeed.x, bestSeed.y, haveSeed ? 1.0 : 0.0, 1.0), gid);
}
`

const OLD_JFA_STEP_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint wu, hu;
    outTex.GetDimensions(wu, hu);
    int w = int(wu);
    int h = int(hu);
    if (int(gid.x) >= w || int(gid.y) >= h) return;

    int step = int(params.x + 0.5);
    float2 p = float2(gid.xy);

    float2 bestSeed = float2(0.0, 0.0);
    bool haveSeed = false;
    float bestDist2 = 1e30;

    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int nx = clamp(int(gid.x) + dx * step, 0, w - 1);
            int ny = clamp(int(gid.y) + dy * step, 0, h - 1);
            float4 nb = inTex.Load(int3(nx, ny, 0));
            if (nb.b < 0.5) continue;   // not a seed
            float2 seed = nb.rg;
            float2 d = seed - p;
            float d2 = dot(d, d);
            if (d2 < bestDist2) {
                bestDist2 = d2;
                bestSeed = seed;
                haveSeed = true;
            }
        }
    }

    outTex[gid.xy] = float4(bestSeed.x, bestSeed.y, haveSeed ? 1.0 : 0.0, 1.0);
}
`

const OLD_JFA_DISTANCE_REMAP_SHADER = `\
#include <metal_stdlib>
using namespace metal;

// Remap (#430 float coords): Euclidean distance to the nearest FLOAT seed,
// normalised to clamp(d / params.x, 0, 1). B < 0.5 = never reached a seed.
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float normaliser = max(params.x, 1.0);
    float mode = params.y;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float4 sd = inTex.read(gid);
    float v;
    if (sd.b < 0.5) {
        v = 1.0;
    } else {
        float2 d = sd.rg - float2(gid);
        float t = clamp(length(d) / normaliser, 0.0, 1.0);
        v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    }

    outTex.write(float4(v, v, v, 1.0), gid);
}
`

const OLD_JFA_DISTANCE_REMAP_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float normaliser = max(params.x, 1.0);
    float mode = params.y;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float4 sd = inTex.Load(int3(gid.xy, 0));
    float v;
    if (sd.b < 0.5) {
        v = 1.0;
    } else {
        float2 d = sd.rg - float2(gid.xy);
        float t = clamp(length(d) / normaliser, 0.0, 1.0);
        v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    }

    outTex[gid.xy] = float4(v, v, v, 1.0);
}
`

// The two bevel-normal shaders below carry #1214's slope (no / distance), so
// they stay the reference for the defineFilterKernel port at today's semantics.
const OLD_JFA_BEVEL_NORMAL_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}
kernel void shaderMain(
    texture2d<float, access::read>   inTex   [[texture(0)]],
    texture2d<float, access::write>  outTex  [[texture(2)]],
    texture2d<float, access::sample> maskTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    float distance = max(params.x, 1.0);
    float thresh = params.y;
    float intensity = params.z;
    float mode = params.w;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    bool isFG = luma(maskTex.sample(samp, uv).rgb) >= thresh;

    float4 sd = inTex.read(gid);
    float3 N = float3(0.0, 0.0, 1.0);
    if (isFG && sd.b >= 0.5) {
        float2 p = float2(gid);
        float dist = length(sd.rg - p);
        if (dist > 0.001 && dist < distance) {
            // Height rises INTO the interior (away from the edge seed); the in-plane
            // gradient is f'(t)*(1/distance) along normalize(p - seed). f' scales the
            // magnitude; the exact seed direction is untouched -> profiled, no Sobel.
            float t = clamp(dist / distance, 0.0, 1.0);
            float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
            float2 grad = fp * normalize(p - sd.rg);   // #1214: as tall as wide
            N = normalize(float3(-grad.x * intensity, -grad.y * intensity, 1.0));
        }
    }
    outTex.write(float4(N * 0.5 + 0.5, 1.0), gid);
}
`

const OLD_JFA_BEVEL_NORMAL_SHADER_HLSL = `\
Texture2D<float4>   inTex   : register(t0);
Texture2D<float4>   maskTex : register(t3);
RWTexture2D<float4> outTex  : register(u0);
SamplerState        samp    : register(s0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float distance = max(params.x, 1.0);
    float thresh = params.y;
    float intensity = params.z;
    float mode = params.w;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    bool isFG = luma(maskTex.SampleLevel(samp, uv, 0).rgb) >= thresh;

    float4 sd = inTex.Load(int3(gid.xy, 0));
    float3 N = float3(0.0, 0.0, 1.0);
    if (isFG && sd.b >= 0.5) {
        float2 p = float2(gid.xy);
        float dist = length(sd.rg - p);
        if (dist > 0.001 && dist < distance) {
            // Height rises INTO the interior (away from the edge seed); the in-plane
            // gradient is f'(t)*(1/distance) along normalize(p - seed). f' scales the
            // magnitude; the exact seed direction is untouched -> profiled, no Sobel.
            float t = clamp(dist / distance, 0.0, 1.0);
            float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
            float2 grad = fp * normalize(p - sd.rg);   // #1214: as tall as wide
            N = normalize(float3(-grad.x * intensity, -grad.y * intensity, 1.0));
        }
    }
    outTex[gid.xy] = float4(N * 0.5 + 0.5, 1.0);
}
`

const OLD_BEVEL_DIST_HEIGHT_SHADER = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float distance = max(params.x, 1.0);
    float mode = params.y;   // #436 fu: 0 linear, 1 rounded (sphere), 2 chisel (ease)
    float d = inTex.read(gid).r;
    float t = clamp(max(d, 0.0) / distance, 0.0, 1.0);
    float v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    outTex.write(float4(v, v, v, 1.0), gid);
}
`

const OLD_BEVEL_DIST_HEIGHT_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float distance = max(params.x, 1.0);
    float mode = params.y;   // #436 fu: 0 linear, 1 rounded (sphere), 2 chisel (ease)
    float d = inTex.Load(int3(gid.xy, 0)).r;
    float t = clamp(max(d, 0.0) / distance, 0.0, 1.0);
    float v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    outTex[gid.xy] = float4(v, v, v, 1.0);
}
`

const OLD_BEVEL_DIST_NORMAL_SHADER = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    int w = int(outTex.get_width());
    int h = int(outTex.get_height());
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    float distance = max(params.x, 1.0);
    float intensity = params.y;
    float mode = params.z;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel
    float d = inTex.read(gid).r;
    float3 N = float3(0.0, 0.0, 1.0);
    if (d > 0.0 && d < distance) {
        int xl = max(int(gid.x) - 1, 0);
        int xr = min(int(gid.x) + 1, w - 1);
        int yu = max(int(gid.y) - 1, 0);
        int yd = min(int(gid.y) + 1, h - 1);
        float dxp = inTex.read(uint2(uint(xr), gid.y)).r;
        float dxm = inTex.read(uint2(uint(xl), gid.y)).r;
        float dyp = inTex.read(uint2(gid.x, uint(yd))).r;
        float dym = inTex.read(uint2(gid.x, uint(yu))).r;
        // Gradient of the SMOOTH distance field points into the interior (increasing
        // height). Height gradient = f'(t) * gradD / distance; the profile derivative
        // scales the ANALYTIC gradient's magnitude (its DIRECTION stays from the smooth
        // field), so a sphere profile tilts the normal correctly with no Sobel pinwheel.
        float t = clamp(d / distance, 0.0, 1.0);
        float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
        float2 gradH = float2((dxp - dxm) * 0.5, (dyp - dym) * 0.5) * fp;   // #1214: as tall as wide
        N = normalize(float3(-gradH.x * intensity, -gradH.y * intensity, 1.0));
    }
    outTex.write(float4(N * 0.5 + 0.5, 1.0), gid);
}
`

const OLD_BEVEL_DIST_NORMAL_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    int w, h;
    uint wu, hu;
    outTex.GetDimensions(wu, hu);
    w = int(wu); h = int(hu);
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    float distance = max(params.x, 1.0);
    float intensity = params.y;
    float mode = params.z;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel
    float d = inTex.Load(int3(gid.xy, 0)).r;
    float3 N = float3(0.0, 0.0, 1.0);
    if (d > 0.0 && d < distance) {
        int xl = max(int(gid.x) - 1, 0);
        int xr = min(int(gid.x) + 1, w - 1);
        int yu = max(int(gid.y) - 1, 0);
        int yd = min(int(gid.y) + 1, h - 1);
        float dxp = inTex.Load(int3(xr, int(gid.y), 0)).r;
        float dxm = inTex.Load(int3(xl, int(gid.y), 0)).r;
        float dyp = inTex.Load(int3(int(gid.x), yd, 0)).r;
        float dym = inTex.Load(int3(int(gid.x), yu, 0)).r;
        // f'(t) scales the analytic gradient magnitude (direction from the smooth field).
        float t = clamp(d / distance, 0.0, 1.0);
        float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
        float2 gradH = float2((dxp - dxm) * 0.5, (dyp - dym) * 0.5) * fp;   // #1214: as tall as wide
        N = normalize(float3(-gradH.x * intensity, -gradH.y * intensity, 1.0));
    }
    outTex[gid.xy] = float4(N * 0.5 + 0.5, 1.0);
}
`

// js/src/nodes/filters/_innerEffect.ts (the composite takes #1231's
// premultiplied colour, as the kernel does)

const OLD_INNER_INVERT_SHADER = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    int w = int(outTex.get_width());
    int h = int(outTex.get_height());
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    int2 src = int2(int(gid.x) - int(params.x), int(gid.y) - int(params.y));
    src = clamp(src, int2(0, 0), int2(w - 1, h - 1));
    float a = inTex.read(uint2(src)).a;
    float v = 1.0 - a;
    outTex.write(float4(v, v, v, 1.0), gid);
}
`

const OLD_INNER_INVERT_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint wu, hu; outTex.GetDimensions(wu, hu);
    int w = int(wu), h = int(hu);
    if (int(gid.x) >= w || int(gid.y) >= h) return;
    int2 src = int2(int(gid.x) - int(params.x), int(gid.y) - int(params.y));
    src = clamp(src, int2(0, 0), int2(w - 1, h - 1));
    float a = inTex.Load(int3(src, 0)).a;
    float v = 1.0 - a;
    outTex[gid.xy] = float4(v, v, v, 1.0);
}
`

const OLD_INNER_COMPOSITE_SHADER = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read> inTex   [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read> fieldTex [[texture(3)]],
    texture2d<float, access::read> colTex  [[texture(4)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float opacity = params.x;
    float choke = params.y;
    bool glow = params.z >= 0.5;
    bool only = params.w >= 0.5;
    float4 src = inTex.read(gid);
    float3 col = colTex.read(gid).rgb;
    float raw = fieldTex.read(gid).r * src.a;            // intersect: only inside the shape
    float intensity = (choke > 0.0) ? clamp((raw - choke) / max(1.0 - choke, 1e-3), 0.0, 1.0) : raw;
    float k = clamp(intensity * opacity, 0.0, 1.0);
    float3 tint = col * src.a;
    float3 rgb; float a;
    if (only) { a = k * src.a; rgb = col * a; }
    else if (glow) { rgb = clamp(src.rgb + tint * k, float3(0.0, 0.0, 0.0), float3(src.a, src.a, src.a)); a = src.a; }
    else { rgb = mix(src.rgb, tint, k); a = src.a; }
    outTex.write(float4(rgb, a), gid);
}
`

const OLD_INNER_COMPOSITE_SHADER_HLSL = `\
Texture2D<float4>   inTex    : register(t0);
Texture2D<float4>   fieldTex : register(t3);
Texture2D<float4>   colTex   : register(t4);
RWTexture2D<float4> outTex   : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h; outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float opacity = params.x;
    float choke = params.y;
    bool glow = params.z >= 0.5;
    bool only = params.w >= 0.5;
    float4 src = inTex.Load(int3(gid.xy, 0));
    float3 col = colTex.Load(int3(gid.xy, 0)).rgb;
    float raw = fieldTex.Load(int3(gid.xy, 0)).r * src.a;
    float intensity = (choke > 0.0) ? saturate((raw - choke) / max(1.0 - choke, 1e-3)) : raw;
    float k = saturate(intensity * opacity);
    float3 tint = col * src.a;
    float3 rgb; float a;
    if (only) { a = k * src.a; rgb = col * a; }
    else if (glow) { rgb = clamp(src.rgb + tint * k, float3(0.0, 0.0, 0.0), float3(src.a, src.a, src.a)); a = src.a; }
    else { rgb = lerp(src.rgb, tint, k); a = src.a; }
    outTex[gid.xy] = float4(rgb, a);
}
`

// js/src/nodes/filters/dropShadow/definition.ts

const OLD_SHADOW_ALPHA_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static float readAlpha(texture2d<float, access::read> t, int2 p, int w, int h) {
    if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) return 0.0;
    return t.read(uint2(p)).a;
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

    float2 p = float2(gid) - params.xy;
    float2 f0 = floor(p);
    float2 t = p - f0;
    int2 i0 = int2(f0);
    int iw = int(w), ih = int(h);
    float a00 = readAlpha(inTex, i0,               iw, ih);
    float a10 = readAlpha(inTex, i0 + int2(1, 0), iw, ih);
    float a01 = readAlpha(inTex, i0 + int2(0, 1), iw, ih);
    float a11 = readAlpha(inTex, i0 + int2(1, 1), iw, ih);
    float a = mix(mix(a00, a10, t.x), mix(a01, a11, t.x), t.y) * params.z;
    outTex.write(float4(a, a, a, a), gid);
}
`

const OLD_SHADOW_ALPHA_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };

float readAlpha(int2 p, int w, int h) {
    if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) return 0.0;
    return inTex.Load(int3(p, 0)).a;
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 p = float2(gid.xy) - params.xy;
    float2 f0 = floor(p);
    float2 t = p - f0;
    int2 i0 = int2(f0);
    int iw = int(w), ih = int(h);
    float a00 = readAlpha(i0,              iw, ih);
    float a10 = readAlpha(i0 + int2(1, 0), iw, ih);
    float a01 = readAlpha(i0 + int2(0, 1), iw, ih);
    float a11 = readAlpha(i0 + int2(1, 1), iw, ih);
    float a = lerp(lerp(a00, a10, t.x), lerp(a01, a11, t.x), t.y) * params.z;
    outTex[gid.xy] = float4(a, a, a, a);
}
`

const OLD_SHADOW_COMPOSITE_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read>  inTex   [[texture(0)]],
    texture2d<float, access::write> outTex  [[texture(2)]],
    texture2d<float, access::read>  blurTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float a = blurTex.read(gid).r;
    float4 shadow = float4(params.rgb * a, a);
    if (params.w > 0.5) {
        outTex.write(shadow, gid);
        return;
    }
    float4 src = inTex.read(gid);
    outTex.write(src + shadow * (1.0 - src.a), gid);
}
`

const OLD_SHADOW_COMPOSITE_SHADER_HLSL = `\
Texture2D<float4>   inTex   : register(t0);
RWTexture2D<float4> outTex  : register(u0);
Texture2D<float4>   blurTex : register(t3);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float a = blurTex.Load(int3(gid.xy, 0)).r;
    float4 shadow = float4(params.rgb * a, a);
    if (params.w > 0.5) {
        outTex[gid.xy] = shadow;
        return;
    }
    float4 src = inTex.Load(int3(gid.xy, 0));
    outTex[gid.xy] = src + shadow * (1.0 - src.a);
}
`

// js/src/nodes/material/materialBlend/definition.ts

const OLD_ALBEDO_MASK_LERP_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> blendedTex [[texture(3)]],
    texture2d<float, access::sample> maskTex [[texture(4)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float opacity = params.x;

    float4 a = inTexSampled.sample(samp, uv);
    float4 blended = blendedTex.sample(samp, uv);
    float maskValue = maskTex.sample(samp, uv).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    float4 outColor = mix(a, blended, t);
    outTex.write(outColor, gid);
}
`

const OLD_ALBEDO_MASK_LERP_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
Texture2D<float4>   blendedTex   : register(t3);
Texture2D<float4>   maskTex      : register(t4);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float opacity = params.x;

    float4 a = inTexSampled.SampleLevel(samp, uv, 0);
    float4 blended = blendedTex.SampleLevel(samp, uv, 0);
    float maskValue = maskTex.SampleLevel(samp, uv, 0).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    outTex[gid.xy] = lerp(a, blended, t);
}
`

const OLD_NORMAL_RNM_SHADER = `\
#include <metal_stdlib>
using namespace metal;

static inline float3 unpackNormal(float3 s) {
    return float3(
        s.r * 2.0 - 1.0,
        (1.0 - s.g) * 2.0 - 1.0,
        s.b * 2.0 - 1.0
    );
}

static inline float3 packNormal(float3 n) {
    float3 p = n * 0.5 + 0.5;
    return float3(p.r, 1.0 - p.g, p.b);
}

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> normalBTex [[texture(3)]],
    texture2d<float, access::sample> maskTex [[texture(4)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float opacity = params.x;

    float3 nA = unpackNormal(inTexSampled.sample(samp, uv).rgb);
    float3 nB = unpackNormal(normalBTex.sample(samp, uv).rgb);
    float maskValue = maskTex.sample(samp, uv).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    // Reoriented Normal Mapping.
    float3 base = float3(nA.x, nA.y, nA.z + 1.0);
    float3 detail = float3(-nB.x, -nB.y, nB.z);
    float denom = max(base.z, 1e-6);
    float3 rnm = normalize(base * (dot(base, detail) / denom) - detail);

    float3 outNormal = normalize(mix(nA, rnm, t));
    outTex.write(float4(packNormal(outNormal), 1.0), gid);
}
`

const OLD_NORMAL_RNM_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
Texture2D<float4>   normalBTex   : register(t3);
Texture2D<float4>   maskTex      : register(t4);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };

float3 unpackNormal(float3 s) {
    return float3(s.r * 2.0 - 1.0, (1.0 - s.g) * 2.0 - 1.0, s.b * 2.0 - 1.0);
}
float3 packNormal(float3 n) {
    float3 p = n * 0.5 + 0.5;
    return float3(p.r, 1.0 - p.g, p.b);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float opacity = params.x;

    float3 nA = unpackNormal(inTexSampled.SampleLevel(samp, uv, 0).rgb);
    float3 nB = unpackNormal(normalBTex.SampleLevel(samp, uv, 0).rgb);
    float maskValue = maskTex.SampleLevel(samp, uv, 0).r;
    float t = clamp(opacity * maskValue, 0.0, 1.0);

    float3 base = float3(nA.x, nA.y, nA.z + 1.0);
    float3 detail = float3(-nB.x, -nB.y, nB.z);
    float denom = max(base.z, 1e-6);
    float3 rnm = normalize(base * (dot(base, detail) / denom) - detail);

    float3 outNormal = normalize(lerp(nA, rnm, t));
    outTex[gid.xy] = float4(packNormal(outNormal), 1.0);
}
`

// js/src/nodes/material/litPreview.ts

const OLD_MATERIAL_LIT_SHADER_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> normalTex [[texture(3)]],
    texture2d<float, access::sample> roughnessTex [[texture(4)]],
    texture2d<float, access::sample> metallicTex [[texture(5)]],
    texture2d<float, access::sample> aoTex [[texture(6)]],
    texture2d<float, access::sample> emissiveTex [[texture(7)]],
    texture2d<float, access::sample> opacityTex [[texture(8)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    float lightAngle = params.x;
    float lightElev  = params.y;
    float strength   = params.z;
    float ambient    = params.w;

    // Light direction in tangent-space conventions: +Z is out of the surface,
    // +X is image-right, +Y is image-up.
    float cosE = cos(lightElev);
    float3 L = float3(cos(lightAngle) * cosE, sin(lightAngle) * cosE, sin(lightElev));

    // Tangent-space normal: unpack [0,1] to [-1,1]. Flip Y so a "bump up
    // in image space" maps to +Y here (image rows grow downward; matches
    // the convention used by the normalMap filter). #430 Part 6: also gather a
    // 3x3 neighbourhood of unpacked normals for Toksvig specular AA - where the
    // normal varies within a texel the average shrinks (|Navg| < 1), which widens
    // the specular lobe below and kills sub-pixel glint aliasing / fins.
    float2 nTexel = 1.0 / float2(normalTex.get_width(), normalTex.get_height());
    float3 nAvg = float3(0.0);
    for (int ndy = -1; ndy <= 1; ndy++) {
        for (int ndx = -1; ndx <= 1; ndx++) {
            float3 s = normalTex.sample(samp, uv + float2(ndx, ndy) * nTexel).rgb;
            nAvg += normalize(float3(s.r * 2.0 - 1.0, (1.0 - s.g) * 2.0 - 1.0, s.b * 2.0 - 1.0));
        }
    }
    float navgLen = length(nAvg / 9.0);

    float3 nSample = normalTex.sample(samp, uv).rgb;
    float3 N = normalize(float3(nSample.r * 2.0 - 1.0,
                                (1.0 - nSample.g) * 2.0 - 1.0,
                                nSample.b * 2.0 - 1.0));

    float4 albedoSample = inTexSampled.sample(samp, uv);
    // UN-PREMULTIPLY first (2026-08-22 review). Stored albedo is premultiplied,
    // so albedoSample.rgb already carries its own alpha. Decoding and lighting
    // that value made the diffuse term carry alpha while the specular floor
    // (0.04 on a dielectric) and the emissive term did not, and gamma-encoding
    // a premultiplied value is not premultiplied gamma. Working in STRAIGHT
    // space and premultiplying once at the end makes every term consistent,
    // and is exactly identity at alpha = 1 - the overwhelmingly common case.
    float3 albedoStraight = albedoSample.a > 0.0
        ? albedoSample.rgb / albedoSample.a
        : float3(0.0);
    // sRGB -> linear (#580). Albedo is the only COLOUR input; roughness and
    // metallic are data channels and stay linear. Without this the lighting
    // maths runs on sRGB-encoded values and the closing pow(color, 1/2.2)
    // lifts them a second time, so authored gold (#d8ab4a, chroma 0.66)
    // rendered at chroma 0.23. Exponent 2.2 rather than the piecewise sRGB
    // EOTF so the decode and the encode below are exact inverses.
    float3 albedo = pow(albedoStraight, float3(2.2));
    float roughness = clamp(roughnessTex.sample(samp, uv).r, 0.04, 1.0);
    float metallic  = clamp(metallicTex.sample(samp, uv).r, 0.0, 1.0);
    float ao        = clamp(aoTex.sample(samp, uv).r, 0.0, 1.0);
    float opacity   = clamp(opacityTex.sample(samp, uv).r, 0.0, 1.0);
    // Emissive is colour, so it decodes like albedo (#580).
    float3 emissive = pow(emissiveTex.sample(samp, uv).rgb, float3(2.2));

    // Metalness workflow: metals have no diffuse and tint the highlight with
    // albedo; dielectrics keep a fixed 4% specular.
    float3 diffuseColor = albedo * (1.0 - metallic);
    float3 specColor    = mix(float3(0.04), albedo, metallic);

    // Blinn-Phong: half-vector against a straight-on viewer.
    float3 V = float3(0.0, 0.0, 1.0);
    float3 H = normalize(L + V);
    float shininess = exp2(10.0 * (1.0 - roughness) + 1.0);
    shininess = min(shininess, 512.0);   // #430 Part 6b: cap the peak sharpness
    // #430 Part 6a: Toksvig - widen the lobe where the normal varies within a texel.
    shininess = shininess * navgLen / (1.0 + shininess * (1.0 - navgLen));
    float specNorm  = (shininess + 8.0) / 8.0;   // tighter glint -> brighter peak

    float NdotL = max(dot(N, L), 0.0);
    float NdotH = max(dot(N, H), 0.0);
    float spec  = pow(NdotH, shininess) * specNorm;

    float3 diffuse  = diffuseColor * (NdotL * strength + ambient * ao);
    float3 specular = specColor * spec * NdotL * strength;
    // Ambient floor for metals (#431): diffuseColor -> 0 as metallic -> 1, so its
    // ambient term vanishes and the slider does nothing on a metal. Adding
    // ambient*albedo*metallic (combined with the diffuse's albedo*(1-metallic)*ambient)
    // reaches a full ambient*albedo floor at every metalness. This term is exactly 0
    // at metallic=0, so dielectrics stay byte-identical.
    float3 color = diffuse + specular + ambient * ao * albedo * metallic + emissive;

    // Soft-knee tonemap (#427): identity below the knee so dielectric midtones
    // keep their pre-metallic brightness, then a C1 shoulder that asymptotes to
    // 1 so the glint still blooms without banding. Then gamma.
    const float K = 0.8;
    float3 shoulder = K + (1.0 - K) * (1.0 - exp(-(color - K) / (1.0 - K)));
    color = mix(color, shoulder, step(float3(K), color));
    color = pow(clamp(color, 0.0, 1.0), float3(1.0 / 2.2));
    // #427 Phase 2: propagate the source albedo alpha, so a transparent-bg
    // material stays transparent through Preview / Light / baked thumbnails.
    // PREMULTIPLY by that same alpha (2026-08-22 review): this port feeds real
    // filters, compositing and export, all of which blend premultiplied. RGB
    // left at full brightness made a 50%-opacity material paint at ~93% of its
    // solid value, and let emissive glow at 229/255 over a fully transparent
    // background.
    float outA = albedoSample.a * opacity;
    outTex.write(float4(color * outA, outA), gid);
}
`

const OLD_MATERIAL_LIT_SHADER_HLSL = `\
Texture2D<float4>   inTexSampled : register(t1);
Texture2D<float4>   normalTex    : register(t3);
Texture2D<float4>   roughnessTex : register(t4);
Texture2D<float4>   metallicTex  : register(t5);
Texture2D<float4>   aoTex        : register(t6);
Texture2D<float4>   emissiveTex  : register(t7);
Texture2D<float4>   opacityTex   : register(t8);
RWTexture2D<float4> outTex       : register(u0);
SamplerState        samp         : register(s0);

cbuffer Params : register(b0) {
    float4 params;
};

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float lightAngle = params.x;
    float lightElev  = params.y;
    float strength   = params.z;
    float ambient    = params.w;

    float cosE = cos(lightElev);
    float3 L = float3(cos(lightAngle) * cosE, sin(lightAngle) * cosE, sin(lightElev));

    // #430 Part 6: 3x3 Toksvig gather (see MSL twin) for specular AA.
    uint nw, nh;
    normalTex.GetDimensions(nw, nh);
    float2 nTexel = 1.0 / float2(nw, nh);
    float3 nAvg = float3(0.0, 0.0, 0.0);
    for (int ndy = -1; ndy <= 1; ndy++) {
        for (int ndx = -1; ndx <= 1; ndx++) {
            float3 s = normalTex.SampleLevel(samp, uv + float2(ndx, ndy) * nTexel, 0).rgb;
            nAvg += normalize(float3(s.r * 2.0 - 1.0, (1.0 - s.g) * 2.0 - 1.0, s.b * 2.0 - 1.0));
        }
    }
    float navgLen = length(nAvg / 9.0);

    float3 nSample = normalTex.SampleLevel(samp, uv, 0).rgb;
    float3 N = normalize(float3(nSample.r * 2.0 - 1.0,
                                (1.0 - nSample.g) * 2.0 - 1.0,
                                nSample.b * 2.0 - 1.0));

    float4 albedoSample = inTexSampled.SampleLevel(samp, uv, 0);
    // UN-PREMULTIPLY first (2026-08-22 review). Stored albedo is premultiplied,
    // so albedoSample.rgb already carries its own alpha. Decoding and lighting
    // that value made the diffuse term carry alpha while the specular floor
    // (0.04 on a dielectric) and the emissive term did not, and gamma-encoding
    // a premultiplied value is not premultiplied gamma. Working in STRAIGHT
    // space and premultiplying once at the end makes every term consistent,
    // and is exactly identity at alpha = 1 - the overwhelmingly common case.
    float3 albedoStraight = albedoSample.a > 0.0
        ? albedoSample.rgb / albedoSample.a
        : float3(0.0, 0.0, 0.0);
    // sRGB -> linear (#580). Twin of the MSL decode; see the note there.
    float3 albedo = pow(albedoStraight, 2.2);
    float roughness = clamp(roughnessTex.SampleLevel(samp, uv, 0).r, 0.04, 1.0);
    float metallic  = clamp(metallicTex.SampleLevel(samp, uv, 0).r, 0.0, 1.0);
    float ao        = clamp(aoTex.SampleLevel(samp, uv, 0).r, 0.0, 1.0);
    float opacity   = clamp(opacityTex.SampleLevel(samp, uv, 0).r, 0.0, 1.0);
    // Emissive is colour, so it decodes like albedo (#580).
    float3 emissive = pow(emissiveTex.SampleLevel(samp, uv, 0).rgb, 2.2);

    float3 diffuseColor = albedo * (1.0 - metallic);
    float3 specColor    = lerp(float3(0.04, 0.04, 0.04), albedo, metallic);

    float3 V = float3(0.0, 0.0, 1.0);
    float3 H = normalize(L + V);
    float shininess = exp2(10.0 * (1.0 - roughness) + 1.0);
    shininess = min(shininess, 512.0);   // #430 Part 6b: cap the peak sharpness
    shininess = shininess * navgLen / (1.0 + shininess * (1.0 - navgLen));   // Part 6a: Toksvig
    float specNorm  = (shininess + 8.0) / 8.0;

    float NdotL = max(dot(N, L), 0.0);
    float NdotH = max(dot(N, H), 0.0);
    float spec  = pow(NdotH, shininess) * specNorm;

    float3 diffuse  = diffuseColor * (NdotL * strength + ambient * ao);
    float3 specular = specColor * spec * NdotL * strength;
    // Ambient floor for metals (#431): diffuseColor -> 0 as metallic -> 1, so its
    // ambient term vanishes and the slider does nothing on a metal. Adding
    // ambient*albedo*metallic (combined with the diffuse's albedo*(1-metallic)*ambient)
    // reaches a full ambient*albedo floor at every metalness. This term is exactly 0
    // at metallic=0, so dielectrics stay byte-identical.
    float3 color = diffuse + specular + ambient * ao * albedo * metallic + emissive;

    // Soft-knee tonemap (#427): identity below the knee, C1 shoulder above (see MSL twin).
    const float K = 0.8;
    float3 shoulder = K + (1.0 - K) * (1.0 - exp(-(color - K) / (1.0 - K)));
    color = lerp(color, shoulder, step(K, color));
    color = pow(saturate(color), 1.0 / 2.2);

    // #427 Phase 2 + #586 opacity, premultiplied (see the MSL note).
    float outA = albedoSample.a * opacity;
    outTex[gid.xy] = float4(color * outA, outA);
}
`

// js/src/nodes/generators/splatterCircular/definition.ts

const OLD_LUMA_TO_ALPHA_SHADER = `\
#include <metal_stdlib>
using namespace metal;
${LUMA_PRELUDE_MSL}
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width(); uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float4 s = inTex.read(gid);
    outTex.write(float4(s.rgb, luma(s.rgb)), gid);
}
`

const OLD_LUMA_TO_ALPHA_SHADER_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float4 s = inTex.Load(int3(gid.xy, 0));
    outTex[gid.xy] = float4(s.rgb, luma(s.rgb));
}
`

const OLD_DISTANCE_ISO_REMAP_SHADER = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>   inTex        [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write>  outTex       [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);
    uint w = outTex.get_width(); uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float d = inTexSampled.sample(samp, uv).r;
    float norm = clamp((d - params.x) / (2.0 * params.y) + 0.5, 0.0, 1.0);
    outTex.write(float4(norm, norm, norm, 1.0), gid);
}
`

const OLD_DISTANCE_ISO_REMAP_SHADER_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float d = inTexSampled.SampleLevel(samp, uv, 0).r;
    float norm = clamp((d - params.x) / (2.0 * params.y) + 0.5, 0.0, 1.0);
    outTex[gid.xy] = float4(norm, norm, norm, 1.0);
}
`

// js/src/nodes/generators/pattern/definition.ts

const OLD_PATTERN_SHADER = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    constant float4* colors [[buffer(1)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int type = int(params.x);      // 0=checker, 1=stripes, 2=dots, 3=grid
    float scale = params.y;
    float angle = params.z;         // radians
    float thickness = params.w;

    float4 cA = colors[0];
    float4 cB = colors[1];

    float u = float(gid.x) / float(w) * scale;
    float v = float(gid.y) / float(h) * scale;

    bool isA = false;

    if (type == 0) {
        // Checkerboard
        isA = (int(floor(u)) + int(floor(v))) % 2 == 0;
    } else if (type == 1) {
        // Stripes (rotated)
        float cosA = cos(angle);
        float sinA = sin(angle);
        float ru = u * cosA + v * sinA;
        float fru = fract(ru);
        fru = fru < 0.0 ? fru + 1.0 : fru;
        isA = fru < thickness;
    } else if (type == 2) {
        // Dots
        float cu = floor(u) + 0.5;
        float cv = floor(v) + 0.5;
        float dist = length(float2(u - cu, v - cv));
        isA = dist < thickness * 0.5;
    } else {
        // Grid
        float fu = fract(u);
        fu = fu < 0.0 ? fu + 1.0 : fu;
        float fv = fract(v);
        fv = fv < 0.0 ? fv + 1.0 : fv;
        float halfT = thickness * 0.5;
        isA = fu < halfT || fu > (1.0 - halfT) || fv < halfT || fv > (1.0 - halfT);
    }

    outTex.write(isA ? cA : cB, gid);
}
`

const OLD_PATTERN_SHADER_HLSL = `\
RWTexture2D<float4> outTex : register(u0);

cbuffer Params : register(b0) {
    float4 params;
};
cbuffer Colors : register(b1) {
    float4 colors[2];
};

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int type = int(params.x);      // 0=checker, 1=stripes, 2=dots, 3=grid
    float scale = params.y;
    float angle = params.z;         // radians
    float thickness = params.w;

    float4 cA = colors[0];
    float4 cB = colors[1];

    float u = float(gid.x) / float(w) * scale;
    float v = float(gid.y) / float(h) * scale;

    bool isA = false;

    if (type == 0) {
        // Checkerboard
        isA = (int(floor(u)) + int(floor(v))) % 2 == 0;
    } else if (type == 1) {
        // Stripes (rotated)
        float cosA = cos(angle);
        float sinA = sin(angle);
        float ru = u * cosA + v * sinA;
        float fru = frac(ru);
        fru = fru < 0.0 ? fru + 1.0 : fru;
        isA = fru < thickness;
    } else if (type == 2) {
        // Dots
        float cu = floor(u) + 0.5;
        float cv = floor(v) + 0.5;
        float dist = length(float2(u - cu, v - cv));
        isA = dist < thickness * 0.5;
    } else {
        // Grid
        float fu = frac(u);
        fu = fu < 0.0 ? fu + 1.0 : fu;
        float fv = frac(v);
        fv = fv < 0.0 ? fv + 1.0 : fv;
        float halfT = thickness * 0.5;
        isA = fu < halfT || fu > (1.0 - halfT) || fv < halfT || fv > (1.0 - halfT);
    }

    outTex[gid.xy] = isA ? cA : cB;
}
`

// Single-dispatch cases: one row per (kernel, params) the shared harness runs.

type Params4 = [number, number, number, number]

interface SweepCase {
    label: string
    kernel: FilterKernel
    oldMSL: string
    oldHLSL: string
    params: Params4
    uniforms?: number[]
    extraInputs?: Uint8Array[]
    outputFormat?: number
    width?: number
    height?: number
}

const PI = Math.PI
const F16 = ShaderOutputFormat.RGBA16F
const F32 = ShaderOutputFormat.RGBA32F
const MATCH = ShaderOutputFormat.MatchInput

// Pattern colour uniforms: A = opaque yellow, B = opaque blue.
const PATTERN_COLORS = [1, 0.85, 0, 1, 0.1, 0.2, 0.9, 1]

// The six litPreview channels (t3..t8): normal, roughness, metallic, ao,
// emissive, opacity. Distinct stripe phases so no two slots read the same.
const LIT_CHANNELS = (): Uint8Array[] => [0, 1, 2, 3, 4, 5].map(p => stripeInput(PARITY_W, PARITY_H, p))

const SWEEP: SweepCase[] = [
    // _floodFillSeed.ts
    { label: "floodFillSeedMask threshold=0.4 feather=0.05", kernel: FILL_MASK_KERNEL, oldMSL: OLD_MASK_SHADER, oldHLSL: OLD_MASK_SHADER_HLSL, params: [0.4, 0.05, 0, 0] },
    { label: "floodFillSeedMask threshold=0.7 feather=0 (floor 1/512)", kernel: FILL_MASK_KERNEL, oldMSL: OLD_MASK_SHADER, oldHLSL: OLD_MASK_SHADER_HLSL, params: [0.7, 0, 0, 0] },
    // _gaussianBlur.ts (the node runs MatchInput)
    { label: "gaussianBlur horizontal radius=3 sigma=1.5", kernel: GAUSSIAN_KERNEL, oldMSL: OLD_GAUSSIAN_MSL, oldHLSL: OLD_GAUSSIAN_HLSL, params: [3, 0, 1.5, 0], outputFormat: MATCH },
    { label: "gaussianBlur vertical radius=5 sigma=2.5", kernel: GAUSSIAN_KERNEL, oldMSL: OLD_GAUSSIAN_MSL, oldHLSL: OLD_GAUSSIAN_HLSL, params: [5, 1, 2.5, 0], outputFormat: MATCH },
    // _jfaDistance.ts (seed + step ping-pong at RGBA32F, remaps at RGBA16F)
    { label: "jfaSeed inside threshold=0.5", kernel: JFA_SEED_KERNEL, oldMSL: OLD_JFA_SEED_SHADER, oldHLSL: OLD_JFA_SEED_SHADER_HLSL, params: [0.5, 0, 0, 0], outputFormat: F32 },
    { label: "jfaSeed outside threshold=0.35", kernel: JFA_SEED_KERNEL, oldMSL: OLD_JFA_SEED_SHADER, oldHLSL: OLD_JFA_SEED_SHADER_HLSL, params: [0.35, 1, 0, 0], outputFormat: F32 },
    { label: "jfaStep step=2 on raw bytes", kernel: JFA_STEP_KERNEL, oldMSL: OLD_JFA_STEP_SHADER, oldHLSL: OLD_JFA_STEP_SHADER_HLSL, params: [2, 0, 0, 0], outputFormat: F32 },
    { label: "jfaDistanceRemap normaliser=40 linear", kernel: JFA_DISTANCE_REMAP_KERNEL, oldMSL: OLD_JFA_DISTANCE_REMAP_SHADER, oldHLSL: OLD_JFA_DISTANCE_REMAP_SHADER_HLSL, params: [40, 0, 0, 0], outputFormat: F16 },
    { label: "jfaDistanceRemap normaliser=40 rounded", kernel: JFA_DISTANCE_REMAP_KERNEL, oldMSL: OLD_JFA_DISTANCE_REMAP_SHADER, oldHLSL: OLD_JFA_DISTANCE_REMAP_SHADER_HLSL, params: [40, 1, 0, 0], outputFormat: F16 },
    { label: "jfaDistanceRemap normaliser=40 chisel", kernel: JFA_DISTANCE_REMAP_KERNEL, oldMSL: OLD_JFA_DISTANCE_REMAP_SHADER, oldHLSL: OLD_JFA_DISTANCE_REMAP_SHADER_HLSL, params: [40, 2, 0, 0], outputFormat: F16 },
    { label: "jfaBevelNormal distance=8 threshold=0.5 intensity=1 linear", kernel: JFA_BEVEL_NORMAL_KERNEL, oldMSL: OLD_JFA_BEVEL_NORMAL_SHADER, oldHLSL: OLD_JFA_BEVEL_NORMAL_SHADER_HLSL, params: [8, 0.5, 1, 0], extraInputs: [stripeInput()], outputFormat: F16 },
    { label: "jfaBevelNormal distance=8 threshold=0.3 intensity=2 rounded", kernel: JFA_BEVEL_NORMAL_KERNEL, oldMSL: OLD_JFA_BEVEL_NORMAL_SHADER, oldHLSL: OLD_JFA_BEVEL_NORMAL_SHADER_HLSL, params: [8, 0.3, 2, 1], extraInputs: [stripeInput()], outputFormat: F16 },
    { label: "bevelDistHeight distance=0.5 (floor 1) linear", kernel: BEVEL_DIST_HEIGHT_KERNEL, oldMSL: OLD_BEVEL_DIST_HEIGHT_SHADER, oldHLSL: OLD_BEVEL_DIST_HEIGHT_SHADER_HLSL, params: [0.5, 0, 0, 0], outputFormat: F16 },
    { label: "bevelDistHeight distance=1 rounded", kernel: BEVEL_DIST_HEIGHT_KERNEL, oldMSL: OLD_BEVEL_DIST_HEIGHT_SHADER, oldHLSL: OLD_BEVEL_DIST_HEIGHT_SHADER_HLSL, params: [1, 1, 0, 0], outputFormat: F16 },
    { label: "bevelDistHeight distance=1 chisel", kernel: BEVEL_DIST_HEIGHT_KERNEL, oldMSL: OLD_BEVEL_DIST_HEIGHT_SHADER, oldHLSL: OLD_BEVEL_DIST_HEIGHT_SHADER_HLSL, params: [1, 2, 0, 0], outputFormat: F16 },
    { label: "bevelDistNormal distance=1 intensity=1.5 linear", kernel: BEVEL_DIST_NORMAL_KERNEL, oldMSL: OLD_BEVEL_DIST_NORMAL_SHADER, oldHLSL: OLD_BEVEL_DIST_NORMAL_SHADER_HLSL, params: [1, 1.5, 0, 0], outputFormat: F16 },
    { label: "bevelDistNormal distance=1 intensity=3 chisel", kernel: BEVEL_DIST_NORMAL_KERNEL, oldMSL: OLD_BEVEL_DIST_NORMAL_SHADER, oldHLSL: OLD_BEVEL_DIST_NORMAL_SHADER_HLSL, params: [1, 3, 2, 0], outputFormat: F16 },
    // filters/_innerEffect.ts
    { label: "innerEffectInvert offset=(3,-2)", kernel: INNER_INVERT_KERNEL, oldMSL: OLD_INNER_INVERT_SHADER, oldHLSL: OLD_INNER_INVERT_SHADER_HLSL, params: [3, -2, 0, 0] },
    { label: "innerEffectInvert offset=(0,0)", kernel: INNER_INVERT_KERNEL, oldMSL: OLD_INNER_INVERT_SHADER, oldHLSL: OLD_INNER_INVERT_SHADER_HLSL, params: [0, 0, 0, 0] },
    { label: "innerEffectComposite shadow opacity=0.75 choke=0.2", kernel: INNER_COMPOSITE_KERNEL, oldMSL: OLD_INNER_COMPOSITE_SHADER, oldHLSL: OLD_INNER_COMPOSITE_SHADER_HLSL, params: [0.75, 0.2, 0, 0], extraInputs: [stripeInput(), stripeInput(PARITY_W, PARITY_H, 3)] },
    { label: "innerEffectComposite glow opacity=1 choke=0", kernel: INNER_COMPOSITE_KERNEL, oldMSL: OLD_INNER_COMPOSITE_SHADER, oldHLSL: OLD_INNER_COMPOSITE_SHADER_HLSL, params: [1, 0, 1, 0], extraInputs: [stripeInput(), stripeInput(PARITY_W, PARITY_H, 3)] },
    { label: "innerEffectComposite effect-only opacity=0.5", kernel: INNER_COMPOSITE_KERNEL, oldMSL: OLD_INNER_COMPOSITE_SHADER, oldHLSL: OLD_INNER_COMPOSITE_SHADER_HLSL, params: [0.5, 0, 0, 1], extraInputs: [stripeInput(), stripeInput(PARITY_W, PARITY_H, 3)] },
    // filters/dropShadow/definition.ts
    { label: "dropShadowAlpha offset=(5.5,3.25) opacity=0.5 (bilinear)", kernel: SHADOW_ALPHA_KERNEL, oldMSL: OLD_SHADOW_ALPHA_SHADER, oldHLSL: OLD_SHADOW_ALPHA_SHADER_HLSL, params: [5.5, 3.25, 0.5, 0] },
    { label: "dropShadowAlpha offset=(-4,7) opacity=1 (out-of-bounds = 0)", kernel: SHADOW_ALPHA_KERNEL, oldMSL: OLD_SHADOW_ALPHA_SHADER, oldHLSL: OLD_SHADOW_ALPHA_SHADER_HLSL, params: [-4, 7, 1, 0] },
    { label: "dropShadowComposite color=(0.2,0.4,0.8) composite", kernel: SHADOW_COMPOSITE_KERNEL, oldMSL: OLD_SHADOW_COMPOSITE_SHADER, oldHLSL: OLD_SHADOW_COMPOSITE_SHADER_HLSL, params: [0.2, 0.4, 0.8, 0], extraInputs: [stripeInput()] },
    { label: "dropShadowComposite color=(0.9,0.1,0.3) shadow only", kernel: SHADOW_COMPOSITE_KERNEL, oldMSL: OLD_SHADOW_COMPOSITE_SHADER, oldHLSL: OLD_SHADOW_COMPOSITE_SHADER_HLSL, params: [0.9, 0.1, 0.3, 1], extraInputs: [stripeInput()] },
    // material/materialBlend/definition.ts
    { label: "materialBlendAlbedoMaskLerp opacity=0.6", kernel: ALBEDO_MASK_LERP_KERNEL, oldMSL: OLD_ALBEDO_MASK_LERP_SHADER, oldHLSL: OLD_ALBEDO_MASK_LERP_SHADER_HLSL, params: [0.6, 0, 0, 0], extraInputs: [stripeInput(), stripeInput(PARITY_W, PARITY_H, 2)] },
    { label: "materialBlendNormalRNM opacity=0.8", kernel: NORMAL_RNM_KERNEL, oldMSL: OLD_NORMAL_RNM_SHADER, oldHLSL: OLD_NORMAL_RNM_SHADER_HLSL, params: [0.8, 0, 0, 0], extraInputs: [stripeInput(), stripeInput(PARITY_W, PARITY_H, 2)] },
    // material/litPreview.ts (six channel inputs at t3..t8)
    { label: "materialLitPreview default light (3pi/4, pi/4, 1, 0.15)", kernel: MATERIAL_LIT_KERNEL, oldMSL: OLD_MATERIAL_LIT_SHADER_MSL, oldHLSL: OLD_MATERIAL_LIT_SHADER_HLSL, params: [3 * PI / 4, PI / 4, 1, 0.15], extraInputs: LIT_CHANNELS() },
    { label: "materialLitPreview low light (1.0, 0.3, 1.5, 0.3)", kernel: MATERIAL_LIT_KERNEL, oldMSL: OLD_MATERIAL_LIT_SHADER_MSL, oldHLSL: OLD_MATERIAL_LIT_SHADER_HLSL, params: [1.0, 0.3, 1.5, 0.3], extraInputs: LIT_CHANNELS() },
    // generators/splatterCircular/definition.ts
    { label: "splatterLumaToAlpha", kernel: LUMA_TO_ALPHA_KERNEL, oldMSL: OLD_LUMA_TO_ALPHA_SHADER, oldHLSL: OLD_LUMA_TO_ALPHA_SHADER_HLSL, params: [0, 0, 0, 0] },
    { label: "splatterDistanceIsoRemap isoOffset=0.3 span=0.2 at 16x16 (resampled)", kernel: DISTANCE_ISO_REMAP_KERNEL, oldMSL: OLD_DISTANCE_ISO_REMAP_SHADER, oldHLSL: OLD_DISTANCE_ISO_REMAP_SHADER_HLSL, params: [0.3, 0.2, 0, 0], width: 16, height: 16 },
    { label: "splatterDistanceIsoRemap isoOffset=0.5 span=0.1", kernel: DISTANCE_ISO_REMAP_KERNEL, oldMSL: OLD_DISTANCE_ISO_REMAP_SHADER, oldHLSL: OLD_DISTANCE_ISO_REMAP_SHADER_HLSL, params: [0.5, 0.1, 0, 0] },
    // generators/pattern/definition.ts (colours via userUniforms, 2 slots)
    { label: "pattern checkerboard scale=4", kernel: PATTERN_KERNEL, oldMSL: OLD_PATTERN_SHADER, oldHLSL: OLD_PATTERN_SHADER_HLSL, params: [0, 4, 0, 0.5], uniforms: PATTERN_COLORS },
    { label: "pattern stripes scale=6 angle=0.7 thickness=0.4", kernel: PATTERN_KERNEL, oldMSL: OLD_PATTERN_SHADER, oldHLSL: OLD_PATTERN_SHADER_HLSL, params: [1, 6, 0.7, 0.4], uniforms: PATTERN_COLORS },
    { label: "pattern dots scale=5 thickness=0.6", kernel: PATTERN_KERNEL, oldMSL: OLD_PATTERN_SHADER, oldHLSL: OLD_PATTERN_SHADER_HLSL, params: [2, 5, 0, 0.6], uniforms: PATTERN_COLORS },
    { label: "pattern grid scale=3 thickness=0.3", kernel: PATTERN_KERNEL, oldMSL: OLD_PATTERN_SHADER, oldHLSL: OLD_PATTERN_SHADER_HLSL, params: [3, 3, 0, 0.3], uniforms: PATTERN_COLORS },
]

function casesFor(dialect: "msl" | "hlsl"): KernelParityCase[] {
    return SWEEP.map(c => ({
        label: c.label,
        oldSource: dialect === "msl" ? c.oldMSL : c.oldHLSL,
        newSource: dialect === "msl" ? c.kernel.msl : c.kernel.hlsl,
        params: c.params,
        uniforms: c.uniforms,
        extraInputs: c.extraInputs,
        outputFormat: c.outputFormat,
        width: c.width,
        height: c.height,
    }))
}

const CASES_MSL = casesFor("msl")
const CASES_HLSL = casesFor("hlsl")

// Multi-pass chains: the retired pass and the emitted pass swapped into the
// same representative sequence. Pinned per pass (CCL seed / step, JFA seed /
// step / remap / bevel normal) with the real ping-pong formats.

interface Pass {
    /** [retired source, emitted source]; the chain is run once with each. */
    sources: [string, string]
    params: Params4
    outputFormat?: number
    /** Extra input ids (slots t3+). */
    extra?: string[]
}

/** Run `passes` in sequence from `inputId`, picking `sources[pick]` for each,
 *  and return the final RGBA8 readback. Intermediates are released. */
function runChain(inputId: string, passes: Pass[], pick: 0 | 1): Uint8Array {
    let prev = inputId
    let owned = false
    let out: Uint8Array | null = null
    for (let i = 0; i < passes.length; i++) {
        const p = passes[i]
        const res = gpu().compileAndRunShader!(
            p.sources[pick], prev, PARITY_W, PARITY_H,
            p.params[0], p.params[1], p.params[2], p.params[3],
            p.extra && p.extra.length ? p.extra : undefined, undefined, p.outputFormat,
        )
        if (owned) gpu().releaseTexture(prev)
        if (!res || !res.textureId) throw new Error(`chain pass ${i}: shader failed: ${res?.error ?? "no result"}`)
        prev = res.textureId
        owned = true
        if (i === passes.length - 1) {
            const rb = gpu().readbackTexture!(prev)
            gpu().releaseTexture(prev)
            if (!rb) throw new Error(`chain pass ${i}: readback failed`)
            out = rb.data
        }
    }
    if (!out) throw new Error("empty chain")
    return out
}

function same(src: string): [string, string] { return [src, src] }

/** One chain test: every pass runs the emitted source except `swapIndex`,
 *  which runs the retired source in run A and the emitted source in run B. */
function chainTest(label: string, build: () => Pass[]): void {
    test(`${label}: retired pass vs emitted pass inside the chain`, () => {
        const passes = build()
        const swapped = passes.filter(p => p.sources[0] !== p.sources[1])
        expect(swapped.length).toBe(1)
        const inputId = gpu().createTextureFromRGBA(gradientInput(), PARITY_W, PARITY_H)
        expect(inputId.length).toBeGreaterThan(0)
        try {
            const a = runChain(inputId, passes, 0)
            const b = runChain(inputId, passes, 1)
            expect(a.length).toBe(PARITY_W * PARITY_H * 4)
            expectByteIdentical(label, a, b)
        } finally {
            gpu().releaseTexture(inputId)
        }
    })
}

function runChainCases(dialect: "msl" | "hlsl"): void {
    const src = (k: FilterKernel) => (dialect === "msl" ? k.msl : k.hlsl)
    const old = (msl: string, hlsl: string) => (dialect === "msl" ? msl : hlsl)

    const jfaSeed = (mode: number, swap: boolean): Pass => ({
        sources: swap ? [old(OLD_JFA_SEED_SHADER, OLD_JFA_SEED_SHADER_HLSL), src(JFA_SEED_KERNEL)] : same(src(JFA_SEED_KERNEL)),
        params: [0.5, mode, 0, 0], outputFormat: F32,
    })
    const jfaStep = (step: number, swap: boolean): Pass => ({
        sources: swap ? [old(OLD_JFA_STEP_SHADER, OLD_JFA_STEP_SHADER_HLSL), src(JFA_STEP_KERNEL)] : same(src(JFA_STEP_KERNEL)),
        params: [step, 0, 0, 0], outputFormat: F32,
    })
    const jfaRemap = (mode: number, swap: boolean): Pass => ({
        sources: swap ? [old(OLD_JFA_DISTANCE_REMAP_SHADER, OLD_JFA_DISTANCE_REMAP_SHADER_HLSL), src(JFA_DISTANCE_REMAP_KERNEL)] : same(src(JFA_DISTANCE_REMAP_KERNEL)),
        params: [12, mode, 0, 0], outputFormat: F16,
    })
    // JFA+1 sequence for a 32px square: 16, 8, 4, 2, 1, 1.
    const jfaSteps = (swapAt: number): Pass[] => [16, 8, 4, 2, 1, 1].map((s, i) => jfaStep(s, i === swapAt))
    chainTest("jfaSeed inside (SEED -> steps -> remap)", () => [jfaSeed(0, true), ...jfaSteps(-1), jfaRemap(0, false)])
    chainTest("jfaSeed outside (SEED -> steps -> remap)", () => [jfaSeed(1, true), ...jfaSteps(-1), jfaRemap(0, false)])
    chainTest("jfaStep step=16 first pass (seed -> STEP -> steps -> remap)", () => [jfaSeed(0, false), ...jfaSteps(0), jfaRemap(0, false)])
    chainTest("jfaStep step=1 JFA+1 pass (seed -> steps -> STEP -> remap)", () => [jfaSeed(0, false), ...jfaSteps(5), jfaRemap(0, false)])
    chainTest("jfaDistanceRemap linear (seed -> steps -> REMAP)", () => [jfaSeed(0, false), ...jfaSteps(-1), jfaRemap(0, true)])
    chainTest("jfaDistanceRemap rounded (seed -> steps -> REMAP)", () => [jfaSeed(0, false), ...jfaSteps(-1), jfaRemap(1, true)])
    chainTest("jfaDistanceRemap chisel (seed -> steps -> REMAP)", () => [jfaSeed(0, false), ...jfaSteps(-1), jfaRemap(2, true)])

    // Bevel normal reads the seed field at t0 and the ORIGINAL mask at t3.
    test("jfaBevelNormal (seed -> steps -> BEVEL NORMAL with the mask at t3)", () => {
        const inputId = gpu().createTextureFromRGBA(gradientInput(), PARITY_W, PARITY_H)
        expect(inputId.length).toBeGreaterThan(0)
        try {
            for (const mode of [0, 1, 2]) {
                const passes: Pass[] = [jfaSeed(0, false), ...jfaSteps(-1), {
                    sources: [old(OLD_JFA_BEVEL_NORMAL_SHADER, OLD_JFA_BEVEL_NORMAL_SHADER_HLSL), src(JFA_BEVEL_NORMAL_KERNEL)],
                    params: [10, 0.5, 1.5, mode], outputFormat: F16, extra: [inputId],
                }]
                const a = runChain(inputId, passes, 0)
                const b = runChain(inputId, passes, 1)
                expect(a.length).toBe(PARITY_W * PARITY_H * 4)
                expectByteIdentical(`jfaBevelNormal mode=${mode}`, a, b)
            }
        } finally {
            gpu().releaseTexture(inputId)
        }
    })
}

// Mac: old MSL vs emitted MSL

describeIf(!isWindowsPlatform() && isGPUAvailable(), "kernel sweep A: MSL parity", () => {
    runKernelParityCases("msl", CASES_MSL)
    runChainCases("msl")
}, { platformGated: magerie.platform !== "macos" })

// Windows: old HLSL vs emitted HLSL (runs on the Windows box)

describeIf(isWindowsPlatform() && isGPUAvailable(), "kernel sweep A: HLSL parity", () => {
    runKernelParityCases("hlsl", CASES_HLSL)
    runChainCases("hlsl")
}, { platformGated: magerie.platform !== "windows" })

// Dialect hygiene of the emitted text (no GPU needed)

describe("kernel sweep A: emitted text keeps the native contract", () => {
    const KERNELS: FilterKernel[] = [
        FILL_MASK_KERNEL, GAUSSIAN_KERNEL,
        JFA_SEED_KERNEL, JFA_STEP_KERNEL, JFA_DISTANCE_REMAP_KERNEL, JFA_BEVEL_NORMAL_KERNEL,
        BEVEL_DIST_HEIGHT_KERNEL, BEVEL_DIST_NORMAL_KERNEL,
        INNER_INVERT_KERNEL, INNER_COMPOSITE_KERNEL,
        SHADOW_ALPHA_KERNEL, SHADOW_COMPOSITE_KERNEL,
        ALBEDO_MASK_LERP_KERNEL, NORMAL_RNM_KERNEL, MATERIAL_LIT_KERNEL,
        LUMA_TO_ALPHA_KERNEL, DISTANCE_ISO_REMAP_KERNEL, PATTERN_KERNEL,
    ]

    test("eighteen kernels, each with a distinct name", () => {
        expect(KERNELS.length).toBe(18)
        expect(new Set(KERNELS.map(k => k.name)).size).toBe(18)
        // Every kernel has at least one single-dispatch parity case above.
        for (const k of KERNELS) {
            expect(SWEEP.some(c => c.kernel === k)).toBe(true)
        }
    })

    for (const k of KERNELS) {
        test(`${k.name}: hlsl has the D3D11 entry point, threadgroup and slots, and no MSL-only tokens`, () => {
            expect(k.hlsl).toContain("[numthreads(8, 8, 1)]")
            expect(k.hlsl).toContain("void shaderMain(")
            expect(k.hlsl).toContain("register(u0)")
            expect(k.hlsl).toContain("register(t0)")
            expect(k.hlsl).toContain("register(b0)")
            expect(k.hlsl).toContain("SV_DispatchThreadID")
            for (const tok of ["[[", "metal_stdlib", ".read(", "get_width", "kernel void"]) {
                expect(k.hlsl.includes(tok)).toBe(false)
            }
        })

        test(`${k.name}: msl has the Metal entry point and slots, and no HLSL-only tokens`, () => {
            expect(k.msl).toContain("kernel void shaderMain(")
            expect(k.msl).toContain("[[texture(0)]]")
            expect(k.msl).toContain("[[texture(2)]]")
            expect(k.msl).toContain("[[buffer(0)]]")
            expect(k.msl).toContain("[[thread_position_in_grid]]")
            for (const tok of ["register(", "numthreads", "SV_DispatchThreadID", "GetDimensions", ".Load("]) {
                expect(k.msl.includes(tok)).toBe(false)
            }
        })

        test(`${k.name}: both dialects carry the bounds check and the body markers`, () => {
            for (const src of [k.msl, k.hlsl]) {
                expect(src).toContain("if (gid.x >= _outW || gid.y >= _outH) return;")
                expect(src).toContain("// === KERNEL BODY ===")
                expect(src).toContain("WRITE_OUTPUT(")
            }
            expect(k.forPlatform()).toBe(isWindowsPlatform() ? k.hlsl : k.msl)
        })
    }

    test("extra-input slots are declared only where the body reads them", () => {
        expect(INNER_COMPOSITE_KERNEL.msl).toContain("[[texture(4)]]")
        expect(INNER_COMPOSITE_KERNEL.hlsl).toContain("register(t4)")
        expect(MATERIAL_LIT_KERNEL.msl).toContain("[[texture(8)]]")
        expect(MATERIAL_LIT_KERNEL.hlsl).toContain("register(t8)")
        expect(SHADOW_COMPOSITE_KERNEL.msl).toContain("[[texture(3)]]")
        expect(SHADOW_COMPOSITE_KERNEL.msl.includes("[[texture(4)]]")).toBe(false)
        expect(GAUSSIAN_KERNEL.msl.includes("[[texture(3)]]")).toBe(false)
        expect(GAUSSIAN_KERNEL.hlsl.includes("register(t3)")).toBe(false)
    })

    test("pattern declares the two-slot uniforms blob; no other sweep kernel does", () => {
        expect(PATTERN_KERNEL.msl).toContain("[[buffer(1)]]")
        expect(PATTERN_KERNEL.hlsl).toContain("float4 uniforms[2]")
        for (const k of KERNELS) {
            if (k === PATTERN_KERNEL) continue
            expect(k.hlsl.includes("register(b1)")).toBe(false)
        }
    })

    test("preludes are emitted at file scope in both dialects, with the sweep macros expanded per dialect", () => {
        for (const k of [FILL_MASK_KERNEL, JFA_SEED_KERNEL, JFA_BEVEL_NORMAL_KERNEL, SHADOW_ALPHA_KERNEL, NORMAL_RNM_KERNEL, LUMA_TO_ALPHA_KERNEL]) {
            for (const src of [k.msl, k.hlsl]) {
                expect(src).toContain("// === KERNEL PRELUDE ===")
                expect(src.indexOf("// === END KERNEL PRELUDE ===")).toBeLessThan(src.indexOf("shaderMain("))
            }
        }
        // The luma helper is the shared Rec.601 text in both dialects.
        for (const src of [JFA_SEED_KERNEL.msl, JFA_SEED_KERNEL.hlsl]) {
            expect(src).toContain("dot(rgb, float3(0.299, 0.587, 0.114))")
        }
        // TEX_READ_T / READ_TEX resolve to each dialect's texture API.
        expect(SHADOW_ALPHA_KERNEL.msl).toContain("#define TEX_READ_T texture2d<float, access::read>")
        expect(SHADOW_ALPHA_KERNEL.hlsl).toContain("#define TEX_READ_T Texture2D<float4>")
        expect(SHADOW_ALPHA_KERNEL.hlsl).toContain("#define READ_TEX(_t, _g) _t.Load(int3(int2(_g), 0))")
        // LOOP is [loop] on HLSL and nothing on MSL.
        expect(JFA_STEP_KERNEL.hlsl).toContain("#define LOOP [loop]")
        expect(JFA_STEP_KERNEL.msl).toContain("#define LOOP\n")
        // INPUT_N_DIMS expands to the extra input's size query.
        expect(MATERIAL_LIT_KERNEL.msl).toContain("inTex##_n.get_width()")
        expect(MATERIAL_LIT_KERNEL.hlsl).toContain("inTex##_n.GetDimensions(_w, _h)")
    })
})
