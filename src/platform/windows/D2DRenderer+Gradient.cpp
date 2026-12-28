// The gradient generator, split out of D2DRenderer.cpp (#190): the
// `csGenerateGradient` compute kernel, its cbuffer mirror, and
// GenerateGradientTexture with its CPU fallback. Twin of
// platform/apple/shared/MetalRenderer+Gradient.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cmath>
#include <vector>

namespace magerie {

using d2d::AllocBitmap;
using d2d::UploadRGBA;

const char* const kGenerateGradientHLSL = MAGERIE_DITHER_HLSL R"hlsl(
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float Angle;
    float CenterX;
    float CenterY;
    int   GradientType;
    uint  Width;
    uint  Height;
    int   StopCount;
    int   NoDither;
    int   UserSpace;       // #125: a Canvas 2D gradient's own geometry
    int2  Origin;          // #794: the canvas pixel this texture's (0, 0) is
    int   _pad;
    float4 Geom0;          // GradientGeometry p[0..3]
    float4 Geom1;          // p[4..5]
    float4 ToUser0;        // a, c, e
    float4 ToUser1;        // b, d, f
    float4 StopColor[16];  // straight rgba
    float4 StopPos[16];    // position in .x
};
// Twin of gradientUserT (MSL) and GradientGeometryT (GradientRamp.h).
bool gradientUserT(float2 px, out float t) {
    t = 0.0;
    float2 u = float2(dot(ToUser0.xyz, float3(px, 1.0)), dot(ToUser1.xyz, float3(px, 1.0)));
    if (GradientType == 0) {
        float2 d = Geom0.zw - Geom0.xy;
        float dd = dot(d, d);
        if (dd == 0.0) return false;
        t = dot(u - Geom0.xy, d) / dd;
        return true;
    }
    if (GradientType == 1) {
        float r0 = Geom0.z;
        float2 cd = float2(Geom0.w, Geom1.x) - Geom0.xy;
        float dr = Geom1.y - r0;
        if (cd.x == 0.0 && cd.y == 0.0 && dr == 0.0) return false;
        float2 pd = u - Geom0.xy;
        float a = dot(cd, cd) - dr * dr;
        float b = dot(pd, cd) + r0 * dr;
        float c = dot(pd, pd) - r0 * r0;
        float w = 0.0;
        if (abs(a) < 1e-6) {
            if (abs(b) < 1e-6) return false;
            w = c / (2.0 * b);
            if (r0 + w * dr < 0.0) return false;
        } else {
            float disc = b * b - a * c;
            if (disc < 0.0) return false;
            float sq = sqrt(disc);
            float w1 = (b + sq) / a;
            float w2 = (b - sq) / a;
            float hi = max(w1, w2);
            float lo = min(w1, w2);
            if (r0 + hi * dr >= 0.0) w = hi;
            else if (r0 + lo * dr >= 0.0) w = lo;
            else return false;
        }
        t = w;
        return true;
    }
    float ta = (atan2(u.y - Geom0.y, u.x - Geom0.x) - Geom0.z) / 6.28318530718;
    t = ta - floor(ta);
    return true;
}
[numthreads(8, 8, 1)]
void csGenerateGradient(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    // The canvas pixel (#794) - twin of the MSL note.
    uint2 canvasPx = uint2(int2(gid.xy) + Origin);
    // Pixel centre (#575) - twin of the MSL note.
    float2 uv = (float2(gid.xy) + 0.5) / float2(Width, Height);
    float t = 0.0;
    if (UserSpace != 0) {
        if (!gradientUserT(float2(canvasPx) + 0.5, t)) {
            OutTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
            return;
        }
    } else if (GradientType == 0) {
        float c = cos(Angle);
        float s = sin(Angle);
        float2 p = uv - float2(0.5, 0.5);
        t = (p.x * c + p.y * s) + 0.5;
    } else if (GradientType == 1) {
        float dist = length(uv - float2(CenterX, CenterY));
        t = clamp(dist * 2.0, 0.0, 1.0);
    } else {
        float2 d = uv - float2(CenterX, CenterY);
        float a = atan2(d.y, d.x);
        t = (a + 3.14159265359) / (2.0 * 3.14159265359);
        t = frac(t + Angle / (2.0 * 3.14159265359));
    }
    t = clamp(t, 0.0, 1.0);
    // Multi-stop interpolation (#575) in PREMULTIPLIED space (#578) - twin of
    // the MSL note. Lerp the bracketing stop pair by the position window.
    float4 grad = float4(StopColor[0].rgb * StopColor[0].a, StopColor[0].a);
    if (StopCount >= 2) {
        if (t <= StopPos[0].x) {
            grad = float4(StopColor[0].rgb * StopColor[0].a, StopColor[0].a);
        } else if (t >= StopPos[StopCount - 1].x) {
            float4 a = StopColor[StopCount - 1];
            grad = float4(a.rgb * a.a, a.a);
        } else {
            [loop] for (int i = 0; i < StopCount - 1; i++) {
                float p0 = StopPos[i].x;
                float p1 = StopPos[i + 1].x;
                if (t >= p0 && t <= p1) {
                    float range = p1 - p0;
                    float tt = range > 0.0 ? (t - p0) / range : 0.0;
                    float4 a = StopColor[i];
                    float4 b = StopColor[i + 1];
                    grad = lerp(float4(a.rgb * a.a, a.a), float4(b.rgb * b.a, b.a), tt);
                    break;
                }
            }
        }
    }
    // Dither before the 8-bit store (#574). Output is PREMULTIPLIED, so the
    // dithered RGB is clamped back to alpha. A CONSTANT field (NoDither: every
    // stop identical, e.g. solidColor) has no bands, so dithering it is harm.
    float3 gradOut = NoDither != 0 ? grad.rgb
                            : min(magerieDither8(grad.rgb, canvasPx), grad.a);
    OutTex[gid.xy] = float4(gradOut, grad.a);
}
)hlsl";

