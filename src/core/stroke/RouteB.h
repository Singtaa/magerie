#pragma once

// Route B timing (#770 P2): js/src/brush/routeB/ ported line for line,
// byte-exact against the dab-stream oracle's routeb tree. Header-only
// templates, independent of the coordinator's private dab types:
//
//   RefireSchedule<P>  RefireSchedule.ts: one queue of births (key = the dab's
//                      sample time) and release slices, plus the 60 Hz grid.
//                      At G(k) = t0 + (k * 1000) / 60 the owner evaluates
//                      R(k), newest dab first; it is cut into 12 contiguous
//                      slices, slice j holding items ceil(j * n / 12) up to
//                      ceil((j + 1) * n / 12) (slice 0 is never empty), keyed
//                      at S(12k + j), S(m) = t0 + (m * 1000) / 720. Equal keys
//                      run slices, then births, then emission order; an
//                      evaluation runs before any event at or after its
//                      instant.
//   RouteBStroke<P>    RouteBStroke.ts: one stroke's schedule, the input
//                      watermark, the cap, and the pause barrier.
//
// Design and why each rule: docs/native-stroke-engine.md § "Route B timing".

#include "JsMath.h"

#include <cstddef>
#include <cstdint>
#include <deque>
#include <limits>
#include <optional>
#include <utility>
#include <vector>

namespace magerie::stroke {

// JS REFIRE_GRID_HZ / REFIRE_SLICES / ROUTE_B_WATERMARK_LAG_MS (L: two grid
// periods, 33.3 ms; input delivered within L minus one frame commits the same
// stream on every display).
constexpr double kRefireGridHz = 60;
constexpr size_t kRefireSlices = 12;
constexpr double kRouteBWatermarkLagMs = (2 * 1000.0) / kRefireGridHz;

template <typename P>
class RefireSchedule {
public:
    explicit RefireSchedule(double t0) : _t0(t0) {}

    double t0() const { return _t0; }

    // G(k): grid instant k on the stroke clock (ms), from k, never accumulated.
    double GridTime(double k) const { return _t0 + (k * 1000) / kRefireGridHz; }

    // S(m): release instant m on the 720 Hz sub-grid (ms). S(12k) == G(k) bit
    // for bit: both are the correctly rounded quotient of the same rational.
    double ReleaseTime(double m) const {
        return _t0 + (m * 1000) / (kRefireGridHz * static_cast<double>(kRefireSlices));
    }

    // Queued births and slices not yet run.
    size_t pending() const { return _queue.size(); }

    // Queue one birth fire at its sample time.
    void Birth(double key, P item) {
        Entry e;
        e.key = key;
        e.rank = Rank::Birth;
        e.seq = _seq++;
        e.items.push_back(std::move(item));
        Insert(std::move(e));
    }

    // Run, in order, every evaluation and queued event with a key up to
    // `limit` (inclusive or strict). `evaluate(k, g)` returns R(k) as a
    // std::vector<P>, newest dab first; `fire(const P&)` fires one item.
    template <typename Evaluate, typename Fire>
    void Run(double limit, bool inclusive, Evaluate&& evaluate, Fire&& fire) {
        RunImpl(limit, inclusive, &evaluate, fire);
    }

    // Run, in order, every queued event with a key up to `limit`, with no
    // evaluation (the pen-down birth at beginStroke).
    template <typename Fire>
    void RunQueued(double limit, bool inclusive, Fire&& fire) {
        RunImpl(limit, inclusive, static_cast<NoEvaluate*>(nullptr), fire);
    }

    // Run everything queued, in order, with no further evaluation: a
    // barrier's flush.
    template <typename Fire>
    void Drain(Fire&& fire) {
        RunQueued(std::numeric_limits<double>::infinity(), true, fire);
    }

private:
    enum class Rank : int { Slice = 0, Birth = 1 };
    struct Entry {
        double key = 0;
        Rank rank = Rank::Birth;
        uint64_t seq = 0;
        std::vector<P> items;
    };
    struct NoEvaluate {
        std::vector<P> operator()(double, double) const { return {}; }
    };

    template <typename Evaluate, typename Fire>
    void RunImpl(double limit, bool inclusive, Evaluate* evaluate, Fire& fire) {
        auto within = [&](double key) { return inclusive ? key <= limit : key < limit; };
        for (;;) {
            const Entry* head = _queue.empty() ? nullptr : &_queue.front();
            if (evaluate) {
                const double g = GridTime(_nextK);
                if (within(g) && (!head || g <= head->key)) {
                    Release(_nextK, (*evaluate)(_nextK, g));
                    _nextK++;
                    continue;
                }
            }
            if (!head || !within(head->key)) return;
            Entry e = std::move(_queue.front());
            _queue.pop_front();
            for (const P& item : e.items) fire(item);
        }
    }

    void Release(double k, std::vector<P> items) {
        const size_t n = items.size();
        for (size_t j = 0; j < kRefireSlices; j++) {
            // ceil(m / 12) in integers: floor((m + 11) / 12), as the JS does it.
            const size_t from = (j * n + kRefireSlices - 1) / kRefireSlices;
            const size_t to = ((j + 1) * n + kRefireSlices - 1) / kRefireSlices;
            if (to > from) {
                Entry e;
                e.key = ReleaseTime(k * static_cast<double>(kRefireSlices) + static_cast<double>(j));
                e.rank = Rank::Slice;
                e.seq = _seq++;
                e.items.assign(std::make_move_iterator(items.begin() + static_cast<std::ptrdiff_t>(from)),
                               std::make_move_iterator(items.begin() + static_cast<std::ptrdiff_t>(to)));
                Insert(std::move(e));
            }
        }
    }

