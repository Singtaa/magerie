// UserActivity - keep the OS from throttling Magerie while an agent drives it.
//
// macOS App Nap demotes a backgrounded app to priority 4 within about a
// minute. Measured on a 160-node board (#793's A/B): an agent
// moveNodes took 113 ms backgrounded and 48-63 ms awake, and every gesture ran
// 2-4x slower. An agent works while the person is in another app (a terminal),
// which is exactly the backgrounded case. So the agent server holds a
// user-initiated activity from its first request until kHoldMs after the last
// one. Not while a client is merely connected: an agent can stay connected
// and idle for hours, and an idle board must cost what it costs without one
// (an open SSE stream is one request, so it holds for kHoldMs only).
//
// Threads: Touch is called on the HTTP worker thread, just before a request
// is queued, and only moves an atomic deadline and wakes the main loop. The platform calls happen on the main
// thread alone, in Tick, idempotently around one held flag.
#pragma once

#include "runtime/MainLoop.h"

#include <cstdint>
#include <optional>

namespace magerie {
namespace useractivity {

constexpr int64_t kHoldMs = 30000;

// Any thread. Moves the hold's end to now + holdMs (never earlier than it is)
// and wakes the main loop. Never calls the platform.
void Touch(int64_t holdMs = kHoldMs);

// Main thread: begins the platform activity when a hold is pending and none
// is held, ends it once the hold's end has passed. Run by the agent server
// before it dispatches a batch (so a request is served under the hold) and by
// App::Update / App::Service each pass (so a lapsed hold ends).
void Tick();

// Main thread. When the loop must next run Tick: the hold's end while one is
// pending or held, nullopt otherwise (folded into App::NextDeadline, so an
// idle loop still wakes once to release the hold).
std::optional<mainloop::Clock::time_point> Deadline();

struct State {
    bool held = false;
    uint64_t begins = 0;
    uint64_t ends = 0;
    int64_t msLeft = -1;   // until the hold ends; -1 when none is pending
};
State GetState();

// Tests: move this module's clock forward by `ms` (0 resets the offset).
void AdvanceTestClockMs(int64_t ms);

// One implementation per platform (AppleUserActivity.mm,
// WindowsUserActivity.cpp). Main thread only; Tick calls them at most once
// per hold.
void PlatformBegin();
void PlatformEnd();

}  // namespace useractivity
}  // namespace magerie