namespace {

struct GenGradientParams {
    float    angle;
    float    centerX;
    float    centerY;
    int32_t  gradientType;
    uint32_t width;
    uint32_t height;
    int32_t  stopCount;
    int32_t  noDither;
    int32_t  userSpace;
    int32_t  origin[2];
    int32_t  _pad;
    float    geom0[4];
    float    geom1[4];
    float    toUser0[4];        // a, c, e
    float    toUser1[4];        // b, d, f
    float    stopColor[16][4];  // straight rgba
    float    stopPos[16][4];    // position in [0]
};
static_assert(sizeof(GenGradientParams) % 16 == 0, "GenGradientParams 16-byte aligned");

}  // namespace

bool D2DRenderer::TryComputeGenerateGradient(ID2D1Bitmap1* output, int gradientType, float angle,
                                              float centerX, float centerY,
                                              const float* stops, int stopCount,
                                              const GradientGeometry* geometry,
                                              int w, int h, bool float32) {
    if (!output || !stops || stopCount <= 0) return false;
    GenGradientParams params = {};
    params.angle = angle;
    params.centerX = centerX;
    params.centerY = centerY;
    params.gradientType = gradientType;
    params.width = static_cast<uint32_t>(w);
    params.height = static_cast<uint32_t>(h);
    if (geometry) {
        const float* p = geometry->p;
        const float* m = geometry->toUser;
        params.userSpace = 1;
        params.origin[0] = geometry->origin[0];
        params.origin[1] = geometry->origin[1];
        params.geom0[0] = p[0]; params.geom0[1] = p[1]; params.geom0[2] = p[2]; params.geom0[3] = p[3];
        params.geom1[0] = p[4]; params.geom1[1] = p[5];
        params.toUser0[0] = m[0]; params.toUser0[1] = m[2]; params.toUser0[2] = m[4];
        params.toUser1[0] = m[1]; params.toUser1[1] = m[3]; params.toUser1[2] = m[5];
    }
    // Fill the 16-stop arrays; clamp/pad to n. stops = [pos, r, g, b, a] x n
    // straight. noDither = every stop identical (a solid fill), or a 32F
    // output with no 8-bit store to dither for (Bit Depth 32) -> skip dither.
    const int n = std::max(1, std::min(16, stopCount));
    params.stopCount = n;
    bool flat = true;
    for (int i = 0; i < 16; i++) {
        const int j = std::min(i, n - 1);
        const float* s = stops + j * 5;
        params.stopPos[i][0] = s[0];
        params.stopColor[i][0] = s[1]; params.stopColor[i][1] = s[2];
        params.stopColor[i][2] = s[3]; params.stopColor[i][3] = s[4];
        if (i > 0 && i < n) {
            const float* p = stops + (i - 1) * 5;
            if (s[1] != p[1] || s[2] != p[2] || s[3] != p[3] || s[4] != p[4]) flat = false;
        }
    }
    // Dither belongs to an 8-bit store (#574): a 32F output keeps the ramp.
    params.noDither = (flat || float32) ? 1 : 0;
    return RunCompute({ .hlsl = kGenerateGradientHLSL, .entry = "csGenerateGradient", .out = { output } }, params, w, h);
}

