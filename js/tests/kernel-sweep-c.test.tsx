// Single-source node kernels (js/src/nodes/_kernel.ts), sweep batch C:
// gradientMap (alpha keyer), histogramRange, histogramScan, luminance,
// multiDirectionalWarp, nonUniformBlur, normalCombine, normalMap, pixelate,
// resize (nearest), slopeBlur, tonemap.
//
// Each node used to ship two hand-written string constants (MSL + HLSL).
// Those retired sources are kept VERBATIM below as the reference: the emitted
// `kernel.msl` must produce byte-identical pixels to the old MSL on Mac, and
// the emitted `kernel.hlsl` byte-identical pixels to the old HLSL on Windows
// (that block is platform-gated here and runs on the Windows box). A third,
// GPU-free block pins the dialect hygiene of the emitted text.
//
// Harness: js/tests/test-helpers/kernelParity.ts (runKernelParityCases).

import { describe, describeIf, test, expect } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { isWindowsPlatform } from "../src/utils"
import type { FilterKernel } from "../src/nodes/_kernel"
import { LUMA_PRELUDE_MSL, LUMA_PRELUDE_HLSL } from "../src/nodes/_luma"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import { runKernelParityCases, stripeInput, type KernelParityCase } from "./test-helpers/kernelParity"
import { GRADIENT_ALPHA_KERNEL } from "../src/nodes/filters/gradientMap/definition"
import { HISTOGRAM_RANGE_KERNEL } from "../src/nodes/filters/histogramRange/definition"
import { HISTOGRAM_SCAN_KERNEL } from "../src/nodes/filters/histogramScan/definition"
import { LUMINANCE_KERNEL } from "../src/nodes/filters/luminance/definition"
import { MULTI_DIRECTIONAL_WARP_KERNEL } from "../src/nodes/filters/multiDirectionalWarp/definition"
import { NON_UNIFORM_BLUR_KERNEL } from "../src/nodes/filters/nonUniformBlur/definition"
import { NORMAL_COMBINE_KERNEL } from "../src/nodes/filters/normalCombine/definition"
import { NORMAL_MAP_KERNEL } from "../src/nodes/filters/normalMap/definition"
import { PIXELATE_KERNEL } from "../src/nodes/filters/pixelate/definition"
import { NEAREST_RESIZE_KERNEL } from "../src/nodes/filters/resize/definition"
import { SLOPE_BLUR_KERNEL } from "../src/nodes/filters/slopeBlur/definition"
import { TONEMAP_KERNEL } from "../src/nodes/filters/tonemap/definition"

// Retired hand-written sources (verbatim from the definitions before the
// conversion; the two module-private caps they interpolated, MAX_COUNT_HARD_CAP
// = 12 and MAX_RADIUS_HARD_CAP = 32, are inlined as the literals they were).
// Do not edit: they are the reference the emitter is pinned to.

const OLD_GRADIENT_ALPHA_MSL = `\
#include <metal_stdlib>
using namespace metal;
kernel void shaderMain(
    texture2d<float, access::read>  inTex  [[texture(0)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::read>  srcTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    uint w = outTex.get_width(); uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;
    float4 g = inTex.read(gid);
    float4 s = srcTex.read(gid);
    float a = (params.x < 0.5) ? dot(s.rgb, float3(0.299, 0.587, 0.114)) : s.a;
    // Premultiplied out: the compositor (Blend normal, the board) reads every
    // image as premultiplied, so a straight (g.rgb, 0) foot bled the ramp's
    // low colour through as a flood - the dark-red matte of the fire fixture.
    outTex.write(float4(g.rgb * a, a), gid);
}
`

const OLD_GRADIENT_ALPHA_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
Texture2D<float4>   srcTex : register(t3);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h; outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float4 g = inTex.Load(int3(gid.xy, 0));
    float4 s = srcTex.Load(int3(gid.xy, 0));
    float a = (params.x < 0.5) ? dot(s.rgb, float3(0.299, 0.587, 0.114)) : s.a;
    outTex[gid.xy] = float4(g.rgb * a, a);   // premultiplied, twin of the MSL note
}
`

const OLD_HISTOGRAM_RANGE_MSL = `\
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
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Floor the range at a tiny epsilon so range=0 produces a binary
    // mask (essentially a hard threshold at position) rather than a
    // divide-by-zero NaN.
    float range = max(params.x, 1e-5);
    float position = clamp(params.y, 0.0, 1.0);

    float lo = position - range * 0.5;

    // Luma (Rec.601). HistogramRange treats colour input as brightness.
    float3 rgb = inTexSampled.sample(samp, uv).rgb;
    float v = luma(rgb);

    float t = clamp((v - lo) / range, 0.0, 1.0);

    outTex.write(float4(t, t, t, 1.0), gid);
}
`

const OLD_HISTOGRAM_RANGE_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float range = max(params.x, 1e-5);
    float position = clamp(params.y, 0.0, 1.0);
    float lo = position - range * 0.5;

    float3 rgb = inTexSampled.SampleLevel(samp, uv, 0).rgb;
    float v = luma(rgb);

    float t = clamp((v - lo) / range, 0.0, 1.0);
    outTex[gid.xy] = float4(t, t, t, 1.0);
}
`

const OLD_HISTOGRAM_SCAN_MSL = `\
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
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    float position = clamp(params.x, 0.0, 1.0);
    float contrast = clamp(params.y, 0.0, 1.0);

    // Luma (Rec.601). HistogramScan treats colour input as brightness.
    float3 rgb = inTexSampled.sample(samp, uv).rgb;
    float v = luma(rgb);

    // Half-width of the smoothstep transition. Floor at tiny epsilon so
    // contrast=1 produces a binary mask without divide-by-zero.
    float halfWidth = max((1.0 - contrast) * 0.5, 1e-5);
    float lo = position - halfWidth;
    float hi = position + halfWidth;
    float t = smoothstep(lo, hi, v);

    outTex.write(float4(t, t, t, 1.0), gid);
}
`

