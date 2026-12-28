// The OS menu bar's bridge: magerie.setMenuCommandHandler / Validator /
// Shortcut / Hidden, and the test hooks injectMenuCommand,
// listNativeMenuCommands, inspectNativeMenuItem. The handler and validator
// state stays in ElementBindings (DispatchMenuCommand, IsMenuCommandEnabled),
// which the platform menus call.

#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include <string>
#include <vector>

namespace magerie {

namespace internal {

void RegisterMenuCommandAPIs(JSRuntime& runtime, JSValue& magerie) {
    magerie.SetProperty("setMenuCommandHandler", runtime.NewFunction("setMenuCommandHandler",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1) {
                if (JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                    ElementBindings::ClearMenuCommandBridge(c);
                } else if (JS_IsFunction(c, argv[0])) {
                    ElementBindings::SetMenuCommandHandler(c, argv[0]);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    magerie.SetProperty("setMenuCommandValidator", runtime.NewFunction("setMenuCommandValidator",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                ElementBindings::SetMenuCommandValidator(c, argv[0]);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setMenuCommandShortcut", runtime.NewFunction("setMenuCommandShortcut",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_UNDEFINED);
            std::string type;
            if (const char* s = JS_ToCString(c, argv[0])) { type = s; JS_FreeCString(c, s); }
            MenuShortcut sc;
            if (argc >= 2 && JS_IsObject(argv[1])) {
                ::JSValue key = JS_GetPropertyStr(c, argv[1], "key");
                if (JS_IsString(key)) { if (const char* s = JS_ToCString(c, key)) { sc.key = s; JS_FreeCString(c, s); } }
                JS_FreeValue(c, key);
                auto flag = [&](const char* name) {
                    ::JSValue v = JS_GetPropertyStr(c, argv[1], name);
                    const bool on = JS_ToBool(c, v) > 0;
                    JS_FreeValue(c, v);
                    return on;
                };
                sc.command = flag("command");
                sc.shift = flag("shift");
                sc.option = flag("option");
                sc.control = flag("control");
            }
            app->SetMenuCommandShortcut(type, sc);
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setMenuCommandHidden", runtime.NewFunction("setMenuCommandHidden",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) return JSValue(c, JS_UNDEFINED);
            std::string type;
            if (const char* s = JS_ToCString(c, argv[0])) { type = s; JS_FreeCString(c, s); }
            app->SetMenuCommandHidden(type, JS_ToBool(c, argv[1]) > 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(magerie, "injectMenuCommand", runtime.NewFunction("injectMenuCommand",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string type, arg;
            if (argc >= 1) { const char* s = JS_ToCString(c, argv[0]); if (s) { type = s; JS_FreeCString(c, s); } }
            if (argc >= 2 && JS_IsString(argv[1])) { const char* s = JS_ToCString(c, argv[1]); if (s) { arg = s; JS_FreeCString(c, s); } }
            App* app = ElementBindings::GetApp(c);
            const bool routed = ElementBindings::DispatchMenuCommand(app, type, arg);
            if (app) app->SetDirty();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "routed", JS_NewBool(c, routed));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(magerie, "listNativeMenuCommands", runtime.NewFunction("listNativeMenuCommands",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            App* app = ElementBindings::GetApp(c);
            const std::vector<std::string> types = app ? app->ListNativeMenuCommands() : std::vector<std::string>{};
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < types.size(); ++i) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), JS_NewStringLen(c, types[i].c_str(), types[i].size()));
            }
            return JSValue(c, arr);
        }));
    SetTestOnlyProperty(magerie, "inspectNativeMenuItem", runtime.NewFunction("inspectNativeMenuItem",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string type;
            if (argc >= 1) { const char* s = JS_ToCString(c, argv[0]); if (s) { type = s; JS_FreeCString(c, s); } }
            App* app = ElementBindings::GetApp(c);
            const NativeMenuItemState item = app ? app->InspectNativeMenuItem(type) : NativeMenuItemState{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "found", JS_NewBool(c, item.found));
            JS_SetPropertyStr(c, obj, "enabled", JS_NewBool(c, item.enabled));
            JS_SetPropertyStr(c, obj, "hidden", JS_NewBool(c, item.hidden));
            const MenuShortcut& sc = item.shortcut;
            JS_SetPropertyStr(c, obj, "key", JS_NewStringLen(c, sc.key.c_str(), sc.key.size()));
            JS_SetPropertyStr(c, obj, "command", JS_NewBool(c, sc.command));
            JS_SetPropertyStr(c, obj, "shift", JS_NewBool(c, sc.shift));
            JS_SetPropertyStr(c, obj, "option", JS_NewBool(c, sc.option));
            JS_SetPropertyStr(c, obj, "control", JS_NewBool(c, sc.control));
            JS_SetPropertyStr(c, obj, "keyRefusals", JS_NewInt32(c, item.keyRefusals));
            return JSValue(c, obj);
        }));
}

} // namespace internal
} // namespace magerie
