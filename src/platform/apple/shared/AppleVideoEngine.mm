// AppleVideoEngine — AVFoundation implementation of IVideoEngine.
//
// REFERENCE IMPLEMENTATION: the Windows Media Foundation engine ports from
// this file's behavior.
//
// Descriptor JSON contract: VideoCompositionDesc in js/src/video/types.ts.
// The shared core reads and lowers it (src/core/video/Descriptor.h, #819), the
// same rules the Windows engine composes from, and the export settings through
// video/ExportSettings.h.
//
// Composition model: lowered descriptor → AVMutableComposition (one video
// track per lane; per-clip speed via scaleTimeRange) plus a manually
// built AVMutableVideoComposition (per-clip instructions aspect-fit each
// source into the render size and compose in rotation; empty filler
// instructions bridge gaps so the list tiles the whole duration). Playback
// (AppleOwnedPlayback.mm, #762) reads it with an AVAssetReader per pass and
// Tick() (main thread, once per App::Update) shows the frame for the
// session's clock in its persistent BGRA8 MTLTexture, registered in the
// TextureRegistry so <Image> elements bind it by id. Sampling a BGRA8Unorm
// texture returns semantic RGBA — no swizzle needed. Export drives an
// AVAssetReaderVideoCompositionOutput with the same composition.
//
// Multi-track (Phase 3A, #410): each lane gets its own composition
// track; where clips overlap in time across lanes the higher lane wins
// (per-segment layer instructions, top lane first). The core resolves
// overlaps within a track (an overwrite edit) before they get here. Clips whose raster differs from the composition raster (e.g. a
// downscaled editing proxy) are aspect-fit and centered into the render size.

#include "fs/FileSystem.h"
#include "video/Descriptor.h"
#include "video/ExportSettings.h"
#include "video/FrameSequence.h"
#include "video/IVideoEngine.h"
#include "video/IVideoEngineTestHooks.h"
#include "video/ProxyCache.h"
#include "video/LiveRetryClock.h"
#include "runtime/MainLoop.h"
#include "renderer/TextureRegistry.h"
#include "async/TaskQueue.h"
#include "async/DecodedImage.h"
#include "platform/apple/shared/MetalRenderer.h"
#include "platform/apple/shared/AppleVideoInternal.h"
#include "platform/apple/shared/AppleVideoFrameReader.h"
#include "platform/apple/shared/AppleVideoLiveFrames.h"
#include "platform/apple/shared/AppleVideoTrace.h"
#include "platform/apple/shared/AppleOwnedPlayback.h"

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <Metal/Metal.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <mutex>
#include <pthread/qos.h>
#include <string>
#include <thread>
#include <unistd.h>
#include <unordered_map>
#include <vector>

// Sync AVAsset property access (duration/tracks) is deprecated in favor of
// async load(...). We call it on TaskQueue workers where blocking is the
// point; the async APIs would force a second completion hop for no benefit.
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

// Custom video compositor for two-stream alpha (#419 V2b leg 3)
//
// Stock AVFoundation cannot source a matte: a clip's alpha lives in a SEPARATE
// luma-matte H.264 sibling (the alpha spike - no codec carries alpha portably,
// so OUR compositor reconstructs it). BuildComposition inserts each matte as an
// extra composition video track and, when ANY clip is matted (or a test forces
// it), replaces the stock layer-instruction path with a MagerieVideoComposition-
// Instruction list + this custom AVVideoCompositing class. Matte-FREE comps keep
// the stock path byte-for-byte (the whole existing pixel suite pins that).
//
// The compositor runs on ITS OWN serial queue with ITS OWN Metal command queue /
// pipeline / CVMetalTextureCache (device + pipeline shared once across instances;
// both immutable and thread-safe). It NEVER touches the app MetalRenderer state.
// One render pass per output frame: clear opaque black, then draw each layer
// bottom-to-top as a full-screen triangle whose fragment inverse-maps the output
// pixel to the color source's normalized uv (precomputed affine), samples color +
// matte, sets alpha = clipOpacity*fade * Rec.601(matte luma), and premultiplied-
// source-over blends. The math mirrors the merged Windows BlitClipTransform.

// Per-layer uniforms; byte-layout must match the MSL struct below (all 4-byte
// fields, tightly packed = 32 bytes, 16-aligned).
struct MagerieLayerUniforms {
    float a, b, c, d, tx, ty;   // output-pixel -> normalized color uv (CGAffineTransform)
    float alpha;                // clip opacity * fade at this composition time
    // 0 = opaque source (video frame; sampled alpha ignored), 1 = multiply
    // alpha by the matte track's luma, 2 = PREMULTIPLIED passthrough: the
    // source is an already-premultiplied frame whose own alpha must be
    // honored (a served #456 transition blend, a live-filtered frame) -
    // mirrors the Windows engine's OverlayFrameOnto premul source-over.
    // 3 = premultiplied passthrough times the matte's luma (a live-filtered
    // frame of a clip with a matte, #1060: a Color Key cuts, the matte too).
    uint32_t hasMatte;
};

static const char* kMagerieMatteMSL = R"MSL(
#include <metal_stdlib>
using namespace metal;

struct MagerieLayerUniforms {
    float a, b, c, d, tx, ty;
    float alpha;
    uint  hasMatte;
};

struct MagerieVOut { float4 pos [[position]]; };

vertex MagerieVOut magerie_matte_vertex(uint vid [[vertex_id]]) {
    MagerieVOut o;
    float x = (vid == 2) ? 3.0 : -1.0;   // full-screen triangle
    float y = (vid == 1) ? 3.0 : -1.0;
    o.pos = float4(x, y, 0.0, 1.0);
    return o;
}

// #419 V3a quality: edge-coverage AA on the clip's quad boundary (the binary
// in/out cutoff was the "jagged rotated borders" the stock compositor also has)
// + footprint-aware supersampling on downscale (single-tap bilinear skips
// detail once the footprint exceeds ~a texel: shimmer). 4-tap rotated-grid
// inside the footprint approximates area sampling at fullscreen-pass cost.
fragment float4 magerie_matte_fragment(MagerieVOut in [[stage_in]],
        texture2d<float> colorTex [[texture(0)]],
        texture2d<float> matteTex [[texture(1)]],
        constant MagerieLayerUniforms& u [[buffer(0)]]) {
    float2 pix = in.pos.xy;              // window coords: pixel centre at .5, +y down
    float2 uv = float2(u.a * pix.x + u.c * pix.y + u.tx,
                       u.b * pix.x + u.d * pix.y + u.ty);
    // UV footprint of one output pixel: how far uv.x and uv.y each move over
    // one pixel (the affine is constant per layer, so this is exact - no
    // fwidth needed).
    float2 fw = float2(length(float2(u.a, u.c)), length(float2(u.b, u.d)));
    // Edge coverage: how much of this pixel the clip covers, a ramp one output
    // pixel wide CENTRED on each edge. A pixel whose centre is half a pixel
    // inside is full, half a pixel outside is empty: a clip that ends on the
    // frame's edge is whole up to its last column and row (#1543).
    float2 in0 = clamp(uv / fw + 0.5, 0.0, 1.0);
    float2 in1 = clamp((1.0 - uv) / fw + 0.5, 0.0, 1.0);
    float cov = in0.x * in1.x * in0.y * in1.y;
    if (cov <= 0.0) return float4(0.0);   // clip does not cover -> lower layers show
    constexpr sampler smp(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 clampedUV = clamp(uv, float2(0.0), float2(1.0));
    // Downscale detection: footprint in TEXELS. > ~1.25 texels -> supersample
    // with a 4-tap rotated grid spread over the footprint (area-ish filter).
    float2 texSize = float2(colorTex.get_width(), colorTex.get_height());
    float2 fpTexels = fw * texSize;
    float4 col;
    float matteLuma = 1.0;
    if (max(fpTexels.x, fpTexels.y) > 1.25) {
        float2 o1 = fw * float2( 0.25,  0.25) * 0.5;
        float2 o2 = fw * float2(-0.25,  0.25) * 0.5;
        col = 0.25 * (colorTex.sample(smp, clamp(clampedUV + o1, float2(0.0), float2(1.0)))
                    + colorTex.sample(smp, clamp(clampedUV - o1, float2(0.0), float2(1.0)))
                    + colorTex.sample(smp, clamp(clampedUV + o2, float2(0.0), float2(1.0)))
                    + colorTex.sample(smp, clamp(clampedUV - o2, float2(0.0), float2(1.0))));
        if (u.hasMatte == 1u || u.hasMatte == 3u) {
            float4 m = 0.25 * (matteTex.sample(smp, clamp(clampedUV + o1, float2(0.0), float2(1.0)))
                             + matteTex.sample(smp, clamp(clampedUV - o1, float2(0.0), float2(1.0)))
                             + matteTex.sample(smp, clamp(clampedUV + o2, float2(0.0), float2(1.0)))
                             + matteTex.sample(smp, clamp(clampedUV - o2, float2(0.0), float2(1.0))));
            matteLuma = 0.299 * m.r + 0.587 * m.g + 0.114 * m.b;
        }
    } else {
        col = colorTex.sample(smp, clampedUV);   // BGRA8 sampled as semantic RGBA
        if (u.hasMatte == 1u || u.hasMatte == 3u) {
            float4 m = matteTex.sample(smp, clampedUV);
            matteLuma = 0.299 * m.r + 0.587 * m.g + 0.114 * m.b;   // Rec.601
        }
    }
    if (u.hasMatte >= 2u) {
        // Already premultiplied (a served #456 transition frame, a #1060
        // live-filtered frame): its own alpha carries - scale and pass through.
        return col * (u.alpha * cov * matteLuma);
    }
    float alpha = u.alpha * cov * matteLuma;
    if (alpha <= 0.0) return float4(0.0);
    return float4(col.rgb * alpha, alpha);   // premultiplied for source-over blend
}
)MSL";

// #419 V1: compose the user transform onto the FIT transform. `fit` selects the
// base scale - "fit" = aspect-fit (letterbox, today's default), "fill" = aspect-
// fill + crop, "stretch" = non-uniform to the render raster, "source" = 1:1
// centered. The user ops then apply about the render CENTER: `scale` relative to
// the fitted size, `rotationDeg` clockwise, and an x/y offset in raster FRACTIONS
// of the render size. With all defaults (fit, tx=ty=0, scale=1, rotation=0) this
// equals AspectFitTransform exactly, so the default path is byte-identical.
CGAffineTransform ClipLayerTransform(CGSize natural, CGAffineTransform preferredTransform,
                                     double renderW, double renderH,
                                     const std::string& fit, double tx, double ty,
                                     double scale, double rotationDeg) {
    CGRect disp = CGRectApplyAffineTransform(
        CGRectMake(0, 0, natural.width, natural.height), preferredTransform);
    const double dispW = fabs(disp.size.width);
    const double dispH = fabs(disp.size.height);
    double sx = 1.0, sy = 1.0;
    if (dispW > 0 && dispH > 0) {
        if (fit == "fill")         { sx = sy = MAX(renderW / dispW, renderH / dispH); }
        else if (fit == "stretch") { sx = renderW / dispW; sy = renderH / dispH; }
        else if (fit == "source")  { sx = sy = 1.0; }
        else                       { sx = sy = MIN(renderW / dispW, renderH / dispH); }  // "fit"
    }
    CGAffineTransform t = preferredTransform;
    t = CGAffineTransformConcat(t, CGAffineTransformMakeTranslation(-disp.origin.x, -disp.origin.y));
    t = CGAffineTransformConcat(t, CGAffineTransformMakeScale(sx, sy));
    t = CGAffineTransformConcat(t, CGAffineTransformMakeTranslation(
            (renderW - dispW * sx) / 2.0, (renderH - dispH * sy) / 2.0));
    // User ops about the render center, then a raster-fraction offset.
    const double cx = renderW / 2.0, cy = renderH / 2.0;
    CGAffineTransform u = CGAffineTransformMakeTranslation(cx + tx * renderW, cy + ty * renderH);
    u = CGAffineTransformRotate(u, rotationDeg * M_PI / 180.0);
    u = CGAffineTransformScale(u, scale, scale);
    u = CGAffineTransformTranslate(u, -cx, -cy);
    return CGAffineTransformConcat(t, u);
}

// One composited layer, bottom-to-top. Carries the same data ClipLayerTransform +
// ApplyClipOpacity consume in the stock path, precomputed into a single
// output-pixel -> normalized-uv affine (toUV) plus the time-varying fade inputs.
@interface MagerieCompositorLayer : NSObject
@property (nonatomic) CMPersistentTrackID colorTrackID;
@property (nonatomic) CMPersistentTrackID matteTrackID;   // kCMPersistentTrackID_Invalid = opaque
@property (nonatomic) CGAffineTransform toUV;             // output pixel -> normalized color uv
@property (nonatomic) double opacity;
@property (nonatomic) double fadeInSec;
@property (nonatomic) double fadeOutSec;
@property (nonatomic) double clipStart;
@property (nonatomic) double clipEnd;
// Transform keyframes (#448 L1b): packed [t,x,y,scale,rotDeg,opacity]*N
// doubles (nil = static toUV). The rebuild components let the compositor
// recompute the SAME ClipLayerTransform per frame from interpolated values.
@property (nonatomic, strong, nullable) NSData* transformKeys;
// Live frame service (#419 V3a): non-empty routes this layer's source
// frames through the main-thread JS provider before compositing.
@property (nonatomic, strong, nullable) NSString* liveFilterRef;
// ClipClock (#419 V3a): source-time mapping for live requests -
// clipTime = (t - clipStart) * clipSpeed + clipSourceIn.
@property (nonatomic) double clipSpeed;
@property (nonatomic) double clipSourceIn;
@property (nonatomic) CGSize naturalSize;
@property (nonatomic) CGAffineTransform preferredTransform;
@property (nonatomic, strong, nullable) NSString* fit;
@property (nonatomic) double renderW;
@property (nonatomic) double renderH;
// Custom transition pair (#456): stable parse-order clip id on EVERY layer;
// the lowered TAIL layer additionally carries the graph token + serve window
// and its incoming partner's clipId. Per frame in [transitionStart,
// transitionStart + transitionDur) the compositor serves {conformed tail,
// conformed incoming, progress} through the 2-input live service; a served
// frame draws at the tail's z and SKIPS the incoming layer, a miss renders
// the pair exactly as lowered (= the plain-dissolve fallback).
@property (nonatomic) int clipId;
@property (nonatomic, strong, nullable) NSString* transitionGraphRef;
@property (nonatomic) double transitionStart;
@property (nonatomic) double transitionDur;
@property (nonatomic) int transitionIncomingClipId;
@end
@implementation MagerieCompositorLayer
@end

/** Interpolated [x,y,scale,rotationDeg,opacity] at composition time t for a
 *  keyed layer (lerp between keys, hold outside). */
static void MagerieKeyedTransformAt(double t, MagerieCompositorLayer* L, double out[5]) {
    const double* d = (const double*)L.transformKeys.bytes;
    const size_t n = L.transformKeys.length / (6 * sizeof(double));
    const double tc = t - L.clipStart;
    auto keyAt = [&](size_t i, int f) { return d[i * 6 + f]; };
    if (tc <= keyAt(0, 0)) { for (int f = 0; f < 5; f++) out[f] = keyAt(0, f + 1); return; }
    if (tc >= keyAt(n - 1, 0)) { for (int f = 0; f < 5; f++) out[f] = keyAt(n - 1, f + 1); return; }
    for (size_t i = 0; i + 1 < n; i++) {
        if (tc >= keyAt(i, 0) && tc <= keyAt(i + 1, 0)) {
            const double span = keyAt(i + 1, 0) - keyAt(i, 0);
            const double f = span <= 1e-9 ? 1.0 : (tc - keyAt(i, 0)) / span;
            for (int k = 0; k < 5; k++) out[k] = keyAt(i, k + 1) + (keyAt(i + 1, k + 1) - keyAt(i, k + 1)) * f;
            return;
        }
    }
    for (int f = 0; f < 5; f++) out[f] = keyAt(n - 1, f + 1);
}

// Clip opacity at composition time t = base * piecewise-linear fade multiplier.
// Mirrors ApplyClipOpacity's opacityAt (Mac stock path) + Windows ClipOpacityAt.
static double MagerieClipOpacityAt(double t, MagerieCompositorLayer* L) {
    double m = 1.0;
    if (L.fadeInSec > 1e-6) {
        double local = t - L.clipStart;
        if (local < L.fadeInSec) m = fmin(m, fmax(0.0, local / L.fadeInSec));
    }
    if (L.fadeOutSec > 1e-6) {
        double fromEnd = L.clipEnd - t;
        if (fromEnd < L.fadeOutSec) m = fmin(m, fmax(0.0, fromEnd / L.fadeOutSec));
    }
    return L.opacity * fmax(0.0, fmin(1.0, m));
}

// Live-serve degrade state (#455/#456 cooldowns and the backward-jump clear)
// shared by every compositor that renders one composition. A compositor
// keeps its own unless the composition's instructions carry one: the owned
// playback path (#762) reads a composition with a new reader, and so a new
// compositor, after every seek and at every pass, and its cooldowns must
// outlive them as they outlive a seek. There the render time runs
// ahead of the playhead (frames decode ahead), so the compositor cannot tell
// a replay from a forward seek: the session clears the cooldowns itself on a
// backward seek and at a wrap (ClearLiveCooldowns). Locked: a cancelled
// reader's compositor can still be rendering while the next one starts.
@interface MagerieLiveDegradeState : NSObject
@property (nonatomic, strong) NSMutableDictionary<NSString*, NSNumber*>* cooldownUntil;
@end
@implementation MagerieLiveDegradeState
- (instancetype)init {
    if ((self = [super init])) _cooldownUntil = [NSMutableDictionary dictionary];
    return self;
}
@end

// Paused live-filter retry (core/video/LiveRetryClock.h), one per built
// composition and shared by every compositor that renders it. missGen: the
// compositor bumps it on a live budget TIMEOUT (not an explicit failure), and
// records the filter ref that missed (a transition has none: its fallback is
// the lowered dissolve, not a degraded clip). pausedBudget: a retry is under
// way, so composites give a filter LivePausedBudgetMs instead of the preview
// budget. epoch: bumped by the session at a retry and at a user seek or
// play; a composite counts its miss only if the epoch it STARTED in is still
// current, so a frame decoded ahead before the retry (the owned path reads
// several) cannot trigger another retry when it times out late. A
// composition with a retry signal always shares its degrade state
// (AppleOwnedPlayback.mm attaches both), so a retry clears the cooldowns
// there, directly (RequestLiveRetryClear).
@interface MagerieLiveRetrySignal : NSObject
- (void)noteMiss:(nullable NSString*)filterRef epoch:(uint64_t)epoch;
- (uint64_t)epoch;
- (void)bumpEpoch;
- (uint64_t)missGen;
- (std::vector<std::string>)missedRefs;
- (void)setPausedBudget:(bool)on;
- (bool)pausedBudget;
// #768: the composition's liveness, carried by each of its live requests.
// invalidate: the session is gone or swapped this composition out.
- (std::shared_ptr<std::atomic<bool>>)aliveFlag;
- (void)invalidate;
@end
@implementation MagerieLiveRetrySignal {
    std::atomic<uint64_t> _missGen;
    std::atomic<bool> _pausedBudget;
    std::atomic<uint64_t> _epoch;
    std::shared_ptr<std::atomic<bool>> _alive;
    NSMutableSet<NSString*>* _missedRefs;   // @synchronized(self)
}
- (instancetype)init {
    if ((self = [super init])) _alive = std::make_shared<std::atomic<bool>>(true);
    return self;
}
- (std::shared_ptr<std::atomic<bool>>)aliveFlag { return _alive; }
- (void)invalidate { _alive->store(false, std::memory_order_release); }
- (uint64_t)epoch { return _epoch.load(std::memory_order_relaxed); }
- (void)bumpEpoch { _epoch.fetch_add(1, std::memory_order_relaxed); }
- (void)noteMiss:(nullable NSString*)filterRef epoch:(uint64_t)epoch {
    if (epoch != _epoch.load(std::memory_order_relaxed)) return;   // started before a retry or seek
    if (filterRef.length) {
        @synchronized(self) {
            if (!_missedRefs) _missedRefs = [NSMutableSet set];
            [_missedRefs addObject:filterRef];
        }
    }
    _missGen.fetch_add(1, std::memory_order_relaxed);
    // A paused session may want no frames until it sees this miss.
    magerie::mainloop::Wake();
}
- (uint64_t)missGen { return _missGen.load(std::memory_order_relaxed); }
- (std::vector<std::string>)missedRefs {
    std::vector<std::string> out;
    @synchronized(self) {
        for (NSString* r in _missedRefs) out.push_back(r.UTF8String ?: "");
    }
    return out;
}
- (void)setPausedBudget:(bool)on { _pausedBudget.store(on, std::memory_order_relaxed); }
- (bool)pausedBudget { return _pausedBudget.load(std::memory_order_relaxed); }
@end

// Our AVVideoCompositionInstruction-protocol instruction: one per timeline
// segment, carrying the active layers (bottom-to-top) plus the required scalars.
// (The protocol shares the name of the concrete AVVideoCompositionInstruction
// class - they live in separate namespaces.)
@interface MagerieVideoCompositionInstruction : NSObject <AVVideoCompositionInstruction>
@property (nonatomic) CMTimeRange timeRange;
@property (nonatomic) BOOL enablePostProcessing;
@property (nonatomic) BOOL containsTweening;
@property (nonatomic, strong, nullable) NSArray<NSValue*>* requiredSourceTrackIDs;   // NSNumber-wrapped IDs
@property (nonatomic) CMPersistentTrackID passthroughTrackID;
@property (nonatomic, strong) NSArray<MagerieCompositorLayer*>* layers;   // bottom-to-top
// #419 V2n: clear the output to TRANSPARENT (0,0,0,0) instead of opaque black so
// a matted PREVIEW session carries alpha end-to-end and a checkerboard behind the
// Image shows through. Only the in-node Video Render preview sets this; timeline
// monitors and export keep opaque black (honest, encodable).
@property (nonatomic) BOOL clearTransparent;
// EXPORT has no realtime budget (#455): wait for every live
// frame and never enter the degrade cooldown, so preview == export holds
// even under load. Set by BuildComposition from comp.liveExportMode.
@property (nonatomic) BOOL liveNoBudget;
// Shared degrade state (see MagerieLiveDegradeState); nil = the compositor's own.
@property (nonatomic, strong, nullable) MagerieLiveDegradeState* liveState;
// Paused retry signal (see MagerieLiveRetrySignal); nil = no retry (export).
@property (nonatomic, strong, nullable) MagerieLiveRetrySignal* liveRetry;
@end
@implementation MagerieVideoCompositionInstruction
@end

@interface MagerieVideoCompositor : NSObject <AVVideoCompositing>
+ (void)adoptDevice:(id<MTLDevice>)device;
@end


// True once the composition this instruction belongs to is gone (#768).
static bool LiveCompositionGone(MagerieVideoCompositionInstruction* inst) {
    if (!inst.liveRetry) return false;
    std::shared_ptr<std::atomic<bool>> alive = [inst.liveRetry aliveFlag];
    return alive && !alive->load(std::memory_order_acquire);
}

