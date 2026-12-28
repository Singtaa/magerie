// Scatter and Particles (#162, #1146): the instance compositors, each 16x16
// group culling its instance list to the tile. Split out of D2DRenderer.cpp,
// which is at its size cap.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cmath>
#include <iostream>
#include <memory>
#include <vector>

namespace magerie {

using d2d::GetBackingTexture;

// ApplyScatter (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `applyScatter` kernel. Each 16x16 group
// culls the instance list to its tile (in order, the Particles pattern, so
// there is no instance cap, #1146); per output pixel, loop over the tile's
// instances: rotated-AABB rejection (per-axis
// scale, #432 P1b), back-transform into stamp space, nearest-neighbour
// sample, per-instance tint, then blend per BlendMode: 0 = premultiplied
// over onto the bg color (#1162); 1 = height max (RGB max, alpha
// UNION — cov + outA*(1-cov), NOT max, which under-counts overlapping AA
// coverage and darkens bead seams, the 44e7083a fix); 2 = add. A second
// output carries the per-instance ID color wherever the stamp's raw
// alpha clears 0.5 (FloodFill-style component map). The instances ride in
// a StructuredBuffer at t2 (16 floats each, the flat input layout as-is); the
// cbuffer is the 64-byte header. Wrap takes each copy's nearest periodic
// image. Each copy's cull box (t3) comes from csScatterBounds, which also
// runs the keep mask, once a copy rather than once a tile.
namespace {

constexpr int kScatterInstanceFloats = 16;

// `count` elements of `floatsPer` floats as an immutable StructuredBuffer SRV
// (Scatter's instances, the particle list). A zero count binds one zero
// element, as a dispatch still needs a valid buffer. Null on failure.
ComPtr<ID3D11ShaderResourceView> CreateStructuredFloatSRV(ID3D11Device* device, const float* data,
                                                          int count, int floatsPer) {
    std::vector<float> zero;
    if (count <= 0 || !data) { zero.assign(static_cast<size_t>(floatsPer), 0.0f); data = zero.data(); count = 1; }
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = static_cast<UINT>(count) * floatsPer * sizeof(float);
    bd.Usage = D3D11_USAGE_IMMUTABLE;
    bd.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = floatsPer * sizeof(float);
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = data;
    ComPtr<ID3D11Buffer> buffer;
    if (!device || FAILED(device->CreateBuffer(&bd, &init, buffer.GetAddressOf()))) return nullptr;
    D3D11_SHADER_RESOURCE_VIEW_DESC sd = {};
    sd.Format = DXGI_FORMAT_UNKNOWN;
    sd.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
    sd.Buffer.NumElements = static_cast<UINT>(count);
    ComPtr<ID3D11ShaderResourceView> srv;
    if (FAILED(device->CreateShaderResourceView(buffer.Get(), &sd, srv.GetAddressOf()))) return nullptr;
    return srv;
}

// The same, as a DEFAULT buffer with a UAV too: the angle pass (#1396)
// rewrites each copy's rotation before csApplyScatter reads it through the
// SRV. Null `data` leaves it unset (the cull boxes csScatterBounds writes).
bool CreateStructuredFloatBufferRW(ID3D11Device* device, const float* data, int count, int floatsPer,
                                   ComPtr<ID3D11ShaderResourceView>& srv,
                                   ComPtr<ID3D11UnorderedAccessView>& uav) {
    if (!device || count <= 0) return false;
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = static_cast<UINT>(count) * floatsPer * sizeof(float);
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_UNORDERED_ACCESS;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = floatsPer * sizeof(float);
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = data;
    ComPtr<ID3D11Buffer> buffer;
    if (FAILED(device->CreateBuffer(&bd, data ? &init : nullptr, buffer.GetAddressOf()))) return false;
    D3D11_SHADER_RESOURCE_VIEW_DESC sd = {};
    sd.Format = DXGI_FORMAT_UNKNOWN;
    sd.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
    sd.Buffer.NumElements = static_cast<UINT>(count);
    if (FAILED(device->CreateShaderResourceView(buffer.Get(), &sd, srv.GetAddressOf()))) return false;
    D3D11_UNORDERED_ACCESS_VIEW_DESC ud = {};
    ud.Format = DXGI_FORMAT_UNKNOWN;
    ud.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    ud.Buffer.NumElements = static_cast<UINT>(count);
    return SUCCEEDED(device->CreateUnorderedAccessView(buffer.Get(), &ud, uav.GetAddressOf()));
}

}  // namespace

// Each copy's angle from a map (#1396): the twin of MSL scatterResolveAngle,
// one thread a copy, rewriting its rotation in place before csApplyScatter.
const char* const kScatterResolveAngleHLSL = R"hlsl(
struct ScatterInstance {
    float cx, cy, scale, rotation, opacity, r, g, b;
    float scaleY, tintR, tintG, tintB, softness, keepRand, cell, _s3;
};
RWStructuredBuffer<ScatterInstance> Instances : register(u0);
Texture2D<float4> AngleMap : register(t0);
cbuffer ScatterAngleCB : register(b0) {
    int   OutWidth, OutHeight, StampWidth, StampHeight;
    int   InstanceCount, Mode, Wrap, _a0;
    int   MapWidth, MapHeight;
    float Turn, _a1;
};

float scatterMapLuma(float2 t) {
    int2 size = int2(MapWidth, MapHeight);
    int2 i = int2(floor(t));
    if (Wrap != 0) i = i - size * int2(floor(float2(i) / float2(size)));
    i = clamp(i, int2(0, 0), size - 1);
    return dot(AngleMap.Load(int3(i, 0)).rgb, float3(0.2126, 0.7152, 0.0722));
}

[numthreads(64, 1, 1)]
void csScatterResolveAngle(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= (uint)InstanceCount) return;
    ScatterInstance q = Instances[gid.x];
    float2 size = float2(OutWidth, OutHeight);
    float2 toMap = float2(MapWidth, MapHeight) / size;
    float2 c = float2(q.cx, q.cy);
    float2 t = (c - size * floor(c / size)) * toMap;
    float add = 0.0;
    if (Mode == 1) {
        add = scatterMapLuma(t) * Turn;
    } else if (Mode == 2) {
        float halfSize = 0.5 * max(float(StampWidth) * q.scale, float(StampHeight) * q.scaleY);
        float2 k = max(float2(1.0, 1.0), halfSize * toMap);
        float gx = (scatterMapLuma(t + float2(k.x, 0.0)) - scatterMapLuma(t - float2(k.x, 0.0))) / (2.0 * k.x);
        float gy = (scatterMapLuma(t + float2(0.0, k.y)) - scatterMapLuma(t - float2(0.0, k.y))) / (2.0 * k.y);
        if (length(float2(gx, gy)) >= 1.0 / 1024.0) add = atan2(gy * toMap.y, gx * toMap.x);
    }
    Instances[gid.x].rotation = q.rotation + add;
}
)hlsl";

