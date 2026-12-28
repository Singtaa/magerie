// The stroke coordinator's dab production (#770 P1.1), ported line for line
// from js/src/brush/StrokeCoordinator.ts: the constructor, beginStroke,
// strokeTo, endStroke, the smoothing and speed estimate, the taper envelope,
// emitDab with rotation / jitter / count, the spacing walk and the Catmull-Rom
// pass. The catch-up and the settle are in StrokeCatchup.cpp. The JS comments
// that explain WHY live there; these keep the what. Byte-exact rules:
// README.md.

#include "stroke/StrokeCoordinator.h"

#include "JsMath.h"

#include <chrono>
#include <limits>
#include <string>
#include <utility>

namespace magerie::stroke {

namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// JS Date.now(): integer ms since the epoch.
double WallClockMs() {
    using namespace std::chrono;
    return static_cast<double>(duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count());
}

}  // namespace

StrokeCoordinator::StrokeCoordinator(DabCallback onDab, std::function<void()> onBeforeRestamp, Clock clock)
    : _onDab(std::move(onDab)), _onBeforeRestamp(std::move(onBeforeRestamp)),
      _clock(clock ? std::move(clock) : Clock(WallClockMs)) {}

void StrokeCoordinator::SuppressEndTaper() {
    // Route B: a barrier. Births already produced and the pending slices run
    // first, as today every produced dab is on the layer by now.
    if (_isActive && !_endTaperSuppressed && _routeB) _routeB->schedule.Drain([this](const RouteBFire& f) { FireRouteB(f); });
    _endTaperSuppressed = true;
}

