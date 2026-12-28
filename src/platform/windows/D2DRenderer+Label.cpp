// LabelComponents: Flood Fill's region labels. Direct port
// of platform/apple/shared/MetalRenderer+Label.mm (the algorithm and why it
// ends are there; the contract is in IRenderer.h): union-find over one uint
// per pixel with InterlockedMin hooking, three dispatches at any size and
// shape. Init unites each 16x16 block in groupshared memory first and unite
// works only across block borders, as on Metal. Init and unite bind the
// parent buffer as u0 directly; the write pass
// reads it as t0 through RunCompute. Nothing is mapped, so the CPU never
// waits on the GPU here.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <cstdint>

namespace magerie {

// One cbuffer for all three kernels. Width == 0 exits first, as on Metal
// (its warm-up's zeroed arguments).
#define MAGERIE_LABEL_PRELUDE_HLSL R"hlsl(
#define LABEL_BG 0xFFFFFFFFu
#define LABEL_BLOCK 16u   // csLabelInit's group side
cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    float Threshold;
    uint Connectivity;
};
)hlsl"

const char* const kLabelInitHLSL = MAGERIE_LABEL_PRELUDE_HLSL R"hlsl(
Texture2D<float4> Input : register(t0);
RWStructuredBuffer<uint> Parent : register(u0);

groupshared uint Local[LABEL_BLOCK * LABEL_BLOCK];

// The union-find on the group's copy (csLabelUnite's, on local indices).
uint labelFindLocal(uint x) {
    uint p = Local[x];
    [loop] while (p != x) {
        x = p;
        p = Local[x];
    }
    return x;
}

void labelUnionLocal(uint a, uint b) {
    a = labelFindLocal(a);
    b = labelFindLocal(b);
    [loop] while (a != b) {
        if (a < b) { const uint t = a; a = b; b = t; }
        uint old;
        InterlockedMin(Local[a], b, old);
        if (old == a) return;
        a = labelFindLocal(old);
        b = labelFindLocal(b);
    }
}

[numthreads(16, 16, 1)]
void csLabelInit(uint3 gid : SV_DispatchThreadID, uint3 lid : SV_GroupThreadID, uint3 grp : SV_GroupID) {
    // Every thread reaches both barriers; one past the picture is background.
    const bool inside = gid.x < Width && gid.y < Height;
    const uint li = lid.y * LABEL_BLOCK + lid.x;
    bool fg = false;
    if (inside) fg = !(dot(Input.Load(int3(gid.xy, 0)).rgb, float3(0.299, 0.587, 0.114)) < Threshold);
    Local[li] = fg ? li : LABEL_BG;
    GroupMemoryBarrierWithGroupSync();
    if (fg) {
        // csLabelUnite's neighbours, those inside this block.
        if (lid.x > 0u && Local[li - 1u] != LABEL_BG) labelUnionLocal(li, li - 1u);
        if (lid.y > 0u) {
            const uint up = li - LABEL_BLOCK;
            if (Local[up] != LABEL_BG) labelUnionLocal(li, up);
            if (Connectivity == 8u) {
                if (lid.x > 0u && Local[up - 1u] != LABEL_BG) labelUnionLocal(li, up - 1u);
                if (lid.x + 1u < LABEL_BLOCK && Local[up + 1u] != LABEL_BG) labelUnionLocal(li, up + 1u);
            }
        }
    }
    GroupMemoryBarrierWithGroupSync();
    if (!inside) return;
    uint v = LABEL_BG;
    if (fg) {
        const uint r = labelFindLocal(li);
        v = (grp.y * LABEL_BLOCK + r / LABEL_BLOCK) * Width + grp.x * LABEL_BLOCK + r % LABEL_BLOCK;
    }
    Parent[gid.y * Width + gid.x] = v;
}
)hlsl";

const char* const kLabelUniteHLSL = MAGERIE_LABEL_PRELUDE_HLSL R"hlsl(
globallycoherent RWStructuredBuffer<uint> Parent : register(u0);

uint labelFind(uint x) {
    uint p = Parent[x];
    [loop] while (p != x) {
        x = p;
        p = Parent[x];
    }
    return x;
}

void labelUnion(uint a, uint b) {
    a = labelFind(a);
    b = labelFind(b);
    [loop] while (a != b) {
        if (a < b) { const uint t = a; a = b; b = t; }   // a: the larger root
        uint old;
        InterlockedMin(Parent[a], b, old);
        if (old == a) return;                           // a was a root: now under b
        // Another thread hooked a first: unite where it went with b.
        a = labelFind(old);
        b = labelFind(b);
    }
}

[numthreads(16, 16, 1)]
void csLabelUnite(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    // Every neighbour behind it in its own block: csLabelInit united them.
    const uint2 l = gid.xy % LABEL_BLOCK;
    if (l.x != 0u && l.y != 0u && (Connectivity != 8u || l.x != LABEL_BLOCK - 1u)) return;
    const uint i = gid.y * Width + gid.x;
    if (Parent[i] == LABEL_BG) return;
    // Background never changes, so a neighbour's value says which it is.
    if (gid.x > 0u && Parent[i - 1u] != LABEL_BG) labelUnion(i, i - 1u);
    if (gid.y == 0u) return;
    const uint up = i - Width;
    if (Parent[up] != LABEL_BG) labelUnion(i, up);
    if (Connectivity != 8u) return;
    if (gid.x > 0u && Parent[up - 1u] != LABEL_BG) labelUnion(i, up - 1u);
    if (gid.x + 1u < Width && Parent[up + 1u] != LABEL_BG) labelUnion(i, up + 1u);
}
)hlsl";

