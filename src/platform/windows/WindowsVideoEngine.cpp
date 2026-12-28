// WindowsVideoEngine — Media Foundation implementation of IVideoEngine.
//
// REFERENCE: AppleVideoEngine.mm (AVFoundation) is the behavior spec.
// Probe + GenerateThumbnail (W1),
// playback sessions (W2), editing proxies, frame export (including the
// two-stream alpha split), and GenerateFilmstrip (#426) are all implemented via
// Media Foundation - every Capabilities() flag reports true and IsAvailable() ==
// true. Thumbnail/filmstrip seeks use floor semantics matching Mac (#424): a
// sub-frame time returns the frame whose display interval contains it.
//
// ── Threading / COM ──────────────────────────────────────────────────────
// MFStartup/MFShutdown are process-global, lazily started on first use (the
// main thread is an STA per WinMain). Probe/thumbnail bodies run on TaskQueue
// workers; each playback SESSION owns one decode thread. Every MF worker /
// decode thread opens its own MTA COM scope. Decode/probe threads may drive
// the DEDICATED MF D3D11 device (GetVideoDxgiManager — its own multithread
// protection, leaked singleton, DXVA decode) but must NEVER touch the
// RENDERER's device or any D2D state - all renderer-side work (session
// texture create + per-frame upload) runs on the main thread in Tick(), per
// the #308 / W1.5 lesson (the renderer's D3D11 immediate context is not
// thread-safe; keeping its GPU work single-threaded is the invariant).
//
// ── Descriptors: the shared core ─────────────────────────────────────────
// ParseDescriptor reads and lowers a composition descriptor through
// src/core/video/Descriptor.h (#819), the same rules the Mac engine composes
// from, and adapts the result to ClipSpec / AudioClipSpec. Export settings
// read through video/ExportSettings.h; the engine parses no JSON of its own.

#include "platform/windows/WindowsVideoInternal.h"
#include "platform/windows/WindowsVideoShare.h"
#include "video/ProxyCache.h"

namespace magerie {

using namespace winvideo;

// ── Engine ─────────────────────────────────────────────────────────────────

namespace {

bool SameAudio(const std::vector<AudioClipSpec>& a, const std::vector<AudioClipSpec>& b) {
    return std::equal(a.begin(), a.end(), b.begin(), b.end(), [](const AudioClipSpec& x, const AudioClipSpec& y) {
        return x.path == y.path && x.timelineStart == y.timelineStart && x.duration == y.duration &&
               x.sourceIn == y.sourceIn && x.speed == y.speed && x.gain == y.gain &&
               x.fadeInSec == y.fadeInSec && x.fadeOutSec == y.fadeOutSec && x.volumeRamps == y.volumeRamps;
    });
}

class WindowsVideoEngine : public IVideoEngine, public IVideoEngineTestHooks {
public:
    WindowsVideoEngine(IRenderer* renderer, TextureRegistry* textures)
        : _renderer(renderer), _textures(textures) {
        // #455: the live frame service uploads/reads back on the main thread
        // through this registry (single engine per app, matching the Mac globals).
        LiveFrameSetRegistry(textures, static_cast<D2DRenderer*>(renderer));
    }

    ~WindowsVideoEngine() override {
        // #455: tear down the live frame service FIRST - clears the provider +
        // registry pointer and unblocks any waiter, so the session/thread
        // teardown below can't run a live request against a dead provider and no
        // late MainThreadQueue lambda calls into the torn-down QuickJS/registry.
        LiveFrameShutdown();
        g_teardownStats.teardowns++;
        g_teardownStats.lastInFlightAtStart = MfWorkersInFlight();
        // Detached proxy/export threads outlive us: flip the shared alive flag so
        // their marshaled completions no-op, and cancel them so they unwind.
        _alive->store(false);
        {
            std::lock_guard<std::mutex> lk(_jobsMutex);
            for (auto& [jid, job] : _jobs) job.cancel->store(true);
        }
        // Wake any in-flight frame-export workers so they abort instead of blocking
        // forever on a queue the (now dead) main thread will never feed again.
        for (auto& [id, fx] : _frameExports) {
            { std::lock_guard<std::mutex> lk(fx->mtx); fx->cancelled = true; }
            fx->cv.notify_all();
        }
        _frameExports.clear();
        // Wake any live frame-reader decode threads (baking, #440) so they exit
        // and release their SourceReader before MFShutdown. Detached + co-owning,
        // so erasing the map drops our ref; the flag stops the read loop.
        for (auto& [id, fr] : _frameReaders) {
            { std::lock_guard<std::mutex> lk(fr->mtx); fr->cancelled = true; }
            fr->cv.notify_all();
        }
        _frameReaders.clear();
        for (auto& [id, s] : _sessions) RetireSession(std::move(s));
        _sessions.clear();
        // The one place a session thread is waited on (#681): the engine is going
        // away, and a thread left running would carry on into MFShutdown.
        const int sessionsLeft = JoinRetiredSessions();
        g_teardownStats.sessionsLeft += sessionsLeft;
        // #683: MFShutdown must come after every MF use has finished. The
        // detached workers were told to stop above (alive off, jobs / exports /
        // readers cancelled); wait for them, bounded. If one outlives the wait,
        // leave Media Foundation up: process exit reclaims it, and shutting it
        // down under a live SourceReader is undefined behaviour (an access
        // violation in an MF DLL at quit).
        if (_mfStarted) {
            const auto waitStart = std::chrono::steady_clock::now();
            const bool idle = WaitForMfWorkersIdle(kMfTeardownWait) && sessionsLeft == 0;
            g_teardownStats.lastWaitMs = std::chrono::duration<double, std::milli>(
                std::chrono::steady_clock::now() - waitStart).count();
            if (idle) {
                if (MfWorkersInFlight() > 0) g_teardownStats.shutdownsWhileBusy++;
                MFShutdown();
            } else {
                g_teardownStats.shutdownsSkipped++;
                fprintf(stderr, "[video] teardown: %d Media Foundation worker(s) and %d session(s) still running after "
                                "%lld ms; leaving MF up for process exit (#683, #1094)\n",
                        MfWorkersInFlight(), sessionsLeft, (long long)kMfTeardownWait.count());
            }
        }
    }

    TeardownStatsForTests GetTeardownStatsForTests() const override {
        TeardownStatsForTests s = g_teardownStats;
        s.supported = true;
        return s;
    }

    IVideoEngineTestHooks* TestHooks() override { return this; }

    // Full engine parity on Windows (W3): playback + proxy + export all live.
    bool IsAvailable() const override { return true; }

    // ── Live frame service (#455 / #419 V3a) ─────────────────────────────
    // Mirrors AppleVideoEngine: JS registers ONE provider (invoked on the main
    // thread by the compositor's live request) and answers via CompleteLiveFrame.
    void SetLiveFrameProvider(
        std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> provider) override {
        LiveFrameSetProvider(std::move(provider));
    }
    // #456: the 2-input custom-transition twin; shares CompleteLiveFrame.
    void SetLiveTransitionProvider(
        std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> provider) override {
        LiveTransitionSetProvider(std::move(provider));
    }
    void CompleteLiveFrame(uint64_t requestId, const std::string& outputTextureId) override {
        LiveFrameComplete(requestId, outputTextureId);
    }

    bool PostLiveRequestForTests(const std::string& ref, int budgetMs, bool ownerAlive) override {
        auto owner = std::make_shared<std::atomic<bool>>(ownerAlive);
        std::thread([ref, budgetMs, owner]() {
            std::vector<uint8_t> px(8 * 8 * 4, 255);
            LiveAsk ask;
            ask.ref = ref;
            ask.src[0].bgra = px.data();
            ask.w = 8;
            ask.h = 8;
            LiveFrame out;
            RequestLive(std::move(ask), out, budgetMs, nullptr, owner);
        }).detach();
        return true;
    }
    uint64_t LiveRequestsDroppedForTests() const override {
        return LiveRequestsDroppedUnwanted();
    }
    JoinHeadStatsForTests GetJoinHeadStatsForTests() const override {
        JoinHeadStatsForTests st;
        st.supported = true;
        st.loadsAtOpen = g_joinHeadLoadsAtOpenForTests.load(std::memory_order_relaxed);
        st.loadsInMix = g_joinHeadLoadsInMixForTests.load(std::memory_order_relaxed);
        st.preloadLastUs = g_joinHeadPreloadLastUsForTests.load(std::memory_order_relaxed);
        st.preloadMaxUs = g_joinHeadPreloadMaxUsForTests.load(std::memory_order_relaxed);
        st.wrapChunkMaxUs = g_wrapChunkMaxUsForTests.load(std::memory_order_relaxed);
        st.clipTailSeeks = g_clipTailSeeksForTests.load(std::memory_order_relaxed);
        return st;
    }
    void SetExportMemoryInputForTests(bool memory) override { winvideo::SetExportMemoryInputForTests(memory); }
    int64_t ExportSurfaceFramesForTests() const override { return winvideo::ExportSurfaceFramesForTests(); }
    int64_t ExportGpuFramesForTests() const override { return winvideo::ExportGpuFramesForTests(); }
    int64_t ClipDecodeSeeksForTests() const override {
        return g_clipDecodeSeeksForTests.load(std::memory_order_relaxed);
    }
    int64_t ClipReaderOpensForTests() const override {
        return g_clipReaderOpensForTests.load(std::memory_order_relaxed);
    }
    // Since the session opened: a full descriptor swap opens a new one.
    bool GetLaneCostForTests(const std::string& sessionId, bool reset, ComposeCostForTests& out) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return false;
        std::lock_guard<std::mutex> lk(s->laneCostMtx);
        out = s->laneCost;
        if (reset) s->laneCost = {};
        return true;
    }
    bool LowerDescriptorForTests(const std::string& json, bool useProxies, LoweredComposition& out) override {
        out = LowerParsedForTests(ParseDescriptor(json, useProxies));
        return true;
    }