void StrokeCoordinator::BeginStroke(double x, double y, double pressure, const StrokeSettings& settings,
                                    uint32_t strokeSeed, std::optional<double> time, double tiltX, double tiltY,
                                    DeviceClass deviceClass, bool routeB) {
    if (_isActive) return;

    _isActive = true;
    _currentSettings = settings;
    const StrokeSettings& s = *_currentSettings;
    _currentDeviceClass = deviceClass;
    _mouseGrainPressure = deviceClass == DeviceClass::Mouse && s.grainApply.value_or("") == "height";
    _tiltPress = s.grainApply.value_or("") == "height" ? jsmath::Max(0, jsmath::Min(1, s.tiltOpacity.value_or(0))) : 0;
    _tiltRoundness = jsmath::Max(0, jsmath::Min(1, s.tiltRoundness.value_or(0)));
    _dynamicsRows = BuildDynamicsRows(s);
    // Stateful dab paths (#295): smudge, clone and wet are exempt from the
    // catch-up and from the synthetic mouse taper.
    const bool statefulDabs = s.blendMode == "smudge" || s.blendMode == "clone" || IsWetStroke(s);
    // The Pixel brush: the canvas joins its dabs in stroke order (PixelStepper).
    const bool pixelDabs = s.pixelShape.has_value();
    // R1c synthetic mouse taper.
    const bool syntheticMouseTaper = deviceClass == DeviceClass::Mouse && !statefulDabs && !pixelDabs
        && s.blendMode != "heal"
        && s.taperStartLength.value_or(0) <= 0 && s.taperEndLength.value_or(0) <= 0
        && s.taperSize.value_or(0) <= 0 && s.taperOpacity.value_or(0) <= 0;
    struct EffTaper {
        double startLength, endLength, size, opacity, pressureShape, tip;
    };
    const EffTaper effTaper = syntheticMouseTaper
        ? EffTaper{ MOUSE_TAPER_START_LENGTH, MOUSE_TAPER_END_LENGTH, MOUSE_TAPER_SIZE, 0, 0, MOUSE_TAPER_TIP }
        : EffTaper{ s.taperStartLength.value_or(0), s.taperEndLength.value_or(0), s.taperSize.value_or(0),
                    s.taperOpacity.value_or(0), s.taperPressure.value_or(0), s.taperTip.value_or(0) };
    // taperEnvelope's stroke-invariant params, resolved once (#503 brush P1).
    {
        const double diameter = s.size * 2;
        const double startLen = effTaper.startLength * diameter * TAPER_LENGTH_SCALE;
        const double endLen = effTaper.endLength * diameter * TAPER_LENGTH_SCALE;
        _taperConst.none = startLen <= 0 && endLen <= 0;
        _taperConst.startLen = startLen;
        _taperConst.endLen = endLen;
        _taperConst.tip = effTaper.tip;
        _taperConst.curve = 1 + effTaper.pressureShape * TAPER_PRESSURE_CURVE_RANGE;
        _taperConst.tSize = effTaper.size;
        _taperConst.tOpacity = effTaper.opacity;
    }
    // PEN panel: the pressure response LUT (none = identity) and the touch-down tilt.
    _pressureLUT = BuildCurveLUT(s.pressureCurve);
    _currentTiltX = tiltX;
    _currentTiltY = tiltY;
    _rng = Rng(strokeSeed);
    // Per-stroke base-angle offset ("Randomized"); no rng draw when off.
    const double rotRandomized = s.rotationRandomized.value_or(0);
    _strokeRotationOffset = rotRandomized > 0
        ? _rng.Next() * jsmath::PI * 2 * rotRandomized
        : 0;
    _dabBuffer.clear();
    _catchupDabs.clear();
    _endTaperSuppressed = false;
    // Width catch-up params from the Taper panel (the catch-up IS the end taper).
    _timeExplicit = time.has_value();
    const double tEndLen = effTaper.endLength;
    const double tSize = effTaper.size;
    const double tOpacity = effTaper.opacity;
    const double tTip = effTaper.tip;
    _catchupMs = tEndLen * WIDTH_CATCHUP_MAX_MS;
    _catchupFloor = jsmath::Max(0, jsmath::Min(1, 1 - tSize * (1 - tTip)));
    _catchupOpacityFloor = jsmath::Max(0, jsmath::Min(1, 1 - tOpacity * (1 - tTip)));
    _catchupCurve = 1 + effTaper.pressureShape * TAPER_PRESSURE_CURVE_RANGE;
    _catchupActive = _catchupEnabled && _catchupMs > 0
        && !statefulDabs && !pixelDabs
        && (_catchupFloor < 1 || _catchupOpacityFloor < 1);
    _catchupFirstUnconverged = 0;
    // The geometric end-taper re-stamp serves the consumers with no catch-up.
    _needsBufferRender = (tEndLen > 0) && !_catchupEnabled && !pixelDabs;

    // The 1-Euro position filter, only when smoothing > 0.
    const double smoothing = s.smoothing.value_or(0);
    if (smoothing > 0) {
        const FilterParams params = PositionFilterParams(smoothing);
        const double now = time.has_value() ? *time : _clock() / 1000;
        _filterXY.emplace(params.minCutoff, params.beta);
        _filterXY->Reset(x, y, now);
    } else {
        _filterXY.reset();
    }

    // Initialize the CR window.
    _cr0x = x; _cr0y = y; _cr0p = pressure;
    _cr1x = x; _cr1y = y; _cr1p = pressure;
    _cr2x = x; _cr2y = y; _cr2p = pressure;
    _cr3x = x; _cr3y = y; _cr3p = pressure;
    _cr0v = 0; _cr1v = 0; _cr2v = 0; _cr3v = 0;
    const double beginMs = time.has_value() ? *time * 1000 : _clock();
    _routeB = routeB && _catchupActive && !time.has_value() ? std::make_unique<RouteBStroke<RouteBFire>>(beginMs) : nullptr;
    _cr0t = beginMs; _cr1t = beginMs; _cr2t = beginMs; _cr3t = beginMs;
    _strokePointCount = 1;

    // Tangent tracking for rotation / scatter.
    _lastDabX = x;
    _lastDabY = y;
    _cumulativeDistance = 0;

    // Velocity tracking: a touch-down is stationary.
    _lastVelX = x;
    _lastVelY = y;
    _lastVelTime = time.has_value() ? *time : _clock() / 1000;
    _currentVelocity = 0;
    _prevSmoothedPressure = pressure;

    // First dab.
    EmitDab(x, y, pressure, 0, beginMs);

    // Carry = spacing, so strokeTo won't re-stamp at the start position.
    _distanceCarry = GetSpacingForPressure(pressure);

    // Route B: the pen-down birth fires now. Its key T0 is complete.
    if (_routeB) _routeB->schedule.RunQueued(beginMs, true, [this](const RouteBFire& f) { FireRouteB(f); });
}

