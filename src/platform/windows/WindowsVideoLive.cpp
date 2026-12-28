// WindowsVideoLive.cpp - the live frame service: a compositor thread asks
// main-thread JS for a filtered or transition frame (#455, #456, #1052 c).
// Split out of WindowsVideoCompose.cpp.

#include "platform/windows/WindowsVideoInternal.h"
#include "platform/windows/WindowsVideoShare.h"

namespace magerie {
namespace winvideo {

namespace {

// ── Live frame service (#455 / #419 V3a) ────────────────────────────────────
// Bridges a compositor thread (the per-session DecodeLoop or the export loop) to
// main-thread JS filter evaluation, mirroring AppleVideoEngine's service.
// Contract (single-owner request map under sLiveMx):
// - The compositor thread creates a request, posts the source frame to the
//   MAIN thread, and blocks on the request's condvar with a 66ms timeout.
// - MAIN makes the source an engine-owned registry texture, invokes the
//   JS provider (which runs the filter chain + calls CompleteLiveFrame), and
//   CompleteLiveFrame (also MAIN) resolves: hands the output to the
//   compositor, releases the transient source id, signals the waiter.
// - Timeout: the compositor marks the request abandoned; a late CompleteLiveFrame
//   only cleans up. ONLY CompleteLiveFrame erases served/failed entries.
// The CPU compositor's frames cross as bytes: an upload and a readback per
// frame. The GPU compositor's cross as frames both devices share
// (WindowsVideoShare.h, #1052 c): no CPU copy. Spike-accepted gap (per #455): a
// provider that NEVER completes leaks its entry + transient source id (no
// janitor - not built).
struct WinLiveRequest {
    std::mutex mx;
    std::condition_variable cv;
    bool done = false;              // guarded by mx
    bool abandoned = false;         // guarded by sLiveMx
    std::string srcId;              // transient source registry id (main-thread)
    std::string srcId2;             // second source (#456 transitions; else "")
    std::string ref;                // the filter ref (test introspection, #768)
    LiveFrame out;                  // empty = degrade
    std::shared_ptr<FramePool> pool;           // answer shared
    std::shared_ptr<SharedFrame> reading[2];   // sources on the renderer's turn (main thread)
    // The requesting session's liveness (#768); null = no owner to check
    // (an export).
    std::shared_ptr<std::atomic<bool>> ownerAlive;
};
static std::mutex sLiveMx;
static uint64_t sLiveNextId = 1;
static std::unordered_map<uint64_t, std::shared_ptr<WinLiveRequest>> sLiveRequests;
static std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> sLiveProvider;
// #456: the 2-input transition twin (requestId, ref, srcA, srcB, progress,
// durationSec, w, h). Shares the request map + CompleteLiveFrame path.
static std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> sLiveTransitionProvider;
static TextureRegistry* sLiveTextures = nullptr;   // main-thread use only
static D2DRenderer* sLiveRenderer = nullptr;       // main-thread use only

// Per-ref timestamp of the most recent live-frame MISS, feeding the "catching
// up" chip via GetLiveDegradedRefs (mirror of Mac's sLiveMissAt). Written from
// compositor threads, read on the main thread - guarded by sLiveMx.
//
// WALL CLOCK, not composition time: the caller asks "did this ref miss within
// the last N seconds of real time". That is a different clock from the sibling
// `cooldown` map in BlitActiveClipLive, which is keyed on composition time `t`
// because it answers "has the playhead advanced past the retry point". Mac
// splits the same way (CFAbsoluteTimeGetCurrent vs t); don't merge them.
static std::unordered_map<std::string, double> sLiveMissAt;

static double LiveNowSec() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

// Compositor threads: record / clear a ref's degraded state. Realtime only -
// an export has no realtime budget, never degrade-cooldowns, and must not
// light up the UI indicator.
void LiveFrameNoteMiss(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveMissAt[ref] = LiveNowSec();
}
void LiveFrameNoteServed(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveMissAt.erase(ref);
}

}  // namespace

std::vector<std::string> LiveFrameDegradedRefs(double windowSec) {
    std::vector<std::string> out;
    const double now = LiveNowSec();
    std::lock_guard<std::mutex> lock(sLiveMx);
    for (auto it = sLiveMissAt.begin(); it != sLiveMissAt.end();) {
        if (now - it->second > 10.0) { it = sLiveMissAt.erase(it); continue; }   // janitor stale refs
        if (now - it->second <= windowSec) out.push_back(it->first);
        ++it;
    }
    return out;
}

void LiveFrameSetRegistry(TextureRegistry* textures, D2DRenderer* renderer) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveTextures = textures;
    sLiveRenderer = renderer;
    SetShareRenderer(renderer ? renderer->GetD3DDevice() : nullptr);
}
void LiveFrameSetProvider(std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> p) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveProvider = std::move(p);
}
void LiveTransitionSetProvider(std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> p) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveTransitionProvider = std::move(p);
}

