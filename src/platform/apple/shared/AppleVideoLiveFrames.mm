// The live frame service (#419 V3a), out of AppleVideoEngine.mm: the
// request map the compositor's render thread and main share, and the
// main-thread side of serving a request. Interface: AppleVideoLiveFrames.h.

#include "platform/apple/shared/AppleVideoLiveFrames.h"
#include "platform/apple/shared/AppleVideoInternal.h"
#include "platform/apple/shared/AppleVideoTrace.h"
#include "renderer/TextureRegistry.h"

#include <mutex>
#include <unordered_map>

// Live frame service (#419 V3a spike)
// Bridges the compositor's render thread to main-thread JS filter evaluation.
// Contract (single-owner request map, all decisions under sLiveMx):
// - Compositor thread creates a request + posts the retained source pixel
//   buffer to MAIN, then waits on the request semaphore with a timeout.
// - MAIN copies the frame into an owned registry texture (TextureRegistry
//   traffic stays main-thread by convention), invokes the JS provider, and
//   CompleteLiveFrame (also MAIN) resolves: releases the transient source id,
//   retains the output MTLTexture for the waiting compositor, signals.
// - Timeout: the compositor marks the request abandoned under the mutex; the
//   late completion then only cleans up. If the entry is already GONE at
//   timeout, completion was mid-flight: a second bounded wait consumes it.
// - ONLY CompleteLiveFrame erases map entries (single-owner rule), and the
//   main-queue block for a request NOBODY WAITS FOR (#768): one its budget
//   already abandoned, or whose owner (the session's composition) is gone.
//   That block resolves it without wrapping the source or calling the
//   provider, so no filter runs on main for a frame nobody will show, and no
//   destroyed session's request reaches a later provider.
// Spike-accepted gap: a provider that NEVER completes leaks its entry +
// transient source id (real impl adds a janitor; tracked in #455).

namespace {
struct MagerieLiveRequest {
    dispatch_semaphore_t sem = nullptr;
    void* outTex = nullptr;        // +1-retained id<MTLTexture> on success
    void* readyEvent = nullptr;    // +1 id<MTLEvent> the app queue signals readyValue on past outTex's writes (#946)
    uint64_t readyValue = 0;
    std::string srcId;             // transient source registry id (main-thread)
    std::string srcId2;            // second source (#456 transitions; else "")
    bool abandoned = false;        // guarded by sLiveMx
    std::string ref;               // the filter ref (test introspection, #768)
    // The requesting composition's liveness (#768); null = no owner to
    // check (an export, a thumbnail).
    std::shared_ptr<std::atomic<bool>> ownerAlive;
};
std::mutex sLiveMx;
uint64_t sLiveNextId = 1;
std::unordered_map<uint64_t, std::shared_ptr<MagerieLiveRequest>> sLiveRequests;
std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> sLiveProvider;
// #456: the 2-input transition twin (requestId, ref, srcA, srcB, progress,
// durationSec, w, h). Shares the request map + CompleteLiveFrame path.
std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> sLiveTransitionProvider;
magerie::TextureRegistry* sLiveTextures = nullptr;   // main-thread use only
// Degrade surfacing (#455): ref -> CFAbsoluteTime of the most recent miss.
// Written on the compositor render queue, read by the JS-facing getter on
// main; both under sLiveMx. A served frame erases its ref.
std::unordered_map<std::string, double> sLiveMissAt;
void* sLiveDevice = nullptr;                          // id<MTLDevice> (app device)
void* sLiveCommandQueue = nullptr;                    // id<MTLCommandQueue> (app queue)
void* sLiveReadyEvent = nullptr;                      // id<MTLEvent>, +1 (main-thread use, #946)
uint64_t sLiveReadyValue = 0;                         // its last signaled value (main)
CVMetalTextureCacheRef sLiveTexCache = nullptr;

// MAIN: copy the source frame into an owned BGRA texture registered in the
// TextureRegistry (the JS filter chain's input). "" on failure.
std::string MagerieLiveWrapSourceFrame(CVPixelBufferRef pb) {
    if (!sLiveTextures || !sLiveDevice || !sLiveCommandQueue || !sLiveTexCache) return "";
    const int w = (int)CVPixelBufferGetWidth(pb);
    const int h = (int)CVPixelBufferGetHeight(pb);
    if (w <= 0 || h <= 0) return "";
    id<MTLDevice> device = (__bridge id<MTLDevice>)sLiveDevice;
    MTLTextureDescriptor* desc = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                     width:(NSUInteger)w height:(NSUInteger)h mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite | MTLTextureUsageRenderTarget;
    id<MTLTexture> dst = [device newTextureWithDescriptor:desc];
    if (!dst) return "";
    CVMetalTextureRef cvTex = nullptr;
    if (CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, sLiveTexCache, pb, nullptr,
                                                  MTLPixelFormatBGRA8Unorm, w, h, 0, &cvTex) != kCVReturnSuccess || !cvTex) {
        if (cvTex) CFRelease(cvTex);
        return "";
    }
    id<MTLTexture> src = CVMetalTextureGetTexture(cvTex);
    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)sLiveCommandQueue;
    id<MTLCommandBuffer> cb = [queue commandBuffer];
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromTexture:src sourceSlice:0 sourceLevel:0
             sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(w, h, 1)
                toTexture:dst destinationSlice:0 destinationLevel:0
        destinationOrigin:MTLOriginMake(0, 0, 0)];
    [blit endEncoding];
    [cb commit];
    [cb waitUntilCompleted];
    CFRelease(cvTex);
    return sLiveTextures->RegisterTexture((__bridge_retained void*)dst, w, h);
}