void StrokeCoordinator::StrokeTo(double x, double y, double pressure, std::optional<double> time,
                                 std::optional<double> tiltX, std::optional<double> tiltY,
                                 std::optional<double> sampleTime) {
    if (!_isActive) return;
    _timeExplicit = time.has_value();
    // Route B: the sample's birth time and the pause barrier, BEFORE this
    // sample touches any state (tilt included).
    const double routeBBorn = _routeB ? RouteBSample(sampleTime) : 0;
    // Tilt updates only when this sample carries it.
    if (tiltX.has_value()) _currentTiltX = *tiltX;
    if (tiltY.has_value()) _currentTiltY = *tiltY;

    // `time ?? sampleTime`: the smoothing filter's and the speed estimate's clock.
    const std::optional<double> filterTime = time.has_value() ? time : sampleTime;

    const Smoothed smoothed = ApplySmoothing(x, y, pressure, filterTime);
    x = smoothed.x;
    y = smoothed.y;
    pressure = smoothed.pressure;

    UpdateVelocity(x, y, filterTime);

    // Shift the CR window.
    _cr0x = _cr1x; _cr0y = _cr1y; _cr0p = _cr1p;
    _cr1x = _cr2x; _cr1y = _cr2y; _cr1p = _cr2p;
    _cr2x = _cr3x; _cr2y = _cr3y; _cr2p = _cr3p;
    _cr3x = x; _cr3y = y; _cr3p = pressure;
    _cr0v = _cr1v; _cr1v = _cr2v; _cr2v = _cr3v;
    _cr3v = _currentVelocity;
    _cr0t = _cr1t; _cr1t = _cr2t; _cr2t = _cr3t;
    _cr3t = time.has_value() ? *time * 1000 : _routeB ? routeBBorn : _clock();
    _strokePointCount++;

    if (_strokePointCount >= 3 && !(_routeB && _routeB->TakeSkipRender())) {
        // Centripetal Catmull-Rom over cr1 -> cr2, cr0 and cr3 the neighbours.
        InterpolateCatmullRom(
            _cr0x, _cr0y, _cr0p,
            _cr1x, _cr1y, _cr1p,
            _cr2x, _cr2y, _cr2p,
            _cr3x, _cr3y, _cr3p,
            _cr1v, _cr2v,
            _cr1t, _cr2t);
    }
}

void StrokeCoordinator::EndStroke() {
    if (!_isActive) return;

    // Flush the final CR segment cr2 -> cr3 (the lift-off), cr3 its own
    // trailing neighbour; not once QuickShape has snapped.
    if (!_endTaperSuppressed && _strokePointCount >= 2 && !(_routeB && _routeB->pendingRendered())) {
        FlushLiftOff();
    }
    // Route B: the lift is a barrier. Input is complete: every grid tick and
    // event up to the lift, then the rest of the queue, then the freeze.
    if (_routeB && !_endTaperSuppressed) {
        const double tb = _clock();
        auto fire = [this](const RouteBFire& f) { FireRouteB(f); };
        _routeB->schedule.Run(tb, true, [this](double, double g) { return RouteBEvaluate(g); }, fire);
        _routeB->schedule.Drain(fire);
    }

    // The end taper at lift: the catch-up's settle or freeze, else the
    // geometric re-stamp.
    if (_catchupActive) {
        if (_settleEnabled && !_timeExplicit) BeginSettle();
        else FreezeCatchup();
    } else if (_needsBufferRender) {
        RenderResolved();
    }

    _isActive = false;
    _distanceCarry = 0;
    _strokePointCount = 0;
    _currentSettings.reset();
    _dabBuffer.clear();
    _catchupDabs.clear();
    _needsBufferRender = false;
    _routeB.reset();
}

