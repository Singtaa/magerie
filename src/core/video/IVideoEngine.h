#pragma once

#include "video/LoweredComposition.h"
#include "video/VideoTypes.h"
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class IRenderer;
class IVideoEngineTestHooks;
class TaskQueue;
class TextureRegistry;

// Never-compose audit switch (#646). With MAGERIE_646_NEVER_COMPOSE=1 a
// playback session never uploads a composed frame: `composeCount` stays put
// and every preview texture stays as the session opened it. Read once.
// The audit: run the video pixel suites with it on; every test that reads a
// preview frame must go red. One that stays green reads a frame never decoded
// (stale is black, so "this region is dark" passes for free). Worst on
// Windows, whose preview is two async stages (the decode thread composites,
// Tick uploads), so a seek moves the clock before the texture; Mac's seek is
// synchronous but not immune (#671). Run it when video pixel tests land.
//
//     MAGERIE_646_NEVER_COMPOSE=1 build/Magerie.app/Contents/MacOS/Magerie --test
inline bool NeverComposeForAudit() {
    static const bool enabled = [] {
        const char* e = std::getenv("MAGERIE_646_NEVER_COMPOSE");
        return e && *e == '1';
    }();
    return enabled;
}

// Live-serve preview budget (#671). A PREVIEW composite gives a live filter
// or transition graph 66 ms; a miss renders the lowered pair (the dissolve
// degrade) and parks a cooldown. EXPORT waits 5 s and never degrades (#455).
// 66 ms is real time, so a pixel test of a graph-served window measures the
// machine (a busy box stops asking and the test waits out its poll cap): a
// host raises the budget so the test waits on the graph, as the recorder
// clocks do (#674/#675/#676). Negative = the production budget. EXPORT is
// untouched.
inline std::atomic<int>& LivePreviewBudgetOverrideMs() {
    static std::atomic<int> value{-1};
    return value;
}
inline int LivePreviewBudgetMs() {
    const int override_ = LivePreviewBudgetOverrideMs().load(std::memory_order_relaxed);
    return override_ >= 0 ? override_ : 66;
}

// A PAUSED session re-asking a frame that missed the preview budget gives the
// filter this long instead (core/video/LiveRetryClock.h): 66 ms is a playback
// deadline and nothing waits on a paused frame, so a filter that always takes
// 100 ms lands on the retry. 1 s; a test lowers it to reach the give-up path
// quickly (magerie.video.setLivePausedBudgetMs). A negative value restores it.
inline std::atomic<int>& LivePausedBudgetOverrideMs() {
    static std::atomic<int> value{-1};
    return value;
}
inline int LivePausedBudgetMs() {
    const int override_ = LivePausedBudgetOverrideMs().load(std::memory_order_relaxed);
    return override_ >= 0 ? override_ : 1000;
}

// Playback clock override (take determinism, as the caret's #675 and the
// animation clocks). A session free-runs on real time (Mac: the
// synchronizer's sound clock; Windows: steady_clock or the audio DAC, #418),
// while a demo take renders on a virtual clock at the machine's pace, so a
// playing session runs ahead of the shot.
// With the override set, a session takes its position from this clock:
// anchored at play / seek / seek-and-play, advancing at rate 1, stopping or
// wrapping (loop) at the end, never reading the audio clock. Read on the main
// thread (Tick, GetStatus, the transport calls) and by the Windows decode
// thread through ComputeTime under the session clock lock. A mode flip
// re-anchors at the current position, so playback never jumps.
// Negative = off (production).
// Frames still decode asynchronously: a session reports clockPending until
// the frame for the current clock lands; a host waits on it before reading
// pixels.
inline std::atomic<double>& PlaybackClockOverrideMs() {
    static std::atomic<double> value{-1.0};
    return value;
}
inline bool PlaybackClockActive() {
    return PlaybackClockOverrideMs().load(std::memory_order_relaxed) >= 0.0;
}
// The override's current ms, 0 when it is off. Only meaningful for an anchor
// taken while it is on; a cleared override reads 0 until the engine re-anchors.
inline double PlaybackClockNowMs() {
    return std::max(0.0, PlaybackClockOverrideMs().load(std::memory_order_relaxed));
}

