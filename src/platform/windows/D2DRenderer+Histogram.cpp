// Histograms (#508, #1305), split out of D2DRenderer.cpp, which is at its
// size cap: ComputeHistogram, which reads the 256 bins back, BeginHistogram
// and PollHistogram, which give the same bins without the wait (#1308), and
// ComputeHistogramRange, which turns the same counts into Auto Levels' stats
// texture without a readback, and ComputeHistogramMatch, Match Histogram's
// table from two such counts. The Metal twin is
// platform/apple/shared/MetalRenderer+Histogram.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <unordered_map>
#include <utility>
#include <vector>

namespace magerie {

// ComputeHistogram (#508)
//
// 256-bin histogram over a texture. Direct port of MetalRenderer.mm's
// `computeHistogram256` kernel: channel 0 = Rec.601 luma of the straight
// (unpremultiplied) color, 1/2/3 = straight R/G/B; fully transparent pixels
// skipped. D2D bitmaps store premultiplied RGBA, so the unpack below makes
// the bins match the Mac kernel byte-for-byte. Integer atomic counts.
const char* const kComputeHistogramHLSL = R"hlsl(
Texture2D<float4> Input : register(t0);
RWStructuredBuffer<uint> Bins : register(u0);

cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    uint Channel;
    uint _pad0;
};

[numthreads(8, 8, 1)]
void csMain(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 px = Input.Load(int3(gid.xy, 0));
    float v;
    if (Channel == 4u) {
        v = px.a;   // alpha counts every pixel, transparent ones in bin 0 (#835)
    } else {
        if (px.a < (0.5 / 255.0)) return;
        float inv = 1.0 / max(px.a, 1e-5);
        float3 straight = px.rgb * inv;
        if (Channel == 1u) v = straight.r;
        else if (Channel == 2u) v = straight.g;
        else if (Channel == 3u) v = straight.b;
        else v = dot(straight, float3(0.299, 0.587, 0.114));
    }
    uint bin = (uint)clamp(round(v * 255.0), 0.0, 255.0);
    uint old;
    InterlockedAdd(Bins[bin], 1u, old);
}
)hlsl";

namespace {

struct HistogramParams {
    uint32_t width, height, channel, _pad0;
};
static_assert(sizeof(HistogramParams) % 16 == 0,
              "HistogramParams must be 16-byte aligned for cbuffer upload");

}  // namespace

// ComputeHistogramRange (#1305): Direct port of MetalRenderer.mm's
// `histogramRangeBins` + `histogramRangeStats`. The bins are counted as
// kComputeHistogramHLSL counts channel 0 (Tables 1), channels 1-3 (Tables 3,
// Bins[c * 256 + bin]) or alpha over every pixel (Tables 4, one table, as
// channel 4; Circular Splatter's stamp verdict, #1309); the stats pass writes
// Auto Levels' 2x1 texture.
// Tables == 0 exits first, as on Metal (its warm-up's zeroed arguments).
const char* const kHistogramRangeBinsHLSL = R"hlsl(
Texture2D<float4> Input : register(t0);
RWStructuredBuffer<uint> Bins : register(u0);

cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    uint Tables;
    uint _pad0;
};

[numthreads(8, 8, 1)]
void csHistogramRangeBins(uint3 gid : SV_DispatchThreadID) {
    if (Tables == 0u) return;
    if (gid.x >= Width || gid.y >= Height) return;
    float4 px = Input.Load(int3(gid.xy, 0));
    uint old;
    if (Tables == 4u) {
        uint abin = (uint)clamp(round(px.a * 255.0), 0.0, 255.0);
        InterlockedAdd(Bins[abin], 1u, old);
        return;
    }
    if (px.a < (0.5 / 255.0)) return;
    float inv = 1.0 / max(px.a, 1e-5);
    float3 straight = px.rgb * inv;
    if (Tables == 1u) {
        float v = dot(straight, float3(0.299, 0.587, 0.114));
        uint bin = (uint)clamp(round(v * 255.0), 0.0, 255.0);
        InterlockedAdd(Bins[bin], 1u, old);
    } else {
        [unroll] for (uint c = 0u; c < 3u; c++) {
            uint bin = (uint)clamp(round(straight[c] * 255.0), 0.0, 255.0);
            InterlockedAdd(Bins[c * 256u + bin], 1u, old);
        }
    }
}
)hlsl";

const char* const kHistogramRangeStatsHLSL = R"hlsl(
StructuredBuffer<uint> Bins : register(t0);
RWTexture2D<float4> OutTex : register(u0);