    // Sorted insert by (key, rank, seq). Entries mostly arrive in order, so
    // search from the back.
    void Insert(Entry e) {
        size_t i = _queue.size();
        while (i > 0) {
            const Entry& p = _queue[i - 1];
            if (p.key < e.key || (p.key == e.key && (p.rank < e.rank || (p.rank == e.rank && p.seq < e.seq)))) break;
            i--;
        }
        _queue.insert(_queue.begin() + static_cast<std::ptrdiff_t>(i), std::move(e));
    }

    double _t0;
    std::deque<Entry> _queue;
    uint64_t _seq = 0;
    // The next grid instant to evaluate is G(_nextK). A double, as in JS.
    double _nextK = 1;
};

// RouteBStroke.ts: one stroke's timing state. The watermark W is the newest
// sample's time while samples arrive; once none has arrived for L, it follows
// the frame clock minus L, so a pause still converges the tail. A sample is
// late only when it was taken before the horizon frames already ran; it is
// born at W. A sample that only waited for a slow frame is born at its own
// time, never before the newest sample's (a backwards or repeated timestamp is
// born at the newest). Births are complete only strictly below the start of
// the oldest Catmull-Rom segment still waiting for its trailing neighbour, so
// that start caps what a frame may run. The pause barrier lifts the cap when
// the input goes quiet: the coordinator renders the pending segment with the
// lift's endpoint clamp, and the paused point is re-timed to the next
// sample's time.

// How far a frame may run: every key up to `limit`, inclusive or strict.
struct RouteBHorizon {
    double limit = 0;
    bool inclusive = true;
};

template <typename P>
class RouteBStroke {
public:
    explicit RouteBStroke(double t0) : schedule(t0), _newestMs(t0), _receivedMs(t0), _executedMs(t0) {}

    RefireSchedule<P> schedule;

    // A sample's birth time (ms): its sample time (seconds on the stroke
    // clock; the clock when it has none), or W when it is late (taken before
    // the horizon frames already ran).
    double SampleBorn(std::optional<double> sampleTime, double nowMs) {
        const double b = sampleTime.has_value() && jsmath::IsFinite(*sampleTime) ? *sampleTime * 1000 : nowMs;
        const double born = b < _executedMs ? Watermark(nowMs) : jsmath::Max(b, _newestMs);
        _newestMs = born;
        _receivedMs = nowMs;
        return born;
    }

    // A frame ran every event up to `limit` (its Horizon).
    void Ran(double limit) {
        if (limit > _executedMs) _executedMs = limit;
    }

    // The pause barrier is due for a pending segment ending at `pendingEndMs`:
    // the next sample (born at `bornMs`) is L or more after it.
    bool PauseDueBySample(double pendingEndMs, double bornMs) const {
        return !_paused && bornMs >= pendingEndMs + kRouteBWatermarkLagMs;
    }

    // The pause barrier is due on the frame clock: the input is quiet and W
    // has reached the pending segment's end plus L.
    bool PauseDueByClock(double pendingEndMs, double nowMs) const {
        return !_paused && Quiet(nowMs)
            && nowMs - kRouteBWatermarkLagMs >= pendingEndMs + kRouteBWatermarkLagMs;
    }

    // The coordinator ran the pause barrier; `rendered` = it rendered a real
    // segment (the stroke had at least two points).
    void MarkPaused(bool rendered) {
        _paused = true;
        _skipRender = rendered;
    }

    // A sample arrived after the pause barrier: true once, telling the
    // coordinator to re-time the paused point to the sample's time.
    bool TakeResume() {
        const bool p = _paused;
        _paused = false;
        return p;
    }

    // True once if the next live render is the segment the pause barrier
    // already drew.
    bool TakeSkipRender() {
        const bool s = _skipRender;
        _skipRender = false;
        return s;
    }

    // The lift's flush is skipped when the pending segment was already drawn
    // by the pause barrier.
    bool pendingRendered() const { return _skipRender; }

    // min(now, W), capped strictly below `capMs` (the oldest unrendered
    // segment's start) unless the pause barrier lifted the cap.
    RouteBHorizon Horizon(double nowMs, double capMs) const {
        const double limit = jsmath::Min(nowMs, Watermark(nowMs));
        if (!_paused && capMs <= limit) return RouteBHorizon{capMs, false};
        return RouteBHorizon{limit, true};
    }

private:
    // No sample for L: the watermark follows the frame clock.
    bool Quiet(double nowMs) const { return nowMs - _receivedMs >= kRouteBWatermarkLagMs; }

    double Watermark(double nowMs) const {
        return Quiet(nowMs) ? jsmath::Max(_newestMs, nowMs - kRouteBWatermarkLagMs) : _newestMs;
    }

    double _newestMs;    // the newest sample's (re-timed) time
    double _receivedMs;  // the stroke clock when that sample was received
    double _executedMs;  // how far frames have run (Ran): every key below it ran
    bool _paused = false;
    bool _skipRender = false;
};

}  // namespace magerie::stroke
