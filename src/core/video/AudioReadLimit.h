#pragma once

// The upper bound on one audio read of a playing session's mix (#1094). The
// Windows mix read each clip's sound with a synchronous ReadSample on its own
// thread, and a decoder that never answered held it inside the call: the
// sound stopped, a resume's clock waited for it, and the engine's teardown
// joined the mix for good. Past LimitMs() the read fails, that clip's sound
// ends there with a [video] line, and the session reports why
// (VideoSessionStatus::soundFailure). The Mac's sound is the system's own
// renderer, so only the Windows engine reads through this.
//
// The test seams make a read slow or stuck the way a stalled decoder is.

#include <cstdint>
#include <functional>
#include <string>

namespace magerie::audioread {

// The bound in ms: kDefaultLimitMs unless a test set another. A read takes
// milliseconds, and ~350 ms at worst under a 32-thread CPU hog (#776).
constexpr int kDefaultLimitMs = 2000;
int LimitMs();

// Read thread, before a read decodes: waits out a test stall (no-op
// normally). Returns early once `stop` says so.
void WaitOutStallForTests(const std::function<bool()>& stop);

// A play waits this long at most for its sound to start (#1099): past it the
// clock runs without the sound, and the sound joins it once it starts, so a
// slow decoder (one read up to the bound above) does not hold the picture at
// the start. Above every wait a healthy start makes: a resume
// takes 20-150 ms, a Mac session's first play 350-370 ms (the device starts),
// and a Windows resume just before the end of a loop waits up to 400 ms for
// the mix to reach the next pass (kPassMixLimit), so its clock never runs
// into the end and wraps by a seek.
constexpr int kSoundWaitMs = 500;

// The reason a session whose read hit the bound gives.
std::string StallMessage(int limitMs);

// Reads that gave up at the bound, since the process started.
void CountTimedOut();
uint64_t TimedOutCount();

// TEST ONLY: each read waits `ms` (> 0), is stuck until a later call with 0
// (< 0, a minute at most), or runs normally (0). Process-wide.
void SetStallForTests(int ms);
// TEST ONLY: the bound in ms; 0 restores kDefaultLimitMs.
void SetLimitForTests(int ms);
// TEST ONLY: reads inside the test stall now, so a test waits for one to be
// held instead of guessing how long a play takes to reach a read.
int StalledNowForTests();

} // namespace magerie::audioread