cbuffer Params : register(b0) {
    uint Tables;
    uint _pad0;
    uint _pad1;
    uint _pad2;
};

[numthreads(8, 8, 1)]
void csHistogramRangeStats(uint3 gid : SV_DispatchThreadID) {
    if (Tables == 0u) return;
    if (gid.x >= 2u || gid.y >= 1u) return;
    float3 o = float3(0.0, 0.0, 0.0);
    [unroll] for (uint c = 0u; c < 3u; c++) {
        uint base = (Tables == 3u ? c : 0u) * 256u;
        int lo = -1;
        int hi = -1;
        [loop] for (uint i = 0u; i < 256u; i++) {
            if (Bins[base + i] > 0u) {
                hi = int(i);
                if (lo < 0) lo = int(i);
            }
        }
        int v = lo < 0 ? 0 : (gid.x == 0u ? lo : hi);
        o[c] = float(v) / 255.0;
    }
    OutTex[gid.xy] = float4(o, 1.0);
}
)hlsl";

namespace {

struct HistogramRangeStatsParams {
    uint32_t tables, _pad0, _pad1, _pad2;
};
static_assert(sizeof(HistogramRangeStatsParams) % 16 == 0,
              "HistogramRangeStatsParams must be 16-byte aligned for cbuffer upload");

}  // namespace

ComPtr<ID3D11ShaderResourceView> D2DRenderer::CountHistogramTables(const D3DImmediateContext::Locked& d3d,
                                                                   void* texture, uint32_t tables) {
    if (!texture || !_d3dDevice || !d3d) return nullptr;
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);
    const D2D1_SIZE_U size = bitmap->GetPixelSize();
    const int width = static_cast<int>(size.width);
    const int height = static_cast<int>(size.height);
    if (width <= 0 || height <= 0) return nullptr;

    ComPtr<ID3D11ShaderResourceView> srv = CreateSRVForBitmap(bitmap);
    if (!srv) return nullptr;
    ID3D11ComputeShader* binsShader = GetOrCompileComputeShader(kHistogramRangeBinsHLSL, "csHistogramRangeBins");
    if (!binsShader) return nullptr;

    // Three 256-bin tables, zeroed at creation; Tables 1 and 4 fill only the first.
    constexpr uint32_t kBins = 3 * 256;
    std::vector<uint32_t> initData(kBins, 0u);
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = kBins * sizeof(uint32_t);
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS | D3D11_BIND_SHADER_RESOURCE;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = sizeof(uint32_t);
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = initData.data();
    ComPtr<ID3D11Buffer> binsBuf;
    if (FAILED(_d3dDevice->CreateBuffer(&bd, &init, binsBuf.GetAddressOf()))) return nullptr;
    D3D11_UNORDERED_ACCESS_VIEW_DESC uavDesc = {};
    uavDesc.Format = DXGI_FORMAT_UNKNOWN;
    uavDesc.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    uavDesc.Buffer.NumElements = kBins;
    ComPtr<ID3D11UnorderedAccessView> binsUav;
    if (FAILED(_d3dDevice->CreateUnorderedAccessView(binsBuf.Get(), &uavDesc, binsUav.GetAddressOf()))) return nullptr;
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = DXGI_FORMAT_UNKNOWN;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
    srvDesc.Buffer.NumElements = kBins;
    ComPtr<ID3D11ShaderResourceView> binsSrv;
    if (FAILED(_d3dDevice->CreateShaderResourceView(binsBuf.Get(), &srvDesc, binsSrv.GetAddressOf()))) return nullptr;

    const HistogramParams binsParams = { (uint32_t)width, (uint32_t)height, tables, 0u };
    if (!UploadComputeConstants(&binsParams, sizeof(binsParams))) return nullptr;

    // Reading the bitmap through an SRV: push D2D's batched commands first
    // (contract 1).
    FlushFrameDraws();
    ID3D11ShaderResourceView* srvs[] = { srv.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    ID3D11UnorderedAccessView* uavs[] = { binsUav.Get() };
    UINT initialCounts[] = { 0 };
    d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    DispatchCompute(binsShader, (UINT)((width + 7) / 8), (UINT)((height + 7) / 8), 1);
    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);
    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);   // contract 4
    return binsSrv;
}

