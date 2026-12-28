// The key held to talk (input/HoldKey.h): magerie.setHoldKey(code, handler) or
// setHoldKey(null), and magerie.setHoldTakesEscape(on).
// ElementBindings::Register calls it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/HeldCallback.h"
#include <memory>
#include <string>

namespace magerie {
namespace internal {

namespace {

// The JS handler, freed when the key gets another one.
struct Handler {
    std::shared_ptr<HeldCallback> fn;
    explicit Handler(std::shared_ptr<HeldCallback> f) : fn(std::move(f)) {}
    Handler(const Handler&) = delete;
    Handler& operator=(const Handler&) = delete;
    ~Handler() { fn->Release(); }

    bool Ask(const char* phase, double heldMs, const std::string& key) const {
        JSContext* c = fn->Context();
        if (!c) return false;
        ::JSValue args[] = { JS_NewString(c, phase), JS_NewFloat64(c, heldMs), JS_NewStringLen(c, key.data(), key.size()) };
        ::JSValue result = fn->Call(3, args);
        const bool taken = JS_IsBool(result) && JS_ToBool(c, result) != 0;
        JS_FreeValue(c, result);
        JS_FreeValue(c, args[0]);
        JS_FreeValue(c, args[1]);
        JS_FreeValue(c, args[2]);
        return taken;
    }
};

} // namespace

void RegisterHoldKeyAPIs(JSRuntime& runtime, JSValue& magerie) {
    magerie.SetProperty("setHoldKey", runtime.NewFunction("setHoldKey",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_UNDEFINED);
            std::string code;
            if (argc >= 2 && JS_IsString(argv[0]) && JS_IsFunction(c, argv[1])) {
                if (const char* s = JS_ToCString(c, argv[0])) {
                    code = s;
                    JS_FreeCString(c, s);
                }
            }
            HoldKey::Ask ask;
            if (!code.empty()) {
                auto handler = std::make_shared<Handler>(HoldJSCallback(c, JS_DupValue(c, argv[1]), "hold key handler"));
                ask = [handler](const char* phase, double heldMs, const std::string& key) { return handler->Ask(phase, heldMs, key); };
            }
            app->SetHoldKey(std::move(code), std::move(ask));
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setHoldTakesEscape", runtime.NewFunction("setHoldTakesEscape",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app) app->SetHoldTakesEscape(argc >= 1 && JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace internal
} // namespace magerie
