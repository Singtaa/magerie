#include "scripting/bindings/LassoBindings.h"
#include "lasso/LassoMask.h"
#include "canvas/LassoState.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSRuntime.h"

#include <cstring>
#include <vector>

namespace magerie {

namespace {

LassoOpType ParseOpType(const char* s) {
    // Default = replace. Compare against the JS-side string literals.
    if (!s) return LassoOpType::Replace;
    if (std::strcmp(s, "union") == 0) return LassoOpType::Union;
    if (std::strcmp(s, "subtract") == 0) return LassoOpType::Subtract;
    if (std::strcmp(s, "intersect") == 0) return LassoOpType::Intersect;
    if (std::strcmp(s, "xor") == 0) return LassoOpType::Xor;
    return LassoOpType::Replace;
}

// Read `obj.<name>` as a finite double, defaulting to 0 on missing/non-numeric.
double ReadNumberProp(JSContext* c, ::JSValue obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    double out = 0.0;
    if (!JS_IsUndefined(v) && !JS_IsNull(v)) {
        JS_ToFloat64(c, &out, v);
    }
    JS_FreeValue(c, v);
    return out;
}

// Read an Array<{x: number, y: number}> JS value into parallel float vectors.
// Frees intermediate JSValues as it goes — caller doesn't need to clean up.
void ReadPolygon(JSContext* c, ::JSValue polyArr,
                 std::vector<float>& outX, std::vector<float>& outY) {
    ::JSValue lengthVal = JS_GetPropertyStr(c, polyArr, "length");
    int32_t n = 0;
    JS_ToInt32(c, &n, lengthVal);
    JS_FreeValue(c, lengthVal);
    if (n <= 0) return;

    outX.reserve((size_t)n);
    outY.reserve((size_t)n);
    for (int32_t i = 0; i < n; i++) {
        ::JSValue ptObj = JS_GetPropertyUint32(c, polyArr, (uint32_t)i);
        outX.push_back((float)ReadNumberProp(c, ptObj, "x"));
        outY.push_back((float)ReadNumberProp(c, ptObj, "y"));
        JS_FreeValue(c, ptObj);
    }
}

// Read a JS Array<Array<{x, y}>> as a vector<LassoClipPolygon>. Used for
// the optional `clipPolygons` argument that constrains the output mask
// to the union of the listed polygons (each polygon is an Image-node
// canvas extent in world coords). Polygons with < 3 vertices are skipped.
void ReadClipPolygons(JSContext* c, ::JSValue arr,
                      std::vector<LassoClipPolygon>& out) {
    if (JS_IsUndefined(arr) || JS_IsNull(arr)) return;
    ::JSValue lengthVal = JS_GetPropertyStr(c, arr, "length");
    int32_t n = 0;
    JS_ToInt32(c, &n, lengthVal);
    JS_FreeValue(c, lengthVal);

    out.reserve((size_t)n);
    for (int32_t i = 0; i < n; i++) {
        ::JSValue polyArr = JS_GetPropertyUint32(c, arr, (uint32_t)i);
        LassoClipPolygon cp;
        ReadPolygon(c, polyArr, cp.x, cp.y);
        JS_FreeValue(c, polyArr);
        if (cp.x.size() >= 3) out.push_back(std::move(cp));
    }
}

// Read an ops list (JS Array<{type, polygon}>) into a vector of native
// LassoOp. Skips ops whose polygon has fewer than 3 vertices.
void ReadOps(JSContext* c, ::JSValue opsArr, std::vector<LassoOp>& out) {
    ::JSValue lengthVal = JS_GetPropertyStr(c, opsArr, "length");
    int32_t opCount = 0;
    JS_ToInt32(c, &opCount, lengthVal);
    JS_FreeValue(c, lengthVal);

    out.reserve((size_t)opCount);
    for (int32_t i = 0; i < opCount; i++) {
        ::JSValue opObj = JS_GetPropertyUint32(c, opsArr, (uint32_t)i);

        ::JSValue typeVal = JS_GetPropertyStr(c, opObj, "type");
        const char* typeStr = JS_ToCString(c, typeVal);
        LassoOpType opType = ParseOpType(typeStr);
        if (typeStr) JS_FreeCString(c, typeStr);
        JS_FreeValue(c, typeVal);

        ::JSValue polyArr = JS_GetPropertyStr(c, opObj, "polygon");
        LassoOp op;
        op.type = opType;
        ReadPolygon(c, polyArr, op.polygonX, op.polygonY);
        JS_FreeValue(c, polyArr);
        JS_FreeValue(c, opObj);

        if (op.polygonX.size() >= 3) {
            out.push_back(std::move(op));
        }
    }
}

} // anonymous namespace

void LassoBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto lassoNS = runtime.NewObject();

