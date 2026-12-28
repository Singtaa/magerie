// QuickShape's replay (#770 P1), ported line for line from
// js/src/brush/quickshape/replay.ts and shapePath.ts. Every expression keeps
// the JS evaluation order (a + b * c is a + (b * c); 2 * PI * r is
// (2 * PI) * r) and every Math.* call goes through jsmath:: (README.md).

#include "stroke/QuickShapeReplay.h"

#include "JsMath.h"
#include "stroke/StrokeMath.h"

#include <limits>

namespace magerie::stroke {

namespace {

constexpr double kPi = 3.141592653589793;   // Math.PI

// shapePath.ts isClosedShape.
bool IsClosedShape(QsShapeType t) {
    switch (t) {
        case QsShapeType::Line:
        case QsShapeType::Arc:
        case QsShapeType::Polyline:
            return false;
        default:
            return true;
    }
}

// The vertices of a sampled curve, i / segments of the way round, for
// i = 0..segments (`new Array(segments + 1)`).
template <typename At>
std::vector<QsVec2> SampleCurve(double segments, At at) {
    std::vector<QsVec2> out;
    for (double i = 0; i <= segments; i++) out.push_back(at(i));
    return out;
}

// shapePath.ts shapeToPath.
std::vector<QsVec2> ShapeToPath(const QsShape& shape, double brushSize) {
    const double stepRef = jsmath::Max(1, brushSize * 0.5);
    switch (shape.type) {
        case QsShapeType::Line:
            return {shape.from, shape.to};

        case QsShapeType::Circle: {
            const double perim = 2 * kPi * shape.r;
            const double segments = jsmath::Max(64, jsmath::Ceil(perim / stepRef));
            return SampleCurve(segments, [&](double i) {
                const double a = (i / segments) * 2 * kPi;
                return QsVec2{shape.cx + shape.r * jsmath::Cos(a), shape.cy + shape.r * jsmath::Sin(a)};
            });
        }

        case QsShapeType::Ellipse: {
            const double perim = 2 * kPi * jsmath::Sqrt(0.5 * (shape.rx * shape.rx + shape.ry * shape.ry));
            const double segments = jsmath::Max(64, jsmath::Ceil(perim / stepRef));
            const double cosT = jsmath::Cos(shape.theta), sinT = jsmath::Sin(shape.theta);
            return SampleCurve(segments, [&](double i) {
                const double a = (i / segments) * 2 * kPi;
                const double lx = shape.rx * jsmath::Cos(a);
                const double ly = shape.ry * jsmath::Sin(a);
                return QsVec2{shape.cx + cosT * lx - sinT * ly, shape.cy + sinT * lx + cosT * ly};
            });
        }

        case QsShapeType::Arc: {
            const double sweep = shape.endAngle - shape.startAngle;
            const double arcLen = jsmath::Abs(sweep) * shape.r;
            const double segments = jsmath::Max(32, jsmath::Ceil(arcLen / stepRef));
            return SampleCurve(segments, [&](double i) {
                const double a = shape.startAngle + (i / segments) * sweep;
                return QsVec2{shape.cx + shape.r * jsmath::Cos(a), shape.cy + shape.r * jsmath::Sin(a)};
            });
        }

        case QsShapeType::Rect: {
            const double cosT = jsmath::Cos(shape.theta), sinT = jsmath::Sin(shape.theta);
            const double hw = shape.w / 2, hh = shape.h / 2;
            const QsVec2 local[5] = {{-hw, -hh}, {hw, -hh}, {hw, hh}, {-hw, hh}, {-hw, -hh}};
            std::vector<QsVec2> out;
            for (const QsVec2& c : local) {
                out.push_back({shape.cx + cosT * c.x - sinT * c.y, shape.cy + sinT * c.x + cosT * c.y});
            }
            return out;
        }

        case QsShapeType::Quad:
            if (shape.points.size() < 4) return {};
            return {shape.points[0], shape.points[1], shape.points[2], shape.points[3], shape.points[0]};

        case QsShapeType::Triangle:
            if (shape.points.size() < 3) return {};
            return {shape.points[0], shape.points[1], shape.points[2], shape.points[0]};

        case QsShapeType::Polygon: {
            if (shape.points.size() < 2) return {};
            std::vector<QsVec2> out = shape.points;
            out.push_back(shape.points[0]);
            return out;
        }

        case QsShapeType::Polyline:
            return shape.points;
    }
    return {};
}

// replay.ts: the original stroke's pressure by arclength fraction.
struct PressureProfile {
    std::vector<double> fracs;
    std::vector<double> pressures;
};

PressureProfile BuildPressureProfile(const std::vector<QsPoint>& points) {
    if (points.empty()) return {{0, 1}, {1, 1}};
    if (points.size() == 1) return {{0, 1}, {points[0].pressure, points[0].pressure}};
    std::vector<double> cum{0};
    for (size_t i = 1; i < points.size(); i++) {
        const double dx = points[i].x - points[i - 1].x;
        const double dy = points[i].y - points[i - 1].y;
        cum.push_back(cum[i - 1] + jsmath::Sqrt(dx * dx + dy * dy));
    }
    const double total = cum.back();
    if (total < 1e-9) return {{0, 1}, {points[0].pressure, points[0].pressure}};
    PressureProfile p;
    for (double c : cum) p.fracs.push_back(c / total);
    for (const QsPoint& q : points) p.pressures.push_back(q.pressure);
    return p;
}

double SamplePressureProfile(const PressureProfile& p, double frac) {
    const double f = jsmath::Max(0, jsmath::Min(1, frac));
    if (f <= p.fracs[0]) return p.pressures[0];
    if (f >= p.fracs.back()) return p.pressures.back();
    size_t lo = 0, hi = p.fracs.size() - 1;
    while (hi - lo > 1) {
        const size_t mid = (lo + hi) >> 1;
        if (p.fracs[mid] <= f) lo = mid;
        else hi = mid;
    }
    const double segLen = p.fracs[hi] - p.fracs[lo];
    const double u = segLen > 1e-9 ? (f - p.fracs[lo]) / segLen : 0;
    return p.pressures[lo] + (p.pressures[hi] - p.pressures[lo]) * u;
}

struct Dyn {
    double size, dabOpacity, flow;
};

// replay.ts applyDynamics: pressure rows only.
Dyn ApplyDynamics(const StrokeSettings& s, double pressure) {
    auto ev = [&](const std::optional<DynamicsMapping>& m, double base) {
        return m ? base * EvalMapping(*m, pressure) : base;
    };
    const std::optional<DynamicsMapping> none;
    const std::optional<DynamicsMapping>& size = s.dynamics ? s.dynamics->size : none;
    const std::optional<DynamicsMapping>& opacity = s.dynamics ? s.dynamics->opacity : none;
    const std::optional<DynamicsMapping>& flow = s.dynamics ? s.dynamics->flow : none;
    const double baseFlow = s.flow.value_or(1);
    Dyn d;
    d.size = ev(size, s.size);
    d.dabOpacity = opacity ? jsmath::Max(0, jsmath::Min(1, ev(opacity, 1.0))) : 1.0;
    d.flow = flow ? jsmath::Max(0, jsmath::Min(1, ev(flow, baseFlow))) : baseFlow;
    return d;
}

// replay.ts computeRotation (never deterministic: no caller asks for it).
double ComputeRotation(const StrokeSettings& s, double dx, double dy, Rng& rng) {
    const std::string mode = s.rotationMode.value_or("random");
    if (mode == "fixed") return s.rotation.value_or(0);
    if (mode == "followStroke") {
        return dx * dx + dy * dy > 0.01 ? jsmath::Atan2(dy, dx) : 0;
    }
    return rng.Next() * kPi * 2;
}

WorldDab MakeDab(double x, double y, double pressure, const Dyn& dyn, double rotation) {
    WorldDab d;
    d.x = x;
    d.y = y;
    d.pressure = pressure;
    d.size = dyn.size;
    d.dabOpacity = dyn.dabOpacity * dyn.flow;
    d.rotation = rotation;
    d.flow = dyn.flow;
    return d;
}

}  // namespace

std::vector<WorldDab> ReplayQuickShape(const QsShape& shape, const std::vector<QsPoint>& originalPoints,
                                       const StrokeSettings& settings, uint32_t seed) {
    std::vector<WorldDab> dabs;
    const std::vector<QsVec2> path = ShapeToPath(shape, settings.size);
    if (path.size() < 2) return dabs;

    std::vector<double> cum{0};
    for (size_t i = 1; i < path.size(); i++) {
        const double dx = path[i].x - path[i - 1].x;
        const double dy = path[i].y - path[i - 1].y;
        cum.push_back(cum[i - 1] + jsmath::Sqrt(dx * dx + dy * dy));
    }
    const double total = cum.back();
    if (total < 1e-6) return dabs;

    Rng rng(seed);
    const PressureProfile profile = BuildPressureProfile(originalPoints);
    const bool closed = IsClosedShape(shape.type);
    // startOffset is 0 (no caller passes one): ((0 % 1) + 1) % 1 * total.
    const double startS = 0.0 * total;

    double prevX = path[0].x;
    double prevY = path[0].y;
    double walked = 0;
    double s = startS;
    const double minStep = jsmath::Max(0.5, settings.size * settings.spacing * 0.25);
    const double maxIter = jsmath::Ceil(total / minStep) + 16;

    for (double iter = 0; iter < maxIter && walked < total; iter++) {
        // Wrap s into [0, total) for closed shapes; stop past the end for open.
        if (closed) {
            if (s >= total) s -= total;
            else if (s < 0) s += total;
        } else if (s > total) {
            break;
        }

        size_t segIdx = 1;
        while (segIdx < cum.size() - 1 && cum[segIdx] < s) segIdx++;

        const QsVec2& a = path[segIdx - 1];
        const QsVec2& b = path[segIdx];
        const double segLen = cum[segIdx] - cum[segIdx - 1];
        const double u = segLen > 1e-9 ? (s - cum[segIdx - 1]) / segLen : 0;
        const double x = a.x + (b.x - a.x) * u;
        const double y = a.y + (b.y - a.y) * u;

        const double frac = closed ? walked / total : s / total;
        const double pressure = SamplePressureProfile(profile, frac);

        const Dyn dyn = ApplyDynamics(settings, pressure);
        const double rotation = ComputeRotation(settings, x - prevX, y - prevY, rng);
        dabs.push_back(MakeDab(x, y, pressure, dyn, rotation));

        prevX = x;
        prevY = y;

        const double stepSize = jsmath::Max(1, dyn.size * 2 * settings.spacing);
        s += stepSize;
        walked += stepSize;
    }

    // Open shapes: a final dab AT the endpoint, so the stroke does not fall
    // short of the recognized geometry.
    if (!closed) {
        const double endX = path.back().x;
        const double endY = path.back().y;
        const double gap = dabs.empty()
            ? std::numeric_limits<double>::infinity()
            : jsmath::Sqrt(jsmath::Pow(dabs.back().x - endX, 2) + jsmath::Pow(dabs.back().y - endY, 2));
        if (gap > 0.5 * settings.size * settings.spacing) {
            const double endPressure = SamplePressureProfile(profile, 1);
            const Dyn endDyn = ApplyDynamics(settings, endPressure);
            const double endRot = ComputeRotation(settings, endX - prevX, endY - prevY, rng);
            dabs.push_back(MakeDab(endX, endY, endPressure, endDyn, endRot));
        }
    }
    return dabs;
}

}  // namespace magerie::stroke
