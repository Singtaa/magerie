// The width catch-up and the post-lift settle (#770 P1.2 / P1.3), ported line
// for line from js/src/brush/StrokeCoordinator.ts (tickCatchup, catchupFrac,
// freezeCatchup, beginSettle, settleTick, finishSettle, settleFrac). The JS
// comments that explain WHY live there; these keep the what. Byte-exact rules:
// README.md.

#include "stroke/StrokeCoordinator.h"

#include "JsMath.h"

namespace magerie::stroke {

// tickCatchup: re-stamp every not-yet-converged buffered dab at its current
// (growing) size. The caller wraps it in beginDabBatch / endDabBatch.
void StrokeCoordinator::TickCatchup(double nowMs) {
    if (!_isActive || !_catchupActive || _endTaperSuppressed || _catchupDabs.empty()) return;
    if (_routeB) { RouteBFrame(nowMs); return; }
    size_t i = SkipConverged();
    for (; i < _catchupDabs.size(); i++) {
        // FireDab only fires (it never adds to the buffer), so the reference holds.
        CatchupDab& item = _catchupDabs[i];
        if (item.converged) continue;
        const double age = nowMs - item.bornMs;
        // Final on the convergence fire only.
        Envelope env;
        env.sizeMul = item.env.sizeMul * CatchupFrac(age, _catchupFloor);
        env.opacityMul = item.env.opacityMul * CatchupFrac(age, _catchupOpacityFloor);
        FireDab(item.record, env, age >= _catchupMs);
        // Converged = the time window elapsed, not "size frac hit 1".
        if (age >= _catchupMs) item.converged = true;
    }
}

// skipConverged: advance past the converged prefix (dabs converge in birth
// order; advance-only), and prune it once it is long, so the buffer stays
// bounded to the unconverged tip-zone. Returns the first unconverged index.
size_t StrokeCoordinator::SkipConverged() {
    size_t i = _catchupFirstUnconverged;
    while (i < _catchupDabs.size() && _catchupDabs[i].converged) i++;
    if (i > CATCHUP_PRUNE_THRESHOLD) {
        _catchupDabs.erase(_catchupDabs.begin(), _catchupDabs.begin() + static_cast<std::ptrdiff_t>(i));
        i = 0;
    }
    _catchupFirstUnconverged = i;
    return i;
}

// Route B, one frame: the pause barrier if due, then every event up to the
// horizon.
void StrokeCoordinator::RouteBFrame(double nowMs) {
    RouteBStroke<RouteBFire>& rb = *_routeB;
    if (rb.PauseDueByClock(_cr3t, nowMs)) RouteBPause();
    const RouteBHorizon h = rb.Horizon(nowMs, _cr2t);
    rb.schedule.Run(h.limit, h.inclusive, [this](double, double g) { return RouteBEvaluate(g); },
                    [this](const RouteBFire& f) { FireRouteB(f); });
    rb.Ran(h.limit);
}

// Route B's R(k) at grid instant `g` (JS catchupRefires): one re-fire of every
// unconverged dab born before `g`, newest first, at age `g - born`; size,
// opacity and the final flag fixed here, and a dab whose window has elapsed
// marked converged. tickCatchup's arithmetic, on the grid.
std::vector<StrokeCoordinator::RouteBFire> StrokeCoordinator::RouteBEvaluate(double g) {
    const size_t from = SkipConverged();
    std::vector<RouteBFire> out;
    for (size_t j = _catchupDabs.size(); j-- > from;) {
        CatchupDab& item = _catchupDabs[j];
        if (item.converged || item.bornMs >= g) continue;
        const double age = g - item.bornMs;
        const bool final = age >= _catchupMs;
        Envelope env;
        env.sizeMul = item.env.sizeMul * CatchupFrac(age, _catchupFloor);
        env.opacityMul = item.env.opacityMul * CatchupFrac(age, _catchupOpacityFloor);
        out.push_back(RouteBFire{item.record, env, final});
        if (final) item.converged = true;
    }
    return out;
}

// Route B's settle R(k) at `g` (JS settleRefires): every unfinished dab,
// newest first, at min(natural aging fraction, frozen target); the crossing
// (its last, depositing fire) fixed here. settleTick's arithmetic, on the grid.
std::vector<StrokeCoordinator::RouteBFire> StrokeCoordinator::SettleRefires(SettleState& s, double g) {
    std::vector<RouteBFire> out;
    for (size_t j = s.dabs.size(); j-- > 0;) {
        SettleDab& item = s.dabs[j];
        if (item.done) continue;
        const double age = g - item.bornMs;
        const double liveSize = SettleFrac(age, s.floorSize, s);
        const double liveOpacity = SettleFrac(age, s.floorOpacity, s);
        const bool crossing = liveSize >= item.targetSizeFrac && liveOpacity >= item.targetOpacityFrac;
        Envelope env;
        env.sizeMul = item.env.sizeMul * jsmath::Min(liveSize, item.targetSizeFrac);
        env.opacityMul = item.env.opacityMul * jsmath::Min(liveOpacity, item.targetOpacityFrac);
        out.push_back(RouteBFire{item.record, env, crossing});
        if (crossing) item.done = true;
    }
    return out;
}

void StrokeCoordinator::FireRouteB(const RouteBFire& item) {
    FireDab(item.record, item.env, item.final);
}

// catchupFrac: 0..1 for a dab of the given age (ms), from `floor` up to 1 over
// catchupMs, shaped by catchupCurve. catchupMs <= 0: 1.
double StrokeCoordinator::CatchupFrac(double ageMs, double floor) const {
    if (_catchupMs <= 0) return 1;
    const double t = jsmath::Min(1, jsmath::Max(0, ageMs / _catchupMs));
    DynamicsMapping m;
    m.min = floor;
    m.max = 1;
    m.curve = _catchupCurve;
    return EvalMapping(m, t);
}

// freezeCatchup: at lift, grow only the unconverged tail in place, by distance
// from the tip over the distance travelled in the last catchupMs.
void StrokeCoordinator::FreezeCatchup() {
    const std::vector<CatchupDab>& dabs = _catchupDabs;
    if (dabs.empty() || _endTaperSuppressed) return;
    const double liftMs = _timeExplicit ? _cr3t : _clock();
    const double totalDist = dabs.back().record.cumDist;
    // Tap / dot: re-fire everything, converged included, at full,
    // envelope-free; a converged dab withholds a second deposit.
    const double diameter = jsmath::Max(1e-3, (_currentSettings ? _currentSettings->size : 0) * 2);
    if (totalDist < jsmath::Max(DOT_STROKE_MIN_TRAVEL_PX, diameter * DOT_STROKE_MAX_TRAVEL_DIAMETERS)) {
        for (const CatchupDab& item : dabs) {
            FireDab(item.record, Envelope{1, 1}, !item.converged);
        }
        return;
    }
    // Taper start = the newest dab already older than catchupMs.
    double taperStartDist = dabs[0].record.cumDist;
    for (size_t k = dabs.size(); k-- > 0;) {
        if (liftMs - dabs[k].bornMs >= _catchupMs) { taperStartDist = dabs[k].record.cumDist; break; }
    }
    const double taperLen = jsmath::Max(1e-3, totalDist - taperStartDist);
    for (const CatchupDab& item : dabs) {
        if (item.converged) continue;
        const double tDist = jsmath::Min(1, (totalDist - item.record.cumDist) / taperLen);
        const double ageEquivMs = tDist * _catchupMs;
        Envelope env;
        env.sizeMul = item.env.sizeMul * CatchupFrac(ageEquivMs, _catchupFloor);
        env.opacityMul = item.env.opacityMul * CatchupFrac(ageEquivMs, _catchupOpacityFloor);
        FireDab(item.record, env);
    }
}

// beginSettle: freezeCatchup's guards, dot case and per-dab targets, but the
// targets are captured for settleTick instead of fired at once.
void StrokeCoordinator::BeginSettle() {
    const std::vector<CatchupDab>& dabs = _catchupDabs;
    if (dabs.empty() || _endTaperSuppressed) return;
    const double liftMs = _timeExplicit ? _cr3t : _clock();
    const double totalDist = dabs.back().record.cumDist;
    // Dot / tap: identical to freezeCatchup.
    const double diameter = jsmath::Max(1e-3, (_currentSettings ? _currentSettings->size : 0) * 2);
    if (totalDist < jsmath::Max(DOT_STROKE_MIN_TRAVEL_PX, diameter * DOT_STROKE_MAX_TRAVEL_DIAMETERS)) {
        for (const CatchupDab& item : dabs) {
            FireDab(item.record, Envelope{1, 1}, !item.converged);
        }
        return;
    }
    double taperStartDist = dabs[0].record.cumDist;
    for (size_t k = dabs.size(); k-- > 0;) {
        if (liftMs - dabs[k].bornMs >= _catchupMs) { taperStartDist = dabs[k].record.cumDist; break; }
    }
    const double taperLen = jsmath::Max(1e-3, totalDist - taperStartDist);
    std::vector<SettleDab> settleDabs;
    for (const CatchupDab& item : dabs) {
        if (item.converged) continue;
        const double tDist = jsmath::Min(1, (totalDist - item.record.cumDist) / taperLen);
        const double ageEquivMs = tDist * _catchupMs;
        SettleDab d;
        d.record = item.record;
        d.env = item.env;
        d.bornMs = item.bornMs;
        d.targetSizeFrac = CatchupFrac(ageEquivMs, _catchupFloor);
        d.targetOpacityFrac = CatchupFrac(ageEquivMs, _catchupOpacityFloor);
        d.done = false;
        settleDabs.push_back(d);
    }
    if (settleDabs.empty()) return;
    // Snapshot the ramp params: endStroke clears the stroke state next.
    SettleState state;
    state.dabs = std::move(settleDabs);
    state.floorSize = _catchupFloor;
    state.floorOpacity = _catchupOpacityFloor;
    state.ms = _catchupMs;
    state.curve = _catchupCurve;
    state.routeB = std::move(_routeB);
    _settleState = std::move(state);
}

// settleTick: fire each unfinished dab at min(natural aging fraction, frozen
// target) on both channels. True while more settling remains; false when done
// (state cleared).
bool StrokeCoordinator::SettleTick(double nowMs) {
    if (!_settleState) return false;
    SettleState& s = *_settleState;
    if (s.routeB) {
        // Route B: the stroke's grid and release continue; input is complete,
        // so every grid instant up to now runs.
        s.routeB->schedule.Run(nowMs, true, [this, &s](double, double g) { return SettleRefires(s, g); },
                               [this](const RouteBFire& f) { FireRouteB(f); });
        bool more = s.routeB->schedule.pending() > 0;
        for (const SettleDab& d : s.dabs) {
            if (!d.done) { more = true; break; }
        }
        if (!more) _settleState.reset();
        return more;
    }
    bool remaining = false;
    for (SettleDab& item : s.dabs) {
        if (item.done) continue;
        const double age = nowMs - item.bornMs;
        const double liveSize = SettleFrac(age, s.floorSize, s);
        const double liveOpacity = SettleFrac(age, s.floorOpacity, s);
        // The target-crossing fire is this dab's last: deposit on it only.
        const bool crossing = liveSize >= item.targetSizeFrac && liveOpacity >= item.targetOpacityFrac;
        Envelope env;
        env.sizeMul = item.env.sizeMul * jsmath::Min(liveSize, item.targetSizeFrac);
        env.opacityMul = item.env.opacityMul * jsmath::Min(liveOpacity, item.targetOpacityFrac);
        FireDab(item.record, env, crossing);
        if (crossing) {
            item.done = true;
        } else {
            remaining = true;
        }
    }
    if (!remaining) _settleState.reset();
    return remaining;
}

// finishSettle: fire every unfinished dab at its exact frozen target.
// Idempotent.
void StrokeCoordinator::FinishSettle() {
    if (!_settleState) return;
    SettleState s = std::move(*_settleState);
    _settleState.reset();
    if (s.routeB) s.routeB->schedule.Drain([this](const RouteBFire& f) { FireRouteB(f); });
    for (const SettleDab& item : s.dabs) {
        if (item.done) continue;
        Envelope env;
        env.sizeMul = item.env.sizeMul * item.targetSizeFrac;
        env.opacityMul = item.env.opacityMul * item.targetOpacityFrac;
        FireDab(item.record, env);
    }
}

// settleFrac: catchupFrac on the snapshotted settle params.
double StrokeCoordinator::SettleFrac(double ageMs, double floor, const SettleState& s) const {
    if (s.ms <= 0) return 1;
    const double t = jsmath::Min(1, jsmath::Max(0, ageMs / s.ms));
    DynamicsMapping m;
    m.min = floor;
    m.max = 1;
    m.curve = s.curve;
    return EvalMapping(m, t);
}

}  // namespace magerie::stroke