// The CR flush of the final segment cr2 -> cr3 (cr1 leads; cr3 its own
// trailing neighbour). The lift's flush, and route B's pause barrier.
void StrokeCoordinator::FlushLiftOff() {
    InterpolateCatmullRom(
        _cr1x, _cr1y, _cr1p,
        _cr2x, _cr2y, _cr2p,
        _cr3x, _cr3y, _cr3p,
        _cr3x, _cr3y, _cr3p,
        _cr2v, _cr3v,
        _cr2t, _cr3t);
}

// Route B, one sample: its birth time, the pause barrier if it is due, and the
// paused point re-timed to it.
double StrokeCoordinator::RouteBSample(std::optional<double> sampleTime) {
    RouteBStroke<RouteBFire>& rb = *_routeB;
    const double born = rb.SampleBorn(sampleTime, _clock());
    if (rb.PauseDueBySample(_cr3t, born)) RouteBPause();
    if (rb.TakeResume()) _cr3t = born;
    return born;
}

// Route B's pause barrier: the pending segment, lift-clamped.
void StrokeCoordinator::RouteBPause() {
    const bool rendered = _strokePointCount >= 2;
    if (rendered && !_endTaperSuppressed) FlushLiftOff();
    _routeB->MarkPaused(rendered);
}

// Private

StrokeCoordinator::Smoothed StrokeCoordinator::ApplySmoothing(double x, double y, double pressure,
                                                              std::optional<double> time) {
    // Position: the 1-Euro filter (only when smoothing > 0).
    double outX = x, outY = y;
    if (_filterXY.has_value()) {
        const double now = time.has_value() ? *time : _clock() / 1000;
        _filterXY->Filter(x, y, now, outX, outY);
    }
    // Pressure passes raw, except the opt-in falling-edge de-jitter (#395 P1d).
    double outP = pressure;
    const double ps = _currentSettings.has_value() ? _currentSettings->pressureSmoothing.value_or(0) : 0;
    if (ps > 0 && _prevSmoothedPressure >= 0 && pressure < _prevSmoothedPressure) {
        const double alpha = 1 - jsmath::Min(0.85, ps * PRESSURE_FALLING_SMOOTHING_MAX);
        outP = alpha * pressure + (1 - alpha) * _prevSmoothedPressure;
    }
    _prevSmoothedPressure = outP;
    return { outX, outY, outP };
}

void StrokeCoordinator::UpdateVelocity(double x, double y, std::optional<double> time) {
    const double now = time.has_value() ? *time : _clock() / 1000;
    const double dt = jsmath::Max(VELOCITY_MIN_DT, now - _lastVelTime);
    const double dx = x - _lastVelX;
    const double dy = y - _lastVelY;
    const double rawSpeed = jsmath::Sqrt(dx * dx + dy * dy) / dt;
    const double a = SmoothingFactor(dt, VELOCITY_CUTOFF);
    _currentVelocity = a * rawSpeed + (1 - a) * _currentVelocity;
    _lastVelX = x;
    _lastVelY = y;
    _lastVelTime = now;
}

StrokeCoordinator::Envelope StrokeCoordinator::TaperEnvelope(double dist, double totalLen) const {
    const TaperConst& c = _taperConst;
    if (c.none) return { 1, 1 };
    double sizeMul = 1;
    double opacityMul = 1;
    // Start zone: the lead-in, live and ungated.
    if (c.startLen > 0 && dist < c.startLen) {
        const double ramp = EvalMapping({ c.tip, 1, c.curve }, dist / c.startLen);
        sizeMul = jsmath::Min(sizeMul, 1 - c.tSize * (1 - ramp));
        opacityMul = jsmath::Min(opacityMul, 1 - c.tOpacity * (1 - ramp));
    }
    // End zone: at lift (finite totalLen), scaled by the lift velocity.
    if (c.endLen > 0 && _endTaperGate > 0 && jsmath::IsFinite(totalLen)) {
        const double distFromEnd = totalLen - dist;
        if (distFromEnd < c.endLen) {
            const double ramp = EvalMapping({ c.tip, 1, c.curve }, jsmath::Max(0, distFromEnd) / c.endLen);
            const double g = _endTaperGate;
            sizeMul = jsmath::Min(sizeMul, 1 - g * c.tSize * (1 - ramp));
            opacityMul = jsmath::Min(opacityMul, 1 - g * c.tOpacity * (1 - ramp));
        }
    }
    return { sizeMul, opacityMul };
}

