#pragma once

// The native stroke coordinator (#770 P1): js/src/brush/StrokeCoordinator.ts
// ported line for line, byte-exact against the dab-stream oracle. World-space
// dab production: 1-Euro smoothing, the centripetal Catmull-Rom walk, the
// spacing walk, dynamics, the taper envelope, the width catch-up, the settle.
//
// Every member keeps its JS name (with a leading underscore), so the two
// files read side by side. Where JS has `undefined`, C++ has std::optional.
//
// Files:
//   StrokeCoordinator.cpp  P1.1: begin / strokeTo / end, emitDab and the walk
//   StrokeCatchup.cpp      P1.2 / P1.3: tickCatchup, catchupFrac,
//                          freezeCatchup, beginSettle, settleTick,
//                          finishSettle, settleFrac; P2: route B's frame,
//                          R(k) for the catch-up and the settle
// Route B's timing (#770 P2, js/src/brush/routeB/) is RouteB.h; the
// coordinator holds a RouteBStroke while a stroke runs on it.
// Helpers (Rng, the 1-Euro filter, Catmull-Rom, dynamics, the pressure LUT,
// wet mix) are in StrokeMath.h.

#include "stroke/RouteB.h"
#include "stroke/StrokeMath.h"
#include "stroke/StrokeSettings.h"
#include "stroke/StrokeTypes.h"

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

namespace magerie::stroke {

// JS DeviceClass ("pen" | "mouse" | "touch").
enum class DeviceClass { Pen, Mouse, Touch };

class StrokeCoordinator {
public:
    using DabCallback = std::function<void(const WorldDab&)>;
    // The stroke clock, in ms (JS `clock`, default Date.now).
    using Clock = std::function<double()>;

    // JS: constructor(onDab, onBeforeRestamp?, clock?)
    StrokeCoordinator(DabCallback onDab, std::function<void()> onBeforeRestamp = {}, Clock clock = {});

    DeviceClass deviceClass() const { return _currentDeviceClass; }
    bool isActive() const { return _isActive; }
    // JS suppressEndTaper. Under route B it is a barrier and can fire dabs.
    void SuppressEndTaper();
    void SetCatchupEnabled(bool enabled) { _catchupEnabled = enabled; }
    void SetSettleEnabled(bool enabled) { _settleEnabled = enabled; }
    bool isSettling() const { return _settleState.has_value(); }
    size_t catchupBufferLength() const { return _catchupDabs.size(); }

    // JS beginStroke(x, y, pressure, settings, strokeId?, time?, tiltX, tiltY,
    // deviceClass). The JS facade resolves the stroke id (generateStrokeId when
    // absent) and passes hashStrokeId(id): the Rng seed. `time` in seconds.
    // `routeB`: JS isStrokeRouteB() at this call (the facade passes it), so
    // one switch drives both engines.
    void BeginStroke(double x, double y, double pressure, const StrokeSettings& settings, uint32_t strokeSeed,
                     std::optional<double> time, double tiltX = 0, double tiltY = 0,
                     DeviceClass deviceClass = DeviceClass::Pen, bool routeB = false);
    // JS strokeTo(x, y, pressure, time?, tiltX?, tiltY?, sampleTime?), seconds.
    void StrokeTo(double x, double y, double pressure, std::optional<double> time,
                  std::optional<double> tiltX, std::optional<double> tiltY, std::optional<double> sampleTime);
    void EndStroke();

    // StrokeCatchup.cpp
    void TickCatchup(double nowMs);
    bool SettleTick(double nowMs);
    void FinishSettle();

private:
    // A buffered pre-taper dab (the JS `record` object; immutable once made).
    struct DabRecord {
        double x = 0, y = 0, pressure = 0;
        double baseSize = 0, baseOpacity = 0;
        double rotation = 0, roundness = 1, flow = 0, cumDist = 0, velocity = 0;
        bool hasWet = false;
        WetDabTerms wet;
    };
    struct Envelope {
        double sizeMul = 1;
        double opacityMul = 1;
    };
    struct CatchupDab {
        DabRecord record;
        Envelope env;
        double bornMs = 0;
        bool converged = false;
    };
    // Route B's fire (JS RouteBFire<DabRecord>): a dab with the envelope
    // fixed at its birth or at the grid evaluation that re-fires it.
    struct RouteBFire {
        DabRecord record;
        Envelope env;
        bool final = false;
    };
    struct SettleDab {
        DabRecord record;
        Envelope env;
        double bornMs = 0;
        double targetSizeFrac = 0;
        double targetOpacityFrac = 0;
        bool done = false;
    };
    struct SettleState {
        std::vector<SettleDab> dabs;
        double floorSize = 1;
        double floorOpacity = 1;
        double ms = 0;
        double curve = 1;
        // Route B's schedule, carried past the lift: the settle re-fires on
        // the stroke's grid with the same release.
        std::unique_ptr<RouteBStroke<RouteBFire>> routeB;
    };
    struct TaperConst {
        bool none = true;
        double startLen = 0, endLen = 0, tip = 0, curve = 1, tSize = 0, tOpacity = 0;
    };
    struct Smoothed {
        double x, y, pressure;
    };
    struct Offset {
        double x, y;
    };

    // StrokeCatchup.cpp
    double CatchupFrac(double ageMs, double floor) const;
    void FreezeCatchup();
    void BeginSettle();
    double SettleFrac(double ageMs, double floor, const SettleState& s) const;
    size_t SkipConverged();
    void RouteBFrame(double nowMs);
    std::vector<RouteBFire> RouteBEvaluate(double g);
    std::vector<RouteBFire> SettleRefires(SettleState& s, double g);
    void FireRouteB(const RouteBFire& item);

