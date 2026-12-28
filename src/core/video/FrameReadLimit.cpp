#include "video/FrameReadLimit.h"
#include <chrono>
#include <condition_variable>
#include <mutex>

namespace magerie::frameread {

namespace {
std::atomic<int> g_limitMs{0};
std::atomic<uint64_t> g_timedOut{0};
std::atomic<uint64_t> g_framesDecoded{0};
std::atomic<uint64_t> g_stallsEnded{0};
std::mutex g_stallMutex;
std::condition_variable g_stallCv;
int g_stallMs = 0;   // guarded by g_stallMutex
}

int LimitMs() {
    const int ms = g_limitMs.load(std::memory_order_relaxed);
    return ms > 0 ? ms : kDefaultLimitMs;
}

void WaitOutStallForTests(const std::function<bool()>& stop) {
    std::unique_lock<std::mutex> lock(g_stallMutex);
    if (g_stallMs == 0) return;
    struct Ended { ~Ended() { g_stallsEnded.fetch_add(1, std::memory_order_relaxed); } } ended;
    using namespace std::chrono;
    const auto until = steady_clock::now() + milliseconds(g_stallMs > 0 ? g_stallMs : 60000);
    // Poll `stop` too: a close or a timeout does not notify this cv.
    while (steady_clock::now() < until && !stop()) {
        if (g_stallMs == 0) return;   // released
        g_stallCv.wait_for(lock, milliseconds(20));
    }
}

std::string StallMessage(int limitMs) {
    const int s = (limitMs + 999) / 1000;
    return "the video decoder did not answer within " + std::to_string(s) + (s == 1 ? " second" : " seconds");
}

void CountTimedOut() { g_timedOut.fetch_add(1, std::memory_order_relaxed); }
uint64_t TimedOutCount() { return g_timedOut.load(std::memory_order_relaxed); }
void CountFrameDecoded() { g_framesDecoded.fetch_add(1, std::memory_order_relaxed); }
uint64_t FramesDecodedCount() { return g_framesDecoded.load(std::memory_order_relaxed); }
uint64_t StallsEndedCount() { return g_stallsEnded.load(std::memory_order_relaxed); }

void SetStallForTests(int ms) {
    { std::lock_guard<std::mutex> lock(g_stallMutex); g_stallMs = ms; }
    g_stallCv.notify_all();
}

void SetLimitForTests(int ms) { g_limitMs.store(ms > 0 ? ms : 0, std::memory_order_relaxed); }

} // namespace magerie::frameread