@implementation MagerieVideoCompositor {
    id<MTLDevice> _device;
    id<MTLCommandQueue> _queue;
    CVMetalTextureCacheRef _texCache;
    dispatch_queue_t _renderQueue;
    BOOL _initialized;
    BOOL _initFailed;
    // Live-filter degrade hysteresis (#455): after a miss, skip the frame
    // service for that layer until this composition time - a miss becomes a
    // stable "unfiltered for a beat" instead of per-frame flicker, and the
    // skipped requests stop burning discarded main-thread work. Accessed on
    // the serial _renderQueue only (no locking).
    NSMutableDictionary<NSString*, NSNumber*>* _liveCooldownUntil;
    // #456 replay fix: cooldowns are COMPOSITION-TIME keyed (t + 0.5), so
    // after a backward jump (replay seek, loop wrap) a stale expiry sits in
    // the playhead's future and would park the serve for the whole window on
    // every replay. A backward jump is explicit "show me this again", so
    // renderRequest clears all cooldowns when t moves backward; FORWARD seeks
    // keep theirs (the #455 pinned hysteresis). Mirrors the Windows
    // DecodeLoop's backward-jump clear. _renderQueue only.
    double _liveLastTime;
}

- (instancetype)init {
    if ((self = [super init])) {
        _renderQueue = dispatch_queue_create("com.magerie.video.compositor", DISPATCH_QUEUE_SERIAL);
        _liveCooldownUntil = [NSMutableDictionary dictionary];
        _liveLastTime = -1e9;
    }
    return self;
}

- (void)dealloc {
    if (_texCache) { CFRelease(_texCache); _texCache = nullptr; }
}

// Live-serve cooldowns: the composition's shared state when it carries one
// (MagerieLiveDegradeState), else this compositor's own (_renderQueue only).
- (NSNumber*)cooldownFor:(NSString*)key inst:(MagerieVideoCompositionInstruction*)inst {
    if (MagerieLiveDegradeState* st = inst.liveState) { @synchronized(st) { return st.cooldownUntil[key]; } }
    return [_liveCooldownUntil objectForKey:key];
}
- (void)setCooldown:(NSNumber*)until for:(NSString*)key inst:(MagerieVideoCompositionInstruction*)inst {
    if (MagerieLiveDegradeState* st = inst.liveState) {
        @synchronized(st) { if (until) st.cooldownUntil[key] = until; else [st.cooldownUntil removeObjectForKey:key]; }
        return;
    }
    if (until) [_liveCooldownUntil setObject:until forKey:key]; else [_liveCooldownUntil removeObjectForKey:key];
}
// How long a live filter or transition graph may take on this composite:
// export waits 5 s and never degrades (#455); a paused retry gets the paused
// budget (core/video/LiveRetryClock.h); everything else the preview budget.
- (int64_t)liveBudgetMs:(MagerieVideoCompositionInstruction*)inst {
    if (inst.liveNoBudget) return 5000;
    if ([inst.liveRetry pausedBudget]) return magerie::LivePausedBudgetMs();
    return magerie::LivePreviewBudgetMs();
}

- (void)noteLiveTime:(double)t inst:(MagerieVideoCompositionInstruction*)inst {
    if (inst.liveState) return;   // the session clears them (ClearLiveCooldowns)
    if (t < _liveLastTime - 1e-4) [_liveCooldownUntil removeAllObjects];
    _liveLastTime = t;
}

// Shared, immutable, thread-safe device + pipeline (compiled once for all
// instances). Each instance still owns its command queue + texture cache + serial
// queue so concurrent playback and export compositors never share mutable Metal
// state.
// The app renderer's MTLDevice, injected by the engine BEFORE the first
// pipeline use. Textures cannot cross MTLDevice objects; adopting the app
// device lets the live frame service hand registry textures (created on the
// app device) straight to the compositor. #419 V3a.
static id<MTLDevice> sMagerieAdoptedDevice = nil;
+ (void)adoptDevice:(id<MTLDevice>)device {
    sMagerieAdoptedDevice = device;
}

+ (id<MTLRenderPipelineState>)sharedPipelineForDevice:(id<MTLDevice>*)outDevice {
    static id<MTLDevice> sDevice = nil;
    static id<MTLRenderPipelineState> sPipeline = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        sDevice = sMagerieAdoptedDevice ?: MTLCreateSystemDefaultDevice();
        if (!sMagerieAdoptedDevice)
            fprintf(stderr, "[video] compositor: no adopted device, using system default (live filters may degrade)\n");
        if (!sDevice) return;
        NSError* err = nil;
        id<MTLLibrary> lib = [sDevice newLibraryWithSource:@(kMagerieMatteMSL) options:nil error:&err];
        if (!lib) {
            fprintf(stderr, "[video] compositor: MSL compile failed: %s\n",
                    err.localizedDescription.UTF8String ?: "unknown");
            return;
        }
        MTLRenderPipelineDescriptor* pd = [[MTLRenderPipelineDescriptor alloc] init];
        pd.vertexFunction = [lib newFunctionWithName:@"magerie_matte_vertex"];
        pd.fragmentFunction = [lib newFunctionWithName:@"magerie_matte_fragment"];
        MTLRenderPipelineColorAttachmentDescriptor* ca = pd.colorAttachments[0];
        ca.pixelFormat = MTLPixelFormatBGRA8Unorm;
        ca.blendingEnabled = YES;                                   // premultiplied source-over
        ca.rgbBlendOperation = MTLBlendOperationAdd;
        ca.alphaBlendOperation = MTLBlendOperationAdd;
        ca.sourceRGBBlendFactor = MTLBlendFactorOne;                // fragment emits premultiplied rgb
        ca.sourceAlphaBlendFactor = MTLBlendFactorOne;
        ca.destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        ca.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        sPipeline = [sDevice newRenderPipelineStateWithDescriptor:pd error:&err];
        if (!sPipeline) {
            fprintf(stderr, "[video] compositor: pipeline build failed: %s\n",
                    err.localizedDescription.UTF8String ?: "unknown");
        }
    });
    if (outDevice) *outDevice = sDevice;
    return sPipeline;
}

// Lazy per-instance Metal setup (runs serialized on _renderQueue).
- (BOOL)ensureMetal {
    if (_initialized) return !_initFailed;
    _initialized = YES;
    id<MTLDevice> device = nil;
    id<MTLRenderPipelineState> pipeline = [MagerieVideoCompositor sharedPipelineForDevice:&device];
    if (!device || !pipeline) { _initFailed = YES; return NO; }
    _device = device;
    _queue = [_device newCommandQueue];
    if (!_queue) { _initFailed = YES; return NO; }
    if (CVMetalTextureCacheCreate(kCFAllocatorDefault, nullptr, _device, nullptr, &_texCache) != kCVReturnSuccess) {
        _initFailed = YES; return NO;
    }
    return YES;
}

- (NSDictionary*)sourcePixelBufferAttributes {
    return @{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
              (id)kCVPixelBufferMetalCompatibilityKey: @YES };
}

- (NSDictionary*)requiredPixelBufferAttributesForRenderContext {
    return @{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
              (id)kCVPixelBufferMetalCompatibilityKey: @YES };
}

- (void)renderContextChanged:(AVVideoCompositionRenderContext*)newRenderContext {
    (void)newRenderContext;   // per-request renderContext carries everything we need
}

// Wrap a source/output CVPixelBuffer as a BGRA8 Metal texture. The CVMetalTexture
// is parked in `keep` so it outlives the (synchronous) GPU work in this scope.
- (id<MTLTexture>)textureFromPixelBuffer:(CVPixelBufferRef)pb
                                   usage:(MTLTextureUsage)usage
                                    keep:(NSMutableArray*)keep {
    const size_t w = CVPixelBufferGetWidth(pb);
    const size_t h = CVPixelBufferGetHeight(pb);
    if (w == 0 || h == 0) return nil;
    NSDictionary* attrs = @{ (__bridge NSString*)kCVMetalTextureUsage: @(usage) };
    CVMetalTextureRef cvTex = nullptr;
    CVReturn rc = CVMetalTextureCacheCreateTextureFromImage(
        kCFAllocatorDefault, _texCache, pb, (__bridge CFDictionaryRef)attrs,
        MTLPixelFormatBGRA8Unorm, w, h, 0, &cvTex);
    if (rc != kCVReturnSuccess || !cvTex) { if (cvTex) CFRelease(cvTex); return nil; }
    id<MTLTexture> tex = CVMetalTextureGetTexture(cvTex);
    [keep addObject:(__bridge_transfer id)cvTex];   // ARC array holds the +1
    return tex;
}

- (void)startVideoCompositionRequest:(AVAsynchronousVideoCompositionRequest*)request {
    MAGERIE_VIDEO_STAGE("C0 t=%.4f qos=0x%x", CMTimeGetSeconds(request.compositionTime), ::magerie::avf::VideoTraceQos());
    // The render runs at no less than default QoS. An AVAssetReader asks
    // from a utility thread, and the block would inherit that: under CPU
    // load the render queue then waited up to 295 ms (an AVPlayer, which
    // asks from a default thread, waited 44), the owned reader ran dry and
    // playback fell seconds behind (#762, measured with a per-frame stage
    // trace).
    dispatch_block_t render = ^{
        @autoreleasepool { [self renderRequest:request]; }
    };
    if (qos_class_self() < QOS_CLASS_DEFAULT) {
        render = dispatch_block_create_with_qos_class(DISPATCH_BLOCK_ENFORCE_QOS_CLASS, QOS_CLASS_DEFAULT, 0, render);
    }
    dispatch_async(_renderQueue, render);
}

// #456: render ONE layer alone onto a transparent raster at FULL alpha - the
// graph-input conform: fit + static/keyed transform applied, fades and keyed
// opacity EXCLUDED (they are the fallback mechanism), live filters NOT
// applied, matte NOT applied - matching the Windows engine's
// ConformClipFrameToRaster (which passes matte=nullptr, alpha=1). Runs its own
// render pass on _queue and waits, so the returned texture is complete before
// the serve request ships. nil = no source frame / Metal failure this time.
- (id<MTLTexture>)renderConformedLayer:(MagerieCompositorLayer*)layer
                               request:(AVAsynchronousVideoCompositionRequest*)request
                                  time:(double)t
                                  keep:(NSMutableArray*)keep {
    CVPixelBufferRef colorBuf = [request sourceFrameByTrackID:layer.colorTrackID];
    if (!colorBuf) return nil;
    id<MTLTexture> colorTex = [self textureFromPixelBuffer:colorBuf usage:MTLTextureUsageShaderRead keep:keep];
    if (!colorTex) return nil;
    const CGSize rs = request.renderContext.size;
    const int w = (int)rs.width, h = (int)rs.height;
    if (w <= 0 || h <= 0) return nil;
    MTLTextureDescriptor* desc = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                     width:(NSUInteger)w height:(NSUInteger)h mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    id<MTLTexture> dst = [_device newTextureWithDescriptor:desc];
    if (!dst) return nil;

    CGAffineTransform uvM = layer.toUV;
    BOOL singular = NO;
    if (layer.transformKeys != nil && layer.transformKeys.length >= 6 * sizeof(double)) {
        double kv[5];
        MagerieKeyedTransformAt(t, layer, kv);
        const CGAffineTransform T = ClipLayerTransform(layer.naturalSize, layer.preferredTransform,
                                                       layer.renderW, layer.renderH,
                                                       layer.fit ? std::string(layer.fit.UTF8String) : std::string("fit"),
                                                       kv[0], kv[1], kv[2], kv[3]);
        const CGAffineTransform ST = CGAffineTransformConcat(
            CGAffineTransformMakeScale(layer.naturalSize.width, layer.naturalSize.height), T);
        // Scaled to nothing this frame: the side legitimately contributes a
        // transparent conform (mirrors the Windows no-op blit), not a failure.
        if (fabs(ST.a * ST.d - ST.b * ST.c) < 1e-9) singular = YES;
        else uvM = CGAffineTransformInvert(ST);
    }

    MTLRenderPassDescriptor* rp = [MTLRenderPassDescriptor renderPassDescriptor];
    rp.colorAttachments[0].texture = dst;
    rp.colorAttachments[0].loadAction = MTLLoadActionClear;
    rp.colorAttachments[0].clearColor = MTLClearColorMake(0.0, 0.0, 0.0, 0.0);
    rp.colorAttachments[0].storeAction = MTLStoreActionStore;
    id<MTLCommandBuffer> cb = [_queue commandBuffer];
    id<MTLRenderCommandEncoder> enc = [cb renderCommandEncoderWithDescriptor:rp];
    if (!singular) {
        [enc setRenderPipelineState:[MagerieVideoCompositor sharedPipelineForDevice:nil]];
        MagerieLayerUniforms u;
        u.a = (float)uvM.a; u.b = (float)uvM.b; u.c = (float)uvM.c;
        u.d = (float)uvM.d; u.tx = (float)uvM.tx; u.ty = (float)uvM.ty;
        u.alpha = 1.0f;
        u.hasMatte = 0u;
        [enc setFragmentTexture:colorTex atIndex:0];
        [enc setFragmentTexture:colorTex atIndex:1];   // dummy bind (mode 0)
        [enc setFragmentBytes:&u length:sizeof(u) atIndex:0];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
    }
    [enc endEncoding];
    [cb commit];
    [cb waitUntilCompleted];
    if (cb.status == MTLCommandBufferStatusError) return nil;
    return dst;
}

- (void)renderRequest:(AVAsynchronousVideoCompositionRequest*)request {
    if (![self ensureMetal]) {
        [request finishWithError:[NSError errorWithDomain:@"com.magerie.video" code:-1 userInfo:nil]];
        return;
    }
    id instRaw = request.videoCompositionInstruction;
    if (![instRaw isKindOfClass:[MagerieVideoCompositionInstruction class]]) {
        [request finishWithError:[NSError errorWithDomain:@"com.magerie.video" code:-2 userInfo:nil]];
        return;
    }
    MagerieVideoCompositionInstruction* inst = (MagerieVideoCompositionInstruction*)instRaw;

    const double t = CMTimeGetSeconds(request.compositionTime);
    MAGERIE_VIDEO_STAGE("C1 t=%.4f qos=0x%x", t, ::magerie::avf::VideoTraceQos());
    // #456 replay fix: a backward time jump (replay seek, loop wrap) clears
    // ALL composition-time-keyed miss cooldowns - transitions AND #455 live
    // filters - otherwise a stale future expiry parks the serve on every
    // replay. Forward motion keeps the pinned miss hysteresis.
    [self noteLiveTime:t inst:inst];
    const uint64_t liveEpoch = [inst.liveRetry epoch];

    NSMutableArray* keep = [NSMutableArray array];

    // #456 pre-pass: serve active custom-transition pairs BEFORE the main
    // pass (each side needs its own conform render pass). served[tailIndex] =
    // the graph's blended frame, drawn at the tail's z; replaced = incoming
    // layers whose content is inside a served blend (skipped). A miss leaves
    // both out, so the pair renders exactly as lowered = the dissolve
    // fallback. Mirrors the Windows CompositeTracksAt pre-pass.
    NSMutableDictionary<NSNumber*, id>* served = nil;
    NSMutableIndexSet* replaced = nil;
    // The pass waits, GPU-side, for the app queue's writes to every served
    // texture it samples (#946): one event, rising values, so the highest.
    MagerieLiveReady ready;
    auto waitFor = [&](const MagerieLiveReady& r) { if (r.event) ready = { r.event, MAX(ready.value, r.value) }; };
    for (NSUInteger li = 0; li < inst.layers.count; li++) {
        MagerieCompositorLayer* tail = inst.layers[li];
        if (tail.transitionGraphRef.length == 0) continue;
        if (t < tail.transitionStart - 1e-6 || t >= tail.transitionStart + tail.transitionDur - 1e-6) continue;
        NSUInteger incomingIdx = NSNotFound;
        for (NSUInteger lj = 0; lj < inst.layers.count; lj++) {
            if (lj != li && inst.layers[lj].clipId == tail.transitionIncomingClipId) { incomingIdx = lj; break; }
        }
        if (incomingIdx == NSNotFound) continue;
        // Cooldown keyed "transition:<ref>" so a filter carrying the same
        // token cannot collide; export (liveNoBudget) waits long and never
        // enters the cooldown, so preview == export.
        NSString* key = [@"transition:" stringByAppendingString:tail.transitionGraphRef];
        NSNumber* cooldown = inst.liveNoBudget ? nil : [self cooldownFor:key inst:inst];
        if (cooldown && t < cooldown.doubleValue) continue;
        id<MTLTexture> confA = [self renderConformedLayer:tail request:request time:t keep:keep];
        id<MTLTexture> confB = [self renderConformedLayer:inst.layers[incomingIdx] request:request time:t keep:keep];
        if (!confA || !confB) continue;   // no source this frame: lowered pair, no cooldown
        const double T = MAX(tail.transitionDur, 1e-6);
        const double progress = MAX(0.0, MIN(1.0, (t - tail.transitionStart) / T));
        bool blendTimedOut = false;
        MagerieLiveReady blendReady;
        id<MTLTexture> blend = (__bridge_transfer id<MTLTexture>)
            MagerieRequestLiveTransitionFrame(tail.transitionGraphRef, confA, confB,
                                              progress, tail.transitionDur,
                                              [self liveBudgetMs:inst], &blendTimedOut,
                                              inst.liveRetry ? [inst.liveRetry aliveFlag] : nullptr,
                                              &blendReady);
        if (blend) {
            waitFor(blendReady);
            [keep addObject:blend];   // keep outlives the GPU wait
            if (!served) served = [NSMutableDictionary dictionary];
            served[@(li)] = blend;
            if (!replaced) replaced = [NSMutableIndexSet indexSet];
            [replaced addIndex:incomingIdx];
            if (!inst.liveNoBudget) [self setCooldown:nil for:key inst:inst];
        } else if (!inst.liveNoBudget) {
            // A composite that started before a retry or seek cleared the
            // cooldowns must not set one now: the retry would skip the filter.
            if (liveEpoch == [inst.liveRetry epoch]) [self setCooldown:@(t + 0.5) for:key inst:inst];
            if (blendTimedOut) [inst.liveRetry noteMiss:nil epoch:liveEpoch];
        }
    }

    // Live frame service (#419 V3a) pre-pass: main-thread JS filters each layer's
    // frame before the pass opens, so it can wait for them (#946). nil
    // (miss/timeout/failure) degrades to the unfiltered source frame.
    NSMutableDictionary<NSNumber*, id<MTLTexture>>* filtered = nil;
    for (NSUInteger li = 0; li < inst.layers.count; li++) {
        MagerieCompositorLayer* layer = inst.layers[li];
        if (layer.liveFilterRef.length == 0) continue;
        if (replaced && [replaced containsIndex:li]) continue;   // inside a served blend
        if (served && served[@(li)]) continue;
        CVPixelBufferRef colorBuf = [request sourceFrameByTrackID:layer.colorTrackID];
        if (!colorBuf) continue;
        // PREVIEW: ~2 frame intervals at 30fps (AVFoundation pipelines
        // requests ahead of presentation; the timeout guards stalls, not
        // the budget) + degrade hysteresis. EXPORT (liveNoBudget): wait
        // long, never degrade-cooldown - preview == export under load
        // (a shared realtime policy exported unfiltered
        // frames through cooldown gaps).
        NSNumber* cooldown = inst.liveNoBudget ? nil : [self cooldownFor:layer.liveFilterRef inst:inst];
        if (cooldown && t < cooldown.doubleValue) {
            // Degrade hysteresis: recently missed - render unfiltered
            // without asking (no wasted main-thread work, no flicker).
        } else {
            // ClipClock (#419 V3a): live subgraphs see SOURCE time, so trims
            // trim the animation, splits stay continuous, speed ramps it.
            const double clipTime = (t - layer.clipStart) * layer.clipSpeed + layer.clipSourceIn;
            bool filterTimedOut = false;
            MagerieLiveReady frameReady;
            id<MTLTexture> frame = (__bridge_transfer id<MTLTexture>)
                MagerieRequestLiveFrame(layer.liveFilterRef, colorBuf, clipTime,
                                        [self liveBudgetMs:inst], &filterTimedOut,
                                        inst.liveRetry ? [inst.liveRetry aliveFlag] : nullptr,
                                        &frameReady);
            if (frame) {
                [keep addObject:frame];   // keep outlives the GPU wait
                waitFor(frameReady);
                if (!filtered) filtered = [NSMutableDictionary dictionary];
                filtered[@(li)] = frame;
                if (!inst.liveNoBudget) {
                    [self setCooldown:nil for:layer.liveFilterRef inst:inst];
                    MagerieLiveNoteServed(layer.liveFilterRef.UTF8String ?: "");
                }
            } else if (!inst.liveNoBudget && !LiveCompositionGone(inst)) {
                // A composition that is gone (its session destroyed or
                // swapped out, #768) shows this frame nowhere: its
                // dropped request is not a miss, and must not mark the
                // ref degraded for the sessions that are still here.
                MAGERIE_VIDEO_STAGE("M t=%.4f ref=%s timedOut=%d", t, layer.liveFilterRef.UTF8String ?: "", (int)filterTimedOut);
                if (liveEpoch == [inst.liveRetry epoch]) {   // not from before a retry (above)
                    [self setCooldown:@(t + 0.5) for:layer.liveFilterRef inst:inst];
                }
                if (filterTimedOut) [inst.liveRetry noteMiss:layer.liveFilterRef epoch:liveEpoch];
                MagerieLiveNoteMiss(layer.liveFilterRef.UTF8String ?: "");
            }
        }
    }

    CVPixelBufferRef outBuf = [request.renderContext newPixelBuffer];
    if (!outBuf) {
        [request finishWithError:[NSError errorWithDomain:@"com.magerie.video" code:-3 userInfo:nil]];
        return;
    }
    id<MTLTexture> outTex = [self textureFromPixelBuffer:outBuf
                                                   usage:(MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead)
                                                    keep:keep];
    if (!outTex) {
        CVPixelBufferRelease(outBuf);
        [request finishWithError:[NSError errorWithDomain:@"com.magerie.video" code:-4 userInfo:nil]];
        return;
    }

    MTLRenderPassDescriptor* rp = [MTLRenderPassDescriptor renderPassDescriptor];
    rp.colorAttachments[0].texture = outTex;
    rp.colorAttachments[0].loadAction = MTLLoadActionClear;
    // Preview sessions clear TRANSPARENT so alpha survives to the checkerboard;
    // export/monitors keep opaque black (#419 V2n).
    rp.colorAttachments[0].clearColor = inst.clearTransparent
        ? MTLClearColorMake(0.0, 0.0, 0.0, 0.0)
        : MTLClearColorMake(0.0, 0.0, 0.0, 1.0);
    rp.colorAttachments[0].storeAction = MTLStoreActionStore;

    id<MTLCommandBuffer> cb = [_queue commandBuffer];
    if (ready.event) [cb encodeWaitForEvent:ready.event value:ready.value];
    id<MTLRenderCommandEncoder> enc = [cb renderCommandEncoderWithDescriptor:rp];
    [enc setRenderPipelineState:[MagerieVideoCompositor sharedPipelineForDevice:nil]];

    for (NSUInteger li = 0; li < inst.layers.count; li++) {   // bottom-to-top
        MagerieCompositorLayer* layer = inst.layers[li];
        if (replaced && [replaced containsIndex:li]) continue;   // inside the served blend
        id<MTLTexture> servedTex = served ? served[@(li)] : nil;
        if (servedTex) {
            // Served transition blend at the tail's z: full-frame PREMUL
            // passthrough (mode 2) so the graph output's own alpha carries -
            // transparent margins let lower lanes show through, mirroring the
            // Windows OverlayFrameOnto premul source-over.
            MagerieLayerUniforms u;
            u.a = (float)(1.0 / (double)outTex.width); u.b = 0.0f; u.c = 0.0f;
            u.d = (float)(1.0 / (double)outTex.height); u.tx = 0.0f; u.ty = 0.0f;
            u.alpha = 1.0f;
            u.hasMatte = 2u;
            [enc setFragmentTexture:servedTex atIndex:0];
            [enc setFragmentTexture:servedTex atIndex:1];   // dummy bind (mode 2)
            [enc setFragmentBytes:&u length:sizeof(u) atIndex:0];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
            continue;
        }
        CVPixelBufferRef colorBuf = [request sourceFrameByTrackID:layer.colorTrackID];
        if (!colorBuf) continue;   // no color frame at this time -> layer contributes nothing
        id<MTLTexture> colorTex = [self textureFromPixelBuffer:colorBuf usage:MTLTextureUsageShaderRead keep:keep];
        if (!colorTex) continue;
        // A filtered frame is premultiplied and keeps its alpha (#1060).
        id<MTLTexture> filteredTex = filtered ? filtered[@(li)] : nil;
        const BOOL liveFiltered = filteredTex != nil;
        if (liveFiltered) colorTex = filteredTex;

        BOOL hasMatte = NO;
        id<MTLTexture> matteTex = colorTex;   // dummy bind when opaque (guarded by hasMatte=0)
        if (layer.matteTrackID != kCMPersistentTrackID_Invalid) {
            CVPixelBufferRef matteBuf = [request sourceFrameByTrackID:layer.matteTrackID];
            if (matteBuf) {
                id<MTLTexture> mt = [self textureFromPixelBuffer:matteBuf usage:MTLTextureUsageShaderRead keep:keep];
                if (mt) { matteTex = mt; hasMatte = YES; }
            }
        }
        // Transform keyframes (#448 L1b): rebuild the uv transform + opacity
        // from the interpolated snapshot each frame; unkeyed layers keep the
        // precomputed static path (zero new cost).
        CGAffineTransform uvM = layer.toUV;
        double baseOpacity = layer.opacity;
        if (layer.transformKeys != nil && layer.transformKeys.length >= 6 * sizeof(double)) {
            double kv[5];
            MagerieKeyedTransformAt(t, layer, kv);
            baseOpacity = kv[4];
            const CGAffineTransform T = ClipLayerTransform(layer.naturalSize, layer.preferredTransform,
                                                           layer.renderW, layer.renderH,
                                                           layer.fit ? std::string(layer.fit.UTF8String) : std::string("fit"),
                                                           kv[0], kv[1], kv[2], kv[3]);
            const CGAffineTransform ST = CGAffineTransformConcat(
                CGAffineTransformMakeScale(layer.naturalSize.width, layer.naturalSize.height), T);
            if (fabs(ST.a * ST.d - ST.b * ST.c) < 1e-9) continue;   // scaled to nothing this frame
            uvM = CGAffineTransformInvert(ST);
        }
        // Keyed opacity replaces the static base; the fade multiplier stays.
        const double fadeMul = layer.opacity > 1e-9 ? MagerieClipOpacityAt(t, layer) / layer.opacity : 0.0;
        const double alpha = layer.transformKeys != nil ? baseOpacity * fadeMul : MagerieClipOpacityAt(t, layer);
        if (alpha <= 0.0 && !hasMatte) continue;   // fully transparent this frame: nothing to draw

        MagerieLayerUniforms u;
        const CGAffineTransform m = uvM;
        u.a = (float)m.a; u.b = (float)m.b; u.c = (float)m.c;
        u.d = (float)m.d; u.tx = (float)m.tx; u.ty = (float)m.ty;
        u.alpha = (float)alpha;
        u.hasMatte = liveFiltered ? (hasMatte ? 3u : 2u) : (hasMatte ? 1u : 0u);
        [enc setFragmentTexture:colorTex atIndex:0];
        [enc setFragmentTexture:matteTex atIndex:1];
        [enc setFragmentBytes:&u length:sizeof(u) atIndex:0];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
    }
    [enc endEncoding];
    [cb commit];
    [cb waitUntilCompleted];   // GPU done before AVFoundation reads outBuf
    if (_texCache) CVMetalTextureCacheFlush(_texCache, 0);
    (void)keep;   // released here, after the wait

    if (cb.status == MTLCommandBufferStatusError) {
        CVPixelBufferRelease(outBuf);
        [request finishWithError:cb.error ?: [NSError errorWithDomain:@"com.magerie.video" code:-5 userInfo:nil]];
        return;
    }
    MAGERIE_VIDEO_STAGE("C2 t=%.4f", CMTimeGetSeconds(request.compositionTime));
    [request finishWithComposedVideoFrame:outBuf];
    CVPixelBufferRelease(outBuf);
}

