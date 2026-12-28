// Private to the Apple video engine (platform/apple/shared): the composition
// a descriptor becomes, shared by playback (AppleOwnedPlayback.mm) and
// export. Objective-C++ only.
#pragma once

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <Metal/Metal.h>

#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

#include "video/LiveRetryClock.h"

namespace magerie {

class TextureRegistry;

namespace avf {

constexpr int32_t kTimeScale = 60000;  // divisible by 24/25/30/60/1000-based rates

// Seconds -> CMTime on kTimeScale, ROUNDED to the nearest tick. Never
// CMTimeMakeWithSeconds: it truncates, so a frame time whose double sits a
// hair under its tick (13/30 s is 0.4333...3, x 60000 = 25999.999...) lands one
// tick early, and an exact-time seek or copyPixelBufferForItemTime there
// returns the PREVIOUS frame. A scrub, a clip edge or a playback-clock step
// then shows frame k-1 at t = k/fps for a scattered set of k.
inline CMTime SecondsToTime(double sec) {
    return CMTimeMake((int64_t)std::llround(sec * kTimeScale), kTimeScale);
}

// The composition BuildComposition reads
// ParseDescriptor fills it from the shared core's lowered composition
// (video/Descriptor.h, #819): every descriptor rule is already applied.

struct ParsedClip {
    std::string path;          // the source the core resolved (proxy or original)
    // Two-stream alpha (#419 V2b): the clip's LUMA-MATTE sibling (an ordinary
    // opaque H.264 whose luma IS the alpha; the color stream is `path`). Empty =
    // opaque clip (the stock composite path). The core drops a matte file that
    // is missing on disk (composited opaque) so a stale ref never black-frames.
    std::string mattePath;
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    double gain = 1.0;         // sound only: final linear gain (volume, mute) via AVAudioMix
    // Transforms / fit / fades (#419 V1). Defaults reproduce today's behavior
    // (aspect-fit, identity transform, full opacity, no fades) so a clip with
    // none of these fields renders byte-identically.
    std::string fit = "fit";   // "fit" | "fill" | "stretch" | "source"
    double tx = 0.0;           // raster-FRACTION x offset from the fitted position (0=centered)
    double ty = 0.0;           // raster-FRACTION y offset (0=centered)
    double scale = 1.0;        // scale RELATIVE to the fitted size (1=fitted)
    double rotation = 0.0;     // degrees, clockwise
    double opacity = 1.0;      // 0..1; multiplies the fade ramps
    double fadeInSec = 0.0;    // opacity ramp 0->1 (video) / gain ramp 0->g (audio) over the first N sec
    double fadeOutSec = 0.0;   // ramp back to 0 over the last N sec
    // Transitions are lowered by the shared core (video/Descriptor.h, #819)
    // before they get here. Set on the lowered TAIL clip of a custom-transition pair: per frame in
    // [transitionStart, transitionStart + transitionDur) the compositor
    // serves {conformed tail frame, conformed incoming frame, progress}
    // through the 2-input live service and, when served, draws the blended
    // output at the tail's z and SKIPS the incoming clip's own draw. A miss
    // renders the pair as lowered (opaque tail + incoming fade-in) = the
    // plain-dissolve fallback. Mirrors the Windows ClipSpec fields.
    std::string transitionGraphRef;
    double transitionStart = 0.0;
    double transitionDur = 0.0;
    int transitionIncomingClipId = -1;
    // Pairs a custom-transition tail with its incoming clip: the clip's index
    // in the core's lowered video list (ToParsed).
    int clipId = -1;
    // Volume envelope (#448 L1a): clip-relative (t, gain) points, sorted.
    // Non-empty REPLACES the flat `gain`; fades multiply.
    std::vector<std::pair<double, double>> volumeRamps;
    // Transform keyframes (#448 L1b): [t, x, y, scale, rotationDeg, opacity]
    // full snapshots, clip-relative, sorted. Non-empty REPLACES the static
    // transform (fit still frames the base); the CUSTOM compositor
    // interpolates per frame.
    std::vector<std::array<double, 6>> transformKeys;
    // Live frame service (#419 V3a spike): non-empty routes this clip's frames
    // through the main-thread JS provider before compositing.
    std::string liveFilter;
};

struct ParsedTrack {
    bool isAudio = false;              // sound clips only; otherwise picture only
    std::vector<ParsedClip> clips;     // sorted by timelineStart, none overlapping
};

struct ParsedComposition {
    bool ok = false;
    std::string error;
    int width = 0;
    int height = 0;
    double fps = 30;
    double duration = 0;
    // The video lanes (index 0 = bottom; they composite top-wins), then the
    // audio tracks, which mix (ToParsed in AppleVideoEngine.mm).
    std::vector<ParsedTrack> tracks;
    // EXPORT mode (#455): live filter requests wait without the realtime
    // timeout and skip the degrade cooldown (set by ExportCompositionSync).
    bool liveExportMode = false;
    // Test-only: force the custom AVVideoCompositing path even for a matte-free
    // (fully opaque) composition, to pin semantic equivalence with the stock
    // layer-instruction path (#419 V2b leg 3, acceptance pin b). Never set by
    // production descriptors; parsed from the "__forceCustomCompositor" flag.
    bool forceCustom = false;
    // #419 V2n: the in-node Video Render PREVIEW session sets this so the custom
    // compositor clears TRANSPARENT (alpha survives to a checkerboard behind the
    // preview Image). Timeline monitors + export never set it (opaque black).
    bool previewTransparent = false;
    // A video clip was left out because its source file does not exist (the
    // core's flag): an export with no video left reports the missing source.
    bool droppedMissingSource = false;
};

// useProxies=true (playback) prefers each clip's proxyPath; false (export)
// always reads the original source.
ParsedComposition ParseDescriptor(const std::string& json, bool useProxies);

// The assembled composition shared by playback and export: the timeline as an
// AVMutableComposition plus the manually built AVMutableVideoComposition
// (nil when no clips were inserted). Playback reads it with an AVAssetReader
// per pass; export drives an AVAssetReaderVideoCompositionOutput with it.
struct BuiltComposition {
    AVMutableComposition* composition = nil;
    AVMutableVideoComposition* videoComposition = nil;  // nil = no video clips
    AVMutableAudioMix* audioMix = nil;                  // nil = no audio clips
};

BuiltComposition BuildComposition(const ParsedComposition& comp);

// Give every instruction of `vc` one live-serve degrade state (the #455/#456
// cooldowns), so compositors made for successive readers of the composition
// share it. Playback only (#762): its frames decode ahead of the playhead,
// so the session, not the compositor, decides a replay and clears the
// cooldowns (ClearLiveCooldowns) on a backward seek and at a loop wrap.
void ShareLiveDegradeState(AVVideoComposition* vc);
void ClearLiveCooldowns(AVVideoComposition* vc);

// Paused live-filter retry (core/video/LiveRetryClock.h). Attach one retry
// signal to a PREVIEW composition (an export one is left alone); its
// compositors count live budget timeouts on it (LiveMissGen). Its caller
// shares the composition's degrade state too (ShareLiveDegradeState), so
// before a paused session recomposes to retry, RequestLiveRetryClear drops
// the shared cooldowns.
void AttachLiveRetrySignal(AVVideoComposition* vc);
uint64_t LiveMissGen(AVVideoComposition* vc);
void RequestLiveRetryClear(AVVideoComposition* vc);
// #768: the composition is gone (session destroyed, or swapped out); its
// live requests still in flight are dropped before they reach the provider.
void InvalidateLiveRequests(AVVideoComposition* vc);
// Requests dropped that way, or because their budget had already abandoned
// them, process-wide (the test binding reads it).
uint64_t LiveRequestsDroppedUnwanted();
int LiveRequestsQueued(const std::string& ref);   // TEST ONLY (#768)
// While on, composites give a live filter LivePausedBudgetMs (a retry).
void SetLivePausedBudget(AVVideoComposition* vc, bool on);
// The filter refs whose budget timed out on this composition.
std::vector<std::string> LiveMissedRefs(AVVideoComposition* vc);
// One policy step for a session (LiveRetryClock::Next) and its side of it:
// a Retry arms the paused budget and drops the cooldowns (the caller then
// recomposes); a GiveUp lists the missed refs in LiveFailedRefs under
// `owner`. Reset: a user seek or play, or a new composition.
LiveRetryClock::Step StepPausedLiveRetry(LiveRetryClock& clock, AVVideoComposition* vc,
                                         bool paused, double now, const void* owner);
void ResetPausedLiveRetry(LiveRetryClock& clock, AVVideoComposition* vc, const void* owner);

// Session texture
// A playback session's output texture, registered with the app's
// TextureRegistry, and the upload of a decoded frame into it. Main thread.
struct VideoGpu {
    void* device = nullptr;                  // id<MTLDevice>
    void* commandQueue = nullptr;            // id<MTLCommandQueue> (the renderer's)
    CVMetalTextureCacheRef texCache = nullptr;
    TextureRegistry* textures = nullptr;
};
struct SessionTexture {
    id<MTLTexture> texture = nil;   // strong ref; the registry holds its own +1
    std::string id;
    int w = 0;
    int h = 0;
};
void EnsureSessionTexture(const VideoGpu& gpu, SessionTexture& t, int w, int h);
void ReleaseSessionTexture(const VideoGpu& gpu, SessionTexture& t);
bool UploadPixelBuffer(const VideoGpu& gpu, CVPixelBufferRef pb, SessionTexture& t);

}  // namespace avf
}  // namespace magerie