void* D2DRenderer::ComputeHistogramRange(void* texture, int mode) {
    const auto d3d = _d3dContext.Lock();
    const uint32_t m = mode == 0 ? 1u : mode == 2 ? 4u : 3u;   // Tables
    ComPtr<ID3D11ShaderResourceView> binsSrv = CountHistogramTables(d3d, texture, m);
    if (!binsSrv) return nullptr;

    // The stats pass reads the bins as t0; nothing is mapped, so the CPU
    // never waits on the GPU here (ComputeHistogram does).
    ID2D1Bitmap1* out = AllocComputeBitmap(2, 1);
    const HistogramRangeStatsParams statsParams = { m, 0u, 0u, 0u };
    if (out &&
        RunCompute({ .hlsl = kHistogramRangeStatsHLSL, .entry = "csHistogramRangeStats",
                     .out = { out }, .views = { binsSrv.Get() } },
                   statsParams, 2, 1)) {
        return out;
    }
    if (out) out->Release();
    return nullptr;
}

// ComputeHistogramMatch (Match Histogram): direct port of
// MetalRenderer+Histogram.mm's `histogramMatchTable`. The bins of both
// pictures counted as ComputeHistogramRange counts them (Tables 1: luma, 3:
// R, G and B); with no reference the source's bins are bound in its place
// and never read (UseRef 0). Tables == 0 exits first, as on Metal.
const char* const kHistogramMatchTableHLSL = R"hlsl(
StructuredBuffer<uint> Src : register(t0);
StructuredBuffer<uint> Ref : register(t1);
RWTexture2D<float4> OutTex : register(u0);

cbuffer Params : register(b0) {
    uint Tables;
    uint UseRef;
    float Low;
    float Mid;
    float High;
    float _pad0;
    float _pad1;
    float _pad2;
};

float histogramMatchTarget(float q) {
    float v = q <= 0.5 ? Low + (q - 0.1) * (Mid - Low) / 0.4
                       : Mid + (q - 0.5) * (High - Mid) / 0.4;
    return clamp(v, 0.0, 1.0);
}

// A level's quantile with no reference: its share's middle, or the Mid, Low
// or High point its share holds. The Metal histogramMatchAnchored's twin.
float histogramMatchAnchored(uint below, uint n, uint total) {
    const float lo = float(below) / float(total);
    const float hi = float(below + n) / float(total);
    if (n > 0u) {
        if (lo <= 0.5 && 0.5 <= hi) return 0.5;
        if (lo <= 0.1 && 0.1 <= hi) return 0.1;
        if (lo <= 0.9 && 0.9 <= hi) return 0.9;
    }
    return (float(below) + 0.5 * float(n)) / float(total);
}

// The value of the first level whose share of the pixels holds point pt.
// The Metal histogramMatchLevel's twin.
float histogramMatchLevel(uint base, uint total, float pt) {
    uint acc = 0u;
    [loop] for (uint k = 0u; k < 256u; k++) {
        const uint n = Src[base + k];
        if (n > 0u && float(acc) / float(total) <= pt && pt <= float(acc + n) / float(total)) return float(k) / 255.0;
        acc += n;
    }
    return 1.0;
}

// Past the 10% and 90% points, on in value at that side's slope. The Metal
// histogramMatchValue's twin.
float histogramMatchValue(float q, float x, float3 at) {
    if (q < 0.1 && at.y > at.x) return clamp(Low - (at.x - x) * (Mid - Low) / (at.y - at.x), 0.0, 1.0);
    if (q > 0.9 && at.z > at.y) return clamp(High + (x - at.z) * (High - Mid) / (at.z - at.y), 0.0, 1.0);
    return histogramMatchTarget(q);
}

float matchChannel(uint c, uint i) {
    const uint base = (Tables == 3u ? c : 0u) * 256u;
    const float id = float(i) / 255.0;
    uint total = 0u;
    uint below = 0u;
    [loop] for (uint k = 0u; k < 256u; k++) {
        total += Src[base + k];
        if (k < i) below += Src[base + k];
    }
    if (total == 0u) return id;
    const float q = (float(below) + 0.5 * float(Src[base + i])) / float(total);
    if (UseRef == 0u) {
        const float3 at = float3(histogramMatchLevel(base, total, 0.1), histogramMatchLevel(base, total, 0.5),
                                 histogramMatchLevel(base, total, 0.9));
        return histogramMatchValue(histogramMatchAnchored(below, Src[base + i], total), id, at);
    }
    uint rtotal = 0u;
    [loop] for (uint k2 = 0u; k2 < 256u; k2++) rtotal += Ref[base + k2];
    if (rtotal == 0u) return id;
    const float target = q * float(rtotal);
    float v = 1.0;
    uint acc = 0u;
    [loop] for (uint k3 = 0u; k3 < 256u; k3++) {
        const uint n = Ref[base + k3];
        if (n > 0u && float(acc + n) >= target) {
            const float f = (target - float(acc)) / float(n);
            v = (float(k3) - 0.5 + f) / 255.0;
            break;
        }
        acc += n;
    }
    return clamp(v, 0.0, 1.0);
}

