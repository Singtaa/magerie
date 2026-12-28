// The live frame service (#419 V3a): the video compositor's render thread
// asks main-thread JS for a filtered frame, or a custom transition's blend,
// and waits for it. Private to the Apple video engine (platform/apple/shared):
// the compositor asks, AppleVideoEngine wires it and answers. Objective-C++
// only. Contract and lifecycle: AppleVideoLiveFrames.mm.
#pragma once

#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie { class TextureRegistry; }

// (requestId, ref, sourceTextureId, clipTime, width, height)
using MagerieLiveFrameProvider = std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)>;
// (requestId, ref, sourceA, sourceB, progress, durationSec, width, height), #456
using MagerieLiveTransitionProvider =
    std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)>;

// MAIN: the app registry, device (id<MTLDevice>), queue (id<MTLCommandQueue>)
// and texture cache the service wraps source frames with. Detach (#455) drops
// the providers, drains pending requests into the degrade path and clears them.
void MagerieLiveAttach(magerie::TextureRegistry* textures, void* device, void* commandQueue,
                       CVMetalTextureCacheRef texCache);
void MagerieLiveDetach(magerie::TextureRegistry* textures);
void MagerieLiveSetFrameProvider(MagerieLiveFrameProvider provider);
void MagerieLiveSetTransitionProvider(MagerieLiveTransitionProvider provider);
// MAIN: resolves a request; the only place a served one leaves the map.
void MagerieLiveComplete(magerie::TextureRegistry* textures, uint64_t requestId, const std::string& outputTextureId);
// Refs a live filter missed within the last windowSec (degrade surfacing, #455).
std::vector<std::string> MagerieLiveMissedWithin(double windowSec);
// COMPOSITOR THREAD: a served ref clears its miss; a missed one records it.
void MagerieLiveNoteServed(const std::string& ref);
void MagerieLiveNoteMiss(const std::string& ref);

// The event a served texture's writes are behind (#946): the app queue
// signals `value` on it once they have run. `event` is nil when nothing was served.
struct MagerieLiveReady { id<MTLEvent> event = nil; uint64_t value = 0; };

// COMPOSITOR THREAD: a filtered frame, or a transition's blend of two
// conformed frames; nullptr degrades. A +1-retained id<MTLTexture> as void*.
// A pass that samples it waits for `outReady` first (#946).
void* MagerieRequestLiveFrame(NSString* ref, CVPixelBufferRef srcPb, double clipTime, int64_t timeoutMs,
                              bool* outTimedOut = nullptr,
                              std::shared_ptr<std::atomic<bool>> ownerAlive = nullptr,
                              MagerieLiveReady* outReady = nullptr);
void* MagerieRequestLiveTransitionFrame(NSString* ref, id<MTLTexture> texA, id<MTLTexture> texB,
                                        double progress, double durationSec, int64_t timeoutMs,
                                        bool* outTimedOut = nullptr,
                                        std::shared_ptr<std::atomic<bool>> ownerAlive = nullptr,
                                        MagerieLiveReady* outReady = nullptr);
