#pragma once

// The upper bound on one sequential frame read (#1091), shared by the engines.
// A read decodes on a TaskQueue worker and blocks there (AVAssetReader's
// copyNextSampleBuffer on the Mac, the decode thread's mailbox on Windows); a
// decode that never returned held the worker, the reader and every read queued
// behind it for good. Past LimitMs() the read answers with no frame and a
// [video] line naming why, and its reader fails every later read at once.
//
// The test seams make a read slow or stuck the way a stalled decoder is.

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>

namespace magerie::frameread {

// The bound in ms: kDefaultLimitMs unless a test set another.
constexpr int kDefaultLimitMs = 10000;
int LimitMs();

// Worker, before a read decodes: waits out a test stall (no-op normally).
// Returns early once `stop` says so.
void WaitOutStallForTests(const std::function<bool()>& stop);

// The reason a reader that hit the bound gives for good (FrameReaderFailure).
std::string StallMessage(int limitMs);

// Reads that gave up at the bound, since the process started.
void CountTimedOut();
uint64_t TimedOutCount();

// Worker: one source frame came out of a sequential reader's decoder.
void CountFrameDecoded();
// Since the process started: source frames decoded, and test stalls that
// ended (a stall released, timed out or stopped).
uint64_t FramesDecodedCount();
uint64_t StallsEndedCount();

// TEST ONLY: each read waits `ms` (> 0), is stuck until a later call with 0
// (< 0, a minute at most), or runs normally (0). Process-wide.
void SetStallForTests(int ms);
// TEST ONLY: the bound in ms; 0 restores kDefaultLimitMs.
void SetLimitForTests(int ms);

} // namespace magerie::frameread
