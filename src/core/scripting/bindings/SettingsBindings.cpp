#include "scripting/bindings/SettingsBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "settings/Settings.h"
#include "scripting/JSCallSafe.h"

#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

namespace {

SettingsBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<SettingsBindingState>(ctx);
}

// Call `sub` with the changed keys, while it lives and is not released.
Settings::OnChangeCallback NotifySubscriber(const std::shared_ptr<SettingsSubscriber>& sub) {
    std::weak_ptr<SettingsSubscriber> weak = sub;
    return [weak](const std::vector<std::string>& changedKeys) {
        auto s = weak.lock();
        if (!s || !s->ctx) return;
        JSContext* c = s->ctx;
        ::JSValue arr = JS_NewArray(c);
        for (uint32_t i = 0; i < changedKeys.size(); i++) {
            JS_SetPropertyUint32(c, arr, i, JS_NewString(c, changedKeys[i].c_str()));
        }
        ::JSValue result = SafeJSCall(c, s->callback, JS_UNDEFINED, 1, &arr, "settings onChange");
        JS_FreeValue(c, arr);
        JS_FreeValue(c, result);
    };
}

// Each subscriber is its own listener, owned by itself (#748 follow-up):
// every window's App hooks and unhooks only its own.
void HookSubscriber(const std::shared_ptr<SettingsSubscriber>& sub) {
    Settings::AddOnChange(sub, NotifySubscriber(sub));
}

void UnhookSubscriber(const std::shared_ptr<SettingsSubscriber>& sub) {
    Settings::RemoveOnChange(sub);
    sub->Release();
}

}  // namespace

SettingsBindingState::~SettingsBindingState() {
    for (auto& kv : otherWindowsForTests) UnhookSubscriber(kv.second);
    if (subscriber) UnhookSubscriber(subscriber);
    ctx = nullptr;
}

void SettingsBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    state->ctx = ctx;

    auto settingsNS = runtime.NewObject();

    // Read

    settingsNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JSValue(c, JS_UNDEFINED);
            auto value = s->Get(k);
            JS_FreeCString(c, k);
            if (!value.has_value()) return JSValue(c, JS_UNDEFINED);
            return JSValue(c, JS_NewString(c, value->c_str()));
        }));

    settingsNS.SetProperty("has", runtime.NewFunction("has",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 1) return JSValue(c, JS_NewBool(c, false));
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JSValue(c, JS_NewBool(c, false));
            bool present = s->Has(k);
            JS_FreeCString(c, k);
            return JSValue(c, JS_NewBool(c, present));
        }));

    settingsNS.SetProperty("getAll", runtime.NewFunction("getAll",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            Settings* s = GetSettings();
            ::JSValue obj = JS_NewObject(c);
            if (!s) return JSValue(c, obj);
            auto entries = s->GetAll();
            for (const auto& [k, v] : entries) {
                JS_SetPropertyStr(c, obj, k.c_str(), JS_NewString(c, v.c_str()));
            }
            return JSValue(c, obj);
        }));

    // Mutate

    settingsNS.SetProperty("set", runtime.NewFunction("set",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 2) return JSValue(c, JS_UNDEFINED);
            const char* k = JS_ToCString(c, argv[0]);
            const char* v = JS_ToCString(c, argv[1]);
            if (!k || !v) {
                if (k) JS_FreeCString(c, k);
                if (v) JS_FreeCString(c, v);
                return JSValue(c, JS_UNDEFINED);
            }
            s->Set(k, v);
            s->Save();
            JS_FreeCString(c, k);
            JS_FreeCString(c, v);
            return JSValue(c, JS_UNDEFINED);
        }));

    settingsNS.SetProperty("setMany", runtime.NewFunction("setMany",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_UNDEFINED);
            std::vector<std::pair<std::string, std::string>> entries;
            ::JSPropertyEnum* props = nullptr;
            uint32_t len = 0;
            if (JS_GetOwnPropertyNames(c, &props, &len, argv[0],
                JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                for (uint32_t i = 0; i < len; i++) {
                    ::JSValue val = JS_GetProperty(c, argv[0], props[i].atom);
                    if (JS_IsString(val)) {
                        const char* k = JS_AtomToCString(c, props[i].atom);
                        const char* vs = JS_ToCString(c, val);
                        if (k && vs) entries.emplace_back(k, vs);
                        if (k)  JS_FreeCString(c, k);
                        if (vs) JS_FreeCString(c, vs);
                    }
                    JS_FreeValue(c, val);
                    JS_FreeAtom(c, props[i].atom);
                }
                js_free(c, props);
            }
            s->SetMany(entries);
            s->Save();
            return JSValue(c, JS_UNDEFINED);
        }));

    settingsNS.SetProperty("remove", runtime.NewFunction("remove",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JSValue(c, JS_UNDEFINED);
            s->Remove(k);
            s->Save();
            JS_FreeCString(c, k);
            return JSValue(c, JS_UNDEFINED);
        }));

    settingsNS.SetProperty("replace", runtime.NewFunction("replace",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Settings* s = GetSettings();
            if (!s || argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_UNDEFINED);
            std::unordered_map<std::string, std::string> entries;
            ::JSPropertyEnum* props = nullptr;
            uint32_t len = 0;
            if (JS_GetOwnPropertyNames(c, &props, &len, argv[0],
                JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                for (uint32_t i = 0; i < len; i++) {
                    ::JSValue val = JS_GetProperty(c, argv[0], props[i].atom);
                    if (JS_IsString(val)) {
                        const char* k = JS_AtomToCString(c, props[i].atom);
                        const char* vs = JS_ToCString(c, val);
                        if (k && vs) entries[k] = vs;
                        if (k)  JS_FreeCString(c, k);
                        if (vs) JS_FreeCString(c, vs);
                    }
                    JS_FreeValue(c, val);
                    JS_FreeAtom(c, props[i].atom);
                }
                js_free(c, props);
            }
            s->Replace(entries);
            s->Save();
            return JSValue(c, JS_UNDEFINED);
        }));

    settingsNS.SetProperty("flush", runtime.NewFunction("flush",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            Settings* s = GetSettings();
            return JSValue(c, JS_NewBool(c, s && s->Flush()));
        }));

    settingsNS.SetProperty("filePath", runtime.NewFunction("filePath",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            Settings* s = GetSettings();
            return JSValue(c, JS_NewString(c, s ? s->FilePath().c_str() : ""));
        }));

    settingsNS.SetProperty("reload", runtime.NewFunction("reload",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            Settings* s = GetSettings();
            return JSValue(c, JS_NewBool(c, s && s->Load()));
        }));

    // Subscription

    settingsNS.SetProperty("subscribe", runtime.NewFunction("subscribe",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* st = GetState(c);
            if (!st) return JSValue(c, JS_UNDEFINED);
            if (st->subscriber) {
                UnhookSubscriber(st->subscriber);
                st->subscriber.reset();
            }
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                return JSValue(c, JS_UNDEFINED);
            }
            st->subscriber = std::make_shared<SettingsSubscriber>();
            st->subscriber->ctx = c;
            st->subscriber->callback = JS_DupValue(c, argv[0]);
            HookSubscriber(st->subscriber);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(settingsNS, "_subscribeAsOtherWindowForTests", runtime.NewFunction("_subscribeAsOtherWindowForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* st = GetState(c);
            if (!st || argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_UNDEFINED);
            auto other = std::make_shared<SettingsSubscriber>();
            other->ctx = c;
            other->callback = JS_DupValue(c, argv[0]);
            const int32_t id = st->nextOtherWindowId++;
            st->otherWindowsForTests[id] = other;
            HookSubscriber(other);

            ::JSValue handle = JS_NewObject(c);
            ::JSValue idVal = JS_NewInt32(c, id);
            JS_SetPropertyStr(c, handle, "unsubscribe", NewGuardedCFunctionData(c,
                [](JSContext* cc, ::JSValueConst, int, ::JSValueConst*, int, ::JSValueConst* data) -> ::JSValue {
                    int32_t otherId = 0;
                    JS_ToInt32(cc, &otherId, data[0]);
                    auto* state = GetState(cc);
                    if (!state) return JS_UNDEFINED;
                    auto it = state->otherWindowsForTests.find(otherId);
                    if (it == state->otherWindowsForTests.end()) return JS_UNDEFINED;
                    UnhookSubscriber(it->second);
                    state->otherWindowsForTests.erase(it);
                    return JS_UNDEFINED;
                }, "unsubscribe", 0, 1, &idVal));
            JS_FreeValue(c, idVal);
            return JSValue(c, handle);
        }));

    SetTestOnlyProperty(settingsNS, "_setPathForTests", runtime.NewFunction("_setPathForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_UNDEFINED);
            std::string path = p;
            JS_FreeCString(c, p);
            if (path.empty()) {
                SetSettings(nullptr);
            } else {
                auto fresh = Settings::Create(path);
                fresh->Load();
                // Listeners are process-wide: the swap keeps them.
                SetSettings(std::move(fresh));
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("settings", std::move(settingsNS));
}

}  // namespace magerie
