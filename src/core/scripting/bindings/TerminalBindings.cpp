#include "scripting/bindings/TerminalBindings.h"

#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "terminal/TerminalEngine.h"

namespace magerie {

namespace {

TerminalEngine* GetEngine(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->terminals : nullptr;
}

std::string ToStdString(JSContext* ctx, ::JSValue v) {
    const char* s = JS_ToCString(ctx, v);
    if (!s) return "";
    std::string out = s;
    JS_FreeCString(ctx, s);
    return out;
}

} // namespace

void TerminalBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();
    JSValue terminal(ctx, JS_NewObject(ctx));

    terminal.SetProperty("isAvailable", runtime.NewFunction("isAvailable",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewBool(c, engine && engine->IsAvailable()));
        }));

    terminal.SetProperty("capabilities", runtime.NewFunction("capabilities",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            TerminalCapabilities caps = engine ? engine->Capabilities() : TerminalCapabilities{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "sessions", JS_NewBool(c, caps.sessions));
            return JSValue(c, obj);
        }));

    terminal.SetProperty("createSession", runtime.NewFunction("createSession",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 2) return JSValue(c, JS_NewString(c, ""));
            int32_t cols = 0, rows = 0;
            JS_ToInt32(c, &cols, argv[0]);
            JS_ToInt32(c, &rows, argv[1]);
            std::string cwd = argc > 2 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])
                                  ? ToStdString(c, argv[2]) : "";
            std::string id = engine->CreateSession(cols, rows, cwd);
            const BindingServices* svc = JSRuntime::Services(c);
            if (svc && !id.empty()) svc->MarkRenderDirty();
            return JSValue(c, JS_NewString(c, id.c_str()));
        }));

    terminal.SetProperty("resizeSession", runtime.NewFunction("resizeSession",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 3) return JSValue(c, JS_NewBool(c, false));
            std::string id = ToStdString(c, argv[0]);
            int32_t cols = 0, rows = 0;
            JS_ToInt32(c, &cols, argv[1]);
            JS_ToInt32(c, &rows, argv[2]);
            bool ok = engine->ResizeSession(id, cols, rows);
            const BindingServices* svc = JSRuntime::Services(c);
            if (svc && ok) svc->MarkRenderDirty();
            return JSValue(c, JS_NewBool(c, ok));
        }));

    terminal.SetProperty("killSession", runtime.NewFunction("killSession",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (engine && argc > 0) engine->KillSession(ToStdString(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));

    terminal.SetProperty("getStatus", runtime.NewFunction("getStatus",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            TerminalStatus status;
            if (!engine || argc < 1 || !engine->GetStatus(ToStdString(c, argv[0]), status)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "running", JS_NewBool(c, status.running));
            JS_SetPropertyStr(c, obj, "exitCode", JS_NewInt32(c, status.exitCode));
            JS_SetPropertyStr(c, obj, "cols", JS_NewInt32(c, status.cols));
            JS_SetPropertyStr(c, obj, "rows", JS_NewInt32(c, status.rows));
            JS_SetPropertyStr(c, obj, "title", JS_NewString(c, status.title.c_str()));
            JS_SetPropertyStr(c, obj, "secretInput", JS_NewInt32(c, status.secretInput));
            return JSValue(c, obj);
        }));

    terminal.SetProperty("getScrollOffset", runtime.NewFunction("getScrollOffset",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewInt32(c, engine->GetScrollOffset(ToStdString(c, argv[0]))));
        }));

    terminal.SetProperty("debugGetRecentWrites", runtime.NewFunction("debugGetRecentWrites",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            std::string bytes = engine->DebugGetRecentWrites(ToStdString(c, argv[0]));
            return JSValue(c, JS_NewStringLen(c, bytes.data(), bytes.size()));
        }));

    terminal.SetProperty("debugGetScreenText", runtime.NewFunction("debugGetScreenText",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            std::string text = engine->DebugGetScreenText(ToStdString(c, argv[0]));
            return JSValue(c, JS_NewString(c, text.c_str()));
        }));

    // Ctrl+C disposition (tests). A tri-state from the engine: 1 ignores
    // Ctrl+C, 0 handles it, -1 the concept does not apply (null in JS).
    auto triState = [](JSContext* c, int v) {
        return v < 0 ? JSValue(c, JS_NULL) : JSValue(c, JS_NewBool(c, v == 1));
    };
    terminal.SetProperty("debugShellIgnoresCtrlC", runtime.NewFunction("debugShellIgnoresCtrlC",
        [triState](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            return triState(c, engine->DebugShellIgnoresCtrlC(ToStdString(c, argv[0])));
        }));
    terminal.SetProperty("debugAppIgnoresCtrlC", runtime.NewFunction("debugAppIgnoresCtrlC",
        [triState](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            return triState(c, engine ? engine->DebugSetAppIgnoresCtrlC(-1) : -1);
        }));
    terminal.SetProperty("debugSetAppIgnoresCtrlC", runtime.NewFunction("debugSetAppIgnoresCtrlC",
        [triState](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            return triState(c, engine->DebugSetAppIgnoresCtrlC(JS_ToBool(c, argv[0]) ? 1 : 0));
        }));
    terminal.SetProperty("debugTakeReapedExitCodes", runtime.NewFunction("debugTakeReapedExitCodes",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            ::JSValue arr = JS_NewArray(c);
            if (!engine) return JSValue(c, arr);
            std::vector<int> codes = engine->DebugTakeReapedExitCodes();
            for (uint32_t i = 0; i < codes.size(); i++) {
                JS_SetPropertyUint32(c, arr, i, JS_NewInt32(c, codes[i]));
            }
            return JSValue(c, arr);
        }));
    terminal.SetProperty("debugSetQuietChildErrors", runtime.NewFunction("debugSetQuietChildErrors",
        [triState](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            return triState(c, engine->DebugSetQuietChildErrors(JS_ToBool(c, argv[0]) ? 1 : 0));
        }));

    // Test-only (#1286): a reaped session's shell pid names a stand-in
    // stranger, so a test can show nothing signals it. Refused while the
    // shell is unreaped (TerminalEngine::DebugStandInPid).
    SetTestOnlyProperty(terminal, "_standInPidForTests", runtime.NewFunction("_standInPidForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine || argc < 2) return JSValue(c, JS_FALSE);
            int32_t pid = 0;
            if (JS_ToInt32(c, &pid, argv[1]) != 0 || pid <= 1) return JSValue(c, JS_FALSE);
            return JSValue(c, JS_NewBool(c, engine->DebugStandInPid(ToStdString(c, argv[0]), pid)));
        }));

    // Test-only (#1444): the next spawns start `shell` (a path; "" the
    // user's login shell) with `env` applied to what they inherit ("K=V" or
    // a bare "K" to remove it). See IPtyFactory::DebugSetShellForTests.
    SetTestOnlyProperty(terminal, "_shellForTests", runtime.NewFunction("_shellForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_FALSE);
            std::string shell = argc >= 1 && JS_IsString(argv[0]) ? ToStdString(c, argv[0]) : std::string();
            std::vector<std::string> env;
            if (argc >= 2 && JS_IsArray(argv[1])) {
                int64_t n = 0;
                ::JSValue len = JS_GetPropertyStr(c, argv[1], "length");
                JS_ToInt64(c, &n, len);
                JS_FreeValue(c, len);
                for (int64_t i = 0; i < n; i++) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[1], (uint32_t)i);
                    if (JS_IsString(v)) env.push_back(ToStdString(c, v));
                    JS_FreeValue(c, v);
                }
            }
            return JSValue(c, JS_NewBool(c, engine->DebugSetShellForTests(shell, env)));
        }));

    // Test-only (#1444): the shell's startup command. See
    // IPtyFactory::DebugStartupCommandForTests.
    SetTestOnlyProperty(terminal, "_commandLineForTests", runtime.NewFunction("_commandLineForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            TerminalEngine* engine = GetEngine(c);
            const bool boardReady = argc >= 1 && JS_ToBool(c, argv[0]) > 0;
            const std::string cmd = engine ? engine->DebugStartupCommandForTests(boardReady) : std::string();
            return JSValue(c, JS_NewString(c, cmd.c_str()));
        }));

    magerieNS.SetProperty("terminal", std::move(terminal));
}

} // namespace magerie
