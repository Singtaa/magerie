#include "scripting/bindings/TextBindings.h"
#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "renderer/ITextEngine.h"

namespace magerie {

// Shared style parsing for the text measurement bindings: reads
// { fontFamily?, fontSize?, fontWeight?, fontStyle? } from argv[0] (when
// present) and applies the engine's default size + font scale, so returned
// numbers describe what <Text fontSize=X> actually renders.
static TextStyle StyleFromArg(JSContext* c, int argc, ::JSValue* argv, int argIndex, ITextEngine* engine) {
    TextStyle style;
    // osTextScale: false measures at the authored size, as a Text under an
    // osTextScaleExempt View lays out (board text, #889).
    bool follows = true;
    if (argc > argIndex && JS_IsObject(argv[argIndex])) {
        ::JSValue scale = JS_GetPropertyStr(c, argv[argIndex], "osTextScale");
        if (JS_IsBool(scale)) follows = JS_ToBool(c, scale) != 0;
        JS_FreeValue(c, scale);

        ::JSValue family = JS_GetPropertyStr(c, argv[argIndex], "fontFamily");
        if (JS_IsString(family)) {
            const char* s = JS_ToCString(c, family);
            if (s) { style.fontFamily = s; JS_FreeCString(c, s); }
        }
        JS_FreeValue(c, family);

        ::JSValue size = JS_GetPropertyStr(c, argv[argIndex], "fontSize");
        if (JS_IsNumber(size)) {
            double v; JS_ToFloat64(c, &v, size);
            style.fontSize = static_cast<float>(v);
        }
        JS_FreeValue(c, size);

        ::JSValue weight = JS_GetPropertyStr(c, argv[argIndex], "fontWeight");
        if (JS_IsNumber(weight)) {
            int32_t w; JS_ToInt32(c, &w, weight);
            style.weight = static_cast<FontWeight>(w);
        }
        JS_FreeValue(c, weight);

        ::JSValue fstyle = JS_GetPropertyStr(c, argv[argIndex], "fontStyle");
        if (JS_IsNumber(fstyle)) {
            int32_t fs; JS_ToInt32(c, &fs, fstyle);
            style.fontStyle = static_cast<FontStyle>(fs);
        }
        JS_FreeValue(c, fstyle);
    }

    // Default fontSize to the engine's default if caller didn't supply one.
    // Otherwise GetFont() falls back to a 0pt font and returns zeros for
    // every metric. Apply the engine's font scale factor: the OS text-size
    // preference (the Mac content size category; the Windows Accessibility
    // Text size, #889), 1.0 at the default.
    if (style.fontSize <= 0.0f) {
        style.fontSize = engine->DefaultFontSizeFor(follows);
    } else {
        style.fontSize = engine->ScaleFor(follows, style.fontSize);
    }
    return style;
}

void TextBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    magerieNS.SetProperty("getFontMetrics", runtime.NewFunction("getFontMetrics",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            ITextEngine* engine = svc ? svc->textEngine : nullptr;
            if (!engine) return JSValue(c, JS_NULL);

            TextStyle style = StyleFromArg(c, argc, argv, 0, engine);

            FontMetrics fm = engine->GetFontMetrics(style);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ascent", JS_NewFloat64(c, fm.ascent));
            JS_SetPropertyStr(c, obj, "descent", JS_NewFloat64(c, fm.descent));
            JS_SetPropertyStr(c, obj, "capHeight", JS_NewFloat64(c, fm.capHeight));
            JS_SetPropertyStr(c, obj, "xHeight", JS_NewFloat64(c, fm.xHeight));
            JS_SetPropertyStr(c, obj, "leading", JS_NewFloat64(c, fm.leading));
            return JSValue(c, obj);
        }));

    magerieNS.SetProperty("measureText", runtime.NewFunction("measureText",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            ITextEngine* engine = svc ? svc->textEngine : nullptr;
            if (!engine) return JSValue(c, JS_NULL);
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);

            std::string text;
            const char* s = JS_ToCString(c, argv[0]);
            if (s) { text = s; JS_FreeCString(c, s); }

            TextStyle style = StyleFromArg(c, argc, argv, 1, engine);

            // maxWidth: wrap at that width, as a Text that wide lays out.
            // Absent or 0 = unconstrained single-line measure.
            float maxWidth = 0.0f;
            if (argc > 1 && JS_IsObject(argv[1])) {
                ::JSValue mw = JS_GetPropertyStr(c, argv[1], "maxWidth");
                if (JS_IsNumber(mw)) {
                    double v; JS_ToFloat64(c, &v, mw);
                    if (v > 0.0) maxWidth = static_cast<float>(v);
                }
                JS_FreeValue(c, mw);
            }
            TextMetrics tm = engine->Measure(text, style, maxWidth);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, tm.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, tm.height));
            return JSValue(c, obj);
        }));

    magerieNS.SetProperty("getAvailableSystemFonts", runtime.NewFunction("getAvailableSystemFonts",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            ITextEngine* engine = svc ? svc->textEngine : nullptr;
            if (!engine) return JSValue(c, JS_NewArray(c));

            std::vector<std::string> families = engine->GetAvailableSystemFonts();
            ::JSValue arr = JS_NewArray(c);
            for (uint32_t i = 0; i < families.size(); i++) {
                JS_SetPropertyUint32(c, arr, i,
                    JS_NewStringLen(c, families[i].c_str(), families[i].size()));
            }
            return JSValue(c, arr);
        }));
}

} // namespace magerie