const OLD_HISTOGRAM_SCAN_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float position = clamp(params.x, 0.0, 1.0);
    float contrast = clamp(params.y, 0.0, 1.0);

    float3 rgb = inTexSampled.SampleLevel(samp, uv, 0).rgb;
    float v = luma(rgb);

    float halfWidth = max((1.0 - contrast) * 0.5, 1e-5);
    float lo = position - halfWidth;
    float hi = position + halfWidth;
    float t = smoothstep(lo, hi, v);

    outTex[gid.xy] = float4(t, t, t, 1.0);
}
`

const OLD_LUMINANCE_MSL = `\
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

    float4 px = inTex.read(gid);
    int method = int(params.x + 0.5);

    float y;
    if (method == 1) {
        y = dot(px.rgb, float3(0.299, 0.587, 0.114));
    } else if (method == 2) {
        y = (px.r + px.g + px.b) / 3.0;
    } else if (method == 3) {
        y = max(max(px.r, px.g), px.b);
    } else if (method == 4) {
        y = min(min(px.r, px.g), px.b);
    } else {
        y = dot(px.rgb, float3(0.2126, 0.7152, 0.0722));  // rec709 default
    }

    outTex.write(float4(y, y, y, px.a), gid);
}
`

const OLD_LUMINANCE_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float4 px = inTex.Load(int3(gid.xy, 0));
    int method = int(params.x + 0.5);

    float y;
    if (method == 1) {
        y = dot(px.rgb, float3(0.299, 0.587, 0.114));
    } else if (method == 2) {
        y = (px.r + px.g + px.b) / 3.0;
    } else if (method == 3) {
        y = max(max(px.r, px.g), px.b);
    } else if (method == 4) {
        y = min(min(px.r, px.g), px.b);
    } else {
        y = dot(px.rgb, float3(0.2126, 0.7152, 0.0722));
    }
    outTex[gid.xy] = float4(y, y, y, px.a);
}
`

const OLD_MULTI_DIRECTIONAL_WARP_MSL = `\
#include <metal_stdlib>
using namespace metal;

constant int MAX_PASSES = 12;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> mapTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    int count = clamp(int(params.x), 1, MAX_PASSES);
    float intensity = params.y;
    float angleOffsetRad = params.z;

    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Walk the uv through 'count' passes; each pass uses its own
    // direction and reads the displacement magnitude from the map.
    float2 walkedUv = uv;
    for (int i = 0; i < MAX_PASSES; i++) {
        if (i >= count) break;
        float angle = angleOffsetRad + (float(i) / float(count)) * (2.0 * 3.14159265359);
        float2 dir = float2(cos(angle), sin(angle));
        float mapValue = mapTex.sample(samp, walkedUv).r;
        walkedUv += dir * intensity * mapValue * texel;
    }

    outTex.write(inTexSampled.sample(samp, walkedUv), gid);
}
`

const OLD_MULTI_DIRECTIONAL_WARP_HLSL = `\
static const int MAX_PASSES = 12;
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
Texture2D<float4>   mapTex       : register(t3);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int count = clamp(int(params.x), 1, MAX_PASSES);
    float intensity = params.y;
    float angleOffsetRad = params.z;

    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float2 walkedUv = uv;
    [loop] for (int i = 0; i < MAX_PASSES; i++) {
        if (i >= count) break;
        float angle = angleOffsetRad + (float(i) / float(count)) * (2.0 * 3.14159265359);
        float2 dir = float2(cos(angle), sin(angle));
        float mapValue = mapTex.SampleLevel(samp, walkedUv, 0).r;
        walkedUv += dir * intensity * mapValue * texel;
    }

    outTex[gid.xy] = inTexSampled.SampleLevel(samp, walkedUv, 0);
}
`

const OLD_NON_UNIFORM_BLUR_MSL = `\
#include <metal_stdlib>
using namespace metal;

constant int MAX_RADIUS = 32;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> radiusMap [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float maxRadius = params.x;
    float intensity = params.y;

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));

    float mapValue = radiusMap.sample(samp, uv).r;
    float r = mapValue * maxRadius * intensity;
    r = clamp(r, 0.0, float(MAX_RADIUS));
    int rInt = int(ceil(r));

    if (rInt <= 0) {
        // Radius collapses below a pixel -- pass through.
        outTex.write(inTexSampled.sample(samp, uv), gid);
        return;
    }

    // Box blur. Equal-weight average over the [-rInt, +rInt] square.
    float4 sum = float4(0.0);
    float count = 0.0;
    for (int dy = -MAX_RADIUS; dy <= MAX_RADIUS; dy++) {
        if (dy < -rInt || dy > rInt) continue;
        for (int dx = -MAX_RADIUS; dx <= MAX_RADIUS; dx++) {
            if (dx < -rInt || dx > rInt) continue;
            float2 offset = float2(float(dx), float(dy)) * texel;
            sum += inTexSampled.sample(samp, uv + offset);
            count += 1.0;
        }
    }
    outTex.write(sum / count, gid);
}
`

const OLD_NON_UNIFORM_BLUR_HLSL = `\
static const int MAX_RADIUS = 32;
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
Texture2D<float4>   radiusMap    : register(t3);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float maxRadius = params.x;
    float intensity = params.y;

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));

    float mapValue = radiusMap.SampleLevel(samp, uv, 0).r;
    float r = mapValue * maxRadius * intensity;
    r = clamp(r, 0.0, float(MAX_RADIUS));
    int rInt = int(ceil(r));

    if (rInt <= 0) {
        outTex[gid.xy] = inTexSampled.SampleLevel(samp, uv, 0);
        return;
    }

    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    float count = 0.0;
    [loop] for (int dy = -MAX_RADIUS; dy <= MAX_RADIUS; dy++) {
        if (dy < -rInt || dy > rInt) continue;
        [loop] for (int dx = -MAX_RADIUS; dx <= MAX_RADIUS; dx++) {
            if (dx < -rInt || dx > rInt) continue;
            float2 offset = float2(float(dx), float(dy)) * texel;
            sum += inTexSampled.SampleLevel(samp, uv + offset, 0);
            count += 1.0;
        }
    }
    outTex[gid.xy] = sum / count;
}
`