@end

namespace magerie {

using namespace avf;

namespace {


// The core's lowered composition (#819) in the shape BuildComposition reads:
// one video track per lane (bottom first), then the sound on audio tracks,
// packed so no two clips on one track overlap. The core has already applied
// every descriptor rule (kinds, gains, sorting, overwrites, transitions), so
// a video clip carries no sound of its own here and an audio clip carries its
// final gain.
ParsedComposition ToParsed(const LoweredComposition& low, bool forceCustom) {
    ParsedComposition out;
    out.ok = low.ok;
    out.error = low.error;
    out.width = low.width;
    out.height = low.height;
    out.fps = low.fps;
    out.duration = low.duration;
    out.previewTransparent = low.previewTransparent;
    out.droppedMissingSource = low.droppedMissingSource;
    out.forceCustom = forceCustom;
    if (!low.ok) return out;
    int lanes = 0;
    for (const LoweredVideoClip& v : low.video) lanes = std::max(lanes, v.lane + 1);
    out.tracks.resize((size_t)lanes);
    for (size_t i = 0; i < low.video.size(); i++) {
        const LoweredVideoClip& v = low.video[i];
        ParsedClip pc;
        pc.path = v.path;
        pc.mattePath = v.mattePath;
        pc.timelineStart = v.timelineStart;
        pc.duration = v.duration;
        pc.sourceIn = v.sourceIn;
        pc.speed = v.speed;
        pc.fit = v.fit;
        pc.tx = v.tx; pc.ty = v.ty; pc.scale = v.scale; pc.rotation = v.rotation; pc.opacity = v.opacity;
        pc.fadeInSec = v.fadeInSec;
        pc.fadeOutSec = v.fadeOutSec;
        pc.transformKeys = v.transformKeys;
        pc.liveFilter = v.liveFilter;
        pc.transitionGraphRef = v.transitionGraphRef;
        pc.transitionStart = v.transitionStart;
        pc.transitionDur = v.transitionDur;
        pc.transitionIncomingClipId = v.transitionIncoming;   // an index into low.video
        pc.clipId = (int)i;
        out.tracks[(size_t)v.lane].clips.push_back(std::move(pc));
    }
    std::vector<double> audioTrackEnd;
    const size_t firstAudio = out.tracks.size();
    for (const LoweredAudioClip& a : low.audio) {   // sorted by start (NormalizeLowered)
        size_t t = 0;
        while (t < audioTrackEnd.size() && a.timelineStart < audioTrackEnd[t] - 1e-6) t++;
        if (t == audioTrackEnd.size()) {
            audioTrackEnd.push_back(0);
            ParsedTrack track;
            track.isAudio = true;
            out.tracks.push_back(std::move(track));
        }
        audioTrackEnd[t] = a.timelineStart + a.duration;
        ParsedClip pc;
        pc.path = a.path;
        pc.timelineStart = a.timelineStart;
        pc.duration = a.duration;
        pc.sourceIn = a.sourceIn;
        pc.speed = a.speed;
        pc.gain = a.gain;
        pc.fadeInSec = a.fadeInSec;
        pc.fadeOutSec = a.fadeOutSec;
        pc.volumeRamps = a.volumeRamps;
        out.tracks[firstAudio + t].clips.push_back(std::move(pc));
    }
    return out;
}

}  // namespace

namespace avf {

// The descriptor through the shared core (#819, video/Descriptor.h):
// ReadDescriptor + LowerDescriptor decide everything, including the proxy
// preference (useProxies=true for a session prefers an existing proxy; false,
// for export, always reads the original) and transition lowering, so every
// consumer (sessions, export, thumbnails) shares one set of rules with the
// Windows engine.
ParsedComposition ParseDescriptor(const std::string& json, bool useProxies) {
    Descriptor desc;
    LoweredComposition low;
    if (!ReadDescriptor(json, desc, low.error)) {
        ParsedComposition failed;
        failed.error = low.error;
        return failed;
    }
    low = LowerDescriptor(desc, useProxies, [](const std::string& path) {
        return (bool)[[NSFileManager defaultManager] fileExistsAtPath:@(path.c_str())];
    });
    return ToParsed(low, desc.forceCustomCompositor);
}

// TEST ONLY (#819, IVideoEngineTestHooks::LowerDescriptorForTests): what
// BuildComposition would composite and mix, back in the shared model, so the
// parity test pins ToParsed and BuildComposition's own track rules as well as
// the core (a clip that starts before the previous clip on its track ends is
// skipped). What depends on the media (a source with no video or audio
// track, a file that does not open) is not modelled.
LoweredComposition LowerParsedForTests(const ParsedComposition& comp) {
    LoweredComposition out;
    out.ok = comp.ok;
    out.error = comp.error;
    out.width = comp.width;
    out.height = comp.height;
    out.fps = comp.fps;
    out.duration = comp.duration;
    out.previewTransparent = comp.previewTransparent;
    out.droppedMissingSource = comp.droppedMissingSource;
    for (size_t ti = 0; ti < comp.tracks.size(); ti++) {
        const ParsedTrack& track = comp.tracks[ti];
        double occupiedUntil = 0;
        for (const ParsedClip& clip : track.clips) {
            if (clip.timelineStart < occupiedUntil - 1e-6) continue;
            occupiedUntil = clip.timelineStart + clip.duration;
            if (!track.isAudio) {
                LoweredVideoClip v;
                v.lane = (int)ti;
                v.path = clip.path;
                v.mattePath = clip.mattePath;
                v.timelineStart = clip.timelineStart;
                v.duration = clip.duration;
                v.sourceIn = clip.sourceIn;
                v.speed = clip.speed;
                v.fit = clip.fit;
                v.tx = clip.tx;
                v.ty = clip.ty;
                v.scale = clip.scale;
                v.rotation = clip.rotation;
                v.opacity = clip.opacity;
                v.fadeInSec = clip.fadeInSec;
                v.fadeOutSec = clip.fadeOutSec;
                v.transformKeys = clip.transformKeys;
                v.liveFilter = clip.liveFilter;
                v.transitionGraphRef = clip.transitionGraphRef;
                v.transitionStart = clip.transitionStart;
                v.transitionDur = clip.transitionDur;
                v.transitionIncoming = clip.transitionIncomingClipId;
                v.clipId = clip.clipId;
                out.video.push_back(std::move(v));
            } else {
                LoweredAudioClip a;
                a.path = clip.path;
                a.timelineStart = clip.timelineStart;
                a.duration = clip.duration;
                a.sourceIn = clip.sourceIn;
                a.speed = clip.speed;
                a.gain = clip.gain;
                a.fadeInSec = clip.fadeInSec;
                a.fadeOutSec = clip.fadeOutSec;
                a.volumeRamps = clip.volumeRamps;
                out.audio.push_back(std::move(a));
            }
        }
    }
    NormalizeLowered(out);
    return out;
}

}  // namespace avf

namespace {

// Composition building

// Aspect-fit + center a source frame (rotation-corrected via preferredTransform)
// into the render size, composing rotation → fit so both apply in order. Reused
// per layer instruction so a clip whose frames are smaller than the composition
// raster (e.g. a downscaled proxy) fills the frame instead of stranding at the
// origin.
CGAffineTransform AspectFitTransform(CGSize natural, CGAffineTransform preferredTransform,
                                     double renderW, double renderH) {
    CGRect disp = CGRectApplyAffineTransform(
        CGRectMake(0, 0, natural.width, natural.height), preferredTransform);
    const double dispW = fabs(disp.size.width);
    const double dispH = fabs(disp.size.height);
    double scale = 1.0;
    if (dispW > 0 && dispH > 0) scale = MIN(renderW / dispW, renderH / dispH);
    CGAffineTransform t = preferredTransform;
    t = CGAffineTransformConcat(t, CGAffineTransformMakeTranslation(-disp.origin.x, -disp.origin.y));
    t = CGAffineTransformConcat(t, CGAffineTransformMakeScale(scale, scale));
    t = CGAffineTransformConcat(t, CGAffineTransformMakeTranslation(
            (renderW - dispW * scale) / 2.0, (renderH - dispH * scale) / 2.0));
    return t;
}


// #419 V1: apply a clip's base opacity + linear fade ramps to one layer
// instruction, over the portion of the clip that falls in the instruction
// segment [aT, bT]. The fade multiplier is piecewise-linear (kinks at
// clipStart+fadeIn and clipEnd-fadeOut), so we split the segment at any kink
// inside it and set a linear opacity ramp between consecutive breakpoints -
// exact, not the wrong single-ramp-across-a-kink. base * multiplier; a fully
// opaque no-fade clip sets nothing (AVFoundation's opacity default is 1).
void ApplyClipOpacity(AVMutableVideoCompositionLayerInstruction* layer,
                      double base, double fadeInSec, double fadeOutSec,
                      double clipStart, double clipEnd, CMTime aT, CMTime bT) {
    if (fadeInSec <= 1e-6 && fadeOutSec <= 1e-6 && base >= 1.0 - 1e-6) return;
    auto opacityAt = [&](double t) -> float {
        double m = 1.0;
        if (fadeInSec > 1e-6) { double local = t - clipStart; if (local < fadeInSec) m = MIN(m, MAX(0.0, local / fadeInSec)); }
        if (fadeOutSec > 1e-6) { double fromEnd = clipEnd - t; if (fromEnd < fadeOutSec) m = MIN(m, MAX(0.0, fromEnd / fadeOutSec)); }
        return (float)(base * MAX(0.0, MIN(1.0, m)));
    };
    const double aSec = CMTimeGetSeconds(aT), bSec = CMTimeGetSeconds(bT);
    std::vector<double> pts = { aSec, bSec };
    const double t1 = clipStart + fadeInSec;   // fade-in ends
    const double t2 = clipEnd - fadeOutSec;    // fade-out begins
    if (fadeInSec > 1e-6 && t1 > aSec + 1e-6 && t1 < bSec - 1e-6) pts.push_back(t1);
    if (fadeOutSec > 1e-6 && t2 > aSec + 1e-6 && t2 < bSec - 1e-6) pts.push_back(t2);
    std::sort(pts.begin(), pts.end());
    for (size_t i = 0; i + 1 < pts.size(); i++) {
        const CMTime s = SecondsToTime(pts[i]);
        const CMTime e = SecondsToTime(pts[i + 1]);
        [layer setOpacityRampFromStartOpacity:opacityAt(pts[i])
                                 toEndOpacity:opacityAt(pts[i + 1])
                                    timeRange:CMTimeRangeFromTimeToTime(s, e)];
    }
}


}  // namespace

namespace avf {

// Insert `range` of a source's picture at `at`. A file's picture can start after
// the file does (an ffmpeg cut between two frames, a recording whose sound came
// first), and an insert leaves that gap empty: black in a session, an export's
// first frame black (#1514). The first picture covers it instead, the display
// rule every frame reader has and the Windows engine's DecodeAt.
static BOOL InsertPicture(AVMutableCompositionTrack* track, AVAssetTrack* source, CMTimeRange range, CMTime at, NSError** error) {
    CMTimeRange first = kCMTimeRangeInvalid;
    for (AVAssetTrackSegment* segment in source.segments) {
        if (!segment.empty) { first = segment.timeMapping.target; break; }
    }
    if (!CMTIMERANGE_IS_VALID(first) || CMTimeCompare(range.start, first.start) >= 0)
        return [track insertTimeRange:range ofTrack:source atTime:at error:error];

    const CMTime gap = CMTimeMinimum(CMTimeSubtract(first.start, range.start), range.duration);
    const CMTime frame = SecondsToTime(1.0 / (source.nominalFrameRate > 0 ? source.nominalFrameRate : 30.0));
    const CMTimeRange still = CMTimeRangeMake(first.start, CMTimeMinimum(frame, first.duration));
    if (![track insertTimeRange:still ofTrack:source atTime:at error:error]) return NO;
    [track scaleTimeRange:CMTimeRangeMake(at, still.duration) toDuration:gap];
    const CMTime rest = CMTimeSubtract(range.duration, gap);
    if (CMTimeCompare(rest, kCMTimeZero) <= 0) return YES;
    return [track insertTimeRange:CMTimeRangeMake(first.start, rest) ofTrack:source atTime:CMTimeAdd(at, gap) error:error];
}

BuiltComposition BuildComposition(const ParsedComposition& comp) {
    AVMutableComposition* mix = [AVMutableComposition composition];

    // One composition track per parsed track (ToParsed: the video lanes, then
    // the audio tracks). Clips overlapping in time across DIFFERENT tracks
    // composite (top wins); clips overlapping WITHIN one track are invalid and
    // skipped with a warning (the core never produces them).
    struct RecordedClip {
        AVMutableCompositionTrack* track;   // composition track this clip lives on
        CMTimeRange range;                  // timeline range after speed scaling
        CGSize naturalSize;
        CGAffineTransform preferredTransform;
        int descTrackIndex;                 // for top-wins layer ordering
        // #419 V1: the clip's fit / transform / fade, applied per layer
        // instruction below. Defaults reproduce today's aspect-fit behavior.
        std::string fit;
        double tx, ty, scale, rotation, opacity;
        double fadeInSec, fadeOutSec;
        // #419 V2b: track IDs for the custom compositor path. matteTrackID is
        // kCMPersistentTrackID_Invalid for opaque clips (the stock path ignores
        // both; only the custom instruction reads them).
        CMPersistentTrackID colorTrackID;
        CMPersistentTrackID matteTrackID;
        // #448 L1b: transform keyframes (forces the custom path when set).
        std::vector<std::array<double, 6>> transformKeys;
        // #419 V3a: live filter ref (forces the custom path when set) +
        // the ClipClock inputs (sourceIn/speed) for live-request time mapping.
        std::string liveFilter;
        double sourceIn = 0;
        double speed = 1;
        // #456: custom transition pair (forces the custom path; the TAIL
        // carries the serve window, clipId pairs tail with incoming).
        int clipId = -1;
        std::string transitionGraphRef;
        double transitionStart = 0;
        double transitionDur = 0;
        int transitionIncomingClipId = -1;
    };
    std::vector<RecordedClip> recorded;
    int inserted = 0;   // VIDEO inserts only (gates the videoComposition)
    bool anyMatte = false;   // #419 V2b: any clip carried a live matte -> custom path

    // Per composition audio track: each inserted audio clip's (start, gain,
    // fades, envelope), which builds the one AVAudioMix below. Audio-only
    // comps produce audio tracks but no video (inserted stays 0 -> no
    // videoComposition).
    struct CompAudioClip { double start; double duration; double gain; double fadeInSec; double fadeOutSec; std::vector<std::pair<double, double>> ramps; };
    struct CompAudioTrack { AVMutableCompositionTrack* track; std::vector<CompAudioClip> clips; };
    std::vector<CompAudioTrack> audioTracks;
    // A video clip's picture and its sound arrive as two parsed clips on two
    // tracks; one asset per path serves both (and every clip of that source).
    NSMutableDictionary<NSString*, AVURLAsset*>* assets = [NSMutableDictionary dictionary];

    for (size_t ti = 0; ti < comp.tracks.size(); ti++) {
        const ParsedTrack& parsedTrack = comp.tracks[ti];
        const std::vector<ParsedClip>& trackClips = parsedTrack.clips;
        if (trackClips.empty()) continue;

        // The core resolved every clip's kind (#415 universal tracks, #819):
        // a parsed track is all picture or all sound.
        const bool audioTrack = parsedTrack.isAudio;
        AVMutableCompositionTrack* vtrack = audioTrack ? nil :
            [mix addMutableTrackWithMediaType:AVMediaTypeVideo
                             preferredTrackID:kCMPersistentTrackID_Invalid];
        AVMutableCompositionTrack* atrack = nil;   // lazy: created on first audio insert
        // #419 V2b: parallel matte track for this descriptor track, created lazily
        // on the first matted clip. Only the custom compositor requests its frames
        // (it is not referenced by any layer instruction, so the stock path is
        // untouched when no clip is matted).
        AVMutableCompositionTrack* mtrack = nil;
        std::vector<CompAudioClip> atrackClips;
        double occupiedUntil = 0;

        for (const ParsedClip& clip : trackClips) {
            if (clip.timelineStart < occupiedUntil - 1e-6) {
                fprintf(stderr, "[video] skipping clip overlapping within its track at %.3fs (%s)\n",
                        clip.timelineStart, clip.path.c_str());
                continue;
            }
            NSString* assetPath = @(clip.path.c_str());
            AVURLAsset* asset = assets[assetPath];
            if (!asset) {
                asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:assetPath]
                                            options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
                assets[assetPath] = asset;
            }
            const double sourceSpan = clip.duration * clip.speed;
            // Shared CMTime values: video and audio inserts use the identical
            // atTime + srcRange (and identical scale) so the tracks stay in sync.
            const CMTime atTime = SecondsToTime(clip.timelineStart);
            const CMTimeRange srcRange = CMTimeRangeMake(
                SecondsToTime(clip.sourceIn),
                SecondsToTime(sourceSpan));
            const CMTimeRange insertedRange = CMTimeRangeMake(
                atTime, SecondsToTime(sourceSpan));
            const CMTime scaledDuration = SecondsToTime(clip.duration);

            if (!audioTrack) {
                // Video clip: insert video (required; skip the clip if none).
                NSArray<AVAssetTrack*>* vts = [asset tracksWithMediaType:AVMediaTypeVideo];
                if (vts.count == 0) {
                    fprintf(stderr, "[video] no video track in %s\n", clip.path.c_str());
                    continue;
                }
                AVAssetTrack* srcTrack = vts[0];
                NSError* err = nil;
                BOOL ok = InsertPicture(vtrack, srcTrack, srcRange, atTime, &err);
                if (!ok) {
                    fprintf(stderr, "[video] insertTimeRange failed for %s: %s\n", clip.path.c_str(),
                            err.localizedDescription.UTF8String ?: "unknown");
                    continue;
                }
                if (clip.speed != 1.0) {
                    [vtrack scaleTimeRange:insertedRange toDuration:scaledDuration];
                }

                // #419 V2b: two-stream alpha. Insert the luma-matte sibling into a
                // parallel matte track at the SAME time range + speed as the color
                // (the bake writes a matched pair). The custom compositor requests
                // this track's frames to reconstruct the clip's alpha. A missing or
                // undecodable matte degrades to opaque (matteTrackID stays invalid).
                CMPersistentTrackID matteTrackID = kCMPersistentTrackID_Invalid;
                if (!clip.mattePath.empty()) {
                    NSURL* murl = [NSURL fileURLWithPath:@(clip.mattePath.c_str())];
                    AVURLAsset* masset = [AVURLAsset URLAssetWithURL:murl
                                                            options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
                    NSArray<AVAssetTrack*>* mvts = [masset tracksWithMediaType:AVMediaTypeVideo];
                    if (mvts.count == 0) {
                        fprintf(stderr, "[video] no video track in matte %s (compositing opaque)\n",
                                clip.mattePath.c_str());
                    } else {
                        if (!mtrack) {
                            mtrack = [mix addMutableTrackWithMediaType:AVMediaTypeVideo
                                                     preferredTrackID:kCMPersistentTrackID_Invalid];
                        }
                        NSError* merr = nil;
                        BOOL mok = InsertPicture(mtrack, mvts[0], srcRange, atTime, &merr);
                        if (!mok) {
                            fprintf(stderr, "[video] matte insertTimeRange failed for %s: %s (compositing opaque)\n",
                                    clip.mattePath.c_str(), merr.localizedDescription.UTF8String ?: "unknown");
                        } else {
                            if (clip.speed != 1.0) {
                                [mtrack scaleTimeRange:insertedRange toDuration:scaledDuration];
                            }
                            matteTrackID = mtrack.trackID;
                            anyMatte = true;
                        }
                    }
                }

                recorded.push_back({vtrack, CMTimeRangeMake(atTime, scaledDuration),
                                    srcTrack.naturalSize, srcTrack.preferredTransform, (int)ti,
                                    clip.fit, clip.tx, clip.ty, clip.scale, clip.rotation, clip.opacity,
                                    clip.fadeInSec,
                                    clip.fadeOutSec,
                                    vtrack.trackID, matteTrackID,
                                    clip.transformKeys, clip.liveFilter,
                                    clip.sourceIn, clip.speed,
                                    clip.clipId, clip.transitionGraphRef,
                                    clip.transitionStart, clip.transitionDur,
                                    clip.transitionIncomingClipId});
                inserted++;
            } else {
                // Sound: gain, fades and envelope are applied later via
                // AVAudioMix. A source with no audio track (a silent video
                // file) simply adds nothing.
                NSArray<AVAssetTrack*>* ats = [asset tracksWithMediaType:AVMediaTypeAudio];
                if (ats.count > 0) {
                    if (!atrack) {
                        atrack = [mix addMutableTrackWithMediaType:AVMediaTypeAudio
                                                  preferredTrackID:kCMPersistentTrackID_Invalid];
                    }
                    NSError* aerr = nil;
                    BOOL aok = [atrack insertTimeRange:srcRange ofTrack:ats[0] atTime:atTime error:&aerr];
                    if (!aok) {
                        fprintf(stderr, "[video] audio insertTimeRange failed for %s: %s\n",
                                clip.path.c_str(), aerr.localizedDescription.UTF8String ?: "unknown");
                    } else {
                        if (clip.speed != 1.0) {
                            [atrack scaleTimeRange:insertedRange toDuration:scaledDuration];
                        }
                        atrackClips.push_back({clip.timelineStart, clip.duration, clip.gain, clip.fadeInSec, clip.fadeOutSec, clip.volumeRamps});
                    }
                }
            }

            occupiedUntil = clip.timelineStart + clip.duration;
        }

        if (atrack && !atrackClips.empty()) {
            audioTracks.push_back({atrack, std::move(atrackClips)});
        }
    }

    BuiltComposition built;
    built.composition = mix;

    // One AVAudioMix for the whole composition: per audio track, step the volume
    // to the clip's gain at each clip's start (default 1.0 from zero). This
    // is applied to BOTH playback and export so preview == export. (#415)
    if (!audioTracks.empty()) {
        AVMutableAudioMix* audioMix = [AVMutableAudioMix audioMix];
        NSMutableArray<AVMutableAudioMixInputParameters*>* params = [NSMutableArray array];
        for (const CompAudioTrack& at : audioTracks) {
            AVMutableAudioMixInputParameters* p =
                [AVMutableAudioMixInputParameters audioMixInputParametersWithTrack:at.track];
            [p setVolume:1.0f atTime:kCMTimeZero];
            for (const CompAudioClip& c : at.clips) {
                const float gain = (float)c.gain;
                const CMTime startT = SecondsToTime(c.start);
                // #419 V1: linear fade ramps (0->gain in, gain->0 out) over the
                // fade windows; the interior holds at gain. No fade = the stepped
                // gain at the clip start (today's behavior). Preview == export.
                if (!c.ramps.empty()) {
                    // Volume envelope (#448 L1a): gain(t) = envelope(t) * fade
                    // multiplier(t). Both factors are piecewise-linear, so the
                    // product is piecewise-quadratic; we emit LINEAR ramps
                    // between the union of both factors' breakpoints -
                    // endpoint-exact, audibly indistinguishable at ramp scale.
                    auto envAt = [&](double t) -> double {
                        const auto& pts = c.ramps;
                        if (t <= pts.front().first) return pts.front().second;
                        if (t >= pts.back().first) return pts.back().second;
                        for (size_t k = 0; k + 1 < pts.size(); k++) {
                            if (t >= pts[k].first && t <= pts[k + 1].first) {
                                const double span = pts[k + 1].first - pts[k].first;
                                if (span <= 1e-9) return pts[k + 1].second;
                                return pts[k].second + (pts[k + 1].second - pts[k].second) * ((t - pts[k].first) / span);
                            }
                        }
                        return pts.back().second;
                    };
                    auto fadeAt = [&](double t) -> double {
                        double m = 1.0;
                        if (c.fadeInSec > 1e-6 && t < c.fadeInSec) m = MIN(m, MAX(0.0, t / c.fadeInSec));
                        if (c.fadeOutSec > 1e-6) { const double fe = c.duration - t; if (fe < c.fadeOutSec) m = MIN(m, MAX(0.0, fe / c.fadeOutSec)); }
                        return m;
                    };
                    std::vector<double> bps = { 0.0, c.duration };
                    for (const auto& pt : c.ramps) if (pt.first > 1e-6 && pt.first < c.duration - 1e-6) bps.push_back(pt.first);
                    if (c.fadeInSec > 1e-6 && c.fadeInSec < c.duration - 1e-6) bps.push_back(c.fadeInSec);
                    if (c.fadeOutSec > 1e-6 && c.duration - c.fadeOutSec > 1e-6) bps.push_back(c.duration - c.fadeOutSec);
                    std::sort(bps.begin(), bps.end());
                    bps.erase(std::unique(bps.begin(), bps.end(),
                                          [](double a, double b) { return fabs(a - b) < 1e-6; }), bps.end());
                    for (size_t k = 0; k + 1 < bps.size(); k++) {
                        const double a = bps[k], b = bps[k + 1];
                        [p setVolumeRampFromStartVolume:(float)(envAt(a) * fadeAt(a))
                                            toEndVolume:(float)(envAt(b) * fadeAt(b))
                                              timeRange:CMTimeRangeMake(SecondsToTime(c.start + a),
                                                                        SecondsToTime(b - a))];
                    }
                } else if (c.fadeInSec > 1e-6 && gain > 0.0f) {
                    [p setVolumeRampFromStartVolume:0.0f toEndVolume:gain
                                          timeRange:CMTimeRangeMake(startT, SecondsToTime(c.fadeInSec))];
                } else {
                    [p setVolume:gain atTime:startT];
                }
                if (c.ramps.empty() && c.fadeOutSec > 1e-6 && gain > 0.0f) {
                    const double outStart = c.start + c.duration - c.fadeOutSec;
                    [p setVolumeRampFromStartVolume:gain toEndVolume:0.0f
                                          timeRange:CMTimeRangeMake(SecondsToTime(outStart),
                                                                    SecondsToTime(c.fadeOutSec))];
                }
            }
            [params addObject:p];
        }
        audioMix.inputParameters = params;
        built.audioMix = audioMix;
    }

    if (inserted > 0) {
        const double renderW = comp.width;
        const double renderH = comp.height;
        const CMTime totalDuration = mix.duration;

        // Segment the timeline at every distinct clip boundary (plus 0 and the
        // composition end). Within a segment the set of active clips is
        // constant, so one instruction per segment (top descriptor track first)
        // tiles the whole duration with no gaps/overlaps, as AVFoundation
        // requires. A segment with no active clip renders black.
        std::vector<double> boundsSec;
        boundsSec.push_back(0.0);
        boundsSec.push_back(CMTimeGetSeconds(totalDuration));
        for (const RecordedClip& rc : recorded) {
            boundsSec.push_back(CMTimeGetSeconds(rc.range.start));
            boundsSec.push_back(CMTimeGetSeconds(CMTimeAdd(rc.range.start, rc.range.duration)));
        }
        std::sort(boundsSec.begin(), boundsSec.end());
        std::vector<double> uniq;
        for (double s : boundsSec) {
            if (uniq.empty() || s - uniq.back() > 1e-6) uniq.push_back(s);
        }

        // #419 V2b leg 3: when ANY clip is matted (or a test forces it) we cannot
        // use AVFoundation's stock layer instructions - the matte lives in a
        // separate track that stock compositing cannot source. Build our custom
        // MagerieVideoCompositionInstruction list + compositor instead. Matte-FREE
        // comps stay on the byte-identical stock path below.
        // #419 V3a: the custom compositor is now the DEFAULT for every Mac
        // composition (the full-migration step of the V3 plan - it owns the
        // AA/resampling quality work and is the foundation for live generator
        // clips). MAGERIE_STOCK_COMPOSITOR=1 is the escape hatch back to the
        // stock layer-instruction path while the migration bakes.
        static const bool sStockOverride = (getenv("MAGERIE_STOCK_COMPOSITOR") != nullptr);
        bool anyKeyed = false;
        for (const RecordedClip& rc : recorded) if (!rc.transformKeys.empty()) { anyKeyed = true; break; }
        bool anyLive = false;
        for (const RecordedClip& rc : recorded) if (!rc.liveFilter.empty()) { anyLive = true; break; }
        bool anyTransition = false;   // #456: custom transitions need the serve pre-pass
        for (const RecordedClip& rc : recorded) if (!rc.transitionGraphRef.empty()) { anyTransition = true; break; }
        const bool useCustom = !sStockOverride || anyMatte || comp.forceCustom || anyKeyed || anyLive || anyTransition;

        NSMutableArray* instructions = [NSMutableArray array];   // holds either instruction type
        const size_t segCount = uniq.size() > 1 ? uniq.size() - 1 : 0;
        for (size_t i = 0; i < segCount; i++) {
            const double a = uniq[i];
            const double b = uniq[i + 1];
            // Pin the outer edges to exact CMTimes so the list tiles [0, dur]
            // even through the seconds round-trip; interior boundaries share the
            // same SecondsToTime value on both sides so they meet exactly.
            const CMTime aT = (i == 0) ? kCMTimeZero : SecondsToTime(a);
            const CMTime bT = (i + 1 == segCount) ? totalDuration : SecondsToTime(b);

            std::vector<const RecordedClip*> active;
            for (const RecordedClip& rc : recorded) {
                const double cs = CMTimeGetSeconds(rc.range.start);
                const double ce = CMTimeGetSeconds(CMTimeAdd(rc.range.start, rc.range.duration));
                if (cs <= a + 1e-6 && ce >= b - 1e-6) active.push_back(&rc);
            }

            if (useCustom) {
                // Bottom-to-top: the compositor draws layers in array order, each
                // over the accumulator (opposite of the stock top-first ordering).
                std::sort(active.begin(), active.end(),
                          [](const RecordedClip* x, const RecordedClip* y) { return x->descTrackIndex < y->descTrackIndex; });

                MagerieVideoCompositionInstruction* inst = [[MagerieVideoCompositionInstruction alloc] init];
                inst.timeRange = CMTimeRangeFromTimeToTime(aT, bT);
                inst.passthroughTrackID = kCMPersistentTrackID_Invalid;
                inst.enablePostProcessing = NO;
                inst.clearTransparent = comp.previewTransparent;   // #419 V2n: preview -> checkerboard
                inst.liveNoBudget = comp.liveExportMode;
                NSMutableArray<MagerieCompositorLayer*>* layers = [NSMutableArray array];
                NSMutableArray<NSValue*>* required = [NSMutableArray array];
                BOOL tween = NO;
                for (const RecordedClip* rc : active) {
                    if (rc->naturalSize.width <= 0 || rc->naturalSize.height <= 0) continue;
                    // Output pixel -> render coords -> normalized color uv. T is the
                    // SAME transform the stock path feeds setTransform: (fit + user
                    // ops). uv = pixel * inverse(scale(natural) * T), so the shader
                    // inverse-samples color + matte at one normalized position -
                    // matching the merged Windows BlitClipTransform.
                    CGAffineTransform T = ClipLayerTransform(rc->naturalSize, rc->preferredTransform, renderW, renderH,
                                                             rc->fit, rc->tx, rc->ty, rc->scale, rc->rotation);
                    CGAffineTransform ST = CGAffineTransformConcat(
                        CGAffineTransformMakeScale(rc->naturalSize.width, rc->naturalSize.height), T);
                    if (fabs(ST.a * ST.d - ST.b * ST.c) < 1e-9) continue;   // singular (scaled to nothing)
                    MagerieCompositorLayer* L = [[MagerieCompositorLayer alloc] init];
                    L.colorTrackID = rc->colorTrackID;
                    L.matteTrackID = rc->matteTrackID;
                    L.toUV = CGAffineTransformInvert(ST);
                    L.opacity = rc->opacity;
                    L.fadeInSec = rc->fadeInSec;
                    L.fadeOutSec = rc->fadeOutSec;
                    L.clipStart = CMTimeGetSeconds(rc->range.start);
                    L.clipEnd = L.clipStart + CMTimeGetSeconds(rc->range.duration);
                    // Transform keyframes (#448 L1b): pack + carry the rebuild
                    // components; the keyed opacity replaces the static base
                    // (L.opacity 1 keeps MagerieClipOpacityAt = the fade mul).
                    if (!rc->transformKeys.empty()) {
                        L.transformKeys = [NSData dataWithBytes:rc->transformKeys.data()
                                                         length:rc->transformKeys.size() * 6 * sizeof(double)];
                        L.naturalSize = rc->naturalSize;
                        L.preferredTransform = rc->preferredTransform;
                        L.fit = @(rc->fit.c_str());
                        L.renderW = renderW;
                        L.renderH = renderH;
                        L.opacity = 1.0;
                    }
                    if (!rc->liveFilter.empty()) {
                        L.liveFilterRef = @(rc->liveFilter.c_str());
                        L.clipSpeed = rc->speed > 0 ? rc->speed : 1.0;
                        L.clipSourceIn = rc->sourceIn;
                    }
                    // #456: pair identity on every layer; the serve window
                    // rides the lowered TAIL only.
                    L.clipId = rc->clipId;
                    L.transitionIncomingClipId = -1;
                    if (!rc->transitionGraphRef.empty()) {
                        L.transitionGraphRef = @(rc->transitionGraphRef.c_str());
                        L.transitionStart = rc->transitionStart;
                        L.transitionDur = rc->transitionDur;
                        L.transitionIncomingClipId = rc->transitionIncomingClipId;
                    }
                    [layers addObject:L];
                    [required addObject:@(rc->colorTrackID)];
                    if (rc->matteTrackID != kCMPersistentTrackID_Invalid) [required addObject:@(rc->matteTrackID)];
                    // Keyed transforms tween too: containsTweening=NO licenses
                    // AVFoundation to render an instruction once and reuse the
                    // frame, freezing keyed motion during continuous playback.
                    // Live-filtered layers change every frame by definition,
                    // and a served transition's progress does too (#456).
                    if (rc->fadeInSec > 1e-6 || rc->fadeOutSec > 1e-6 || !rc->transformKeys.empty()
                        || !rc->liveFilter.empty() || !rc->transitionGraphRef.empty()) tween = YES;
                }
                inst.layers = layers;
                inst.requiredSourceTrackIDs = required;   // empty = black filler segment
                inst.containsTweening = tween;
                [instructions addObject:inst];
                continue;
            }

            // Stock path (matte-free): byte-identical to pre-V2b
            // Highest descriptor track index first: AVFoundation composites
            // earlier layerInstructions entries ON TOP.
            std::sort(active.begin(), active.end(),
                      [](const RecordedClip* x, const RecordedClip* y) { return x->descTrackIndex > y->descTrackIndex; });

            AVMutableVideoCompositionInstruction* inst =
                [AVMutableVideoCompositionInstruction videoCompositionInstruction];
            inst.timeRange = CMTimeRangeFromTimeToTime(aT, bT);
            if (active.empty()) {
                inst.layerInstructions = @[];  // no active clip → black
            } else {
                NSMutableArray<AVMutableVideoCompositionLayerInstruction*>* layers = [NSMutableArray array];
                for (const RecordedClip* rc : active) {
                    AVMutableVideoCompositionLayerInstruction* layer =
                        [AVMutableVideoCompositionLayerInstruction videoCompositionLayerInstructionWithAssetTrack:rc->track];
                    // #419 V1: user transform composed onto the fit mode + base
                    // opacity + fade ramps. Defaults reproduce the aspect-fit path.
                    [layer setTransform:ClipLayerTransform(rc->naturalSize, rc->preferredTransform, renderW, renderH,
                                                           rc->fit, rc->tx, rc->ty, rc->scale, rc->rotation)
                                 atTime:aT];
                    const double clipStart = CMTimeGetSeconds(rc->range.start);
                    const double clipEnd = clipStart + CMTimeGetSeconds(rc->range.duration);
                    ApplyClipOpacity(layer, rc->opacity, rc->fadeInSec, rc->fadeOutSec, clipStart, clipEnd, aT, bT);
                    [layers addObject:layer];
                }
                inst.layerInstructions = layers;
            }
            [instructions addObject:inst];
        }

        AVMutableVideoComposition* vc = [AVMutableVideoComposition videoComposition];
        vc.renderSize = CGSizeMake(comp.width, comp.height);
        vc.frameDuration = comp.fps > 0
            ? CMTimeMake(1000, (int32_t)llround(comp.fps * 1000))
            : CMTimeMake(1, 30);
        vc.instructions = instructions;
        if (useCustom) vc.customVideoCompositorClass = [MagerieVideoCompositor class];
        built.videoComposition = vc;

    }
    return built;
}

}  // namespace avf

namespace {

// Put a finished temp file in place (#872): one replace through the fs layer,
// never a delete first (which removed whatever was at the path, a folder
// included), so a render whose destination cannot be replaced is kept beside
// it rather than lost. The path it is at, "" only when the temp file is gone.
std::string PublishExport(const std::string& tmpPath, const std::string& outPath) {
    auto published = GetFileSystem().PublishFile(tmpPath, outPath);
    const auto* p = std::get_if<PublishOutcome>(&published);
    return p ? p->path : std::string();
}

// Probe / thumbnail (worker-thread bodies)

int RotationFromTransform(CGAffineTransform t) {
    const double deg = std::atan2(t.b, t.a) * 180.0 / M_PI;
    int r = (int)llround(deg / 90.0) * 90;
    r %= 360;
    return r < 0 ? r + 360 : r;
}

VideoSourceInfo ProbeSync(const std::string& path) {
    @autoreleasepool {
        VideoSourceInfo info;
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) {
            info.error = "file not found";
            return info;
        }
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath]
                                                options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
        NSArray<AVAssetTrack*>* vts = [asset tracksWithMediaType:AVMediaTypeVideo];
        NSArray<AVAssetTrack*>* auds = [asset tracksWithMediaType:AVMediaTypeAudio];
        if (vts.count == 0) {
            // Audio-only source (#415): no video track is NOT an error. Succeed
            // with a zero raster + hasAudio; the Video Proxy renders an audio
            // poster and places an audio clip. Duration/codec come from audio.
            if (auds.count == 0) {
                info.error = "no video track";
                return info;
            }
            AVAssetTrack* atrack = auds[0];
            info.duration = CMTimeGetSeconds(asset.duration);
            info.fps = 0;
            info.width = 0;
            info.height = 0;
            info.rotation = 0;
            info.hasAudio = true;
            NSArray* afmts = atrack.formatDescriptions;
            if (afmts.count > 0) {
                CMFormatDescriptionRef fmt = (__bridge CMFormatDescriptionRef)afmts[0];
                FourCharCode cc = CMFormatDescriptionGetMediaSubType(fmt);
                char code[5] = {
                    (char)((cc >> 24) & 0xFF), (char)((cc >> 16) & 0xFF),
                    (char)((cc >> 8) & 0xFF), (char)(cc & 0xFF), 0,
                };
                info.codec = code;
            }
            info.ok = true;
            return info;
        }
        AVAssetTrack* track = vts[0];
        info.duration = CMTimeGetSeconds(asset.duration);
        info.fps = track.nominalFrameRate;
        CGSize size = track.naturalSize;
        info.width = (int)llround(size.width);
        info.height = (int)llround(size.height);
        info.rotation = RotationFromTransform(track.preferredTransform);
        info.hasAudio = [asset tracksWithMediaType:AVMediaTypeAudio].count > 0;
        NSArray* fmts = track.formatDescriptions;
        if (fmts.count > 0) {
            CMFormatDescriptionRef fmt = (__bridge CMFormatDescriptionRef)fmts[0];
            FourCharCode cc = CMFormatDescriptionGetMediaSubType(fmt);
            char code[5] = {
                (char)((cc >> 24) & 0xFF), (char)((cc >> 16) & 0xFF),
                (char)((cc >> 8) & 0xFF), (char)(cc & 0xFF), 0,
            };
            info.codec = code;
        }
        info.ok = true;
        return info;
    }
}

