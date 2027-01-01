#pragma once

// IVideoEngineTestHooks - what only the test suite asks of a video engine
// (#819 item 7). Kept out of IVideoEngine so the production interface is the
// production surface. An engine that supports any of it returns itself (or a
// helper) from IVideoEngine::TestHooks(); the defaults below are the answers of
// an engine that supports none of it, which is what the tests then skip on.
// Reached only from the magerie.video._*ForTests bindings (VideoBindings.cpp).

#include "video/LoweredComposition.h"

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

class IVideoEngineTestHooks {
public:
    virtual ~IVideoEngineTestHooks() = default;

    // TEST ONLY (#768): post one live filter request for `ref` from a
    // background thread, as a compositor would, with a budget and an owner
    // that is alive or already gone. A request nobody waits for (its budget
    // timed out before the main thread reached it, or its owner is gone) must
    // never reach the provider. LiveRequestsDroppedForTests counts the
    // requests dropped that way, process-wide.
    virtual bool PostLiveRequestForTests(const std::string& ref, int budgetMs, bool ownerAlive) {
        (void)ref; (void)budgetMs; (void)ownerAlive; return false;
    }
    virtual uint64_t LiveRequestsDroppedForTests() const { return 0; }
    // TEST ONLY (#768): live requests for `ref` posted and not yet taken by
    // the main thread (queued behind it).
    virtual int LiveRequestsQueuedForTests(const std::string& ref) const { (void)ref; return 0; }

    // TEST ONLY (#1494): once `afterFrames` more frames are decoded, every
    // sequential frame read (ReadFrameUpTo) fails the way a reader the system
    // failed does; < 0 stops that. Process-wide. False where the engine cannot
    // simulate it (the test then skips).
    virtual bool FailFrameReadsForTests(int afterFrames) { (void)afterFrames; return false; }
    // TEST ONLY (#698): end the platform writer underneath a still-open export,
    // the way an encoder failure does mid-bake, and keep the exportId live so
    // the next Append / Finish meets a dead writer. Returns false where the
    // engine cannot simulate it (the test then skips).
    virtual bool FailFrameExportForTests(const std::string& exportId) { (void)exportId; return false; }
    // TEST ONLY (#901): the next `n` container duration scans (the fallback
    // when the file reports duration 0) fail at open; 0 disarms. False where
    // the engine has no such scan.
    virtual bool FailDurationScansForTests(int n) { (void)n; return false; }
    // TEST ONLY (#845 W1): make every frame export's writer slow or stuck,
    // the way an encoder that stalls inside a write is: each write first
    // waits `delayMs` (> 0), or waits until a later call releases it with 0
    // (< 0, at most a minute). Process-wide, so a test can release a writer
    // whose export Finish or Cancel already let go of. Returns false where
    // the engine cannot simulate it (the test then skips).
    virtual bool StallFrameExportWritersForTests(int delayMs) { (void)delayMs; return false; }
    // TEST ONLY (#845 W1): the stall limit (ms) FrameExportRoomFor and a
    // full queue's append use, process-wide; 0 restores the default.
    // Returns false where the engine has no stall limit.
    virtual bool SetFrameExportStallLimitForTests(int ms) { (void)ms; return false; }
    // TEST ONLY (#1043): the next session to open waits `ms` before it opens
    // its video readers, the way a loaded machine makes an open slow; 0
    // disarms. False where the engine cannot simulate it (the test then skips).
    virtual bool StallSessionOpenForTests(int ms) { (void)ms; return false; }
    // TEST ONLY (#1476): the next `n` frame reads of the playback sessions
    // fail, the way a reader the system failed does; < 0 every one, 0
    // disarms. False where the engine cannot simulate it (the test then skips).
    virtual bool FailSessionReadsForTests(int n) { (void)n; return false; }
    // TEST ONLY (#1336): a playback session's sound feeds alive now,
    // process-wide; -1 where the engine does not count them (the test then
    // skips). A destroyed session's feed must go with it.
    virtual int LiveAudioFeedsForTests() const { return -1; }
    // TEST ONLY (#819): parse and lower a descriptor the way a session or an
    // export would (useProxies as for a session), into the shared model, then
    // NormalizeLowered. False where the engine has no parser.
    virtual bool LowerDescriptorForTests(const std::string& json, bool useProxies, LoweredComposition& out) {
        (void)json; (void)useProxies; (void)out; return false;
    }