// Platform-agnostic video engine: probe/thumbnail source media and run
// playback sessions that decode composition descriptors into textures.
//
// The descriptor JSON contract is VideoCompositionDesc, defined in
// js/src/video/types.ts (sources by external path + guid; clips mapping
// timeline ranges to source ranges with per-clip speed; bottom-up tracks).
// This engine is the ONLY consumer of descriptors on the native side;
// executors in JS assemble them and never touch frames.
//
// Implementations: AVFoundation (platform/apple/shared/AppleVideoEngine.mm,
// the reference) and Media Foundation (platform/windows/WindowsVideoEngine.cpp).
// A method both implement is pure; a default body stays only where one
// engine relies on it, and says which.
//
// Threading: every method on the main thread; every callback (onDone,
// onProgress, the live-frame provider) lands there. The engine's decode,
// compositor and audio threads never call TextureRegistry or IRenderer.
// Ownership: thumbnail, filmstrip and frame-reader ids are the caller's (one
// reference each). A session's output texture is the engine's: JS borrows the
// id; DestroySession frees it.

// Per-capability availability (#411): each flag gates a distinct surface.
// "exportMedia" (not "export") avoids the reserved word.
struct VideoCapabilities {
    bool playback = false;    // create/seek/play sessions + downstream monitors
    bool proxy = false;       // extract editing proxies (Optimize badge)
    bool exportMedia = false; // encode a composition to a file
    bool filmstrip = false;   // GenerateFilmstrip (timeline clip-pill thumbnails)
};

class IVideoEngine {
public:
    virtual ~IVideoEngine() = default;

    // False when the engine cannot decode at all (Apple: no Metal device).
    // Surfaced as magerie.video.isAvailable() (== capabilities().playback);
    // video nodes render a graceful "unavailable" state instead of decoding.
    virtual bool IsAvailable() const = 0;

    // Per-capability gate (#411). Apple uses the default: every capability
    // tracks IsAvailable(). Windows overrides it (all true, #426).
    virtual VideoCapabilities Capabilities() const {
        return { IsAvailable(), IsAvailable(), IsAvailable(), IsAvailable() };
    }

    // Live frame service (#419 V3a spike)
    // JS registers ONE provider; the engine's compositor requests filtered
    // frames for clips carrying a `liveFilter` descriptor token. The provider
    // is invoked ON THE MAIN THREAD with (requestId, ref, sourceTextureId,
    // clipTimeSec); JS answers via CompleteLiveFrame(requestId, outputId)
    // ("" = failure -> the compositor degrades to the unfiltered frame).
    // The SOURCE texture id is engine-owned (released after completion);
    // the OUTPUT texture's underlying object is retained by the engine for
    // the frame, so JS may release its own reference right after completing.
    virtual void SetLiveFrameProvider(
        std::function<void(uint64_t requestId, const std::string& ref,
                           const std::string& sourceTextureId, double clipTimeSec,
                           int frameWidth, int frameHeight)> provider) = 0;
    virtual void CompleteLiveFrame(uint64_t requestId, const std::string& outputTextureId) = 0;
    // Custom transition graphs (#456 / #419 V3b): a junction whose
    // transitionOut is { type: "custom", graphRef } is lowered like the
    // dissolve (opaque tail + incoming fade-in), and per frame inside the
    // window the compositor requests a 2-input evaluation: BOTH sources
    // arrive fit-conformed to the frame raster (each side as its default
    // compositing would show it, full alpha), progress in [0,1] runs across
    // the window, durationSec lets JS derive a transition-local clock.
    // Answered via the same CompleteLiveFrame; "" / miss renders the lowered
    // pair, which IS the plain-dissolve fallback. Ownership contract matches
    // SetLiveFrameProvider (both source ids engine-owned; output retained by
    // the engine for the frame).
    virtual void SetLiveTransitionProvider(
        std::function<void(uint64_t requestId, const std::string& ref,
                           const std::string& srcOutgoingId, const std::string& srcIncomingId,
                           double progress, double durationSec,
                           int frameWidth, int frameHeight)> provider) = 0;
    // Refs whose most recent live-frame MISS is within windowSec (the
    // "catching up" indicator source). Served frames clear their ref.
    virtual std::vector<std::string> GetLiveDegradedRefs(double windowSec) = 0;