// The Mask as where copies land (ScatterPlace): the twin of MSL
// scatterPlace, one thread a copy, before the angle pass and the composite.
// Integer picks throughout (the candidate pixel, the mask texel, the luma
// test), so both platforms move each copy to the same spot. JS twin:
// scatterPlaceCentre in core.ts.
const char* const kScatterPlaceHLSL = R"hlsl(
struct ScatterInstance {
    float cx, cy, scale, rotation, opacity, r, g, b;
    float scaleY, tintR, tintG, tintB, softness, keepRand, cell, _s3;
};
RWStructuredBuffer<ScatterInstance> Instances : register(u0);
Texture2D<float4> PlaceMask : register(t0);
cbuffer ScatterPlaceCB : register(b0) {
    uint OutWidth, OutHeight, MaskWidth, MaskHeight;
    uint InstanceCount, Seed, Tries, _p0;
};

// lowbias32 (Wellons): a full-avalanche 32-bit hash.
uint scatterHash(uint x) {
    x ^= x >> 16; x *= 0x7feb352du;
    x ^= x >> 15; x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

[numthreads(64, 1, 1)]
void csScatterPlace(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= InstanceCount) return;
    uint h = scatterHash(Seed ^ scatterHash(gid.x));
    [loop] for (uint k = 0; k < Tries; k++) {
        uint a = scatterHash(h + 3u * k + 1u);
        uint b = scatterHash(h + 3u * k + 2u);
        uint c = scatterHash(h + 3u * k + 3u);
        // A pixel from the top 16 bits, a spot inside it from the low 16.
        uint px = ((a >> 16) * OutWidth) >> 16;
        uint py = ((b >> 16) * OutHeight) >> 16;
        float3 m = saturate(PlaceMask.Load(int3(px * MaskWidth / OutWidth, py * MaskHeight / OutHeight, 0)).rgb);
        uint3 q = uint3(m * 255.0 + 0.5);
        // Rec. 709 luma in 1/65535ths (54 + 183 + 19 = 256; x 257 / 256).
        uint luma = ((54u * q.r + 183u * q.g + 19u * q.b) * 257u) >> 8;
        if (luma > (c >> 16)) {
            Instances[gid.x].cx = float(px) + float(a & 0xFFFFu) * (1.0 / 65536.0);
            Instances[gid.x].cy = float(py) + float(b & 0xFFFFu) * (1.0 / 65536.0);
            return;
        }
    }
    Instances[gid.x].opacity = 0.0;   // no spot found: dropped
}
)hlsl";

// Each copy's cull box, once, before csApplyScatter: the twin of the MSL
// scatterBounds (centre, half extents with a pixel of margin; z = -1 for a
// copy that draws nothing: no opacity, no size, or the keep mask drops it).
const char* const kScatterBoundsHLSL = R"hlsl(
struct ScatterInstance {
    float cx, cy, scale, rotation, opacity, r, g, b;
    float scaleY, tintR, tintG, tintB, softness, keepRand, cell, _s3;
};
StructuredBuffer<ScatterInstance> Instances : register(t0);
Texture2D<float4> MaskTex : register(t1);   // the keep mask when HasMask == 1; else the stamp, never read
RWStructuredBuffer<float4> Bounds : register(u0);
cbuffer Params : register(b0) {
    int   OutWidth, OutHeight, StampWidth, StampHeight;
    int   InstanceCount, BlendMode, Wrap, HasMask;
    float BgR, BgG, BgB, BgA;
    int   MaskWidth, MaskHeight, AtlasCols, AtlasRows;
};

// Twin of the MSL scatterKeep.
bool ScatterKeep(float2 c, float keepRand) {
    float2 size = float2(OutWidth, OutHeight);
    float2 w = c - size * floor(c / size);
    int mx = clamp(int(w.x * float(MaskWidth) / size.x), 0, MaskWidth - 1);
    int my = clamp(int(w.y * float(MaskHeight) / size.y), 0, MaskHeight - 1);
    float3 m = MaskTex.Load(int3(mx, my, 0)).rgb;
    return dot(m, float3(0.2126, 0.7152, 0.0722)) > keepRand;
}

[numthreads(64, 1, 1)]
void csScatterBounds(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= uint(InstanceCount)) return;
    const ScatterInstance q = Instances[gid.x];
    float4 b = float4(q.cx, q.cy, -1.0, -1.0);
    if (q.opacity > 0.0 && q.scale > 0.0 &&
        (HasMask != 1 || ScatterKeep(float2(q.cx, q.cy), q.keepRand))) {
        const float hw = float(StampWidth)  * q.scale  * 0.5;
        const float hh = float(StampHeight) * q.scaleY * 0.5;
        const float qc = abs(cos(q.rotation));
        const float qs = abs(sin(q.rotation));
        b.z = hw * qc + hh * qs + 1.0;
        b.w = hw * qs + hh * qc + 1.0;
    }
    Bounds[gid.x] = b;
}
)hlsl";