void StrokeCoordinator::FireDab(const DabRecord& d, const Envelope& env, bool final) {
    WorldDab dab;
    dab.x = d.x;
    dab.y = d.y;
    dab.pressure = d.pressure;
    dab.size = d.baseSize * env.sizeMul;
    dab.dabOpacity = d.baseOpacity * env.opacityMul;
    dab.rotation = d.rotation;
    dab.roundness = d.roundness;
    dab.flow = d.flow;
    dab.velocity = d.velocity;
    dab.tiltX = _currentTiltX;
    dab.tiltY = _currentTiltY;
    dab.final = final;
    dab.hasWet = d.hasWet;
    dab.wet = d.wet;
    _onDab(dab);
}

void StrokeCoordinator::RenderResolved() {
    if (_endTaperSuppressed || _dabBuffer.empty()) return;
    const double totalLen = _dabBuffer.back().cumDist;
    // Gate the end taper by the lift speed.
    const double diameter = jsmath::Max(1e-3, _currentSettings->size * 2);
    _endTaperGate = jsmath::Max(0, jsmath::Min(1,
        (_currentVelocity / diameter) / TAPER_END_GATE_REFERENCE_DIAM_PER_SEC));
    if (_onBeforeRestamp) _onBeforeRestamp();
    for (const DabRecord& d : _dabBuffer) {
        FireDab(d, TaperEnvelope(d.cumDist, totalLen));
    }
}