    // TEST ONLY (#683): what engine teardowns did about platform decode workers
    // still in flight. Process-wide, so the engine that replaced a torn-down one
    // reports what its predecessor's destructor did. `supported` is false where
    // the engine does not track its detached workers (the test then skips).
    struct TeardownStatsForTests {
        bool supported = false;
        int teardowns = 0;            // engine destructors run so far
        int lastInFlightAtStart = 0;  // detached workers alive when the last teardown began
        int shutdownsWhileBusy = 0;   // platform media shut down with a worker still inside it
        int shutdownsSkipped = 0;     // teardowns that left it up because workers outlived the wait
        double lastWaitMs = 0;        // how long the last teardown waited for its workers
        int sessionsLeft = 0;         // playback sessions whose threads outlived the teardown's bound (#1094)
    };
    virtual TeardownStatsForTests GetTeardownStatsForTests() const { return {}; }

    // TEST ONLY: a mix running behind at a pause. While `frames` >= 0, each
    // sound output that fades out (a pause, a seek, a teardown) finds only
    // that many frames mixed ahead of what it has written, the rest held
    // back as when a decode stalls (for 10 ms, or less when the queued audio
    // would not cover that), and each session's last
    // fade-out is recorded (GetLastOutputFadeForTests); -1 turns both off.
    // False where the engine mixes no sound of its own (the test then skips).
    virtual bool HoldOutputMixAtFadeForTests(int frames) { (void)frames; return false; }
    // The session's last recorded fade-out: the frames it
    // wrote, the full fade length, the output rate, the output's mono
    // samples from 20 ms before the fade through its end, the frames mixed
    // ahead when the fade began, and the audio queued on the device then.
    // `supported` is false when there is none.
    struct OutputFadeForTests {
        bool supported = false;
        int frames = 0;
        int fadeFrames = 0;
        int rate = 0;
        std::vector<float> samples;
        int mixedAtFade = -1;
        int queuedMs = 0;
        // How many fades the session has recorded, this one included: a new
        // fade moves it even when its samples repeat the last one's (#1039).
        int seq = 0;
    };
    virtual OutputFadeForTests GetLastOutputFadeForTests(const std::string& sessionId) const {
        (void)sessionId; return {};
    }
    // TEST ONLY (#776): how the session's sound output has kept its device
    // fed while playing, since the session opened or the last read with
    // `reset`: the output thread's wakes, the wakes that found the device's
    // queue empty (it ran out: a dropout), the wakes more than two device
    // periods after the one before (late), the writes the mix could not
    // fill (it was behind), the longest time between two wakes and the
    // least audio queued at one; the mix's slowest 10 ms chunk and the
    // chunks that took longer than that to mix. And whether the output and
    // the mix thread run at MMCSS priority, and whether the platform's media
    // work queues do now (process-wide: while any session's sound output is
    // open, paused or playing).
    // `supported` is false where the engine has no output thread of its own
    // (the test then skips).
    struct OutputStatsForTests {
        bool supported = false;
        int64_t wakes = 0;
        int64_t dryWakes = 0;
        int64_t lateWakes = 0;
        int64_t shortWrites = 0;
        int64_t maxGapUs = 0;
        int64_t minQueuedUs = -1;
        int64_t periodUs = 0;
        int64_t mixChunkMaxUs = 0;
        int64_t mixChunksSlow = 0;
        bool mmcssOutput = false;
        bool mmcssMix = false;
        bool mmcssMediaQueues = false;
    };
    virtual OutputStatsForTests GetOutputStatsForTests(const std::string& sessionId, bool reset) {
        (void)sessionId; (void)reset; return {};
    }
    // TEST ONLY (#1536): the proxy jobs' workers now, the most at once since
    // the engine started or the last read with `resetPeak`, and the jobs that
    // wait their turn. `supported` is false where every job starts at once
    // (macOS).
    struct ProxyJobsForTests {
        bool supported = false;
        int working = 0;
        int peak = 0;
        int waiting = 0;
    };
    virtual ProxyJobsForTests GetProxyJobsForTests(bool resetPeak) { (void)resetPeak; return {}; }
    // TEST ONLY: how many times a clip's frame decode has repositioned its
    // reader (a seek) since the engine started, across preview and export.
    // -1 where frames are not decoded by seek-and-read-forward (macOS).
    virtual int64_t ClipDecodeSeeksForTests() const { return -1; }
    // TEST ONLY (#1053): clip decode readers opened (a matte counts its own)
    // since the engine started, across preview and export. -1 on macOS.
    virtual int64_t ClipReaderOpensForTests() const { return -1; }
    // TEST ONLY (#1052): the video input of the next composition exports,
    // system memory (true) or GPU surfaces where the engine has them (false,
    // the default); and how many frames the last one wrote as GPU surfaces
    // (-1 where the engine has no such input).
    virtual void SetExportMemoryInputForTests(bool memory) { (void)memory; }
    virtual int64_t ExportSurfaceFramesForTests() const { return -1; }
    // TEST ONLY (#1052): frames the last composition export composed on the
    // GPU (-1 where the engine has no GPU export compositor).
    virtual int64_t ExportGpuFramesForTests() const { return -1; }
    // TEST ONLY (#800): where a looping clip's join head was loaded since the
    // engine started, at the mix's open or lazily from inside the mix, what
    // the open's preload cost (last and slowest, microseconds), and the
    // slowest mix chunk that crossed a wrap. `supported` false where the
    // engine mixes no sound of its own (macOS).
    struct JoinHeadStatsForTests {
        bool supported = false;
        int64_t loadsAtOpen = 0;
        int64_t loadsInMix = 0;
        int64_t preloadLastUs = -1;
        int64_t preloadMaxUs = -1;
        int64_t wrapChunkMaxUs = -1;
        // Seeks a clip's own reader made into its file's last 100 ms (#1094).
        int64_t clipTailSeeks = 0;
    };
    virtual JoinHeadStatsForTests GetJoinHeadStatsForTests() const { return {}; }
    // TEST ONLY: a clip's sound as the engine's own mix reads it, left
    // channel, `frames` frames at `rate` from `fromSec` into the file, read
    // from a fresh position there (a play or a resume); `reference` reads
    // the platform decoder's own resampled output instead. Empty where the
    // engine mixes no sound of its own (macOS).
    virtual std::vector<float> ClipSoundForTests(const std::string& path, int rate, double fromSec, int frames, bool reference) {
        (void)path; (void)rate; (void)fromSec; (void)frames; (void)reference; return {};
    }
    // TEST ONLY (#787): the engine's own mix of one clip that fills a pass of
    // `clipSec`, left channel, `frames` frames at `rate` from `fromSec` (a
    // play or a resume there), looping or not: across a loop wrap when
    // `loop`, through the very step the output's mix takes. Empty where the
    // engine mixes no sound of its own (macOS).
    virtual std::vector<float> MixSoundForTests(const std::string& path, int rate, double clipSec, double fromSec, int frames, bool loop) {
        (void)path; (void)rate; (void)clipSec; (void)fromSec; (void)frames; (void)loop; return {};
    }
    // TEST ONLY (#975): what a session's playback-clock frame waits on, as
    // numbers the engine names after its own state (the clock's frame, the
    // one in the texture, the newest decoded, the frames queued between, the
    // reader's state). A diagnostic, not a contract: the names differ by
    // platform. False for an unknown session, and where the engine reports
    // nothing.
    using ClockDiagForTests = std::vector<std::pair<std::string, double>>;
    virtual bool GetClockDiagForTests(const std::string& sessionId, ClockDiagForTests& out) {
        (void)sessionId; (void)out; return false;
    }
    // TEST ONLY (#1052): what a session's composites cost, since it opened or
    // the last read with `reset`: composites and their wall time, and per
    // track the frames read from the decoder and the frames taken off it (a
    // CPU copy or a GPU texture copy; a matte's included in both), the wall
    // time in those reads, and the time compositing that lane (GPU time on a
    // GPU compositor). False for an unknown session, and where the engine
    // reports nothing.
    struct LaneCostForTests {
        int track = 0;
        int64_t reads = 0;
        int64_t copies = 0;
        double readMs = 0;
        double blitMs = 0;
    };
    struct ComposeCostForTests {
        int64_t composites = 0;
        int64_t gpuComposites = 0;   // of them, the ones a GPU compositor drew
        double composeMs = 0;
        int64_t liveCpuHops = 0;     // live filter and transition frames moved through CPU memory
        // Composites the Monitor showed, those that reached its texture
        // through CPU memory (a readback and an upload), and the main
        // thread's ms putting them there.
        int64_t shows = 0;
        int64_t cpuShows = 0;
        double showMs = 0;
        // Composites drawn into the frame the Monitor took last: that draw
        // waits on the GPU for the renderer's copy out of it.
        int64_t hotFrames = 0;
        // Composites whose thread waited for the GPU to finish them, to time
        // their lanes.
        int64_t gpuWaits = 0;
        std::vector<LaneCostForTests> lanes;
    };
    virtual bool GetLaneCostForTests(const std::string& sessionId, bool reset, ComposeCostForTests& out) {
        (void)sessionId; (void)reset; (void)out; return false;
    }
};

} // namespace magerie