const char* const kApplyScatterHLSL = R"hlsl(
Texture2D<float4>   StampTex  : register(t0);
// Mipmapped copy of the stamp for per-instance softness (host builds it when
// any instance has softness > 0; otherwise t1 is the stamp itself and is
// never sampled). Twin of the MSL `stampMips` at texture(3).
Texture2D<float4>   StampMips : register(t1);
SamplerState        StampSampler : register(s0);   // linear / mip-linear, clamp
RWTexture2D<float4> OutImage : register(u0);
RWTexture2D<float4> OutId    : register(u1);

#define SCATTER_TILE 16
#define SCATTER_THREADS 256
#define SCATTER_LIST 1024

struct ScatterInstance {
    float cx;
    float cy;
    float scale;     // scaleX (#432 P1b: per-axis scale)
    float rotation;  // radians
    float opacity;
    float r;         // ID color in [0,1]
    float g;
    float b;
    float scaleY;    // #432 P1b: per-axis scale (Y). scatter passes scaleY = scale.
    float tintR;     // #432 P1b: per-instance tint multiply. scatter passes 1,1,1.
    float tintG;
    float tintB;
    float softness;  // 0 = exact point read; >0 = mip-sampled blur (lod = softness * (maxLod - 2))
    float keepRand;  // 0..1: with a mask, dropped unless the mask's luma at the centre beats it
    float cell;      // the atlas cell this copy draws (ScatterAtlas), row by row; 0 with no atlas
    float _s3;       // pad to 16 floats (64-byte stride, twin of the MSL struct)
};

cbuffer Params : register(b0) {
    int   OutWidth;
    int   OutHeight;
    int   StampWidth;
    int   StampHeight;
    int   InstanceCount;
    int   BlendMode;   // 0 = over (default), 1 = max, 2 = add (#432)
    int   Wrap;        // 1 = each pixel takes a copy's nearest periodic image
    int   HasMask;     // 1 = a keep mask (csScatterBounds reads it); 2 = the mask placed the copies (no keep test)
    float BgR;
    float BgG;
    float BgB;
    float BgA;
    int   MaskWidth;
    int   MaskHeight;
    int   AtlasCols;   // StampWidth / Height are one cell's (ScatterAtlas)
    int   AtlasRows;
};

StructuredBuffer<ScatterInstance> Instances : register(t2);
// Each copy's cull box from csScatterBounds: centre, half extents; z < 0 dropped.
StructuredBuffer<float4> Bounds : register(t3);

groupshared uint gScList[SCATTER_LIST];
// A chunk's hits as bits, two sets by chunk parity: one is filled while the
// other, read in the chunk before, is cleared. Twin of the MSL hitWords.
groupshared uint gScWords[2][SCATTER_THREADS / 32];