    // Probe container metadata. Work runs on a TaskQueue worker; onDone is
    // invoked on the main thread (safe for JS interop).
    virtual void Probe(const std::string& path, TaskQueue& queue,
                       std::function<void(VideoSourceInfo)> onDone) = 0;

    // Decode one frame at timeSec, downscale so the longest edge fits
    // maxDim, upload and register in the TextureRegistry. The callback
    // receives the new texture id (caller owns one reference; release via
    // TextureRegistry::ReleaseTexture) or "" on failure. Main-thread callback.
    virtual void GenerateThumbnail(const std::string& path, double timeSec, int maxDim,
                                   TaskQueue& queue,
                                   std::function<void(const std::string& textureId,
                                                      int width, int height)> onDone) = 0;

    // Decode `count` frames sampled uniformly across the source duration
    // (times[i] = duration * (i + 0.5) / count), each scaled to `tileHeight`
    // px tall, and compose them left-to-right into ONE horizontal strip
    // texture registered in the TextureRegistry. Timeline clip pills draw the
    // strip stretched to the clip's source window (the JS-side cache in
    // js/src/node-graph/video/videoFilmstrip.ts owns the single texture ref;
    // release via TextureRegistry::ReleaseTexture). onDone runs on the main
    // thread with the strip texture id + pixel size + per-tile geometry, or
    // "" on failure (JS then keeps the label-only clip pill).
    virtual void GenerateFilmstrip(const std::string& path, int count, int tileHeight,
                                   TaskQueue& queue,
                                   std::function<void(const std::string& textureId,
                                                      int width, int height,
                                                      int tileWidth, int tileCount)> onDone) = 0;

    // An audio read's answer, peaks and envelopes alike (#901):
    //   - the samples;
    //   - empty: the file has no audio track, or the window is empty;
    //   - std::nullopt: the decode failed (file missing or unreadable, reader
    //     error). Never cached, so asking again decodes again; the engine logs
    //     the failed step. Retrying is the caller's (js/src/video/audioReads.ts).
    // Answers are cached content-addressed by (path, size, mtime) plus the
    // read's own parameters.
    using AudioRead = std::optional<std::vector<float>>;

    // Decode the file's audio to a normalized peak envelope: `maxBins` floats in
    // [0,1] (mono max-abs per bin). Work runs on a worker; onDone on the main
    // thread (#415 A3).
    virtual void GetAudioPeaks(const std::string& path, int maxBins, TaskQueue& queue,
                               std::function<void(AudioRead)> onDone) = 0;

    // Hard cap on the samples one GetAudioEnvelope call returns. 65536 is
    // ~36 minutes at the 30 Hz default, so it never bites a real narration and
    // it bounds a pathological hz. Same value on both engines by construction.
    static constexpr int kMaxEnvelopeSamples = 1 << 16;

    // Decode a WINDOW of the file's audio into a uniformly sampled envelope:
    // `ceil(durationSec * hz)` floats in [0,1], one per 1/hz slice of
    // [startSec, startSec + durationSec). `mode` is 0 = peak (max-abs per
    // slice) and 1 = RMS.
    //
    // GetAudioPeaks with a window and a rate; the signal domain's only native
    // surface (docs/signal-design.md). The decode runs OFF the shared
    // TaskQueue (a full-file PCM decode runs for minutes on a long source and
    // starves thumbnails, probes and autosave, #419 V1d), onDone lands on the
    // main thread, and the result is cached content-addressed by (path, size,
    // mtime, window, hz, mode): a channel costs one decode however many frames
    // read it.
    virtual void GetAudioEnvelope(const std::string& path, double startSec, double durationSec,
                                  double hz, int mode, TaskQueue& queue,
                                  std::function<void(AudioRead)> onDone) = 0;

    // Sequential frame reader (baking, #440): stateful and forward-only, each
    // source frame decoded once (GenerateThumbnail re-decodes from the
    // preceding keyframe per call: hours for a 40 s bake). A failed
    // CreateFrameReader ("") sends the JS bake to the thumbnail path; Apple
    // returns "" for a rotated source, so it takes the rotation-correct path.

