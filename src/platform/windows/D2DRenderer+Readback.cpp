// Async readback (#766, #1141): a texture's copy queued into a pooled staging
// texture, polled on a later frame, and read in place while mapped. Split out
// of D2DRenderer.cpp, which is at its size cap.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include "renderer/ReadbackStagingPool.h"
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <utility>
#include <vector>

namespace magerie {

using d2d::GetBackingTexture;

// Async readback store (#766). The copy into a staging texture and the Map
// run on the main thread through the immediate context. A Ready view reads
// the mapped staging memory in place (#1141: the copy of it out was a 64 MB
// memcpy on the main thread for a whole 4096^2 canvas); the last copy of the
// view unmaps it, under the D2D lock that serializes the immediate context,
// on whatever thread drops it (the PNG worker, usually), and hands the
// texture back to the pool (ReadbackStagingPool.h: the policy is the Metal
// renderer's too).
namespace {
using ReadbackStaging = magerie::ReadbackStagingPool<ComPtr<ID3D11Texture2D>>::Item;

// Staging sizes are bucketed to powers of two per side (64 px floor) so
// stroke crops of similar size share textures; a copy fills the top-left
// corner, and the view reads it at the texture's pitch.
struct StagingTextures {
    magerie::ReadbackStagingPool<ComPtr<ID3D11Texture2D>> pool;