    std::vector<float> ClipSoundForTests(const std::string& path, int rate, double fromSec, int frames, bool reference) override {
        std::vector<float> out;
        if (rate <= 0 || frames <= 0 || fromSec < 0) return out;
        // MF starts lazily, on a session or a probe; a file-mode run of the
        // pins opens neither first.
        if (!EnsureMediaFoundation()) return out;
        // Media Foundation in the multithreaded apartment, as the mix thread
        // has it.
        std::thread worker([&] {
            ComMtaScope com;
            const int64_t start = (int64_t)std::llround(fromSec * rate);
            if (reference) {
                // Media Foundation's own resampler, read on from a seek.
                PlacedAudioReader in;
                if (!OpenPlacedAudio(path, rate, 2, in)) return;
                out.assign((size_t)frames, 0.0f);
                in.Seek(start);
                std::vector<float> chunk;
                int64_t frame = 0;
                while (in.Next(chunk, frame) && frame < start + frames) {
                    for (size_t k = 0; k + 1 < chunk.size(); k += 2) {
                        const int64_t at = frame + (int64_t)(k / 2) - start;
                        if (at >= 0 && at < frames) out[(size_t)at] = chunk[k];
                    }
                }
                return;
            }
            // The mix's read: one clip over the whole file, from a fresh
            // position at `fromSec`, as a play or a resume there starts.
            AudioClipSpec spec;
            spec.path = path;
            spec.duration = 1e9;
            AudioClipSource src;
            if (!src.Open(spec, rate)) return;
            out.assign((size_t)frames, 0.0f);
            for (int i = 0; i < frames; i++) {
                float l = 0, r = 0;
                if (src.Sample((double)(start + i) / rate, l, r)) out[(size_t)i] = l;
            }
        });
        worker.join();
        return out;
    }

    std::vector<float> MixSoundForTests(const std::string& path, int rate, double clipSec, double fromSec, int frames, bool loop) override {
        std::vector<float> out;
        if (rate <= 0 || frames <= 0 || fromSec < 0 || clipSec <= 0) return out;
        if (!EnsureMediaFoundation()) return out;
        std::thread worker([&] {
            ComMtaScope com;
            // One clip that fills a pass of clipSec, mixed the way the
            // output's mix thread mixes it (MixAcrossWraps), from a fresh
            // position at fromSec: a play or a resume there.
            AudioClipSpec spec;
            spec.path = path;
            spec.duration = clipSec;
            std::vector<AudioClipSource> sources(1);
            if (!sources[0].Open(spec, rate)) return;
            std::vector<float> mixed((size_t)frames * 2, 0.0f);
            int64_t content = (int64_t)std::llround(fromSec * rate);
            bool passStart = false;
            MixAcrossWraps(sources, rate, 2, mixed.data(), (UINT32)frames, content, passStart, loop, clipSec,
                [](UINT32, int64_t, int64_t, bool) {});
            out.resize((size_t)frames);
            for (int i = 0; i < frames; i++) out[(size_t)i] = mixed[(size_t)i * 2];
        });
        worker.join();
        return out;
    }