    // Open a reader for the source's first video track, downscaling so the longest
    // edge fits maxDim (0 = full res). Returns an opaque readerId ("" on failure /
    // unsupported / rotated source). timeSec passed to ReadFrameUpTo must not
    // decrease across calls on the same reader.
    virtual std::string CreateFrameReader(const std::string& path, int maxDim) = 0;
    // Advance to the frame SHOWING at timeSec (the last one starting at or
    // before it, #687's display rule, #766 P2-2; the last frame at EOF), so it
    // maps a variable source rate onto the bake's fps. Upload + register it in
    // the TextureRegistry and deliver the texture id (caller owns one ref) +
    // dims, or "" on failure/EOF-before-any-frame. Decode runs on a worker;
    // onDone on the main thread.
    virtual void ReadFrameUpTo(const std::string& readerId, double timeSec, TaskQueue& queue,
                               std::function<void(const std::string& textureId,
                                                  int width, int height)> onDone) = 0;
    // Close + free a reader.
    virtual void CloseFrameReader(const std::string& readerId) = 0;
    // Why the reader answers no frame for good, for the node to say (#1091:
    // its decoder stopped answering; #1494, Mac: the system failed it); ""
    // while it serves, or for no reader.
    virtual std::string FrameReaderFailure(const std::string& readerId) const { (void)readerId; return ""; }

    // Playback sessions
    // A session owns decoders + one output texture (registered in the
    // TextureRegistry) that it repaints from Tick(). Returns "" on parse
    // or setup failure.
    virtual std::string CreateSession(const std::string& descriptorJson) = 0;

    // Swap the session's composition (timeline edits during playback).
    // Keeps the output texture id stable when raster size is unchanged.
    virtual bool SetDescriptor(const std::string& sessionId,
                               const std::string& descriptorJson) = 0;

    virtual void DestroySession(const std::string& sessionId) = 0;

    virtual void Play(const std::string& sessionId) = 0;
    virtual void Pause(const std::string& sessionId) = 0;
    // Auto-loop a playback session (rewind + resume at end) (#419 V2i).
    virtual void SetLooping(const std::string& sessionId, bool loop) = 0;
    // Atomic seek-then-play (play issued from the seek completion): race-free
    // replay-from-end (#419 V2j).
    virtual void SeekAndPlay(const std::string& sessionId, double timeSec) = 0;
    // Seeks are coalesced latest-wins; safe to call every pointer-move
    // during a scrub.
    virtual void Seek(const std::string& sessionId, double timeSec) = 0;

    // Set a session's PLAYBACK output volume (0..1). Playback-only: descriptors
    // and export are untouched (#415 A3).
    virtual void SetSessionVolume(const std::string& sessionId, float volume01) = 0;

    virtual VideoSessionStatus GetStatus(const std::string& sessionId) = 0;

    // Playback clock override: true while ANY session's frame for the current
    // clock has not landed yet (VideoSessionStatus::clockPending, across every
    // live session). For a host that drives the clock without knowing which
    // sessions exist - the demo recorder settles on it before a capture.
    // False with the override off, and on engines with no sessions.
    virtual bool AnyClockPending() = 0;
    // Playback clock override: each session whose frame is pending (as
    // above), with whether its decode has produced no frame since it last
    // opened a reader (an open, a descriptor change, a Mac seek: an open
    // costs far more than a frame, #975: up to 1.6 s under load on Windows)
    // and a count of the frames its OWN decode has produced since it opened.
    // A host waiting on them gives an open its own budget and each session
    // its own still span: a session can decode its
    // way up to the clock one frame at a time (the Mac, after a clock jump),
    // and one session's decode must never keep another's stall waiting.
    // Empty with the override off.
    struct ClockPendingSession {
        std::string id;
        bool opening = false;
        uint64_t decoded = 0;
    };
    virtual std::vector<ClockPendingSession> ClockPendingSessions() = 0;
    // Playback clock override (Headless H3): adds into `outStereo` the sound
    // every playing session makes over `frames` stereo frames at `rate` from
    // clock time `fromMs`, as it would play it: its clips' volumes,
    // envelopes and fades, and its own volume. The override plays no sound of
    // its own, so a headless export pulls it here, step by step. Nothing on
    // an engine that cannot (the default: Windows has no headless export).
    virtual void MixClockSound(double fromMs, int rate, int frames, float* outStereo) {
        (void)fromMs;
        (void)rate;
        (void)frames;
        (void)outStereo;
    }

