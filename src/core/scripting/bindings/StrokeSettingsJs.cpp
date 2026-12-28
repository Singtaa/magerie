#include "scripting/bindings/StrokeSettingsJs.h"

#include <limits>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

namespace {

using stroke::BrushDynamics;
using stroke::CurvePoint;
using stroke::DynamicsMapping;
using stroke::StrokeSettings;

// A property, owned for the scope.
struct Prop {
    JSContext* ctx;
    ::JSValue v;
    // Only objects are read: a JS read of a property of undefined or null
    // throws, which no caller relies on.
    Prop(JSContext* c, ::JSValue obj, const char* key)
        : ctx(c), v(JS_IsObject(obj) ? JS_GetPropertyStr(c, obj, key) : JS_UNDEFINED) {}
    ~Prop() { JS_FreeValue(ctx, v); }
    Prop(const Prop&) = delete;
    Prop& operator=(const Prop&) = delete;
    // `?? x` takes the default for both undefined and null.
    bool Nullish() const { return JS_IsUndefined(v) || JS_IsNull(v); }
};

// ToNumber, as JS arithmetic converts (undefined -> NaN).
double ToNumber(JSContext* ctx, ::JSValue v) {
    double d = 0;
    if (JS_ToFloat64(ctx, &d, v) < 0) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return std::numeric_limits<double>::quiet_NaN();
    }
    return d;
}

double Raw(JSContext* ctx, ::JSValue obj, const char* key) {
    Prop p(ctx, obj, key);
    return ToNumber(ctx, p.v);
}

std::optional<double> OptNumber(JSContext* ctx, ::JSValue obj, const char* key) {
    Prop p(ctx, obj, key);
    if (p.Nullish()) return std::nullopt;
    return ToNumber(ctx, p.v);
}

std::optional<bool> OptBool(JSContext* ctx, ::JSValue obj, const char* key) {
    Prop p(ctx, obj, key);
    if (p.Nullish()) return std::nullopt;
    return JS_ToBool(ctx, p.v) > 0;
}

std::string ToStdString(JSContext* ctx, ::JSValue v) {
    const char* s = JS_ToCString(ctx, v);
    if (!s) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return {};
    }
    std::string out(s);
    JS_FreeCString(ctx, s);
    return out;
}

std::optional<std::string> OptString(JSContext* ctx, ::JSValue obj, const char* key) {
    Prop p(ctx, obj, key);
    if (p.Nullish()) return std::nullopt;
    return ToStdString(ctx, p.v);
}

std::optional<DynamicsMapping> OptMapping(JSContext* ctx, ::JSValue dynamics, const char* key) {
    Prop p(ctx, dynamics, key);
    if (p.Nullish()) return std::nullopt;
    DynamicsMapping m;
    m.min = Raw(ctx, p.v, "min");
    m.max = Raw(ctx, p.v, "max");
    m.curve = Raw(ctx, p.v, "curve");
    return m;
}

std::optional<std::vector<CurvePoint>> OptCurve(JSContext* ctx, ::JSValue obj, const char* key) {
    Prop p(ctx, obj, key);
    if (p.Nullish()) return std::nullopt;
    std::vector<CurvePoint> points;
    const double length = Raw(ctx, p.v, "length");
    for (uint32_t i = 0; length > 0 && i < (uint32_t)length; i++) {
        ::JSValue pt = JS_GetPropertyUint32(ctx, p.v, i);
        CurvePoint c;
        c.x = Raw(ctx, pt, "x");
        c.y = Raw(ctx, pt, "y");
        JS_FreeValue(ctx, pt);
        points.push_back(c);
    }
    return points;
}

}  // namespace

StrokeSettings ReadStrokeSettings(JSContext* ctx, ::JSValue obj) {
    StrokeSettings s;
    s.size = Raw(ctx, obj, "size");
    s.spacing = Raw(ctx, obj, "spacing");
    s.flow = OptNumber(ctx, obj, "flow");
    {
        Prop p(ctx, obj, "blendMode");
        s.blendMode = p.Nullish() ? std::string() : ToStdString(ctx, p.v);
    }

    s.taperStartLength = OptNumber(ctx, obj, "taperStartLength");
    s.taperEndLength = OptNumber(ctx, obj, "taperEndLength");
    s.taperSize = OptNumber(ctx, obj, "taperSize");
    s.taperOpacity = OptNumber(ctx, obj, "taperOpacity");
    s.taperPressure = OptNumber(ctx, obj, "taperPressure");
    s.taperTip = OptNumber(ctx, obj, "taperTip");

    s.pressureCurve = OptCurve(ctx, obj, "pressureCurve");
    s.tiltAngle = OptNumber(ctx, obj, "tiltAngle");
    s.tiltSize = OptNumber(ctx, obj, "tiltSize");
    s.tiltOpacity = OptNumber(ctx, obj, "tiltOpacity");
    s.tiltRoundness = OptNumber(ctx, obj, "tiltRoundness");
    {
        Prop p(ctx, obj, "dynamics");
        if (!p.Nullish()) {
            BrushDynamics d;
            d.size = OptMapping(ctx, p.v, "size");
            d.opacity = OptMapping(ctx, p.v, "opacity");
            d.flow = OptMapping(ctx, p.v, "flow");
            s.dynamics = d;
        }
    }

    s.smoothing = OptNumber(ctx, obj, "smoothing");
    s.pressureSmoothing = OptNumber(ctx, obj, "pressureSmoothing");
    s.fallOff = OptNumber(ctx, obj, "fallOff");
    s.flowSizeFrom = OptNumber(ctx, obj, "flowSizeFrom");
    s.flowSizeTo = OptNumber(ctx, obj, "flowSizeTo");
    s.flowSizeGain = OptNumber(ctx, obj, "flowSizeGain");
    s.count = OptNumber(ctx, obj, "count");
    s.countJitter = OptNumber(ctx, obj, "countJitter");

    s.rotationMode = OptString(ctx, obj, "rotationMode");
    s.pixelShape = OptString(ctx, obj, "pixelShape");
    s.rotationFollowStroke = OptBool(ctx, obj, "rotationFollowStroke");
    s.rotationScatter = OptNumber(ctx, obj, "rotationScatter");
    s.rotation = OptNumber(ctx, obj, "rotation");
    s.rotationRandomized = OptNumber(ctx, obj, "rotationRandomized");
    s.rotationFollowTilt = OptBool(ctx, obj, "rotationFollowTilt");

    s.jitterLateral = OptNumber(ctx, obj, "jitterLateral");
    s.jitterLinear = OptNumber(ctx, obj, "jitterLinear");
    s.spacingJitter = OptNumber(ctx, obj, "spacingJitter");

    s.grainApply = OptString(ctx, obj, "grainApply");

    s.pull = OptNumber(ctx, obj, "pull");
    s.wetMixBlur = OptNumber(ctx, obj, "wetMixBlur");
    s.wetMixBlurJitter = OptNumber(ctx, obj, "wetMixBlurJitter");
    s.dilution = OptNumber(ctx, obj, "dilution");
    s.charge = OptNumber(ctx, obj, "charge");
    s.wetnessJitter = OptNumber(ctx, obj, "wetnessJitter");
    return s;
}

} // namespace magerie