    // StrokeCoordinator.cpp
    Smoothed ApplySmoothing(double x, double y, double pressure, std::optional<double> time);
    void UpdateVelocity(double x, double y, std::optional<double> time);
    Envelope TaperEnvelope(double dist, double totalLen) const;
    void FireDab(const DabRecord& d, const Envelope& env, bool final = true);
    void RenderResolved();
    void FlushLiftOff();
    double RouteBSample(std::optional<double> sampleTime);
    void RouteBPause();
    void EmitDab(double x, double y, double pressure, double velocity, double bornMs);
    double ComputeDabRotation(double distDx, double distDy, bool hasMotion, double azimuth, bool hasTilt);
    Offset ApplyDabOffset(double x, double y, double size, double dirX, double dirY, double perpX, double perpY,
                          bool hasTangent);
    void FireStamp(const DabRecord& record, const Envelope& env, double bornMs);
    double ShapePressure(double pressure) const;
    double GetSpacingForPressure(double pressure);
    void InterpolateLinear(double x0, double y0, double p0, double x1, double y1, double p1, double v0, double v1,
                           double born0, double born1);
    void InterpolateCatmullRom(double p0x, double p0y, double p0p,
                               double p1x, double p1y, double p1p,
                               double p2x, double p2y, double p2p,
                               double p3x, double p3y, double p3p,
                               double v1, double v2, double born1, double born2);

    DabCallback _onDab;
    std::function<void()> _onBeforeRestamp;
    Clock _clock;  // set in the constructor (the wall clock when none is given)

    bool _isActive = false;
    std::optional<StrokeSettings> _currentSettings;  // JS null outside a stroke
    DeviceClass _currentDeviceClass = DeviceClass::Pen;
    // A mouse stroke on a height-grain brush (MOUSE_GRAIN_PRESSURE).
    bool _mouseGrainPressure = false;
    // Height mode: the share of the press tilt takes off before the opacity curve.
    double _tiltPress = 0;
    double _tiltRoundness = 0;
    std::vector<DynamicsRow> _dynamicsRows;
    TaperConst _taperConst;
    double _distanceCarry = 0;

    double _cr0x = 0, _cr0y = 0, _cr0p = 0;
    double _cr1x = 0, _cr1y = 0, _cr1p = 0;
    double _cr2x = 0, _cr2y = 0, _cr2p = 0;
    double _cr3x = 0, _cr3y = 0, _cr3p = 0;
    double _cr0v = 0, _cr1v = 0, _cr2v = 0, _cr3v = 0;
    double _cr0t = 0, _cr1t = 0, _cr2t = 0, _cr3t = 0;
    int _strokePointCount = 0;

    double _lastDabX = 0, _lastDabY = 0;
    double _cumulativeDistance = 0;

    double _lastVelX = 0, _lastVelY = 0, _lastVelTime = -1, _currentVelocity = 0;
    double _prevSmoothedPressure = -1;
    double _currentTiltX = 0, _currentTiltY = 0;

    std::optional<CurveLUT> _pressureLUT;  // JS null = identity
    std::optional<OneEuroFilter2D> _filterXY;
    Rng _rng{0};
    double _strokeRotationOffset = 0;

    std::vector<DabRecord> _dabBuffer;
    bool _needsBufferRender = false;
    double _endTaperGate = 1;
    bool _endTaperSuppressed = false;

    bool _catchupEnabled = false;
    bool _catchupActive = false;
    double _catchupMs = 0;
    double _catchupFloor = 1;
    double _catchupOpacityFloor = 1;
    double _catchupCurve = 1;
    bool _timeExplicit = false;
    std::vector<CatchupDab> _catchupDabs;
    size_t _catchupFirstUnconverged = 0;

    bool _settleEnabled = false;
    std::optional<SettleState> _settleState;

    // Route B (#770 P2): only while the catch-up is active; null = whatever
    // frame drains it, as before.
    std::unique_ptr<RouteBStroke<RouteBFire>> _routeB;
};

// JS constants (StrokeCoordinator.ts), for the files that implement the class.
constexpr double TAPER_LENGTH_SCALE = 6;
constexpr double TAPER_PRESSURE_CURVE_RANGE = 3;
constexpr double MOUSE_TAPER_START_LENGTH = 0.12;
constexpr double MOUSE_TAPER_END_LENGTH = 0.25;
constexpr double MOUSE_TAPER_SIZE = 0.6;
constexpr double MOUSE_TAPER_TIP = 0.15;
constexpr double MOUSE_GRAIN_PRESSURE = 0.5;
constexpr double TAPER_END_GATE_REFERENCE_DIAM_PER_SEC = 80;
constexpr double MIN_SPACING_FRACTION = 0.03;
constexpr size_t CATCHUP_PRUNE_THRESHOLD = 512;
constexpr double VELOCITY_MIN_DT = 0.006;
constexpr double VELOCITY_CUTOFF = 5;
constexpr double PRESSURE_FALLING_SMOOTHING_MAX = 0.7;
constexpr double WIDTH_CATCHUP_MAX_MS = 150;
constexpr double DOT_STROKE_MAX_TRAVEL_DIAMETERS = 0.25;
constexpr double DOT_STROKE_MIN_TRAVEL_PX = 2;

}  // namespace magerie::stroke