// A straight 8-bit RGBA context for a generator image, in the image's own colour
// space. The generator tags its frames with the clip's space (Rec.709 for most
// video); drawing into DeviceRGB colour-matched them to the display (shadows
// lifted, greens leaned: a 38 read 43), which no other path does. Sessions,
// frame readers and exports hand over the decoder's RGB as is, so a paused
// fed preview disagreed with the Monitor playing the same frame (#1060).
// Pinned by fed-preview-matches-monitor. The context retains its space.
static CGContextRef CreateGeneratorImageContext(CGImageRef cg, void* data, size_t w, size_t h) {
    const CGBitmapInfo info = (CGBitmapInfo)kCGImageAlphaPremultipliedLast | (CGBitmapInfo)kCGBitmapByteOrder32Big;
    CGColorSpaceRef own = CGImageGetColorSpace(cg);
    if (own && CGColorSpaceGetModel(own) == kCGColorSpaceModelRGB && CGColorSpaceSupportsOutput(own)) {
        if (CGContextRef ctx = CGBitmapContextCreate(data, w, h, 8, w * 4, own, info)) return ctx;
    }
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(data, w, h, 8, w * 4, cs, info);
    CGColorSpaceRelease(cs);
    return ctx;
}

DecodedImage ThumbnailSync(const std::string& path, double timeSec, int maxDim) {
    @autoreleasepool {
        DecodedImage img;
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) return img;
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath] options:nil];
        AVAssetImageGenerator* gen = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
        gen.appliesPreferredTrackTransform = YES;  // rotation baked into the poster
        gen.maximumSize = CGSizeMake(maxDim, maxDim);
        // The frame on screen at the requested time: zero tolerance both ways,
        // so the generator decodes forward from the keyframe and returns the
        // frame whose display interval holds t (the floor both platforms share,
        // #424). Default (infinite) tolerances snap back to the previous
        // keyframe, seconds early on a sparse-GOP export (7e9d635da); an
        // infinite AFTER tolerance let it return any later frame instead, and
        // on a frame-export clip (one keyframe) that was the same frame for
        // every t (#463). Pinned by video-thumbnail-frame.
        gen.requestedTimeToleranceBefore = kCMTimeZero;
        gen.requestedTimeToleranceAfter = kCMTimeZero;
        NSError* err = nil;
        CGImageRef cg = [gen copyCGImageAtTime:SecondsToTime(timeSec)
                                    actualTime:nil
                                         error:&err];
        if (!cg) {
            fprintf(stderr, "[video] thumbnail failed for %s: %s\n", path.c_str(),
                    err.localizedDescription.UTF8String ?: "unknown");
            return img;
        }
        const size_t w = CGImageGetWidth(cg);
        const size_t h = CGImageGetHeight(cg);
        img.width = (int)w;
        img.height = (int)h;
        img.pixels.resize(w * h * 4);
        CGContextRef ctx = CreateGeneratorImageContext(cg, img.pixels.data(), w, h);
        if (ctx) {
            CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cg);
            CGContextRelease(ctx);
        } else {
            img.pixels.clear();
        }
        CGImageRelease(cg);
        return img;
    }
}

