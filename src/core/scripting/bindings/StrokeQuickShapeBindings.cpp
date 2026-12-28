#include "scripting/bindings/StrokeQuickShapeBindings.h"

#include "scripting/bindings/StrokeSettingsJs.h"
#include "stroke/QuickShapeReplay.h"

#include <limits>
#include <string>
#include <vector>

namespace magerie {

namespace {

using stroke::QsPoint;
using stroke::QsShape;
using stroke::QsShapeType;
using stroke::QsVec2;

// A number the replay reads raw: ToNumber, as JS arithmetic converts it
// (undefined -> NaN; StrokeSettingsJs.h's rule for raw fields).
double Raw(const JSValue& obj, const char* key) {
    if (!obj.IsObject()) return std::numeric_limits<double>::quiet_NaN();
    return obj.GetProperty(key).ToNumber();
}

QsVec2 Vec(const JSValue& v) {
    return {Raw(v, "x"), Raw(v, "y")};
}

std::vector<QsVec2> Vecs(const JSValue& arr) {
    std::vector<QsVec2> out;
    if (!arr.IsArray()) return out;
    const uint32_t n = (uint32_t)Raw(arr, "length");
    for (uint32_t i = 0; i < n; i++) out.push_back(Vec(arr.GetIndex(i)));
    return out;
}

bool ReadShape(const JSValue& js, QsShape& shape) {
    if (!js.IsObject()) return false;
    const std::string type = js.GetProperty("type").ToString();
    if (type == "line") shape.type = QsShapeType::Line;
    else if (type == "circle") shape.type = QsShapeType::Circle;
    else if (type == "ellipse") shape.type = QsShapeType::Ellipse;
    else if (type == "arc") shape.type = QsShapeType::Arc;
    else if (type == "rect") shape.type = QsShapeType::Rect;
    else if (type == "quad") shape.type = QsShapeType::Quad;
    else if (type == "triangle") shape.type = QsShapeType::Triangle;
    else if (type == "polygon") shape.type = QsShapeType::Polygon;
    else if (type == "polyline") shape.type = QsShapeType::Polyline;
    else return false;
    shape.from = Vec(js.GetProperty("from"));
    shape.to = Vec(js.GetProperty("to"));
    shape.cx = Raw(js, "cx");
    shape.cy = Raw(js, "cy");
    shape.r = Raw(js, "r");
    shape.rx = Raw(js, "rx");
    shape.ry = Raw(js, "ry");
    shape.theta = Raw(js, "theta");
    shape.w = Raw(js, "w");
    shape.h = Raw(js, "h");
    shape.startAngle = Raw(js, "startAngle");
    shape.endAngle = Raw(js, "endAngle");
    if (shape.type == QsShapeType::Quad || shape.type == QsShapeType::Triangle) {
        shape.points = Vecs(js.GetProperty("corners"));
    } else if (shape.type == QsShapeType::Polygon || shape.type == QsShapeType::Polyline) {
        shape.points = Vecs(js.GetProperty("vertices"));
    }
    return true;
}

std::vector<QsPoint> ReadPoints(const JSValue& arr) {
    std::vector<QsPoint> out;
    if (!arr.IsArray()) return out;
    const uint32_t n = (uint32_t)Raw(arr, "length");
    for (uint32_t i = 0; i < n; i++) {
        JSValue p = arr.GetIndex(i);
        out.push_back({Raw(p, "x"), Raw(p, "y"), Raw(p, "pressure")});
    }
    return out;
}

}  // namespace

void StrokeQuickShapeBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    // The shared magerie.stroke object: other pieces add to it too.
    JSValue strokeNS = magerieNS.GetProperty("stroke");
    if (!strokeNS.IsObject()) {
        strokeNS = runtime.NewObject();
        magerieNS.SetProperty("stroke", strokeNS.Dup());
    }

    strokeNS.SetProperty("replayQuickShape", runtime.NewFunction("replayQuickShape",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue out = JS_NewArray(c);
            if (argc < 4) return JSValue(c, out);
            QsShape shape;
            if (!ReadShape(JSValue(c, JS_DupValue(c, argv[0])), shape)) return JSValue(c, out);
            const std::vector<QsPoint> points = ReadPoints(JSValue(c, JS_DupValue(c, argv[1])));
            const stroke::StrokeSettings settings = ReadStrokeSettings(c, argv[2]);
            uint32_t seed = 0;
            JS_ToUint32(c, &seed, argv[3]);
            const std::vector<stroke::WorldDab> dabs = stroke::ReplayQuickShape(shape, points, settings, seed);
            for (size_t i = 0; i < dabs.size(); i++) {
                const stroke::WorldDab& d = dabs[i];
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "x", JS_NewFloat64(c, d.x));
                JS_SetPropertyStr(c, o, "y", JS_NewFloat64(c, d.y));
                JS_SetPropertyStr(c, o, "pressure", JS_NewFloat64(c, d.pressure));
                JS_SetPropertyStr(c, o, "size", JS_NewFloat64(c, d.size));
                JS_SetPropertyStr(c, o, "dabOpacity", JS_NewFloat64(c, d.dabOpacity));
                JS_SetPropertyStr(c, o, "rotation", JS_NewFloat64(c, d.rotation));
                JS_SetPropertyStr(c, o, "flow", JS_NewFloat64(c, d.flow));
                JS_SetPropertyUint32(c, out, (uint32_t)i, o);
            }
            return JSValue(c, out);
        }));
}

} // namespace magerie
