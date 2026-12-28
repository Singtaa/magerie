#pragma once

// Paused live-filter retry (#455 follow-up): when the frame a PAUSED preview
// session shows missed its live budget (LivePreviewBudgetMs; the compositor
// drew the unfiltered source), the session asks for it again. A paused
// session recomposes only on a new frame or seek, and the 0.5 s cooldown
// never expires while the playhead stands, so a slow moment (a heavy filter,
// a busy machine) would leave it on the unfiltered image.
// Both platforms share the policy; each engine supplies its miss counter
// (bumped on a budget TIMEOUT only: a provider failure is an answer), its
// recompose, and the budget switch.
//
//   - The FIRST miss keeps the 66 ms preview budget and its fast unfiltered
//     fallback, so scrubbing stays quick. A retry runs under the PAUSED budget
//     (LivePausedBudgetMs, 1 s): 66 ms is a playback deadline, and nothing
//     waits on a paused frame, so a filter that always takes 100 ms lands on
//     the retry instead of missing forever.
//   - Only while paused. Playback recomposes every frame and its cooldown
//     expires with composition time; a miss seen while playing is retried
//     once the session pauses.
//   - Never under the playback clock override (PlaybackClockOverrideMs, the
//     demo recorder): a retry restarts the decode, and the recorder waits on
//     clockPending for every frame. The engines pass paused = false there.
//   - First retry 0.5 s after the miss is seen: the cooldown's window, in
//     wall time, so the #455 hysteresis holds (a seek inside the window
//     renders unfiltered without asking). A second, 1 s later.
//   - BOUNDED: when both retries miss even the paused budget, the session
//     gives up and lists the filter's ref in LiveFailedRefs, which keeps it
//     in GetLiveDegradedRefs: the timeline's "Can't keep up - Freeze?" stays
//     up for that clip instead of the session looping. A user seek or play
//     (or a new composition) starts over and clears the failure.

#include <algorithm>
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

class LiveRetryClock {
public:
    static constexpr double kFirstSec = 0.5;
    static constexpr int kMaxAttempts = 2;

    enum class Step { None, Retry, GiveUp };

    // `missGen`: the engine's count of budget timeouts for this session's
    // composition. `now`: any monotonic clock, in seconds.
    //   Retry:  clear the live cooldowns and compose the shown time again,
    //           under the paused budget (Retrying() is now true).
    //   GiveUp: the retries missed too; list the missed refs as failed.
    Step Next(uint64_t missGen, bool paused, double now) {
        if (_failed || missGen == _handledGen || !paused) {
            _dueAt = -1;   // nothing new, or the wait starts when it pauses
            return Step::None;
        }
        if (_attempts >= kMaxAttempts) {
            _failed = true;
            _handledGen = missGen;
            return Step::GiveUp;
        }
        if (_dueAt < 0) {
            _dueAt = now + _backoff;
            return Step::None;
        }
        if (now < _dueAt) return Step::None;
        _handledGen = missGen;
        _attempts++;
        _backoff *= 2.0;
        _dueAt = -1;
        return Step::Retry;
    }

    // A miss this clock has not answered yet (a retry or a give-up is still
    // to come), so the engine must keep ticking: Next() only runs in Tick.
    bool Pending(uint64_t missGen, bool paused) const {
        return paused && !_failed && missGen != _handledGen;
    }

    // A retry is under way: composites use the paused budget.
    bool Retrying() const { return _attempts > 0 && !_failed; }
    bool Failed() const { return _failed; }

    // A user seek or play: the next miss is a fresh slow moment.
    void Reset() {
        _dueAt = -1;
        _backoff = kFirstSec;
        _attempts = 0;
        _failed = false;
    }

private:
    uint64_t _handledGen = 0;
    double _dueAt = -1;
    double _backoff = kFirstSec;
    int _attempts = 0;
    bool _failed = false;
};

// Live filter refs whose paused retries gave up, by the session that gave up
// (any stable pointer). Engines add them to GetLiveDegradedRefs, so the
// degrade indicator stays up for as long as the failure stands. Cleared by the
// session on a seek, a play, a new composition and its teardown.
class LiveFailedRefs {
public:
    static LiveFailedRefs& Get() {
        static LiveFailedRefs instance;
        return instance;
    }
    void Set(const void* owner, std::vector<std::string> refs) {
        std::lock_guard<std::mutex> lock(_mx);
        if (refs.empty()) _byOwner.erase(owner);
        else _byOwner[owner] = std::move(refs);
    }
    void Clear(const void* owner) {
        std::lock_guard<std::mutex> lock(_mx);
        _byOwner.erase(owner);
    }
    // Appends each failed ref not already in `out`.
    void AppendTo(std::vector<std::string>& out) const {
        std::lock_guard<std::mutex> lock(_mx);
        for (const auto& [owner, refs] : _byOwner) {
            for (const std::string& r : refs) {
                if (std::find(out.begin(), out.end(), r) == out.end()) out.push_back(r);
            }
        }
    }

private:
    mutable std::mutex _mx;
    std::unordered_map<const void*, std::vector<std::string>> _byOwner;
};

}  // namespace magerie