namespace {

// MAIN THREAD. Ends the renderer's read turns once the filter's work on the
// sources is queued.
void EndReading(WinLiveRequest& req) {
    if (!req.reading[0] && !req.reading[1]) return;
    if (sLiveRenderer) {
        const auto d3d = sLiveRenderer->LockD3DContext();
        sLiveRenderer->GetD2DContext()->Flush();
        for (auto& f : req.reading) if (f) f->Release(Side::Renderer, false);
    }
    req.reading[0].reset();
    req.reading[1].reset();
}

// MAIN THREAD. Copies the output on the GPU into a frame from the request's
// pool. False without a pool, a D3D texture behind the output or a frame for
// it: the caller reads it back.
bool ShareOutput(WinLiveRequest& req, const std::string& outputId) {
    D2DRenderer* r = sLiveRenderer;
    int w = 0, h = 0;
    if (!req.pool || !r || req.pool->Device(Side::Renderer) != r->GetD3DDevice() ||
        !sLiveTextures->GetTextureInfo(outputId, w, h)) return false;
    auto* any = static_cast<ID2D1Bitmap*>(sLiveTextures->GetTexture(outputId));
    ComPtr<ID2D1Bitmap1> bitmap;
    ComPtr<IDXGISurface> surface;
    ComPtr<ID3D11Texture2D> src;
    if (!any || FAILED(any->QueryInterface(IID_PPV_ARGS(&bitmap))) || FAILED(bitmap->GetSurface(&surface)) ||
        FAILED(surface.As(&src))) return false;
    D3D11_TEXTURE2D_DESC d;
    src->GetDesc(&d);
    if (d.SampleDesc.Count != 1 || (UINT)w > d.Width || (UINT)h > d.Height) return false;
    const auto d3d = r->LockD3DContext();
    std::shared_ptr<SharedFrame> f = req.pool->Take(w, h, d.Format, Side::Renderer);
    if (!f) return false;
    r->GetD2DContext()->Flush();
    const D3D11_BOX box = { 0, 0, 0, (UINT)w, (UINT)h, 1 };
    d3d->CopySubresourceRegion(f->tex[(int)Side::Renderer].Get(), 0, 0, 0, 0, src.Get(), 0, &box);
    f->Release(Side::Renderer, true);
    d3d->Flush();
    req.out.shared = std::move(f);
    return true;
}

}  // namespace

// MAIN THREAD. Hands the served output to the waiting request (shared, else
// read back as CPU BGRA) and signals it. Single-owner: only this erases
// served/failed entries.
void LiveFrameComplete(uint64_t requestId, const std::string& outputTextureId) {
    std::shared_ptr<WinLiveRequest> req;
    bool abandoned = false;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        auto it = sLiveRequests.find(requestId);
        if (it == sLiveRequests.end()) return;
        req = it->second;
        abandoned = req->abandoned;
        sLiveRequests.erase(it);
    }
    if (sLiveTextures && !req->srcId.empty()) sLiveTextures->ReleaseTexture(req->srcId);
    if (sLiveTextures && !req->srcId2.empty()) sLiveTextures->ReleaseTexture(req->srcId2);
    EndReading(*req);
    if (!abandoned && sLiveTextures && !outputTextureId.empty() && !ShareOutput(*req, outputTextureId)) {
        // Readback returns RGBA (ReadTextureData swaps BGRA8->RGBA); the CPU
        // compositor wants BGRA, so swap R<->B back into the frame buffer.
        std::vector<uint8_t> rgba; int ow = 0, oh = 0;
        BgraFrame& out = req->out.bytes;
        if (sLiveTextures->ReadTextureData(outputTextureId, rgba, ow, oh)
            && ow > 0 && oh > 0 && rgba.size() >= (size_t)ow * oh * 4) {
            out.w = ow; out.h = oh;
            out.bgra.resize((size_t)ow * oh * 4);
            for (size_t i = 0; i < (size_t)ow * oh; i++) {
                out.bgra[i*4+0] = rgba[i*4+2]; // B <- R
                out.bgra[i*4+1] = rgba[i*4+1]; // G
                out.bgra[i*4+2] = rgba[i*4+0]; // R <- B
                out.bgra[i*4+3] = rgba[i*4+3]; // A
            }
        }
    }
    { std::lock_guard<std::mutex> lk(req->mx); req->done = true; }
    req->cv.notify_all();
}

