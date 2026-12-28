#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include <cmath>

namespace magerie {
namespace internal {

// PathElement Prototype

void SetupPathElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setPath",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetPath(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setPath", 1));

    JS_SetPropertyStr(ctx, proto, "setStroke",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetStroke(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setStroke", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetStrokeWidth(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeWidth", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeScreenSpace",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) elem->SetStrokeScreenSpace(JS_ToBool(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setStrokeScreenSpace", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeCap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetStrokeCap(static_cast<StrokeCap>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeCap", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeJoin",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetStrokeJoin(static_cast<StrokeJoin>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeJoin", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeMiterLimit",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetStrokeMiterLimit(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeMiterLimit", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeDash",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc >= 1) {
                std::vector<float> pattern;
                if (JS_IsArray(argv[0])) {
                    ::JSValue lengthVal = JS_GetPropertyStr(c, argv[0], "length");
                    int32_t length = 0;
                    JS_ToInt32(c, &length, lengthVal);
                    JS_FreeValue(c, lengthVal);
                    pattern.reserve(length);
                    for (int32_t i = 0; i < length; ++i) {
                        ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                        double d = 0.0;
                        JS_ToFloat64(c, &d, item);
                        pattern.push_back(static_cast<float>(d));
                        JS_FreeValue(c, item);
                    }
                }
                float offset = 0.0f;
                if (argc >= 2) {
                    double d = 0.0;
                    JS_ToFloat64(c, &d, argv[1]);
                    offset = static_cast<float>(d);
                }
                elem->SetStrokeDash(pattern, offset);
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeDash", 2));

    JS_SetPropertyStr(ctx, proto, "clearStrokeDash",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem) elem->ClearStrokeDash();
            return JS_DupValue(c, thisVal);
        }, "clearStrokeDash", 0));

    // Read back the dash offset. Useful for tests to verify an animation
    // is actually advancing the offset between frames.
    JS_SetPropertyStr(ctx, proto, "getStrokeDashOffset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (!elem) return JS_UNDEFINED;
            return JS_NewFloat64(c, elem->GetStrokeDashOffset());
        }, "getStrokeDashOffset", 0));

    JS_SetPropertyStr(ctx, proto, "setFill",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetFill(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setFill", 1));

    JS_SetPropertyStr(ctx, proto, "setFillRule",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFillRule(static_cast<FillRule>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFillRule", 1));

    JS_SetPropertyStr(ctx, proto, "setHitSlop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPathElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetHitSlop(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setHitSlop", 1));
}

// ImageElement Prototype

void SetupImageElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto, App* app) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setSource",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            App* app = ElementBindings::GetApp(c);
            if (elem && argc > 0 && app) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetSourceAsync(str, app->GetRenderer(), app->GetTaskQueue());
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setSource", 1));

    JS_SetPropertyStr(ctx, proto, "setResizeMode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetResizeMode(static_cast<ImageResizeMode>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setResizeMode", 1));

    JS_SetPropertyStr(ctx, proto, "setTintColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetTintColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setTintColor", 1));

    // Magnification filter (#336): 0 = default (bilinear), 1 = pixelated
    // (crisp pixels when zoomed in). Mirrors TextureFilter.
    JS_SetPropertyStr(ctx, proto, "setImageFilter",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFilter(static_cast<TextureFilter>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setImageFilter", 1));

    JS_SetPropertyStr(ctx, proto, "setCornerRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetCornerRadius(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setCornerRadius", 1));

    JS_SetPropertyStr(ctx, proto, "setLuminanceAsAlpha",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc > 0) {
                int v; JS_ToInt32(c, &v, argv[0]);
                elem->SetLuminanceAsAlpha(static_cast<bool>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setLuminanceAsAlpha", 1));

    // Set texture by ID from TextureRegistry (for pipeline output)
    JS_SetPropertyStr(ctx, proto, "setTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            App* app = ElementBindings::GetApp(c);
            if (elem && argc > 0 && app) {
                const char* textureId = JS_ToCString(c, argv[0]);
                if (textureId) {
                    auto* registry = app->GetTextureRegistry();
                    if (registry) {
                        elem->SetTextureId(textureId, *registry);
                    }
                    JS_FreeCString(c, textureId);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTextureId", 1));

    // Generate noise texture on GPU
    JS_SetPropertyStr(ctx, proto, "generateNoise",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            App* app = ElementBindings::GetApp(c);
            if (elem && argc >= 7 && app) {
                int32_t width, height, noiseType, seed, octaves;
                double scale, persistence;

                JS_ToInt32(c, &width, argv[0]);
                JS_ToInt32(c, &height, argv[1]);
                JS_ToInt32(c, &noiseType, argv[2]);
                JS_ToFloat64(c, &scale, argv[3]);
                JS_ToInt32(c, &seed, argv[4]);
                JS_ToInt32(c, &octaves, argv[5]);
                JS_ToFloat64(c, &persistence, argv[6]);

                auto& renderer = app->GetRenderer();
                // This path is the legacy `<Element>.generateNoise(...)`
                // binding that does not surface scaleY OR voronoiMode;
                // isotropic + F1 voronoi is fine here. The richer
                // anisotropic / cells-mode surface lives on
                // `gpu.createNoiseTexture`. Passing offsetX/offsetY = 0
                // and voronoiMode = 0 explicitly so a future signature
                // change is more obvious here.
                void* texture = renderer.GenerateNoiseTexture(
                    width, height, noiseType,
                    static_cast<float>(scale), static_cast<float>(scale),
                    seed, octaves, static_cast<float>(persistence),
                    0.0f, 0.0f, 0
                );

                if (texture) {
                    elem->SetTexture(texture, Size(static_cast<float>(width), static_cast<float>(height)), renderer);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "generateNoise", 7));

    // Generate gradient texture on GPU
    JS_SetPropertyStr(ctx, proto, "generateGradient",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            App* app = ElementBindings::GetApp(c);
            if (elem && argc >= 7 && app) {
                int32_t width, height, gradientType;
                double angle, centerX, centerY;

                JS_ToInt32(c, &width, argv[0]);
                JS_ToInt32(c, &height, argv[1]);
                JS_ToInt32(c, &gradientType, argv[2]);
                JS_ToFloat64(c, &angle, argv[3]);
                JS_ToFloat64(c, &centerX, argv[4]);
                JS_ToFloat64(c, &centerY, argv[5]);

                // Multi-stop (#575): argv[6] is a flat [pos, r, g, b, a, ...] array.
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[6], "length");
                int32_t arrLen = 0;
                JS_ToInt32(c, &arrLen, lenVal);
                JS_FreeValue(c, lenVal);
                int stopCount = arrLen / 5;
                std::vector<float> stops(arrLen > 0 ? static_cast<size_t>(arrLen) : 0);
                for (int i = 0; i < arrLen; i++) {
                    ::JSValue e = JS_GetPropertyUint32(c, argv[6], i);
                    double v;
                    JS_ToFloat64(c, &v, e);
                    stops[i] = static_cast<float>(v);
                    JS_FreeValue(c, e);
                }

                auto& renderer = app->GetRenderer();
                void* texture = stopCount >= 1 ? renderer.GenerateGradientTexture(
                    width, height, gradientType,
                    static_cast<float>(angle),
                    static_cast<float>(centerX),
                    static_cast<float>(centerY),
                    stops.data(), stopCount, nullptr
                ) : nullptr;

                if (texture) {
                    elem->SetTexture(texture, Size(static_cast<float>(width), static_cast<float>(height)), renderer);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "generateGradient", 8));

    // The transparency checker under the texture (#1274):
    // setTransparencyChecker(cellSize, light, dark), cellSize in texture
    // pixels, 0 to remove it. Drawn by the renderer, so no texture is made.
    JS_SetPropertyStr(ctx, proto, "setTransparencyChecker",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            if (elem && argc >= 1) {
                double cellSize = 0.0;
                JS_ToFloat64(c, &cellSize, argv[0]);
                ImageElement::TransparencyChecker checker;
                if (std::isfinite(cellSize) && cellSize > 0.0 && argc >= 3) {
                    checker.cellSize = static_cast<float>(cellSize);
                    checker.light = ColorBindings::GetColor(c, argv[1]);
                    checker.dark = ColorBindings::GetColor(c, argv[2]);
                }
                elem->SetTransparencyChecker(checker);
            }
            return JS_DupValue(c, thisVal);
        }, "setTransparencyChecker", 3));

    // The checker's cell size in texture pixels, 0 with none.
    JS_SetPropertyStr(ctx, proto, "getTransparencyCheckerCellSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            return JS_NewFloat64(c, elem ? elem->GetTransparencyChecker().cellSize : 0.0);
        }, "getTransparencyCheckerCellSize", 0));

    // Blend with another texture on GPU
    JS_SetPropertyStr(ctx, proto, "blendWith",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisImageElement(c, thisVal);
            auto otherElem = GetThisImageElement(c, argv[0]);
            App* app = ElementBindings::GetApp(c);
            if (elem && otherElem && argc >= 3 && app) {
                int32_t blendMode;
                double opacity;

                JS_ToInt32(c, &blendMode, argv[1]);
                JS_ToFloat64(c, &opacity, argv[2]);

                void* baseTexture = elem->GetTexture();
                void* topTexture = otherElem->GetTexture();

                if (baseTexture && topTexture) {
                    auto& renderer = app->GetRenderer();
                    void* resultTexture = renderer.BlendTextures(
                        baseTexture, topTexture, blendMode, static_cast<float>(opacity)
                    );

                    if (resultTexture) {
                        Size size = renderer.GetTextureSize(baseTexture);
                        elem->SetTexture(resultTexture, size, renderer);
                    }
                }
            }
            return JS_DupValue(c, thisVal);
        }, "blendWith", 3));
}