[numthreads(SCATTER_TILE, SCATTER_TILE, 1)]
void csApplyScatter(uint3 gid : SV_DispatchThreadID, uint3 groupId : SV_GroupID,
                    uint tindex : SV_GroupIndex) {
    // Every thread of the group takes part in the cull (barriers), so
    // out-of-bounds threads stay until the end and only skip the shading
    // and the write. Twin of the MSL note.
    const bool inBounds = gid.x < uint(OutWidth) && gid.y < uint(OutHeight);
    const float2 tileMin = float2(groupId.xy) * (float)SCATTER_TILE;
    const float2 tileMax = tileMin + (float)SCATTER_TILE;

    // Background: the cbuffer holds it straight. Over (mode 0) composites
    // premultiplied, as the stamp and every texture are (#1162); the height
    // modes keep it as it is.
    float3 outRGB = float3(BgR, BgG, BgB);
    float  outA   = BgA;
    if (BlendMode == 0) outRGB *= outA;

    // ID buffer starts transparent black ("no component").
    float4 idColor = float4(0.0, 0.0, 0.0, 0.0);

    float stampHalfW = float(StampWidth)  * 0.5;
    float stampHalfH = float(StampHeight) * 0.5;
    float px = float(gid.x) + 0.5;  // sample at pixel centre
    float py = float(gid.y) + 0.5;

    if (tindex < 2 * (SCATTER_THREADS / 32)) gScWords[tindex / (SCATTER_THREADS / 32)][tindex % (SCATTER_THREADS / 32)] = 0;
    GroupMemoryBarrierWithGroupSync();

    // The list's length: every thread counts the same bits, so it stays uniform.
    uint listCount = 0;
    const uint word = tindex / 32, bit = tindex % 32;
    const int chunks = (InstanceCount + SCATTER_THREADS - 1) / SCATTER_THREADS;
    [loop] for (int chunk = 0; chunk < chunks; chunk++) {
        // Cull: one copy per thread against this tile, by the box
        // csScatterBounds made (the rotated box the per-pixel test rejects
        // by, plus a pixel of margin).
        const int ci = chunk * SCATTER_THREADS + (int)tindex;
        bool hit = false;
        if (ci < InstanceCount) {
            const float4 b = Bounds[ci];
            if (b.z >= 0.0) {
                if (Wrap == 0) {
                    hit = b.x + b.z >= tileMin.x && b.x - b.z <= tileMax.x &&
                          b.y + b.w >= tileMin.y && b.y - b.w <= tileMax.y;
                } else {
                    // Wrap: the copy's image nearest the tile and its
                    // neighbours, as a pixel may take any of them.
                    float2 size = float2(OutWidth, OutHeight);
                    float2 c = b.xy;
                    c += size * floor(((tileMin + tileMax) * 0.5 - c) / size + 0.5);
                    [loop] for (int oy = -1; oy <= 1 && !hit; oy++) {
                        [loop] for (int ox = -1; ox <= 1 && !hit; ox++) {
                            float2 k = c + float2(ox, oy) * size;
                            hit = k.x + b.z >= tileMin.x && k.x - b.z <= tileMax.x &&
                                  k.y + b.w >= tileMin.y && k.y - b.w <= tileMax.y;
                        }
                    }
                }
            }
        }
        const uint cur = (uint)chunk & 1u;
        if (hit) InterlockedOr(gScWords[cur][word], 1u << bit);
        GroupMemoryBarrierWithGroupSync();
        // Compaction in instance order (latest on top): a hit's slot is the
        // hits before it, counted from the bits.
        uint before = 0, total = 0;
        [unroll] for (uint w = 0; w < SCATTER_THREADS / 32; w++) {
            const uint bits = gScWords[cur][w];
            if (w < word) before += countbits(bits);
            if (w == word) before += countbits(bits & ((1u << bit) - 1u));
            total += countbits(bits);
        }
        if (hit) gScList[listCount + before] = (uint)ci;
        // The other set was last read in the chunk before, by every thread.
        if (tindex < SCATTER_THREADS / 32) gScWords[cur ^ 1u][tindex] = 0;
        listCount += total;
        GroupMemoryBarrierWithGroupSync();
        const bool flush = (listCount > (uint)(SCATTER_LIST - SCATTER_THREADS)) || (chunk == chunks - 1);
        if (flush) {
            const uint n = inBounds ? listCount : 0;
    [loop] for (uint li = 0; li < n; li++) {
        ScatterInstance inst = Instances[gScList[li]];
        if (inst.opacity <= 0.0 || inst.scale <= 0.0) continue;

        float dx = px - inst.cx;
        float dy = py - inst.cy;
        if (Wrap != 0) {
            // The copy's nearest periodic image.
            dx -= float(OutWidth)  * floor(dx / float(OutWidth)  + 0.5);
            dy -= float(OutHeight) * floor(dy / float(OutHeight) + 0.5);
        }

        // Rotated-AABB rejection (#432 P1b: per-axis scale).
        float sclX = inst.scale;
        float sclY = inst.scaleY;
        float halfW = float(StampWidth)  * sclX * 0.5;
        float halfH = float(StampHeight) * sclY * 0.5;
        float c = cos(inst.rotation);
        float s = sin(inst.rotation);
        float bbHalfW = halfW * abs(c) + halfH * abs(s);
        float bbHalfH = halfW * abs(s) + halfH * abs(c);
        if (abs(dx) > bbHalfW || abs(dy) > bbHalfH) continue;

        // Back-transform output -> stamp local. cos(-r)=cos(r), sin(-r)=-sin(r).
        float sx = (dx *  c + dy *  s) / sclX + stampHalfW;
        float sy = (dx * -s + dy *  c) / sclY + stampHalfH;
        int ix = int(floor(sx));
        int iy = int(floor(sy));
        if (ix < 0 || ix >= StampWidth || iy < 0 || iy >= StampHeight) continue;
        // The copy's cell of the atlas: its top left in the stamp texture.
        const int cols = max(AtlasCols, 1);
        const int cells = cols * max(AtlasRows, 1);
        const int cell = clamp(int(inst.cell + 0.5), 0, cells - 1);
        const int ox = (cell % cols) * StampWidth;
        const int oy = (cell / cols) * StampHeight;

        float4 texel;
        if (inst.softness > 0.0) {
            // Per-instance softness - twin of the MSL note (top two mip
            // levels excluded: a 2x2 / 1x1 mip of a disc is its bounding square).
            float maxLod = max(log2(float(max(StampWidth, StampHeight))) - 2.0, 0.0);
            float2 uv = float2(sx / float(StampWidth), sy / float(StampHeight));
            float lod = inst.softness * maxLod;
            float2 auv = uv;
            if (cells > 1) {
                // The cell held half a coarser-level texel inside it - twin of the MSL note.
                uint aw, ah;
                StampMips.GetDimensions(aw, ah);
                float2 cellSize = float2(StampWidth, StampHeight);
                float2 lo = float2(ox, oy);
                float2 inset = min(float2(0.5, 0.5) * exp2(ceil(lod)), cellSize * 0.5);
                auv = clamp(lo + float2(sx, sy), lo + inset, lo + cellSize - inset) / float2(aw, ah);
            }
            texel = StampMips.SampleLevel(StampSampler, auv, lod);
            // Edge fade against the bounding-box cut - twin of the MSL note.
            float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
            float fade = smoothstep(0.0, 0.3 * inst.softness, edge);
            // Premultiplied, colour fades with coverage under over (#1162).
            if (BlendMode == 0) texel.rgb *= fade;
            texel.a *= fade;
        } else {
            texel = StampTex.Load(int3(ix + ox, iy + oy, 0));
        }
        texel.rgb *= float3(inst.tintR, inst.tintG, inst.tintB);   // #432 P1b tint
        float srcAraw = texel.a;
        float srcA    = srcAraw * inst.opacity;

        if (BlendMode == 0) {
            // over (default), premultiplied in and out (#1162): the stamp
            // is premultiplied, so the copy is texel * opacity.
            if (srcA > 0.0) {
                outRGB = texel.rgb * inst.opacity + outRGB * (1.0 - srcA);
                outA   = srcA + outA * (1.0 - srcA);
            }
        } else if (srcAraw > 0.0) {
            // #432 height-domain blends: opacity dims the value, coverage
            // is the stamp's own alpha. max = tallest wins (the right
            // combine for overlapping height stamps); add = accumulate.
            float3 srcRGB = texel.rgb * inst.opacity;
            float cov = srcAraw * inst.opacity;
            if (BlendMode == 1) {
                outRGB = max(outRGB, srcRGB);
                // #432: coverage UNION, not max - max under-counts where two
                // AA edges overlap, darkening the seam between beads.
                outA   = cov + outA * (1.0 - cov);
            } else {
                outRGB = min(float3(1.0, 1.0, 1.0), outRGB + srcRGB);
                outA   = min(1.0, outA + cov);
            }
        }
        // ID write: independent of per-instance opacity, gated on stamp coverage.
        if (srcAraw >= 0.5) {
            idColor = float4(inst.r, inst.g, inst.b, 1.0);
        }
    }
            // The next chunk writes the list only past its first barrier,
            // which every thread reaches once done reading it here.
            listCount = 0;
        }
    }

    if (inBounds) {
        OutImage[gid.xy] = float4(outRGB, outA);
        OutId[gid.xy]    = idColor;
    }
}
)hlsl";