[numthreads(8, 8, 1)]
void csHistogramMatchTable(uint3 gid : SV_DispatchThreadID) {
    if (Tables == 0u) return;
    if (gid.x >= 256u || gid.y >= 1u) return;
    const uint i = gid.x;
    OutTex[gid.xy] = float4(matchChannel(0u, i), matchChannel(1u, i), matchChannel(2u, i), 1.0);
}
)hlsl";

namespace {

struct HistogramMatchParams {
    uint32_t tables, useRef;
    float low, mid, high, _pad0, _pad1, _pad2;
};
static_assert(sizeof(HistogramMatchParams) % 16 == 0,
              "HistogramMatchParams must be 16-byte aligned for cbuffer upload");

}  // namespace

void* D2DRenderer::ComputeHistogramMatch(void* texture, void* reference, int mode,
                                         float low, float mid, float high) {
    const auto d3d = _d3dContext.Lock();
    const uint32_t tables = mode == 1 ? 3u : 1u;
    ComPtr<ID3D11ShaderResourceView> srcSrv = CountHistogramTables(d3d, texture, tables);
    if (!srcSrv) return nullptr;
    ComPtr<ID3D11ShaderResourceView> refSrv = srcSrv;
    if (reference) {
        refSrv = CountHistogramTables(d3d, reference, tables);
        if (!refSrv) return nullptr;
    }

    // The table pass reads both sets of bins; nothing is mapped, so the CPU
    // never waits on the GPU here.
    ID2D1Bitmap1* out = AllocComputeBitmap(256, 1, D2D1_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_R16G16B16A16_FLOAT);
    const HistogramMatchParams params = { tables, reference ? 1u : 0u, low, mid, high, 0.0f, 0.0f, 0.0f };
    if (out &&
        RunCompute({ .hlsl = kHistogramMatchTableHLSL, .entry = "csHistogramMatchTable",
                     .out = { out }, .views = { srcSrv.Get(), refSrv.Get() } },
                   params, 256, 1)) {
        return out;
    }
    if (out) out->Release();
    return nullptr;
}

bool D2DRenderer::QueueHistogramPass(const D3DImmediateContext::Locked& d3d, void* texture, int width, int height,
                                     int channel, ComPtr<ID3D11Buffer>& outStaging) {
    if (!texture || !_d3dDevice || !d3d || width <= 0 || height <= 0) return false;
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);

    ComPtr<ID3D11ShaderResourceView> srv = CreateSRVForBitmap(bitmap);
    if (!srv) return false;  // e.g. WIC-loaded bitmap without SRV bind : caller falls back

    ID3D11ComputeShader* shader = GetOrCompileComputeShader(kComputeHistogramHLSL, "csMain");
    if (!shader) return false;

    constexpr uint32_t kBins = 256;
    std::vector<uint32_t> initData(kBins, 0u);

    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = kBins * sizeof(uint32_t);
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = sizeof(uint32_t);
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = initData.data();
    ComPtr<ID3D11Buffer> binsBuf;
    if (FAILED(_d3dDevice->CreateBuffer(&bd, &init, binsBuf.GetAddressOf()))) return false;

    D3D11_UNORDERED_ACCESS_VIEW_DESC uavDesc = {};
    uavDesc.Format = DXGI_FORMAT_UNKNOWN;
    uavDesc.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    uavDesc.Buffer.NumElements = kBins;
    ComPtr<ID3D11UnorderedAccessView> binsUav;
    if (FAILED(_d3dDevice->CreateUnorderedAccessView(binsBuf.Get(), &uavDesc,
                                                     binsUav.GetAddressOf()))) return false;

    HistogramParams params = {
        (uint32_t)width, (uint32_t)height,
        (uint32_t)std::max(0, std::min(4, channel)), 0u
    };
    if (!UploadComputeConstants(&params, sizeof(params))) return false;

    // Reading the bitmap through an SRV: push D2D's batched commands first
    // so the dispatch sees consistent pixels.
    FlushFrameDraws();

    ID3D11ShaderResourceView* srvs[] = { srv.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    ID3D11UnorderedAccessView* uavs[] = { binsUav.Get() };
    UINT initialCounts[] = { 0 };
    d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);

    DispatchCompute(shader, (UINT)((width + 7) / 8), (UINT)((height + 7) / 8), 1);

    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);
    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);

    // The 1 KB of bins into a staging buffer the CPU can map.
    D3D11_BUFFER_DESC sd = bd;
    sd.Usage = D3D11_USAGE_STAGING;
    sd.BindFlags = 0;
    sd.MiscFlags = 0;
    sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Buffer> staging;
    if (FAILED(_d3dDevice->CreateBuffer(&sd, nullptr, staging.GetAddressOf()))) return false;
    d3d->CopyResource(staging.Get(), binsBuf.Get());
    outStaging = std::move(staging);
    return true;
}