    // The system is about to sleep / has woken (the App forwards the OS's
    // own notifications). App policy, the same on every platform: sleep
    // pauses every playing session where it stands, and wake leaves it
    // paused; the output device is read afresh at the next play. Apple's
    // wake needs nothing (the default); Windows marks session outputs stale.
    virtual void OnSystemSleep() = 0;
    virtual void OnSystemWake() {}

    // A live filter's graph changed (#1060): every PAUSED session whose
    // composition has a live filter or a custom transition shows its frame
    // again, asking the provider afresh (the ref names nodes, not params, so
    // an edit leaves the descriptor as it was). Playing sessions ask every
    // frame anyway.
    virtual void RecomposeLive() {}

    // Main-thread frame pump, called once per App::Update. Each session
    // pulls its newest decoded frame into its output texture. Returns true
    // when any texture changed so the caller marks the frame render-dirty.
    virtual bool Tick() = 0;

    // Whether Tick has anything to pump this frame (a session playing,
    // opening, seeking or retrying a live frame). App::WantsFrame keeps the
    // main loop ticking while true. An imprecise answer must err true: a
    // false that should be true misses frames, a true only costs idle ones.
    virtual bool WantsTick() const = 0;

    // Editing proxies (Phase 2, #410)
    // A proxy is a low-res, all-intra H.264 re-encode of a source video kept
    // in a shared on-disk cache. Playback prefers it (VideoSourceRef.proxyPath)
    // for smooth interactive scrubbing; export always reads the original.

    // Redirect the proxy cache directory. Tests point this at a temp dir so
    // they never touch the real user cache; no-op on engines without a cache.
    virtual void SetProxyCacheDir(const std::string& dir) = 0;

    // The proxy cache folder, resolved (SetProxyCacheDir, else the platform's
    // cache folder) and created. Lookups, trims and adoptions go through
    // video/ProxyCache.h against it (#1086).
    virtual std::string ProxyCacheDir() = 0;

    // Start a proxy transcode on a dedicated thread, downscaled so its height is
    // min(targetHeight, source height), filed in ProxyCacheDir() as
    // <key>.mp4 (proxycache::KeyForSource, made on that thread; an entry already
    // there is answered without a transcode). onProgress fires with a 0..1
    // fraction (main thread, throttled); onDone fires exactly once (main
    // thread) with the finished proxy path, or "" on failure/cancel. Returns a
    // non-zero job id for CancelProxy (0 = failed to start). targetHeight is
    // clamped to [144, 2160] (invalid -> 540).
    virtual uint64_t CreateProxy(const std::string& sourcePath, int targetHeight,
                                 std::function<void(double)> onProgress,
                                 std::function<void(const std::string& proxyPath)> onDone) = 0;

    // Request cancellation of an in-flight proxy job. The job unwinds on its
    // own thread and still invokes onDone("") when it stops.
    virtual void CancelProxy(uint64_t jobId) = 0;

    // Composition export (Phase 4, #410)
    // Export a composition descriptor to a self-contained video file at
    // outPath. Unlike playback, export ALWAYS reads the ORIGINAL media (proxy
    // paths in the descriptor are ignored) and writes composed frames
    // (multi-track top-wins, aspect-fit, per-clip speed, plus mixed audio when
    // present) at the descriptor raster. settingsJson:
    // {container:'mp4'|'mov', codec:'h264'|'hevc', quality:'low'|'medium'|'high'}.
    // Runs on a dedicated thread (never a TaskQueue); onProgress fires with a
    // 0..1 fraction (main thread, throttled); onDone fires exactly once (main
    // thread) with the written path, or "" on failure/cancel. On failure,
    // `error` carries a USER-READABLE message naming the failure class
    // (#449 leg 3: missing source / output not writable / encoder unavailable
    // / encode failed); on success and on cancel it is "". Returns a non-zero
    // job id for CancelExport (0 = failed to start).
    virtual uint64_t ExportComposition(const std::string& descriptorJson,
                                       const std::string& settingsJson,
                                       const std::string& outPath,
                                       std::function<void(double)> onProgress,
                                       std::function<void(const std::string& outPath,
                                                          const std::string& error)> onDone) = 0;