const char* const kLabelWriteHLSL = MAGERIE_LABEL_PRELUDE_HLSL R"hlsl(
StructuredBuffer<uint> Parent : register(t0);
RWTexture2D<float4> OutTex : register(u0);

[numthreads(8, 8, 1)]
void csLabelWrite(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    const uint i = gid.y * Width + gid.x;
    if (Parent[i] == LABEL_BG) {
        OutTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
        return;
    }
    uint x = i;
    uint p = Parent[x];
    [loop] while (p != x) {
        x = p;
        p = Parent[x];
    }
    const uint label = x + 1u;
    OutTex[gid.xy] = float4(float(label & 0xFFu), float((label >> 8) & 0xFFu),
                            float((label >> 16) & 0xFFu), float((label >> 24) & 0xFFu)) / 255.0;
}
)hlsl";

#undef MAGERIE_LABEL_PRELUDE_HLSL

namespace {

struct LabelParams {
    uint32_t width, height;
    float threshold;
    uint32_t connectivity;
};
static_assert(sizeof(LabelParams) % 16 == 0, "LabelParams must be 16-byte aligned for cbuffer upload");

}  // namespace

void* D2DRenderer::LabelComponents(void* texture, float threshold, int connectivity) {
    const auto d3d = _d3dContext.Lock();
    if (!texture || !_d3dDevice || !d3d) return nullptr;
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);
    const D2D1_SIZE_U size = bitmap->GetPixelSize();
    const uint64_t count = static_cast<uint64_t>(size.width) * size.height;
    // Raster indices and LABEL_BG must fit 32 bits.
    if (count == 0 || count >= 0xFFFFFFFFull) return nullptr;

    ComPtr<ID3D11ShaderResourceView> srv = CreateSRVForBitmap(bitmap);
    if (!srv) return nullptr;
    ID3D11ComputeShader* initShader = GetOrCompileComputeShader(kLabelInitHLSL, "csLabelInit");
    ID3D11ComputeShader* uniteShader = GetOrCompileComputeShader(kLabelUniteHLSL, "csLabelUnite");
    if (!initShader || !uniteShader) return nullptr;

    // GPU-only: csLabelInit writes every element before anything reads it.
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = static_cast<UINT>(count * sizeof(uint32_t));
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS | D3D11_BIND_SHADER_RESOURCE;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = sizeof(uint32_t);
    ComPtr<ID3D11Buffer> parentBuf;
    if (FAILED(_d3dDevice->CreateBuffer(&bd, nullptr, parentBuf.GetAddressOf()))) return nullptr;
    D3D11_UNORDERED_ACCESS_VIEW_DESC uavDesc = {};
    uavDesc.Format = DXGI_FORMAT_UNKNOWN;
    uavDesc.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    uavDesc.Buffer.NumElements = static_cast<UINT>(count);
    ComPtr<ID3D11UnorderedAccessView> parentUav;
    if (FAILED(_d3dDevice->CreateUnorderedAccessView(parentBuf.Get(), &uavDesc, parentUav.GetAddressOf()))) return nullptr;
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = DXGI_FORMAT_UNKNOWN;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
    srvDesc.Buffer.NumElements = static_cast<UINT>(count);
    ComPtr<ID3D11ShaderResourceView> parentSrv;
    if (FAILED(_d3dDevice->CreateShaderResourceView(parentBuf.Get(), &srvDesc, parentSrv.GetAddressOf()))) return nullptr;

    const LabelParams params = { size.width, size.height, threshold, connectivity == 4 ? 4u : 8u };
    if (!UploadComputeConstants(&params, sizeof(params))) return nullptr;
    const UINT gx = (size.width + 15) / 16, gy = (size.height + 15) / 16;   // csLabelInit's blocks

    // Reading the bitmap through an SRV: push D2D's batched commands first
    // (contract 1).
    FlushFrameDraws();
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    ID3D11UnorderedAccessView* uavs[] = { parentUav.Get() };
    UINT initialCounts[] = { 0 };
    d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
    ID3D11ShaderResourceView* srvs[] = { srv.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    DispatchCompute(initShader, gx, gy, 1);
    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);
    // D3D11 orders dispatches that share a UAV: unite sees every init write.
    DispatchCompute(uniteShader, gx, gy, 1);
    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);   // contract 4

    ID2D1Bitmap1* out = AllocComputeBitmap(static_cast<int>(size.width), static_cast<int>(size.height));
    if (out &&
        RunCompute({ .hlsl = kLabelWriteHLSL, .entry = "csLabelWrite",
                     .out = { out }, .views = { parentSrv.Get() } },
                   params, static_cast<int>(size.width), static_cast<int>(size.height))) {
        return out;
    }
    if (out) out->Release();
    return nullptr;
}

}  // namespace magerie