const OLD_NORMAL_COMBINE_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> detailTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float weight = clamp(params.x, 0.0, 1.0);

    float2 uv = (float2(gid) + 0.5) / float2(w, h);
    float4 base = inTexSampled.sample(samp, uv);
    float4 detailRaw = detailTex.sample(samp, uv);

    // Lerp detail toward flat normal (0.5, 0.5, 1.0) by (1 - weight).
    // weight=0 -> detail is flat -> combine returns base. weight=1 ->
    // detail is at full strength.
    float3 flat = float3(0.5, 0.5, 1.0);
    float3 detail = mix(flat, detailRaw.rgb, weight);

    // Whiteout blend (Barré-Brisebois & Hill 2012).
    float3 t = base.rgb * float3(2.0, 2.0, 2.0) + float3(-1.0, -1.0, 0.0);
    float3 u = detail * float3(-2.0, -2.0, 2.0) + float3(1.0, 1.0, -1.0);
    float3 r = normalize(t * dot(t, u) - u * t.z);
    float3 outRgb = r * 0.5 + 0.5;

    outTex.write(float4(outRgb, base.a), gid);
}
`

const OLD_NORMAL_COMBINE_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
Texture2D<float4>   detailTex    : register(t3);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float weight = clamp(params.x, 0.0, 1.0);

    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);
    float4 base = inTexSampled.SampleLevel(samp, uv, 0);
    float4 detailRaw = detailTex.SampleLevel(samp, uv, 0);

    float3 flatN = float3(0.5, 0.5, 1.0);
    float3 detail = lerp(flatN, detailRaw.rgb, weight);

    float3 t = base.rgb * float3(2.0, 2.0, 2.0) + float3(-1.0, -1.0, 0.0);
    float3 u = detail * float3(-2.0, -2.0, 2.0) + float3(1.0, 1.0, -1.0);
    float3 r = normalize(t * dot(t, u) - u * t.z);
    float3 outRgb = r * 0.5 + 0.5;

    outTex[gid.xy] = float4(outRgb, base.a);
}
`

const OLD_NORMAL_MAP_MSL = `\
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

    float strength = params.x;
    float flipY = params.y;

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Sample 3x3 neighborhood luminance
    float tl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x, -texel.y)).rgb);
    float t  = luma(inTexSampled.sample(linearSampler, uv + float2(       0, -texel.y)).rgb);
    float tr = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x, -texel.y)).rgb);
    float l  = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x,        0)).rgb);
    float r  = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x,        0)).rgb);
    float bl = luma(inTexSampled.sample(linearSampler, uv + float2(-texel.x,  texel.y)).rgb);
    float b  = luma(inTexSampled.sample(linearSampler, uv + float2(       0,  texel.y)).rgb);
    float br = luma(inTexSampled.sample(linearSampler, uv + float2( texel.x,  texel.y)).rgb);

    // Sobel operator
    float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);

    // Flip Y for DirectX convention if requested
    float ySign = flipY > 0.5 ? 1.0 : -1.0;

    float3 normal = normalize(float3(-dx * strength, ySign * dy * strength, 1.0));

    // Map [-1,1] to [0,1] for storage
    outTex.write(float4(normal * 0.5 + 0.5, 1.0), gid);
}
`

const OLD_NORMAL_MAP_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };
${LUMA_PRELUDE_HLSL}
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    float strength = params.x;
    float flipY = params.y;

    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float tl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x, -texel.y), 0).rgb);
    float t  = luma(inTexSampled.SampleLevel(samp, uv + float2(     0.0, -texel.y), 0).rgb);
    float tr = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x, -texel.y), 0).rgb);
    float l  = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x,      0.0), 0).rgb);
    float r  = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x,      0.0), 0).rgb);
    float bl = luma(inTexSampled.SampleLevel(samp, uv + float2(-texel.x,  texel.y), 0).rgb);
    float b  = luma(inTexSampled.SampleLevel(samp, uv + float2(     0.0,  texel.y), 0).rgb);
    float br = luma(inTexSampled.SampleLevel(samp, uv + float2( texel.x,  texel.y), 0).rgb);

    float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);

    float ySign = flipY > 0.5 ? 1.0 : -1.0;
    float3 normal = normalize(float3(-dx * strength, ySign * dy * strength, 1.0));
    outTex[gid.xy] = float4(normal * 0.5 + 0.5, 1.0);
}
`

const OLD_PIXELATE_MSL = `\
#include <metal_stdlib>
using namespace metal;

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    float blockSize = params.x;

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    // Find block center
    float bx = floor(float(gid.x) / blockSize) * blockSize + blockSize * 0.5;
    float by = floor(float(gid.y) / blockSize) * blockSize + blockSize * 0.5;

    // Clamp to image bounds
    bx = min(bx, float(w) - 0.5);
    by = min(by, float(h) - 0.5);

    // Sample at block center (normalized coords)
    float2 uv = float2(bx, by) / float2(w, h);
    float4 color = inTexSampled.sample(sampler(coord::normalized, address::clamp_to_edge, filter::linear), uv);
    outTex.write(color, gid);
}
`

const OLD_PIXELATE_HLSL = `\
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
SamplerState        samp         : register(s0);
RWTexture2D<float4> outTex       : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    float blockSize = params.x;
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float bx = floor(float(gid.x) / blockSize) * blockSize + blockSize * 0.5;
    float by = floor(float(gid.y) / blockSize) * blockSize + blockSize * 0.5;
    bx = min(bx, float(w) - 0.5);
    by = min(by, float(h) - 0.5);

    float2 uv = float2(bx, by) / float2(w, h);
    float4 color = inTexSampled.SampleLevel(samp, uv, 0);
    outTex[gid.xy] = color;
}
`

const OLD_NEAREST_RESIZE_MSL = `\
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
    uint srcW = inTex.get_width();
    uint srcH = inTex.get_height();
    uint sx = min(uint(round(float(gid.x) * float(srcW) / float(w))), srcW - 1);
    uint sy = min(uint(round(float(gid.y) * float(srcH) / float(h))), srcH - 1);
    outTex.write(inTex.read(uint2(sx, sy)), gid);
}
`

const OLD_NEAREST_RESIZE_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);
cbuffer Params : register(b0) { float4 params; };
[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;
    uint srcW, srcH;
    inTex.GetDimensions(srcW, srcH);
    uint sx = min(uint(round(float(gid.x) * float(srcW) / float(w))), srcW - 1);
    uint sy = min(uint(round(float(gid.y) * float(srcH) / float(h))), srcH - 1);
    outTex[gid.xy] = inTex.Load(int3(sx, sy, 0));
}
`