// IconElement Prototype

void SetupIconElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setName",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetName(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setName", 1));

    JS_SetPropertyStr(ctx, proto, "setColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setColor", 1));

    JS_SetPropertyStr(ctx, proto, "setSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetSize(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setSize", 1));

    JS_SetPropertyStr(ctx, proto, "setAccessibilityLabel",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetAccessibilityLabel(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setAccessibilityLabel", 1));

    // Shadow
    JS_SetPropertyStr(ctx, proto, "setShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem && argc > 2) {
                double offsetX, offsetY;
                JS_ToFloat64(c, &offsetX, argv[0]);
                JS_ToFloat64(c, &offsetY, argv[1]);
                Color color = ColorBindings::GetColor(c, argv[2]);
                elem->SetShadow(static_cast<float>(offsetX), static_cast<float>(offsetY), color);
            }
            return JS_DupValue(c, thisVal);
        }, "setShadow", 3));

    JS_SetPropertyStr(ctx, proto, "clearShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisIconElement(c, thisVal);
            if (elem) {
                elem->ClearShadow();
            }
            return JS_DupValue(c, thisVal);
        }, "clearShadow", 0));
}

// GridElement Prototype

void SetupGridElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setBaseSpacing",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetBaseSpacing(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setBaseSpacing", 1));

    JS_SetPropertyStr(ctx, proto, "setMajorEvery",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetMajorEvery(v);
            }
            return JS_DupValue(c, thisVal);
        }, "setMajorEvery", 1));

    JS_SetPropertyStr(ctx, proto, "setMinorColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetMinorColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setMinorColor", 1));

    JS_SetPropertyStr(ctx, proto, "setMajorColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetMajorColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setMajorColor", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeWidthPx",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetStrokeWidthPx(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setStrokeWidthPx", 1));

    JS_SetPropertyStr(ctx, proto, "setMinScreenSpacing",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisGridElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetMinScreenSpacing(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMinScreenSpacing", 1));
}

// RulerElement prototype.

// A number argument, or `fallback` for undefined or null.
static double NumberOr(JSContext* c, ::JSValue v, double fallback) {
    double out = fallback;
    if (!JS_IsUndefined(v) && !JS_IsNull(v)) JS_ToFloat64(c, &out, v);
    return out;
}

void SetupRulerElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setVertical",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc > 0) elem->SetVertical(JS_ToBool(c, argv[0]) == 1);
            return JS_DupValue(c, thisVal);
        }, "setVertical", 1));

    // (translateXId, translateYId, scaleId): the viewport's SharedValue ids.
    JS_SetPropertyStr(ctx, proto, "setViewportIds",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc >= 3) {
                elem->SetViewportIds(
                    static_cast<int64_t>(NumberOr(c, argv[0], -1.0)),
                    static_cast<int64_t>(NumberOr(c, argv[1], -1.0)),
                    static_cast<int64_t>(NumberOr(c, argv[2], -1.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setViewportIds", 3));

    JS_SetPropertyStr(ctx, proto, "setBoardOffset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc >= 2) {
                elem->SetBoardOffset(static_cast<float>(NumberOr(c, argv[0], 0.0)), static_cast<float>(NumberOr(c, argv[1], 0.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setBoardOffset", 2));

    JS_SetPropertyStr(ctx, proto, "setOrigin",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc > 0) elem->SetOrigin(static_cast<float>(NumberOr(c, argv[0], 0.0)));
            return JS_DupValue(c, thisVal);
        }, "setOrigin", 1));

    // (from, to) in world units; from > to clears the band.
    JS_SetPropertyStr(ctx, proto, "setHighlight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc >= 2) {
                elem->SetHighlight(static_cast<float>(NumberOr(c, argv[0], 1.0)), static_cast<float>(NumberOr(c, argv[1], 0.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setHighlight", 2));

    // (tick, label, highlight) colors.
    JS_SetPropertyStr(ctx, proto, "setColors",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc >= 3) {
                elem->SetTickColor(ColorBindings::GetColor(c, argv[0]));
                elem->SetLabelColor(ColorBindings::GetColor(c, argv[1]));
                elem->SetHighlightColor(ColorBindings::GetColor(c, argv[2]));
            }
            return JS_DupValue(c, thisVal);
        }, "setColors", 3));

    // (fontSize, fontFamily): the labels.
    JS_SetPropertyStr(ctx, proto, "setFont",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisRulerElement(c, thisVal);
            if (elem && argc >= 2) {
                elem->SetFontSize(static_cast<float>(NumberOr(c, argv[0], 9.0)));
                const char* str = JS_ToCString(c, argv[1]);
                if (str) {
                    elem->SetFontFamily(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setFont", 2));
}

// PixelGridElement prototype.

void SetupPixelGridElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPixelGridElement(c, thisVal);
            if (elem && argc > 0) elem->SetColor(ColorBindings::GetColor(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setColor", 1));

    JS_SetPropertyStr(ctx, proto, "setMinScale",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPixelGridElement(c, thisVal);
            if (elem && argc > 0) elem->SetMinScale(static_cast<float>(NumberOr(c, argv[0], 4.0)));
            return JS_DupValue(c, thisVal);
        }, "setMinScale", 1));

    JS_SetPropertyStr(ctx, proto, "setStrokeWidthPx",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisPixelGridElement(c, thisVal);
            if (elem && argc > 0) elem->SetStrokeWidthPx(static_cast<float>(NumberOr(c, argv[0], 1.0)));
            return JS_DupValue(c, thisVal);
        }, "setStrokeWidthPx", 1));
}

void SetupTerminalElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setSessionId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTerminalElement(c, thisVal);
            if (elem && argc > 0) {
                const char* id = JS_ToCString(c, argv[0]);
                if (id) {
                    elem->SetSessionId(id);
                    JS_FreeCString(c, id);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setSessionId", 1));

    JS_SetPropertyStr(ctx, proto, "setFontSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTerminalElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFontSize(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontSize", 1));

    // Focus notifications: the Terminal node uses these to toggle the JS
    // keybinding suppression (setTextInputFocused) while the terminal owns
    // the keyboard. Same CallbackData lifetime pattern as TextInput's
    // setOnFocus (ElementPrototypeText.cpp).
    struct TermCallbackData {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;
        ~TermCallbackData() {
            if (ctx && !JS_IsUndefined(callback)) JS_FreeValue(ctx, callback);
        }
    };
    struct TermFocusSetter {
        static std::function<void()> Wrap(JSContext* c, ::JSValue cbArg) {
            if (!JS_IsFunction(c, cbArg)) return nullptr;
            auto data = std::make_shared<TermCallbackData>();
            data->ctx = c;
            data->callback = JS_DupValue(c, cbArg);
            return [data]() {
                if (!data || !data->ctx) return;
                ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 0, nullptr, "terminal callback");
                JS_FreeValue(data->ctx, result);
            };
        }
    };
    JS_SetPropertyStr(ctx, proto, "setOnFocus",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTerminalElement(c, thisVal);
            if (elem && argc > 0) elem->SetOnFocus(TermFocusSetter::Wrap(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setOnFocus", 1));
    JS_SetPropertyStr(ctx, proto, "setOnBlur",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTerminalElement(c, thisVal);
            if (elem && argc > 0) elem->SetOnBlur(TermFocusSetter::Wrap(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setOnBlur", 1));

    // Cell metrics for the JS side's element-size <-> cols/rows math. Derived
    // from live font metrics, never hard-coded (DirectWrite/CoreText skew).
    JS_SetPropertyStr(ctx, proto, "getCellSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTerminalElement(c, thisVal);
            float w = 0.0f, h = 0.0f;
            if (!elem || !elem->GetCellSize(w, h)) return JS_NULL;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, w));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, h));
            return obj;
        }, "getCellSize", 0));
}

} // namespace internal
} // namespace magerie
