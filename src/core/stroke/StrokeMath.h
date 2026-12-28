#pragma once

// The coordinator's helper math (#770), each a port of one JS module:
// Rng.ts, interpolation.ts, dynamics.ts, curve.ts, wetMix.ts. Declarations
// here; StrokeMath.cpp implements them (Rng is inline).

#include "JsMath.h"
#include "stroke/StrokeSettings.h"
#include "stroke/StrokeTypes.h"

#include <cstdint>
#include <optional>
#include <vector>

namespace magerie::stroke {

// Rng.ts: Mulberry32
using Rng = jsmath::Mulberry32;

// interpolation.ts

double SmoothingFactor(double dt, double cutoff);

struct FilterParams {
    double minCutoff;
    double beta;
};
FilterParams PositionFilterParams(double smoothing);

class OneEuroFilter2D {
public:
    OneEuroFilter2D(double minCutoff, double beta, double dCutoff = 1.0)
        : _minCutoff(minCutoff), _beta(beta), _dCutoff(dCutoff) {}
    void Filter(double x, double y, double timestamp, double& outX, double& outY);
    void Reset(double x, double y, double timestamp);

private:
    double _minCutoff, _beta, _dCutoff;
    double _x = 0, _y = 0, _dSpeed = 0, _lastTime = -1;
};

struct CRPoint {
    double x, y, p;
};
CRPoint CentripetalCR(double u,
                      double p0x, double p0y, double p0p,
                      double p1x, double p1y, double p1p,
                      double p2x, double p2y, double p2p,
                      double p3x, double p3y, double p3p,
                      double t0, double t1, double t2, double t3);
double KnotInterval(double prevT, double ax, double ay, double bx, double by);

// dynamics.ts

constexpr double VELOCITY_REFERENCE_DIAM_PER_SEC = 160;
constexpr double TILT_SIZE_MULTIPLIER_AT_FULL = 4.0;
constexpr double TILT_DEADZONE_ALTITUDE = 0.55;
constexpr double TILT_SATURATION_ALTITUDE = 0.9;

enum class DynamicsSource { Pressure, Velocity, StrokePosition, Tilt };
enum class DynamicsTarget { Size, Opacity, Flow };

struct DynamicsRow {
    DynamicsSource source;
    DynamicsTarget target;
    DynamicsMapping m;
};

// The inputs resolveMultiplier reads; an absent source reads 0 (`?? 0`).
struct DynamicsInputs {
    double pressure = 0;
    double velocity = 0;
    double tilt = 0;
    double strokePosition = 0;
};

double TiltSignal(double tiltX, double tiltY, double tiltAngleDeg);
double TiltOvalRotation(double rotation, double azimuth, double t);
double EvalMapping(const DynamicsMapping& m, double input);
double ResolveMultiplier(const std::vector<DynamicsRow>& rows, DynamicsTarget target, const DynamicsInputs& inputs);
double FlowSizeFactor(const StrokeSettings& s);
std::vector<DynamicsRow> BuildDynamicsRows(const StrokeSettings& s);

// curve.ts

// A Float32Array in JS: entries are float, read back as double.
using CurveLUT = std::vector<float>;
std::optional<CurveLUT> BuildCurveLUT(const std::optional<std::vector<CurvePoint>>& points);
double SampleCurveLUT(const CurveLUT& lut, double x);

// wetMix.ts

bool IsWetStroke(const StrokeSettings& s);
double ChargeLoad(double charge, double size, double cumulativeDist);
WetDabTerms ResolveWetMix(const StrokeSettings& s, double cumulativeDist, Rng& rng);
double ApplyWetMix(double dabOpacity, const StrokeSettings& s, double cumulativeDist, Rng& rng);

}  // namespace magerie::stroke