const OLD_SLOPE_BLUR_MSL = `\
#include <metal_stdlib>
using namespace metal;

// Bounded loop count so the Metal compiler can unroll the inner loop.
// 64 samples is plenty for typical SD-parity content (SD's max is 32);
// raising this is a cheap recompile if grass-blade detail ever wants
// more.
constant int MAX_SAMPLES = 64;

// Sobel 3x3 on the slope map's red channel at an arbitrary UV. Wrapped
// as a helper because the iterative walk needs it called once per
// sample at the current walked position.
static inline float2 slopeGradient(
    texture2d<float, access::sample> slopeTex,
    sampler samp,
    float2 uv,
    float2 texel
) {
    float tl = slopeTex.sample(samp, uv + float2(-texel.x, -texel.y)).r;
    float t  = slopeTex.sample(samp, uv + float2(       0, -texel.y)).r;
    float tr = slopeTex.sample(samp, uv + float2( texel.x, -texel.y)).r;
    float l  = slopeTex.sample(samp, uv + float2(-texel.x,        0)).r;
    float r  = slopeTex.sample(samp, uv + float2( texel.x,        0)).r;
    float bl = slopeTex.sample(samp, uv + float2(-texel.x,  texel.y)).r;
    float b  = slopeTex.sample(samp, uv + float2(       0,  texel.y)).r;
    float br = slopeTex.sample(samp, uv + float2( texel.x,  texel.y)).r;
    float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
    return float2(dx, dy);
}

kernel void shaderMain(
    texture2d<float, access::read> inTex [[texture(0)]],
    texture2d<float, access::sample> inTexSampled [[texture(1)]],
    texture2d<float, access::write> outTex [[texture(2)]],
    texture2d<float, access::sample> slopeTex [[texture(3)]],
    constant float4& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    constexpr sampler samp(coord::normalized, address::clamp_to_edge, filter::linear);

    uint w = outTex.get_width();
    uint h = outTex.get_height();
    if (gid.x >= w || gid.y >= h) return;

    float intensity = params.x;
    int samples = clamp(int(params.y), 1, MAX_SAMPLES);
    int mode = int(params.z);

    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid) + 0.5) / float2(w, h);

    // Per-step distance in UV space. intensity is in source pixels;
    // divide by (samples - 1) so the last sample lands exactly
    // intensity pixels from the start. samples=1 collapses to a single
    // central sample (no walk).
    float stepPx = intensity / float(max(samples - 1, 1));
    float2 stepScale = texel * stepPx;

    // Walk state. Re-sample the slope gradient at the CURRENT walked
    // position on each iteration so the path curves with the slope's
    // local gradient field (the canonical SD iterative-warp algorithm).
    float2 walkedUv = uv;

    // Accumulator seeded per mode.
    float4 acc;
    if (mode == 1) acc = float4(0.0);          // max
    else if (mode == 2) acc = float4(1.0);     // min
    else acc = float4(0.0);                    // blur (sum)

    for (int i = 0; i < MAX_SAMPLES; i++) {
        if (i >= samples) break;

        // Sample source at the current walked position. i=0 reads
        // exactly the starting pixel, which is what users expect when
        // intensity = 0 (output = source untouched).
        float4 c = inTexSampled.sample(samp, walkedUv);
        if (mode == 1) {
            acc = max(acc, c);
        } else if (mode == 2) {
            acc = min(acc, c);
        } else {
            acc += c;
        }

        // Advance: gradient at the current position, normalised,
        // stepped by stepPx pixels. Flat regions (zero gradient) hold
        // position so subsequent samples just re-read the same pixel;
        // mean-mode harmlessly averages identical pixels back to
        // themselves, max / min do the same. No need for the early-out
        // the straight-line version had.
        float2 grad = slopeGradient(slopeTex, samp, walkedUv, texel);
        float gradLen = length(grad);
        if (gradLen > 1e-6) {
            grad /= gradLen;
            walkedUv += grad * stepScale;
        }
    }

    if (mode == 0) {
        acc /= float(samples);
    }

    outTex.write(acc, gid);
}
`

const OLD_SLOPE_BLUR_HLSL = `\
static const int MAX_SAMPLES = 64;
Texture2D<float4>   inTex        : register(t0);
Texture2D<float4>   inTexSampled : register(t1);
RWTexture2D<float4> outTex       : register(u0);
Texture2D<float4>   slopeTex     : register(t3);
SamplerState        samp         : register(s0);
cbuffer Params : register(b0) { float4 params; };

float2 slopeGradient(float2 uv, float2 texel) {
    float tl = slopeTex.SampleLevel(samp, uv + float2(-texel.x, -texel.y), 0).r;
    float t  = slopeTex.SampleLevel(samp, uv + float2(     0.0, -texel.y), 0).r;
    float tr = slopeTex.SampleLevel(samp, uv + float2( texel.x, -texel.y), 0).r;
    float l  = slopeTex.SampleLevel(samp, uv + float2(-texel.x,      0.0), 0).r;
    float r  = slopeTex.SampleLevel(samp, uv + float2( texel.x,      0.0), 0).r;
    float bl = slopeTex.SampleLevel(samp, uv + float2(-texel.x,  texel.y), 0).r;
    float b  = slopeTex.SampleLevel(samp, uv + float2(     0.0,  texel.y), 0).r;
    float br = slopeTex.SampleLevel(samp, uv + float2( texel.x,  texel.y), 0).r;
    float dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float dy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
    return float2(dx, dy);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    float intensity = params.x;
    int samples = clamp(int(params.y), 1, MAX_SAMPLES);
    int mode = int(params.z);

    float2 texel = float2(1.0 / float(w), 1.0 / float(h));
    float2 uv = (float2(gid.xy) + 0.5) / float2(w, h);

    float stepPx = intensity / float(max(samples - 1, 1));
    float2 stepScale = texel * stepPx;
    float2 walkedUv = uv;

    float4 acc;
    if (mode == 1) acc = float4(0.0, 0.0, 0.0, 0.0);
    else if (mode == 2) acc = float4(1.0, 1.0, 1.0, 1.0);
    else acc = float4(0.0, 0.0, 0.0, 0.0);

    [loop] for (int i = 0; i < MAX_SAMPLES; i++) {
        if (i >= samples) break;
        float4 c = inTexSampled.SampleLevel(samp, walkedUv, 0);
        if (mode == 1) acc = max(acc, c);
        else if (mode == 2) acc = min(acc, c);
        else acc += c;

        float2 grad = slopeGradient(walkedUv, texel);
        float gradLen = length(grad);
        if (gradLen > 1e-6) {
            grad /= gradLen;
            walkedUv += grad * stepScale;
        }
    }

    if (mode == 0) acc /= float(samples);
    outTex[gid.xy] = acc;
}
`