    bool HoldOutputMixAtFadeForTests(int frames) override {
        g_outputMixHeldAtFadeForTests.store(frames < 0 ? -1 : frames);
        g_recordOutputFadesForTests.store(frames >= 0);
        return true;
    }
    OutputFadeForTests GetLastOutputFadeForTests(const std::string& sessionId) const override {
        auto it = _sessions.find(sessionId);
        if (it == _sessions.end()) return {};
        std::lock_guard<std::mutex> lk(it->second->fadeForTestsMtx);
        return it->second->lastFadeForTests;
    }
    OutputStatsForTests GetOutputStatsForTests(const std::string& sessionId, bool reset) override {
        auto it = _sessions.find(sessionId);
        if (it == _sessions.end()) return {};
        std::lock_guard<std::mutex> lk(it->second->outputStatsMtx);
        OutputStatsForTests& live = it->second->outputStats;
        OutputStatsForTests st = live;
        st.supported = true;
        st.mmcssMediaQueues = MfPlatformMmcssOnForTests();
        if (reset) {
            live.wakes = live.dryWakes = live.lateWakes = live.shortWrites = live.maxGapUs = 0;
            live.mixChunkMaxUs = live.mixChunksSlow = 0;
            live.minQueuedUs = -1;
        }
        return st;
    }
    // Frame indices are FrameIdxAt's, -1 for none yet. A session whose
    // decodedFrame is still -1 has not composited at all: its decoders are
    // still opening, or its first composite is still running.
    bool GetClockDiagForTests(const std::string& sessionId, ClockDiagForTests& out) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return false;
        const auto idx = [](int64_t v) { return v == INT64_MIN ? -1.0 : (double)v; };
        double t = 0;
        bool clockMode = false;
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            t = ComputeTime(*s);
            clockMode = s->clockMode;
        }
        int64_t mailbox = INT64_MIN;
        bool waiting = false;
        {
            std::lock_guard<std::mutex> lk(s->frameMtx);
            mailbox = s->mailboxFrameIdx;
            waiting = s->frameDirty;
        }
        const int64_t want = SessionFrameIdx(*s, t);
        out = {{"clockT", t}, {"clockMode", clockMode ? 1.0 : 0.0},
               {"pending", clockMode && s->uploadedFrameIdx != want ? 1.0 : 0.0},
               {"wantFrame", idx(want)}, {"shownFrame", idx(s->uploadedFrameIdx)},
               {"decodedFrame", idx(mailbox)}, {"decodedWaiting", waiting ? 1.0 : 0.0},
               {"composeCount", (double)s->composeCount.load()},
               {"decodeExited", s->decodeExited.load() ? 1.0 : 0.0},
               // The sound plays: its DAC time drives the clock (#1099).
               {"soundDrives", s->audioDacMicros.load() >= 0 ? 1.0 : 0.0}};
        return true;
    }
    int LiveRequestsQueuedForTests(const std::string& ref) const override {
        return LiveRequestsQueuedFor(ref);
    }
    std::vector<std::string> GetLiveDegradedRefs(double windowSec) override {
        std::vector<std::string> out = LiveFrameDegradedRefs(windowSec);
        // Paused retries that gave up stay degraded while the failure stands.
        LiveFailedRefs::Get().AppendTo(out);
        return out;
    }

    VideoCapabilities Capabilities() const override {
        // Full engine parity: playback + proxy + export + filmstrip all live (#426).
        return { /*playback=*/true, /*proxy=*/true, /*exportMedia=*/true, /*filmstrip=*/true };
    }

    void Probe(const std::string& path, TaskQueue& queue,
               std::function<void(VideoSourceInfo)> onDone) override {
        if (!EnsureMediaFoundation()) {
            VideoSourceInfo info;
            info.error = "media foundation unavailable";
            if (onDone) onDone(std::move(info));
            return;
        }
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
        if (!EnsureMediaFoundation()) {
            if (onDone) onDone("", 0, 0);
            return;
        }
        TextureRegistry* textures = _textures;
        queue.Submit<DecodedImage>(
            [path, timeSec, maxDim]() { return ThumbnailSync(path, timeSec, maxDim); },
            [textures, onDone = std::move(onDone)](DecodedImage img) {
                if (!onDone) return;
                if (!img.valid() || !textures) {
                    onDone("", 0, 0);
                    return;
                }
                std::string id = textures->CreateTextureFromRGBABytes(
                    img.pixels.data(), img.width, img.height);
                onDone(id, img.width, img.height);
            },
            nullptr, "video-thumbnail");
    }

    // ── Sequential frame reader (baking, #440) ──────────────────────────────
    // Mirrors AppleVideoEngine. The reader lives on its own dedicated MTA thread
    // (FrameReaderThreadMain) because MF SourceReaders have thread affinity and
    // the shared TaskQueue's per-job ComMtaScope would tear the reader's MTA down
    // between reads. Returns "" on failure so the JS bake falls back to the
    // per-frame thumbnail decode. Rotated sources decode UPRIGHT here (Rotate4 in
    // FrameReaderToRgba), so no rotated-source fallback is needed.
    std::string CreateFrameReader(const std::string& path, int maxDim) override {
        if (!EnsureMediaFoundation()) return "";
        std::wstring wpath = OsWidePath(path);
        if (wpath.empty() || !FileExistsW(wpath)) return "";
        auto fr = std::make_shared<WinFrameReader>();
        fr->path = path;
        fr->maxDim = maxDim;
        // The decode thread co-owns `fr` (detached, mirrors FrameExportWorker):
        // Close / teardown flips `cancelled` and the thread exits on its own,
        // keeping the struct alive until then, so Close never blocks the main
        // thread on a join.
        std::thread([fr, tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683: held until the reader is released
            FrameReaderThreadMain(fr);
        }).detach();
        // Wait for the open handshake so failure is reported up front. Opening a
        // reader is fast (ms); a generous timeout guards a pathological hang.
        {
            std::unique_lock<std::mutex> lk(fr->mtx);
            fr->cv.wait_for(lk, std::chrono::seconds(15), [&] { return fr->openDone; });
            if (!fr->openOk) return "";   // thread returns on its own; struct frees then
        }
        std::string id = "framereader-" + std::to_string(_nextFrameReaderId++);
        _frameReaders[id] = fr;
        return id;
    }

    void ReadFrameUpTo(const std::string& readerId, double timeSec, TaskQueue& queue,
                       std::function<void(const std::string&, int, int)> onDone) override {
        auto it = _frameReaders.find(readerId);   // main-thread map access
        if (it == _frameReaders.end()) { if (onDone) onDone("", 0, 0); return; }
        auto fr = it->second;                      // shared_ptr keeps it alive for the worker
        if (!fr->failure.empty()) { if (onDone) onDone("", 0, 0); return; }   // #1091
        // One read in flight per reader, in the order issued (#827): a read
        // issued while one is in flight waits; the completion starts it.
        if (fr->reading) { fr->queued.push_back({ timeSec, std::move(onDone) }); return; }
        StartFrameRead(fr, timeSec, std::move(onDone), &queue, _textures);
    }

    std::string FrameReaderFailure(const std::string& readerId) const override {
        auto it = _frameReaders.find(readerId);
        return it == _frameReaders.end() ? std::string() : it->second->failure;
    }

    void CloseFrameReader(const std::string& readerId) override {
        auto it = _frameReaders.find(readerId);
        if (it == _frameReaders.end()) return;
        auto fr = it->second;
        _frameReaders.erase(it);
        {
            std::lock_guard<std::mutex> lk(fr->mtx);
            fr->cancelled = true;
        }
        fr->cv.notify_all();
        // The detached decode thread wakes, exits, releases the reader, and drops
        // its co-owned ref; the struct frees then.
    }

    // Timeline clip-pill filmstrip (#426). Mirrors AppleVideoEngine.
    void GenerateFilmstrip(const std::string& path, int count, int tileHeight,
                           TaskQueue& queue,
                           std::function<void(const std::string&, int, int, int, int)> onDone) override {
        // A filmstrip is `count` poster decodes in ONE job. Like GetAudioPeaks it
        // must NOT ride the shared TaskQueue (which also carries latency-sensitive
        // probes / thumbnails / GPU image loads / autosave right after a drop) -
        // N decodes there would starve them and lag clip dragging. Decode on an
        // own worker thread via the free FilmstripSync (never touches self), then
        // marshal the upload + register onto the alive-guarded main thread
        // (TextureRegistry is main-thread only). The shared `queue` is
        // intentionally unused. The worker stays at normal priority (#681): at
        // BELOW_NORMAL a filmstrip never arrived in 20 s under full CPU load.
        (void)queue;
        if (!EnsureMediaFoundation()) {
            if (onDone) onDone("", 0, 0, 0, 0);
            return;
        }
        auto alive = _alive;
        TextureRegistry* textures = _textures;
        auto cb = std::make_shared<std::function<void(const std::string&, int, int, int, int)>>(std::move(onDone));
        std::thread([alive, textures, path, count, tileHeight, cb, tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683
            // shared_ptr so the posted main-thread lambda shares (not copies) the pixels.
            auto result = std::make_shared<FilmstripImage>(FilmstripSync(path, count, tileHeight, alive.get()));
            MainThreadQueue::Post([alive, textures, result, cb]() {
                if (!alive->load()) return;   // engine torn down: skip upload + callback
                if (!*cb) return;
                if (!result->strip.valid() || !textures) {
                    (*cb)("", 0, 0, 0, 0);
                    return;
                }
                std::string id = textures->CreateTextureFromRGBABytes(
                    result->strip.pixels.data(), result->strip.width, result->strip.height);
                (*cb)(id, result->strip.width, result->strip.height,
                      result->tileWidth, result->tileCount);
            });
        }).detach();
    }

    // Waveform peaks (#415 A3), mono max-abs over the whole file. The shared
    // `queue` is unused (CachedAudioRead).
    void GetAudioPeaks(const std::string& path, int maxBins, TaskQueue& queue,
                       std::function<void(AudioRead)> onDone) override {
        (void)queue;
        CachedAudioRead("peaks", path, PeaksCacheKey(path, maxBins),
            [path, maxBins](const std::atomic<bool>* alive) { return DecodeAudioPeaksWin(path, maxBins, alive); },
            std::move(onDone));
    }

    // A window of the file at `hz` (docs/signal-design.md): the Audio Level
    // node's input, so a starved worker stalls a pipeline (#681).
    void GetAudioEnvelope(const std::string& path, double startSec, double durationSec,
                          double hz, int mode, TaskQueue& queue,
                          std::function<void(AudioRead)> onDone) override {
        (void)queue;
        CachedAudioRead("envelope", path, EnvelopeCacheKey(path, startSec, durationSec, hz, mode),
            [path, startSec, durationSec, hz, mode](const std::atomic<bool>* alive) {
                return DecodeAudioEnvelopeWin(path, startSec, durationSec, hz, mode, alive);
            },
            std::move(onDone));
    }

    // ── Playback sessions ────────────────────────────────────────────────
    std::string CreateSession(const std::string& descriptorJson) override {
        if (!EnsureMediaFoundation()) return "";
        ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/true);
        if (!comp.ok) {
            fprintf(stderr, "[video] CreateSession: %s\n", comp.error.c_str());
            return "";
        }

        void* tex = CreateSessionBitmap(comp.width, comp.height, comp.previewTransparent);
        if (!tex) {
            fprintf(stderr, "[video] CreateSession: could not allocate output texture\n");
            return "";
        }

        auto s = std::make_unique<WinVideoSession>();
        s->id = "video-session-" + std::to_string(_nextSessionId++);
        s->rasterW = comp.width;
        s->rasterH = comp.height;
        s->duration = comp.duration;
        s->fps = comp.fps;
        s->trackCount = std::max(1, comp.trackCount);
        s->clipSpecs = std::move(comp.videoClips);
        s->audioSpecs = std::move(comp.audioClips);
        s->previewTransparent = comp.previewTransparent;
        s->cpuCompositor = comp.cpuCompositor;
        s->clockMode = PlaybackClockActive();
        s->textureId = _textures->RegisterTexture(tex, comp.width, comp.height);
        // A play waits for the first frame (#1043), when there is a picture.
        if (!s->clipSpecs.empty()) {
            s->firstFrameHoldEndNs.store(SteadyNowNs() + (int64_t)(kFirstFrameHoldSec * 1e9));
        }

        StartSessionThreads(s.get());
        std::string id = s->id;
        _sessions.emplace(id, std::move(s));
        return id;
    }

    // Only the video clips changed (a Monitor gizmo drag sends one per move):
    // they go to the running decode loop, which keeps its readers and held
    // frames (#1053). Anything else is a rebuild: a NEW session object under
    // the same id (#681). The old one retires without being waited on: its
    // threads may be starved or parked in a live-request wait, and they hold a
    // raw pointer to it. The texture id (when the raster is unchanged), the
    // clock, the user-set state and the decode cursors carry across.
    bool SetDescriptor(const std::string& sessionId, const std::string& descriptorJson) override {
        auto it = _sessions.find(sessionId);
        if (it == _sessions.end()) return false;
        ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/true);
        if (!comp.ok) return false;
        WinVideoSession& old = *it->second;

        const bool sameRaster = comp.width == old.rasterW && comp.height == old.rasterH;
        if (sameRaster && !old.textureId.empty() && comp.fps == old.fps && comp.duration == old.duration &&
            std::max(1, comp.trackCount) == old.trackCount && comp.previewTransparent == old.previewTransparent &&
            comp.cpuCompositor == old.cpuCompositor &&
            SameAudio(comp.audioClips, old.audioSpecs)) {
            std::lock_guard<std::mutex> lk(old.specMtx);
            old.pendingSpecs = std::move(comp.videoClips);
            old.specsPending.store(true);
            return true;
        }

        // Keep the texture id stable when the raster is unchanged (re-alloc
        // otherwise). Allocate BEFORE retiring, so a failure leaves the old
        // session playing instead of half torn down.
        std::string textureId;
        if (!sameRaster || old.textureId.empty()) {
            void* tex = CreateSessionBitmap(comp.width, comp.height, comp.previewTransparent);
            if (!tex) return false;
            textureId = _textures->RegisterTexture(tex, comp.width, comp.height);
        } else {
            textureId = old.textureId;
            old.textureId.clear();   // the new generation owns it; retiring must not release it
        }

        auto s = std::make_unique<WinVideoSession>();
        s->id = old.id;
        s->textureId = std::move(textureId);
        s->rasterW = comp.width;
        s->rasterH = comp.height;
        s->duration = comp.duration;
        s->fps = comp.fps;
        s->trackCount = std::max(1, comp.trackCount);
        s->clipSpecs = std::move(comp.videoClips);
        s->audioSpecs = std::move(comp.audioClips);
        s->previewTransparent = comp.previewTransparent;
        s->cpuCompositor = comp.cpuCompositor;
        s->masterVolume.store(old.masterVolume.load());
        // Pixel waits compare composeCount against a value read before the
        // edit; a counter that restarted at 0 would read as "no composite yet".
        s->composeCount.store(old.composeCount.load());
        // A first-frame hold (#1043) carries across with its own deadline; a
        // session that has drawn a frame, or has no picture now, holds nothing.
        if (!s->clipSpecs.empty() && s->composeCount.load() == 0) {
            s->firstFrameHoldEndNs.store(old.firstFrameHoldEndNs.load());
        }
        s->seekEpoch.store(old.seekEpoch.load() + 1);
        {
            // Preserve position + play-state across the swap (Apple behavior).
            std::lock_guard<std::mutex> lkOld(old.clockMtx);
            SyncClockModeLocked(old);
            const double keepTime = ComputeTime(old);
            s->loop = old.loop;
            s->clockMode = old.clockMode;
            s->currentTime = std::min(keepTime, s->duration);
            s->playing = old.playing;
            if (s->playing) AnchorPlayLocked(*s, s->currentTime);
        }

        // Before RetireSession's alive store, which the old decode loop reads
        // before handing its cursors on.
        auto handoff = std::make_shared<CursorHandoff>();
        old.handoffOut = handoff;
        s->handoffIn = std::move(handoff);
        RetireSession(std::move(it->second));
        it->second = std::move(s);
        StartSessionThreads(it->second.get());
        return true;
    }

    void DestroySession(const std::string& sessionId) override {
        auto it = _sessions.find(sessionId);
        if (it == _sessions.end()) return;
        std::unique_ptr<WinVideoSession> s = std::move(it->second);
        _sessions.erase(it);
        RetireSession(std::move(s));
    }

    void Play(const std::string& sessionId) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return;
        LiveFailedRefs::Get().Clear(s);   // a play starts the paused live retry over (Seek)
        std::lock_guard<std::mutex> lk(s->clockMtx);
        SyncClockModeLocked(*s);
        if (!s->playing && s->currentTime < s->duration - 1e-6) {
            s->playing = true;
            s->plays.fetch_add(1);
            AnchorPlayLocked(*s, s->currentTime);
        }
    }

    void Pause(const std::string& sessionId) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return;
        std::lock_guard<std::mutex> lk(s->clockMtx);
        SyncClockModeLocked(*s);
        if (s->playing) {
            s->currentTime = ComputeTime(*s);
            s->playing = false;
        }
    }

    // System sleep pauses every playing session where it stands; wake leaves
    // it paused (IVideoEngine::OnSystemSleep, #762). Both mark each output
    // stale, so the next play reads the default device afresh: the one the
    // stream opened on may be gone after the sleep (a Bluetooth headset).
    void OnSystemSleep() override {
        for (auto& [id, s] : _sessions) {
            Pause(id);
            s->outputStale.store(true);
        }
    }

    void OnSystemWake() override {
        for (auto& [id, s] : _sessions) s->outputStale.store(true);
    }

    // Each decode loop decides: only a paused, live session off the clock recomposes.
    void RecomposeLive() override {
        for (auto& [id, s] : _sessions) s->recomposeLive.store(true);
    }

    // Native auto-loop flag (#419 V2i): consumed by Tick's end-of-composition
    // branch. Kept under clockMtx with the rest of the clock state.
    void SetLooping(const std::string& sessionId, bool loop) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return;
        std::lock_guard<std::mutex> lk(s->clockMtx);
        s->loop = loop;
    }

    // Atomic seek-then-play (#419 V2j). On this engine Seek applies
    // synchronously under the clock lock (nothing is queued engine-side), so
    // reposition + play flip in ONE lock hold: the decode/audio threads can
    // never observe played-but-not-yet-repositioned, the race the Apple
    // completion-handler sequencing exists to prevent. Any earlier Seek is
    // superseded by nature - last clock write wins.
    void SeekAndPlay(const std::string& sessionId, double timeSec) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return;
        LiveFailedRefs::Get().Clear(s);   // starts the paused live retry over (Seek)
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            SyncClockModeLocked(*s);
            s->currentTime = std::max(0.0, std::min(timeSec, s->duration));
            s->playing = s->currentTime < s->duration - 1e-6;
            if (s->playing) s->plays.fetch_add(1);
            AnchorPlayLocked(*s, s->currentTime);
        }
        s->seekEpoch.fetch_add(1);  // force decode + audio to reposition
    }

    // Playback output gain 0..1 (#415 A3). Atomic; the WASAPI mix thread re-reads
    // it per buffer, so a change lands within one buffer period. Playback-only -
    // descriptors + export untouched, mirroring the Apple engine.
    void SetSessionVolume(const std::string& sessionId, float volume01) override {
        if (WinVideoSession* s = Find(sessionId)) {
            s->masterVolume.store(std::max(0.0f, std::min(1.0f, volume01)));
        }
    }

    void Seek(const std::string& sessionId, double timeSec) override {
        WinVideoSession* s = Find(sessionId);
        if (!s) return;
        // A user seek starts the paused live retry over: the failure it gave
        // up on stops being degraded NOW, as on the Mac (ResetPausedLiveRetry
        // in AppleVideoEngine's Seek / Play / SeekAndPlay). The decode loop
        // resets its LiveRetryClock when it sees the new epoch, a moment later.
        LiveFailedRefs::Get().Clear(s);
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            SyncClockModeLocked(*s);
            s->currentTime = std::max(0.0, std::min(timeSec, s->duration));
            if (s->playing) AnchorPlayLocked(*s, s->currentTime);
        }
        s->seekEpoch.fetch_add(1);  // force the decode thread to refresh
    }

    VideoSessionStatus GetStatus(const std::string& sessionId) override {
        VideoSessionStatus st;
        WinVideoSession* s = Find(sessionId);
        if (!s) return st;
        std::lock_guard<std::mutex> lk(s->clockMtx);
        SyncClockModeLocked(*s);
        st.ok = true;
        st.time = ComputeTime(*s);
        // uploadedFrameIdx is main-thread state, and so is GetStatus.
        st.clockPending = s->clockMode && s->uploadedFrameIdx != SessionFrameIdx(*s, st.time);
        st.duration = s->duration;
        st.playing = s->playing;
        st.width = s->rasterW;
        st.height = s->rasterH;
        st.textureId = s->textureId;
        st.composeCount = (long long)s->composeCount.load();
        st.outputVolume = (double)s->outputVolume.load();
        {
            std::lock_guard<std::mutex> lk(s->soundFailureMtx);
            st.soundFailure = s->soundFailure;
        }
        return st;
    }

    bool AnyClockPending() override {
        for (auto& [id, sp] : _sessions) {
            WinVideoSession& s = *sp;
            std::lock_guard<std::mutex> lk(s.clockMtx);
            SyncClockModeLocked(s);
            if (s.clockMode && s.uploadedFrameIdx != SessionFrameIdx(s, ComputeTime(s))) return true;
        }
        return false;
    }

    std::vector<ClockPendingSession> ClockPendingSessions() override {
        std::vector<ClockPendingSession> out;
        for (auto& [id, sp] : _sessions) {
            WinVideoSession& s = *sp;
            std::lock_guard<std::mutex> lk(s.clockMtx);
            SyncClockModeLocked(s);
            if (!s.clockMode || s.uploadedFrameIdx == SessionFrameIdx(s, ComputeTime(s))) continue;
            const uint64_t decoded = s.composites.load(std::memory_order_relaxed);
            out.push_back({id, decoded == 0, decoded});
        }
        return out;
    }

    // Tick has work only while (core/runtime/MainLoop.h; the Mac's twin is
    // OwnedPlayback::WantsTick):
    //   - a session plays (Tick advances its clock and stops it at the end);
    //   - its clock mode differs from the override's (a flip to sync);
    //   - a loop is set on a session sitting at the end (Tick's wrap restarts
    //     it, once: the wrap leaves it at 0, playing);
    //   - a finished frame waits in the mailbox (frameDirty) for upload;
    //   - a retired session's threads have both returned (Tick reaps it).
    // The decode thread works toward a seek, an open or an edit by itself and
    // runs the paused live retry itself, so neither is a term: its frame,
    // when one lands, is frameDirty, and every frame and every thread exit
    // wakes the loop. Nor is "this seek's frame is not uploaded yet": a frame
    // that never lands (unreadable media) would hold frames for good. A
    // retired thread that never returns holds nothing either.
    bool WantsTick() const override {
        for (const auto& r : _retired) {
            if (r->decodeExited.load() && r->audioExited.load()) return true;
        }
        const bool clockActive = PlaybackClockActive();
        for (const auto& [id, sp] : _sessions) {
            WinVideoSession& s = *sp;
            {
                std::lock_guard<std::mutex> lk(s.clockMtx);
                if (s.playing || s.clockMode != clockActive) return true;
            }
            // Tick's own upload test, so a term Tick cannot clear never holds.
            std::lock_guard<std::mutex> lk(s.frameMtx);
            if (s.frameDirty && (s.frameShared || !s.frameBgra.empty())) return true;
        }
        return false;
    }

    bool Tick() override {
        ReapRetiredSessions();
        if (PlaybackClockActive()) _lastPlaybackClockMs = PlaybackClockNowMs();
        if (_sessions.empty()) return false;
        bool updated = false;
        for (auto& [id, sp] : _sessions) {
            WinVideoSession& s = *sp;
            // Advance the clock; at the end either wrap (looping) or stop.
            bool wrapped = false;
            {
                std::lock_guard<std::mutex> lk(s.clockMtx);
                SyncClockModeLocked(s);
                double t = ComputeTime(s);
                s.currentTime = t;
                if (s.duration > 0 && t >= s.duration - 1e-6) {
                    if (s.loop && s.playing) {
                        // Native auto-loop (#419 V2i): rewind + resume in the same
                        // clock update so decode/audio reposition off one consistent
                        // state (the JS seek-then-play this replaces raced the
                        // coalesced seek). Only a playing session wraps, as on the
                        // Mac's owned clock: a paused one seeked to the end (a
                        // Monitor at a global Pause) stays there.
                        // A session whose audio masters the clock never gets
                        // here while looping: AudioLoop wraps the audio and the
                        // DAC time itself, gaplessly, and this rewind (a seek,
                        // which flushes the audio) would cost a gap. Nor does
                        // one whose sound is still starting: its clock waits
                        // (audioLive), so a resume just before the end cannot
                        // reach it ahead of the sound.
                        s.currentTime = 0;
                        s.playing = true;
                        AnchorPlayLocked(s, 0);
                        wrapped = true;
                    } else if (s.playing) {
                        s.playing = false;
                    }
                }
                // A first-frame hold (#1043) its deadline ended, with no frame.
                const int64_t holdEnd = s.firstFrameHoldEndNs.load();
                if (s.playing && !s.clockMode && !s.firstFrameHoldLogged && holdEnd != INT64_MIN &&
                    s.composeCount.load() == 0 && SteadyNowNs() >= holdEnd) {
                    s.firstFrameHoldLogged = true;
                    fprintf(stderr, "[video] %s: the first frame did not come in %.0f s; the clock goes without it\n",
                            s.id.c_str(), kFirstFrameHoldSec);
                }
            }
            if (wrapped) s.seekEpoch.fetch_add(1);  // reposition decode + audio readers
            // Debug (env-gated): the audio mix RMS, so volume/mute can be
            // verified programmatically (audio output itself is not assertable).
            if (std::getenv("MAGERIE_VIDEO_DEBUG")) {
                int rms = s.lastMixRmsMilli.load();
                if (rms >= 0) {
                    double t;
                    { std::lock_guard<std::mutex> lk(s.clockMtx); t = s.currentTime; }
                    std::cerr << "[vid-audio] " << s.id << " t=" << t
                              << " mixRmsMilli=" << rms << "\n";
                    std::cerr.flush();
                }
            }
            // Pull the finished frame (composited on the decode thread) and
            // upload it: the only GPU op, on the main thread. Swap, don't
            // copy (#475): the mutex hold is a pointer exchange, so the
            // decode thread never waits behind a full-raster memcpy.
            // A GPU composite comes as a shared frame instead (#1052 b2): one
            // copy on the GPU, no bytes.
            bool fresh = false;
            int64_t freshIdx = INT64_MIN;
            std::shared_ptr<SharedFrame> shared;
            {
                std::lock_guard<std::mutex> lk(s.frameMtx);
                if (s.frameDirty && (s.frameShared || !s.frameBgra.empty())) {
                    if (s.frameShared) shared = std::move(s.frameShared);
                    else s.uploadScratch.swap(s.frameBgra);
                    s.frameDirty = false;
                    fresh = true;
                    freshIdx = s.mailboxFrameIdx;
                }
            }
            if (!fresh) continue;
            void* tex = _textures->GetTexture(s.textureId);
            auto* bitmap = static_cast<ID2D1Bitmap1*>(tex);
            auto* d2d = static_cast<D2DRenderer*>(_renderer);
            // #646 audit switch: drop the upload so the texture keeps the
            // frame it had while the decode thread carries on composing. That
            // is this platform's stale-frame window held open, which is the
            // exact shape the class is about. See NeverComposeForAudit in
            // core/video/IVideoEngine.h. A shared frame still goes back.
            if (NeverComposeForAudit() || !tex) {
                if (shared && d2d) ShowShared(*shared, *d2d, nullptr);
                continue;
            }
            const auto u0 = std::chrono::steady_clock::now();
            bool shown = true;
            if (shared) shown = d2d && ShowShared(*shared, *d2d, bitmap);
            else bitmap->CopyFromMemory(nullptr, s.uploadScratch.data(), (UINT32)s.rasterW * 4);
            if (shown) {
                {
                    std::lock_guard<std::mutex> lk(s.laneCostMtx);
                    s.laneCost.shows++;
                    if (!shared) s.laneCost.cpuShows++;
                    s.laneCost.showMs += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - u0).count();
                }
                s.uploadedFrameIdx = freshIdx;
                if (s.composeCount.fetch_add(1) == 0) {
                    // The first frame is up: a play held for it goes now (#1043).
                    const int64_t nowNs = SteadyNowNs();
                    if (s.firstFrameHoldEndNs.load() > nowNs) s.firstFrameHoldEndNs.store(nowNs);
                }
                updated = true;
            }
        }
        return updated;
    }

    // ── Playback clock override ─────────────────────────────────────────
    // Move a session between clock modes at its current position (caller
    // holds clockMtx). Clock -> real reads the LAST clock Tick saw, because
    // by the time a session notices, the override is already cleared.
    void SyncClockModeLocked(WinVideoSession& s) {
        const bool active = PlaybackClockActive();
        if (active == s.clockMode) return;
        double t = s.currentTime;
        if (s.playing) {
            if (s.clockMode) {
                t = s.playStartTime + std::max(0.0, _lastPlaybackClockMs - s.playStartClockMs) / 1000.0;
                t = std::max(0.0, std::min(t, s.duration));
            } else {
                t = ComputeTime(s);
            }
        }
        s.currentTime = t;
        s.clockMode = active;
        if (s.playing) AnchorPlayLocked(s, t);
    }

    // ── Editing proxies (W3) ─────────────────────────────────────────────
    void SetProxyCacheDir(const std::string& dir) override { _proxyCacheDir = dir; }

    std::string ProxyCacheDir() override { return ResolveProxyDir(); }

    uint64_t CreateProxy(const std::string& sourcePath, int targetHeight,
                         std::function<void(double)> onProgress,
                         std::function<void(const std::string&)> onDone) override {
        auto alive = _alive;
        if (!EnsureMediaFoundation()) {
            MainThreadQueue::Post([alive, onDone]() { if (alive->load()) onDone(""); });
            return 0;
        }
        const int height = proxycache::ClampHeight(targetHeight);
        const std::string dir = ResolveProxyDir();
        if (dir.empty()) {
            MainThreadQueue::Post([alive, onDone]() { if (alive->load()) onDone(""); });
            return 0;
        }
        auto cancel = std::make_shared<std::atomic<bool>>(false);
        uint64_t jobId;
        {
            std::lock_guard<std::mutex> lk(_jobsMutex);
            jobId = _nextJobId++;
            _jobs[jobId] = Job{cancel};
        }
        WindowsVideoEngine* self = this;
        std::string source = sourcePath;
        std::thread([self, source, dir, height, cancel, alive, onProgress, onDone, jobId,
                     tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683
            // Filed under the source's key (#1086): the key reads the source,
            // so it is made here, off the main thread. An entry already there
            // is the proxy; no second transcode.
            const std::string key = proxycache::KeyForSource(source, height);
            std::string result = key.empty() ? "" : proxycache::Find(dir, key, "");
            if (!key.empty() && result.empty()) {
                const std::string finalPath = proxycache::PathForKey(dir, key);
                // The tmp keeps a .mp4 extension so MFCreateSinkWriterFromURL
                // infers the MP4 container (".tmp" leaves it ambiguous).
                result = TranscodeProxySync(source, finalPath + ".writing.mp4", finalPath, height, cancel, alive, onProgress);
            }
            MainThreadQueue::Post([self, alive, onDone, jobId, result]() {
                if (!alive->load()) return;
                self->RemoveJob(jobId);
                onDone(result);
            });
        }).detach();
        return jobId;
    }

    void CancelProxy(uint64_t jobId) override { CancelJob(jobId); }

    // ── Composition export (W3) ──────────────────────────────────────────
    uint64_t ExportComposition(const std::string& descriptorJson, const std::string& settingsJson,
                               const std::string& outPath,
                               std::function<void(double)> onProgress,
                               std::function<void(const std::string&, const std::string&)> onDone) override {
        auto alive = _alive;
        if (outPath.empty() || !EnsureMediaFoundation()) {
            MainThreadQueue::Post([alive, onDone]() {
                if (alive->load()) onDone("", "Video export is not available on this system.");
            });
            return 0;
        }
        auto cancel = std::make_shared<std::atomic<bool>>(false);
        uint64_t jobId;
        {
            std::lock_guard<std::mutex> lk(_jobsMutex);
            jobId = _nextJobId++;
            _jobs[jobId] = Job{cancel};
        }
        WindowsVideoEngine* self = this;
        std::string desc = descriptorJson, settings = settingsJson, out = outPath;
        std::thread([self, desc, settings, out, cancel, alive, onProgress, onDone, jobId,
                     tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683
            // errorOut carries the user-readable failure class (#449 leg 3);
            // "" on success AND on cancel (the JS side distinguishes cancel).
            auto errorOut = std::make_shared<std::string>();
            std::string result = ExportCompositionSync(desc, settings, out, cancel, alive, onProgress, *errorOut);
            MainThreadQueue::Post([self, alive, onDone, jobId, result, errorOut]() {
                if (!alive->load()) return;
                self->RemoveJob(jobId);
                onDone(result, *errorOut);
            });
        }).detach();
        return jobId;
    }

    void CancelExport(uint64_t jobId) override { CancelJob(jobId); }

    // ── Frame export: graph -> video bake (Video Render node, #419 V2) ───────
    // Mirrors AppleVideoEngine's FrameExport (Create/Append/Finish/Cancel). Opaque
    // H.264 for now (alpha is the Windows spike's two-stream story, not this API);
    // PTS from a frame counter at `fps`. The IMFSinkWriter lives on a per-export
    // MTA worker (FrameExportWorker) because the STA main thread cannot instantiate
    // the encoder / RGB32->NV12 color-converter MFTs. Create/Append run on the main
    // thread; Append only does the GPU readback (single-threaded per #308) + the
    // BGRA swizzle, then hands bytes to the worker through a bounded queue.

    std::string CreateFrameExport(const std::string& outPath, int w, int h, double fps) override {
        if (outPath.empty() || w <= 0 || h <= 0 || fps <= 0 || !EnsureMediaFoundation()) return "";
        w &= ~1; h &= ~1;   // H.264 requires even dimensions
        if (w <= 0 || h <= 0) return "";

        auto fx = std::make_shared<WinFrameExport>();
        fx->w = w; fx->h = h; fx->fps = fps;
        // Encode at least kMinH264Dim per side (content padded up in the worker),
        // else the encoder rejects the input type. Even (H.264) is preserved.
        fx->encW = std::max(w, kMinH264Dim) & ~1;
        fx->encH = std::max(h, kMinH264Dim) & ~1;
        // Tmp + rename on finish. MFCreateSinkWriterFromURL infers the container
        // from the file EXTENSION (unlike AVAssetWriter's explicit fileType), so
        // the tmp path keeps a recognized ".mp4" tail or it returns
        // MF_E_UNSUPPORTED_BYTESTREAM_TYPE. (ExportCompositionSync uses the same.)
        fx->tmpPath = outPath + ".part.mp4";
        fx->outPath = outPath;
        DeleteFileW(OsWidePath(fx->tmpPath).c_str());
        MakeParentDirs(outPath);

        auto alive = _alive;
        std::thread([fx, alive, tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683
            FrameExportWorker(fx, alive);
        }).detach();
        std::string exportId = "fx-" + std::to_string(_nextFrameExportId++);
        _frameExports[exportId] = fx;
        return exportId;
    }

    bool AppendFrameExport(const std::string& exportId, const std::string& textureId, int frames) override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end() || !_textures) return false;
        std::shared_ptr<WinFrameExport> fx = it->second;
        if (!ExportAcceptsFrames(fx)) return false;   // dead writer: skip the readback (#699)
        std::vector<uint8_t> rgba;
        int tw = 0, th = 0;
        if (!_textures->ReadTextureData(textureId, rgba, tw, th)) return false;
        if (tw <= 0 || th <= 0 || rgba.size() < (size_t)tw * th * 4) return false;
        // Size-tolerant (#419 V2t): BuildExportFrameBgra crops/pads any source
        // size into the writer's logical frame instead of rejecting odd or
        // content-sized textures (RGBA -> BGRA swap happens there too).
        // A held state (#766 P2-2): one readback, one sample lasting the run.
        return QueueExportFrame(fx, BuildExportFrameBgra(rgba, tw, th, fx->w, fx->h,
                                                         ExportFrameMode::Passthrough), frames);
    }

    // Two-stream alpha split-append (#419 V2q): ONE readback, then the straight
    // color to the color writer and the alpha-as-luma matte to the matte writer,
    // both through the same bounded queues as the opaque append. Kills the JS
    // per-pixel split loop the Mac side removed - without this override the
    // IVideoEngine default returns false and the alpha bake fails on Windows.
    bool AppendFrameExportSplit(const std::string& colorExportId,
                                const std::string& matteExportId,
                                const std::string& sourceTextureId) override {
        auto itColor = _frameExports.find(colorExportId);
        auto itMatte = _frameExports.find(matteExportId);
        if (itColor == _frameExports.end() || itMatte == _frameExports.end() || !_textures) return false;
        if (!ExportAcceptsFrames(itColor->second) || !ExportAcceptsFrames(itMatte->second)) return false;   // #699
        std::vector<uint8_t> rgba;
        int tw = 0, th = 0;
        if (!_textures->ReadTextureData(sourceTextureId, rgba, tw, th)) return false;
        if (tw <= 0 || th <= 0 || rgba.size() < (size_t)tw * th * 4) return false;
        const bool okColor = QueueExportFrame(itColor->second,
            BuildExportFrameBgra(rgba, tw, th, itColor->second->w, itColor->second->h, ExportFrameMode::Color));
        const bool okMatte = QueueExportFrame(itMatte->second,
            BuildExportFrameBgra(rgba, tw, th, itMatte->second->w, itMatte->second->h, ExportFrameMode::Matte));
        return okColor && okMatte;
    }

    void FinishFrameExport(const std::string& exportId,
                           std::function<void(const std::string&)> onDone) override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) { if (onDone) onDone(""); return; }
        std::shared_ptr<WinFrameExport> fx = it->second;
        _frameExports.erase(it);
        bool stalled;
        {
            std::lock_guard<std::mutex> lk(fx->mtx);
            stalled = fx->stalled;
            // Read by the worker after the queue drains; a stalled worker
            // (#845 W1) may never get there, so it is told here instead.
            if (!stalled) fx->onDone = std::move(onDone);
            fx->finishing = true;
        }
        fx->cv.notify_all();   // worker drains, finalizes (tmp+rename), posts onDone
        if (stalled && onDone) {
            auto alive = _alive;
            MainThreadQueue::Post([alive, onDone = std::move(onDone)]() { if (alive->load()) onDone(""); });
        }
    }

    void CancelFrameExport(const std::string& exportId) override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) return;
        std::shared_ptr<WinFrameExport> fx = it->second;
        _frameExports.erase(it);
        std::unique_lock<std::mutex> lk(fx->mtx);
        fx->cancelled = true;
        fx->cv.notify_all();   // worker aborts + deletes the tmp file (no onDone)
        // As on the Mac, the tmp file is gone when Cancel returns (#766 P2-13:
        // a bake stopped at the embed ceiling leaves no .part). The worker
        // finishes at most the frame it is encoding; the bound only guards a
        // wedged encoder, which still deletes the file when it returns. One
        // already found stalled (#845 W1) is not waited for at all.
        if (!fx->stalled) fx->cv.wait_for(lk, std::chrono::seconds(2), [&]{ return fx->tmpGone; });
    }

    FrameExportRoom FrameExportRoomFor(const std::string& exportId) override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) return FrameExportRoom::Failed;
        return ExportRoom(it->second);
    }

    // The temp file's size (#766 P2-13). The worker writes behind the appends,
    // so it trails them a little; tmpPath is fixed at creation.
    uint64_t FrameExportBytes(const std::string& exportId) const override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) return 0;
        // Through a handle: the size a path query returns comes from the
        // directory entry, which NTFS updates lazily while the writer's
        // handle is open. Attribute access shares with the writer.
        HANDLE h = CreateFileW(OsWidePath(it->second->tmpPath).c_str(), FILE_READ_ATTRIBUTES,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                               nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return 0;
        LARGE_INTEGER size{};
        const bool ok = GetFileSizeEx(h, &size) != 0;
        CloseHandle(h);
        return ok ? static_cast<uint64_t>(size.QuadPart) : 0;
    }

    bool FailDurationScansForTests(int n) override {
        if (n < 0) return false;
        SetDurationScanFailuresForTests(n);
        return true;
    }

    // TEST ONLY (#698/#699). The sink lives on the export's MTA worker, so the
    // worker ends it (after writing what is already queued) and reports back;
    // the exportId stays live, so the next Append / Finish meets a dead writer.
    bool FailFrameExportForTests(const std::string& exportId) override {
        auto it = _frameExports.find(exportId);
        if (it == _frameExports.end()) return false;
        std::shared_ptr<WinFrameExport> fx = it->second;
        std::unique_lock<std::mutex> lk(fx->mtx);
        if (fx->cancelled || fx->finishing || fx->writerFailed) return false;
        fx->failForTestsResult = 0;
        fx->failRequestedForTests = true;
        fx->cv.notify_all();
        const bool answered = fx->cv.wait_for(lk, std::chrono::seconds(10),
                                              [&]{ return fx->failForTestsResult != 0; });
        return answered && fx->failForTestsResult > 0;
    }

    // TEST ONLY (#845 W1). Every writer reads the delay at each write.
    bool StallFrameExportWritersForTests(int delayMs) override {
        SetFrameExportWriteDelayMsForTests(delayMs);
        return true;
    }
    // TEST ONLY (#1043): the next session's decode loop waits before its open.
    bool StallSessionOpenForTests(int ms) override {
        g_openStallMsForTests.store(std::max(0, ms));
        return true;
    }
    bool SetFrameExportStallLimitForTests(int ms) override {
        SetFrameExportStallLimitMsForTests(ms);
        return true;
    }

