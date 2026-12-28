#include "scripting/bindings/IconBindings.h"
#include "icon/IconRegistry.h"

namespace magerie {

void IconBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto iconsNS = runtime.NewObject();

    iconsNS.SetProperty("register", runtime.NewFunction("register",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* name = JS_ToCString(c, argv[0]);
            const char* svgSource = JS_ToCString(c, argv[1]);

            if (name && svgSource) {
                IconRegistry::Instance().Register(name, svgSource);
            }

            if (name) JS_FreeCString(c, name);
            if (svgSource) JS_FreeCString(c, svgSource);

            return JSValue(c, JS_UNDEFINED);
        }));

    iconsNS.SetProperty("has", runtime.NewFunction("has",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_FALSE);
            }

            const char* name = JS_ToCString(c, argv[0]);
            bool has = false;

            if (name) {
                has = IconRegistry::Instance().Has(name);
                JS_FreeCString(c, name);
            }

            return JSValue(c, has ? JS_TRUE : JS_FALSE);
        }));

    iconsNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto names = IconRegistry::Instance().GetNames();

            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < names.size(); i++) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                    JS_NewString(c, names[i].c_str()));
            }

            return JSValue(c, arr);
        }));

    iconsNS.SetProperty("getViewBox", runtime.NewFunction("getViewBox",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_NULL);
            }

            const char* name = JS_ToCString(c, argv[0]);
            if (!name) {
                return JSValue(c, JS_NULL);
            }

            auto data = IconRegistry::Instance().Get(name);
            JS_FreeCString(c, name);

            if (!data) {
                return JSValue(c, JS_NULL);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, data->viewBoxX));
            JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, data->viewBoxY));
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, data->viewBoxWidth));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, data->viewBoxHeight));

            return JSValue(c, obj);
        }));

    iconsNS.SetProperty("getPathCount", runtime.NewFunction("getPathCount",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_NewInt32(c, 0));
            }

            const char* name = JS_ToCString(c, argv[0]);
            if (!name) {
                return JSValue(c, JS_NewInt32(c, 0));
            }

            auto data = IconRegistry::Instance().Get(name);
            JS_FreeCString(c, name);

            if (!data) {
                return JSValue(c, JS_NewInt32(c, 0));
            }

            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(data->paths.size())));
        }));

    magerieNS.SetProperty("icons", std::move(iconsNS));
}

} // namespace magerie