void StrokeCoordinator::EmitDab(double x, double y, double pressure, double velocity, double bornMs) {
    const StrokeSettings& s = *_currentSettings;

    // Per-dab size / opacity / flow through the dynamics table.
    const double diameter = jsmath::Max(1e-3, s.size * 2);
    const double speedNorm = jsmath::Min(1, (velocity / diameter) / VELOCITY_REFERENCE_DIAM_PER_SEC);
    const double shapedPressure = ShapePressure(pressure);
    // Tilt: altitude drives the tilt rows, azimuth the follow-tilt rotation.
    const double altitude = jsmath::Min(1, jsmath::Hypot(_currentTiltX, _currentTiltY));
    const bool hasTilt = altitude > 1e-4;
    const double azimuth = hasTilt ? jsmath::Atan2(_currentTiltY, _currentTiltX) : 0;
    const double tiltSig = TiltSignal(_currentTiltX, _currentTiltY, s.tiltAngle.value_or(0));
    DynamicsInputs inputs;
    inputs.pressure = shapedPressure;
    inputs.velocity = speedNorm;
    inputs.tilt = tiltSig;
    const double size = s.size * ResolveMultiplier(_dynamicsRows, DynamicsTarget::Size, inputs);
    // Opacity and flow make the dab opacity, the grain cut in height mode.
    DynamicsInputs cutInputs = inputs;
    if (_mouseGrainPressure) cutInputs.pressure = ShapePressure(MOUSE_GRAIN_PRESSURE);
    if (_tiltPress > 0) cutInputs.pressure *= 1 - _tiltPress * tiltSig;
    const double dynOpacity = jsmath::Max(0, jsmath::Min(1, ResolveMultiplier(_dynamicsRows, DynamicsTarget::Opacity, cutInputs)));
    // FlowSizeFactor is 1 for a brush that sets no flowSizeGain.
    const double flow = jsmath::Max(0, jsmath::Min(1, ResolveMultiplier(_dynamicsRows, DynamicsTarget::Flow, cutInputs) * FlowSizeFactor(s)));

    // Cumulative distance (fall off, wet-mix charge, taper).
    const double distDx = x - _lastDabX;
    const double distDy = y - _lastDabY;
    _cumulativeDistance += jsmath::Sqrt(distDx * distDx + distDy * distDy);

    // Rotation (the additive Shape model).
    const bool hasMotion = distDx * distDx + distDy * distDy > 0.01;
    // Tilt roundness: an oval along the lean, turned from the dab's own
    // rotation to the azimuth by the tilt signal.
    const bool oval = _tiltRoundness > 0 && tiltSig > 0;
    const double roundness = oval ? 1 - _tiltRoundness * tiltSig : 1;
    const double ownRotation = ComputeDabRotation(distDx, distDy, hasMotion, azimuth, hasTilt);
    const double rotation = oval ? TiltOvalRotation(ownRotation, azimuth, tiltSig) : ownRotation;

    // Tangent direction (scatter, jitterLateral, jitterLinear).
    double dabX = x, dabY = y;
    const double tangentDx = x - _lastDabX;
    const double tangentDy = y - _lastDabY;
    const double tangentLen = jsmath::Sqrt(tangentDx * tangentDx + tangentDy * tangentDy);
    const bool hasTangent = tangentLen > 0.01;
    const double dirX = hasTangent ? tangentDx / tangentLen : 0;
    const double dirY = hasTangent ? tangentDy / tangentLen : 0;
    const double perpX = -dirY;
    const double perpY = dirX;

    // Positional jitter for the primary stamp.
    const Offset primary = ApplyDabOffset(dabX, dabY, size, dirX, dirY, perpX, perpY, hasTangent);
    dabX = primary.x;
    dabY = primary.y;

    // Fall off (opacity fade over cumulative distance).
    double op = dynOpacity;
    const double fo = s.fallOff.value_or(0);
    if (fo > 0 && _cumulativeDistance > 0) {
        const double fadeLength = s.size * 2 * 10 / jsmath::Max(fo, 0.01);
        const double fadeFactor = jsmath::Max(0, 1 - _cumulativeDistance / fadeLength);
        op *= fadeFactor;
    }

    // Wet mix: a wet stroke carries per-dab terms, a dry one folds them into opacity.
    bool hasWet = false;
    WetDabTerms wet;
    if (IsWetStroke(s)) {
        wet = ResolveWetMix(s, _cumulativeDistance, _rng);
        hasWet = true;
    } else {
        op = ApplyWetMix(op, s, _cumulativeDistance, _rng);
    }

    _lastDabX = x;
    _lastDabY = y;

    const double baseOpacity = op * flow;

    // Live envelope: start taper only (the end is unknown until lift).
    const Envelope env = TaperEnvelope(_cumulativeDistance, kInfinity);

    // Primary stamp.
    {
        DabRecord record;
        record.x = dabX;
        record.y = dabY;
        record.pressure = pressure;
        record.baseSize = size;
        record.baseOpacity = baseOpacity;
        record.rotation = rotation;
        record.roundness = roundness;
        record.flow = flow;
        record.cumDist = _cumulativeDistance;
        record.velocity = velocity;
        record.hasWet = hasWet;
        record.wet = wet;
        FireStamp(record, env, bornMs);
    }

    // Count multi-stamp: extra dabs at this step, each rotated and scattered.
    const double baseCount = jsmath::Max(1, jsmath::Min(16, jsmath::Round(s.count.value_or(1))));
    if (baseCount > 1) {
        const double cJitter = jsmath::Max(0, jsmath::Min(1, s.countJitter.value_or(0)));
        double actualCount = baseCount;
        if (cJitter > 0) {
            const double minCount = jsmath::Max(1, jsmath::Round(baseCount * (1 - cJitter)));
            actualCount = minCount + jsmath::Floor(_rng.Next() * (baseCount - minCount + 1));
        }
        for (double i = 1; i < actualCount; i++) {
            const double own = ComputeDabRotation(distDx, distDy, hasMotion, azimuth, hasTilt);
            const double r = oval ? TiltOvalRotation(own, azimuth, tiltSig) : own;
            const Offset off = ApplyDabOffset(x, y, size, dirX, dirY, perpX, perpY, hasTangent);
            DabRecord record;
            record.x = off.x;
            record.y = off.y;
            record.pressure = pressure;
            record.baseSize = size;
            record.baseOpacity = baseOpacity;
            record.rotation = r;
            record.roundness = roundness;
            record.flow = flow;
            record.cumDist = _cumulativeDistance;
            record.velocity = velocity;
            record.hasWet = hasWet;
            record.wet = wet;
            FireStamp(record, env, bornMs);
        }
    }
}