namespace {

// MAIN THREAD (#768): the request if nobody waits for it any more (its budget
// abandoned it, or its session is gone), taken out of the map; else null. The
// caller wakes it and returns without uploading the source or calling the
// provider, so no filter runs for a frame nobody will show and no destroyed
// session's request reaches a later provider.
static std::atomic<uint64_t> sLiveDroppedUnwanted{0};
static std::shared_ptr<WinLiveRequest> TakeUnwantedLiveRequest(uint64_t reqId) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    auto it = sLiveRequests.find(reqId);
    if (it == sLiveRequests.end()) return nullptr;
    const auto& r = it->second;
    const bool ownerGone = r->ownerAlive && !r->ownerAlive->load(std::memory_order_acquire);
    if (!r->abandoned && !ownerGone) return nullptr;
    auto taken = r;
    sLiveRequests.erase(it);
    sLiveDroppedUnwanted.fetch_add(1, std::memory_order_relaxed);
    return taken;
}
static void WakeLiveRequest(const std::shared_ptr<WinLiveRequest>& r) {
    { std::lock_guard<std::mutex> lk(r->mx); r->done = true; }
    r->cv.notify_all();
}

// MAIN THREAD. A shared source as an engine-owned registry texture, the
// renderer's read turn taken ("" on failure; EndReading ends a taken turn).
std::string AdoptShared(const std::shared_ptr<SharedFrame>& f, WinLiveRequest& req, int slot,
                        TextureRegistry* tex) {
    D2DRenderer* r = sLiveRenderer;
    if (!r) return "";
    SetShareRenderer(r->GetD3DDevice());   // a recreated device: the compositors' next pools open on it
    if (!req.pool || req.pool->Device(Side::Renderer) != r->GetD3DDevice()) return "";
    {
        const auto d3d = r->LockD3DContext();
        if (!f->Acquire(Side::Renderer, false, 100)) return "";
    }
    req.reading[slot] = f;
    ComPtr<IDXGISurface> surface;
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(f->format, D2D1_ALPHA_MODE_PREMULTIPLIED);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
    ID2D1Bitmap1* bitmap = nullptr;   // the registry's: released on the main thread with the id
    if (FAILED(f->tex[(int)Side::Renderer].As(&surface)) ||
        FAILED(r->GetD2DContext()->CreateBitmapFromDxgiSurface(surface.Get(), &props, &bitmap))) return "";
    return tex->RegisterTexture(bitmap, f->w, f->h);
}

std::string LiveKey(const LiveAsk& ask) {
    return ask.transition ? "transition:" + ask.ref : ask.ref;
}

}  // namespace

