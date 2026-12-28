#include "power/UserActivity.h"

#include <atomic>
#include <chrono>

namespace magerie {
namespace useractivity {

namespace {

using mainloop::Clock;

// The hold's end, in Clock nanoseconds (test offset included); 0 = none.
std::atomic<int64_t> g_untilNs{0};
std::atomic<int64_t> g_testOffsetNs{0};

// Main thread only.
bool g_held = false;
uint64_t g_begins = 0;
uint64_t g_ends = 0;

int64_t NowNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now().time_since_epoch()).count()
        + g_testOffsetNs.load();
}

}  // namespace

void Touch(int64_t holdMs) {
    const int64_t until = NowNs() + holdMs * 1000000;
    int64_t current = g_untilNs.load();
    while (current < until && !g_untilNs.compare_exchange_weak(current, until)) {
    }
    mainloop::Wake();
}

void Tick() {
    const int64_t until = g_untilNs.load();
    if (until != 0 && NowNs() < until) {
        if (!g_held) {
            PlatformBegin();
            g_held = true;
            g_begins++;
        }
        return;
    }
    if (g_held) {
        PlatformEnd();
        g_held = false;
        g_ends++;
    }
    // Clear an expired end; a Touch that raced in keeps its newer one.
    int64_t expired = until;
    if (expired != 0) g_untilNs.compare_exchange_strong(expired, 0);
}

std::optional<Clock::time_point> Deadline() {
    const int64_t until = g_untilNs.load();
    if (until == 0 && !g_held) return std::nullopt;
    // Back on the real clock: the loop sleeps on Clock::now().
    return Clock::time_point(std::chrono::duration_cast<Clock::duration>(
        std::chrono::nanoseconds(until - g_testOffsetNs.load())));
}

State GetState() {
    State s;
    s.held = g_held;
    s.begins = g_begins;
    s.ends = g_ends;
    const int64_t until = g_untilNs.load();
    if (until != 0) {
        const int64_t left = until - NowNs();
        s.msLeft = left > 0 ? left / 1000000 : 0;
    }
    return s;
}

void AdvanceTestClockMs(int64_t ms) {
    if (ms == 0) {
        g_testOffsetNs = 0;
    } else {
        g_testOffsetNs += ms * 1000000;
    }
}

}  // namespace useractivity
}  // namespace magerie
