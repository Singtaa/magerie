// ApplyKeyRegions: Flood Fill to Position, BBox Size and Gradient on the GPU
// (#1306). Direct port of platform/apple/shared/MetalRenderer+KeyRegions.mm
// (the passes and why they are exact are there; the contract is in
// IRenderer.h). Shader model 5 has no 64-bit integers, so the centroid's
// 64-bit sums and the JS hash's 56-bit product run on uint2 (lo, hi) pairs;
// the answers are the Metal kernel's to the bit. One source, four entries,
// one binding layout: t0 the key map, u0 the texture written (the verdict in
// the value pass, the output in the write pass), u1 the table, u2 the
// per-slot values. Nothing is mapped, so the CPU never waits on the GPU.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <cstdint>

namespace magerie {

const char* const kKeyRegionsHLSL = R"hlsl(
#define KR_SLOTS 65536u
#define KR_CELLS 10u
#define KR_PROBES 256u
#define KR_MAX_REGIONS 49152u
#define KR_EMPTY 0xFFFFFFFFu

cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    uint Mode;   // 0 Position, 1 BBox Size, 2 Gradient
    uint Seed;
};

Texture2D<float4> KeyMap : register(t0);
RWTexture2D<float4> OutTex : register(u0);
RWStructuredBuffer<uint> Table : register(u1);
RWStructuredBuffer<uint4> Payload : register(u2);

uint krKey(float4 c) {
    if ((uint)round(c.a * 255.0) == 0u) return KR_EMPTY;
    return ((uint)round(c.r * 255.0) << 16) | ((uint)round(c.g * 255.0) << 8) | (uint)round(c.b * 255.0);
}

uint krSlot(uint key) { return (key * 2654435761u) & (KR_SLOTS - 1u); }

// 64-bit unsigned arithmetic on (lo, hi).
uint2 krMul32(uint a, uint b) {
    const uint a0 = a & 0xFFFFu, a1 = a >> 16, b0 = b & 0xFFFFu, b1 = b >> 16;
    const uint p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
    const uint mid = p01 + p10;
    const uint midCarry = mid < p01 ? 1u : 0u;
    const uint lo = p00 + (mid << 16);
    const uint carry = lo < p00 ? 1u : 0u;
    return uint2(lo, p11 + (mid >> 16) + (midCarry << 16) + carry);
}
uint2 krAdd64(uint2 a, uint2 b) {
    const uint lo = a.x + b.x;
    return uint2(lo, a.y + b.y + (lo < a.x ? 1u : 0u));
}
uint2 krSub64(uint2 a, uint2 b) {
    return uint2(a.x - b.x, a.y - b.y - (a.x < b.x ? 1u : 0u));
}
bool krGe64(uint2 a, uint2 b) { return a.y > b.y || (a.y == b.y && a.x >= b.x); }
uint2 krShl64(uint2 a, uint n) {
    if (n == 0u) return a;
    return uint2(a.x << n, (a.y << n) | (a.x >> (32u - n)));
}

[numthreads(256, 1, 1)]
void csKeyRegionsClear(uint3 gid : SV_DispatchThreadID) {
    const uint i = gid.x;
    if (i < 2u) Table[i] = 0u;
    if (i >= KR_SLOTS) return;
    const uint s = 2u + i * KR_CELLS;
    Table[s] = KR_EMPTY;
    Table[s + 1u] = 0u; Table[s + 2u] = 0u; Table[s + 3u] = 0u; Table[s + 4u] = 0u; Table[s + 5u] = 0u;
    Table[s + 6u] = KR_EMPTY; Table[s + 7u] = KR_EMPTY;
    Table[s + 8u] = 0u; Table[s + 9u] = 0u;
}