// MAIN: req.outTex was written on the app queue, by kernels that may not have
// run yet, and the compositor samples it on its own queue (#946): an event the
// app queue signals behind them gives the compositor's pass a GPU-side wait.
void MagerieSignalLiveReady(MagerieLiveRequest& req) {
    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)sLiveCommandQueue;
    if (!queue) return;
    if (!sLiveReadyEvent) sLiveReadyEvent = (__bridge_retained void*)[queue.device newEvent];
    if (!sLiveReadyEvent) return;
    id<MTLCommandBuffer> cb = [queue commandBuffer];
    [cb encodeSignalEvent:(__bridge id<MTLEvent>)sLiveReadyEvent value:++sLiveReadyValue];
    [cb commit];
    req.readyEvent = (void*)CFRetain((CFTypeRef)sLiveReadyEvent);
    req.readyValue = sLiveReadyValue;
}

// COMPOSITOR THREAD: the served texture (+1, may be nullptr); its event goes
// to `outReady`, else is released.
void* TakeLiveResult(MagerieLiveRequest& req, MagerieLiveReady* outReady) {
    if (!req.readyEvent) return req.outTex;
    if (outReady) *outReady = { (__bridge_transfer id<MTLEvent>)req.readyEvent, req.readyValue };
    else CFRelease((CFTypeRef)req.readyEvent);
    req.readyEvent = nullptr;
    return req.outTex;
}

// MAIN THREAD (#768): the request if nobody waits for it any more (its budget
// abandoned it, or its owner is gone), taken out of the map; else null. The
// caller signals it and returns without calling the provider.
std::atomic<uint64_t> sLiveDroppedUnwanted{0};
std::shared_ptr<MagerieLiveRequest> TakeUnwantedLiveRequest(uint64_t reqId) {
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

}  // namespace

// COMPOSITOR THREAD: request a filtered frame; nullptr = degrade to the
// source. Returns a +1-retained id<MTLTexture> as void* (caller takes
// ownership with __bridge_transfer).
// *outTimedOut (optional): true when the provider did not answer within the
// budget (the paused retry's trigger); false for a served frame or an
// explicit failure.
// `ownerAlive` (optional, #768): the requesting composition's liveness.
void* MagerieRequestLiveFrame(NSString* ref, CVPixelBufferRef srcPb, double clipTime, int64_t timeoutMs,
                              bool* outTimedOut,
                              std::shared_ptr<std::atomic<bool>> ownerAlive,
                              MagerieLiveReady* outReady) {
    if (outTimedOut) *outTimedOut = false;
    std::shared_ptr<MagerieLiveRequest> req;
    uint64_t reqId = 0;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        if (!sLiveProvider || !sLiveTextures) return nullptr;
        reqId = sLiveNextId++;
        req = std::make_shared<MagerieLiveRequest>();
        req->sem = dispatch_semaphore_create(0);
        req->ownerAlive = std::move(ownerAlive);
        req->ref = ref.UTF8String ? ref.UTF8String : "";
        sLiveRequests[reqId] = req;
    }
    CVPixelBufferRetain(srcPb);
    MAGERIE_VIDEO_STAGE("L0 ct=%.4f qos=0x%x", clipTime, ::magerie::avf::VideoTraceQos());
    std::string refStr = ref.UTF8String ? ref.UTF8String : "";
    dispatch_async(dispatch_get_main_queue(), ^{
        if (auto unwanted = TakeUnwantedLiveRequest(reqId)) {   // #768
            MAGERIE_VIDEO_STAGE("LD ct=%.4f abandoned=%d", clipTime, (int)unwanted->abandoned);
            CVPixelBufferRelease(srcPb);
            dispatch_semaphore_signal(unwanted->sem);
            return;
        }
        const int fw = (int)CVPixelBufferGetWidth(srcPb);
        const int fh = (int)CVPixelBufferGetHeight(srcPb);
        std::string srcId = MagerieLiveWrapSourceFrame(srcPb);
        CVPixelBufferRelease(srcPb);
        std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> provider;
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            provider = sLiveProvider;
            auto it = sLiveRequests.find(reqId);
            if (it != sLiveRequests.end()) it->second->srcId = srcId;
        }
        if (srcId.empty() || !provider) {
            // Cannot serve: resolve as failure so the compositor degrades now.
            if (sLiveTextures && !srcId.empty()) sLiveTextures->ReleaseTexture(srcId);
            std::shared_ptr<MagerieLiveRequest> r;
            {
                std::lock_guard<std::mutex> lock(sLiveMx);
                auto it = sLiveRequests.find(reqId);
                if (it != sLiveRequests.end()) { r = it->second; sLiveRequests.erase(it); }
            }
            if (r) dispatch_semaphore_signal(r->sem);
            return;
        }
        MAGERIE_VIDEO_STAGE("L1 ct=%.4f", clipTime);
        provider(reqId, refStr, srcId, clipTime, fw, fh);
    });
    const long timedOut = dispatch_semaphore_wait(
        req->sem, dispatch_time(DISPATCH_TIME_NOW, timeoutMs * (int64_t)NSEC_PER_MSEC));
    MAGERIE_VIDEO_STAGE("L2 ct=%.4f timedOut=%d", clipTime, (int)(timedOut != 0));
    if (timedOut) {
        bool stillPending = false;
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            auto it = sLiveRequests.find(reqId);
            if (it != sLiveRequests.end()) { it->second->abandoned = true; stillPending = true; }
        }
        if (stillPending) {
            if (outTimedOut) *outTimedOut = true;
            return nullptr;   // late completion will clean up
        }
        // Completion was mid-flight (erased, not yet signaled): consume it.
        dispatch_semaphore_wait(req->sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(100 * NSEC_PER_MSEC)));
    }
    return TakeLiveResult(*req, outReady);   // may be nullptr (failure)
}