    lassoNS.SetProperty("rasterizeAndTrace", runtime.NewFunction("rasterizeAndTrace",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewArray(c));

            // Read pxPerUnit
            double pxPerUnit = 1.0;
            JS_ToFloat64(c, &pxPerUnit, argv[2]);
            if (!(pxPerUnit > 0.0)) return JSValue(c, JS_NewArray(c));

            // Read bbox
            LassoBbox bbox;
            bbox.minX = (float)ReadNumberProp(c, argv[1], "minX");
            bbox.minY = (float)ReadNumberProp(c, argv[1], "minY");
            bbox.maxX = (float)ReadNumberProp(c, argv[1], "maxX");
            bbox.maxY = (float)ReadNumberProp(c, argv[1], "maxY");

            // Read ops
            std::vector<LassoOp> ops;
            ReadOps(c, argv[0], ops);
            if (ops.empty()) return JSValue(c, JS_NewArray(c));

            // Read optional clipPolygons
            std::vector<LassoClipPolygon> clipPolygons;
            if (argc >= 4) ReadClipPolygons(c, argv[3], clipPolygons);

            // Run algorithm
            std::vector<LassoPolyline> polylines = LassoMask::RasterizeAndTrace(
                ops, bbox, (float)pxPerUnit, clipPolygons
            );

            // Build output
            // Result format: Array<{x: number[], y: number[]}>. Per-vertex
            // JS_NewFloat64 + JS_SetPropertyUint32 are the dominant
            // marshalling cost, so the JS side does as little post-
            // processing as possible (just a single map() to Vec2 + a
            // Douglas-Peucker pass).
            ::JSValue resultArr = JS_NewArray(c);
            for (size_t i = 0; i < polylines.size(); i++) {
                const auto& p = polylines[i];
                ::JSValue polyObj = JS_NewObject(c);

                ::JSValue xArr = JS_NewArray(c);
                ::JSValue yArr = JS_NewArray(c);
                for (size_t j = 0; j < p.x.size(); j++) {
                    JS_SetPropertyUint32(c, xArr, (uint32_t)j, JS_NewFloat64(c, (double)p.x[j]));
                    JS_SetPropertyUint32(c, yArr, (uint32_t)j, JS_NewFloat64(c, (double)p.y[j]));
                }
                JS_SetPropertyStr(c, polyObj, "x", xArr);
                JS_SetPropertyStr(c, polyObj, "y", yArr);

                JS_SetPropertyUint32(c, resultArr, (uint32_t)i, polyObj);
            }
            return JSValue(c, resultArr);
        }));

    lassoNS.SetProperty("rasterizeOpsToMask", runtime.NewFunction("rasterizeOpsToMask",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) {
                return JSValue(c, JS_NewUint8ArrayCopy(c, nullptr, 0));
            }

            double originX = 0.0, originY = 0.0, pxPerUnit = 1.0;
            JS_ToFloat64(c, &originX, argv[1]);
            JS_ToFloat64(c, &originY, argv[2]);
            JS_ToFloat64(c, &pxPerUnit, argv[3]);
            int32_t w = 0, h = 0;
            JS_ToInt32(c, &w, argv[4]);
            JS_ToInt32(c, &h, argv[5]);

            if (!(pxPerUnit > 0.0) || w <= 0 || h <= 0) {
                return JSValue(c, JS_NewUint8ArrayCopy(c, nullptr, 0));
            }

            std::vector<LassoOp> ops;
            ReadOps(c, argv[0], ops);

            std::vector<LassoClipPolygon> clipPolygons;
            if (argc >= 7) ReadClipPolygons(c, argv[6], clipPolygons);
            // Optional window (#452): w x h pixels from mask pixel (winX, winY).
            int32_t winX = 0, winY = 0;
            if (argc >= 9) {
                JS_ToInt32(c, &winX, argv[7]);
                JS_ToInt32(c, &winY, argv[8]);
            }

            std::vector<uint8_t> mask = LassoMask::Rasterize(
                ops,
                (float)originX, (float)originY,
                (float)pxPerUnit,
                w, h,
                clipPolygons,
                winX, winY
            );

            return JSValue(c, JS_NewUint8ArrayCopy(c, mask.data(), mask.size()));
        }));

    SetTestOnlyProperty(lassoNS, "_setRunFillForTests", runtime.NewFunction("_setRunFillForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            LassoMask::SetRunFillForTests(argc < 1 || JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    // magerie.lasso.state: native LassoState bindings (#140)
    //
    // App-owned LassoState singleton. Mutation methods bump the
    // version counter; queries are O(1).

    auto getLassoState = [](JSContext* c) -> LassoState* {
        const BindingServices* svc = JSRuntime::Services(c);
        return svc ? svc->lasso : nullptr;
    };

    auto stateNS = runtime.NewObject();

    stateNS.SetProperty("version", runtime.NewFunction("version",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            return JSValue(c, JS_NewInt64(c, s ? (int64_t)s->Version() : 0));
        }));

    stateNS.SetProperty("opCount", runtime.NewFunction("opCount",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            return JSValue(c, JS_NewInt32(c, s ? (int32_t)s->OpCount() : 0));
        }));

    stateNS.SetProperty("isEmpty", runtime.NewFunction("isEmpty",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            return JSValue(c, JS_NewBool(c, !s || s->IsEmpty()));
        }));

    stateNS.SetProperty("clear", runtime.NewFunction("clear",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            if (s) s->Clear();
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("applyOp", runtime.NewFunction("applyOp",
        [getLassoState](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* s = getLassoState(c);
            if (!s || argc < 2) return JSValue(c, JS_UNDEFINED);
            const char* typeStr = JS_ToCString(c, argv[0]);
            LassoOpType type = ParseOpType(typeStr);
            if (typeStr) JS_FreeCString(c, typeStr);
            std::vector<float> polyX, polyY;
            ReadPolygon(c, argv[1], polyX, polyY);
            s->ApplyOp(type, polyX, polyY);
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("setClipPolygons", runtime.NewFunction("setClipPolygons",
        [getLassoState](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* s = getLassoState(c);
            if (!s || argc < 1) return JSValue(c, JS_UNDEFINED);
            std::vector<LassoClipPolygon> polys;
            ReadClipPolygons(c, argv[0], polys);
            s->SetClipPolygons(polys);
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("translate", runtime.NewFunction("translate",
        [getLassoState](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* s = getLassoState(c);
            if (!s || argc < 2) return JSValue(c, JS_UNDEFINED);
            double dx = 0.0, dy = 0.0;
            JS_ToFloat64(c, &dx, argv[0]);
            JS_ToFloat64(c, &dy, argv[1]);
            s->Translate((float)dx, (float)dy);
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("maskForCanvas", runtime.NewFunction("maskForCanvas",
        [getLassoState](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            // Signature: maskForCanvas(canvasId, originX, originY, pxPerUnit, transformHash)
            auto* s = getLassoState(c);
            if (!s || argc < 5) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->canvases) {
                return JSValue(c, JS_NewString(c, ""));
            }
            const char* canvasId = JS_ToCString(c, argv[0]);
            if (!canvasId) return JSValue(c, JS_NewString(c, ""));
            Canvas* canvas = svc->canvases->Get(canvasId);
            JS_FreeCString(c, canvasId);
            if (!canvas) return JSValue(c, JS_NewString(c, ""));
            double originX = 0.0, originY = 0.0, pxPerUnit = 1.0;
            JS_ToFloat64(c, &originX, argv[1]);
            JS_ToFloat64(c, &originY, argv[2]);
            JS_ToFloat64(c, &pxPerUnit, argv[3]);
            const char* hashStr = JS_ToCString(c, argv[4]);
            std::string hash = hashStr ? hashStr : "";
            if (hashStr) JS_FreeCString(c, hashStr);
            std::string tex = s->MaskForCanvas(
                *canvas, (float)originX, (float)originY, (float)pxPerUnit, hash
            );
            return JSValue(c, JS_NewString(c, tex.c_str()));
        }));

    stateNS.SetProperty("invalidateCanvasCache", runtime.NewFunction("invalidateCanvasCache",
        [getLassoState](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* s = getLassoState(c);
            if (!s || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* canvasId = JS_ToCString(c, argv[0]);
            if (canvasId) {
                s->InvalidateCanvasCache(canvasId);
                JS_FreeCString(c, canvasId);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("clearCache", runtime.NewFunction("clearCache",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            if (s) s->ClearCache();
            return JSValue(c, JS_UNDEFINED);
        }));

    stateNS.SetProperty("cacheSize", runtime.NewFunction("cacheSize",
        [getLassoState](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* s = getLassoState(c);
            return JSValue(c, JS_NewInt32(c, s ? (int32_t)s->CacheSize() : 0));
        }));

    lassoNS.SetProperty("state", std::move(stateNS));

    magerieNS.SetProperty("lasso", std::move(lassoNS));
}

} // namespace magerie