const OLD_TONEMAP_MSL = `\
#include <metal_stdlib>
using namespace metal;

inline float3 srgbToLinear(float3 c) {
    float3 lo = c * (1.0 / 12.92);
    float3 hi = pow(max((c + 0.055) * (1.0 / 1.055), 0.0), float3(2.4));
    return select(lo, hi, c > 0.04045);
}

inline float3 linearToSrgb(float3 c) {
    c = max(c, 0.0);
    float3 lo = c * 12.92;
    float3 hi = 1.055 * pow(c, float3(1.0 / 2.4)) - 0.055;
    return select(lo, hi, c > 0.0031308);
}

inline float3 tmReinhard(float3 c) {
    return c / (1.0 + c);
}

inline float3 tmReinhardExtended(float3 c, float w) {
    w = max(w, 1e-4);
    return c * (1.0 + c / (w * w)) / (1.0 + c);
}

// ACES filmic approximation (Krzysztof Narkowicz) — the curve most people mean
// by "ACES tonemap". Operates on linear, returns display-linear 0..1.
inline float3 tmAcesNarkowicz(float3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return saturate((x * (a * x + b)) / (x * (c * x + d) + e));
}

inline float3 RRTAndODTFit(float3 v) {
    float3 a = v * (v + 0.0245786) - 0.000090537;
    float3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}

// ACES fitted (Stephen Hill) — RRT+ODT fit with input/output transform
// matrices. More accurate hue handling than Narkowicz. float3x3 takes columns;
// the column triplets below mirror the CPU path exactly (one source of truth).
inline float3 tmAcesHill(float3 color) {
    const float3x3 inMat = float3x3(
        float3(0.59719, 0.07600, 0.02840),
        float3(0.35458, 0.90834, 0.13383),
        float3(0.04823, 0.01566, 0.83777));
    const float3x3 outMat = float3x3(
        float3( 1.60475, -0.10208, -0.00327),
        float3(-0.53108,  1.10813, -0.07276),
        float3(-0.07367, -0.00605,  1.07602));
    color = inMat * color;
    color = RRTAndODTFit(color);
    color = outMat * color;
    return saturate(color);
}

inline float3 hablePartial(float3 x) {
    const float A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30;
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

// Filmic (John Hable / Uncharted 2). W = 11.2 linear white point (canonical).
inline float3 tmHable(float3 color) {
    const float W = 11.2;
    float3 curr = hablePartial(color * 2.0);
    float3 whiteScale = 1.0 / hablePartial(float3(W));
    return saturate(curr * whiteScale);
}

inline float3 agxContrastApprox(float3 x) {
    float3 x2 = x * x;
    float3 x4 = x2 * x2;
    return 15.5 * x4 * x2
         - 40.14 * x4 * x
         + 31.96 * x4
         - 6.868 * x2 * x
         + 0.4298 * x2
         + 0.1191 * x
         - 0.00232;
}

// AgX (minimal approximation, Benjamin Wrensch / Troy Sobotka). Matrices are
// column-major (copied straight from the reference GLSL). Ends with a 2.2 EOTF
// so the operator returns linear like the others; the shared sRGB encode then
// handles display output.
inline float3 tmAgx(float3 val) {
    const float3x3 agxIn = float3x3(
        float3(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
        float3(0.0784335999999992, 0.878468636469772, 0.0784336),
        float3(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
    const float3x3 agxOut = float3x3(
        float3(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
        float3(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
        float3(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));
    const float minEv = -12.47393;
    const float maxEv = 4.026069;
    val = agxIn * val;
    val = clamp(log2(max(val, 1e-10)), minEv, maxEv);
    val = (val - minEv) / (maxEv - minEv);
    val = agxContrastApprox(val);
    val = agxOut * val;
    val = pow(max(val, 0.0), float3(2.2));
    return saturate(val);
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

    // params.x = operator index
    // params.y = exposure (stops; multiplier = 2^stops)
    // params.z = white point (Reinhard Extended)
    // params.w = linearize (0 = treat input/output as linear, 1 = sRGB)
    int op = int(params.x + 0.5);
    float exposureStops = params.y;
    float white = params.z;
    bool linearize = params.w > 0.5;

    float4 src = inTex.read(gid);
    float3 c = src.rgb;
    if (linearize) c = srgbToLinear(c);
    c *= exp2(exposureStops);

    float3 o;
    switch (op) {
        case 1:  o = tmReinhard(c); break;
        case 2:  o = tmReinhardExtended(c, white); break;
        case 3:  o = tmAcesNarkowicz(c); break;
        case 4:  o = tmAcesHill(c); break;
        case 5:  o = tmHable(c); break;
        case 6:  o = tmAgx(c); break;
        default: o = c; break;  // 0 = none (exposure + clamp only)
    }

    if (linearize) o = linearToSrgb(o);
    o = clamp(o, 0.0, 1.0);
    outTex.write(float4(o, src.a), gid);
}
`