namespace {

struct ScatterPlaceParams {
    uint32_t outWidth, outHeight, maskWidth, maskHeight;
    uint32_t instanceCount, seed, tries, _p0;
};
static_assert(sizeof(ScatterPlaceParams) == 32, "ScatterPlaceParams must mirror the Metal layout");

struct ScatterAngleParams {
    int32_t outWidth, outHeight, stampWidth, stampHeight;
    int32_t instanceCount, mode, wrap, _a0;
    int32_t mapWidth, mapHeight;
    float   turn, _a1;
};
static_assert(sizeof(ScatterAngleParams) == 48, "ScatterAngleParams must mirror the Metal layout");

struct ApplyScatterParams {
    int32_t outWidth;
    int32_t outHeight;
    int32_t stampWidth;
    int32_t stampHeight;
    int32_t instanceCount;
    int32_t blendMode;   // 0 = over (default), 1 = max, 2 = add (#432)
    int32_t wrap;
    int32_t hasMask;
    float   bgR, bgG, bgB, bgA;
    int32_t maskWidth, maskHeight, atlasCols, atlasRows;   // stampWidth / Height are one cell's
};
static_assert(sizeof(ApplyScatterParams) == 64,
              "ApplyScatterParams must mirror the Metal ScatterParams layout");
static_assert(sizeof(ApplyScatterParams) % 16 == 0,
              "ApplyScatterParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::TryComputeApplyScatter(ID2D1Bitmap1* stamp,
                                          int outWidth, int outHeight,
                                          const float* instanceData, int instanceCount,
                                          const Color& bgColor, int blendMode,
                                          bool wrap, ID2D1Bitmap1* mask,
                                          const ScatterAngleMap& angle,
                                          const ScatterAtlas& atlas,
                                          const ScatterPlace& place,
                                          ID2D1Bitmap1** imageOut, ID2D1Bitmap1** idOut) {
    const auto d3d = _d3dContext.Lock();
    static_assert(sizeof(ApplyScatterParams) <= kComputeConstantBufferSize,
                  "ApplyScatterParams must fit the shared compute cbuffer");
    if (!stamp || !d3d || outWidth <= 0 || outHeight <= 0 || !imageOut || !idOut) {
        return false;
    }

    // RGBA8, legacy BGRA8, or a float stamp or mask (16F, 32F: a 32-bit
    // Gradient, an Alpha Merge), as Metal reads any format. Each is only ever
    // read through an SRV (Load / SampleLevel return logical RGBA as float
    // whatever the storage), and both outputs are fresh RGBA8 compute bitmaps,
    // so neither BGRA nor float needs a conversion. Refusing a float input
    // sent the node to the CPU path on Windows only (#1155).
    // The CPU port has no mip chain and ignores per-instance softness (#1148).
    auto readable = [](ID2D1Bitmap1* b) {
        const DXGI_FORMAT f = b->GetPixelFormat().format;
        return f == DXGI_FORMAT_R8G8B8A8_UNORM || f == DXGI_FORMAT_B8G8R8A8_UNORM
            || f == DXGI_FORMAT_R16G16B16A16_FLOAT || f == DXGI_FORMAT_R32G32B32A32_FLOAT;
    };
    auto* angleMap = (angle.mode == 1 || angle.mode == 2) ? static_cast<ID2D1Bitmap1*>(angle.texture) : nullptr;
    if (!readable(stamp) || (mask && !readable(mask)) || (angleMap && !readable(angleMap))) return false;

    ComPtr<ID3D11ShaderResourceView> stampSRV = CreateSRVForBitmap(stamp);
    if (!stampSRV) return false;
    ComPtr<ID3D11ShaderResourceView> maskSRV = mask ? CreateSRVForBitmap(mask) : nullptr;
    if (mask && !maskSRV) return false;

    ComPtr<ID2D1Bitmap1> imageBitmap, idBitmap;
    imageBitmap.Attach(AllocComputeBitmap(outWidth, outHeight));
    idBitmap.Attach(AllocComputeBitmap(outWidth, outHeight));
    if (!imageBitmap || !idBitmap) return false;

    D2D1_SIZE_U stampSize = stamp->GetPixelSize();
    const int n = (instanceCount > 0 && instanceData) ? instanceCount : 0;   // no cap (#1146)

    ApplyScatterParams params = {};
    params.outWidth = outWidth;
    params.outHeight = outHeight;
    // One cell of the atlas is the stamp the kernels see (ScatterAtlas).
    params.atlasCols = std::max(1, atlas.cols);
    params.atlasRows = std::max(1, atlas.rows);
    params.stampWidth = static_cast<int32_t>(stampSize.width) / params.atlasCols;
    params.stampHeight = static_cast<int32_t>(stampSize.height) / params.atlasRows;
    if (params.stampWidth <= 0 || params.stampHeight <= 0) return false;
    params.instanceCount = n;
    params.blendMode = blendMode;
    params.bgR = bgColor.r;
    params.bgG = bgColor.g;
    params.bgB = bgColor.b;
    params.bgA = bgColor.a;
    params.wrap = wrap ? 1 : 0;
    const bool placing = place.on && mask;
    params.hasMask = placing ? 2 : mask ? 1 : 0;
    params.maskWidth = mask ? static_cast<int32_t>(mask->GetPixelSize().width) : 1;
    params.maskHeight = mask ? static_cast<int32_t>(mask->GetPixelSize().height) : 1;

    // The instances at t2: the flat input layout (16 floats: 12 of #432 P1b
    // + softness + keepRand + 2 pad) IS the HLSL struct, so it uploads as-is.
    ComPtr<ID3D11ShaderResourceView> instanceSRV;
    ComPtr<ID3D11UnorderedAccessView> instanceUAV;
    if ((angleMap || placing) && n > 0) {
        // The place and angle passes rewrite this call's own copy of the
        // list, then the composite reads it.
        if (!CreateStructuredFloatBufferRW(_d3dDevice.Get(), instanceData, n, kScatterInstanceFloats,
                                           instanceSRV, instanceUAV)) {
            return false;
        }
    } else {
        instanceSRV = CreateStructuredFloatSRV(_d3dDevice.Get(), instanceData, n, kScatterInstanceFloats);
    }
    if (!instanceSRV) return false;
    if (placing && n > 0) {
        ID3D11ComputeShader* placeShader = GetOrCompileComputeShader(kScatterPlaceHLSL, "csScatterPlace");
        if (!placeShader) return false;
        ScatterPlaceParams pp = {};
        pp.outWidth = static_cast<uint32_t>(outWidth);
        pp.outHeight = static_cast<uint32_t>(outHeight);
        pp.maskWidth = static_cast<uint32_t>(params.maskWidth);
        pp.maskHeight = static_cast<uint32_t>(params.maskHeight);
        pp.instanceCount = static_cast<uint32_t>(n);
        pp.seed = place.seed;
        pp.tries = kScatterPlaceTries;
        if (!UploadComputeConstants(&pp, sizeof(pp))) return false;
        FlushFrameDraws();   // the mask is read through an SRV (contract 1)
        ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
        d3d->CSSetConstantBuffers(0, 1, cbs);
        ID3D11UnorderedAccessView* uavs[] = { instanceUAV.Get() };
        UINT initialCounts[] = { 0 };
        d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
        ID3D11ShaderResourceView* srvs[] = { maskSRV.Get() };
        d3d->CSSetShaderResources(0, 1, srvs);
        DispatchCompute(placeShader, static_cast<UINT>((n + 63) / 64), 1, 1);
        ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
        d3d->CSSetShaderResources(0, 1, nullSrvs);
        ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
        d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);   // contract 4
    }
    if (angleMap && n > 0) {
        // #1396: each copy's rotation from the map, at its (placed) centre.
        ComPtr<ID3D11ShaderResourceView> angleSRV = CreateSRVForBitmap(angleMap);
        ID3D11ComputeShader* angleShader = GetOrCompileComputeShader(kScatterResolveAngleHLSL, "csScatterResolveAngle");
        if (!angleSRV || !angleShader) return false;
        ScatterAngleParams ap = {};
        ap.outWidth = outWidth;
        ap.outHeight = outHeight;
        ap.stampWidth = params.stampWidth;
        ap.stampHeight = params.stampHeight;
        ap.instanceCount = n;
        ap.mode = angle.mode;
        ap.wrap = wrap ? 1 : 0;
        ap.mapWidth = static_cast<int32_t>(angleMap->GetPixelSize().width);
        ap.mapHeight = static_cast<int32_t>(angleMap->GetPixelSize().height);
        ap.turn = angle.turn;
        if (!UploadComputeConstants(&ap, sizeof(ap))) return false;
        // The map is read through an SRV: push D2D's batched draws (contract 1).
        FlushFrameDraws();
        ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
        d3d->CSSetConstantBuffers(0, 1, cbs);
        ID3D11UnorderedAccessView* uavs[] = { instanceUAV.Get() };
        UINT initialCounts[] = { 0 };
        d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
        ID3D11ShaderResourceView* srvs[] = { angleSRV.Get() };
        d3d->CSSetShaderResources(0, 1, srvs);
        DispatchCompute(angleShader, static_cast<UINT>((n + 63) / 64), 1, 1);
        ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
        d3d->CSSetShaderResources(0, 1, nullSrvs);
        ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
        d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);   // contract 4
    }

    // Each copy's cull box and keep, once (csScatterBounds), from the final
    // centres and rotations; the composite's tiles read only these.
    ComPtr<ID3D11ShaderResourceView> boundsSRV;
    if (n > 0) {
        ComPtr<ID3D11UnorderedAccessView> boundsUAV;
        if (!CreateStructuredFloatBufferRW(_d3dDevice.Get(), nullptr, n, 4, boundsSRV, boundsUAV)) return false;
        ID3D11ComputeShader* boundsShader = GetOrCompileComputeShader(kScatterBoundsHLSL, "csScatterBounds");
        if (!boundsShader) return false;
        if (!UploadComputeConstants(&params, sizeof(params))) return false;
        FlushFrameDraws();   // the mask is read through an SRV (contract 1)
        ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
        d3d->CSSetConstantBuffers(0, 1, cbs);
        ID3D11UnorderedAccessView* uavs[] = { boundsUAV.Get() };
        UINT initialCounts[] = { 0 };
        d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
        ID3D11ShaderResourceView* srvs[] = { instanceSRV.Get(), maskSRV ? maskSRV.Get() : stampSRV.Get() };
        d3d->CSSetShaderResources(0, 2, srvs);
        DispatchCompute(boundsShader, static_cast<UINT>((n + 63) / 64), 1, 1);
        ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr };
        d3d->CSSetShaderResources(0, 2, nullSrvs);
        ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
        d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);   // contract 4
    } else {
        boundsSRV = CreateStructuredFloatSRV(_d3dDevice.Get(), nullptr, 0, 4);   // one zero element
    }
    if (!boundsSRV) return false;

    bool needMips = false;
    for (int i = 0; i < n && !needMips; i++) {
        if (instanceData[i * kScatterInstanceFloats + 12] > 0.0f) needMips = true;   // softness
    }

    // Per-instance softness samples a MIPMAPPED copy of the stamp (twin of
    // the Metal blit + generateMipmaps). GENERATE_MIPS needs RENDER_TARGET
    // binding and an empty texture whose level 0 is then copied in.
    ComPtr<ID3D11ShaderResourceView> mipSRV;
    if (needMips) {
        ComPtr<ID3D11Texture2D> src = GetBackingTexture(stamp);
        if (src) {
            D3D11_TEXTURE2D_DESC sd;
            src->GetDesc(&sd);
            D3D11_TEXTURE2D_DESC md = sd;
            md.MipLevels = 0;
            md.Usage = D3D11_USAGE_DEFAULT;
            md.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
            md.CPUAccessFlags = 0;
            md.MiscFlags = D3D11_RESOURCE_MISC_GENERATE_MIPS;
            ComPtr<ID3D11Texture2D> mipTex;
            if (SUCCEEDED(_d3dDevice->CreateTexture2D(&md, nullptr, mipTex.GetAddressOf()))) {
                d3d->CopySubresourceRegion(mipTex.Get(), 0, 0, 0, 0, src.Get(), 0, nullptr);
                D3D11_SHADER_RESOURCE_VIEW_DESC vd = {};
                vd.Format = sd.Format;
                vd.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
                vd.Texture2D.MostDetailedMip = 0;
                vd.Texture2D.MipLevels = static_cast<UINT>(-1);
                if (SUCCEEDED(_d3dDevice->CreateShaderResourceView(mipTex.Get(), &vd, mipSRV.GetAddressOf()))) {
                    d3d->GenerateMips(mipSRV.Get());
                } else {
                    mipSRV.Reset();
                }
            }
        }
    }

    // 16x16 groups: the cooperative cull assumes 256 threads.
    if (!RunCompute({ .hlsl = kApplyScatterHLSL, .entry = "csApplyScatter",
                      .out = { imageBitmap.Get(), idBitmap.Get() },
                      .views = { stampSRV.Get(), mipSRV ? mipSRV.Get() : stampSRV.Get(), instanceSRV.Get(),
                                 boundsSRV.Get() },
                      .samplers = { GetLinearClampSampler() }, .groupSize = 16 },
                    params, outWidth, outHeight)) {
        return false;
    }
    *imageOut = imageBitmap.Detach();
    *idOut = idBitmap.Detach();
    return true;
}

