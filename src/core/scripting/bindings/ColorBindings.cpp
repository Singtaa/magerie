#include "scripting/bindings/ColorBindings.h"

namespace magerie {

void ColorBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto colorNS = runtime.NewObject();

    colorNS.SetProperty("fromHex", runtime.NewFunction("fromHex",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    Color color = Color::FromHex(str);
                    JS_FreeCString(c, str);

                    // Return color as object with r,g,b,a properties
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, color.r));
                    JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, color.g));
                    JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, color.b));
                    JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, color.a));
                    return JSValue(c, obj);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    colorNS.SetProperty("fromRGBA", runtime.NewFunction("fromRGBA",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 4) {
                double r, g, b, a;
                JS_ToFloat64(c, &r, argv[0]);
                JS_ToFloat64(c, &g, argv[1]);
                JS_ToFloat64(c, &b, argv[2]);
                JS_ToFloat64(c, &a, argv[3]);

                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, r));
                JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, g));
                JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, b));
                JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, a));
                return JSValue(c, obj);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    colorNS.SetProperty("white", runtime.NewFunction("white",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, 1.0));
            JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, 1.0));
            JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, 1.0));
            JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, 1.0));
            return JSValue(c, obj);
        }));

    colorNS.SetProperty("black", runtime.NewFunction("black",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, 1.0));
            return JSValue(c, obj);
        }));

    colorNS.SetProperty("transparent", runtime.NewFunction("transparent",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, 0.0));
            JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, 0.0));
            return JSValue(c, obj);
        }));

    magerieNS.SetProperty("Color", std::move(colorNS));
}

Color ColorBindings::GetColor(JSContext* ctx, ::JSValue obj) {
    Color color;

    ::JSValue r = JS_GetPropertyStr(ctx, obj, "r");
    ::JSValue g = JS_GetPropertyStr(ctx, obj, "g");
    ::JSValue b = JS_GetPropertyStr(ctx, obj, "b");
    ::JSValue a = JS_GetPropertyStr(ctx, obj, "a");

    double rv = 0, gv = 0, bv = 0, av = 1;
    if (!JS_IsUndefined(r)) JS_ToFloat64(ctx, &rv, r);
    if (!JS_IsUndefined(g)) JS_ToFloat64(ctx, &gv, g);
    if (!JS_IsUndefined(b)) JS_ToFloat64(ctx, &bv, b);
    if (!JS_IsUndefined(a)) JS_ToFloat64(ctx, &av, a);

    JS_FreeValue(ctx, r);
    JS_FreeValue(ctx, g);
    JS_FreeValue(ctx, b);
    JS_FreeValue(ctx, a);

    color.r = static_cast<float>(rv);
    color.g = static_cast<float>(gv);
    color.b = static_cast<float>(bv);
    color.a = static_cast<float>(av);

    return color;
}

JSValue ColorBindings::CreateColor(JSRuntime& runtime, const Color& color) {
    JSContext* ctx = runtime.GetContext();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "r", JS_NewFloat64(ctx, color.r));
    JS_SetPropertyStr(ctx, obj, "g", JS_NewFloat64(ctx, color.g));
    JS_SetPropertyStr(ctx, obj, "b", JS_NewFloat64(ctx, color.b));
    JS_SetPropertyStr(ctx, obj, "a", JS_NewFloat64(ctx, color.a));
    return JSValue(ctx, obj);
}

} // namespace magerie