const OLD_TONEMAP_HLSL = `\
Texture2D<float4>   inTex  : register(t0);
RWTexture2D<float4> outTex : register(u0);

cbuffer Params : register(b0) {
    float4 params;
};

float3 srgbToLinear(float3 c) {
    float3 lo = c * (1.0 / 12.92);
    float3 hi = pow(max((c + 0.055) * (1.0 / 1.055), 0.0), 2.4);
    return lerp(lo, hi, (float3)(c > 0.04045));
}

float3 linearToSrgb(float3 c) {
    c = max(c, 0.0);
    float3 lo = c * 12.92;
    float3 hi = 1.055 * pow(c, 1.0 / 2.4) - 0.055;
    return lerp(lo, hi, (float3)(c > 0.0031308));
}

float3 tmReinhard(float3 c) { return c / (1.0 + c); }

float3 tmReinhardExtended(float3 c, float w) {
    w = max(w, 1e-4);
    return c * (1.0 + c / (w * w)) / (1.0 + c);
}

float3 tmAcesNarkowicz(float3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return saturate((x * (a * x + b)) / (x * (c * x + d) + e));
}

float3 RRTAndODTFit(float3 v) {
    float3 a = v * (v + 0.0245786) - 0.000090537;
    float3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}

// Column-major mat*vec: matches MSL float3x3(col0,col1,col2) * v and the CPU colMul.
float3 colMul(float3 c0, float3 c1, float3 c2, float3 v) {
    return c0 * v.x + c1 * v.y + c2 * v.z;
}

float3 tmAcesHill(float3 color) {
    color = colMul(float3(0.59719, 0.07600, 0.02840),
                   float3(0.35458, 0.90834, 0.13383),
                   float3(0.04823, 0.01566, 0.83777), color);
    color = RRTAndODTFit(color);
    color = colMul(float3( 1.60475, -0.10208, -0.00327),
                   float3(-0.53108,  1.10813, -0.07276),
                   float3(-0.07367, -0.00605,  1.07602), color);
    return saturate(color);
}

float3 hablePartial(float3 x) {
    const float A = 0.15, B = 0.50, C = 0.10, D = 0.20, E = 0.02, F = 0.30;
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
}

float3 tmHable(float3 color) {
    const float W = 11.2;
    float3 curr = hablePartial(color * 2.0);
    float3 whiteScale = 1.0 / hablePartial((float3)W);
    return saturate(curr * whiteScale);
}

float3 agxContrastApprox(float3 x) {
    float3 x2 = x * x;
    float3 x4 = x2 * x2;
    return 15.5 * x4 * x2
         - 40.14 * x4 * x
         + 31.96 * x4
         - 6.868 * x2 * x
         + 0.4298 * x2
         + 0.1191 * x
         - 0.00232;
}

float3 tmAgx(float3 val) {
    const float minEv = -12.47393;
    const float maxEv = 4.026069;
    val = colMul(float3(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
                 float3(0.0784335999999992, 0.878468636469772, 0.0784336),
                 float3(0.0792237451477643, 0.0791661274605434, 0.879142973793104), val);
    val = clamp(log2(max(val, 1e-10)), minEv, maxEv);
    val = (val - minEv) / (maxEv - minEv);
    val = agxContrastApprox(val);
    val = colMul(float3(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
                 float3(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
                 float3(-0.0990297440797205, -0.0989611768448433, 1.15107367264116), val);
    val = pow(max(val, 0.0), 2.2);
    return saturate(val);
}

[numthreads(8, 8, 1)]
void shaderMain(uint3 gid : SV_DispatchThreadID) {
    uint w, h;
    outTex.GetDimensions(w, h);
    if (gid.x >= w || gid.y >= h) return;

    int op = (int)(params.x + 0.5);
    float exposureStops = params.y;
    float white = params.z;
    bool linearize = params.w > 0.5;

    float4 src = inTex.Load(int3(gid.xy, 0));
    float3 c = src.rgb;
    if (linearize) c = srgbToLinear(c);
    c *= exp2(exposureStops);

    float3 o = c;
    switch (op) {
        case 1:  o = tmReinhard(c); break;
        case 2:  o = tmReinhardExtended(c, white); break;
        case 3:  o = tmAcesNarkowicz(c); break;
        case 4:  o = tmAcesHill(c); break;
        case 5:  o = tmHable(c); break;
        case 6:  o = tmAgx(c); break;
        default: o = c; break;  // 0 = none (exposure + clamp only)
    }

    if (linearize) o = linearToSrgb(o);
    o = clamp(o, 0.0, 1.0);
    outTex[gid.xy] = float4(o, src.a);
}
`

// Cases: one row per (kernel, params); each row runs on both dialects.

interface SweepCase {
    label: string
    kernel: FilterKernel
    oldMSL: string
    oldHLSL: string
    params: [number, number, number, number]
    /** Kernels reading t3 get a stripe pattern there. */
    extraInputs?: Uint8Array[]
    outputFormat?: number
    width?: number
    height?: number
}

const STRIPE = [stripeInput()]