// COMPOSITOR THREAD. Asks the provider for `ask`'s frame; fills `out` and
// returns true when SERVED, false to degrade (miss/timeout/failure).
// `timeoutMs` guards stalls: 66ms for realtime playback (the cooldown absorbs
// overruns); a large value for EXPORT, which has no realtime budget and must
// serve every frame. *outTimedOut (optional): true when the provider did not
// answer within the budget (the paused retry's trigger,
// core/video/LiveRetryClock.h); false for a served frame or an explicit
// failure. `cost` counts the frames crossing through CPU memory.
bool RequestLive(LiveAsk ask, LiveFrame& out, int timeoutMs, bool* outTimedOut,
                 std::shared_ptr<std::atomic<bool>> ownerAlive, ComposeCost* cost) {
    if (outTimedOut) *outTimedOut = false;
    const int n = ask.transition ? 2 : 1;
    if (ask.w <= 0 || ask.h <= 0) return false;
    for (int i = 0; i < n; i++)
        if (!ask.src[i].bgra && !ask.src[i].shared) return false;
    std::shared_ptr<WinLiveRequest> req;
    uint64_t reqId = 0;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        const bool provided = ask.transition ? (bool)sLiveTransitionProvider : (bool)sLiveProvider;
        if (!provided || !sLiveTextures) return false;
        reqId = sLiveNextId++;
        req = std::make_shared<WinLiveRequest>();
        req->ownerAlive = std::move(ownerAlive);
        req->ref = ask.ref;
        req->pool = ask.pool;
        sLiveRequests[reqId] = req;
    }
    // Bytes go over as RGBA, CreateTextureFromRGBABytes's order (true colors
    // for the filter): swapped once here.
    const size_t px = (size_t)ask.w * ask.h;
    std::array<std::shared_ptr<std::vector<uint8_t>>, 2> rgba;
    for (int i = 0; i < n; i++) {
        const uint8_t* s = ask.src[i].bgra;
        if (!s) continue;
        rgba[i] = std::make_shared<std::vector<uint8_t>>(px * 4);
        uint8_t* d = rgba[i]->data();
        for (size_t p = 0; p < px; p++) {
            d[p*4+0] = s[p*4+2]; d[p*4+1] = s[p*4+1];
            d[p*4+2] = s[p*4+0]; d[p*4+3] = s[p*4+3];
        }
        ask.src[i].bgra = nullptr;   // borrowed for this call only
        if (cost) cost->liveCpuHops++;
    }
    MainThreadQueue::Post([reqId, ask = std::move(ask), rgba, n]() {
        if (auto unwanted = TakeUnwantedLiveRequest(reqId)) { WakeLiveRequest(unwanted); return; }   // #768
        std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> filter;
        std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> transition;
        TextureRegistry* tex;
        std::shared_ptr<WinLiveRequest> r;
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            filter = sLiveProvider;
            transition = sLiveTransitionProvider;
            tex = sLiveTextures;
            auto it = sLiveRequests.find(reqId);
            if (it != sLiveRequests.end()) r = it->second;
        }
        if (!r) return;   // shut down: already woken
        std::string ids[2];
        bool ok = tex && (ask.transition ? (bool)transition : (bool)filter);
        for (int i = 0; ok && i < n; i++) {
            ids[i] = ask.src[i].shared ? AdoptShared(ask.src[i].shared, *r, i, tex)
                                       : tex->CreateTextureFromRGBABytes(rgba[i]->data(), ask.w, ask.h);
            ok = !ids[i].empty();
        }
        if (!ok) {
            // Cannot serve: resolve as failure now so the compositor degrades.
            for (const std::string& id : ids) if (!id.empty()) tex->ReleaseTexture(id);
            EndReading(*r);
            {
                std::lock_guard<std::mutex> lock(sLiveMx);
                sLiveRequests.erase(reqId);
            }
            WakeLiveRequest(r);
            return;
        }
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            r->srcId = ids[0];
            r->srcId2 = ids[1];
        }
        if (ask.transition) transition(reqId, ask.ref, ids[0], ids[1], ask.time, ask.durationSec, ask.w, ask.h);
        else filter(reqId, ask.ref, ids[0], ask.time, ask.w, ask.h);   // usually completes synchronously
    });
    {
        std::unique_lock<std::mutex> lk(req->mx);
        if (req->cv.wait_for(lk, std::chrono::milliseconds(timeoutMs), [&] { return req->done; })) {
            out = std::move(req->out);
            if (cost && !out.bytes.bgra.empty()) cost->liveCpuHops++;
            return !out.Empty();
        }
    }
    // Timed out: mark abandoned so a late completion only cleans up (single owner
    // still erases). Leak-on-never-complete is the accepted spike gap.
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        auto it = sLiveRequests.find(reqId);
        if (it != sLiveRequests.end()) it->second->abandoned = true;
    }
    if (outTimedOut) *outTimedOut = true;
    return false;
}