void* D2DRenderer::GenerateGradientTexture(int width, int height, int gradientType,
                                           float angle, float centerX, float centerY,
                                           const float* stops, int stopCount,
                                           const GradientGeometry* geometry,
                                           bool float32) {
    // CPU port of MetalRenderer's generateGradient kernel
    // (`MetalRenderer+Gradient.mm` kernel `generateGradient`). Three modes:
    //   0 linear  - rotate uv by `angle` (radians) around (0.5, 0.5), then
    //               t = rotatedX + 0.5. angle=0 -> horizontal; angle=pi/2 -> vertical.
    //   1 radial  - distance from (centerX, centerY) in unit-square space, times 2.
    //   2 angular - atan2 around (centerX, centerY), with `angle` as offset.
    // A `geometry` (#125) places the ramp by GradientGeometryT instead, and a
    // pixel it paints nothing at stays transparent.
    // Writes STRAIGHT RGBA into the staging buffer; UploadRGBA's
    // ToPremulBgra does the premultiplication on the way to the D2D
    // PREMULTIPLIED bitmap. Writing premul here would double-premultiply
    // (the midpoint of #ffffff00 -> #ffffff would land at rgb~64 instead of
    // 127 - visibly too transparent on the HSV picker's SV white-fade).
    if (width <= 0 || height <= 0 || !stops || stopCount <= 0) return nullptr;
    const int nStops = std::max(1, std::min(16, stopCount));

    // Compute path (#162): GPU gradient, CPU fallback below.
    {
        // Bit Depth 32: RGBA32F. The CPU fallback below stays 8-bit.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED,
            float32 ? DXGI_FORMAT_R32G32B32A32_FLOAT : DXGI_FORMAT_R8G8B8A8_UNORM);
        if (outCompute && TryComputeGenerateGradient(outCompute, gradientType, angle,
                                                     centerX, centerY, stops, stopCount,
                                                     geometry, width, height, float32)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    constexpr float kPi    = 3.14159265359f;
    constexpr float kTwoPi = 2.0f * kPi;
    const float cosA = std::cos(angle);
    const float sinA = std::sin(angle);
    std::vector<uint8_t> rgba(static_cast<size_t>(width) * height * 4);
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            // Pixel centre (#575) - twin of the MSL note.
            const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(width);
            const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(height);
            float t = 0.0f;
            const size_t i = (static_cast<size_t>(y) * width + x) * 4;
            if (geometry) {
                if (!GradientGeometryT(gradientType, *geometry,
                                       static_cast<float>(x + geometry->origin[0]) + 0.5f,
                                       static_cast<float>(y + geometry->origin[1]) + 0.5f, t)) {
                    rgba[i+0] = rgba[i+1] = rgba[i+2] = rgba[i+3] = 0;
                    continue;
                }
            } else if (gradientType == 0) {
                const float px = u - 0.5f;
                const float py = v - 0.5f;
                t = px * cosA + py * sinA + 0.5f;
            } else if (gradientType == 1) {
                const float dx = u - centerX;
                const float dy = v - centerY;
                t = std::sqrt(dx*dx + dy*dy) * 2.0f;
            } else {
                const float dx = u - centerX;
                const float dy = v - centerY;
                const float a = std::atan2(dy, dx);
                float ta = (a + kPi) / kTwoPi + angle / kTwoPi;
                t = ta - std::floor(ta);
            }
            t = std::max(0.0f, std::min(1.0f, t));
            // Multi-stop (#575): find the bracketing pair by position and
            // interpolate PREMULTIPLIED, then unpremultiply (#578). This buffer
            // is written STRAIGHT because ToPremulBgra premultiplies on upload,
            // so the divide is required here where the GPU twins emit premul.
            float cr, cg, cb, ca;
            if (nStops == 1 || t <= stops[0]) {
                cr = stops[1]; cg = stops[2]; cb = stops[3]; ca = stops[4];
            } else if (t >= stops[(nStops - 1) * 5]) {
                const float* s = stops + (nStops - 1) * 5;
                cr = s[1]; cg = s[2]; cb = s[3]; ca = s[4];
            } else {
                const float* sl = stops + (nStops - 1) * 5;
                cr = sl[1]; cg = sl[2]; cb = sl[3]; ca = sl[4];
                for (int k = 0; k < nStops - 1; ++k) {
                    const float p0 = stops[k * 5];
                    const float p1 = stops[(k + 1) * 5];
                    if (t >= p0 && t <= p1) {
                        const float range = p1 - p0;
                        const float tt = range > 0.0f ? (t - p0) / range : 0.0f;
                        const float* a = stops + k * 5;
                        const float* b = stops + (k + 1) * 5;
                        const float caa = a[4] + (b[4] - a[4]) * tt;
                        const float pr = (a[1]*a[4]) + ((b[1]*b[4]) - (a[1]*a[4])) * tt;
                        const float pg = (a[2]*a[4]) + ((b[2]*b[4]) - (a[2]*a[4])) * tt;
                        const float pb = (a[3]*a[4]) + ((b[3]*b[4]) - (a[3]*a[4])) * tt;
                        const float inv = caa > 0.0f ? 1.0f / caa : 0.0f;
                        cr = pr * inv; cg = pg * inv; cb = pb * inv; ca = caa;
                        break;
                    }
                }
            }
            rgba[i+0] = static_cast<uint8_t>(cr * 255.0f);
            rgba[i+1] = static_cast<uint8_t>(cg * 255.0f);
            rgba[i+2] = static_cast<uint8_t>(cb * 255.0f);
            rgba[i+3] = static_cast<uint8_t>(ca * 255.0f);
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), width, height);
    if (!out) return nullptr;
    if (!UploadRGBA(out, rgba.data(), width, height)) { out->Release(); return nullptr; }
    return out;
}

}  // namespace magerie