struct D2DRenderer::HistogramStore {
    struct Live {
        ComPtr<ID3D11Buffer> staging;
        ComPtr<ID3D11Query> done;   // D3D11_QUERY_EVENT issued after the copy
    };
    std::unordered_map<uint64_t, Live> live;
    uint64_t next = 1;
};

bool D2DRenderer::ComputeHistogram(void* texture, int width, int height, int channel,
                                   std::vector<uint32_t>& outBins) {
    const auto d3d = _d3dContext.Lock();
    ComPtr<ID3D11Buffer> staging;
    if (!QueueHistogramPass(d3d, texture, width, height, channel, staging)) return false;
    // A plain Map waits for the pass: BeginHistogram is the form that does not.
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    if (FAILED(d3d->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return false;
    const uint32_t* data = (const uint32_t*)mapped.pData;
    outBins.assign(data, data + 256);
    d3d->Unmap(staging.Get(), 0);
    return true;
}

uint64_t D2DRenderer::BeginHistogram(void* texture, int width, int height, int channel) {
    const auto d3d = _d3dContext.Lock();
    if (!d3d || !_d3dDevice) return 0;
    HistogramStore::Live entry;
    D3D11_QUERY_DESC qd = {};
    qd.Query = D3D11_QUERY_EVENT;
    if (FAILED(_d3dDevice->CreateQuery(&qd, entry.done.GetAddressOf())) || !entry.done) return 0;
    if (!QueueHistogramPass(d3d, texture, width, height, channel, entry.staging)) return 0;
    d3d->End(entry.done.Get());
    // Submit now, so the pass runs even if no frame presents before the poll
    // (PollHistogram asks the query without flushing), as BeginReadback does.
    d3d->Flush();
    if (!_histogramStore) _histogramStore = std::make_shared<HistogramStore>();
    const uint64_t ticket = _histogramStore->next++;
    _histogramStore->live.emplace(ticket, std::move(entry));
    return ticket;
}

IRenderer::ReadbackState D2DRenderer::PollHistogram(uint64_t ticket, std::vector<uint32_t>& outBins) {
    const auto d3d = _d3dContext.Lock();
    if (!_histogramStore || !d3d) return ReadbackState::Failed;
    auto it = _histogramStore->live.find(ticket);
    if (it == _histogramStore->live.end()) return ReadbackState::Failed;
    HistogramStore::Live& live = it->second;
    const HRESULT q = d3d->GetData(live.done.Get(), nullptr, 0, D3D11_ASYNC_GETDATA_DONOTFLUSH);
    if (q == S_FALSE) return ReadbackState::Pending;
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    const HRESULT hr = FAILED(q) ? q
        : d3d->Map(live.staging.Get(), 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, &mapped);
    if (hr == DXGI_ERROR_WAS_STILL_DRAWING) return ReadbackState::Pending;
    HistogramStore::Live entry = std::move(live);
    _histogramStore->live.erase(it);
    if (FAILED(hr)) {
        fprintf(stderr, "[d2d] histogram pass failed: 0x%08lx\n", static_cast<unsigned long>(hr));
        return ReadbackState::Failed;
    }
    const uint32_t* data = (const uint32_t*)mapped.pData;
    outBins.assign(data, data + 256);
    d3d->Unmap(entry.staging.Get(), 0);
    return ReadbackState::Ready;
}

void D2DRenderer::CancelHistogram(uint64_t ticket) {
    // D3D11 keeps the staging buffer alive until the GPU is done with it.
    if (_histogramStore) _histogramStore->live.erase(ticket);
}

}  // namespace magerie