[numthreads(16, 16, 1)]
void csKeyRegionsInsert(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    const uint key = krKey(KeyMap.Load(int3(gid.xy, 0)));
    if (key == KR_EMPTY) return;
    uint slot = krSlot(key);
    [loop] for (uint probe = 0u; probe < KR_PROBES; probe++) {
        const uint s = 2u + slot * KR_CELLS;
        uint existing = Table[s];
        if (existing == KR_EMPTY) {
            // InterlockedCompareExchange is strong: one try tells.
            uint prev;
            InterlockedCompareExchange(Table[s], KR_EMPTY, key, prev);
            if (prev == KR_EMPTY) {
                // Counted after the claim, so the cap is exact.
                uint regions;
                InterlockedAdd(Table[0], 1u, regions);
                if (regions >= KR_MAX_REGIONS) {
                    uint ignored;
                    InterlockedExchange(Table[1], 1u, ignored);
                }
                existing = key;
            } else {
                existing = prev;
            }
        }
        if (existing == key) {
            uint old;
            InterlockedAdd(Table[s + 1u], 1u, old);
            uint oldX;
            InterlockedAdd(Table[s + 2u], gid.x, oldX);
            if (oldX > 0xFFFFFFFFu - gid.x) InterlockedAdd(Table[s + 3u], 1u, old);
            uint oldY;
            InterlockedAdd(Table[s + 4u], gid.y, oldY);
            if (oldY > 0xFFFFFFFFu - gid.y) InterlockedAdd(Table[s + 5u], 1u, old);
            InterlockedMin(Table[s + 6u], gid.x);
            InterlockedMin(Table[s + 7u], gid.y);
            InterlockedMax(Table[s + 8u], gid.x);
            InterlockedMax(Table[s + 9u], gid.y);
            return;
        }
        slot = (slot + 1u) & (KR_SLOTS - 1u);
    }
    uint ignored;
    InterlockedExchange(Table[1], 1u, ignored);
}

// floor((510 * sum + d) / 2d), d = count * (size - 1): round(255 * mean /
// (size - 1)) half up, exactly. The quotient is at most 255 (sum is at most
// count * (size - 1)), so nine steps of long division find it.
uint krCentroid(uint2 sum, uint count, uint size) {
    if (size <= 1u || count == 0u) return 0u;
    const uint2 d = krMul32(count, size - 1u);
    const uint2 lo = krMul32(sum.x, 510u);
    uint2 rest = krAdd64(uint2(lo.x, lo.y + sum.y * 510u), d);
    const uint2 den = krShl64(d, 1u);
    uint q = 0u;
    [unroll] for (int bit = 8; bit >= 0; bit--) {
        const uint2 t = krShl64(den, (uint)bit);
        if (krGe64(rest, t)) {
            rest = krSub64(rest, t);
            q |= 1u << (uint)bit;
        }
    }
    return min(q, 255u);
}

uint krBoxSize(uint span, uint size) {
    if (size == 0u) return 0u;
    return min((510u * span + size) / (2u * size), 255u);
}

// The low 32 bits of the double the JS forms for key * by: the exact product
// rounded to 53 significant bits, half to even.
uint krJsProductLow32(uint key, uint by) {
    const uint2 p = krMul32(key, by);
    if (p.y < (1u << 21)) return p.x;   // 53 bits or fewer: exact
    const uint shift = (uint)firstbithigh(p.y) + 33u - 53u;
    const uint tieRest = 1u << (shift - 1u);
    const uint rest = p.x & ((1u << shift) - 1u);
    uint q = (p.x >> shift) | (p.y << (32u - shift));
    if (rest > tieRest || (rest == tieRest && (q & 1u) != 0u)) q += 1u;
    return q << shift;
}

uint krMulberry(inout uint s) {
    s += 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (s | 1u);
    t ^= t + (t ^ (t >> 7)) * (t | 61u);
    return t ^ (t >> 14);
}

