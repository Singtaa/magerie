// The Blur's compute kernels (D2DRenderer::ApplyBlur, the D3D11 twin of
// platform/apple/shared/MetalRenderer+Blur.mm) and the tiled pass's dispatch.
// The cbuffer structs sit in D2DRendererInternal.h and renderer/BlurPlan.h.
#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include "renderer/BlurPlan.h"

namespace magerie {

// Separable Gaussian blur (#569): one 1D pass, Direction picks the axis. Also
// the backdrop blur's and BlurTexture's.
const char* const kSeparableBlurHLSL = R"hlsl(
RWTexture2D<float4> OutTex : register(u0);
Texture2D<float4>   InTex  : register(t0);

cbuffer Params : register(b0) {
    int   Direction;     // 0 = horizontal, 1 = vertical
    float Sigma;
    int   KernelRadius;
    uint  Width, Height;
    int   OriginX, OriginY;   // region (live-preview effects); RegionW/H 0 = whole texture
    int   RegionW, RegionH;
    int   Wrap;          // Edges: 0 = clamp at the image edge, 1 = wrap round (a tiling image)
    uint  _pad1, _pad2;
};

[numthreads(8, 8, 1)]
void csSeparableBlur(uint3 tid : SV_DispatchThreadID) {
    uint3 gid = tid;
    if (RegionW > 0 && RegionH > 0) {
        if (tid.x >= uint(RegionW) || tid.y >= uint(RegionH)) return;
        gid = uint3(tid.x + uint(OriginX), tid.y + uint(OriginY), 0u);
    }
    if (gid.x >= Width || gid.y >= Height) return;
    float twoSigmaSq = 2.0 * Sigma * Sigma;
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);
    float weightSum = 0.0;
    for (int i = -KernelRadius; i <= KernelRadius; i++) {
        int2 samplePos;
        if (Direction == 0) {
            int sx = int(gid.x) + i;
            sx = Wrap != 0 ? ((sx % int(Width)) + int(Width)) % int(Width) : clamp(sx, 0, int(Width) - 1);
            samplePos = int2(sx, int(gid.y));
        } else {
            int sy = int(gid.y) + i;
            sy = Wrap != 0 ? ((sy % int(Height)) + int(Height)) % int(Height) : clamp(sy, 0, int(Height) - 1);
            samplePos = int2(int(gid.x), sy);
        }
        float weight = exp(-float(i * i) / twoSigmaSq);
        acc += InTex.Load(int3(samplePos, 0)) * weight;
        weightSum += weight;
    }
    OutTex[gid.xy] = acc / weightSum;
}
)hlsl";

// ApplyBlur past sigma 12 (renderer/BlurPlan.h), twin of the MSL
// blurDownsample / blurUpsample. Down: box `Factor` pixels into a padded
// float picture, the pad reading the edge rule. Up: a cubic B-spline from the
// small picture back to full size.
const char* const kBlurResampleHLSL = R"hlsl(
RWTexture2D<float4> OutTex : register(u0);
Texture2D<float4>   InTex  : register(t0);

cbuffer Params : register(b0) {
    int Factor;
    int Pad;
    int Wrap;          // down: Edges (0 clamps, 1 wraps)
    int SrcW, SrcH;    // the full-size picture
    int SmallW, SmallH;
    int _pad1;
};

[numthreads(8, 8, 1)]
void csBlurDownsample(uint3 gid : SV_DispatchThreadID) {
    if (Factor <= 0 || gid.x >= uint(SmallW) || gid.y >= uint(SmallH)) return;
    int x0 = (int(gid.x) - Pad) * Factor;
    int y0 = (int(gid.y) - Pad) * Factor;
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);
    for (int dy = 0; dy < Factor; dy++) {
        int sy = y0 + dy;
        sy = Wrap != 0 ? ((sy % SrcH) + SrcH) % SrcH : clamp(sy, 0, SrcH - 1);
        float4 row = float4(0.0, 0.0, 0.0, 0.0);
        for (int dx = 0; dx < Factor; dx++) {
            int sx = x0 + dx;
            sx = Wrap != 0 ? ((sx % SrcW) + SrcW) % SrcW : clamp(sx, 0, SrcW - 1);
            row += InTex.Load(int3(sx, sy, 0));
        }
        acc += row;
    }
    OutTex[gid.xy] = acc / float(Factor * Factor);
}

[numthreads(8, 8, 1)]
void csBlurUpsample(uint3 gid : SV_DispatchThreadID) {
    if (Factor <= 0 || gid.x >= uint(SrcW) || gid.y >= uint(SrcH)) return;
    float u = (float(gid.x) + 0.5) / float(Factor) + float(Pad) - 0.5;
    float v = (float(gid.y) + 0.5) / float(Factor) + float(Pad) - 0.5;
    float fu = floor(u), fv = floor(v);
    float tx = u - fu, ty = v - fv;
    float4 wx = float4((1.0 - tx) * (1.0 - tx) * (1.0 - tx),
                       3.0 * tx * tx * tx - 6.0 * tx * tx + 4.0,
                       -3.0 * tx * tx * tx + 3.0 * tx * tx + 3.0 * tx + 1.0,
                       tx * tx * tx) / 6.0;
    float4 wy = float4((1.0 - ty) * (1.0 - ty) * (1.0 - ty),
                       3.0 * ty * ty * ty - 6.0 * ty * ty + 4.0,
                       -3.0 * ty * ty * ty + 3.0 * ty * ty + 3.0 * ty + 1.0,
                       ty * ty * ty) / 6.0;
    int bx = int(fu) - 1, by = int(fv) - 1;
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);
    [unroll] for (int j = 0; j < 4; j++) {
        int sy = clamp(by + j, 0, SmallH - 1);
        float4 row = float4(0.0, 0.0, 0.0, 0.0);
        [unroll] for (int i = 0; i < 4; i++) {
            int sx = clamp(bx + i, 0, SmallW - 1);
            row += InTex.Load(int3(sx, sy, 0)) * wx[i];
        }
        acc += row * wy[j];
    }
    OutTex[gid.xy] = acc;
}
)hlsl";