bool D2DRenderer::ApplyScatter(void* stampTexture, int outWidth, int outHeight,
                                const float* instanceData, int instanceCount,
                                const Color& bgColor, int blendMode,
                                bool wrap, void* maskTexture,
                                const ScatterAngleMap& angle,
                                const ScatterAtlas& atlas,
                                const ScatterPlace& place,
                                void** imageOut, void** idOut) {
    if (!imageOut || !idOut) return false;
    *imageOut = nullptr;
    *idOut = nullptr;
    if (!stampTexture || outWidth <= 0 || outHeight <= 0) return false;
    if (instanceCount < 0) instanceCount = 0;
    if (instanceCount > 0 && !instanceData) return false;

    auto* stamp = static_cast<ID2D1Bitmap1*>(stampTexture);

    ID2D1Bitmap1* imageBitmap = nullptr;
    ID2D1Bitmap1* idBitmap = nullptr;
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTexture);
    if (TryComputeApplyScatter(stamp, outWidth, outHeight,
                               instanceData, instanceCount, bgColor, blendMode,
                               wrap, mask, angle, atlas, place, &imageBitmap, &idBitmap)) {
        *imageOut = imageBitmap;
        *idOut = idBitmap;
        return true;
    }
    // No native CPU fallback (#1156): one behaviour on both
    // platforms. Like Metal, a failed dispatch returns false, and the JS
    // executor's CPU path runs, warns and is counted
    // (_kernelFallbackCountForTests). A silent native port painted other
    // pixels (std::cos, an IEEE divide), which read as Scatter drifting
    // between two runs of one input.
    std::cerr << "[scatter] compute path failed (" << outWidth << "x" << outHeight << ", "
              << instanceCount << " instances); the JS CPU path takes over\n";
    std::cerr.flush();
    return false;
}