// COMPOSITOR THREAD: the 2-input transition twin (#456). Requests the custom
// transition graph's blend of two raster-conformed, ALREADY-RENDERED frames at
// `progress` in [0,1]; nullptr = degrade to the lowered dissolve. Same
// lifecycle as MagerieRequestLiveFrame; both source registrations ride one
// main-thread hop and both transient ids release in CompleteLiveFrame. The
// conform textures are freshly allocated per serve (never pooled like
// CVPixelBuffer-backed frames), so the registry adopts them directly - no
// defensive copy. Returns a +1-retained id<MTLTexture> as void*.
void* MagerieRequestLiveTransitionFrame(NSString* ref, id<MTLTexture> texA, id<MTLTexture> texB,
                                        double progress, double durationSec, int64_t timeoutMs,
                                        bool* outTimedOut,
                                        std::shared_ptr<std::atomic<bool>> ownerAlive,
                                        MagerieLiveReady* outReady) {
    if (outTimedOut) *outTimedOut = false;
    if (!texA || !texB) return nullptr;
    std::shared_ptr<MagerieLiveRequest> req;
    uint64_t reqId = 0;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        if (!sLiveTransitionProvider || !sLiveTextures) return nullptr;
        reqId = sLiveNextId++;
        req = std::make_shared<MagerieLiveRequest>();
        req->sem = dispatch_semaphore_create(0);
        req->ref = ref.UTF8String ? ref.UTF8String : "";
        sLiveRequests[reqId] = req;
    }
    std::string refStr = ref.UTF8String ? ref.UTF8String : "";
    const int fw = (int)texA.width;
    const int fh = (int)texA.height;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (auto unwanted = TakeUnwantedLiveRequest(reqId)) {   // #768
            dispatch_semaphore_signal(unwanted->sem);
            return;
        }
        std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> provider;
        magerie::TextureRegistry* tex;
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            provider = sLiveTransitionProvider;
            tex = sLiveTextures;
        }
        std::string srcA = tex ? tex->RegisterTexture((__bridge_retained void*)texA, fw, fh) : std::string();
        std::string srcB = tex ? tex->RegisterTexture((__bridge_retained void*)texB, (int)texB.width, (int)texB.height) : std::string();
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            auto it = sLiveRequests.find(reqId);
            if (it != sLiveRequests.end()) { it->second->srcId = srcA; it->second->srcId2 = srcB; }
        }
        if (srcA.empty() || srcB.empty() || !provider) {
            // Cannot serve: resolve as failure so the compositor degrades now.
            if (tex && !srcA.empty()) tex->ReleaseTexture(srcA);
            if (tex && !srcB.empty()) tex->ReleaseTexture(srcB);
            std::shared_ptr<MagerieLiveRequest> r;
            {
                std::lock_guard<std::mutex> lock(sLiveMx);
                auto it = sLiveRequests.find(reqId);
                if (it != sLiveRequests.end()) {
                    it->second->srcId.clear();   // released above; Complete must not double-release
                    it->second->srcId2.clear();
                    r = it->second;
                    sLiveRequests.erase(it);
                }
            }
            if (r) dispatch_semaphore_signal(r->sem);
            return;
        }
        provider(reqId, refStr, srcA, srcB, progress, durationSec, fw, fh);
    });
    const long timedOut = dispatch_semaphore_wait(
        req->sem, dispatch_time(DISPATCH_TIME_NOW, timeoutMs * (int64_t)NSEC_PER_MSEC));
    if (timedOut) {
        bool stillPending = false;
        {
            std::lock_guard<std::mutex> lock(sLiveMx);
            auto it = sLiveRequests.find(reqId);
            if (it != sLiveRequests.end()) { it->second->abandoned = true; stillPending = true; }
        }
        if (stillPending) {
            if (outTimedOut) *outTimedOut = true;
            return nullptr;   // late completion will clean up
        }
        // Completion was mid-flight (erased, not yet signaled): consume it.
        dispatch_semaphore_wait(req->sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(100 * NSEC_PER_MSEC)));
    }
    return TakeLiveResult(*req, outReady);   // may be nullptr (failure)
}