private:
    WinVideoSession* Find(const std::string& id) {
        auto it = _sessions.find(id);
        return it == _sessions.end() ? nullptr : it->second.get();
    }

    void StartSessionThreads(WinVideoSession* raw) {
        // Each exit wakes the loop: a retired session whose threads have both
        // returned is work for Tick (WantsTick), which reaps it. raw is not
        // touched after the store, which may let the main thread free it.
        raw->decodeThread = std::thread([raw]() { DecodeLoop(raw); raw->decodeExited.store(true); mainloop::Wake(); });
        if (!raw->audioSpecs.empty()) {
            raw->audioExited.store(false);
            raw->audioLive.store(true);
            raw->audioThread = std::thread([raw]() { AudioLoop(raw); raw->audioExited.store(true); mainloop::Wake(); });
        }
    }

    // Stop a session's threads WITHOUT waiting for them (#681). A decode thread
    // can be slow to reach its alive check - busy on a long decode, parked in a
    // live-request wait, or (as it was when it ran BELOW_NORMAL) starved under
    // full CPU load - and joining it here held the main thread for as long as
    // that lasted: 99.4 s measured for one Monitor closing. The session moves to
    // _retired, which owns it until both threads have returned;
    // ReapRetiredSessions joins them then, when join() is instant.
    void RetireSession(std::unique_ptr<WinVideoSession> s) {
        s->alive->store(false);
        // A mix loop still running until its next alive check goes silent now.
        s->masterVolume.store(0.0f);
        if (!s->textureId.empty()) {
            _textures->ReleaseTexture(s->textureId);
            s->textureId.clear();
        }
        _retired.push_back(std::move(s));
    }

    void ReapRetiredSessions() {
        for (auto it = _retired.begin(); it != _retired.end();) {
            WinVideoSession& s = **it;
            if (!s.decodeExited.load() || !s.audioExited.load()) { ++it; continue; }
            if (s.decodeThread.joinable()) s.decodeThread.join();
            if (s.audioThread.joinable()) s.audioThread.join();
            it = _retired.erase(it);
        }
    }

    // Engine teardown only (see the destructor). Bounded (#1094): a session
    // whose threads have not stopped a second past the audio read bound is
    // let go, threads and session both (never freed: they still use it), and
    // the count it returns keeps Media Foundation up for process exit.
    int JoinRetiredSessions() {
        const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(audioread::LimitMs() + 1000);
        int left = 0;
        for (auto& s : _retired) {
            auto exited = [&] { return s->decodeExited.load() && s->audioExited.load(); };
            while (!exited() && std::chrono::steady_clock::now() < until) std::this_thread::sleep_for(std::chrono::milliseconds(5));
            if (exited()) {
                if (s->decodeThread.joinable()) s->decodeThread.join();
                if (s->audioThread.joinable()) s->audioThread.join();
                continue;
            }
            fprintf(stderr, "[video] teardown: session %s's threads did not stop in time; leaving them for process exit (#1094)\n",
                    s->id.c_str());
            if (s->decodeThread.joinable()) s->decodeThread.detach();
            if (s->audioThread.joinable()) s->audioThread.detach();
            (void)s.release();
            left++;
        }
        _retired.clear();
        return left;
    }

    // Allocate a BGRA8 premultiplied D2D TARGET bitmap (so CopyFromMemory
    // updates it and ReadTextureData returns raw [B,G,R,A]). Refcount 1 on
    // return; RegisterTexture takes that ref, ReleaseTexture drops it.
    void* CreateSessionBitmap(int w, int h, bool transparent = false) {
        auto* d2d = static_cast<D2DRenderer*>(_renderer);
        if (!d2d || w <= 0 || h <= 0) return nullptr;
        ID2D1DeviceContext* ctx = d2d->GetD2DContext();
        if (!ctx) return nullptr;
        D2D1_BITMAP_PROPERTIES1 props = {};
        props.pixelFormat = D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,
                                              D2D1_ALPHA_MODE_PREMULTIPLIED);
        props.dpiX = 96.0f;
        props.dpiY = 96.0f;
        props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
        D2D1_SIZE_U size = { (UINT32)w, (UINT32)h };
        ID2D1Bitmap1* bm = nullptr;
        if (FAILED(ctx->CreateBitmap(size, nullptr, 0, props, &bm)) || !bm) return nullptr;
        // Initialize so a reader (e.g. gpu.readbackTexture in a poll) never sees
        // undefined content before the first Tick composites: opaque black, or
        // fully transparent for a preview session (#419 V2n - no black flash
        // over the checkerboard).
        std::vector<uint8_t> fill((size_t)w * h * 4, 0);
        if (!transparent) {
            for (size_t i = 3; i < fill.size(); i += 4) fill[i] = 255;
        }
        bm->CopyFromMemory(nullptr, fill.data(), (UINT32)w * 4);
        return bm;
    }

    bool EnsureMediaFoundation() {
        std::call_once(_mfOnce, [this]() {
            _mfStarted = SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL));
            if (!_mfStarted) {
                fprintf(stderr, "[video] MFStartup failed; video disabled\n");
            }
        });
        return _mfStarted;
    }

    // ── Proxy cache (W3) ─────────────────────────────────────────────────
    // Resolve (creating) the proxy cache dir: SetProxyCacheDir override, else
    // %LOCALAPPDATA%\DragonGround\Magerie\VideoProxies. LocalAppData (not
    // Roaming) is right - proxies are large + machine-specific (the analog of
    // Apple's Caches domain). The publisher-qualified "DragonGround\Magerie"
    // root deliberately sits OUTSIDE the Velopack install root
    // (%LOCALAPPDATA%\Magerie), which Velopack's uninstall/update removes
    // wholesale - co-locating the cache there risked wiping it on every update
    // and produced a "directory already exists" install prompt (#174 phase1).
    std::string ResolveProxyDir() {
        std::string dir = _proxyCacheDir;
        if (dir.empty()) {
            PWSTR local = nullptr;
            if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local)) && local) {
                std::string base = Narrow(local);
                CoTaskMemFree(local);
                dir = base + "\\DragonGround\\Magerie\\VideoProxies";
                // One-time migration of the pre-relocation cache. Both paths are
                // under %LOCALAPPDATA% (same volume), so the move is an atomic
                // metadata op. Best-effort: if it fails the old cache is left
                // intact and proxies simply regenerate at the new path.
                const std::string legacy = base + "\\Magerie\\VideoProxies";
                const std::wstring wlegacy = OsWidePath(legacy), wnew = OsWidePath(dir);
                const DWORD la = GetFileAttributesW(wlegacy.c_str());
                const DWORD na = GetFileAttributesW(wnew.c_str());
                if (la != INVALID_FILE_ATTRIBUTES && (la & FILE_ATTRIBUTE_DIRECTORY)
                        && na == INVALID_FILE_ATTRIBUTES) {
                    SHCreateDirectoryExW(nullptr, OsWidePath(base + "\\DragonGround\\Magerie").c_str(), nullptr);
                    MoveFileExW(wlegacy.c_str(), wnew.c_str(), MOVEFILE_COPY_ALLOWED);
                }
            }
        }
        if (!dir.empty()) SHCreateDirectoryExW(nullptr, OsWidePath(dir).c_str(), nullptr);
        return dir;
    }


    // ── Background jobs (proxy + export), shared cancel discipline ────────
    void CancelJob(uint64_t jobId) {
        std::shared_ptr<std::atomic<bool>> cancel;
        {
            std::lock_guard<std::mutex> lk(_jobsMutex);
            auto it = _jobs.find(jobId);
            if (it != _jobs.end()) cancel = it->second.cancel;
        }
        if (cancel) cancel->store(true);
    }
    void RemoveJob(uint64_t jobId) {
        std::lock_guard<std::mutex> lk(_jobsMutex);
        _jobs.erase(jobId);
    }

    IRenderer* _renderer = nullptr;
    TextureRegistry* _textures = nullptr;
    std::once_flag _mfOnce;
    bool _mfStarted = false;
    std::unordered_map<std::string, std::unique_ptr<WinVideoSession>> _sessions;
    // The playback clock override's last value Tick saw (SyncClockModeLocked).
    double _lastPlaybackClockMs = 0;
    // Destroyed or rebuilt sessions whose threads have not returned yet (#681).
    // Main thread only; reaped every Tick, joined only by the destructor.
    std::vector<std::unique_ptr<WinVideoSession>> _retired;
    uint64_t _nextSessionId = 1;

    // Sequential frame readers (baking, #440). Keyed by "framereader-N". The map
    // is main-thread only (Create / Read-dispatch / Close); each shared
    // WinFrameReader is co-owned by its detached MTA decode thread, so it stays
    // alive after Close erases it until the thread returns. Mirrors _frameExports.
    std::unordered_map<std::string, std::shared_ptr<WinFrameReader>> _frameReaders;
    uint64_t _nextFrameReaderId = 1;

    // Frame-export writers (Video Render bake, #419 V2). Keyed by "fx-N". The map
    // is main-thread-only (Create/Append/Finish/Cancel all run there); each shared
    // WinFrameExport is co-owned by its MTA worker (FrameExportWorker), so it stays
    // alive after Finish/Cancel erase it from the map until the worker returns.
    std::unordered_map<std::string, std::shared_ptr<WinFrameExport>> _frameExports;
    uint64_t _nextFrameExportId = 1;

    // Peaks and envelopes, answers only (#901): PeaksCacheKey / EnvelopeCacheKey.
    std::mutex _audioReadCacheMutex;
    std::unordered_map<std::string, std::vector<float>> _audioReadCache;

    // Both audio reads (#901). A hit lands on the next main turn (never
    // re-entering the binding). A miss decodes on its own thread, not the
    // shared TaskQueue: a full-file decode runs minutes on a long clip and
    // would starve the thumbnails, probes and image loads behind it (#419 V1d),
    // and at BELOW_NORMAL took 10.7 s under load (#681). `decode` never touches
    // the engine; the alive-guarded main turn caches only an answer, then delivers.
    void CachedAudioRead(const char* kind, const std::string& path, std::string key,
                         std::function<AudioRead(const std::atomic<bool>*)> decode,
                         std::function<void(AudioRead)> onDone) {
        if (!EnsureMediaFoundation()) {
            std::cerr << "[video] audio " << kind << ": Media Foundation startup failed for " << path << "\n";
            if (onDone) onDone(std::nullopt);
            return;
        }
        auto alive = _alive;
        {
            std::lock_guard<std::mutex> lk(_audioReadCacheMutex);
            auto it = _audioReadCache.find(key);
            if (it != _audioReadCache.end()) {
                MainThreadQueue::Post([alive, onDone = std::move(onDone), cached = it->second]() mutable {
                    if (alive->load() && onDone) onDone(std::move(cached));
                });
                return;
            }
        }
        WindowsVideoEngine* self = this;
        auto cb = std::make_shared<std::function<void(AudioRead)>>(std::move(onDone));
        std::thread([self, alive, key = std::move(key), decode = std::move(decode), cb,
                     tok = std::make_shared<MfWorkerToken>()]() {
            (void)tok;   // #683
            AudioRead read = decode(alive.get());
            MainThreadQueue::Post([self, alive, key, read = std::move(read), cb]() mutable {
                if (!alive->load()) return;   // engine torn down: skip cache + callback
                if (read) {
                    std::lock_guard<std::mutex> lk(self->_audioReadCacheMutex);
                    self->_audioReadCache[key] = *read;
                }
                if (*cb) (*cb)(std::move(read));
            });
        }).detach();
    }

    // Cache key by (path, size, mtime, bins) so a changed file re-decodes.
    // Content-addressed like PeaksCacheKey, with the window + rate + mode
    // folded in, so a channel costs ONE decode however many frames consume it
    // and a source re-encoded in place re-decodes. Mirrors the Apple twin.
    std::string EnvelopeCacheKey(const std::string& path, double startSec, double durationSec,
                                 double hz, int mode) {
        return PeaksCacheKey(path, 0) + "|env|" + std::to_string(startSec) + "|" +
               std::to_string(durationSec) + "|" + std::to_string(hz) + "|" + std::to_string(mode);
    }

    std::string PeaksCacheKey(const std::string& path, int maxBins) {
        WIN32_FILE_ATTRIBUTE_DATA fad = {};
        if (GetFileAttributesExW(OsWidePath(path).c_str(), GetFileExInfoStandard, &fad)) {
            unsigned long long size = ((unsigned long long)fad.nFileSizeHigh << 32) | fad.nFileSizeLow;
            unsigned long long mtime = ((unsigned long long)fad.ftLastWriteTime.dwHighDateTime << 32)
                                     | fad.ftLastWriteTime.dwLowDateTime;
            return path + "|" + std::to_string(size) + "|" + std::to_string(mtime) + "|" + std::to_string(maxBins);
        }
        return path + "|" + std::to_string(maxBins);
    }

    // Detached proxy/export threads capture `_alive` so their marshaled
    // completions no-op after this engine dies; each carries a cancel atomic.
    struct Job { std::shared_ptr<std::atomic<bool>> cancel; };
    std::shared_ptr<std::atomic<bool>> _alive = std::make_shared<std::atomic<bool>>(true);
    std::string _proxyCacheDir;  // "" -> LocalAppData\Magerie\VideoProxies
    std::mutex _jobsMutex;
    std::unordered_map<uint64_t, Job> _jobs;
    uint64_t _nextJobId = 1;
};

}  // namespace

std::unique_ptr<IVideoEngine> MakeWindowsVideoEngine(IRenderer* renderer, TextureRegistry* textures) {
    return std::make_unique<WindowsVideoEngine>(renderer, textures);
}

void InvalidateVideoOutputsForTests() {
    g_outputInvalidationsForTests.fetch_add(1);
}

void SetVideoOutputDeviceMissingForTests(bool missing) {
    g_outputDeviceMissingForTests.store(missing);
}

}  // namespace magerie