// The tiled separable pass (renderer/BlurPlan.h), twin of the MSL blurTiled:
// 64 x 2 threads, x along the pass's axis, each writing 4 neighbours. The
// group stages its 256-cell strip plus Radius cells each side (read through
// the edge rule) in groupshared memory once; each thread then slides one
// window over 2 Radius + 4 cells for its four outputs. Cell i sits at i + i / 4
// so the lanes' reads spread over the banks. The weights come normalised from
// the CPU as float4s (a cbuffer array pads each element to 16 bytes); past
// Radius they are 0. Metal runs the second pass in place (blurTiledInPlace);
// here it keeps the intermediate, since cs_5_0 loads no float4 from a UAV.
const char* const kBlurTiledHLSL = R"hlsl(
RWTexture2D<float4> OutTex : register(u0);
Texture2D<float4>   InTex  : register(t0);

cbuffer Params : register(b0) {
    int    Direction;   // 0 along rows, 1 along columns
    int    Radius;      // 1..64
    int    Wrap;        // Edges: 0 clamps, 1 wraps round
    int    _pad0;
    float4 Weights[17];
};

groupshared float4 Tile[2][(256 + 2 * 64) * 5 / 4];

float Weight(int i) { return Weights[i >> 2][i & 3]; }

[numthreads(64, 2, 1)]
void csBlurTiled(uint3 group : SV_GroupID, uint3 lid : SV_GroupThreadID) {
    uint tw, th;
    InTex.GetDimensions(tw, th);
    const bool rows = Direction == 0;
    const int n = rows ? int(tw) : int(th);   // along
    const int m = rows ? int(th) : int(tw);   // across
    const int r = Radius;
    const int start = int(group.x) * 256 - r;
    const int across = int(group.y) * 2 + int(lid.y);
    if (across < m) {
        for (int k = int(lid.x); k < 256 + 2 * r; k += 64) {
            int s = start + k;
            s = Wrap != 0 ? ((s % n) + n) % n : clamp(s, 0, n - 1);
            const int2 at = rows ? int2(s, across) : int2(across, s);
            Tile[lid.y][k + (k >> 2)] = InTex.Load(int3(at, 0));
        }
    }
    GroupMemoryBarrierWithGroupSync();
    const int first = int(group.x) * 256 + int(lid.x) * 4;
    if (across >= m || first >= n) return;
    const int b = int(lid.x) * 4;
    float4 a0 = 0, a1 = 0, a2 = 0, a3 = 0;
    for (int k = 0; k < 2 * r + 4; k++) {
        const int i = b + k;
        const float4 v = Tile[lid.y][i + (i >> 2)];
        a0 += v * Weight(abs(k - r));
        a1 += v * Weight(abs(k - 1 - r));
        a2 += v * Weight(abs(k - 2 - r));
        a3 += v * Weight(abs(k - 3 - r));
    }
    const float4 a[4] = { a0, a1, a2, a3 };
    [unroll] for (int j = 0; j < 4; j++) {
        if (first + j < n) OutTex[rows ? uint2(first + j, across) : uint2(across, first + j)] = a[j];
    }
}
)hlsl";

// `from` along rows into `mid`, `mid` along columns into `to`. The tiled
// dispatch size counts groups, each covering kBlurTileSpan x kBlurTileAcross.
bool D2DRenderer::RunBlurPasses(ID2D1Bitmap1* from, ID2D1Bitmap1* mid, ID2D1Bitmap1* to, int w, int h,
                                float sigma, int radius, bool wrap) {
    if (radius <= kBlurTileMaxRadius) {
        // A Bake's first draft can beat the background compile. Use the float
        // Gaussian shader loaded at device startup until the tiled shader is
        // ready. Offscreen hosts run without background prewarm.
        const bool prewarmedOnly = !_offscreen && !IsUnormUavFormat(mid->GetPixelFormat().format);
        BlurTileParams tile = PlanBlurTile(sigma, radius, wrap);
        const int rowGroups = (w + kBlurTileSpan - 1) / kBlurTileSpan;
        const int colGroups = (h + kBlurTileSpan - 1) / kBlurTileSpan;
        if (RunCompute({ .hlsl = kBlurTiledHLSL, .entry = "csBlurTiled", .out = { mid }, .in = { from },
                         .groupSize = 1, .prewarmedOnly = prewarmedOnly },
                       tile, rowGroups, (h + kBlurTileAcross - 1) / kBlurTileAcross)) {
            tile.direction = 1;
            if (RunCompute({ .hlsl = kBlurTiledHLSL, .entry = "csBlurTiled", .out = { to }, .in = { mid },
                             .groupSize = 1, .prewarmedOnly = prewarmedOnly },
                           tile, colGroups, (w + kBlurTileAcross - 1) / kBlurTileAcross)) return true;
        }
    }

    SeparableBlurParams params{ .direction = 0, .sigma = sigma, .kernelRadius = radius,
                                .width = uint32_t(w), .height = uint32_t(h), .wrap = wrap ? 1 : 0 };
    if (!RunCompute({ .hlsl = kSeparableBlurHLSL, .entry = "csSeparableBlur", .out = { mid }, .in = { from } },
                    params, w, h)) return false;
    params.direction = 1;
    return RunCompute({ .hlsl = kSeparableBlurHLSL, .entry = "csSeparableBlur", .out = { to }, .in = { mid } },
                      params, w, h);
}

} // namespace magerie