void MagerieLiveAttach(magerie::TextureRegistry* textures, void* device, void* commandQueue,
                       CVMetalTextureCacheRef texCache) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveTextures = textures;
    sLiveDevice = device;
    sLiveCommandQueue = commandQueue;
    sLiveTexCache = texCache;
}

void MagerieLiveDetach(magerie::TextureRegistry* textures) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveProvider = nullptr;
    sLiveTransitionProvider = nullptr;
    for (auto& [id, req] : sLiveRequests) {
        if (!req->srcId.empty() && textures) textures->ReleaseTexture(req->srcId);
        if (!req->srcId2.empty() && textures) textures->ReleaseTexture(req->srcId2);
        req->abandoned = true;
        dispatch_semaphore_signal(req->sem);
    }
    sLiveRequests.clear();
    sLiveMissAt.clear();
    sLiveTextures = nullptr;
    sLiveDevice = nullptr;
    sLiveCommandQueue = nullptr;
    sLiveTexCache = nullptr;
    if (sLiveReadyEvent) CFRelease((CFTypeRef)sLiveReadyEvent);
    sLiveReadyEvent = nullptr;
}

void MagerieLiveSetFrameProvider(MagerieLiveFrameProvider provider) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveProvider = std::move(provider);
}

void MagerieLiveSetTransitionProvider(MagerieLiveTransitionProvider provider) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveTransitionProvider = std::move(provider);
}

void MagerieLiveComplete(magerie::TextureRegistry* textures, uint64_t requestId, const std::string& outputTextureId) {
    std::shared_ptr<MagerieLiveRequest> req;
    bool abandoned = false;
    {
        std::lock_guard<std::mutex> lock(sLiveMx);
        auto it = sLiveRequests.find(requestId);
        if (it == sLiveRequests.end()) return;
        req = it->second;
        abandoned = req->abandoned;
        sLiveRequests.erase(it);
    }
    if (!req->srcId.empty()) textures->ReleaseTexture(req->srcId);
    if (!req->srcId2.empty()) textures->ReleaseTexture(req->srcId2);
    if (!abandoned && !outputTextureId.empty()) {
        void* tex = textures->GetTexture(outputTextureId);
        if (tex) { req->outTex = (void*)CFRetain((CFTypeRef)tex); MagerieSignalLiveReady(*req); }
    }
    dispatch_semaphore_signal(req->sem);
}

std::vector<std::string> MagerieLiveMissedWithin(double windowSec) {
    std::vector<std::string> out;
    const double now = CFAbsoluteTimeGetCurrent();
    std::lock_guard<std::mutex> lock(sLiveMx);
    for (auto it = sLiveMissAt.begin(); it != sLiveMissAt.end();) {
        if (now - it->second > 10.0) { it = sLiveMissAt.erase(it); continue; }   // janitor stale refs
        if (now - it->second <= windowSec) out.push_back(it->first);
        ++it;
    }
    return out;
}

void MagerieLiveNoteServed(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveMissAt.erase(ref);
}

void MagerieLiveNoteMiss(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    sLiveMissAt[ref] = CFAbsoluteTimeGetCurrent();
}

namespace magerie::avf {

uint64_t LiveRequestsDroppedUnwanted() { return sLiveDroppedUnwanted.load(std::memory_order_relaxed); }
int LiveRequestsQueued(const std::string& ref) {
    std::lock_guard<std::mutex> lock(sLiveMx);
    int n = 0;
    for (const auto& [id, r] : sLiveRequests) if (r->ref == ref) n++;   // abandoned or not: still behind main
    return n;
}

}  // namespace magerie::avf