// ApplyParticles (HLSL twin of MetalRenderer.mm `applyParticles`, 2026-09)
//
// Analytic disc / ring / streak spray. Per pixel: coverage =
// 1 - smoothstep(band*(1-softness), band, dist), ramp >= 1 px. The particle
// list is a StructuredBuffer (thousands OK); each 16x16 group culls it
// cooperatively into groupshared memory in chunks of 256, compacted serially
// by thread 0 so the list keeps its order (the ID map is later-wins).
// Contract: js/src/nodes/generators/particles/README.md.
namespace {

constexpr int kParticleFloats = 12;

}  // namespace

const char* const kApplyParticlesHLSL = R"hlsl(
struct Particle {
    float cx, cy, radius, softness, opacity, rotation, extra;
    float idR, idG, idB, _p0, _p1;
};

StructuredBuffer<Particle> Particles : register(t0);
RWTexture2D<float4> OutImage : register(u0);
RWTexture2D<float4> OutId    : register(u1);

cbuffer ParticleParams : register(b0) {
    int   OutWidth, OutHeight, Count, ShapeType;   // shape 0 disc / 1 ring / 2 streak
    int   BlendMode, _q0, _q1, _q2;                // 0 over / 1 max / 2 add
    float ColR, ColG, ColB, _q3;
    float BgR, BgG, BgB, BgA;
};

#define PARTICLE_TILE 16
#define PARTICLE_THREADS 256
#define PARTICLE_LIST 1024

groupshared uint  gList[PARTICLE_LIST];
groupshared uint  gListCount;
groupshared uint  gFlags[PARTICLE_THREADS];

float particleCoverage(Particle q, int shape, float2 p) {
    float2 d = p - float2(q.cx, q.cy);
    float r = max(q.radius, 0.5);
    float dist;
    float band = r;
    if (shape == 2) {
        float c = cos(q.rotation), s = sin(q.rotation);
        float2 l = float2(d.x * c + d.y * s, -d.x * s + d.y * c);
        float halfLen = r * (max(q.extra, 1.0) - 1.0);
        l.x = max(abs(l.x) - halfLen, 0.0);
        dist = length(l);
    } else if (shape == 1) {
        float th = clamp(q.extra, 0.05, 1.0);
        float halfT = r * th * 0.5;
        dist = abs(length(d) - (r - halfT));
        band = halfT;
    } else {
        dist = length(d);
    }
    float edge1 = band;
    float edge0 = band * (1.0 - clamp(q.softness, 0.0, 1.0));
    if (edge1 - edge0 < 1.0) edge0 = edge1 - 1.0;
    return 1.0 - smoothstep(edge0, edge1, dist);
}