// One strip of `tileCount` frames composed left-to-right into a single RGBA
// buffer (timeline clip-pill filmstrips). Tiles sample the source uniformly:
// times[i] = duration * (i + 0.5) / count.
struct FilmstripImage {
    DecodedImage strip;
    int tileWidth = 0;
    int tileCount = 0;
};

FilmstripImage FilmstripSync(const std::string& path, int count, int tileHeight) {
    @autoreleasepool {
        FilmstripImage out;
        if (count <= 0 || tileHeight <= 0) return out;
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) return out;
        // Precise timing (like ProbeSync): a fragmented MP4 with an mvhd
        // duration of 0 otherwise reads asset.duration = 0 and the strip
        // bails below — such sources showed label-only pills.
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath]
                                                options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
        const double duration = CMTimeGetSeconds(asset.duration);
        NSArray<AVAssetTrack*>* vts = [asset tracksWithMediaType:AVMediaTypeVideo];
        if (!(duration > 0) || vts.count == 0) return out;

        // Expected tile width from the DISPLAY size (natural size + rotation),
        // so the strip width can be bounded BEFORE decoding: Metal textures cap
        // at 16384/side, so clamp the tile count to keep the strip under 8192.
        AVAssetTrack* track = vts[0];
        CGSize natural = track.naturalSize;
        const int rot = RotationFromTransform(track.preferredTransform);
        const double srcW = (rot == 90 || rot == 270) ? natural.height : natural.width;
        const double srcH = (rot == 90 || rot == 270) ? natural.width : natural.height;
        if (srcW <= 0 || srcH <= 0) return out;
        const int expectedTileW = std::max(1, (int)llround(srcW * tileHeight / srcH));
        count = std::max(1, std::min(count, 8192 / expectedTileW));

        AVAssetImageGenerator* gen = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
        gen.appliesPreferredTrackTransform = YES;  // rotation baked in, like posters
        // Height-capped, aspect-preserved (generous width bound; never 0 - a
        // zero maximumSize dimension means "unbounded natural size").
        gen.maximumSize = CGSizeMake(tileHeight * 8, tileHeight);
        // The frame on screen at each tile's time (same rule as ThumbnailSync,
        // #463): keyframe snapping in either direction repeats tiles.
        gen.requestedTimeToleranceBefore = kCMTimeZero;
        gen.requestedTimeToleranceAfter = kCMTimeZero;

        int tileW = 0, tileH = 0, decoded = 0;
        CGContextRef ctx = nullptr;
        for (int i = 0; i < count; i++) {
            const double t = duration * (i + 0.5) / count;
            NSError* err = nil;
            CGImageRef cg = [gen copyCGImageAtTime:SecondsToTime(t)
                                        actualTime:nil
                                             error:&err];
            if (!cg) continue;  // failed tile stays transparent; keep the rest
            if (!ctx) {
                // First decoded frame decides the tile cell; later frames of the
                // same source decode at the same size (drawn stretched to the
                // cell regardless, so a rounding drift can't skew the strip).
                tileW = (int)CGImageGetWidth(cg);
                tileH = (int)CGImageGetHeight(cg);
                if (tileW <= 0 || tileH <= 0) { CGImageRelease(cg); break; }
                out.strip.width = tileW * count;
                out.strip.height = tileH;
                out.strip.pixels.assign((size_t)out.strip.width * tileH * 4, 0);
                ctx = CreateGeneratorImageContext(cg, out.strip.pixels.data(), out.strip.width, tileH);
                if (!ctx) { CGImageRelease(cg); break; }
            }
            CGContextDrawImage(ctx, CGRectMake(i * tileW, 0, tileW, tileH), cg);
            CGImageRelease(cg);
            decoded++;
        }
        if (ctx) CGContextRelease(ctx);
        if (decoded == 0) {
            fprintf(stderr, "[video] filmstrip failed for %s (no frames decoded)\n", path.c_str());
            return FilmstripImage{};
        }
        out.tileWidth = tileW;
        out.tileCount = count;
        return out;
    }
}

// The PCM a reader hands to a two-channel AAC writer. Sound with one channel
// is asked for as two: the writer makes two of one itself, but 3 dB quieter
// (#1542). Every other layout is left as it comes.
static NSDictionary* PcmForStereoWriter(NSArray<AVAssetTrack*>* tracks) {
    NSMutableDictionary* pcm = [@{
        (id)AVFormatIDKey: @(kAudioFormatLinearPCM),
        (id)AVLinearPCMBitDepthKey: @16,
        (id)AVLinearPCMIsBigEndianKey: @NO,
        (id)AVLinearPCMIsFloatKey: @NO,
        (id)AVLinearPCMIsNonInterleaved: @NO,
    } mutableCopy];
    for (AVAssetTrack* track in tracks) {
        for (id desc in track.formatDescriptions) {
            const AudioStreamBasicDescription* asbd = CMAudioFormatDescriptionGetStreamBasicDescription(
                (__bridge CMAudioFormatDescriptionRef)desc);
            if (asbd && asbd->mChannelsPerFrame > 1) return pcm;
        }
    }
    pcm[AVNumberOfChannelsKey] = @2;
    return pcm;
}

// Editing proxies (Phase 2, #410)

// Transcode `source` into a low-res, all-intra H.264 proxy at tmpPath, then
// (on success) return finalPath having renamed tmp → final. Runs on a
// dedicated worker thread; progress is marshaled to the main thread (guarded
// by `alive` so a torn-down engine never gets a stale callback). Returns "" on
// failure or cancellation, leaving no partial file behind.
std::string TranscodeProxySync(const std::string& source,
                               const std::string& tmpPath,
                               const std::string& finalPath,
                               int targetHeight,
                               std::shared_ptr<std::atomic<bool>> cancel,
                               std::shared_ptr<std::atomic<bool>> alive,
                               std::function<void(double)> onProgress) {
    @autoreleasepool {
        NSString* nsSource = @(source.c_str());
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsSource]
                                                options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
        NSArray<AVAssetTrack*>* vts = [asset tracksWithMediaType:AVMediaTypeVideo];
        if (vts.count == 0) {
            fprintf(stderr, "[video] proxy: no video track in %s\n", source.c_str());
            return "";
        }
        AVAssetTrack* vTrack = vts[0];
        CGSize natural = vTrack.naturalSize;
        int srcW = (int)llround(natural.width);
        int srcH = (int)llround(natural.height);
        if (srcW <= 0 || srcH <= 0) return "";

        // Height caps at targetHeight (keep source if already smaller); width
        // scales to preserve aspect; both dims rounded down to even (H.264
        // requirement). targetHeight is pre-clamped to [144, 2160] by the caller.
        int outW, outH;
        if (srcH <= targetHeight) {
            outW = srcW;
            outH = srcH;
        } else {
            outH = targetHeight;
            outW = (int)llround((double)srcW * (double)targetHeight / (double)srcH);
        }
        outW &= ~1;
        outH &= ~1;
        if (outW < 2) outW = 2;
        if (outH < 2) outH = 2;

        NSArray<AVAssetTrack*>* ats = [asset tracksWithMediaType:AVMediaTypeAudio];
        AVAssetTrack* aTrack = ats.count > 0 ? ats[0] : nil;

        NSError* err = nil;
        AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:asset error:&err];
        if (!reader) {
            fprintf(stderr, "[video] proxy: reader init failed for %s: %s\n", source.c_str(),
                    err.localizedDescription.UTF8String ?: "unknown");
            return "";
        }
        AVAssetReaderTrackOutput* vOut = [AVAssetReaderTrackOutput
            assetReaderTrackOutputWithTrack:vTrack
                             outputSettings:@{(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)}];
        vOut.alwaysCopiesSampleData = NO;
        if (![reader canAddOutput:vOut]) return "";
        [reader addOutput:vOut];

        AVAssetReaderTrackOutput* aOut = nil;
        if (aTrack) {
            aOut = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:aTrack
                                                              outputSettings:PcmForStereoWriter(@[aTrack])];
            aOut.alwaysCopiesSampleData = NO;
            if ([reader canAddOutput:aOut]) [reader addOutput:aOut];
            else aOut = nil;
        }

        NSURL* tmpURL = [NSURL fileURLWithPath:@(tmpPath.c_str())];
        NSFileManager* fm = [NSFileManager defaultManager];
        [fm removeItemAtURL:tmpURL error:nil];
        AVAssetWriter* writer = [AVAssetWriter assetWriterWithURL:tmpURL fileType:AVFileTypeMPEG4 error:&err];
        if (!writer) {
            fprintf(stderr, "[video] proxy: writer init failed: %s\n",
                    err.localizedDescription.UTF8String ?: "unknown");
            return "";
        }
        NSDictionary* vSettings = @{
            AVVideoCodecKey: AVVideoCodecTypeH264,
            AVVideoWidthKey: @(outW),
            AVVideoHeightKey: @(outH),
            AVVideoScalingModeKey: AVVideoScalingModeResizeAspectFill,
            AVVideoCompressionPropertiesKey: @{
                AVVideoMaxKeyFrameIntervalKey: @1,               // all-intra: instant scrub
                AVVideoAverageBitRateKey: @(outW * outH * 6),
            },
        };
        AVAssetWriterInput* vIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo
                                                                    outputSettings:vSettings];
        vIn.expectsMediaDataInRealTime = NO;
        vIn.transform = vTrack.preferredTransform;  // carry rotation; frames stay coded-orientation
        if (![writer canAddInput:vIn]) return "";
        [writer addInput:vIn];

        AVAssetWriterInput* aIn = nil;
        if (aOut) {
            aIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio
                outputSettings:@{
                    AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                    AVNumberOfChannelsKey: @2,
                    AVSampleRateKey: @44100,
                    AVEncoderBitRateKey: @96000,
                }];
            aIn.expectsMediaDataInRealTime = NO;
            if ([writer canAddInput:aIn]) [writer addInput:aIn];
            else aIn = nil;
        }

        if (![reader startReading]) {
            fprintf(stderr, "[video] proxy: startReading failed for %s\n", source.c_str());
            return "";
        }
        if (![writer startWriting]) {
            [reader cancelReading];
            fprintf(stderr, "[video] proxy: startWriting failed for %s\n", source.c_str());
            return "";
        }
        [writer startSessionAtSourceTime:kCMTimeZero];

        const double durationSec = CMTimeGetSeconds(asset.duration);
        double lastReported = -1;
        bool failed = false;
        bool cancelled = false;

        // Interleaved A/V pull. Draining one output to completion while the
        // other sits unread makes AVAssetReader buffer every decoded sample
        // for the unread output (decoded PCM is ~10 MB/min, so a 30-minute
        // source would hold hundreds of MB). Alternating pulls bounds the
        // reader's internal buffering to a few samples per output.
        bool vDone = false;
        bool aDone = !(aIn && aOut);
        while (!vDone || !aDone) {
            if (cancel->load()) { cancelled = true; break; }
            bool pulled = false;

            if (!vDone && [vIn isReadyForMoreMediaData]) {
                CMSampleBufferRef sb = [vOut copyNextSampleBuffer];
                if (!sb) {
                    vDone = true;  // end of video stream
                    [vIn markAsFinished];
                } else {
                    CMTime pts = CMSampleBufferGetPresentationTimeStamp(sb);
                    BOOL appended = [vIn appendSampleBuffer:sb];
                    CFRelease(sb);
                    if (!appended) { failed = true; break; }
                    pulled = true;
                    if (durationSec > 0) {
                        double frac = CMTimeGetSeconds(pts) / durationSec;
                        if (frac < 0) frac = 0;
                        if (frac > 1) frac = 1;
                        if (frac - lastReported >= 0.01) {   // throttle to >= 1% deltas
                            lastReported = frac;
                            dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(frac); });
                        }
                    }
                }
            }

            if (!aDone && [aIn isReadyForMoreMediaData]) {
                CMSampleBufferRef sb = [aOut copyNextSampleBuffer];
                if (!sb) {
                    aDone = true;  // end of audio stream
                    [aIn markAsFinished];
                } else {
                    BOOL appended = [aIn appendSampleBuffer:sb];
                    CFRelease(sb);
                    if (!appended) { failed = true; break; }
                    pulled = true;
                }
            }

            if (!pulled) usleep(2000);  // both inputs backed up: yield briefly
        }
        // Failure/cancel exits leave inputs unfinished; close them so the
        // writer teardown below is well-formed either way.
        if (!vDone) [vIn markAsFinished];
        if (aIn && !aDone) [aIn markAsFinished];

        if (reader.status == AVAssetReaderStatusFailed) failed = true;

        if (cancelled || failed) {
            [writer cancelWriting];
            [reader cancelReading];
            [fm removeItemAtURL:tmpURL error:nil];
            if (failed && !cancelled) {
                fprintf(stderr, "[video] proxy: transcode failed for %s: %s\n", source.c_str(),
                        writer.error.localizedDescription.UTF8String
                            ?: reader.error.localizedDescription.UTF8String ?: "unknown");
            }
            return "";
        }

        dispatch_semaphore_t sema = dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(sema); }];
        dispatch_semaphore_wait(sema, DISPATCH_TIME_FOREVER);
        if (writer.status != AVAssetWriterStatusCompleted) {
            [fm removeItemAtURL:tmpURL error:nil];
            fprintf(stderr, "[video] proxy: finalize failed for %s: %s\n", source.c_str(),
                    writer.error.localizedDescription.UTF8String ?: "unknown");
            return "";
        }

        // Atomic publish: a crash mid-transcode only ever leaves a .tmp, never
        // a valid-looking cache entry. One replace, never a delete first
        // (#872); a proxy kept beside its cache name would never be found, so
        // it goes, and the next request transcodes again.
        const std::string published = PublishExport(tmpPath, finalPath);
        if (published != finalPath) {
            if (!published.empty()) [fm removeItemAtPath:@(published.c_str()) error:nil];
            fprintf(stderr, "[video] proxy: publish failed for %s\n", source.c_str());
            return "";
        }
        dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(1.0); });
        return finalPath;
    }
}

// Composition export (Phase 4, #410)

// Settings read through video/ExportSettings.h (ReadExportSettings, #819).

// Image-format export (#449 leg 2)

// GIF frames are held in memory until finalize (CGImageDestination needs the
// exact count up front and writes on Finalize), so bound the count. ~60 s at
// the guided 15 fps.
static const long kGifMaxFrames = 900;

/** Copy a composed 32BGRA (premultiplied) pixel buffer into a CGImage.
 *  kCGBitmapByteOrder32Little + premul-first reads BGRA premul directly, so
 *  ImageIO handles the straight-alpha conversion on write. */
static CGImageRef CreateBGRAImageCopy(CVPixelBufferRef px) {
    CVPixelBufferLockBaseAddress(px, kCVPixelBufferLock_ReadOnly);
    const size_t w = CVPixelBufferGetWidth(px);
    const size_t h = CVPixelBufferGetHeight(px);
    const size_t bpr = CVPixelBufferGetBytesPerRow(px);
    const uint8_t* base = (const uint8_t*)CVPixelBufferGetBaseAddress(px);
    CFDataRef data = base ? CFDataCreate(kCFAllocatorDefault, base, (CFIndex)(bpr * h)) : NULL;
    CVPixelBufferUnlockBaseAddress(px, kCVPixelBufferLock_ReadOnly);
    if (!data) return NULL;
    CGDataProviderRef prov = CGDataProviderCreateWithCFData(data);
    CFRelease(data);
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGImageRef img = CGImageCreate(w, h, 8, 32, bpr, cs,
        (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst,
        prov, NULL, false, kCGRenderingIntentDefault);
    CGColorSpaceRelease(cs);
    CGDataProviderRelease(prov);
    return img;
}

/** Decode COMPOSED frames from the same reader the video export uses and
 *  write images instead of encoding: a PNG sequence (alpha-capable; outPath
 *  is the BASE .png path, frames land as base_00001.png...), or an animated
 *  GIF (opaque; ImageIO quantizes to the GIF palette; loop-forever; per-frame
 *  delay = 1/fps). Frames are written under temp names and put in place only
 *  when the export finishes (FrameSequence, #879): a cancel or a failure
 *  leaves the previous export's frames as they were. */
// Append `pb` as one uncompressed sample at `pts` lasting `dur`. An explicit
// duration matters for a frame held over several periods (#766 P2-2): a
// pixel-buffer adaptor leaves it to the muxer, which gives the LAST sample the
// previous one's length. Shared by the frame export and the grid re-timer.
bool AppendPixelBufferAt(AVAssetWriterInput* input, CVPixelBufferRef pb, CMTime pts, CMTime dur) {
    CMVideoFormatDescriptionRef fmt = nullptr;
    if (CMVideoFormatDescriptionCreateForImageBuffer(kCFAllocatorDefault, pb, &fmt) != noErr || !fmt) return false;
    CMSampleTimingInfo timing = { dur, pts, kCMTimeInvalid };
    CMSampleBufferRef sb = nullptr;
    const OSStatus st = CMSampleBufferCreateReadyWithImageBuffer(kCFAllocatorDefault, pb, fmt, &timing, &sb);
    CFRelease(fmt);
    if (st != noErr || !sb) return false;
    const BOOL ok = [input appendSampleBuffer:sb];
    CFRelease(sb);
    return ok == YES;
}

// Output frame `k` of a `fps` grid, on the 90 kHz clock the writers use.
CMTime GridFrameTime(int64_t k, double fps) {
    return CMTimeMake((int64_t)llround((double)k * (90000.0 / fps)), 90000);
}

std::string ExportImageFramesSync(AVAssetReader* reader,
                                  AVAssetReaderVideoCompositionOutput* vOut,
                                  const ExportSettings& settings,
                                  double fps, double durationSec,
                                  const std::string& outPath,
                                  std::shared_ptr<std::atomic<bool>> cancel,
                                  std::shared_ptr<std::atomic<bool>> alive,
                                  std::function<void(double)> onProgress,
                                  std::string& errorOut) {
    const bool gif = settings.format == 2;
    NSFileManager* fm = [NSFileManager defaultManager];
    [fm createDirectoryAtPath:[@(outPath.c_str()) stringByDeletingLastPathComponent]
  withIntermediateDirectories:YES attributes:nil error:nil];

    if (![reader startReading]) {
        errorOut = "The export could not start. A source file may be missing or unreadable.";
        fprintf(stderr, "[video] export: startReading failed: %s\n",
                reader.error.localizedDescription.UTF8String ?: "unknown");
        return "";
    }

    FrameSequence frames(outPath);
    NSMutableArray* gifFrames = gif ? [NSMutableArray array] : nil;
    const double frameDelay = fps > 0 ? 1.0 / fps : 1.0 / 30.0;
    double lastReported = -1;
    bool failed = false;
    bool cancelled = false;

    while (true) {
        if (cancel->load()) { cancelled = true; break; }
        CMSampleBufferRef sb = [vOut copyNextSampleBuffer];
        if (!sb) break;
        CMTime pts = CMSampleBufferGetPresentationTimeStamp(sb);
        CVPixelBufferRef px = CMSampleBufferGetImageBuffer(sb);
        CGImageRef img = px ? CreateBGRAImageCopy(px) : NULL;
        CFRelease(sb);
        if (!img) { errorOut = "Decoding a frame failed. A source file may be unreadable."; failed = true; break; }

        if (gif) {
            if ((long)gifFrames.count >= kGifMaxFrames) {
                CGImageRelease(img);
                errorOut = "GIF export is limited to 900 frames. Lower the frame rate or shorten the timeline.";
                fprintf(stderr, "[video] export: GIF frame budget exceeded (%ld)\n", kGifMaxFrames);
                failed = true;
                break;
            }
            [gifFrames addObject:(__bridge_transfer id)img];
        } else {
            const std::string framePath = frames.NextTempPath();
            NSURL* url = [NSURL fileURLWithPath:@(framePath.c_str())];
            CGImageDestinationRef dest =
                CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, NULL);
            bool ok = false;
            if (dest) {
                CGImageDestinationAddImage(dest, img, NULL);
                ok = CGImageDestinationFinalize(dest);
                CFRelease(dest);
            }
            CGImageRelease(img);
            if (!ok) { errorOut = "Writing a PNG frame failed. The disk may be full or the destination read-only."; failed = true; break; }
        }

        if (durationSec > 0) {
            double frac = CMTimeGetSeconds(pts) / durationSec;
            if (frac < 0) frac = 0;
            if (frac > 1) frac = 1;
            if (frac - lastReported >= 0.01) {
                lastReported = frac;
                dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(frac); });
            }
        }
    }
    if (reader.status == AVAssetReaderStatusFailed) {
        failed = true;
        if (errorOut.empty()) errorOut = "Decoding failed partway. A source file may be unreadable.";
    }
    [reader cancelReading];

    if (cancelled || failed) {
        if (cancelled) errorOut.clear();   // cancel is not an error
        frames.Discard();
        if (failed && !cancelled) {
            fprintf(stderr, "[video] export: image export failed: %s\n",
                    reader.error.localizedDescription.UTF8String ?: "frame write error");
        }
        return "";
    }

    if (gif) {
        if (gifFrames.count == 0) { errorOut = "Nothing to export: the composition produced no frames."; return ""; }
        const std::string tmpPath = outPath + ".tmp";
        [fm removeItemAtPath:@(tmpPath.c_str()) error:nil];
        NSURL* tmpURL = [NSURL fileURLWithPath:@(tmpPath.c_str())];
        CGImageDestinationRef dest = CGImageDestinationCreateWithURL(
            (__bridge CFURLRef)tmpURL, CFSTR("com.compuserve.gif"), gifFrames.count, NULL);
        if (!dest) { errorOut = "The GIF could not be created. Check the destination folder and permissions."; return ""; }
        NSDictionary* fileProps = @{ (__bridge id)kCGImagePropertyGIFDictionary:
            @{ (__bridge id)kCGImagePropertyGIFLoopCount: @0 } };   // 0 = loop forever
        CGImageDestinationSetProperties(dest, (__bridge CFDictionaryRef)fileProps);
        NSDictionary* frameProps = @{ (__bridge id)kCGImagePropertyGIFDictionary: @{
            (__bridge id)kCGImagePropertyGIFDelayTime: @(frameDelay),
            (__bridge id)kCGImagePropertyGIFUnclampedDelayTime: @(frameDelay),
        } };
        for (id f in gifFrames) {
            CGImageDestinationAddImage(dest, (__bridge CGImageRef)f, (__bridge CFDictionaryRef)frameProps);
        }
        const bool ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        if (!ok) {
            errorOut = "The GIF could not be written. The disk may be full.";
            [fm removeItemAtPath:@(tmpPath.c_str()) error:nil];
            return "";
        }
        const std::string published = PublishExport(tmpPath, outPath);
        if (published.empty()) {
            errorOut = "The GIF could not be saved to the destination.";
            return "";
        }
        dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(1.0); });
        return published;
    }

    if (frames.Count() == 0) { errorOut = "Nothing to export: the composition produced no frames."; return ""; }
    const FrameSequence::Published published = frames.Publish();
    if (published.failed > 0) {
        errorOut = "Some PNG frames could not be saved to the destination.";
        return "";
    }
    dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(1.0); });
    // A frame kept beside its name is named, as a single file's would be.
    return published.firstKeptAside.empty() ? outPath : published.firstKeptAside;
}