double StrokeCoordinator::ComputeDabRotation(double distDx, double distDy, bool hasMotion, double azimuth,
                                             bool hasTilt) {
    static const std::string kRandom = "random";
    const StrokeSettings& s = *_currentSettings;
    const std::string& mode = s.rotationMode.has_value() ? *s.rotationMode : kRandom;
    const bool follow = s.rotationFollowStroke.has_value() ? *s.rotationFollowStroke : (mode == "followStroke");
    const double rotScatter = s.rotationScatter.has_value() ? *s.rotationScatter : (mode == "random" ? 1 : 0);
    double rot = s.rotation.value_or(0);
    if (follow && hasMotion) rot += jsmath::Atan2(distDy, distDx);
    if (s.rotationFollowTilt.value_or(false) && hasTilt) rot += azimuth;
    rot += _strokeRotationOffset;
    if (rotScatter > 0) rot += _rng.Next() * jsmath::PI * 2 * rotScatter;
    return rot;
}

StrokeCoordinator::Offset StrokeCoordinator::ApplyDabOffset(double x, double y, double size, double dirX,
                                                            double dirY, double perpX, double perpY,
                                                            bool hasTangent) {
    const StrokeSettings& s = *_currentSettings;
    double dabX = x, dabY = y;

    // Jitter lateral (perpendicular to the stroke).
    const double jitterLat = s.jitterLateral.value_or(0);
    if (jitterLat > 0 && hasTangent) {
        const double offset = (_rng.Next() * 2 - 1) * jitterLat * size;
        dabX += perpX * offset;
        dabY += perpY * offset;
    }

    // Jitter linear (along the stroke).
    const double jitterLin = s.jitterLinear.value_or(0);
    if (jitterLin > 0 && hasTangent) {
        const double offset = (_rng.Next() * 2 - 1) * jitterLin * size;
        dabX += dirX * offset;
        dabY += dirY * offset;
    }

    return { dabX, dabY };
}

void StrokeCoordinator::FireStamp(const DabRecord& record, const Envelope& env, double bornMs) {
    if (_catchupActive) {
        // Under-rendered and buffered: the catch-up grows it (not final).
        Envelope under;
        under.sizeMul = env.sizeMul * CatchupFrac(0, _catchupFloor);
        under.opacityMul = env.opacityMul * CatchupFrac(0, _catchupOpacityFloor);
        // Route B: the birth fires at its own key, in order with the grid's
        // re-fires, not on whatever frame produced it.
        if (_routeB) _routeB->schedule.Birth(bornMs, RouteBFire{record, under, false});
        else FireDab(record, under, false);
        CatchupDab item;
        item.record = record;
        item.env = env;
        item.bornMs = bornMs;
        item.converged = false;
        _catchupDabs.push_back(item);
    } else {
        // No end taper (Taper off, or replay / auto-preview): stamp full.
        FireDab(record, env);
    }

    // End-taper strokes also buffer, for the one re-stamp at lift.
    if (_needsBufferRender) {
        _dabBuffer.push_back(record);
    }
}

double StrokeCoordinator::ShapePressure(double pressure) const {
    return _pressureLUT.has_value() ? SampleCurveLUT(*_pressureLUT, pressure) : pressure;
}

