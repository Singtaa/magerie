#include "runtime/MainLoop.h"

#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <thread>
#include <vector>

namespace magerie {
namespace mainloop {

namespace {

// The handler is installed once on the main thread before producers run, but
// Wake() may race a late install or a teardown, so it is read under a mutex.
// Wake() takes that mutex only on the false -> true edge of the flag, so a
// burst of posts costs one lock.
std::mutex g_handlerMx;
std::function<void()> g_handler;
std::atomic<bool> g_wakePending{false};
std::atomic<bool> g_forcePausedForTests{false};
std::atomic<bool> g_suppressVsyncForTests{false};
// Clock ticks (steady_clock) until which the frame-latency wait is held; 0: none.
std::atomic<int64_t> g_latencyHoldUntil{0};
std::atomic<uint64_t> g_latencyHeldSteps{0};

// Stall detector
// All of it lives in one heap object that is never freed: the checker thread
// is detached for the life of the process, so its state must outlive static
// destruction at exit.
struct Probe {
    int id;
    const char* name;   // a string literal (RegisterPendingProbe)
    std::function<bool()> hasPending;
    Clock::time_point pendingSince{};
    bool pending = false;
    bool reported = false;   // one report per continuous stall
    bool anyTime = false;    // sampled while the driver runs too
};
struct Detector {
    std::mutex probeMx;
    std::vector<Probe> probes;
    std::atomic<bool> driverPaused{false};
    std::atomic<int> stallCount{0};
    std::atomic<const char*> lastStallName{nullptr};
    std::atomic<int> lastStallMs{0};
    std::atomic<bool> onFlag{false};
    std::mutex mx;
    std::condition_variable cv;
    int nextProbeId = 1;    // guarded by probeMx
    bool started = false;   // guarded by mx
    bool on = false;        // guarded by mx
};
Detector& D() {
    static Detector* d = new Detector;   // never freed (see above)
    return *d;
}

constexpr auto kSamplePeriod = std::chrono::milliseconds(50);
constexpr auto kStallAfter = std::chrono::milliseconds(200);

void SampleProbes() {
    Detector& d = D();
    const auto now = Clock::now();
    const bool paused = d.driverPaused.load();
    std::lock_guard<std::mutex> lock(d.probeMx);
    for (Probe& p : d.probes) {
        const bool pending = (paused || p.anyTime) && p.hasPending && p.hasPending();
        if (!pending) {
            p.pending = false;
            p.reported = false;
            continue;
        }
        if (!p.pending) {
            p.pending = true;
            p.pendingSince = now;
            continue;
        }
        const auto age = now - p.pendingSince;
        if (!p.reported && age > kStallAfter) {
            p.reported = true;
            const int ms = (int)std::chrono::duration_cast<std::chrono::milliseconds>(age).count();
            d.stallCount++;
            d.lastStallName.store(p.name);
            d.lastStallMs.store(ms);
            std::fprintf(stderr, "[FRAME-STALL] %s pending %d ms while %s\n", p.name, ms, paused ? "paused" : "running");
        }
    }
}

void DetectorLoop() {
    Detector& d = D();
    std::unique_lock<std::mutex> lock(d.mx);
    for (;;) {
        // Sleeps on the cv while off, so a disabled detector costs nothing.
        d.cv.wait(lock, [&] { return d.on; });
        lock.unlock();
        SampleProbes();
        std::this_thread::sleep_for(kSamplePeriod);
        lock.lock();
    }
}

const bool s_frameDiagEnv = [] {
    const char* e = std::getenv("MAGERIE_FRAME_DIAG");
    return e && *e && e[0] != '0';
}();

}  // namespace

void SetWakeHandler(std::function<void()> handler) {
    std::lock_guard<std::mutex> lock(g_handlerMx);
    g_handler = std::move(handler);
    if (s_frameDiagEnv && g_handler) EnableStallDetector(true);
}

void Wake() {
    // Only the first wake after a ConsumeWake() reaches the handler; the rest
    // find the flag already set and return.
    if (g_wakePending.exchange(true, std::memory_order_acq_rel)) return;
    std::lock_guard<std::mutex> lock(g_handlerMx);
    if (g_handler) g_handler();
}

bool ConsumeWake() {
    return g_wakePending.exchange(false, std::memory_order_acq_rel);
}

int RegisterPendingProbe(const char* name, std::function<bool()> hasPending, bool anyTime) {
    Detector& d = D();
    std::lock_guard<std::mutex> lock(d.probeMx);
    Probe p;
    p.id = d.nextProbeId++;
    p.name = name;
    p.hasPending = std::move(hasPending);
    p.anyTime = anyTime;
    d.probes.push_back(std::move(p));
    return d.probes.back().id;
}

void UnregisterPendingProbe(int id) {
    // Under probeMx, which SampleProbes holds while it calls a probe, so once
    // this returns no sample is still reading the owner's queue.
    Detector& d = D();
    std::lock_guard<std::mutex> lock(d.probeMx);
    for (size_t i = 0; i < d.probes.size(); ++i) {
        if (d.probes[i].id == id) { d.probes.erase(d.probes.begin() + (long)i); return; }
    }
}

static std::atomic<uint64_t> g_driverStarts{0};

void SetDriverPaused(bool paused) {
    if (D().driverPaused.exchange(paused) && !paused) g_driverStarts.fetch_add(1, std::memory_order_relaxed);
}

void ReportStall(const char* name, int ms) {
    Detector& d = D();
    d.stallCount++;
    d.lastStallName.store(name);
    d.lastStallMs.store(ms);
    std::fprintf(stderr, "[FRAME-STALL] %s %d ms\n", name, ms);
}

StallReport Stalls() {
    Detector& d = D();
    StallReport r;
    r.count = d.stallCount.load();
    r.lastName = d.lastStallName.load();
    r.lastMs = d.lastStallMs.load();
    return r;
}

void SetForcePausedForTests(bool on) {
    g_forcePausedForTests.store(on);
    Wake();   // the loop re-reads it now, not at its next deadline
}

bool ForcePausedForTests() {
    return g_forcePausedForTests.load();
}

void SetSuppressVsyncForTests(bool on) {
    g_suppressVsyncForTests.store(on);
    Wake();
}

bool SuppressVsyncForTests() {
    return g_suppressVsyncForTests.load();
}

void HoldFrameLatencyWaitForTests(int ms) {
    const auto until = Clock::now() + std::chrono::milliseconds(ms > 0 ? ms : 0);
    g_latencyHoldUntil.store(ms > 0 ? until.time_since_epoch().count() : 0);
}

bool FrameLatencyWaitHeldForTests() {
    const int64_t until = g_latencyHoldUntil.load();
    return until != 0 && Clock::now().time_since_epoch().count() < until;
}

void NoteFrameLatencyWaitHeldForTests() {
    g_latencyHeldSteps.fetch_add(1);
}

uint64_t FrameLatencyHeldStepsForTests() {
    return g_latencyHeldSteps.load();
}

void EnableStallDetector(bool on) {
    Detector& d = D();
    {
        std::lock_guard<std::mutex> lock(d.mx);
        d.on = on;
        d.onFlag.store(on);
        if (on && !d.started) {
            d.started = true;
            std::thread(DetectorLoop).detach();   // process lifetime; sleeps while off
        }
    }
    d.cv.notify_all();
}

namespace {
std::atomic<uint64_t> g_vsyncDelivered{0};
std::atomic<Clock::rep> g_vsyncLastAt{0};
std::atomic<uint64_t> g_vsyncBinds{0};
std::atomic<uint64_t> g_vsyncWatchdog{0};
std::atomic<bool> g_vsyncWatchdogOn{true};
std::function<void()> g_breakSource;    // under g_screenSimMx
std::function<void()> g_simulateSleep;  // under g_screenSimMx
std::function<void()> g_simulateWake;   // under g_screenSimMx
std::mutex g_screenSimMx;
std::function<void()> g_screenSim;
}  // namespace

void NoteVsyncDelivered() {
    g_vsyncLastAt.store(Clock::now().time_since_epoch().count(), std::memory_order_relaxed);
    g_vsyncDelivered.fetch_add(1, std::memory_order_release);
}
void NoteVsyncSourceBound() { g_vsyncBinds.fetch_add(1, std::memory_order_relaxed); }

VsyncStats VsyncStatsForTests() {
    VsyncStats s;
    s.delivered = g_vsyncDelivered.load(std::memory_order_acquire);
    if (s.delivered > 0) {
        const Clock::duration last(g_vsyncLastAt.load(std::memory_order_relaxed));
        s.sinceMs = std::chrono::duration<double, std::milli>(Clock::now().time_since_epoch() - last).count();
    }
    s.starts = g_driverStarts.load(std::memory_order_relaxed);
    s.binds = g_vsyncBinds.load(std::memory_order_relaxed);
    s.watchdogRebuilds = g_vsyncWatchdog.load(std::memory_order_relaxed);
    return s;
}

void NoteVsyncWatchdogRebuild() { g_vsyncWatchdog.fetch_add(1, std::memory_order_relaxed); }

void SetVsyncSourceTestHooks(std::function<void()> breakSource, std::function<void()> simulateSleep,
                             std::function<void()> simulateWake) {
    std::lock_guard<std::mutex> lock(g_screenSimMx);
    g_breakSource = std::move(breakSource);
    g_simulateSleep = std::move(simulateSleep);
    g_simulateWake = std::move(simulateWake);
}

bool SimulateDisplaySleepForTests() {
    std::function<void()> fn;
    {
        std::lock_guard<std::mutex> lock(g_screenSimMx);
        fn = g_simulateSleep;
    }
    if (!fn) return false;
    fn();
    return true;
}

bool BreakVsyncSourceForTests() {
    std::function<void()> fn;
    {
        std::lock_guard<std::mutex> lock(g_screenSimMx);
        fn = g_breakSource;
    }
    if (!fn) return false;
    fn();
    return true;
}

bool SimulateDisplayWakeForTests() {
    std::function<void()> fn;
    {
        std::lock_guard<std::mutex> lock(g_screenSimMx);
        fn = g_simulateWake;
    }
    if (!fn) return false;
    fn();
    return true;
}

void SetVsyncWatchdogEnabledForTests(bool on) { g_vsyncWatchdogOn.store(on); }
bool VsyncWatchdogEnabled() { return g_vsyncWatchdogOn.load(); }

void SetScreenChangeSimulator(std::function<void()> simulate) {
    std::lock_guard<std::mutex> lock(g_screenSimMx);
    g_screenSim = std::move(simulate);
}

namespace {
std::mutex g_asleepProbeMx;
std::function<int()> g_asleepProbe;
}  // namespace

void SetDisplayAsleepProbe(std::function<int()> probe) {
    std::lock_guard<std::mutex> lock(g_asleepProbeMx);
    g_asleepProbe = std::move(probe);
}

int DisplayAsleepForTests() {
    std::function<int()> probe;
    {
        std::lock_guard<std::mutex> lock(g_asleepProbeMx);
        probe = g_asleepProbe;
    }
    return probe ? probe() : -1;
}

bool SimulateScreenChangeForTests() {
    std::function<void()> sim;
    {
        std::lock_guard<std::mutex> lock(g_screenSimMx);
        sim = g_screenSim;
    }
    if (!sim) return false;
    sim();
    return true;
}

namespace {
std::mutex g_osPostMx;
OSMainQueuePost g_osPost;
}  // namespace

void SetOSMainQueuePost(OSMainQueuePost post) {
    std::lock_guard<std::mutex> lock(g_osPostMx);
    g_osPost = std::move(post);
}

bool PostToOSMainQueueForTests(std::function<void()> fn) {
    std::lock_guard<std::mutex> lock(g_osPostMx);
    if (!g_osPost) return false;
    g_osPost(std::move(fn));
    return true;
}

bool StallDetectorOn() {
    return D().onFlag.load();
}

}  // namespace mainloop
}  // namespace magerie