// Export the descriptor to a self-contained file at outPath. Reads ORIGINAL
// media (ParseDescriptor useProxies=false), decodes COMPOSED frames via an
// AVAssetReaderVideoCompositionOutput driven by the built video composition,
// plus mixed audio when present, and re-encodes with AVAssetWriter. Same
// lifetime discipline as TranscodeProxySync (own thread, alive-guarded main-
// queue progress, per-job cancel, tmp-then-rename). Returns "" on
// failure/cancel, leaving no partial file. Audio is best-effort: a setup
// failure logs and continues video-only rather than failing the export.
std::string ExportCompositionSync(const std::string& descriptorJson,
                                  const ExportSettings& settings,
                                  const std::string& outPath,
                                  std::shared_ptr<std::atomic<bool>> cancel,
                                  std::shared_ptr<std::atomic<bool>> alive,
                                  std::function<void(double)> onProgress,
                                  std::string& errorOut) {
    @autoreleasepool {
        ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/false);
        comp.liveExportMode = true;   // no realtime budget: wait for every live frame
        if (!comp.ok) {
            errorOut = "Could not prepare the export: " + comp.error;
            fprintf(stderr, "[video] export: %s\n", comp.error.c_str());
            return "";
        }
        BuiltComposition built = BuildComposition(comp);
        AVMutableComposition* mix = built.composition;
        AVMutableVideoComposition* vc = built.videoComposition;
        NSArray<AVAssetTrack*>* vTracks = [mix tracksWithMediaType:AVMediaTypeVideo];
        if (vTracks.count == 0 || !vc) {
            // The same taxonomy as the Windows engine (#449 leg 3): no video
            // left because a source file is gone is a source error.
            errorOut = comp.droppedMissingSource
                ? "The export could not read its source video. A source file is missing or unreadable."
                : "Nothing to export: the composition has no video. A source file may be missing or unreadable.";
            fprintf(stderr, "[video] export: composition has no video to write\n");
            return "";
        }

        NSError* err = nil;
        AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:mix error:&err];
        if (!reader) {
            errorOut = "The video decoder could not be set up.";
            fprintf(stderr, "[video] export: reader init failed: %s\n",
                    err.localizedDescription.UTF8String ?: "unknown");
            return "";
        }

        // Composed video: frames come out already composited (multi-track
        // top-wins, aspect-fit, speed) at the descriptor raster.
        AVAssetReaderVideoCompositionOutput* vOut =
            [AVAssetReaderVideoCompositionOutput assetReaderVideoCompositionOutputWithVideoTracks:vTracks
                videoSettings:@{(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)}];
        vOut.videoComposition = vc;
        vOut.alwaysCopiesSampleData = NO;
        if (![reader canAddOutput:vOut]) {
            errorOut = "The video decoder could not be set up.";
            fprintf(stderr, "[video] export: reader cannot add video-composition output\n");
            return "";
        }
        [reader addOutput:vOut];

        // Image formats (#449 leg 2): same composed frames, written as a PNG
        // sequence or an animated GIF instead of encoding video. Silent by
        // definition, so audio setup is skipped entirely.
        if (settings.format != 0) {
            return ExportImageFramesSync(reader, vOut, settings,
                                         comp.fps > 0 ? comp.fps : 30,
                                         CMTimeGetSeconds(mix.duration),
                                         outPath, cancel, alive, onProgress, errorOut);
        }

        // Audio mix output when the composition carries audio (best-effort).
        NSArray<AVAssetTrack*>* aTracks = [mix tracksWithMediaType:AVMediaTypeAudio];
        AVAssetReaderAudioMixOutput* aOut = nil;
        if (aTracks.count > 0) {
            aOut = [AVAssetReaderAudioMixOutput assetReaderAudioMixOutputWithAudioTracks:aTracks
                                                                          audioSettings:PcmForStereoWriter(aTracks)];
            aOut.alwaysCopiesSampleData = NO;
            // Same AVAudioMix as playback (per-clip volume/mute) => export == preview.
            if (built.audioMix) aOut.audioMix = built.audioMix;
            if ([reader canAddOutput:aOut]) [reader addOutput:aOut];
            else { fprintf(stderr, "[video] export: audio skipped: reader cannot add audio-mix output\n"); aOut = nil; }
        }

        std::string tmpPath = outPath + ".tmp";
        NSURL* tmpURL = [NSURL fileURLWithPath:@(tmpPath.c_str())];
        NSFileManager* fm = [NSFileManager defaultManager];
        // AVAssetWriter won't create missing parent directories; ensure they
        // exist so a caller-supplied path in a fresh folder still writes.
        [fm createDirectoryAtPath:[@(outPath.c_str()) stringByDeletingLastPathComponent]
      withIntermediateDirectories:YES attributes:nil error:nil];
        [fm removeItemAtURL:tmpURL error:nil];
        AVFileType fileType = settings.isMov ? AVFileTypeQuickTimeMovie : AVFileTypeMPEG4;
        AVAssetWriter* writer = [AVAssetWriter assetWriterWithURL:tmpURL fileType:fileType error:&err];
        if (!writer) {
            errorOut = "The output file could not be created. Check the destination folder and permissions.";
            fprintf(stderr, "[video] export: writer init failed: %s\n",
                    err.localizedDescription.UTF8String ?: "unknown");
            return "";
        }

        const int outW = comp.width;
        const int outH = comp.height;
        const double fps = comp.fps > 0 ? comp.fps : 30;
        // Explicit bitrate (#449) overrides the quality ladder; same floor.
        long long bitrate = settings.bitrateKbps > 0
            ? settings.bitrateKbps * 1000
            : (long long)llround((double)outW * (double)outH * fps * settings.bpp);
        if (bitrate < 100000) bitrate = 100000;  // floor so tiny rasters stay watchable
        NSDictionary* vSettings = @{
            AVVideoCodecKey: settings.hevcAlpha ? AVVideoCodecTypeHEVCWithAlpha
                           : settings.hevc     ? AVVideoCodecTypeHEVC
                                               : AVVideoCodecTypeH264,
            AVVideoWidthKey: @(outW),
            AVVideoHeightKey: @(outH),
            AVVideoCompressionPropertiesKey: @{ AVVideoAverageBitRateKey: @(bitrate) },
        };
        AVAssetWriterInput* vIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo
                                                                    outputSettings:vSettings];
        vIn.expectsMediaDataInRealTime = NO;
        if (![writer canAddInput:vIn]) {
            errorOut = settings.hevcAlpha ? "The HEVC (Alpha) encoder is not available on this system."
                     : settings.hevc      ? "The HEVC encoder is not available on this system."
                                          : "The H.264 encoder is not available on this system.";
            fprintf(stderr, "[video] export: writer cannot add video input (codec unsupported?)\n");
            return "";
        }
        [writer addInput:vIn];

        // 48 kHz stereo AAC at 320 kbps (#991: a music video's mix was
        // resampled to 44.1 kHz and squeezed to 192 kbps). YouTube asks for
        // 384, but Apple's AAC encoder lists 320 as its top rate at 48 kHz
        // stereo, and asked for more the writer accepts the settings and then
        // fails the export ("Cannot Encode Media"). Windows mirrors the rate;
        // its encoder stops at 192 kbps.
        AVAssetWriterInput* aIn = nil;
        if (aOut) {
            aIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio
                outputSettings:@{
                    AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                    AVNumberOfChannelsKey: @2,
                    AVSampleRateKey: @48000,
                    AVEncoderBitRateKey: @320000,
                }];
            aIn.expectsMediaDataInRealTime = NO;
            if ([writer canAddInput:aIn]) [writer addInput:aIn];
            else { fprintf(stderr, "[video] export: audio skipped: writer cannot add audio input\n"); aIn = nil; }
        }

        if (![reader startReading]) {
            errorOut = "The export could not start. A source file may be missing or unreadable.";
            fprintf(stderr, "[video] export: startReading failed: %s\n",
                    reader.error.localizedDescription.UTF8String ?: "unknown");
            return "";
        }
        if (![writer startWriting]) {
            errorOut = "The output file could not be written. The disk may be full or the destination read-only.";
            [reader cancelReading];
            fprintf(stderr, "[video] export: startWriting failed: %s\n",
                    writer.error.localizedDescription.UTF8String ?: "unknown");
            return "";
        }
        [writer startSessionAtSourceTime:kCMTimeZero];

        const double durationSec = CMTimeGetSeconds(mix.duration);
        double lastReported = -1;
        bool failed = false;
        bool cancelled = false;

        // Constant frame rate out, whatever comes in (#766 P2-2). The
        // composition output emits a SOURCE's own frame times for a plain clip,
        // so a variable-rate source (a timelapse bake: one sample per held
        // state; phone footage) came out variable-rate. Output frame k at k/fps
        // shows the latest source frame starting at or before it (#687's
        // display rule), held across gaps, up to the composition's end. One
        // frame per loop turn, so audio interleaving is untouched.
        const int64_t totalFrames = std::max<int64_t>(1, (int64_t)llround(durationSec * fps));
        CVPixelBufferRef held = nullptr;          // retained: the frame showing
        CMSampleBufferRef pendingSrc = nullptr;   // retained: the next source frame
        bool srcDone = false;
        int64_t nextGrid = 0;

        // Interleaved A/V pull (the Phase 2 lesson: draining one output while the
        // other sits unread balloons the reader's internal buffering).
        bool vDone = false;
        bool aDone = !(aIn && aOut);
        while (!vDone || !aDone) {
            if (cancel->load()) { cancelled = true; break; }
            bool pulled = false;

            if (!vDone && [vIn isReadyForMoreMediaData]) {
                if (!pendingSrc && !srcDone) {
                    pendingSrc = [vOut copyNextSampleBuffer];
                    if (!pendingSrc) srcDone = true;
                }
                const CMTime gridAt = GridFrameTime(nextGrid, fps);
                const double showAt = CMTimeGetSeconds(gridAt) + 1e-4;
                if (pendingSrc && (!held || CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(pendingSrc)) <= showAt)) {
                    // The next source frame has started: it is the one showing.
                    if (CVImageBufferRef pb = CMSampleBufferGetImageBuffer(pendingSrc)) {
                        if (held) CVBufferRelease(held);
                        held = (CVPixelBufferRef)CVBufferRetain(pb);
                    }
                    CFRelease(pendingSrc);
                    pendingSrc = nullptr;
                    pulled = true;
                } else if (held && nextGrid < totalFrames) {
                    const CMTime gridEnd = GridFrameTime(nextGrid + 1, fps);
                    if (!AppendPixelBufferAt(vIn, held, gridAt, CMTimeSubtract(gridEnd, gridAt))) { failed = true; break; }
                    nextGrid++;
                    pulled = true;
                    if (durationSec > 0) {
                        double frac = CMTimeGetSeconds(gridAt) / durationSec;
                        if (frac < 0) frac = 0;
                        if (frac > 1) frac = 1;
                        if (frac - lastReported >= 0.01) {   // throttle to >= 1% deltas
                            lastReported = frac;
                            dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(frac); });
                        }
                    }
                } else {
                    // The grid is full (any source frame past the end is
                    // dropped), or the source had no frames at all.
                    vDone = true;
                    [vIn markAsFinished];
                }
            }

            if (!aDone && [aIn isReadyForMoreMediaData]) {
                CMSampleBufferRef sb = [aOut copyNextSampleBuffer];
                if (!sb) {
                    aDone = true;
                    [aIn markAsFinished];
                } else {
                    BOOL appended = [aIn appendSampleBuffer:sb];
                    CFRelease(sb);
                    if (!appended) { failed = true; break; }
                    pulled = true;
                }
            }

            if (!pulled) usleep(2000);  // both inputs backed up: yield briefly
        }
        if (!vDone) [vIn markAsFinished];
        if (aIn && !aDone) [aIn markAsFinished];

        if (held) CVBufferRelease(held);
        if (pendingSrc) CFRelease(pendingSrc);
        if (reader.status == AVAssetReaderStatusFailed) failed = true;

        if (cancelled || failed) {
            if (failed && !cancelled && errorOut.empty())
                errorOut = "Encoding failed partway. The disk may be full or a source became unreadable.";
            [writer cancelWriting];
            [reader cancelReading];
            [fm removeItemAtURL:tmpURL error:nil];
            if (failed && !cancelled) {
                fprintf(stderr, "[video] export: encode failed: %s\n",
                        writer.error.localizedDescription.UTF8String
                            ?: reader.error.localizedDescription.UTF8String ?: "unknown");
            }
            return "";
        }

        dispatch_semaphore_t sema = dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(sema); }];
        dispatch_semaphore_wait(sema, DISPATCH_TIME_FOREVER);
        if (writer.status != AVAssetWriterStatusCompleted) {
            errorOut = "Finalizing the file failed. The disk may be full.";
            [fm removeItemAtURL:tmpURL error:nil];
            fprintf(stderr, "[video] export: finalize failed: %s\n",
                    writer.error.localizedDescription.UTF8String ?: "unknown");
            return "";
        }

        // Atomic publish (tmp → out) so a crash mid-encode never leaves a
        // valid-looking partial export; one replace, never a delete first, so
        // a destination it cannot replace keeps the render beside it (#872).
        const std::string published = PublishExport(tmpPath, outPath);
        if (published.empty()) {
            errorOut = "The file could not be saved to the destination.";
            return "";
        }
        dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onProgress(1.0); });
        return published;
    }
}

}  // namespace

namespace avf {

void ShareLiveDegradeState(AVVideoComposition* vc) {
    MagerieLiveDegradeState* st = [[MagerieLiveDegradeState alloc] init];
    for (id inst in vc.instructions) {
        if ([inst isKindOfClass:[MagerieVideoCompositionInstruction class]]) {
            ((MagerieVideoCompositionInstruction*)inst).liveState = st;
        }
    }
}

void AttachLiveRetrySignal(AVVideoComposition* vc) {
    if (!vc) return;
    MagerieLiveRetrySignal* sig = [[MagerieLiveRetrySignal alloc] init];
    for (id inst in vc.instructions) {
        if ([inst isKindOfClass:[MagerieVideoCompositionInstruction class]]) {
            MagerieVideoCompositionInstruction* mi = (MagerieVideoCompositionInstruction*)inst;
            if (mi.liveNoBudget) return;   // export never degrades, so never retries
            mi.liveRetry = sig;
        }
    }
}

static MagerieLiveRetrySignal* LiveRetrySignalOf(AVVideoComposition* vc) {
    for (id inst in vc.instructions) {
        if ([inst isKindOfClass:[MagerieVideoCompositionInstruction class]]) {
            if (MagerieLiveRetrySignal* sig = ((MagerieVideoCompositionInstruction*)inst).liveRetry) return sig;
        }
    }
    return nil;
}

uint64_t LiveMissGen(AVVideoComposition* vc) {
    MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil;
    return sig ? [sig missGen] : 0;
}

void RequestLiveRetryClear(AVVideoComposition* vc) {
    ClearLiveCooldowns(vc);   // the shared state (AttachLiveRetrySignal's caller shares one)
}

void InvalidateLiveRequests(AVVideoComposition* vc) {
    if (MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil) [sig invalidate];
}

void SetLivePausedBudget(AVVideoComposition* vc, bool on) {
    if (MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil) [sig setPausedBudget:on];
}

std::vector<std::string> LiveMissedRefs(AVVideoComposition* vc) {
    MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil;
    return sig ? [sig missedRefs] : std::vector<std::string>{};
}

LiveRetryClock::Step StepPausedLiveRetry(LiveRetryClock& clock, AVVideoComposition* vc,
                                         bool paused, double now, const void* owner) {
    const LiveRetryClock::Step step = clock.Next(LiveMissGen(vc), paused, now);
    if (step == LiveRetryClock::Step::Retry) {
        if (MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil) [sig bumpEpoch];
        SetLivePausedBudget(vc, true);
        RequestLiveRetryClear(vc);
    } else if (step == LiveRetryClock::Step::GiveUp) {
        SetLivePausedBudget(vc, false);
        LiveFailedRefs::Get().Set(owner, LiveMissedRefs(vc));
    }
    return step;
}

void ResetPausedLiveRetry(LiveRetryClock& clock, AVVideoComposition* vc, const void* owner) {
    clock.Reset();
    if (MagerieLiveRetrySignal* sig = vc ? LiveRetrySignalOf(vc) : nil) [sig bumpEpoch];
    SetLivePausedBudget(vc, false);
    LiveFailedRefs::Get().Clear(owner);
}

void ClearLiveCooldowns(AVVideoComposition* vc) {
    for (id inst in vc.instructions) {
        if (![inst isKindOfClass:[MagerieVideoCompositionInstruction class]]) continue;
        if (MagerieLiveDegradeState* st = ((MagerieVideoCompositionInstruction*)inst).liveState) {
            @synchronized(st) { [st.cooldownUntil removeAllObjects]; }
            return;   // one state for all of them
        }
    }
}

// Create (or re-create on raster-size change) the session's output
// texture and register it. The registry owns one CFRetain (released via
// ReleaseTexture → renderer CFRelease); our ARC strong ref is separate.
void EnsureSessionTexture(const VideoGpu& gpu, SessionTexture& t, int w, int h) {
    if (t.texture && t.w == w && t.h == h) return;
    if (!gpu.device || w <= 0 || h <= 0) return;
    if (!t.id.empty()) {
        gpu.textures->ReleaseTexture(t.id);
        t.id.clear();
        t.texture = nil;
    }
    id<MTLDevice> device = (__bridge id<MTLDevice>)gpu.device;
    MTLTextureDescriptor* desc = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                     width:(NSUInteger)w
                                    height:(NSUInteger)h
                                 mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    // Shared storage keeps the CPU replaceRegion fallback viable; on
    // Apple Silicon unified memory this costs nothing for the blit path.
    desc.storageMode = MTLStorageModeShared;
    id<MTLTexture> tex = [device newTextureWithDescriptor:desc];
    if (!tex) return;
    t.texture = tex;
    t.w = w;
    t.h = h;
    t.id = gpu.textures->RegisterTexture((__bridge_retained void*)tex, w, h);
}

// Unregister and drop the session's texture (the registry releases its +1).
void ReleaseSessionTexture(const VideoGpu& gpu, SessionTexture& t) {
    t.texture = nil;
    if (!t.id.empty()) {
        gpu.textures->ReleaseTexture(t.id);
        t.id.clear();
    }
}

// Newest decoded frame → session texture. GPU blit through the
// CVMetalTextureCache when possible; CPU replaceRegion fallback keeps
// playback alive if the buffer ever arrives Metal-incompatible.
bool UploadPixelBuffer(const VideoGpu& gpu, CVPixelBufferRef pb, SessionTexture& t) {
    const int w = (int)CVPixelBufferGetWidth(pb);
    const int h = (int)CVPixelBufferGetHeight(pb);
    EnsureSessionTexture(gpu, t, w, h);
    if (!t.texture) return false;

    if (gpu.texCache && gpu.commandQueue) {
        CVMetalTextureRef cvTex = nullptr;
        CVReturn rc = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault, gpu.texCache, pb, nullptr,
            MTLPixelFormatBGRA8Unorm, (size_t)w, (size_t)h, 0, &cvTex);
        if (rc == kCVReturnSuccess && cvTex) {
            id<MTLTexture> src = CVMetalTextureGetTexture(cvTex);
            if (src) {
                // Renderer's queue: the blit serializes ahead of this
                // frame's render encoding — no cross-queue hazard.
                id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)gpu.commandQueue;
                id<MTLCommandBuffer> cb = [queue commandBuffer];
                id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
                [blit copyFromTexture:src
                          sourceSlice:0
                          sourceLevel:0
                         sourceOrigin:MTLOriginMake(0, 0, 0)
                           sourceSize:MTLSizeMake((NSUInteger)w, (NSUInteger)h, 1)
                            toTexture:t.texture
                     destinationSlice:0
                     destinationLevel:0
                    destinationOrigin:MTLOriginMake(0, 0, 0)];
                [blit endEncoding];
                // Hold the source until the GPU has read it (#723). The
                // CVMetalTexture and its pixel buffer must outlive the
                // command buffer that samples them: released at commit,
                // the cache (flushed right after this in Tick) or the
                // decoder's pool can recycle the IOSurface, and a blit
                // that runs late copies whatever frame is in it by then,
                // while clockLandedFrame already names the right one.
                // Apple's contract for CVMetalTextureCache, not proven to
                // be #723's cause. The handler runs exactly once per
                // committed buffer, so each ref is released once.
                CVPixelBufferRetain(pb);
                [cb addCompletedHandler:^(id<MTLCommandBuffer>) {
                    CFRelease(cvTex);
                    CVPixelBufferRelease(pb);
                }];
                [cb commit];
                return true;
            }
            CFRelease(cvTex);
        }
    }

    // CPU fallback: memcpy the mapped IOSurface into shared storage.
    if (CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return false;
    }
    const uint8_t* base = (const uint8_t*)CVPixelBufferGetBaseAddress(pb);
    const size_t stride = CVPixelBufferGetBytesPerRow(pb);
    if (base) {
        [t.texture replaceRegion:MTLRegionMake2D(0, 0, (NSUInteger)w, (NSUInteger)h)
                     mipmapLevel:0
                       withBytes:base
                     bytesPerRow:stride];
    }
    CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
    return base != nullptr;
}

}  // namespace avf

// A failed audio read (#901): logs the step, answers nullopt, never cached.
static IVideoEngine::AudioRead AudioReadFailed(const char* read, const char* step,
                                               const std::string& path, NSError* err) {
    fprintf(stderr, "[video] %s: %s failed for %s: %s\n", read, step, path.c_str(),
            err.localizedDescription.UTF8String ?: "no detail");
    return std::nullopt;
}

// An asset that lists no audio track: no audio when it is readable, a failure
// when it is not, since an unreadable file lists no tracks either.
static IVideoEngine::AudioRead NoAudioTrack(AVURLAsset* asset, const char* read, const std::string& path) {
    NSError* err = nil;
    [asset statusOfValueForKey:@"tracks" error:&err];
    if (!asset.readable) return AudioReadFailed(read, "open", path, err);
    return std::vector<float>{};
}