[numthreads(PARTICLE_TILE, PARTICLE_TILE, 1)]
void csApplyParticles(uint3 gid : SV_DispatchThreadID, uint3 groupId : SV_GroupID,
                      uint tindex : SV_GroupIndex) {
    const bool inBounds = gid.x < (uint)OutWidth && gid.y < (uint)OutHeight;
    const float2 tileMin = float2(groupId.xy) * (float)PARTICLE_TILE;
    const float2 tileMax = tileMin + (float)PARTICLE_TILE;
    const float2 px = float2(gid.xy) + 0.5;

    float3 outRGB = float3(BgR, BgG, BgB);
    float  outA   = BgA;
    float4 idColor = float4(0, 0, 0, 0);
    const float3 col = float3(ColR, ColG, ColB);

    if (tindex == 0) gListCount = 0;
    GroupMemoryBarrierWithGroupSync();

    const int chunks = (Count + PARTICLE_THREADS - 1) / PARTICLE_THREADS;
    for (int chunk = 0; chunk < chunks; chunk++) {
        int i = chunk * PARTICLE_THREADS + (int)tindex;
        uint hit = 0;
        if (i < Count) {
            Particle q = Particles[i];
            float ext = max(q.radius, 0.5) * (ShapeType == 2 ? max(q.extra, 1.0) : 1.0) + 1.0;
            hit = (q.cx + ext >= tileMin.x && q.cx - ext <= tileMax.x &&
                   q.cy + ext >= tileMin.y && q.cy - ext <= tileMax.y) ? 1u : 0u;
        }
        gFlags[tindex] = hit;
        GroupMemoryBarrierWithGroupSync();
        if (tindex == 0) {
            uint n = gListCount;
            for (int k = 0; k < PARTICLE_THREADS; k++) {
                if (gFlags[k] != 0) gList[n++] = (uint)(chunk * PARTICLE_THREADS + k);
            }
            gListCount = n;
        }
        GroupMemoryBarrierWithGroupSync();
        const bool flush = (gListCount > (uint)(PARTICLE_LIST - PARTICLE_THREADS)) || (chunk == chunks - 1);
        if (flush) {
            if (inBounds) {
                const uint n = gListCount;
                for (uint k = 0; k < n; k++) {
                    Particle q = Particles[gList[k]];
                    float cov = particleCoverage(q, ShapeType, px);
                    if (cov <= 0.0) continue;
                    float srcA = cov * q.opacity;
                    if (BlendMode == 1) {
                        outRGB = max(outRGB, col * srcA);
                        outA   = srcA + outA * (1.0 - srcA);
                    } else if (BlendMode == 2) {
                        outRGB = min(float3(1, 1, 1), outRGB + col * srcA);
                        outA   = min(1.0, outA + srcA);
                    } else {
                        float newA = srcA + outA * (1.0 - srcA);
                        if (newA > 0.0) {
                            outRGB = (col * srcA + outRGB * outA * (1.0 - srcA)) / newA;
                            outA   = newA;
                        }
                    }
                    if (cov >= 0.5) idColor = float4(q.idR, q.idG, q.idB, 1.0);
                }
            }
            GroupMemoryBarrierWithGroupSync();
            if (tindex == 0) gListCount = 0;
            GroupMemoryBarrierWithGroupSync();
        }
    }

    if (inBounds) {
        OutImage[gid.xy] = float4(outRGB, outA);
        OutId[gid.xy] = idColor;
    }
}
)hlsl";

namespace {

struct ApplyParticlesParams {
    int32_t outWidth, outHeight, count, shapeType;
    int32_t blendMode, _q0, _q1, _q2;
    float   colR, colG, colB, _q3;
    float   bgR, bgG, bgB, bgA;
};
static_assert(sizeof(ApplyParticlesParams) == 64, "ApplyParticlesParams must mirror the Metal layout");

}  // namespace

// Compute only: the JS definition carries the CPU rasterizer used when the
// kernel is unavailable, so there is no native CPU twin to drift.
bool D2DRenderer::ApplyParticles(int outWidth, int outHeight,
                                 const float* particleData, int particleCount,
                                 int shapeType, const Color& color, const Color& bgColor,
                                 int blendMode,
                                 void** imageOut, void** idOut) {
    if (!imageOut || !idOut) return false;
    *imageOut = nullptr;
    *idOut = nullptr;
    if (!_d3dDevice || outWidth <= 0 || outHeight <= 0) return false;
    if (particleCount < 0 || !particleData) particleCount = 0;

    // The particle list as a StructuredBuffer SRV.
    ComPtr<ID3D11ShaderResourceView> srv =
        CreateStructuredFloatSRV(_d3dDevice.Get(), particleData, particleCount, kParticleFloats);
    if (!srv) return false;

    ComPtr<ID2D1Bitmap1> imageBitmap, idBitmap;
    imageBitmap.Attach(AllocComputeBitmap(outWidth, outHeight));
    idBitmap.Attach(AllocComputeBitmap(outWidth, outHeight));
    if (!imageBitmap || !idBitmap) return false;

    ApplyParticlesParams p = {};
    p.outWidth = outWidth;
    p.outHeight = outHeight;
    p.count = particleCount;
    p.shapeType = shapeType;
    p.blendMode = blendMode;
    p.colR = color.r; p.colG = color.g; p.colB = color.b;
    p.bgR = bgColor.r; p.bgG = bgColor.g; p.bgB = bgColor.b; p.bgA = bgColor.a;
    // 16x16 groups: the cooperative cull assumes 256 threads.
    if (!RunCompute({ .hlsl = kApplyParticlesHLSL, .entry = "csApplyParticles",
                      .out = { imageBitmap.Get(), idBitmap.Get() }, .views = { srv.Get() }, .groupSize = 16 },
                    p, outWidth, outHeight)) {
        return false;
    }
    *imageOut = imageBitmap.Detach();
    *idOut = idBitmap.Detach();
    return true;
}

}  // namespace magerie