double StrokeCoordinator::GetSpacingForPressure(double pressure) {
    const StrokeSettings& s = *_currentSettings;
    // The curve-shaped pressure sizes the spacing, matching emitDab.
    const bool sizeDynamics = s.dynamics.has_value() && s.dynamics->size.has_value();
    const double effectiveSize = sizeDynamics ? s.size * EvalMapping(*s.dynamics->size, ShapePressure(pressure)) : s.size;
    // Floor relative to the effective diameter, with a 0.5 px backstop.
    const double minSpacing = jsmath::Max(0.5, effectiveSize * 2 * MIN_SPACING_FRACTION);
    double spacing = jsmath::Max(minSpacing, effectiveSize * 2 * s.spacing);
    const double jitter = s.spacingJitter.value_or(0);
    if (jitter > 0) {
        spacing *= 1 + (_rng.Next() * 2 - 1) * jitter;
        spacing = jsmath::Max(minSpacing, spacing);
    }
    return spacing;
}

void StrokeCoordinator::InterpolateLinear(double x0, double y0, double p0, double x1, double y1, double p1,
                                          double v0, double v1, double born0, double born1) {
    const double dx = x1 - x0;
    const double dy = y1 - y0;
    const double segmentLength = jsmath::Sqrt(dx * dx + dy * dy);
    if (segmentLength < 0.001) return;

    double traveled = _distanceCarry;

    while (traveled < segmentLength) {
        const double t = traveled / segmentLength;
        const double dabX = x0 + dx * t;
        const double dabY = y0 + dy * t;
        const double dabP = p0 + (p1 - p0) * t;
        const double dabV = v0 + (v1 - v0) * t;
        const double dabBorn = born0 + (born1 - born0) * t;
        EmitDab(dabX, dabY, dabP, dabV, dabBorn);
        traveled += GetSpacingForPressure(dabP);
    }

    _distanceCarry = traveled - segmentLength;
}

void StrokeCoordinator::InterpolateCatmullRom(double p0x, double p0y, double p0p,
                                              double p1x, double p1y, double p1p,
                                              double p2x, double p2y, double p2p,
                                              double p3x, double p3y, double p3p,
                                              double v1, double v2, double born1, double born2) {
    const double t0 = 0;
    const double t1 = KnotInterval(t0, p0x, p0y, p1x, p1y);
    const double t2 = KnotInterval(t1, p1x, p1y, p2x, p2y);
    const double t3 = KnotInterval(t2, p2x, p2y, p3x, p3y);

    // Estimate the arc length.
    double arcLen = 0;
    double prevSx = p1x, prevSy = p1y;
    for (double i = 1; i <= 4; i++) {
        const double st = i / 4;
        const CRPoint sp = CentripetalCR(st, p0x, p0y, p0p, p1x, p1y, p1p, p2x, p2y, p2p, p3x, p3y, p3p, t0, t1, t2, t3);
        arcLen += jsmath::Sqrt(jsmath::Pow(sp.x - prevSx, 2) + jsmath::Pow(sp.y - prevSy, 2));
        prevSx = sp.x; prevSy = sp.y;
    }

    const double avgSpacing = GetSpacingForPressure((p1p + p2p) / 2);
    const double steps = jsmath::Max(4, jsmath::Ceil(arcLen / (avgSpacing * 0.25)));

    double prevX = p1x, prevY = p1y, prevP = p1p, prevV = v1, prevBorn = born1;

    for (double i = 1; i <= steps; i++) {
        const double u = i / steps;
        const CRPoint pt = CentripetalCR(u, p0x, p0y, p0p, p1x, p1y, p1p, p2x, p2y, p2p, p3x, p3y, p3p, t0, t1, t2, t3);
        // Position follows the spline; pressure, velocity and birth time ramp
        // linearly across cr1 -> cr2 (#248).
        const double pAtU = p1p + (p2p - p1p) * u;
        const double vAtU = v1 + (v2 - v1) * u;
        const double bornAtU = born1 + (born2 - born1) * u;

        InterpolateLinear(prevX, prevY, prevP, pt.x, pt.y, pAtU, prevV, vAtU, prevBorn, bornAtU);

        prevX = pt.x;
        prevY = pt.y;
        prevP = pAtU;
        prevV = vAtU;
        prevBorn = bornAtU;
    }
}

}  // namespace magerie::stroke