// Decode a file's audio into `maxBins` normalized peaks (mono max-abs per bin,
// 0..1), as an AudioRead. AVAssetReader PCM (Float32, mono downmix). Runs on a
// worker thread (no main-thread / JS interop here). (#415 A3)
static IVideoEngine::AudioRead DecodeAudioPeaks(const std::string& path, int maxBins) {
    if (maxBins <= 0) return std::vector<float>{};
    if (maxBins > 2048) maxBins = 2048;
    @autoreleasepool {
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) return AudioReadFailed("audio peaks", "file", path, nil);
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath]
                                                options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
        NSArray<AVAssetTrack*>* auds = [asset tracksWithMediaType:AVMediaTypeAudio];
        if (auds.count == 0) return NoAudioTrack(asset, "audio peaks", path);
        AVAssetTrack* track = auds[0];

        NSError* err = nil;
        AVAssetReader* reader = [[AVAssetReader alloc] initWithAsset:asset error:&err];
        if (!reader) return AudioReadFailed("audio peaks", "reader", path, err);
        AVAssetReaderTrackOutput* out = [[AVAssetReaderTrackOutput alloc] initWithTrack:track outputSettings:@{
            AVFormatIDKey: @(kAudioFormatLinearPCM),
            AVLinearPCMBitDepthKey: @32,
            AVLinearPCMIsFloatKey: @YES,
            AVLinearPCMIsBigEndianKey: @NO,
            AVLinearPCMIsNonInterleaved: @NO,
            AVNumberOfChannelsKey: @1,           // mono downmix
        }];
        if (![reader canAddOutput:out]) return AudioReadFailed("audio peaks", "output", path, nil);
        [reader addOutput:out];
        if (![reader startReading]) return AudioReadFailed("audio peaks", "startReading", path, reader.error);

        // Bin on the fly using an estimated total sample count (duration * rate).
        double durationSec = CMTimeGetSeconds(track.timeRange.duration);
        double sampleRate = 44100;
        NSArray* fmts = track.formatDescriptions;
        if (fmts.count > 0) {
            CMAudioFormatDescriptionRef fd = (__bridge CMAudioFormatDescriptionRef)fmts[0];
            const AudioStreamBasicDescription* asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fd);
            if (asbd && asbd->mSampleRate > 0) sampleRate = asbd->mSampleRate;
        }
        long long totalSamples = (long long)llround(durationSec * sampleRate);
        if (totalSamples <= 0) return std::vector<float>{};

        std::vector<float> peaks(maxBins, 0.0f);
        const double samplesPerBin = (double)totalSamples / (double)maxBins;
        long long sampleIdx = 0;
        CMSampleBufferRef sbuf;
        while ((sbuf = [out copyNextSampleBuffer])) {
            CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sbuf);
            size_t len = 0; char* dataPtr = nullptr;
            if (block && CMBlockBufferGetDataPointer(block, 0, nullptr, &len, &dataPtr) == kCMBlockBufferNoErr && dataPtr) {
                const float* samples = (const float*)dataPtr;
                size_t count = len / sizeof(float);
                for (size_t i = 0; i < count; i++) {
                    long long bin = (long long)((double)sampleIdx / samplesPerBin);
                    if (bin < 0) bin = 0;
                    if (bin >= maxBins) bin = maxBins - 1;
                    float a = std::fabs(samples[i]);
                    if (a > peaks[(size_t)bin]) peaks[(size_t)bin] = a;
                    sampleIdx++;
                }
            }
            CFRelease(sbuf);
        }
        if (reader.status == AVAssetReaderStatusFailed) return AudioReadFailed("audio peaks", "read", path, reader.error);
        for (float& p : peaks) { if (p > 1.0f) p = 1.0f; }
        return peaks;
    }
}

// Decode a WINDOW of a file's audio into `hz` samples per second over
// [startSec, startSec + durationSec): mode 0 = peak (max-abs per slice),
// mode 1 = RMS. Values in [0,1], as an AudioRead. Runs on a worker thread (no
// main-thread / JS interop here). The windowed, rated sibling of
// DecodeAudioPeaks above; deliberately a separate free function rather than a
// parameterization of it, because the peaks path is on the clip-pill hot path
// and its shape is pinned by the waveform tests. (docs/signal-design.md)
static IVideoEngine::AudioRead DecodeAudioEnvelope(const std::string& path, double startSec,
                                                   double durationSec, double hz, int mode) {
    if (hz <= 0 || durationSec <= 0) return std::vector<float>{};
    long long binCount = (long long)std::ceil(durationSec * hz);
    if (binCount <= 0) return std::vector<float>{};
    if (binCount > IVideoEngine::kMaxEnvelopeSamples) binCount = IVideoEngine::kMaxEnvelopeSamples;
    auto failed = [&path](const char* step, NSError* err) { return AudioReadFailed("audio envelope", step, path, err); };
    @autoreleasepool {
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) return failed("file", nil);
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath]
                                                options:@{AVURLAssetPreferPreciseDurationAndTimingKey: @YES}];
        NSArray<AVAssetTrack*>* auds = [asset tracksWithMediaType:AVMediaTypeAudio];
        if (auds.count == 0) return NoAudioTrack(asset, "audio envelope", path);
        AVAssetTrack* track = auds[0];

        NSError* err = nil;
        AVAssetReader* reader = [[AVAssetReader alloc] initWithAsset:asset error:&err];
        if (!reader) return failed("reader", err);
        AVAssetReaderTrackOutput* out = [[AVAssetReaderTrackOutput alloc] initWithTrack:track outputSettings:@{
            AVFormatIDKey: @(kAudioFormatLinearPCM),
            AVLinearPCMBitDepthKey: @32,
            AVLinearPCMIsFloatKey: @YES,
            AVLinearPCMIsBigEndianKey: @NO,
            AVLinearPCMIsNonInterleaved: @NO,
            AVNumberOfChannelsKey: @1,           // mono downmix
        }];
        if (![reader canAddOutput:out]) return failed("output", nil);
        [reader addOutput:out];
        // Read only the window. AVAssetReader.timeRange clips the read to the
        // range, so a 3-second envelope out of a 40-minute narration decodes
        // 3 seconds of PCM, not 40 minutes.
        reader.timeRange = CMTimeRangeMake(CMTimeMakeWithSeconds(startSec, 600),
                                           CMTimeMakeWithSeconds(durationSec, 600));
        if (![reader startReading]) return failed("startReading", reader.error);

        double sampleRate = 44100;
        NSArray* fmts = track.formatDescriptions;
        if (fmts.count > 0) {
            CMAudioFormatDescriptionRef fd = (__bridge CMAudioFormatDescriptionRef)fmts[0];
            const AudioStreamBasicDescription* asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fd);
            if (asbd && asbd->mSampleRate > 0) sampleRate = asbd->mSampleRate;
        }

        std::vector<float> acc((size_t)binCount, 0.0f);
        std::vector<double> sums((size_t)binCount, 0.0);
        std::vector<long long> counts((size_t)binCount, 0);
        const double samplesPerBin = sampleRate / hz;
        long long sampleIdx = 0;
        CMSampleBufferRef sbuf;
        while ((sbuf = [out copyNextSampleBuffer])) {
            CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sbuf);
            size_t len = 0; char* dataPtr = nullptr;
            if (block && CMBlockBufferGetDataPointer(block, 0, nullptr, &len, &dataPtr) == kCMBlockBufferNoErr && dataPtr) {
                const float* samples = (const float*)dataPtr;
                size_t count = len / sizeof(float);
                for (size_t i = 0; i < count; i++) {
                    long long bin = (long long)((double)sampleIdx / samplesPerBin);
                    sampleIdx++;
                    if (bin < 0 || bin >= binCount) continue;
                    const float v = samples[i];
                    if (mode == 1) { sums[(size_t)bin] += (double)v * (double)v; counts[(size_t)bin]++; }
                    else { float a = std::fabs(v); if (a > acc[(size_t)bin]) acc[(size_t)bin] = a; }
                }
            }
            CFRelease(sbuf);
        }
        if (reader.status == AVAssetReaderStatusFailed) return failed("read", reader.error);
        if (mode == 1) {
            for (size_t i = 0; i < acc.size(); i++) {
                acc[i] = counts[i] > 0 ? (float)std::sqrt(sums[i] / (double)counts[i]) : 0.0f;
            }
        }
        for (float& v : acc) { if (v > 1.0f) v = 1.0f; }
        return acc;
    }
}

class AppleVideoEngine : public IVideoEngine, public IVideoEngineTestHooks {
public:
    AppleVideoEngine(IRenderer* renderer, TextureRegistry* textures)
        : _textures(textures) {
        auto* metal = static_cast<MetalRenderer*>(renderer);
        _device = metal ? metal->GetDevice() : nullptr;
        _commandQueue = metal ? metal->GetCommandQueue() : nullptr;
        if (_device) {
            CVMetalTextureCacheCreate(kCFAllocatorDefault, nullptr,
                                      (__bridge id<MTLDevice>)_device, nullptr, &_texCache);
        }
        // Live frame service (#419 V3a): the compositor must share the app
        // device (textures cannot cross MTLDevice objects), and the service
        // statics need the registry + queue for main-thread frame wrapping.
        if (_device) [MagerieVideoCompositor adoptDevice:(__bridge id<MTLDevice>)_device];
        // Playback (#762). Built with no device too: CreateSession refuses
        // a session then, so every call below has an engine to go to.
        _owned = std::make_unique<OwnedPlayback>(Gpu());
        MagerieLiveAttach(_textures, _device, _commandQueue, _texCache);
    }

    std::vector<std::string> GetLiveDegradedRefs(double windowSec) override {
        std::vector<std::string> out = MagerieLiveMissedWithin(windowSec);
        // Paused retries that gave up stay degraded while the failure stands.
        LiveFailedRefs::Get().AppendTo(out);
        return out;
    }

    void SetLiveFrameProvider(
        std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> provider) override {
        MagerieLiveSetFrameProvider(std::move(provider));
    }

    // #456: the 2-input custom-transition twin; shares CompleteLiveFrame.
    void SetLiveTransitionProvider(
        std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> provider) override {
        MagerieLiveSetTransitionProvider(std::move(provider));
    }

    IVideoEngineTestHooks* TestHooks() override { return this; }