const CASES: SweepCase[] = [
    // gradientMap alpha keyer: params.x picks luma (0) or alpha (1) of t3.
    { label: "gradientMap alpha-from-input luma", kernel: GRADIENT_ALPHA_KERNEL, oldMSL: OLD_GRADIENT_ALPHA_MSL, oldHLSL: OLD_GRADIENT_ALPHA_HLSL, params: [0, 0, 0, 0], extraInputs: STRIPE },
    { label: "gradientMap alpha-from-input alpha", kernel: GRADIENT_ALPHA_KERNEL, oldMSL: OLD_GRADIENT_ALPHA_MSL, oldHLSL: OLD_GRADIENT_ALPHA_HLSL, params: [1, 0, 0, 0], extraInputs: STRIPE },

    { label: "histogramRange identity band", kernel: HISTOGRAM_RANGE_KERNEL, oldMSL: OLD_HISTOGRAM_RANGE_MSL, oldHLSL: OLD_HISTOGRAM_RANGE_HLSL, params: [1, 0.5, 0, 0] },
    { label: "histogramRange narrow band", kernel: HISTOGRAM_RANGE_KERNEL, oldMSL: OLD_HISTOGRAM_RANGE_MSL, oldHLSL: OLD_HISTOGRAM_RANGE_HLSL, params: [0.2, 0.7, 0, 0] },

    { label: "histogramScan hard threshold", kernel: HISTOGRAM_SCAN_KERNEL, oldMSL: OLD_HISTOGRAM_SCAN_MSL, oldHLSL: OLD_HISTOGRAM_SCAN_HLSL, params: [0.5, 1, 0, 0] },
    { label: "histogramScan soft band", kernel: HISTOGRAM_SCAN_KERNEL, oldMSL: OLD_HISTOGRAM_SCAN_MSL, oldHLSL: OLD_HISTOGRAM_SCAN_HLSL, params: [0.4, 0.3, 0, 0] },

    // luminance: every method branch.
    { label: "luminance rec709", kernel: LUMINANCE_KERNEL, oldMSL: OLD_LUMINANCE_MSL, oldHLSL: OLD_LUMINANCE_HLSL, params: [0, 0, 0, 0] },
    { label: "luminance rec601", kernel: LUMINANCE_KERNEL, oldMSL: OLD_LUMINANCE_MSL, oldHLSL: OLD_LUMINANCE_HLSL, params: [1, 0, 0, 0] },
    { label: "luminance average", kernel: LUMINANCE_KERNEL, oldMSL: OLD_LUMINANCE_MSL, oldHLSL: OLD_LUMINANCE_HLSL, params: [2, 0, 0, 0] },
    { label: "luminance max", kernel: LUMINANCE_KERNEL, oldMSL: OLD_LUMINANCE_MSL, oldHLSL: OLD_LUMINANCE_HLSL, params: [3, 0, 0, 0] },
    { label: "luminance min", kernel: LUMINANCE_KERNEL, oldMSL: OLD_LUMINANCE_MSL, oldHLSL: OLD_LUMINANCE_HLSL, params: [4, 0, 0, 0] },

    { label: "multiDirectionalWarp 4 passes", kernel: MULTI_DIRECTIONAL_WARP_KERNEL, oldMSL: OLD_MULTI_DIRECTIONAL_WARP_MSL, oldHLSL: OLD_MULTI_DIRECTIONAL_WARP_HLSL, params: [4, 8, 0.3, 0], extraInputs: STRIPE },
    { label: "multiDirectionalWarp 2 passes strong", kernel: MULTI_DIRECTIONAL_WARP_KERNEL, oldMSL: OLD_MULTI_DIRECTIONAL_WARP_MSL, oldHLSL: OLD_MULTI_DIRECTIONAL_WARP_HLSL, params: [2, 20, 1.0, 0], extraInputs: STRIPE },

    // nonUniformBlur: box-blur branch and the rInt <= 0 pass-through branch.
    { label: "nonUniformBlur radius 12", kernel: NON_UNIFORM_BLUR_KERNEL, oldMSL: OLD_NON_UNIFORM_BLUR_MSL, oldHLSL: OLD_NON_UNIFORM_BLUR_HLSL, params: [12, 1, 0, 0], extraInputs: STRIPE },
    { label: "nonUniformBlur radius 0 pass-through", kernel: NON_UNIFORM_BLUR_KERNEL, oldMSL: OLD_NON_UNIFORM_BLUR_MSL, oldHLSL: OLD_NON_UNIFORM_BLUR_HLSL, params: [0, 1, 0, 0], extraInputs: STRIPE },

    { label: "normalCombine full weight", kernel: NORMAL_COMBINE_KERNEL, oldMSL: OLD_NORMAL_COMBINE_MSL, oldHLSL: OLD_NORMAL_COMBINE_HLSL, params: [1, 0, 0, 0], extraInputs: STRIPE },
    { label: "normalCombine weight 0.35", kernel: NORMAL_COMBINE_KERNEL, oldMSL: OLD_NORMAL_COMBINE_MSL, oldHLSL: OLD_NORMAL_COMBINE_HLSL, params: [0.35, 0, 0, 0], extraInputs: STRIPE },

    // normalMap: the node runs with ShaderOutputFormat.MatchInput; a 16F case
    // covers the float output path too.
    { label: "normalMap strength 1 match-input", kernel: NORMAL_MAP_KERNEL, oldMSL: OLD_NORMAL_MAP_MSL, oldHLSL: OLD_NORMAL_MAP_HLSL, params: [1, 0, 0, 0], outputFormat: ShaderOutputFormat.MatchInput },
    { label: "normalMap strength 3 flipY 16F", kernel: NORMAL_MAP_KERNEL, oldMSL: OLD_NORMAL_MAP_MSL, oldHLSL: OLD_NORMAL_MAP_HLSL, params: [3, 1, 0, 0], outputFormat: ShaderOutputFormat.RGBA16F },

    { label: "pixelate block 8", kernel: PIXELATE_KERNEL, oldMSL: OLD_PIXELATE_MSL, oldHLSL: OLD_PIXELATE_HLSL, params: [8, 0, 0, 0] },
    { label: "pixelate block 5 at 48x24", kernel: PIXELATE_KERNEL, oldMSL: OLD_PIXELATE_MSL, oldHLSL: OLD_PIXELATE_HLSL, params: [5, 0, 0, 0], width: 48, height: 24 },

    // resize (nearest) renders at the target size, reading the 32x32 input.
    { label: "resize nearest up 48x20", kernel: NEAREST_RESIZE_KERNEL, oldMSL: OLD_NEAREST_RESIZE_MSL, oldHLSL: OLD_NEAREST_RESIZE_HLSL, params: [0, 0, 0, 0], width: 48, height: 20 },
    { label: "resize nearest down 16x24", kernel: NEAREST_RESIZE_KERNEL, oldMSL: OLD_NEAREST_RESIZE_MSL, oldHLSL: OLD_NEAREST_RESIZE_HLSL, params: [0, 0, 0, 0], width: 16, height: 24 },

    // slopeBlur: blur / max / min modes plus the samples=1 no-walk case.
    { label: "slopeBlur blur 16 samples", kernel: SLOPE_BLUR_KERNEL, oldMSL: OLD_SLOPE_BLUR_MSL, oldHLSL: OLD_SLOPE_BLUR_HLSL, params: [20, 16, 0, 0], extraInputs: STRIPE },
    { label: "slopeBlur max 8 samples", kernel: SLOPE_BLUR_KERNEL, oldMSL: OLD_SLOPE_BLUR_MSL, oldHLSL: OLD_SLOPE_BLUR_HLSL, params: [10, 8, 1, 0], extraInputs: STRIPE },
    { label: "slopeBlur min 8 samples", kernel: SLOPE_BLUR_KERNEL, oldMSL: OLD_SLOPE_BLUR_MSL, oldHLSL: OLD_SLOPE_BLUR_HLSL, params: [10, 8, 2, 0], extraInputs: STRIPE },
    { label: "slopeBlur single sample", kernel: SLOPE_BLUR_KERNEL, oldMSL: OLD_SLOPE_BLUR_MSL, oldHLSL: OLD_SLOPE_BLUR_HLSL, params: [30, 1, 0, 0], extraInputs: STRIPE },

    // tonemap: every operator; linearize on and off.
    { label: "tonemap none exposure +0.5 sRGB", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [0, 0.5, 4, 1] },
    { label: "tonemap reinhard linear", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [1, 0, 4, 0] },
    { label: "tonemap reinhard extended white 2", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [2, 1, 2, 1] },
    { label: "tonemap aces narkowicz", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [3, 0, 4, 1] },
    { label: "tonemap aces hill", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [4, 0.5, 4, 1] },
    { label: "tonemap hable", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [5, 0, 4, 1] },
    { label: "tonemap agx", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [6, 0, 4, 1] },
    { label: "tonemap agx linear exposure -1", kernel: TONEMAP_KERNEL, oldMSL: OLD_TONEMAP_MSL, oldHLSL: OLD_TONEMAP_HLSL, params: [6, -1, 4, 0] },
]

