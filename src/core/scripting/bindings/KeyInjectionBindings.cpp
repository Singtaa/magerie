// The keyboard's test hooks:
// injectKeyboardEvent, injectKey, injectType, injectModifierState,
// injectWindowDeactivate, and the OS key path's _sendOSKeyForTests and
// _sendOSFocusForTests. RegisterTestInjectionAPIs (TestInjectionBindings.cpp)
// calls RegisterKeyInjectionAPIs.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/MainLoop.h"
#include <algorithm>
#include <cstring>
#include <string>

namespace magerie {
namespace internal {

namespace {

bool ReadInt(JSContext* c, ::JSValueConst obj, const char* name, int32_t& out) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const bool has = !JS_IsUndefined(v);
    if (has) JS_ToInt32(c, &out, v);
    JS_FreeValue(c, v);
    return has;
}

KeyboardEvent MakeKey(KeyEventType type, const std::string& key, const std::string& code, uint32_t modifiers, bool repeat) {
    KeyboardEvent e;
    e.type = type;
    e.key = key;
    e.code = code;
    e.modifiers = modifiers;
    e.repeat = repeat;
    return e;
}

/** The US-layout key behind a printable ASCII character: its `code`, and
 *  whether it takes Shift. False for anything the layout has no key for. */
bool UsLayoutKey(char ch, std::string& code, bool& shift) {
    shift = false;
    if (ch >= 'a' && ch <= 'z') { code = std::string("Key") + static_cast<char>(ch - 'a' + 'A'); return true; }
    if (ch >= 'A' && ch <= 'Z') { code = std::string("Key") + ch; shift = true; return true; }
    if (ch >= '0' && ch <= '9') { code = std::string("Digit") + ch; return true; }
    static const char kShiftedDigits[] = ")!@#$%^&*(";
    if (const char* p = std::strchr(kShiftedDigits, ch); p && ch != '\0') {
        code = std::string("Digit") + static_cast<char>('0' + (p - kShiftedDigits));
        shift = true;
        return true;
    }
    struct Punct { char plain; char shifted; const char* code; };
    static const Punct kPunct[] = {
        {'-', '_', "Minus"}, {'=', '+', "Equal"}, {'[', '{', "BracketLeft"}, {']', '}', "BracketRight"},
        {'\\', '|', "Backslash"}, {';', ':', "Semicolon"}, {'\'', '"', "Quote"}, {',', '<', "Comma"},
        {'.', '>', "Period"}, {'/', '?', "Slash"}, {'`', '~', "Backquote"},
    };
    for (const Punct& k : kPunct) {
        if (ch == k.plain || ch == k.shifted) {
            code = k.code;
            shift = ch == k.shifted;
            return true;
        }
    }
    return false;
}

/** Bytes in the UTF-8 sequence that `lead` starts (1 for a stray byte). */
size_t Utf8Length(unsigned char lead) {
    if (lead >= 0xF0 && lead <= 0xF7) return 4;
    if (lead >= 0xE0) return lead <= 0xEF ? 3 : 1;
    if (lead >= 0xC0) return 2;
    return 1;
}

} // namespace

void RegisterKeyInjectionAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "injectWindowDeactivate", runtime.NewFunction("injectWindowDeactivate",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app) return JSValue(c, JS_FALSE);
            app->NotifyPointerCaptureLost();
            app->ReleaseHeldKeys();
            return JSValue(c, JS_TRUE);
        }));

    // The window gaining or losing focus, as the platform reports it (keys and
    // capture released on a loss, the JS listeners told).
    SetTestOnlyProperty(magerie, "injectWindowFocus", runtime.NewFunction("injectWindowFocus",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            app->OnWindowFocus(JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectKeyboardEvent", runtime.NewFunction("injectKeyboardEvent",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 3) return JSValue(c, JS_UNDEFINED);

            const char* typeStr = JS_ToCString(c, argv[0]);
            if (!typeStr) return JSValue(c, JS_UNDEFINED);
            const bool down = strcmp(typeStr, "down") == 0;
            const bool known = down || strcmp(typeStr, "up") == 0;
            JS_FreeCString(c, typeStr);
            if (!known) return JSValue(c, JS_UNDEFINED);

            const char* key = JS_ToCString(c, argv[1]);
            const char* code = JS_ToCString(c, argv[2]);
            if (!key || !code) {
                if (key) JS_FreeCString(c, key);
                if (code) JS_FreeCString(c, code);
                return JSValue(c, JS_UNDEFINED);
            }
            int32_t modifiers = 0;
            if (argc > 3) JS_ToInt32(c, &modifiers, argv[3]);
            KeyboardEvent event = MakeKey(down ? KeyEventType::Down : KeyEventType::Up, key, code, static_cast<uint32_t>(modifiers), false);
            JS_FreeCString(c, key);
            JS_FreeCString(c, code);
            if (argc > 4) event.isComposing = JS_ToBool(c, argv[4]);
            if (argc > 5) event.repeat = JS_ToBool(c, argv[5]);

            app->OnKeyboardEvent(event);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectType", runtime.NewFunction("injectType",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            const char* text = JS_ToCString(c, argv[0]);
            if (!text) return JSValue(c, JS_FALSE);
            const std::string s = text;
            JS_FreeCString(c, text);

            bool delivered = true;
            for (size_t i = 0; i < s.size();) {
                const size_t len = std::min(Utf8Length(static_cast<unsigned char>(s[i])), s.size() - i);
                std::string key = s.substr(i, len);
                std::string code = "Unidentified";
                bool shift = false;
                if (len == 1) {
                    const char ch = s[i];
                    if (ch == ' ') code = "Space";
                    else if (ch == '\n') key = code = "Enter";
                    else if (ch == '\t') key = code = "Tab";
                    else if (!UsLayoutKey(ch, code, shift)) code = key;
                }
                i += len;
                const uint32_t modifiers = shift ? Modifier::Shift : 0;
                if (app->OnKeyboardEvent(MakeKey(KeyEventType::Down, key, code, modifiers, false)).to == KeyDelivery::To::Nobody) delivered = false;
                app->OnKeyboardEvent(MakeKey(KeyEventType::Up, key, code, modifiers, false));
            }
            return JSValue(c, JS_NewBool(c, delivered));
        }));

    SetTestOnlyProperty(magerie, "injectKey", runtime.NewFunction("injectKey",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 2) return JSValue(c, JS_NULL);
            const char* keyStr = JS_ToCString(c, argv[0]);
            const char* codeStr = JS_ToCString(c, argv[1]);
            if (!keyStr || !codeStr) {
                if (keyStr) JS_FreeCString(c, keyStr);
                if (codeStr) JS_FreeCString(c, codeStr);
                return JSValue(c, JS_NULL);
            }
            const std::string key = keyStr, code = codeStr;
            JS_FreeCString(c, keyStr);
            JS_FreeCString(c, codeStr);

            int32_t modifiers = 0, repeats = 0;
            if (argc > 2 && JS_IsObject(argv[2])) {
                ReadInt(c, argv[2], "modifiers", modifiers);
                ReadInt(c, argv[2], "repeat", repeats);
            }
            const uint32_t mods = static_cast<uint32_t>(modifiers);
            const KeyDelivery delivery = app->OnKeyboardEvent(MakeKey(KeyEventType::Down, key, code, mods, false));
            for (int32_t i = 0; i < repeats; i++) app->OnKeyboardEvent(MakeKey(KeyEventType::Down, key, code, mods, true));
            app->OnKeyboardEvent(MakeKey(KeyEventType::Up, key, code, mods, false));

            if (delivery.to == KeyDelivery::To::Nobody) return JSValue(c, JS_NULL);
            ::JSValue receipt = JS_NewObject(c);
            const bool shortcut = delivery.to == KeyDelivery::To::Shortcut;
            JS_SetPropertyStr(c, receipt, "to", JS_NewString(c, shortcut ? "shortcut" : "element"));
            JS_SetPropertyStr(c, receipt, "testId", delivery.testId.empty() ? JS_NULL : JS_NewString(c, delivery.testId.c_str()));
            return JSValue(c, receipt);
        }));

    SetTestOnlyProperty(magerie, "injectModifierState", runtime.NewFunction("injectModifierState",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);

            uint32_t mods = 0;
            int32_t raw = 0;
            JS_ToInt32(c, &raw, argv[0]);
            mods = static_cast<uint32_t>(raw);

            app->OnModifierChanged(mods);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "_sendOSKeyForTests", runtime.NewFunction("_sendOSKeyForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            const char* codeStr = JS_ToCString(c, argv[0]);
            if (!codeStr) return JSValue(c, JS_FALSE);
            const std::string code = codeStr;
            JS_FreeCString(c, codeStr);
            uint32_t modifiers = 0;
            if (argc > 1 && JS_IsNumber(argv[1])) {
                int32_t raw = 0;
                JS_ToInt32(c, &raw, argv[1]);
                modifiers = static_cast<uint32_t>(raw);
            }
            std::string type = "press";
            if (argc > 2 && JS_IsString(argv[2])) {
                const char* t = JS_ToCString(c, argv[2]);
                if (t) { type = t; JS_FreeCString(c, t); }
            }
            if (type != "press" && type != "down" && type != "up") return JSValue(c, JS_FALSE);
            // The sender, not the App: a key down can close the window it
            // went to (Cmd+W), freeing the App before the key up or the
            // deferred block runs. The sender holds its window weakly.
            OSKeySender sender = app->OSKeySenderForTests();
            if (!sender) return JSValue(c, JS_FALSE);
            auto send = [sender, code, modifiers, type] {
                if (type == "press") return sender(code, modifiers, true) && sender(code, modifiers, false);
                return sender(code, modifiers, type == "down");
            };
            // deferred (#1067): the OS's main queue runs the key after this
            // call returns, with no JS on the stack. A key whose handler waits
            // in a nested loop for JS (the menu's Quit and its prompt) would
            // otherwise wait on the very pass that called it, for ever. True
            // means posted; the key's own result is not known yet.
            // An agent's key stays the agent's when it runs
            // (ElementBindings::PostedInputScope).
            if (argc > 3 && JS_ToBool(c, argv[3]) == 1) {
                std::weak_ptr<void> alive = app->AliveTokenForTests();
                const bool fromAgent = ElementBindings::InAgentRequest(app);
                return JSValue(c, mainloop::PostToOSMainQueueForTests([send, app, alive, fromAgent] {
                    ElementBindings::PostedInputScope origin(app, alive, fromAgent);
                    send();
                }) ? JS_TRUE : JS_FALSE);
            }
            return JSValue(c, send() ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(magerie, "_sendOSFocusForTests", runtime.NewFunction("_sendOSFocusForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            uint32_t held = 0;
            if (argc > 1 && JS_IsNumber(argv[1])) {
                int32_t raw = 0;
                JS_ToInt32(c, &raw, argv[1]);
                held = static_cast<uint32_t>(raw);
            }
            return JSValue(c, app->SendOSFocusForTests(JS_ToBool(c, argv[0]) != 0, held) ? JS_TRUE : JS_FALSE);
        }));

    // #1112: the layout the OS key path types on (null: the test host's own).
    SetTestOnlyProperty(magerie, "_setOSKeyLayoutForTests", runtime.NewFunction("_setOSKeyLayoutForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_FALSE);
            std::string layoutId;
            if (argc > 0 && JS_IsString(argv[0])) {
                const char* s = JS_ToCString(c, argv[0]);
                if (!s) return JSValue(c, JS_FALSE);
                layoutId = s;
                JS_FreeCString(c, s);
            }
            return JSValue(c, app->SetOSKeyLayoutForTests(layoutId) ? JS_TRUE : JS_FALSE);
        }));
}

} // namespace internal
} // namespace magerie
