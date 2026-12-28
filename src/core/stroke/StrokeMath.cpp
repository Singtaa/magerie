// The coordinator's helper math (#770): every StrokeMath.h declaration that is
// not inline, each a line-for-line port of the JS function it names. The
// byte-exact rules are in README.md: JS evaluation order, every temporary a
// double, every Math.* through jsmath::, no contraction.

#include "stroke/StrokeMath.h"

#include <cmath>
#include <cstddef>
#include <utility>

namespace magerie::stroke {

namespace {

// `a || b` on numbers: b when a is falsy (0, -0, NaN).
double OrNumber(double a, double b) {
    return (a == 0 || std::isnan(a)) ? b : a;
}

}  // namespace

// interpolation.ts

// smoothingFactor
double SmoothingFactor(double dt, double cutoff) {
    const double tau = 1 / (2 * jsmath::PI * cutoff);
    return 1 / (1 + tau / dt);
}

// positionFilterParams
FilterParams PositionFilterParams(double smoothing) {
    return {3.5 - smoothing * 2.5, 0.045 - smoothing * 0.035};
}

// OneEuroFilter2D.filter
void OneEuroFilter2D::Filter(double x, double y, double timestamp, double& outX, double& outY) {
    if (_lastTime < 0) {
        _x = x; _y = y; _dSpeed = 0; _lastTime = timestamp;
        outX = x;
        outY = y;
        return;
    }
    const double dt = jsmath::Max(0.004, timestamp - _lastTime);
    _lastTime = timestamp;

    // `**` is js_math_pow in QuickJS, so Pow, not a multiply.
    const double eSpeed = jsmath::Sqrt(jsmath::Pow(x - _x, 2) + jsmath::Pow(y - _y, 2)) / dt;
    const double aSpeed = SmoothingFactor(dt, _dCutoff);
    _dSpeed = aSpeed * eSpeed + (1 - aSpeed) * _dSpeed;

    const double cutoff = _minCutoff + _beta * _dSpeed;
    const double a = SmoothingFactor(dt, cutoff);
    _x = a * x + (1 - a) * _x;
    _y = a * y + (1 - a) * _y;
    outX = _x;
    outY = _y;
}

// OneEuroFilter2D.reset
void OneEuroFilter2D::Reset(double x, double y, double timestamp) {
    _x = x; _y = y; _dSpeed = 0; _lastTime = timestamp;
}

// centripetalCR
CRPoint CentripetalCR(double u,
                      double p0x, double p0y, double p0p,
                      double p1x, double p1y, double p1p,
                      double p2x, double p2y, double p2p,
                      double p3x, double p3y, double p3p,
                      double t0, double t1, double t2, double t3) {
    const double t = t1 + u * (t2 - t1);

    const double dt10 = OrNumber(t1 - t0, 1e-6);
    const double dt21 = OrNumber(t2 - t1, 1e-6);
    const double dt32 = OrNumber(t3 - t2, 1e-6);

    const double w01a = (t1 - t) / dt10, w01b = (t - t0) / dt10;
    const double w12a = (t2 - t) / dt21, w12b = (t - t1) / dt21;
    const double w23a = (t3 - t) / dt32, w23b = (t - t2) / dt32;

    const double a1x = p0x * w01a + p1x * w01b;
    const double a1y = p0y * w01a + p1y * w01b;
    const double a1p = p0p * w01a + p1p * w01b;
    const double a2x = p1x * w12a + p2x * w12b;
    const double a2y = p1y * w12a + p2y * w12b;
    const double a2p = p1p * w12a + p2p * w12b;
    const double a3x = p2x * w23a + p3x * w23b;
    const double a3y = p2y * w23a + p3y * w23b;
    const double a3p = p2p * w23a + p3p * w23b;

    const double dt20 = OrNumber(t2 - t0, 1e-6);
    const double dt31 = OrNumber(t3 - t1, 1e-6);

    const double w02a = (t2 - t) / dt20, w02b = (t - t0) / dt20;
    const double w13a = (t3 - t) / dt31, w13b = (t - t1) / dt31;

    const double b1x = a1x * w02a + a2x * w02b;
    const double b1y = a1y * w02a + a2y * w02b;
    const double b1p = a1p * w02a + a2p * w02b;
    const double b2x = a2x * w13a + a3x * w13b;
    const double b2y = a2y * w13a + a3y * w13b;
    const double b2p = a2p * w13a + a3p * w13b;

    const double cx = b1x * w12a + b2x * w12b;
    const double cy = b1y * w12a + b2y * w12b;
    const double cp = b1p * w12a + b2p * w12b;

    return {cx, cy, cp};
}

// knotInterval
double KnotInterval(double prevT, double ax, double ay, double bx, double by) {
    const double dx = bx - ax;
    const double dy = by - ay;
    const double distSq = dx * dx + dy * dy;
    if (distSq < 1e-8) return prevT + 1e-4;
    return prevT + jsmath::Sqrt(jsmath::Sqrt(distSq));
}

// dynamics.ts

// tiltSignal
double TiltSignal(double tiltX, double tiltY, double tiltAngleDeg) {
    const double altitude = jsmath::Min(1, jsmath::Hypot(tiltX, tiltY));
    const double angleFrac = jsmath::Min(1, jsmath::Max(0, tiltAngleDeg / 90));
    const double low = TILT_DEADZONE_ALTITUDE + angleFrac * (TILT_SATURATION_ALTITUDE - TILT_DEADZONE_ALTITUDE);
    const double denom = jsmath::Max(1e-4, TILT_SATURATION_ALTITUDE - low);
    return jsmath::Max(0, jsmath::Min(1, (altitude - low) / denom));
}

// tiltOvalRotation
double TiltOvalRotation(double rotation, double azimuth, double t) {
    double d = azimuth - rotation;
    d -= jsmath::PI * jsmath::Round(d / jsmath::PI);
    return rotation + d * t;
}

// evalMapping. A NaN curve (a mapping missing it) takes the Pow branch, as
// `undefined === 1` is false in JS.
double EvalMapping(const DynamicsMapping& m, double input) {
    const double clamped = jsmath::Max(0, jsmath::Min(1, input));
    const double t = m.curve == 1 ? clamped : jsmath::Pow(clamped, m.curve);
    return m.min + (m.max - m.min) * t;
}

// flowSizeFactor: 1 exactly when the brush sets no gain.
double FlowSizeFactor(const StrokeSettings& s) {
    const double gain = s.flowSizeGain.value_or(0);
    if (gain == 0) return 1;
    const double from = s.flowSizeFrom.value_or(0);
    const double to = s.flowSizeTo.value_or(from);
    const double diameter = s.size * 2;
    const double t = to > from ? jsmath::Max(0, jsmath::Min(1, (diameter - from) / (to - from))) : (diameter >= from ? 1 : 0);
    return 1 + gain * t;
}

// resolveMultiplier (`inputs[r.source] ?? 0`: every DynamicsInputs field
// defaults to 0, and a NaN input stays NaN, as `??` keeps it).
double ResolveMultiplier(const std::vector<DynamicsRow>& rows, DynamicsTarget target, const DynamicsInputs& inputs) {
    double mult = 1;
    for (const DynamicsRow& r : rows) {
        if (r.target != target) continue;
        double input = 0;
        switch (r.source) {
            case DynamicsSource::Pressure: input = inputs.pressure; break;
            case DynamicsSource::Velocity: input = inputs.velocity; break;
            case DynamicsSource::StrokePosition: input = inputs.strokePosition; break;
            case DynamicsSource::Tilt: input = inputs.tilt; break;
        }
        mult *= EvalMapping(r.m, input);
    }
    return mult;
}

// buildDynamicsRows
std::vector<DynamicsRow> BuildDynamicsRows(const StrokeSettings& s) {
    std::vector<DynamicsRow> rows;
    if (s.dynamics) {
        const BrushDynamics& d = *s.dynamics;
        if (d.size) rows.push_back({DynamicsSource::Pressure, DynamicsTarget::Size, *d.size});
        if (d.opacity) rows.push_back({DynamicsSource::Pressure, DynamicsTarget::Opacity, *d.opacity});
        if (d.flow) rows.push_back({DynamicsSource::Pressure, DynamicsTarget::Flow, *d.flow});
    }
    const double tiltSize = s.tiltSize.value_or(0);
    if (tiltSize > 0) {
        DynamicsMapping m;
        m.min = 1;
        m.max = 1 + tiltSize * (TILT_SIZE_MULTIPLIER_AT_FULL - 1);
        m.curve = 1;
        rows.push_back({DynamicsSource::Tilt, DynamicsTarget::Size, m});
    }
    // Height mode: tilt lowers the press into the curve instead (HeightTiltPress).
    const double tiltOpacity = s.grainApply.value_or("") == "height" ? 0 : s.tiltOpacity.value_or(0);
    if (tiltOpacity > 0) {
        DynamicsMapping m;
        m.min = 1;
        m.max = jsmath::Max(0, 1 - tiltOpacity);
        m.curve = 1;
        rows.push_back({DynamicsSource::Tilt, DynamicsTarget::Opacity, m});
    }
    return rows;
}

// curve.ts

namespace {

constexpr size_t LUT_SIZE = 256;

// isIdentity
bool IsIdentity(const std::vector<CurvePoint>& points) {
    return points.size() == 2
        && points[0].x == 0 && points[0].y == 0
        && points[1].x == 1 && points[1].y == 1;
}

// Array.prototype.sort as QuickJS runs it (js_array_sort, rqsort in
// cutils.c) under sanitize's comparator `(a, b) => a.x - b.x`. A consistent
// comparator has one stable order, but a NaN x compares "equal" to every
// point, and then the order is whatever rqsort's steps make it: so this
// follows rqsort step for step, with element indices for its byte pointers.
struct SortSlot {
    CurvePoint p;
    size_t pos;  // the index before sorting: QuickJS breaks ties on it
};

// js_array_cmp_generic: the sign of the comparator's result (NaN reads 0),
// then the original index.
int SlotCmp(const SortSlot& a, const SortSlot& b) {
    const double val = a.p.x - b.p.x;
    const int cmp = (val > 0) - (val < 0);
    if (cmp != 0) return cmp;
    return (a.pos > b.pos) - (a.pos < b.pos);
}

// heapsortx: rqsort's fallback past depth 50.
void HeapSortX(SortSlot* base, size_t nmemb) {
    if (nmemb > 1) {
        size_t i = nmemb / 2;
        const size_t n = nmemb;
        size_t c, r;
        while (i > 0) {
            i -= 1;
            for (r = i; (c = r * 2 + 1) < n; r = c) {
                if (c < n - 1 && SlotCmp(base[c], base[c + 1]) <= 0) c += 1;
                if (SlotCmp(base[r], base[c]) > 0) break;
                std::swap(base[r], base[c]);
            }
        }
        for (i = n - 1; i > 0; i -= 1) {
            std::swap(base[0], base[i]);
            for (r = 0; (c = r * 2 + 1) < i; r = c) {
                if (c < i - 1 && SlotCmp(base[c], base[c + 1]) <= 0) c += 1;
                if (SlotCmp(base[r], base[c]) > 0) break;
                std::swap(base[r], base[c]);
            }
        }
    }
}

// med3
size_t Med3(const std::vector<SortSlot>& v, size_t a, size_t b, size_t c) {
    return SlotCmp(v[a], v[b]) < 0
        ? (SlotCmp(v[b], v[c]) < 0 ? b : (SlotCmp(v[a], v[c]) < 0 ? c : a))
        : (SlotCmp(v[b], v[c]) > 0 ? b : (SlotCmp(v[a], v[c]) < 0 ? a : c));
}

// swap_block: swap the `span` elements at a with the `span` at b (disjoint).
void SwapBlock(std::vector<SortSlot>& v, size_t a, size_t b, size_t span) {
    for (size_t k = 0; k < span; k++) std::swap(v[a + k], v[b + k]);
}

// rqsort
void RqSort(std::vector<SortSlot>& v) {
    struct Frame {
        size_t base;
        size_t count;
        int depth;
    };
    size_t nmemb = v.size();
    if (nmemb < 2) return;

    std::vector<Frame> stack;
    stack.push_back({0, nmemb, 0});

    while (!stack.empty()) {
        const Frame f = stack.back();
        stack.pop_back();
        size_t ptr = f.base;
        nmemb = f.count;
        int depth = f.depth;

        while (nmemb > 6) {
            if (++depth > 50) {
                HeapSortX(v.data() + ptr, nmemb);
                nmemb = 0;
                break;
            }
            // Median of 3 from the 1/4, 1/2, 3/4 positions, moved to the start.
            const size_t m4 = nmemb >> 2;
            const size_t m = Med3(v, ptr + m4, ptr + 2 * m4, ptr + 3 * m4);
            std::swap(v[ptr], v[m]);
            size_t i = 1, lt = 1;
            size_t pi = ptr + 1, plt = ptr + 1;
            size_t gt = nmemb;
            size_t pj = ptr + nmemb, pgt = ptr + nmemb;
            const size_t top = ptr + nmemb;
            int c;
            for (;;) {
                while (pi < pj && (c = SlotCmp(v[ptr], v[pi])) >= 0) {
                    if (c == 0) {
                        std::swap(v[plt], v[pi]);
                        lt++;
                        plt++;
                    }
                    i++;
                    pi++;
                }
                while (pi < --pj && (c = SlotCmp(v[ptr], v[pj])) <= 0) {
                    if (c == 0) {
                        gt--;
                        pgt--;
                        std::swap(v[pgt], v[pj]);
                    }
                }
                if (pi >= pj) break;
                std::swap(v[pi], v[pj]);
                i++;
                pi++;
            }
            // Move the elements equal to the pivot to the middle.
            size_t span = plt - ptr;
            size_t span2 = pi - plt;
            lt = i - lt;
            if (span > span2) span = span2;
            SwapBlock(v, ptr, pi - span, span);
            span = top - pgt;
            span2 = pgt - pi;
            pgt = top - span2;
            gt = nmemb - (gt - i);
            if (span > span2) span = span2;
            SwapBlock(v, pi, top - span, span);

            // Stack the larger part, keep going on the smaller.
            if (lt > nmemb - gt) {
                stack.push_back({ptr, lt, depth});
                ptr = pgt;
                nmemb -= gt;
            } else {
                stack.push_back({pgt, nmemb - gt, depth});
                nmemb = lt;
            }
        }
        // Insertion sort for small fragments.
        for (size_t pi = ptr + 1, top = ptr + nmemb; pi < top; pi++) {
            for (size_t pj = pi; pj > ptr && SlotCmp(v[pj - 1], v[pj]) > 0; pj--) std::swap(v[pj], v[pj - 1]);
        }
    }
}

// sanitize
std::vector<CurvePoint> Sanitize(const std::vector<CurvePoint>& points) {
    std::vector<SortSlot> sorted;
    sorted.reserve(points.size());
    for (size_t k = 0; k < points.size(); k++) sorted.push_back({points[k], k});
    RqSort(sorted);
    std::vector<CurvePoint> out;
    for (const SortSlot& slot : sorted) {
        const CurvePoint& p = slot.p;
        if (!out.empty() && jsmath::Abs(p.x - out.back().x) < 1e-9) continue;
        out.push_back({p.x, p.y});
    }
    return out;
}

// clamp01 (keeps -0: `-0 < 0` is false).
double Clamp01(double v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

// evalCurve. `points` is sanitized with at least 2 entries; the segment walk
// stops by n - 2 because the early return took every cx >= the last x.
double EvalCurve(const std::vector<CurvePoint>& points, double x) {
    const size_t n = points.size();
    const double cx = jsmath::Max(0, jsmath::Min(1, x));
    if (cx <= points[0].x) return Clamp01(points[0].y);
    if (cx >= points[n - 1].x) return Clamp01(points[n - 1].y);

    std::vector<double> dx(n - 1);
    std::vector<double> slope(n - 1);
    for (size_t i = 0; i < n - 1; i++) {
        dx[i] = points[i + 1].x - points[i].x;
        slope[i] = (points[i + 1].y - points[i].y) / dx[i];
    }

    std::vector<double> m(n);
    m[0] = slope[0];
    m[n - 1] = slope[n - 2];
    for (size_t i = 1; i < n - 1; i++) {
        if (slope[i - 1] * slope[i] <= 0) {
            m[i] = 0;
        } else {
            m[i] = (slope[i - 1] + slope[i]) / 2;
        }
    }
    for (size_t i = 0; i < n - 1; i++) {
        if (slope[i] == 0) {
            m[i] = 0;
            m[i + 1] = 0;
            continue;
        }
        const double a = m[i] / slope[i];
        const double b = m[i + 1] / slope[i];
        const double h = a * a + b * b;
        if (h > 9) {
            const double t = 3 / jsmath::Sqrt(h);
            m[i] = t * a * slope[i];
            m[i + 1] = t * b * slope[i];
        }
    }

    size_t i = 0;
    while (i < n - 1 && cx > points[i + 1].x) i++;
    const double h = dx[i];
    const double t = (cx - points[i].x) / h;
    const double t2 = t * t;
    const double t3 = t2 * t;
    const double h00 = 2 * t3 - 3 * t2 + 1;
    const double h10 = t3 - 2 * t2 + t;
    const double h01 = -2 * t3 + 3 * t2;
    const double h11 = t3 - t2;
    const double y = h00 * points[i].y + h10 * h * m[i] + h01 * points[i + 1].y + h11 * h * m[i + 1];
    return Clamp01(y);
}

// `lut[index]` on a Float32Array: the float entry widened, or undefined (NaN
// in arithmetic, the bits QuickJS reads undefined as) off an integer index.
double LutAt(const CurveLUT& lut, double index) {
    if (index >= 0 && index < static_cast<double>(lut.size()) && jsmath::Floor(index) == index) {
        return static_cast<double>(lut[static_cast<size_t>(index)]);
    }
    return NAN;
}

}  // namespace

// buildCurveLUT (JS null = std::nullopt). A Float32Array store rounds to float.
std::optional<CurveLUT> BuildCurveLUT(const std::optional<std::vector<CurvePoint>>& points) {
    if (!points || points->size() < 2) return std::nullopt;
    if (IsIdentity(*points)) return std::nullopt;
    const std::vector<CurvePoint> pts = Sanitize(*points);
    if (pts.size() < 2 || IsIdentity(pts)) return std::nullopt;
    CurveLUT lut(LUT_SIZE);
    for (size_t i = 0; i < LUT_SIZE; i++) {
        lut[i] = static_cast<float>(EvalCurve(pts, static_cast<double>(i) / static_cast<double>(LUT_SIZE - 1)));
    }
    return lut;
}

// sampleCurveLUT.
double SampleCurveLUT(const CurveLUT& lut, double x) {
    const double length = static_cast<double>(lut.size());
    const double c = jsmath::Max(0, jsmath::Min(1, x));
    const double f = c * (length - 1);
    const double i = jsmath::Floor(f);
    if (i >= length - 1) return LutAt(lut, length - 1);
    // A NaN x floors to a NaN index, and `lut[NaN]` is undefined. QuickJS's
    // undefined * NaN keeps the undefined's NaN, so the result is NAN whatever
    // x's payload (measured); a C++ NAN * NaN would keep either, by codegen.
    if (std::isnan(i)) return NAN;
    const double frac = f - i;
    return LutAt(lut, i) * (1 - frac) + LutAt(lut, i + 1) * frac;
}

// wetMix.ts

// isWetStroke
bool IsWetStroke(const StrokeSettings& s) {
    return s.pull.value_or(0) > 0 || s.wetMixBlur.value_or(0) > 0;
}

// chargeLoad
double ChargeLoad(double charge, double size, double cumulativeDist) {
    const double c = jsmath::Max(0, jsmath::Min(1, charge));
    if (c >= 0.999) return 1;
    const double diameter = jsmath::Max(1, size * 2);
    const double fadeLength = diameter * 4 / (1 - c);
    return jsmath::Max(0, 1 - cumulativeDist / fadeLength);
}

// resolveWetMix. Draws from rng only when a jitter is set.
WetDabTerms ResolveWetMix(const StrokeSettings& s, double cumulativeDist, Rng& rng) {
    const double dilution = s.dilution.value_or(0);
    const double charge = s.charge.value_or(1);
    const double jitter = s.wetnessJitter.value_or(0);
    const double pull = s.pull.value_or(0);
    const double blur = s.wetMixBlur.value_or(0);
    const double blurJitter = s.wetMixBlurJitter.value_or(0);

    double effectiveDilution = dilution;
    double effectivePull = pull;
    if (jitter > 0) {
        const double noise = (rng.Next() * 2 - 1) * jitter * 0.5;
        effectiveDilution = jsmath::Max(0, jsmath::Min(1, dilution + noise));
        if (pull > 0) effectivePull = jsmath::Max(0, jsmath::Min(1, pull + noise));
    }
    const double deposit = (1 - effectiveDilution) * ChargeLoad(charge, s.size, cumulativeDist);

    double blurRadius = 0;
    if (blur > 0) {
        double amount = blur;
        if (blurJitter > 0) amount *= 1 - rng.Next() * blurJitter;
        blurRadius = jsmath::Max(0, amount * s.size * 0.5);
    }

    WetDabTerms terms;
    terms.pull = effectivePull;
    terms.deposit = deposit;
    terms.blurRadius = blurRadius;
    return terms;
}

// applyWetMix
double ApplyWetMix(double dabOpacity, const StrokeSettings& s, double cumulativeDist, Rng& rng) {
    const double dilution = s.dilution.value_or(0);
    const double charge = s.charge.value_or(1);
    const double jitter = s.wetnessJitter.value_or(0);
    if (dilution == 0 && charge >= 0.999 && jitter == 0) {
        return dabOpacity;
    }
    return dabOpacity * ResolveWetMix(s, cumulativeDist, rng).deposit;
}

}  // namespace magerie::stroke
