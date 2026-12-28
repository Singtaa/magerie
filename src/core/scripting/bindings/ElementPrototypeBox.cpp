#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"

namespace magerie {
namespace internal {

void SetupBoxElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    // Inherit from base Element prototype
    JS_SetPrototype(ctx, proto, baseProto);

    // Background Color

    JS_SetPropertyStr(ctx, proto, "setBackgroundColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetBackgroundColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setBackgroundColor", 1));

    // Border

    JS_SetPropertyStr(ctx, proto, "setBorderColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetBorderColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setBorderColor", 1));

    JS_SetPropertyStr(ctx, proto, "setBorderWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetBorderWidth(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setBorderWidth", 1));

    JS_SetPropertyStr(ctx, proto, "setCornerRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetCornerRadius(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setCornerRadius", 1));

    JS_SetPropertyStr(ctx, proto, "setBorderStyle",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                if (v >= 0 && v <= 2) {
                    elem->SetBorderStyle(static_cast<BorderStyle>(v));
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setBorderStyle", 1));

    JS_SetPropertyStr(ctx, proto, "setBorderScreenSpace",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetBorderScreenSpace(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setBorderScreenSpace", 1));

    JS_SetPropertyStr(ctx, proto, "setCornerRadii",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc >= 4) {
                double tl, tr, br, bl;
                JS_ToFloat64(c, &tl, argv[0]);
                JS_ToFloat64(c, &tr, argv[1]);
                JS_ToFloat64(c, &br, argv[2]);
                JS_ToFloat64(c, &bl, argv[3]);
                elem->SetCornerRadii(static_cast<float>(tl), static_cast<float>(tr),
                                     static_cast<float>(br), static_cast<float>(bl));
            }
            return JS_DupValue(c, thisVal);
        }, "setCornerRadii", 4));

    // Box Shadow

    JS_SetPropertyStr(ctx, proto, "setBoxShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc >= 5) {
                double ox, oy, blur, spread;
                JS_ToFloat64(c, &ox, argv[0]);
                JS_ToFloat64(c, &oy, argv[1]);
                JS_ToFloat64(c, &blur, argv[2]);
                JS_ToFloat64(c, &spread, argv[3]);
                Color color = ColorBindings::GetColor(c, argv[4]);
                bool inset = (argc >= 6) ? JS_ToBool(c, argv[5]) : false;
                elem->SetBoxShadow(static_cast<float>(ox), static_cast<float>(oy),
                                   static_cast<float>(blur), static_cast<float>(spread), color, inset);
            }
            return JS_DupValue(c, thisVal);
        }, "setBoxShadow", 6));

    JS_SetPropertyStr(ctx, proto, "clearBoxShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                elem->ClearBoxShadow();
            }
            return JS_DupValue(c, thisVal);
        }, "clearBoxShadow", 0));

    // Glow

    JS_SetPropertyStr(ctx, proto, "setGlow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc >= 2) {
                double radius;
                JS_ToFloat64(c, &radius, argv[0]);
                Color color = ColorBindings::GetColor(c, argv[1]);
                elem->SetGlow(static_cast<float>(radius), color);
            }
            return JS_DupValue(c, thisVal);
        }, "setGlow", 2));

    JS_SetPropertyStr(ctx, proto, "clearGlow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                elem->ClearGlow();
            }
            return JS_DupValue(c, thisVal);
        }, "clearGlow", 0));

    // Gradients

    JS_SetPropertyStr(ctx, proto, "setLinearGradient",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc >= 3) {
                double angle;
                JS_ToFloat64(c, &angle, argv[0]);
                Color startColor = ColorBindings::GetColor(c, argv[1]);
                Color endColor = ColorBindings::GetColor(c, argv[2]);
                elem->SetLinearGradient(static_cast<float>(angle), startColor, endColor);
            }
            return JS_DupValue(c, thisVal);
        }, "setLinearGradient", 3));

    JS_SetPropertyStr(ctx, proto, "setRadialGradient",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc >= 4) {
                double cx, cy;
                JS_ToFloat64(c, &cx, argv[0]);
                JS_ToFloat64(c, &cy, argv[1]);
                Color centerColor = ColorBindings::GetColor(c, argv[2]);
                Color edgeColor = ColorBindings::GetColor(c, argv[3]);
                elem->SetRadialGradient(static_cast<float>(cx), static_cast<float>(cy), centerColor, edgeColor);
            }
            return JS_DupValue(c, thisVal);
        }, "setRadialGradient", 4));

    JS_SetPropertyStr(ctx, proto, "clearGradient",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                elem->ClearGradient();
            }
            return JS_DupValue(c, thisVal);
        }, "clearGradient", 0));

    // Blur Effects

    JS_SetPropertyStr(ctx, proto, "setBlurRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetBlurRadius(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setBlurRadius", 1));

    JS_SetPropertyStr(ctx, proto, "setBackdropBlurRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetBackdropBlurRadius(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setBackdropBlurRadius", 1));

    // Layer mask (#638): any View can be masked, not just a Frame's members.
    // The texture is a registry id; BoxElement re-resolves it every frame
    // because a morphing or re-rastered mask swaps the texture behind the id.
    JS_SetPropertyStr(ctx, proto, "setMaskTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            App* app = ElementBindings::GetApp(c);
            if (elem && argc > 0 && app) {
                auto* registry = app->GetTextureRegistry();
                if (registry) {
                    if (JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                        elem->SetMaskTextureId("", *registry);
                    } else {
                        const char* id = JS_ToCString(c, argv[0]);
                        if (id) {
                            elem->SetMaskTextureId(id, *registry);
                            JS_FreeCString(c, id);
                        }
                    }
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setMaskTextureId", 1));

    // Blend mode (#642): a BlendTextures code, 0 = normal. The element takes a
    // CODE rather than a name because that is what both renderers' existing
    // blend kernels take - see CompositingLayerSpec::blendMode.
    JS_SetPropertyStr(ctx, proto, "setBlendMode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t mode = 0;
                if (!JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) JS_ToInt32(c, &mode, argv[0]);
                elem->SetBlendMode(mode);
            }
            return JS_DupValue(c, thisVal);
        }, "setBlendMode", 1));

    JS_SetPropertyStr(ctx, proto, "setBackdropBlurFrozen",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetBackdropBlurFrozen(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setBackdropBlurFrozen", 1));

    JS_SetPropertyStr(ctx, proto, "getBlurRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetBlurRadius());
            }
            return JS_UNDEFINED;
        }, "getBlurRadius", 0));

    JS_SetPropertyStr(ctx, proto, "getBackdropBlurRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetBackdropBlurRadius());
            }
            return JS_UNDEFINED;
        }, "getBackdropBlurRadius", 0));

    // Property Getters

    JS_SetPropertyStr(ctx, proto, "getBackgroundColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                const auto& color = elem->GetBackgroundColor();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, color.r));
                JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, color.g));
                JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, color.b));
                JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, color.a));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getBackgroundColor", 0));

    JS_SetPropertyStr(ctx, proto, "getBorderColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                const auto& color = elem->GetBorderColor();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, color.r));
                JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, color.g));
                JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, color.b));
                JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, color.a));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getBorderColor", 0));

    JS_SetPropertyStr(ctx, proto, "getBorderWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetBorderWidth());
            }
            return JS_UNDEFINED;
        }, "getBorderWidth", 0));

    JS_SetPropertyStr(ctx, proto, "getCornerRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisBoxElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetCornerRadius());
            }
            return JS_UNDEFINED;
        }, "getCornerRadius", 0));
}

} // namespace internal
} // namespace magerie