    // Request cancellation of an in-flight export job. The job unwinds on its
    // own thread and still invokes onDone("") when it stops.
    virtual void CancelExport(uint64_t jobId) = 0;

    // Frame-by-frame export (#419 V2): a stateful, JS-driven writer for baking
    // an image graph to video. The caller opens a writer, appends rendered
    // GPU frames (each read back from a registered textureId), then
    // finalizes. Frame PTS from an internal counter at `fps` (opaque H.264;
    // alpha goes through AppendFrameExportSplit). AppendFrameExport blocks
    // only for the readback + encode enqueue, and a bake loop that asks
    // FrameExportRoomFor first never waits on the encoder.

    // Open a writer for `outPath` at `w`x`h`, `fps`. Returns an opaque exportId
    // (empty string on failure). `w`/`h` should be even (caller clamps).
    virtual std::string CreateFrameExport(const std::string& outPath, int w, int h, double fps) = 0;
    // Append the pixels of a registered `textureId` as the next `frames`
    // frames (>= 1): ONE readback for a held state (#766 P2-2: a long timelapse
    // is mostly repeats). The engine either writes one sample lasting
    // `frames` frame periods (variable frame rate, the cheap path: Apple) or
    // repeats the frame at the fixed rate (constant frame rate); either way
    // the next append starts `frames` periods later and the file's duration
    // is the frame total over fps. Returns false on failure (unknown
    // exportId/texture, size mismatch, encode error, a writer that stalled:
    // FrameExportRoomFor).
    virtual bool AppendFrameExport(const std::string& exportId, const std::string& textureId, int frames) = 0;
    // Two-stream alpha split-append (#419 V2q): ONE readback of `sourceTextureId`,
    // then write the un-premultiplied COLOR to `colorExportId` and the alpha-as-luma
    // MATTE to `matteExportId` - both computed natively, no JS pixel loop or temp
    // textures. Returns false unless BOTH streams appended.
    virtual bool AppendFrameExportSplit(const std::string& colorExportId,
                                        const std::string& matteExportId,
                                        const std::string& sourceTextureId) = 0;
    // Finalize on a worker (tmp+rename); onDone fires exactly once (main thread)
    // with the written path, or "" on failure. Frees the writer.
    virtual void FinishFrameExport(const std::string& exportId,
                                   std::function<void(const std::string& outPath)> onDone) = 0;
    // Abort + free an open writer without finalizing (no onDone).
    virtual void CancelFrameExport(const std::string& exportId) = 0;
    // Bytes the writer has put in its temp file so far (#766 P2-13): a bake
    // stops the moment its video passes the document's embed ceiling,
    // instead of failing after the whole bake. 0 for an unknown export.
    virtual uint64_t FrameExportBytes(const std::string& exportId) const = 0;
    // Whether the next append to `exportId` goes in without waiting on its
    // writer (#845 W1). A bake loop asks before it renders each frame and,
    // on Full, yields and asks again, so the main thread never waits on an
    // encoder. Failed: an unknown export, a dead writer, or one that has
    // taken no frame from its full queue for the stall limit, which fails
    // the export (Append refuses, Finish reports ""). Apple's Append never
    // waits long, so it answers Room (the default); Windows overrides.
    enum class FrameExportRoom { Failed = 0, Room = 1, Full = 2 };
    virtual FrameExportRoom FrameExportRoomFor(const std::string& exportId) {
        (void)exportId; return FrameExportRoom::Room;
    }

    // The test-only surface (#819 item 7): IVideoEngineTestHooks.h. The
    // bindings answer as an engine that supports none of it when this is null.
    virtual IVideoEngineTestHooks* TestHooks() = 0;
};

// A new engine for an App: AppleVideoEngine on macOS, WindowsVideoEngine on
// Windows. The one spelling of PlatformServices' createVideoEngine
// (runtime/PlatformServices.h); fails loudly before install.
std::unique_ptr<IVideoEngine> CreateVideoEngine(IRenderer* renderer, TextureRegistry* textures);

} // namespace magerie