bool HasLiveClips(const std::vector<ClipDecoder>& decoders) {
    return std::any_of(decoders.begin(), decoders.end(), [](const ClipDecoder& d) {
        return !d.spec.liveFilter.empty() || !d.spec.transitionGraphRef.empty();
    });
}

bool LiveDue(const LiveServe& serve, const LiveAsk& ask, double t) {
    if (!serve.realtime) return true;
    auto it = serve.cooldown->find(LiveKey(ask));
    return it == serve.cooldown->end() || t >= it->second;
}

// Realtime: a miss parks the key for 0.5 s of composition time, a served frame
// clears it. Export: no budget, no cooldown.
bool ServeLive(LiveServe& serve, LiveAsk ask, double t, LiveFrame& out, ComposeCost* cost) {
    const std::string key = LiveKey(ask);
    const std::string ref = ask.ref;
    const bool filter = !ask.transition;
    const int timeoutMs = !serve.realtime ? 5000 : serve.budgetMs >= 0 ? serve.budgetMs : LivePreviewBudgetMs();
    bool timedOut = false;
    if (RequestLive(std::move(ask), out, timeoutMs, &timedOut, serve.owner, cost)) {
        if (serve.realtime) {
            serve.cooldown->erase(key);
            if (filter) LiveFrameNoteServed(ref);
        }
        return true;
    }
    if (!serve.realtime) return false;
    // A session that is gone (#768) shows this frame nowhere: its dropped
    // filter request is not a miss, and must not mark the ref degraded for the
    // sessions that are still here.
    if (filter && serve.owner && !serve.owner->load(std::memory_order_acquire)) return false;
    (*serve.cooldown)[key] = t + 0.5;
    if (filter) LiveFrameNoteMiss(ref);
    if (timedOut && serve.report) {
        serve.report->timeouts++;
        auto& refs = serve.report->filterRefs;
        if (filter && std::find(refs.begin(), refs.end(), ref) == refs.end()) refs.push_back(ref);
    }
    return false;
}

// MAIN THREAD, engine teardown. Tears down the live frame service so nothing
// touches a torn-down QuickJS/registry during process exit. Clears the provider
// + registry pointer (any MainThreadQueue lambda still in flight then sees no
// provider/registry and degrades WITHOUT calling into JS or the freed registry),
// releases the transient source textures leaked by never-completed requests
// (the accepted spike gap), and signals every pending waiter so a blocked
// compositor/export thread unblocks (degrades) instead of waiting out its
// timeout against a dead provider.
void LiveFrameShutdown() {
    std::vector<std::shared_ptr<WinLiveRequest>> pending;
    std::vector<std::string> srcIds;
    TextureRegistry* tex;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        sLiveProvider = nullptr;
        sLiveTransitionProvider = nullptr;
        tex = sLiveTextures;
        for (auto& [id, req] : sLiveRequests) {
            pending.push_back(req);
            if (!req->srcId.empty()) srcIds.push_back(req->srcId);
            if (!req->srcId2.empty()) srcIds.push_back(req->srcId2);
        }
        sLiveRequests.clear();
        sLiveTextures = nullptr;
        sLiveMissAt.clear();   // stale degrade state must not outlive the service
    }
    if (tex) for (const auto& id : srcIds) tex->ReleaseTexture(id);
    for (auto& req : pending) {
        EndReading(*req);
        { std::lock_guard<std::mutex> lk(req->mx); req->done = true; }
        req->cv.notify_all();
    }
    sLiveRenderer = nullptr;
    SetShareRenderer(nullptr);
}

// The engine's test reads of the live request map, which stays private to this
// file (#819 item 6).
uint64_t LiveRequestsDroppedUnwanted() {
    return sLiveDroppedUnwanted.load(std::memory_order_relaxed);
}
int LiveRequestsQueuedFor(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    int n = 0;
    for (const auto& [id, r] : sLiveRequests) if (r->ref == ref) n++;   // abandoned or not: still behind main
    return n;
}

}  // namespace winvideo
}  // namespace magerie