    bool PostLiveRequestForTests(const std::string& ref, int budgetMs, bool ownerAlive) override {
        CVPixelBufferRef pb = nullptr;
        NSDictionary* attrs = @{ (id)kCVPixelBufferIOSurfacePropertiesKey: @{},
                                 (id)kCVPixelBufferMetalCompatibilityKey: @YES };
        if (CVPixelBufferCreate(kCFAllocatorDefault, 8, 8, kCVPixelFormatType_32BGRA,
                                (__bridge CFDictionaryRef)attrs, &pb) != kCVReturnSuccess || !pb) return false;
        auto owner = std::make_shared<std::atomic<bool>>(ownerAlive);
        NSString* nsRef = @(ref.c_str());
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            void* tex = MagerieRequestLiveFrame(nsRef, pb, 0.0, budgetMs, nullptr, owner);
            if (tex) CFRelease((CFTypeRef)tex);
            CVPixelBufferRelease(pb);
        });
        return true;
    }
    uint64_t LiveRequestsDroppedForTests() const override { return LiveRequestsDroppedUnwanted(); }
    bool LowerDescriptorForTests(const std::string& json, bool useProxies, LoweredComposition& out) override {
        out = LowerParsedForTests(ParseDescriptor(json, useProxies));
        return true;
    }
    int LiveRequestsQueuedForTests(const std::string& ref) const override { return LiveRequestsQueued(ref); }

    // MAIN THREAD (JS binding). Single-owner: only this erases map entries.
    void CompleteLiveFrame(uint64_t requestId, const std::string& outputTextureId) override {
        MagerieLiveComplete(_textures, requestId, outputTextureId);
    }

    ~AppleVideoEngine() override {
        _owned.reset();   // its sessions release their textures while the registry lives
        // Live frame service teardown (#455, mirrors Windows'
        // LiveFrameShutdown): the sLive statics point at THIS engine's
        // registry and a JS closure - clear them so no compositor thread can
        // touch a destroyed TextureRegistry or dead JS context, drain pending
        // requests (release their transient source textures while _textures
        // is still alive, signal their semaphores so any waiting compositor
        // thread unblocks into the degrade path). The test harness never runs
        // this dtor (no App teardown), so keep it audit-simple.
        MagerieLiveDetach(_textures);
        // Detached proxy threads outlive us: flip the shared alive flag so their
        // main-queue completions no-op, and cancel them so they unwind promptly.
        _alive->store(false);
        {
            std::lock_guard<std::mutex> lock(_jobsMutex);
            for (auto& [id, job] : _jobs) job.cancel->store(true);
        }
        if (_texCache) {
            CFRelease(_texCache);
            _texCache = nullptr;
        }
    }

    bool IsAvailable() const override { return _device != nullptr; }

    void Probe(const std::string& path, TaskQueue& queue,
               std::function<void(VideoSourceInfo)> onDone) override {
        queue.Submit<VideoSourceInfo>(
            [path]() { return ProbeSync(path); },
            [onDone = std::move(onDone)](VideoSourceInfo info) {
                if (onDone) onDone(std::move(info));
            },
            nullptr, "video-probe");
    }

    void GenerateThumbnail(const std::string& path, double timeSec, int maxDim,
                           TaskQueue& queue,
                           std::function<void(const std::string&, int, int)> onDone) override {
        TextureRegistry* textures = _textures;
        queue.Submit<DecodedImage>(
            [path, timeSec, maxDim]() { return ThumbnailSync(path, timeSec, maxDim); },
            [textures, onDone = std::move(onDone)](DecodedImage img) {
                if (!onDone) return;
                if (!img.valid()) {
                    onDone("", 0, 0);
                    return;
                }
                // Main thread: upload + register (caller owns the one ref).
                std::string id = textures->CreateTextureFromRGBABytes(
                    img.pixels.data(), img.width, img.height);
                onDone(id, img.width, img.height);
            },
            nullptr, "video-thumbnail");
    }

    // Sequential frame reader (baking, #440): AppleVideoFrameReader.mm
    std::string CreateFrameReader(const std::string& path, int maxDim) override {
        auto fr = avf::OpenFrameReader(path, maxDim);
        if (!fr) return "";
        std::string id = "framereader-" + std::to_string(_nextFrameReaderId++);
        _frameReaders[id] = fr;
        return id;
    }

    void ReadFrameUpTo(const std::string& readerId, double timeSec, TaskQueue& queue,
                       std::function<void(const std::string&, int, int)> onDone) override {
        auto it = _frameReaders.find(readerId);
        if (it == _frameReaders.end()) { if (onDone) onDone("", 0, 0); return; }
        avf::ReadFrameUpTo(it->second, timeSec, queue, _textures, std::move(onDone));
    }

    void CloseFrameReader(const std::string& readerId) override {
        auto it = _frameReaders.find(readerId);
        if (it == _frameReaders.end()) return;
        avf::CloseFrameReader(*it->second);
        _frameReaders.erase(it);
    }

    std::string FrameReaderFailure(const std::string& readerId) const override {
        auto it = _frameReaders.find(readerId);
        return it == _frameReaders.end() ? std::string() : avf::FrameReaderFailure(*it->second);
    }

    void GenerateFilmstrip(const std::string& path, int count, int tileHeight,
                           TaskQueue& queue,
                           std::function<void(const std::string&, int, int, int, int)> onDone) override {
        // A filmstrip is `count` poster decodes in one job, so like
        // GetAudioPeaks it must NOT ride the shared TaskQueue (which carries
        // latency-sensitive probes / posters / GPU image loads / autosave right
        // after a drop). Decode on a DEFAULT-QoS global queue via a free
        // function that never touches `self`; upload + register on the
        // alive-guarded main thread (TextureRegistry is main-thread). Not
        // utility: with every core busy at default QoS a utility decode starves
        // (#1041: a filmstrip 717 ms and more beside a 171 ms thumbnail), the
        // Windows engine's #681 at normal priority.
        (void)queue;
        auto alive = _alive;
        TextureRegistry* textures = _textures;
        std::string p = path;
        auto cb = std::make_shared<std::function<void(const std::string&, int, int, int, int)>>(std::move(onDone));
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
            // shared_ptr so the main-queue block shares (not copies) the pixels.
            auto result = std::make_shared<FilmstripImage>(FilmstripSync(p, count, tileHeight));
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!alive->load()) return;   // engine torn down: skip upload + callback
                if (!(*cb)) return;
                if (!result->strip.valid()) {
                    (*cb)("", 0, 0, 0, 0);
                    return;
                }
                std::string id = textures->CreateTextureFromRGBABytes(
                    result->strip.pixels.data(), result->strip.width, result->strip.height);
                (*cb)(id, result->strip.width, result->strip.height,
                      result->tileWidth, result->tileCount);
            });
        });
    }

    void GetAudioPeaks(const std::string& path, int maxBins, TaskQueue& queue,
                       std::function<void(AudioRead)> onDone) override {
        (void)queue;   // see ReadAudioCached
        ReadAudioCached(PeaksCacheKey(path, maxBins), [path, maxBins] { return DecodeAudioPeaks(path, maxBins); },
                        std::move(onDone));
    }

    void GetAudioEnvelope(const std::string& path, double startSec, double durationSec,
                          double hz, int mode, TaskQueue& queue,
                          std::function<void(AudioRead)> onDone) override {
        (void)queue;   // see ReadAudioCached
        ReadAudioCached(EnvelopeCacheKey(path, startSec, durationSec, hz, mode),
                        [path, startSec, durationSec, hz, mode] { return DecodeAudioEnvelope(path, startSec, durationSec, hz, mode); },
                        std::move(onDone));
    }

    // Both audio reads. #419 V1d: a full-file PCM decode scales with source
    // DURATION and can run for MINUTES on a long clip, so it must NOT ride the
    // shared TaskQueue, which also carries video thumbnails, probes, GPU image
    // loads and document autosave (a minutes-long decode there starved them and
    // made clip dragging lag). `decode` runs on a DEFAULT-QoS global queue
    // (utility starves under load, #1041, as GenerateFilmstrip) and never
    // touches `self`; the alive-guarded main thread caches an answer,
    // never a failure (#901), and delivers. A hit lands on the next main turn,
    // alive-guarded too (bindings run on the main thread, as does the dtor, so
    // the lock is safe).
    void ReadAudioCached(const std::string& key, std::function<AudioRead()> decode,
                         std::function<void(AudioRead)> onDone) {
        auto alive = _alive;
        const std::string k = key;   // a block would capture the reference
        {
            std::lock_guard<std::mutex> lock(_audioCacheMutex);
            auto it = _audioCache.find(k);
            if (it != _audioCache.end()) {
                std::vector<float> cached = it->second;
                dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load() && onDone) onDone(cached); });
                return;
            }
        }
        AppleVideoEngine* self = this;
        auto work = std::make_shared<std::function<AudioRead()>>(std::move(decode));
        auto cb = std::make_shared<std::function<void(AudioRead)>>(std::move(onDone));
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
            AudioRead read = (*work)();
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!alive->load()) return;   // engine torn down: skip cache + callback
                if (read) {
                    std::lock_guard<std::mutex> lock(self->_audioCacheMutex);
                    self->_audioCache[k] = *read;
                }
                if (*cb) (*cb)(read);
            });
        });
    }

    // Playback: every session is an owned one (AppleOwnedPlayback.h, #762).
    std::string CreateSession(const std::string& descriptorJson) override {
        @autoreleasepool {
            // No device, no session (IsAvailable): it could not show a frame.
            if (!IsAvailable()) return "";
            ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/true);
            if (!comp.ok) {
                fprintf(stderr, "[video] CreateSession: %s\n", comp.error.c_str());
                return "";
            }
            std::string id = "video-session-" + std::to_string(_nextSessionId++);
            return _owned->Create(id, comp) ? id : "";
        }
    }

    bool SetDescriptor(const std::string& sessionId, const std::string& descriptorJson) override {
        @autoreleasepool {
            ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/true);
            return comp.ok && _owned->SetDescriptor(sessionId, comp);
        }
    }

    void DestroySession(const std::string& sessionId) override { _owned->Destroy(sessionId); }
    void Play(const std::string& sessionId) override { _owned->Play(sessionId); }
    void Pause(const std::string& sessionId) override { _owned->Pause(sessionId); }
    void SetLooping(const std::string& sessionId, bool loop) override { _owned->SetLooping(sessionId, loop); }
    // The position is at `timeSec` before the clock runs (#419 V2j).
    void SeekAndPlay(const std::string& sessionId, double timeSec) override { _owned->SeekAndPlay(sessionId, timeSec); }
    void SetSessionVolume(const std::string& sessionId, float volume01) override { _owned->SetVolume(sessionId, volume01); }
    void Seek(const std::string& sessionId, double timeSec) override { _owned->Seek(sessionId, timeSec); }
    VideoSessionStatus GetStatus(const std::string& sessionId) override { return _owned->GetStatus(sessionId); }

    // System sleep pauses every playing session where it stands; wake leaves
    // it paused (IVideoEngine::OnSystemSleep).
    void OnSystemSleep() override { _owned->PauseAll(); }
    void RecomposeLive() override { _owned->RecomposeLive(); }

    bool AnyClockPending() override { return _owned->AnyClockPending(); }
    std::vector<ClockPendingSession> ClockPendingSessions() override { return _owned->ClockPendingSessions(); }
    void MixClockSound(double fromMs, int rate, int frames, float* outStereo) override {
        _owned->MixClockSound(fromMs, rate, frames, outStereo);
    }
    bool StallSessionOpenForTests(int ms) override {
        OwnedPlayback::StallSessionOpenForTests(ms);
        return true;
    }
    bool FailSessionReadsForTests(int n) override {
        OwnedPlayback::FailSessionReadsForTests(n);
        return true;
    }
    bool FailFrameReadsForTests(int afterFrames) override {
        avf::FailFrameReadsForTests(afterFrames);
        return true;
    }
    int LiveAudioFeedsForTests() const override { return OwnedPlayback::LiveAudioFeedsForTests(); }
    bool GetClockDiagForTests(const std::string& sessionId, ClockDiagForTests& out) override {
        return _owned->ClockDiagForTests(sessionId, out);
    }

    // See OwnedPlayback::WantsTick.
    bool WantsTick() const override { return _owned->WantsTick(); }

    bool Tick() override { return _owned->Tick(); }

    // Editing proxies
    void SetProxyCacheDir(const std::string& dir) override { _proxyCacheDir = dir; }

    std::string ProxyCacheDir() override {
        @autoreleasepool { return [ResolveProxyDir() UTF8String]; }
    }

    uint64_t CreateProxy(const std::string& sourcePath, int targetHeight,
                         std::function<void(double)> onProgress,
                         std::function<void(const std::string&)> onDone) override {
        @autoreleasepool {
            auto alive = _alive;
            const int height = proxycache::ClampHeight(targetHeight);
            const std::string dir = [ResolveProxyDir() UTF8String];
            auto cancel = std::make_shared<std::atomic<bool>>(false);
            uint64_t jobId;
            {
                std::lock_guard<std::mutex> lock(_jobsMutex);
                jobId = _nextJobId++;
                _jobs[jobId] = Job{cancel};
            }
            AppleVideoEngine* self = this;
            std::string source = sourcePath;
            std::thread([self, source, dir, height, cancel, alive, onProgress, onDone, jobId]() {
                // Filed under the source's key (#1086): the key reads the
                // source, so it is made here, off the main thread. An entry
                // already there is the proxy; no second transcode.
                const std::string key = proxycache::KeyForSource(source, height);
                std::string result = key.empty() ? "" : proxycache::Find(dir, key, source);
                if (!key.empty() && result.empty()) {
                    const std::string finalPath = proxycache::PathForKey(dir, key);
                    result = TranscodeProxySync(source, finalPath + ".tmp", finalPath, height, cancel, alive, onProgress);
                }
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;   // engine gone: skip map + callback
                    self->RemoveJob(jobId);
                    onDone(result);
                });
            }).detach();
            return jobId;
        }
    }

    void CancelProxy(uint64_t jobId) override { CancelJob(jobId); }

    // Composition export
    uint64_t ExportComposition(const std::string& descriptorJson,
                               const std::string& settingsJson,
                               const std::string& outPath,
                               std::function<void(double)> onProgress,
                               std::function<void(const std::string&, const std::string&)> onDone) override {
        @autoreleasepool {
            auto alive = _alive;
            if (outPath.empty()) {
                dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load()) onDone("", "No output path was chosen."); });
                return 0;
            }
            ExportSettings settings = ReadExportSettings(settingsJson);
            auto cancel = std::make_shared<std::atomic<bool>>(false);
            uint64_t jobId;
            {
                std::lock_guard<std::mutex> lock(_jobsMutex);
                jobId = _nextJobId++;
                _jobs[jobId] = Job{cancel};
            }
            AppleVideoEngine* self = this;
            std::string desc = descriptorJson;
            std::string out = outPath;
            std::thread([self, desc, settings, out, cancel, alive, onProgress, onDone, jobId]() {
                // errorOut carries the user-readable failure class (#449 leg 3);
                // "" on success AND on cancel (the JS side distinguishes cancel).
                auto errorOut = std::make_shared<std::string>();
                std::string result =
                    ExportCompositionSync(desc, settings, out, cancel, alive, onProgress, *errorOut);
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;   // engine gone: skip map + callback
                    self->RemoveJob(jobId);
                    onDone(result, *errorOut);
                });
            }).detach();
            return jobId;
        }
    }

    void CancelExport(uint64_t jobId) override { CancelJob(jobId); }

    // Frame-by-frame export (Phase V2, #419)
    // Stateful, JS-driven H.264 writer via AVAssetWriterInputPixelBufferAdaptor.
    // Opaque frames (alpha deferred to the Windows spike). Create -> Append N GPU
    // frames (each read back from a registered textureId) -> Finish. All three are
    // called on the JS (main) thread; the map is main-thread-only.

    std::string CreateFrameExport(const std::string& outPath, int w, int h, double fps) override {
        @autoreleasepool {
            if (outPath.empty() || w <= 0 || h <= 0 || fps <= 0) return "";
            w &= ~1; h &= ~1;   // H.264 requires even dimensions
            if (w <= 0 || h <= 0) return "";
            NSString* out = @(outPath.c_str());
            NSString* tmp = [out stringByAppendingString:@".part"];   // tmp + rename on finish
            [[NSFileManager defaultManager] removeItemAtPath:tmp error:nil];
            NSError* err = nil;
            AVAssetWriter* writer = [AVAssetWriter assetWriterWithURL:[NSURL fileURLWithPath:tmp]
                                                             fileType:AVFileTypeMPEG4 error:&err];
            if (!writer) return "";
            long long bitrate = llround((double)w * (double)h * fps * 0.20);   // 'high' bpp ladder step
            if (bitrate < 100000) bitrate = 100000;
            NSDictionary* vSettings = @{
                AVVideoCodecKey: AVVideoCodecTypeH264,
                AVVideoWidthKey: @(w),
                AVVideoHeightKey: @(h),
                AVVideoCompressionPropertiesKey: @{ AVVideoAverageBitRateKey: @(bitrate) },
            };
            AVAssetWriterInput* input =
                [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:vSettings];
            input.expectsMediaDataInRealTime = NO;
            NSDictionary* pbAttrs = @{
                (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
                (id)kCVPixelBufferWidthKey: @(w),
                (id)kCVPixelBufferHeightKey: @(h),
                (id)kCVPixelBufferMetalCompatibilityKey: @YES,
            };
            AVAssetWriterInputPixelBufferAdaptor* adaptor =
                [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input
                                                                             sourcePixelBufferAttributes:pbAttrs];
            if (![writer canAddInput:input]) return "";
            [writer addInput:input];
            // The export owns its buffer pool (#698). The adaptor's own pool
            // belongs to the writer and dies with it, so a borrowed pointer
            // trapped inside CVPixelBufferPoolCreatePixelBuffer once the encoder
            // had failed underneath an open export.
            NSMutableDictionary* poolBufAttrs = [pbAttrs mutableCopy];
            poolBufAttrs[(id)kCVPixelBufferIOSurfacePropertiesKey] = @{};
            CVPixelBufferPoolRef pool = nullptr;
            if (CVPixelBufferPoolCreate(nullptr, nullptr, (__bridge CFDictionaryRef)poolBufAttrs, &pool) != kCVReturnSuccess || !pool) return "";
            auto fx = std::make_unique<FrameExport>();
            fx->pool = pool;   // released by ~FrameExport on every path below
            if (![writer startWriting]) return "";
            [writer startSessionAtSourceTime:kCMTimeZero];

            fx->writer = writer; fx->input = input; fx->adaptor = adaptor;
            fx->w = w; fx->h = h; fx->fps = fps; fx->frameIndex = 0;
            fx->tmpPath = tmp; fx->outPath = out;
            std::string exportId = "fx-" + std::to_string(_nextFrameExportId++);
            _frameExports[exportId] = std::move(fx);
            return exportId;
        }
    }

    bool AppendFrameExport(const std::string& exportId, const std::string& textureId, int frames) override {
        @autoreleasepool {
            auto it = _frameExports.find(exportId);
            if (it == _frameExports.end() || !_textures) return false;
            FrameExport& fx = *it->second;
            if (!WriterAcceptsFrames(fx)) return false;   // dead writer: skip the readback (#698)
            // Read the source texture's native bytes (private-storage safe). Format
            // is per-texture (render targets BGRA8, compute outputs RGBA8), so read
            // the MTLPixelFormat and swizzle to BGRA only when needed.
            std::vector<uint8_t> bytes;
            int tw = 0, th = 0;
            if (!_textures->ReadTextureData(textureId, bytes, tw, th)) return false;
            // Size-tolerant (#419 V2t): the writer is even/>=48-clamped but a source
            // can be content-sized (a Text texture is often ODD), so crop the excess
            // row/col and zero-pad any deficit rather than rejecting the frame.
            bool sourceIsBGRA = false;
            if (void* rawTex = _textures->GetTexture(textureId)) {
                sourceIsBGRA = ((__bridge id<MTLTexture>)rawTex).pixelFormat == MTLPixelFormatBGRA8Unorm;
            }
            CVPixelBufferRef pb = NewExportBuffer(fx);
            if (!pb) return false;
            CVPixelBufferLockBaseAddress(pb, 0);
            uint8_t* dst = (uint8_t*)CVPixelBufferGetBaseAddress(pb);
            const size_t dstStride = CVPixelBufferGetBytesPerRow(pb);
            const uint8_t* src = bytes.data();
            const size_t srcStride = (size_t)tw * 4;
            const int copyW = fx.w < tw ? fx.w : tw;
            const int copyH = fx.h < th ? fx.h : th;
            for (int y = 0; y < fx.h; y++) {
                uint8_t* drow = dst + (size_t)y * dstStride;
                if (y >= copyH) { memset(drow, 0, (size_t)fx.w * 4); continue; }   // pad rows past source
                const uint8_t* srow = src + (size_t)y * srcStride;
                if (sourceIsBGRA) {
                    memcpy(drow, srow, (size_t)copyW * 4);
                } else {
                    for (int x = 0; x < copyW; x++) {
                        drow[x * 4 + 0] = srow[x * 4 + 2];   // B <- R
                        drow[x * 4 + 1] = srow[x * 4 + 1];   // G
                        drow[x * 4 + 2] = srow[x * 4 + 0];   // R <- B
                        drow[x * 4 + 3] = srow[x * 4 + 3];   // A
                    }
                }
                if (copyW < fx.w) memset(drow + (size_t)copyW * 4, 0, (size_t)(fx.w - copyW) * 4);   // pad cols past source
            }
            CVPixelBufferUnlockBaseAddress(pb, 0);
            return SubmitExportBuffer(fx, pb, frames);
        }
    }

    // Split-append (#419 V2q): ONE native readback plus two C++ pixel fills
    // straight into each writer's CVPixelBuffer, not a JS per-pixel
    // unpremultiply / matte (~320 ms a frame at 1024x1024 in QuickJS) with two
    // temp textures and two more readbacks. The math mirrors
    // js/src/video/alphaSplit.ts, which stays as the unit-tested reference.
    bool AppendFrameExportSplit(const std::string& colorExportId,
                                const std::string& matteExportId,
                                const std::string& sourceTextureId) override {
        @autoreleasepool {
            if (!_textures) return false;
            auto color = _frameExports.find(colorExportId), matte = _frameExports.find(matteExportId);
            if (color == _frameExports.end() || matte == _frameExports.end()) return false;
            if (!WriterAcceptsFrames(*color->second) || !WriterAcceptsFrames(*matte->second)) return false;   // #698
            std::vector<uint8_t> bytes;
            int tw = 0, th = 0;
            if (!_textures->ReadTextureData(sourceTextureId, bytes, tw, th)) return false;
            bool srcBGRA = false;
            if (void* rawTex = _textures->GetTexture(sourceTextureId)) {
                srcBGRA = ((__bridge id<MTLTexture>)rawTex).pixelFormat == MTLPixelFormatBGRA8Unorm;
            }
            bool okColor = EncodeSplitFrame(colorExportId, bytes.data(), tw, th, srcBGRA, /*matte=*/false);
            bool okMatte = EncodeSplitFrame(matteExportId, bytes.data(), tw, th, srcBGRA, /*matte=*/true);
            return okColor && okMatte;
        }
    }

    // Look up `exportId`, fill a fresh pool pixel buffer from premultiplied source
    // bytes (RGBA or BGRA per `srcBGRA`), and append it. matte=false -> straight
    // (un-premultiplied) opaque COLOR; matte=true -> alpha replicated to opaque
    // grayscale MATTE. Output is BGRA (the writer pool format); alpha is forced 255
    // (both streams are opaque H.264). Mirrors unpremultiplyColor / alphaToMatte in
    // alphaSplit.ts. Takes the exportId (not FrameExport&) because FrameExport is
    // declared later in this class - only member bodies see it, not signatures.
    bool EncodeSplitFrame(const std::string& exportId, const uint8_t* src, int srcW, int srcH, bool srcBGRA, bool matte) {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) return false;
        FrameExport& fx = *it->second;
        CVPixelBufferRef pb = NewExportBuffer(fx);
        if (!pb) return false;
        CVPixelBufferLockBaseAddress(pb, 0);
        uint8_t* dst = (uint8_t*)CVPixelBufferGetBaseAddress(pb);
        const size_t dstStride = CVPixelBufferGetBytesPerRow(pb);
        // Size-tolerant (#419 V2t): crop the excess + zero-pad any deficit so a
        // content-sized (odd) source still writes into the even/>=48 writer.
        const size_t srcStride = (size_t)srcW * 4;
        const int copyW = fx.w < srcW ? fx.w : srcW;
        const int copyH = fx.h < srcH ? fx.h : srcH;
        const int rIdx = srcBGRA ? 2 : 0;   // map source channels; alpha always at 3
        const int bIdx = srcBGRA ? 0 : 2;
        for (int y = 0; y < fx.h; y++) {
            uint8_t* drow = dst + (size_t)y * dstStride;
            if (y >= copyH) { memset(drow, 0, (size_t)fx.w * 4); continue; }   // pad rows past source
            const uint8_t* srow = src + (size_t)y * srcStride;
            for (int x = 0; x < copyW; x++) {
                const uint8_t* s = srow + (size_t)x * 4;
                uint8_t* d = drow + (size_t)x * 4;   // BGRA out
                const uint8_t a = s[3];
                if (matte) {
                    d[0] = d[1] = d[2] = a; d[3] = 255;
                } else {
                    int R = s[rIdx], G = s[1], B = s[bIdx];
                    if (a > 0) {
                        const float inv = 255.0f / (float)a;
                        R = (int)lroundf((float)R * inv); if (R > 255) R = 255;
                        G = (int)lroundf((float)G * inv); if (G > 255) G = 255;
                        B = (int)lroundf((float)B * inv); if (B > 255) B = 255;
                    } else { R = G = B = 0; }
                    d[0] = (uint8_t)B; d[1] = (uint8_t)G; d[2] = (uint8_t)R; d[3] = 255;
                }
            }
            if (copyW < fx.w) memset(drow + (size_t)copyW * 4, 0, (size_t)(fx.w - copyW) * 4);   // pad cols past source
        }
        CVPixelBufferUnlockBaseAddress(pb, 0);
        return SubmitExportBuffer(fx, pb, 1);
    }

    void FinishFrameExport(const std::string& exportId, std::function<void(const std::string&)> onDone) override {
        @autoreleasepool {
            auto it = _frameExports.find(exportId);
            if (it == _frameExports.end()) { if (onDone) onDone(""); return; }
            std::unique_ptr<FrameExport> fx = std::move(it->second);
            _frameExports.erase(it);
            auto alive = _alive;
            AVAssetWriter* writer = fx->writer;      // block retains these; fx may die first
            AVAssetWriterInput* input = fx->input;
            NSString* tmp = fx->tmpPath, *out = fx->outPath;
            bool wroteAny = fx->frameIndex > 0;
            if (!WriterAcceptsFrames(*fx)) {
                // A dead writer (#698): AVFoundation raises on markAsFinished /
                // finishWriting outside the Writing state. Fail the export
                // without touching it, still exactly once and asynchronously.
                [[NSFileManager defaultManager] removeItemAtPath:tmp error:nil];
                dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load() && onDone) onDone(""); });
                return;
            }
            // A held final state must last its run (#766 P2-2), but the muxer
            // gives the LAST sample the previous sample's length whatever its
            // own duration says (measured: a 60 s bake read as 58.7 s by
            // ffprobe). Close the run with two one-frame samples of its own
            // frame, so that inferred length is one frame and every reader
            // agrees; then end the session at the frame total.
            if (wroteAny && fx->lastBuffer) {
                CVPixelBufferRef last = fx->lastBuffer;
                fx->lastBuffer = nullptr;
                const int64_t end = fx->frameIndex;
                for (int64_t k = std::max(fx->lastStart + 1, end - 2); k < end; k++) {
                    SubmitExportBufferAt(*fx, (CVPixelBufferRef)CVBufferRetain(last), k, 1);
                }
                CVPixelBufferRelease(last);
            }
            if (wroteAny) [writer endSessionAtSourceTime:ExportFrameTime(*fx, fx->frameIndex)];
            [input markAsFinished];
            [writer finishWritingWithCompletionHandler:^{
                std::string result;
                NSFileManager* fm = [NSFileManager defaultManager];
                if (wroteAny && writer.status == AVAssetWriterStatusCompleted) {
                    result = PublishExport(std::string([tmp UTF8String]), std::string([out UTF8String]));
                } else {
                    [fm removeItemAtPath:tmp error:nil];
                }
                dispatch_async(dispatch_get_main_queue(), ^{ if (alive->load() && onDone) onDone(result); });
            }];
        }
    }

    void CancelFrameExport(const std::string& exportId) override {
        @autoreleasepool {
            auto it = _frameExports.find(exportId);
            if (it == _frameExports.end()) return;
            std::unique_ptr<FrameExport> fx = std::move(it->second);
            _frameExports.erase(it);
            [fx->writer cancelWriting];
            [[NSFileManager defaultManager] removeItemAtPath:fx->tmpPath error:nil];
        }
    }

    uint64_t FrameExportBytes(const std::string& exportId) const override {
        @autoreleasepool {
            auto it = _frameExports.find(exportId);
            if (it == _frameExports.end() || !it->second->tmpPath) return 0;
            NSDictionary* attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:it->second->tmpPath error:nil];
            return attrs ? static_cast<uint64_t>([attrs fileSize]) : 0;
        }
    }

    bool FailFrameExportForTests(const std::string& exportId) override {
        @autoreleasepool {
            auto it = _frameExports.find(exportId);
            if (it == _frameExports.end()) return false;
            // The writer leaves AVAssetWriterStatusWriting and AVFoundation tears
            // down what hangs off it, as on an encode failure; the entry stays.
            [it->second->writer cancelWriting];
            return true;
        }
    }

private:
    // Audio-read cache keys, content-addressed (path + size + mtime + the read's
    // own parameters, the proxy cache's invalidation shape) so a source
    // re-encoded in place re-decodes. An envelope folds in its window, rate and
    // mode, so a channel costs ONE decode however many frames consume it.
    std::string EnvelopeCacheKey(const std::string& path, double startSec, double durationSec,
                                 double hz, int mode) {
        return PeaksCacheKey(path, 0) + "|env|" + std::to_string(startSec) + "|" +
               std::to_string(durationSec) + "|" + std::to_string(hz) + "|" + std::to_string(mode);
    }

    std::string PeaksCacheKey(const std::string& path, int maxBins) {
        @autoreleasepool {
            NSString* nsPath = @(path.c_str());
            NSDictionary* attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:nsPath error:nil];
            long long size = attrs ? (long long)[attrs[NSFileSize] unsignedLongLongValue] : 0;
            NSDate* mtime = attrs[NSFileModificationDate];
            long long mtimeSec = mtime ? (long long)llround([mtime timeIntervalSince1970]) : 0;
            return path + "|" + std::to_string(size) + "|" + std::to_string(mtimeSec) + "|" + std::to_string(maxBins);
        }
    }

    // Shared by CancelProxy + CancelExport: flip a job's cancel atomic; the job
    // unwinds on its own thread and still fires onDone("").
    void CancelJob(uint64_t jobId) {
        std::shared_ptr<std::atomic<bool>> cancel;
        {
            std::lock_guard<std::mutex> lock(_jobsMutex);
            auto it = _jobs.find(jobId);
            if (it != _jobs.end()) cancel = it->second.cancel;
        }
        if (cancel) cancel->store(true);
    }

    // Resolve (and create) the proxy cache directory. Default lives in the
    // user Caches domain — proxies are regenerable, so Caches (not Application
    // Support) is correct; the OS may evict them and we simply rebuild.
    NSString* ResolveProxyDir() {
        NSString* dir;
        if (!_proxyCacheDir.empty()) {
            dir = @(_proxyCacheDir.c_str());
        } else {
            NSArray* dirs = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES);
            NSString* base = dirs.count > 0 ? dirs[0] : NSTemporaryDirectory();
            dir = [base stringByAppendingPathComponent:@"Magerie/VideoProxies"];
        }
        [[NSFileManager defaultManager] createDirectoryAtPath:dir
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:nil];
        return dir;
    }

    void RemoveJob(uint64_t jobId) {
        std::lock_guard<std::mutex> lock(_jobsMutex);
        _jobs.erase(jobId);
    }

    VideoGpu Gpu() const { return {_device, _commandQueue, _texCache, _textures}; }

    TextureRegistry* _textures = nullptr;
    void* _device = nullptr;        // id<MTLDevice>
    std::unique_ptr<OwnedPlayback> _owned;   // every playback session (#762)
    void* _commandQueue = nullptr;  // id<MTLCommandQueue> (renderer's)
    CVMetalTextureCacheRef _texCache = nullptr;

    // Open frame-by-frame writers (#419 V2), keyed by exportId. Main-thread only
    // (JS drives Create/Append/Finish); ARC retains the AV objects via the struct.
    struct FrameExport {
        AVAssetWriter* writer = nil;
        AVAssetWriterInput* input = nil;
        AVAssetWriterInputPixelBufferAdaptor* adaptor = nil;
        CVPixelBufferPoolRef pool = nullptr;   // owned: outlives any writer failure (#698)
        NSString* tmpPath = nil;
        NSString* outPath = nil;
        int w = 0, h = 0;
        double fps = 30.0;
        int64_t frameIndex = 0;
        // The last appended frame (retained) and its first index, while it
        // spans more than one frame: Finish closes that run (#766 P2-2).
        CVPixelBufferRef lastBuffer = nullptr;
        int64_t lastStart = 0;
        FrameExport() = default;
        FrameExport(const FrameExport&) = delete;
        FrameExport& operator=(const FrameExport&) = delete;
        ~FrameExport() {
            if (lastBuffer) CVPixelBufferRelease(lastBuffer);
            if (pool) CVPixelBufferPoolRelease(pool);
        }
    };
    std::unordered_map<std::string, std::unique_ptr<FrameExport>> _frameExports;
    uint64_t _nextFrameExportId = 1;

    // Only a writer in AVAssetWriterStatusWriting takes frames or a finish. An
    // encode failure moves it to Failed on AVFoundation's own queue, between any
    // two calls from JS (#698).
    static bool WriterAcceptsFrames(const FrameExport& fx) {
        return fx.writer && fx.writer.status == AVAssetWriterStatusWriting;
    }

    // A fresh buffer from the export's own pool, or nullptr once the writer is dead.
    static CVPixelBufferRef NewExportBuffer(FrameExport& fx) {
        if (!WriterAcceptsFrames(fx) || !fx.pool) return nullptr;
        CVPixelBufferRef pb = nullptr;
        if (CVPixelBufferPoolCreatePixelBuffer(nullptr, fx.pool, &pb) != kCVReturnSuccess) return nullptr;
        return pb;
    }

    static CMTime ExportFrameTime(const FrameExport& fx, int64_t frame) {
        return GridFrameTime(frame, fx.fps);
    }

    // Append a filled buffer as the next `frames` frames and release it: one
    // sample, and the next one starts `frames` periods later (variable frame
    // rate, #766 P2-2). Waits for the input to drain, but not on a writer that
    // died meanwhile: a failed writer never becomes ready, and the old wait
    // spun 10 s before appending anyway.
    static bool SubmitExportBuffer(FrameExport& fx, CVPixelBufferRef pb, int frames) {
        if (frames < 1) frames = 1;
        if (fx.lastBuffer) { CVPixelBufferRelease(fx.lastBuffer); fx.lastBuffer = nullptr; }
        if (frames > 1) { fx.lastBuffer = (CVPixelBufferRef)CVBufferRetain(pb); fx.lastStart = fx.frameIndex; }
        const int64_t start = fx.frameIndex;
        const bool ok = SubmitExportBufferAt(fx, pb, start, frames);
        if (ok) fx.frameIndex = start + frames;
        return ok;
    }

    // Append `pb` at frame `index` lasting `frames` frames, and release it.
    static bool SubmitExportBufferAt(FrameExport& fx, CVPixelBufferRef pb, int64_t index, int frames) {
        int spins = 0;
        while (!fx.input.readyForMoreMediaData && WriterAcceptsFrames(fx) && spins++ < 10000) {
            [NSThread sleepForTimeInterval:0.001];
        }
        bool ok = false;
        if (WriterAcceptsFrames(fx)) {
            const CMTime start = ExportFrameTime(fx, index);
            const CMTime end = ExportFrameTime(fx, index + frames);
            ok = AppendPixelBufferAt(fx.input, pb, start, CMTimeSubtract(end, start));
        }
        CVPixelBufferRelease(pb);
        return ok;
    }

    // Open sequential frame readers (#440), keyed by readerId. Main thread
    // only; the reader itself is AppleVideoFrameReader.mm.
    std::unordered_map<std::string, std::shared_ptr<avf::FrameReader>> _frameReaders;

    uint64_t _nextFrameReaderId = 1;
    uint64_t _nextSessionId = 1;

    // Background job state, shared by proxy transcodes AND exports (both are
    // detached worker threads with a cancel atomic). Detached threads capture
    // `_alive` so their main-queue completions no-op after this engine dies.
    struct Job { std::shared_ptr<std::atomic<bool>> cancel; };
    std::shared_ptr<std::atomic<bool>> _alive = std::make_shared<std::atomic<bool>>(true);
    std::string _proxyCacheDir;  // "" → Caches/Magerie/VideoProxies
    std::mutex _jobsMutex;      // guards _jobs (all access is on the main thread)
    std::unordered_map<uint64_t, Job> _jobs;
    uint64_t _nextJobId = 1;
    // Answered audio reads, peaks and envelopes (their keys never collide);
    // ReadAudioCached is the only user.
    std::mutex _audioCacheMutex;
    std::unordered_map<std::string, std::vector<float>> _audioCache;
};

std::unique_ptr<IVideoEngine> MakeAppleVideoEngine(IRenderer* renderer, TextureRegistry* textures) {
    return std::make_unique<AppleVideoEngine>(renderer, textures);
}

} // namespace magerie