[numthreads(256, 1, 1)]
void csKeyRegionsValue(uint3 gid : SV_DispatchThreadID) {
    const uint i = gid.x;
    if (i == 0u) OutTex[uint2(0, 0)] = float4(Table[1] != 0u ? 1.0 : 0.0, 0.0, 0.0, 1.0);
    if (i >= KR_SLOTS) return;
    const uint s = 2u + i * KR_CELLS;
    const uint key = Table[s];
    if (key == KR_EMPTY) return;
    if (Mode == 0u) {
        const uint count = Table[s + 1u];
        Payload[i] = uint4(krCentroid(uint2(Table[s + 2u], Table[s + 3u]), count, Width),
                           krCentroid(uint2(Table[s + 4u], Table[s + 5u]), count, Height), 0u, 255u);
        return;
    }
    const uint minX = Table[s + 6u], minY = Table[s + 7u], maxX = Table[s + 8u], maxY = Table[s + 9u];
    if (Mode == 1u) {
        Payload[i] = uint4(krBoxSize(maxX - minX + 1u, Width), krBoxSize(maxY - minY + 1u, Height), 0u, 255u);
        return;
    }
    uint state = Seed ^ krJsProductLow32(key, 0x9E3779B1u);
    krMulberry(state);
    const float angle = (float)krMulberry(state) * 1.46291807926715968e-9;   // 2 pi / 2^32
    const float cosA = cos(angle);
    const float sinA = sin(angle);
    const float p0 = (float)minX * cosA + (float)minY * sinA;
    const float p1 = (float)maxX * cosA + (float)minY * sinA;
    const float p2 = (float)minX * cosA + (float)maxY * sinA;
    const float p3 = (float)maxX * cosA + (float)maxY * sinA;
    const float lo = min(min(p0, p1), min(p2, p3));
    const float hi = max(max(p0, p1), max(p2, p3));
    Payload[i] = asuint(float4(cosA, sinA, lo, max(1.0, hi - lo)));
}

[numthreads(16, 16, 1)]
void csKeyRegionsWrite(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    const uint key = krKey(KeyMap.Load(int3(gid.xy, 0)));
    if (key == KR_EMPTY) {
        OutTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
        return;
    }
    uint slot = krSlot(key);
    [loop] for (uint probe = 0u; probe < KR_PROBES; probe++) {
        const uint k = Table[2u + slot * KR_CELLS];
        if (k == key) {
            const uint4 v = Payload[slot];
            if (Mode == 2u) {
                const float4 g = asfloat(v);
                const float proj = (float)gid.x * g.x + (float)gid.y * g.y;
                const float t = clamp((proj - g.z) / g.w, 0.0, 1.0);
                OutTex[gid.xy] = float4(t, t, t, 1.0);
            } else {
                OutTex[gid.xy] = float4(v) / 255.0;
            }
            return;
        }
        if (k == KR_EMPTY) break;
        slot = (slot + 1u) & (KR_SLOTS - 1u);
    }
    OutTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
}
)hlsl";

namespace {

constexpr UINT kSlots = 65536, kCells = 10;

struct KeyRegionsParams {
    uint32_t width, height, mode, seed;
};
static_assert(sizeof(KeyRegionsParams) % 16 == 0, "KeyRegionsParams must be 16-byte aligned for cbuffer upload");

}  // namespace

