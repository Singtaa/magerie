// magerie.canvas: a projected stroke (painting on a 3D model,
// docs/design/3d-paint-on-model.md). The stroke's dabs land on a screen
// canvas; its marks are read there, projected, and handed to the picture's
// in-flight stroke buffer. Split out of CanvasBindings.cpp by feature (size cap).
#include "scripting/bindings/CanvasBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/JSBoundary.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

// `this._canvasId` against the registry; nullptr for a released handle.
static Canvas* GetCanvas(JSContext* ctx, ::JSValue thisVal) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    CanvasRegistry* reg = svc ? svc->canvases : nullptr;
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_canvasId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) return nullptr;
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    Canvas* canvas = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return canvas;
}

void CanvasBindings::RegisterProjectedStroke(JSContext* ctx, ::JSValue proto) {
    // A projected stroke (Canvas::SetStrokeLayer): rects is a flat array of
    // (x0, y0, x1, y1) in canvas pixels.
    JS_SetPropertyStr(ctx, proto, "setStrokeLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_FALSE;
            const char* tex = JS_ToCString(c, argv[0]);
            if (!tex) return JS_FALSE;
            const std::string textureId(tex);
            JS_FreeCString(c, tex);
            std::vector<float> rects;
            int64_t n = 0;
            ::JSValue len = JS_GetPropertyStr(c, argv[1], "length");
            JS_ToInt64(c, &n, len);
            JS_FreeValue(c, len);
            rects.reserve(static_cast<size_t>(std::max<int64_t>(0, n)));
            for (int64_t i = 0; i < n; i++) {
                ::JSValue v = JS_GetPropertyUint32(c, argv[1], static_cast<uint32_t>(i));
                double d = 0;
                JS_ToFloat64(c, &d, v);
                JS_FreeValue(c, v);
                rects.push_back(static_cast<float>(d));
            }
            return JS_NewBool(c, canvas->SetStrokeLayer(textureId, rects));
        }, "setStrokeLayer", 2));
    // The in-flight stroke buffer's texture ("" with no stroke): what a
    // projected stroke reads from the canvas its dabs land on.
    JS_SetPropertyStr(ctx, proto, "strokeLayerTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewString(c, canvas ? canvas->StrokeLayerTextureId().c_str() : "");
        }, "strokeLayerTextureId", 0));
    JS_SetPropertyStr(ctx, proto, "flushHeldPixel",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->FlushHeldPixel();
            return JS_UNDEFINED;
        }, "flushHeldPixel", 0));
}

} // namespace magerie