    // A pooled texture that covers the bucket, or a new one. Main thread
    // (the device creates it; the device is free-threaded).
    bool Acquire(ID3D11Device* device, int w, int h, DXGI_FORMAT format, ReadbackStaging& out, bool* reused = nullptr) {
        const UINT bw = static_cast<UINT>(ReadbackStagingBucket(static_cast<size_t>(w), 64));
        const UINT bh = static_cast<UINT>(ReadbackStagingBucket(static_cast<size_t>(h), 64));
        const ReadbackStagingShape want = { bw, bh, static_cast<uint32_t>(format) };
        if (reused) *reused = false;
        if (pool.TakeIdle(want, static_cast<size_t>(bw) * bh * 4, out)) {
            if (reused) *reused = true;
            return true;
        }
        D3D11_TEXTURE2D_DESC sd = {};
        sd.Width = bw;
        sd.Height = bh;
        sd.MipLevels = 1;
        sd.ArraySize = 1;
        sd.Format = format;
        sd.SampleDesc.Count = 1;
        sd.Usage = D3D11_USAGE_STAGING;
        sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        out = ReadbackStaging{};
        if (FAILED(device->CreateTexture2D(&sd, nullptr, out.res.GetAddressOf())) || !out.res) return false;
        out.shape = want;
        out.bytes = static_cast<size_t>(bw) * bh * 4;
        magerie::ReadbackStagingPool<ComPtr<ID3D11Texture2D>>::NoteCreated();
        return true;
    }
    // Any thread.
    void Return(ReadbackStaging&& s) {
        if (s.res) pool.Return(std::move(s));
    }
};

// What a Ready view owns: the staging texture, mapped. Dropping the last copy
// of the view unmaps it under the D2D lock and pools it. The context and the
// lock are held by reference, so a lease outlives a device reset safely.
struct MappedReadbackLease {
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID2D1Multithread> lock;
    std::shared_ptr<StagingTextures> pool;
    ReadbackStaging staging;
    ~MappedReadbackLease() {
        if (lock) lock->Enter();
        if (ctx && staging.res) ctx->Unmap(staging.res.Get(), 0);
        if (lock) lock->Leave();
        if (pool) pool->Return(std::move(staging));
    }
};
} // namespace

struct D2DRenderer::ReadbackStore {
    struct Live {
        ReadbackStaging staging;
        ComPtr<ID3D11Query> done;   // D3D11_QUERY_EVENT issued after the copy
        int width = 0, height = 0;
        IRenderer::ReadbackFormat format = IRenderer::ReadbackFormat::RGBA8;
    };
    std::shared_ptr<StagingTextures> pool = std::make_shared<StagingTextures>();
    std::unordered_map<uint64_t, Live> live;
    uint64_t next = 1;
};

// ── Async readback (#766) ───────────────────────────────────────────────────
// ReadTextureData above maps a CPU_READ bitmap, which waits for the GPU to
// finish everything queued (21-37 ms on the frame after a stroke commit at
// 4096^2). Here the copy is queued into a staging texture instead, an event
// query marks when it lands, and the caller polls on a later frame. A Ready
// view reads the mapped staging in place (MappedReadbackLease).
namespace {
// MAGERIE_ENCODE_DIAG=1 (the recorder's switch): BeginReadback's main-thread
// split, one line per call (#1141: a line per slow call only hid how many
// calls the pool served), with the pool's running counts.
bool ReadbackDiagEnabled() {
    static const bool on = [] {
        const char* v = std::getenv("MAGERIE_ENCODE_DIAG");
        return v && v[0] && v[0] != '0';
    }();
    return on;
}
double ReadbackDiagMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
} // namespace

uint64_t D2DRenderer::BeginReadback(void* texture, int width, int height) {
    const bool diag = ReadbackDiagEnabled();
    const double t0 = diag ? ReadbackDiagMs() : 0.0;
    const auto d3d = _d3dContext.Lock();
    if (!texture || width <= 0 || height <= 0 || !_d3dDevice || !d3d || !_d2dContext) return 0;
    // Legacy D2D-only bitmaps have no D3D11 texture: read synchronously.
    ComPtr<ID3D11Texture2D> src = GetBackingTexture(static_cast<ID2D1Bitmap1*>(texture));
    if (!src) return 0;
    D3D11_TEXTURE2D_DESC desc;
    src->GetDesc(&desc);
    IRenderer::ReadbackFormat format;
    if (desc.Format == DXGI_FORMAT_R8G8B8A8_UNORM) format = IRenderer::ReadbackFormat::RGBA8;
    else if (desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM) format = IRenderer::ReadbackFormat::BGRA8;
    else return 0;   // float intermediates: ReadTextureData converts them
    if (desc.SampleDesc.Count != 1
        || static_cast<UINT>(width) > desc.Width || static_cast<UINT>(height) > desc.Height) return 0;
    if (!_readbackStore) _readbackStore = std::make_shared<ReadbackStore>();
    ReadbackStore& store = *_readbackStore;

    ReadbackStore::Live entry;
    bool reused = false;
    if (!store.pool->Acquire(_d3dDevice.Get(), width, height, desc.Format, entry.staging, &reused)) return 0;
    const double tAcquired = diag ? ReadbackDiagMs() : 0.0;
    D3D11_QUERY_DESC qd = {};
    qd.Query = D3D11_QUERY_EVENT;
    if (FAILED(_d3dDevice->CreateQuery(&qd, entry.done.GetAddressOf())) || !entry.done) {
        store.pool->Return(std::move(entry.staging));
        return 0;
    }
    // Interleaving rule 1: D2D's batched
    // commands reach the context first, so the copy reads what they drew.
    // The immediate context is in order: the copy lands after every job
    // already submitted (the crop included) and before anything later.
    const double tQuery = diag ? ReadbackDiagMs() : 0.0;
    FlushFrameDraws();
    const double tFlushed = diag ? ReadbackDiagMs() : 0.0;
    const D3D11_BOX box = { 0, 0, 0, static_cast<UINT>(width), static_cast<UINT>(height), 1 };
    d3d->CopySubresourceRegion(entry.staging.res.Get(), 0, 0, 0, 0, src.Get(), 0, &box);
    d3d->End(entry.done.Get());
    // Submit now, so the copy runs even if no frame presents before the poll
    // (PollReadback asks the query without flushing).
    d3d->Flush();
    if (diag) {
        const double t1 = ReadbackDiagMs();
        const ReadbackStagingStats s = ReadbackStagingStatsForTests();
        fprintf(stderr, "[TL-MAIN] d2d BeginReadback %dx%d staging=%s %.2f query=%.2f flushFrameDraws=%.2f copy+flush=%.2f total=%.2f ms"
                " (pool: created=%llu reused=%llu larger=%llu returned=%llu evicted=%llu refused=%llu)\n",
                width, height, reused ? "pooled" : "new", tAcquired - t0, tQuery - tAcquired,
                tFlushed - tQuery, t1 - tFlushed, t1 - t0,
                static_cast<unsigned long long>(s.created), static_cast<unsigned long long>(s.reused),
                static_cast<unsigned long long>(s.reusedLarger), static_cast<unsigned long long>(s.returned),
                static_cast<unsigned long long>(s.evicted),
                static_cast<unsigned long long>(s.refused));
    }

    entry.width = width;
    entry.height = height;
    entry.format = format;
    const uint64_t ticket = store.next++;
    store.live.emplace(ticket, std::move(entry));
    return ticket;
}

namespace {
// A mapped staging texture's top-left width x height as a view over the
// mapped rows (their pitch, not packed), owning the mapping: the last copy
// of the view unmaps it and pools the texture (MappedReadbackLease), on any
// thread. Main thread.
IRenderer::ReadbackState FinishReadback(const D3DImmediateContext::Locked& d3d, ComPtr<ID2D1Multithread> lock,
                                        std::shared_ptr<StagingTextures> pool, ReadbackStaging&& staging,
                                        const D3D11_MAPPED_SUBRESOURCE& mapped,
                                        int width, int height, IRenderer::ReadbackFormat format,
                                        IRenderer::ReadbackView& out) {
    auto lease = std::make_shared<MappedReadbackLease>();
    lease->ctx = d3d.get();
    lease->lock = std::move(lock);
    lease->pool = std::move(pool);
    lease->staging = std::move(staging);
    out.data = static_cast<const uint8_t*>(mapped.pData);
    out.owner = std::shared_ptr<const void>(std::move(lease));
    out.rowBytes = mapped.RowPitch;
    out.width = width;
    out.height = height;
    out.format = format;
    return IRenderer::ReadbackState::Ready;
}
} // namespace

IRenderer::ReadbackState D2DRenderer::PollReadback(uint64_t ticket, ReadbackView& out) {
    const auto d3d = _d3dContext.Lock();
    if (!_readbackStore || !d3d) return ReadbackState::Failed;
    ReadbackStore& store = *_readbackStore;
    auto it = store.live.find(ticket);
    if (it == store.live.end()) return ReadbackState::Failed;
    ReadbackStore::Live& live = it->second;
    const HRESULT q = d3d->GetData(live.done.Get(), nullptr, 0, D3D11_ASYNC_GETDATA_DONOTFLUSH);
    if (q == S_FALSE) return ReadbackState::Pending;
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    HRESULT hr = FAILED(q) ? q
        : d3d->Map(live.staging.res.Get(), 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, &mapped);
    if (hr == DXGI_ERROR_WAS_STILL_DRAWING) return ReadbackState::Pending;
    ReadbackStore::Live entry = std::move(live);
    store.live.erase(it);
    if (FAILED(hr)) {
        fprintf(stderr, "[d2d] async readback failed: 0x%08lx\n", static_cast<unsigned long>(hr));
        return ReadbackState::Failed;   // the staging texture is not pooled again
    }
    return FinishReadback(d3d, _d3dContext.LockObject(), store.pool, std::move(entry.staging), mapped,
                          entry.width, entry.height, entry.format, out);
}

IRenderer::ReadbackState D2DRenderer::WaitReadback(uint64_t ticket, ReadbackView& out) {
    const auto d3d = _d3dContext.Lock();
    if (!_readbackStore || !d3d) return ReadbackState::Failed;
    ReadbackStore& store = *_readbackStore;
    auto it = store.live.find(ticket);
    if (it == store.live.end()) return ReadbackState::Failed;
    ReadbackStore::Live entry = std::move(it->second);
    store.live.erase(it);
    // A plain Map waits for the copy (the flush boundaries only).
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    const HRESULT hr = d3d->Map(entry.staging.res.Get(), 0, D3D11_MAP_READ, 0, &mapped);
    if (FAILED(hr)) {
        fprintf(stderr, "[d2d] async readback wait failed: 0x%08lx\n", static_cast<unsigned long>(hr));
        return ReadbackState::Failed;
    }
    return FinishReadback(d3d, _d3dContext.LockObject(), store.pool, std::move(entry.staging), mapped,
                          entry.width, entry.height, entry.format, out);
}

void D2DRenderer::CancelReadback(uint64_t ticket) {
    if (!_readbackStore) return;
    // Releasing the staging texture mid-copy is safe: D3D11 keeps the
    // resource alive until the GPU is done with it. It is not pooled again.
    _readbackStore->live.erase(ticket);
}

} // namespace magerie