void* D2DRenderer::ApplyKeyRegions(void* keyMap, int mode, uint32_t gradientSeed, void** verdictOut) {
    if (verdictOut) *verdictOut = nullptr;
    const auto d3d = _d3dContext.Lock();
    if (!keyMap || !verdictOut || mode < 0 || mode > 2 || !_d3dDevice || !d3d) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(keyMap);
    const D2D1_SIZE_U size = src->GetPixelSize();
    if (size.width == 0 || size.height == 0) return nullptr;

    ComPtr<ID3D11ShaderResourceView> srv = CreateSRVForBitmap(src);
    if (!srv) return nullptr;
    auto makeBuffer = [&](UINT count, UINT stride, ComPtr<ID3D11Buffer>& buf,
                          ComPtr<ID3D11UnorderedAccessView>& uav) {
        D3D11_BUFFER_DESC bd = {};
        bd.ByteWidth = count * stride;
        bd.Usage = D3D11_USAGE_DEFAULT;
        bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
        bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
        bd.StructureByteStride = stride;
        if (FAILED(_d3dDevice->CreateBuffer(&bd, nullptr, buf.GetAddressOf()))) return false;
        D3D11_UNORDERED_ACCESS_VIEW_DESC desc = {};
        desc.Format = DXGI_FORMAT_UNKNOWN;
        desc.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
        desc.Buffer.NumElements = count;
        return SUCCEEDED(_d3dDevice->CreateUnorderedAccessView(buf.Get(), &desc, uav.GetAddressOf()));
    };
    // GPU-only: the clear pass writes every table cell before anything reads it.
    ComPtr<ID3D11Buffer> tableBuf, payloadBuf;
    ComPtr<ID3D11UnorderedAccessView> tableUav, payloadUav;
    if (!makeBuffer(2 + kSlots * kCells, sizeof(uint32_t), tableBuf, tableUav) ||
        !makeBuffer(kSlots, 4 * sizeof(uint32_t), payloadBuf, payloadUav)) return nullptr;

    // A float chain stays float; an 8-bit input gets RGBA8 (ComputeFormatMatchingInput).
    const DXGI_FORMAT inFormat = src->GetPixelFormat().format;
    const DXGI_FORMAT outFormat = (inFormat == DXGI_FORMAT_R16G16B16A16_FLOAT ||
                                   inFormat == DXGI_FORMAT_R32G32B32A32_FLOAT)
        ? inFormat : DXGI_FORMAT_R8G8B8A8_UNORM;
    ComPtr<ID2D1Bitmap1> output, verdict;
    output.Attach(AllocComputeBitmap(static_cast<int>(size.width), static_cast<int>(size.height),
                                     D2D1_ALPHA_MODE_PREMULTIPLIED, outFormat));
    verdict.Attach(AllocComputeBitmap(1, 1));
    if (!output || !verdict) return nullptr;
    ComPtr<ID3D11UnorderedAccessView> outUav = CreateUAVForBitmap(output.Get());
    ComPtr<ID3D11UnorderedAccessView> verdictUav = CreateUAVForBitmap(verdict.Get());
    if (!outUav || !verdictUav) return nullptr;

    ID3D11ComputeShader* clearShader = GetOrCompileComputeShader(kKeyRegionsHLSL, "csKeyRegionsClear");
    ID3D11ComputeShader* insertShader = GetOrCompileComputeShader(kKeyRegionsHLSL, "csKeyRegionsInsert");
    ID3D11ComputeShader* valueShader = GetOrCompileComputeShader(kKeyRegionsHLSL, "csKeyRegionsValue",
                                                                 UavTypesOf({ verdict.Get() }));
    ID3D11ComputeShader* writeShader = GetOrCompileComputeShader(kKeyRegionsHLSL, "csKeyRegionsWrite",
                                                                 UavTypesOf({ output.Get() }));
    if (!clearShader || !insertShader || !valueShader || !writeShader) return nullptr;

    const KeyRegionsParams params = { size.width, size.height, static_cast<uint32_t>(mode), gradientSeed };
    if (!UploadComputeConstants(&params, sizeof(params))) return nullptr;
    const UINT gx = (size.width + 15) / 16, gy = (size.height + 15) / 16;

    // Reading the bitmap through an SRV: push D2D's batched commands first
    // (contract 1). D3D11 orders dispatches that share a UAV, so each pass
    // sees the last one's writes.
    FlushFrameDraws();
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    const UINT initialCounts[3] = {};
    ID3D11UnorderedAccessView* clearUavs[] = { nullptr, tableUav.Get(), nullptr };
    d3d->CSSetUnorderedAccessViews(0, 3, clearUavs, initialCounts);
    DispatchCompute(clearShader, kSlots / 256, 1, 1);
    ID3D11ShaderResourceView* srvs[] = { srv.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    DispatchCompute(insertShader, gx, gy, 1);
    ID3D11UnorderedAccessView* valueUavs[] = { verdictUav.Get(), tableUav.Get(), payloadUav.Get() };
    d3d->CSSetUnorderedAccessViews(0, 3, valueUavs, initialCounts);
    DispatchCompute(valueShader, kSlots / 256, 1, 1);
    ID3D11UnorderedAccessView* writeUavs[] = { outUav.Get(), tableUav.Get(), payloadUav.Get() };
    d3d->CSSetUnorderedAccessViews(0, 3, writeUavs, initialCounts);
    DispatchCompute(writeShader, gx, gy, 1);
    ID3D11UnorderedAccessView* nullUavs[3] = {};
    d3d->CSSetUnorderedAccessViews(0, 3, nullUavs, initialCounts);   // contract 4
    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);

    *verdictOut = verdict.Detach();
    return output.Detach();
}

}  // namespace magerie