function toParityCases(dialect: "msl" | "hlsl"): KernelParityCase[] {
    return CASES.map(c => ({
        label: c.label,
        oldSource: dialect === "msl" ? c.oldMSL : c.oldHLSL,
        newSource: dialect === "msl" ? c.kernel.msl : c.kernel.hlsl,
        params: c.params,
        extraInputs: c.extraInputs,
        outputFormat: c.outputFormat,
        width: c.width,
        height: c.height,
    }))
}

const CASES_MSL = toParityCases("msl")
const CASES_HLSL = toParityCases("hlsl")

// Mac: old MSL vs emitted MSL

describeIf(!isWindowsPlatform() && isGPUAvailable(), "kernel sweep C: MSL parity", () => {
    runKernelParityCases("msl", CASES_MSL)
}, { platformGated: magerie.platform !== "macos" })

// Windows: old HLSL vs emitted HLSL (runs on the Windows box)

describeIf(isWindowsPlatform() && isGPUAvailable(), "kernel sweep C: HLSL parity", () => {
    runKernelParityCases("hlsl", CASES_HLSL)
}, { platformGated: magerie.platform !== "windows" })

// Dialect hygiene of the emitted text (no GPU needed)

describe("kernel sweep C: emitted text keeps the native contract", () => {
    const KERNELS: FilterKernel[] = [
        GRADIENT_ALPHA_KERNEL, HISTOGRAM_RANGE_KERNEL, HISTOGRAM_SCAN_KERNEL, LUMINANCE_KERNEL,
        MULTI_DIRECTIONAL_WARP_KERNEL, NON_UNIFORM_BLUR_KERNEL, NORMAL_COMBINE_KERNEL, NORMAL_MAP_KERNEL,
        PIXELATE_KERNEL, NEAREST_RESIZE_KERNEL, SLOPE_BLUR_KERNEL, TONEMAP_KERNEL,
    ]
    const MSL_ONLY = ["[[", "metal_stdlib", ".read(", "get_width", "kernel void"]
    const HLSL_ONLY = ["register(", "numthreads", "SV_DispatchThreadID", "GetDimensions", ".Load("]

    test("every batch C kernel is covered by at least one parity case", () => {
        expect(KERNELS.length).toBe(12)
        for (const k of KERNELS) {
            expect(CASES.some(c => c.kernel === k)).toBe(true)
        }
    })

    for (const k of KERNELS) {
        test(`${k.name}: hlsl has the D3D11 entry point, threadgroup and slots, no MSL-only tokens`, () => {
            expect(k.hlsl).toContain("[numthreads(8, 8, 1)]")
            expect(k.hlsl).toContain("void shaderMain(")
            expect(k.hlsl).toContain("register(u0)")
            expect(k.hlsl).toContain("register(t0)")
            expect(k.hlsl).toContain("register(b0)")
            expect(k.hlsl).toContain("SV_DispatchThreadID")
            for (const tok of MSL_ONLY) {
                expect(k.hlsl.includes(tok)).toBe(false)
            }
        })

        test(`${k.name}: msl has the Metal entry point and slots, no HLSL-only tokens`, () => {
            expect(k.msl).toContain("kernel void shaderMain(")
            expect(k.msl).toContain("[[texture(0)]]")
            expect(k.msl).toContain("[[texture(2)]]")
            expect(k.msl).toContain("[[buffer(0)]]")
            expect(k.msl).toContain("[[thread_position_in_grid]]")
            for (const tok of HLSL_ONLY) {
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

    test("extra-input kernels declare t3 in both dialects; single-input kernels do not", () => {
        const withT3 = [GRADIENT_ALPHA_KERNEL, MULTI_DIRECTIONAL_WARP_KERNEL, NON_UNIFORM_BLUR_KERNEL, NORMAL_COMBINE_KERNEL, SLOPE_BLUR_KERNEL]
        for (const k of KERNELS) {
            const expected = withT3.includes(k)
            expect(k.msl.includes("[[texture(3)]]")).toBe(expected)
            expect(k.hlsl.includes("register(t3)")).toBe(expected)
        }
    })

    test("batch C contract extensions are emitted per dialect", () => {
        // LOOP is a no-op on MSL and [loop] on HLSL; the runtime-bounded walks use it.
        for (const k of [MULTI_DIRECTIONAL_WARP_KERNEL, NON_UNIFORM_BLUR_KERNEL, SLOPE_BLUR_KERNEL]) {
            expect(k.msl).toContain("#define LOOP\n")
            expect(k.hlsl).toContain("#define LOOP [loop]")
            expect(k.msl).toContain("LOOP for (")
        }
        // INPUT_SIZE reads t0's size (resize renders at another size).
        expect(NEAREST_RESIZE_KERNEL.msl).toContain("inTex.get_width()")
        expect(NEAREST_RESIZE_KERNEL.hlsl).toContain("inTex.GetDimensions(")
        // The prelude lands before the entry point on both dialects.
        for (const k of [HISTOGRAM_RANGE_KERNEL, HISTOGRAM_SCAN_KERNEL, NORMAL_MAP_KERNEL, TONEMAP_KERNEL]) {
            for (const src of [k.msl, k.hlsl]) {
                const preludeAt = src.indexOf("// === KERNEL PRELUDE ===")
                const entryAt = src.indexOf("void shaderMain(")
                expect(preludeAt).toBeGreaterThan(0)
                expect(entryAt).toBeGreaterThan(preludeAt)
            }
        }
        // Tonemap keeps each platform's retired spelling for select / matrix multiply.
        expect(TONEMAP_KERNEL.msl).toContain("#define SELECT3(_lo, _hi, _cond) select(_lo, _hi, _cond)")
        expect(TONEMAP_KERNEL.hlsl).toContain("#define SELECT3(_lo, _hi, _cond) lerp(_lo, _hi, (float3)(_cond))")
        expect(TONEMAP_KERNEL.msl).toContain("float3x3(_c0, _c1, _c2) * (_v)")
        expect(TONEMAP_KERNEL.hlsl).toContain("_kernelColMul(_c0, _c1, _c2, _v)")
        expect(TONEMAP_KERNEL.msl.includes("lerp(_lo")).toBe(false)
        expect(TONEMAP_KERNEL.hlsl.includes("select(_lo")).toBe(false)
    })
})
