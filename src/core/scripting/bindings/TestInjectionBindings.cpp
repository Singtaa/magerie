#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/JSBytes.h"
#include "webvideo/WebVideoHost.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/TestConfig.h"
#include "runtime/AppDataDir.h"
#include "runtime/SessionLog.h"
#include "os/Process.h"
#include "fs/Volume.h"
#include "runtime/MainLoop.h"
#include "power/LongJob.h"
#include "power/UserActivity.h"
#include "async/MainThreadQueue.h"
#include "async/TaskQueue.h"
#include "pipeline/Pipeline.h"
#include "scripting/JSBoundary.h"
#include <yoga/Yoga.h>
#include "clipboard/ClipboardTestMode.h"
#include "http/HTTPServer.h"
#include "json/Json.h"
#include "elements/PathElement.h"
#include "elements/BoxElement.h"
#include "elements/TextElement.h"
#include "elements/TextInputElement.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

// Last, so its macros (DrawText, LoadImage, min / max) reach no project header.
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "os/WinString.h"
#include <windows.h>
#endif

extern magerie::TestConfig g_testConfig;

namespace magerie {

namespace internal {

// Test-only surface (#528, #922 M1): every name only a test or the dev UI
// uses registers through SetTestOnlyProperty (TestOnlyBindings.h), so a
// shipped app never has it. The rest of this file is production API: the
// clipboard family, getenv, exitApp, setGlobalKeyHandler, focus get/set, and
// injectPointerEvent (InputInjectionBindings.cpp; ContextMenu re-dispatches a
// backdrop press through it).

/** A parsed json::Value as the JS value JSON.parse would build. Keys go in
 *  through atoms, so one holding a NUL survives, and as own properties, so a
 *  "__proto__" key stays data. */
static ::JSValue JsonValueToJS(JSContext* c, const json::Value& v) {
    switch (v.type()) {
        case json::Type::Null: return JS_NULL;
        case json::Type::Bool: return JS_NewBool(c, v.AsBool());
        case json::Type::Number: return JS_NewFloat64(c, v.AsNumber());
        case json::Type::String: return JS_NewStringLen(c, v.AsString().data(), v.AsString().size());
        case json::Type::Array: {
            ::JSValue arr = JS_NewArray(c);
            const auto& items = v.AsArray();
            for (size_t i = 0; i < items.size(); i++)
                JS_SetPropertyUint32(c, arr, (uint32_t)i, JsonValueToJS(c, items[i]));
            return arr;
        }
        case json::Type::Object: {
            ::JSValue obj = JS_NewObject(c);
            for (const auto& [key, member] : v.AsObject()) {
                JSAtom atom = JS_NewAtomLen(c, key.data(), key.size());
                JS_DefinePropertyValue(c, obj, atom, JsonValueToJS(c, member), JS_PROP_C_W_E);
                JS_FreeAtom(c, atom);
            }
            return obj;
        }
    }
    return JS_NULL;
}

// #829: throw on request, for the JS boundary pin. "std" throws a
// std::runtime_error, "badalloc" a std::bad_alloc, "other" an int; anything
// else returns normally.
static void ThrowForTests(JSContext* c, int argc, ::JSValueConst* argv) {
    std::string kind;
    if (argc >= 1) {
        if (const char* s = JS_ToCString(c, argv[0])) { kind = s; JS_FreeCString(c, s); }
    }
    if (kind == "std") throw std::runtime_error("native test throw");
    if (kind == "badalloc") throw std::bad_alloc();
    if (kind == "other") throw 42;
}

void RegisterTestInjectionAPIs(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();

    // JS that exists only to be inspected (the board's debug probe) mounts on it.
    SetTestOnlyProperty(magerie, "testSurface", runtime.NewBool(true));

    // Event Injection API (for UI testing and automation)

    SetTestOnlyProperty(magerie, "clipboardIsProcessLocal", runtime.NewFunction("clipboardIsProcessLocal",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            return JSValue(c, JS_NewBool(c, clipboard_testmode::Enabled()));
        }));

    SetTestOnlyProperty(magerie, "_parseHTTPHeadForTests", runtime.NewFunction("_parseHTTPHeadForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            size_t len = 0;
            const char* raw = JS_ToCStringLen(c, &len, argv[0]);
            if (!raw) return JSValue(c, JS_NULL);
            const std::string head(raw, len);
            JS_FreeCString(c, raw);
            HTTPServerRequest req;
            size_t contentLength = 0;
            bool hasContentLength = false;
            if (!HTTPServer::ParseRequestHead(head, req, contentLength, hasContentLength)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "method", JS_NewStringLen(c, req.method.data(), req.method.size()));
            JS_SetPropertyStr(c, obj, "path", JS_NewStringLen(c, req.path.data(), req.path.size()));
            JS_SetPropertyStr(c, obj, "host", JS_NewStringLen(c, req.host.data(), req.host.size()));
            JS_SetPropertyStr(c, obj, "origin", JS_NewStringLen(c, req.origin.data(), req.origin.size()));
            JS_SetPropertyStr(c, obj, "authorization", JS_NewStringLen(c, req.authorization.data(), req.authorization.size()));
            JS_SetPropertyStr(c, obj, "contentLength", hasContentLength ? JS_NewFloat64(c, static_cast<double>(contentLength)) : JS_NULL);
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_jsonParseForTests", runtime.NewFunction("_jsonParseForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            size_t size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data) return JSValue(c, JS_NULL);
            json::Value value;
            json::ParseError error;
            const bool ok = json::Parse(std::string_view(reinterpret_cast<const char*>(data), size), value, &error);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, ok));
            if (ok) {
                JS_SetPropertyStr(c, obj, "value", JsonValueToJS(c, value));
            } else {
                JS_SetPropertyStr(c, obj, "offset", JS_NewFloat64(c, (double)error.offset));
                JS_SetPropertyStr(c, obj, "message", JS_NewString(c, error.message.c_str()));
            }
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_jsonObjectMembersForTests", runtime.NewFunction("_jsonObjectMembersForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            size_t size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data) return JSValue(c, JS_NULL);
            std::vector<json::RawMember> members;
            json::ParseError error;
            const bool ok = json::ParseObjectMembers(
                std::string_view(reinterpret_cast<const char*>(data), size), members, &error);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, ok));
            if (ok) {
                ::JSValue arr = JS_NewArray(c);
                for (uint32_t i = 0; i < members.size(); i++) {
                    ::JSValue pair = JS_NewArray(c);
                    JS_SetPropertyUint32(c, pair, 0, JS_NewStringLen(c, members[i].key.data(), members[i].key.size()));
                    JS_SetPropertyUint32(c, pair, 1, JS_NewStringLen(c, members[i].value.data(), members[i].value.size()));
                    JS_SetPropertyUint32(c, arr, i, pair);
                }
                JS_SetPropertyStr(c, obj, "members", arr);
            } else {
                JS_SetPropertyStr(c, obj, "offset", JS_NewFloat64(c, (double)error.offset));
                JS_SetPropertyStr(c, obj, "message", JS_NewString(c, error.message.c_str()));
            }
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_testAudioForTests", runtime.NewFunction("_testAudioForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1 && JS_IsString(argv[0])) {
                const char* a = JS_ToCString(c, argv[0]);
                if (a) {
                    const std::string action = a;
                    JS_FreeCString(c, a);
                    if (action == "untapped") ForceTestAudioUntapped(true);
                    else if (action == "tapped") ForceTestAudioUntapped(false);
                    else if (action == "reset") ResetSilencedAudioStarts();
                    else if (action == "headless") ForceSoundOutputOffForTests(true);
                    else if (action == "windowed") ForceSoundOutputOffForTests(false);
                }
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "silenced", JS_NewBool(c, TestAudioSilenced()));
            JS_SetPropertyStr(c, obj, "silencedStarts", JS_NewInt32(c, SilencedAudioStarts()));
            JS_SetPropertyStr(c, obj, "soundOutput", JS_NewBool(c, SoundOutputAllowed()));
            JS_SetPropertyStr(c, obj, "outputsOpened", JS_NewInt32(c, SoundOutputsOpened()));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_appDataIsDevForTests", runtime.NewFunction("_appDataIsDevForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_NULL);
            const bool devBuild = JS_ToBool(c, argv[0]) == 1;
            const char* id = JS_ToCString(c, argv[1]);
            if (!id) return JSValue(c, JS_NULL);
            const bool dev = AppData::IsDevFor(devBuild, id);
            JS_FreeCString(c, id);
            return JSValue(c, JS_NewBool(c, dev));
        }));

    SetTestOnlyProperty(magerie, "_sessionLogsToPruneForTests", runtime.NewFunction("_sessionLogsToPruneForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 3 || !JS_IsArray(argv[0])) return JSValue(c, JS_NULL);
            std::vector<SessionLog::File> files;
            int64_t n = 0;
            JS_GetLength(c, argv[0], &n);
            for (int64_t i = 0; i < n; i++) {
                ::JSValue item = JS_GetPropertyInt64(c, argv[0], i);
                SessionLog::File f;
                ::JSValue name = JS_GetPropertyStr(c, item, "name");
                if (const char* s = JS_ToCString(c, name)) { f.name = s; JS_FreeCString(c, s); }
                JS_FreeValue(c, name);
                double modified = 0, size = 0;
                ::JSValue m = JS_GetPropertyStr(c, item, "modified");
                JS_ToFloat64(c, &modified, m);
                JS_FreeValue(c, m);
                ::JSValue sz = JS_GetPropertyStr(c, item, "size");
                JS_ToFloat64(c, &size, sz);
                JS_FreeValue(c, sz);
                JS_FreeValue(c, item);
                f.modified = static_cast<int64_t>(modified);
                f.size = static_cast<uint64_t>(size);
                files.push_back(std::move(f));
            }
            double keep = 0, maxBytes = 0;
            JS_ToFloat64(c, &keep, argv[1]);
            JS_ToFloat64(c, &maxBytes, argv[2]);
            const std::vector<std::string> prune =
                SessionLog::ToPrune(std::move(files), static_cast<size_t>(keep), static_cast<uint64_t>(maxBytes));
            ::JSValue out = JS_NewArray(c);
            for (size_t i = 0; i < prune.size(); i++) {
                JS_SetPropertyUint32(c, out, static_cast<uint32_t>(i), JS_NewString(c, prune[i].c_str()));
            }
            return JSValue(c, out);
        }));

    SetTestOnlyProperty(magerie, "_volumeRuleForTests", runtime.NewFunction("_volumeRuleForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_NULL);
            const char* rule = JS_ToCString(c, argv[0]);
            if (!rule) return JSValue(c, JS_NULL);
            const std::string which = rule;
            JS_FreeCString(c, rule);
            if (which == "driveType") {
                uint32_t n = 0;
                if (JS_ToUint32(c, &n, argv[1]) != 0) return JSValue(c, JS_NULL);
                return JSValue(c, JS_NewString(c, VolumeKindName(volume::FromDriveType(n))));
            }
            const bool mount = which == "mount";
            const char* text = JS_ToCString(c, argv[mount ? 2 : 1]);
            if (!text || (mount && argc < 3)) {
                if (text) JS_FreeCString(c, text);
                return JSValue(c, JS_NULL);
            }
            const std::string s = text;
            JS_FreeCString(c, text);
            if (mount) return JSValue(c, JS_NewString(c, VolumeKindName(volume::FromMount(JS_ToBool(c, argv[1]) == 1, s))));
            if (which == "unc") return JSValue(c, JS_NewBool(c, volume::IsUncPath(s)));
            if (which == "driveRoot") return JSValue(c, JS_NewString(c, volume::DriveRoot(s).c_str()));
            return JSValue(c, JS_NULL);
        }));

    SetTestOnlyProperty(magerie, "_openIdleSocketsForTests", runtime.NewFunction("_openIdleSocketsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t port = 0, count = 0;
            if (argc >= 2) { JS_ToInt32(c, &port, argv[0]); JS_ToInt32(c, &count, argv[1]); }
            return JSValue(c, JS_NewInt32(c, HTTPServer::OpenIdleConnectionsForTests(port, count)));
        }));
    SetTestOnlyProperty(magerie, "_closeIdleSocketsForTests", runtime.NewFunction("_closeIdleSocketsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            HTTPServer::CloseIdleConnectionsForTests();
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getenv", runtime.NewFunction("getenv",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* name = JS_ToCString(c, argv[0]);
            if (!name) return JSValue(c, JS_NULL);
            const char* val = ::getenv(name);
            JS_FreeCString(c, name);
            return JSValue(c, JS_NewString(c, val ? val : ""));
        }));

    magerie.SetProperty("getMemoryFootprint", runtime.NewFunction("getMemoryFootprint",
        [](JSContext* c, int, ::JSValue*) { return JSValue(c, JS_NewFloat64(c, os::ProcessMemoryFootprintBytes())); }));

    // The bytes this process has written (#1158): the runner takes it per
    // test file and the suite holds a budget on it.
    SetTestOnlyProperty(magerie, "_processBytesWrittenForTests", runtime.NewFunction("_processBytesWrittenForTests",
        [](JSContext* c, int, ::JSValue*) { return JSValue(c, JS_NewFloat64(c, os::ProcessBytesWritten())); }));

    // The calling thread's CPU time (#1107): a cost that excludes waits and
    // other processes, for tests that compare two paths on a loaded machine.
    SetTestOnlyProperty(magerie, "_threadCpuTimeNsForTests", runtime.NewFunction("_threadCpuTimeNsForTests",
        [](JSContext* c, int, ::JSValue*) { return JSValue(c, JS_NewFloat64(c, static_cast<double>(os::ThreadCpuTimeNs()))); }));

    magerie.SetProperty("systemUptime", runtime.NewFunction("systemUptime",
        [](JSContext* c, int, ::JSValue*) { return JSValue(c, JS_NewFloat64(c, os::SystemUptimeSeconds())); }));

    // The pointer injectors (pointer, click, drag, hover, file drop): InputInjectionBindings.cpp.
    RegisterInputInjectionAPI(runtime, magerie);

    SetTestOnlyProperty(magerie, "injectPointerCaptureLoss", runtime.NewFunction("injectPointerCaptureLoss",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app) return JSValue(c, JS_FALSE);
            app->NotifyPointerCaptureLost();
            return JSValue(c, JS_TRUE);
        }));

    magerie.SetProperty("refreshHoverState", runtime.NewFunction("refreshHoverState",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app) {
                app->RefreshHoverState();
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(magerie, "injectDocumentSaveRequest", runtime.NewFunction("injectDocumentSaveRequest",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_NewString(c, "pending"));
            const char* path = JS_ToCString(c, argv[0]);
            std::string pathStr = path ? path : "";
            if (path) JS_FreeCString(c, path);
            auto outcome = std::make_shared<std::string>("pending");
            app->RequestDocumentSave(pathStr, [outcome](bool success) {
                *outcome = success ? "saved" : "failed";
            });
            std::string result = *outcome;
            // Drop a completion nothing called, so it can't fire into a later test.
            if (result == "pending") app->CompleteDocumentSave(false);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    SetTestOnlyProperty(magerie, "injectDocumentCommand", runtime.NewFunction("injectDocumentCommand",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            const char* cmd = JS_ToCString(c, argv[0]);
            std::string command = cmd ? cmd : "";
            if (cmd) JS_FreeCString(c, cmd);
            std::string path;
            if (argc >= 2 && JS_IsString(argv[1])) {
                const char* p = JS_ToCString(c, argv[1]);
                if (p) { path = p; JS_FreeCString(c, p); }
            }
            return JSValue(c, app->PerformDocumentCommand(command, path) ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(magerie, "injectMagnifyOnElement", runtime.NewFunction("injectMagnifyOnElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 2) {
                return JSValue(c, JS_FALSE);
            }

            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) return JSValue(c, JS_FALSE);

            auto element = ElementBindings::FindByTestId(c, testId);
            JS_FreeCString(c, testId);

            if (!element) return JSValue(c, JS_FALSE);

            double magnification;
            JS_ToFloat64(c, &magnification, argv[1]);

            Rect screenRect = element->GetScreenRect();
            float x = screenRect.x + screenRect.width / 2;
            float y = screenRect.y + screenRect.height / 2;

            app->OnMagnify(static_cast<float>(magnification), x, y);

            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "_sendNativeMessageForTests", runtime.NewFunction("_sendNativeMessageForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 3) return JSValue(c, JS_FALSE);
            uint32_t msg = 0;
            int64_t wParam = 0, lParam = 0;
            JS_ToUint32(c, &msg, argv[0]);
            JS_ToInt64(c, &wParam, argv[1]);
            JS_ToInt64(c, &lParam, argv[2]);
            const bool sent = app->SendNativeMessageForTests(msg, static_cast<uint64_t>(wParam), lParam);
            return JSValue(c, sent ? JS_TRUE : JS_FALSE);
        }));

#ifdef _WIN32
    // _lockFileForTests(path) / _unlockFileForTests(path): boolean (#901).
    // Holds the file open with share mode 0, so every other open fails with a
    // sharing violation while size and mtime stay put: a same-key transient
    // read failure (the Mac's twin is chmod). Windows only.
    static std::unordered_map<std::string, HANDLE> s_lockedFiles;
    SetTestOnlyProperty(magerie, "_lockFileForTests", runtime.NewFunction("_lockFileForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_FALSE);
            const std::string path = p;
            JS_FreeCString(c, p);
            if (s_lockedFiles.count(path)) return JSValue(c, JS_FALSE);
            HANDLE h = CreateFileW(os::Utf8ToWide(path.c_str()).c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
            if (h == INVALID_HANDLE_VALUE) return JSValue(c, JS_FALSE);
            s_lockedFiles[path] = h;
            return JSValue(c, JS_TRUE);
        }));
    SetTestOnlyProperty(magerie, "_unlockFileForTests", runtime.NewFunction("_unlockFileForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_FALSE);
            auto it = s_lockedFiles.find(p);
            JS_FreeCString(c, p);
            if (it == s_lockedFiles.end()) return JSValue(c, JS_FALSE);
            CloseHandle(it->second);
            s_lockedFiles.erase(it);
            return JSValue(c, JS_TRUE);
        }));
#endif

    SetTestOnlyProperty(magerie, "_cursorStateForTests", runtime.NewFunction("_cursorStateForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            App* app = ElementBindings::GetApp(c);
            CursorStateForTests s;
            if (!app || !app->ProbeCursorStateForTests(&s)) return JSValue(c, JS_UNDEFINED);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "cursor", JS_NewStringLen(c, s.cursor.data(), s.cursor.size()));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, s.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, s.height));
            JS_SetPropertyStr(c, obj, "gdiObjects", JS_NewInt32(c, s.gdiObjects));
            JS_SetPropertyStr(c, obj, "userObjects", JS_NewInt32(c, s.userObjects));
            JS_SetPropertyStr(c, obj, "override", JS_NewStringLen(c, s.cursorOverride.data(), s.cursorOverride.size()));
            JS_SetPropertyStr(c, obj, "hoverStyle", JS_NewStringLen(c, s.hoverStyle.data(), s.hoverStyle.size()));
            JS_SetPropertyStr(c, obj, "hasCustom", JS_NewBool(c, s.hasCustom));
            JS_SetPropertyStr(c, obj, "current", JS_NewStringLen(c, s.current.data(), s.current.size()));
            if (s.hasAt) {
                ::JSValue at = JS_NewObject(c);
                JS_SetPropertyStr(c, at, "x", JS_NewFloat64(c, s.atX));
                JS_SetPropertyStr(c, at, "y", JS_NewFloat64(c, s.atY));
                JS_SetPropertyStr(c, obj, "at", at);
            }
            return JSValue(c, obj);
        }));

    // Temporal Control API (for testing)

    SetTestOnlyProperty(magerie, "hasActiveAnimations", runtime.NewFunction("hasActiveAnimations",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_FALSE);

            bool hasAnimations = false;

            auto* animController = app->GetAnimationController();
            if (animController && animController->HasActiveAnimations()) {
                hasAnimations = true;
            }

            auto* sharedValueRegistry = app->GetSharedValueRegistry();
            if (sharedValueRegistry && sharedValueRegistry->HasActiveAnimations()) {
                hasAnimations = true;
            }

            return JSValue(c, JS_NewBool(c, hasAnimations));
        }));

    magerie.SetProperty("advanceTime", runtime.NewFunction("advanceTime",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) {
                return JSValue(c, JS_FALSE);
            }

            double deltaMs;
            JS_ToFloat64(c, &deltaMs, argv[0]);
            double deltaSec = deltaMs / 1000.0;
            // Two clicks a test spaces with advanceTime are that far apart.
            AdvanceInjectedClickClock(deltaMs);
            // Live video players unload after a while hidden: on this clock.
            if (const BindingServices* svc = JSRuntime::Services(c); svc && svc->webVideo) svc->webVideo->AdvanceClockForTests(deltaMs);

            bool dirty = false;

            // Record Mode's player and checkpoint, as App::Update ticks them.
            if (app->TickRecord()) dirty = true;

            // Animations are the host clock's business while one is installed
            // (#676): App::Update advances them by the difference between
            // successive pushes, and ticking them here as well would double
            // every frame's transition progress.
            if (!app->HasAnimationClock()) {
                auto* animController = app->GetAnimationController();
                if (animController && animController->Tick(deltaSec)) {
                    dirty = true;
                }

                auto* sharedValueRegistry = app->GetSharedValueRegistry();
                if (sharedValueRegistry && sharedValueRegistry->Tick(deltaSec)) {
                    dirty = true;
                }
            }

            // JSRuntime::TickTimers expects seconds (matches App::Update and
            // the seconds-based _currentTime used by ScheduleTimer). Passing
            // deltaMs here caused every setTimeout to fire ~1000× too early.
            // Under a host timer clock (#708) it moves nothing, as Update's
            // pass does not: the host's pushes are the only clock then.
            auto* jsRuntime = app->GetJSRuntime();
            if (jsRuntime && jsRuntime->TickTimers(deltaSec)) {
                dirty = true;
            }

            if (dirty) {
                app->SetDirty();
            }

            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "setCaretClockMs", runtime.NewFunction("setCaretClockMs",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) {
                return JSValue(c, JS_FALSE);
            }

            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                app->ClearCaretClock();
                return JSValue(c, JS_TRUE);
            }

            double ms;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0) {
                return JSValue(c, JS_FALSE);
            }
            app->SetCaretClockMs(ms);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "setAnimationClockMs", runtime.NewFunction("setAnimationClockMs",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) {
                return JSValue(c, JS_FALSE);
            }

            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                app->ClearAnimationClock();
                return JSValue(c, JS_TRUE);
            }

            double ms;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0) {
                return JSValue(c, JS_FALSE);
            }
            app->SetAnimationClockMs(ms);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "setTimerClockMs", runtime.NewFunction("setTimerClockMs",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            auto* jsRuntime = app ? app->GetJSRuntime() : nullptr;
            if (!jsRuntime) {
                return JSValue(c, JS_FALSE);
            }

            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                jsRuntime->ClearTimerClock();
                return JSValue(c, JS_TRUE);
            }

            double ms;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0) {
                return JSValue(c, JS_FALSE);
            }
            if (jsRuntime->SetTimerClockMs(ms)) {
                app->SetDirty();
            }
            return JSValue(c, JS_TRUE);
        }));

    // The main list's due rule on exact doubles (#1304): a timer made when
    // the pass clock read clockSec, due inSec from its call, owed owedSec;
    // is it due at nowSec, in its own pass or a later one?
    SetTestOnlyProperty(magerie, "_timerDueForTests", runtime.NewFunction("_timerDueForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            double v[4] = {0, 0, 0, 0};
            if (argc < 5) return JSValue(c, JS_FALSE);
            for (int i = 0; i < 4; i++) {
                if (JS_ToFloat64(c, &v[i], argv[i]) < 0) return JSValue(c, JS_FALSE);
            }
            PendingTimer t{};
            PlaceTimerDue(t, v[0], v[1], v[2]);
            return JSValue(c, JS_NewBool(c, TimerIsDue(t, v[3], JS_ToBool(c, argv[4]) == 1)));
        }));

    SetTestOnlyProperty(magerie, "setRealTimeout", runtime.NewFunction("setRealTimeout",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            auto* jsRuntime = app ? app->GetJSRuntime() : nullptr;
            if (!jsRuntime || argc < 1 || !JS_IsFunction(c, argv[0])) {
                return JSValue(c, JS_NewInt32(c, 0));
            }
            double delayMs = 0;
            if (argc >= 2) {
                JS_ToFloat64(c, &delayMs, argv[1]);
            }
            const uint32_t id = jsRuntime->ScheduleRealTimer(JS_DupValue(c, argv[0]), delayMs);
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(id)));
        }));

    SetTestOnlyProperty(magerie, "clearRealTimeout", runtime.NewFunction("clearRealTimeout",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            auto* jsRuntime = app ? app->GetJSRuntime() : nullptr;
            if (!jsRuntime || argc < 1) {
                return JSValue();
            }
            int32_t id = 0;
            JS_ToInt32(c, &id, argv[0]);
            jsRuntime->CancelTimer(static_cast<uint32_t>(id));
            return JSValue();
        }));

    SetTestOnlyProperty(magerie, "flushLayout", runtime.NewFunction("flushLayout",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_FALSE);

            auto root = app->GetRoot();
            if (root) {
                Rect rect = root->GetLayoutRect();
                root->CalculateLayout(rect.width, rect.height);
                root->UpdateLayoutRects(0, 0);
            }
            // As App::Update after its layout phase: players follow their nodes.
            if (const BindingServices* svc = JSRuntime::Services(c); svc && svc->webVideo) svc->webVideo->Follow();

            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "_setLayoutPointScaleForTests", runtime.NewFunction("_setLayoutPointScaleForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            double scale = 0;
            if (!app || argc < 1 || JS_ToFloat64(c, &scale, argv[0]) < 0 || !(scale > 0)) {
                return JSValue(c, JS_UNDEFINED);
            }
            return JSValue(c, JS_NewFloat64(c, app->SetLayoutPointScale(static_cast<float>(scale))));
        }));

    SetTestOnlyProperty(magerie, "_userActivityForTests", runtime.NewFunction("_userActivityForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            double advance = 0;
            if (argc > 0 && JS_IsNumber(argv[0]) && JS_ToFloat64(c, &advance, argv[0]) == 0) {
                useractivity::AdvanceTestClockMs(static_cast<int64_t>(advance));
            }
            useractivity::Tick();
            const useractivity::State st = useractivity::GetState();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "held", JS_NewBool(c, st.held));
            JS_SetPropertyStr(c, obj, "begins", JS_NewFloat64(c, static_cast<double>(st.begins)));
            JS_SetPropertyStr(c, obj, "ends", JS_NewFloat64(c, static_cast<double>(st.ends)));
            JS_SetPropertyStr(c, obj, "msLeft", JS_NewFloat64(c, static_cast<double>(st.msLeft)));
            double deadlineMs = -1;
            if (auto d = useractivity::Deadline()) {
                deadlineMs = std::chrono::duration<double, std::milli>(*d - mainloop::Clock::now()).count();
            }
            JS_SetPropertyStr(c, obj, "deadlineMs", JS_NewFloat64(c, deadlineMs));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_longJobHoldForTests", runtime.NewFunction("_longJobHoldForTests",
        [](JSContext* c, int, ::JSValue*) {
            longjob::Tick();
            const longjob::State st = longjob::GetState();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "held", JS_NewBool(c, st.held));
            JS_SetPropertyStr(c, obj, "jobs", JS_NewFloat64(c, static_cast<double>(st.jobs)));
            JS_SetPropertyStr(c, obj, "begins", JS_NewFloat64(c, static_cast<double>(st.begins)));
            JS_SetPropertyStr(c, obj, "ends", JS_NewFloat64(c, static_cast<double>(st.ends)));
            return JSValue(c, obj);
        }));

    magerie.SetProperty("getFocusedTestId", runtime.NewFunction("getFocusedTestId",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_UNDEFINED);

            Element* focused = app->GetFocusedElement();
            if (focused) {
                const std::string& testId = focused->GetTestId();
                if (!testId.empty()) {
                    return JSValue(c, JS_NewString(c, testId.c_str()));
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setFocusByTestId", runtime.NewFunction("setFocusByTestId",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) {
                return JSValue(c, JS_FALSE);
            }

            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) return JSValue(c, JS_FALSE);

            auto element = ElementBindings::FindByTestId(c, testId);
            JS_FreeCString(c, testId);

            if (!element) return JSValue(c, JS_FALSE);

            app->SetFocus(element.get());
            return JSValue(c, JS_TRUE);
        }));

    // Test Mode: Exit App

    magerie.SetProperty("exitApp", runtime.NewFunction("exitApp",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t code = 0;
            if (argc >= 1) {
                JS_ToInt32(c, &code, argv[0]);
            }
            g_testConfig.RequestExit(code);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(magerie, "setWindowSize", runtime.NewFunction("setWindowSize",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) {
                return JSValue(c, JS_FALSE);
            }

            int32_t width, height;
            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);

            app->ResizeWindow(width, height);
            app->MarkLayoutChanged();
            return JSValue(c, JS_TRUE);
        }));

    // The framebuffer the window draws into, logical px (#1074): setWindowSize
    // moves the window and layout at once, but a refused resize (#983) keeps
    // the old buffer, and only this says so.
    SetTestOnlyProperty(magerie, "getFramebufferSize", runtime.NewFunction("getFramebufferSize",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            const Size s = app->GetRenderer().GetFramebufferSize();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, s.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, s.height));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "getFrozenBackdropCacheSize", runtime.NewFunction("getFrozenBackdropCacheSize",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewInt32(c, (int32_t)app->GetRenderer().GetFrozenBackdropCacheSize()));
        }));

    // The frame loop's hooks (vsync, display sleep, main-queue posts, the
    // latency slot and its hold, stalls, counts): FrameLoopTestBindings.cpp.
    RegisterFrameLoopTestAPIs(runtime, magerie);
    RegisterTextureTestAPIs(runtime, magerie);
    RegisterVoiceTestAPIs(runtime, magerie);
    // What is alive: native elements, Image elements and the JS heap
    // (LiveCountTestBindings.cpp).
    RegisterLiveCountTestAPIs(runtime, magerie);

    SetTestOnlyProperty(magerie, "_staleBindingServicesForTests", runtime.NewFunction("_staleBindingServicesForTests",
        [](JSContext* c, int, ::JSValue*) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            ::JSValue arr = JS_NewArray(c);
            uint32_t i = 0;
            for (const std::string& name : app->StaleBindingServicesForTests()) {
                JS_SetPropertyUint32(c, arr, i++, JS_NewString(c, name.c_str()));
            }
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(magerie, "_pressHolderForTests", runtime.NewFunction("_pressHolderForTests",
        [](JSContext* c, int, ::JSValue*) {
            App* app = ElementBindings::GetApp(c);
            const Element* held = app ? app->PressHolderForTests() : nullptr;
            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            const bool mounted = held && state && state->elementIds.count(const_cast<Element*>(held));
            return JSValue(c, JS_NewString(c, !held ? "none" : mounted ? "mounted" : "unmounted"));
        }));

    SetTestOnlyProperty(magerie, "_throwNativeForTests", runtime.NewFunction("_throwNativeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ThrowForTests(c, argc, argv);
            return JSValue(c, JS_NewInt32(c, 1));
        }));
    SetTestOnlyPropertyStr(runtime.GetContext(), magerie.Raw(), "_throwNativeDirectForTests",
        NewGuardedCFunction(runtime.GetContext(),
            [](JSContext* c, ::JSValueConst, int argc, ::JSValueConst* argv) -> ::JSValue {
                ThrowForTests(c, argc, argv);
                return JS_NewInt32(c, 1);
            }, "_throwNativeDirectForTests", 1));

    SetTestOnlyProperty(magerie, "_taskQueueThrowingBatchForTests", runtime.NewFunction("_taskQueueThrowingBatchForTests",
        [](JSContext* c, int, ::JSValue*) {
            std::string order;
            std::string error;
            std::atomic<bool> batched{false};
            {
                TaskQueue queue(1);
                auto add = [&](char id, bool throws) {
                    queue.Submit<int>([] { return 0; }, [&order, id, throws](int) {
                        order += id;
                        if (throws) throw std::runtime_error("completion threw");
                    }, nullptr, "test");
                };
                add('a', false);
                add('b', true);
                add('c', false);
                queue.Submit<int>([&batched] { batched.store(true); return 0; }, [](int) {}, nullptr, "test");
                for (int spins = 0; !batched.load() && spins < 1000000; ++spins) std::this_thread::yield();
                for (int drain = 0; drain < 2; ++drain) {
                    try {
                        queue.ProcessCompletions(0);
                    } catch (const std::exception& e) {
                        error = e.what();
                    }
                }
            }
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "order", JS_NewString(c, order.c_str()));
            JS_SetPropertyStr(c, out, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, out);
        }));

    SetTestOnlyProperty(magerie, "forceRender", runtime.NewFunction("forceRender",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) {
                return JSValue(c, JS_FALSE);
            }

            // Request readback so EndFrame blits to CPU-readable texture
            // and waits for GPU completion (needed for readPixel/captureScreenshot)
            app->GetRenderer().RequestReadback();
            // Force a render even if dirty bits were already cleared by a
            // prior pass. Without this, the back-buffer mirror on D2D (used
            // because the swap chain is FLIP_DISCARD) would never see an
            // EndFrame that honours the readback flag, and ReadPixel would
            // sample undefined post-Present content. Frame-only: a retained
            // layer's picture stands, as it does in the app (#1116).
            app->RequestFrame();
            app->Update();
            app->Render();
            return JSValue(c, JS_TRUE);
        }));

    // A paint change no element names: every retained layer redraws its
    // subtree on the next frame (#1116), the full redraw a test compares with.
    SetTestOnlyProperty(magerie, "invalidateRetainedLayers", runtime.NewFunction("invalidateRetainedLayers",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (App* app = ElementBindings::GetApp(c)) app->SetRenderDirty();
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(magerie, "hitTestAt", runtime.NewFunction("hitTestAt",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) {
                return JSValue(c, JS_NULL);
            }

            double x, y;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);

            auto root = app->GetRoot();
            if (!root) return JSValue(c, JS_NULL);

            Element* hit = HitTesting::HitTest(root, static_cast<float>(x), static_cast<float>(y));
            if (!hit) return JSValue(c, JS_NULL);

            const std::string& testId = hit->GetTestId();
            if (testId.empty()) return JSValue(c, JS_NULL);

            return JSValue(c, JS_NewString(c, testId.c_str()));
        }));

    SetTestOnlyProperty(magerie, "hitTestPath", runtime.NewFunction("hitTestPath",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ::JSValue arr = JS_NewArray(c);
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) {
                return JSValue(c, arr);
            }

            double x, y;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);

            auto root = app->GetRoot();
            if (!root) return JSValue(c, arr);

            std::vector<Element*> path = HitTesting::HitTestAll(
                root, static_cast<float>(x), static_cast<float>(y));
            uint32_t i = 0;
            for (Element* elem : path) {
                const std::string& testId = elem->GetTestId();
                if (testId.empty()) continue;
                JS_SetPropertyUint32(c, arr, i++, JS_NewString(c, testId.c_str()));
            }
            return JSValue(c, arr);
        }));

    // Global Key Handler for Shortcut Interception

    magerie.SetProperty("setGlobalKeyHandler", runtime.NewFunction("setGlobalKeyHandler",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1) {
                if (JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                    ElementBindings::ClearGlobalKeyHandler(c);
                } else if (JS_IsFunction(c, argv[0])) {
                    ElementBindings::SetGlobalKeyHandler(c, argv[0]);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setGlobalModifierObserver", runtime.NewFunction("setGlobalModifierObserver",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1) {
                if (JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                    ElementBindings::ClearGlobalModifierObserver(c);
                } else if (JS_IsFunction(c, argv[0])) {
                    ElementBindings::SetGlobalModifierObserver(c, argv[0]);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // Screenshot and Pixel Reading (for testing/debugging)

    SetTestOnlyProperty(magerie, "captureScreenshot", runtime.NewFunction("captureScreenshot",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) {
                return JSValue(c, JS_FALSE);
            }

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) {
                return JSValue(c, JS_FALSE);
            }

            bool success = app->GetRenderer().CaptureScreenshot(path);

            JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, success));
        }));

    SetTestOnlyProperty(magerie, "readPixel", runtime.NewFunction("readPixel",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) {
                return JSValue(c, JS_NULL);
            }

            double x, y;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);

            uint8_t rgba[4];
            bool success = app->GetRenderer().ReadPixel(static_cast<int>(x), static_cast<int>(y), rgba);

            if (!success) {
                return JSValue(c, JS_NULL);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewInt32(c, rgba[0]));
            JS_SetPropertyStr(c, obj, "g", JS_NewInt32(c, rgba[1]));
            JS_SetPropertyStr(c, obj, "b", JS_NewInt32(c, rgba[2]));
            JS_SetPropertyStr(c, obj, "a", JS_NewInt32(c, rgba[3]));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "readDevicePixel", runtime.NewFunction("readDevicePixel",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) {
                return JSValue(c, JS_NULL);
            }
            int32_t px = 0, py = 0;
            JS_ToInt32(c, &px, argv[0]);
            JS_ToInt32(c, &py, argv[1]);
            uint8_t rgba[4];
            if (!app->GetRenderer().ReadDevicePixel(px, py, rgba)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewInt32(c, rgba[0]));
            JS_SetPropertyStr(c, obj, "g", JS_NewInt32(c, rgba[1]));
            JS_SetPropertyStr(c, obj, "b", JS_NewInt32(c, rgba[2]));
            JS_SetPropertyStr(c, obj, "a", JS_NewInt32(c, rgba[3]));
            return JSValue(c, obj);
        }));

    // The window as the OS composites it, and the test window's place on the
    // desktop: WindowTestBindings.cpp.
    RegisterWindowTestAPIs(runtime, magerie);

    SetTestOnlyProperty(magerie, "debugGlyphAtlas", runtime.NewFunction("debugGlyphAtlas",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ITextEngine* engine = app ? app->GetTextEngine() : nullptr;
            ITextEngine::GlyphAtlasStats stats;
            if (!engine || !engine->GetGlyphAtlasStats(stats)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "glyphCount", JS_NewInt64(c, (int64_t)stats.glyphCount));
            JS_SetPropertyStr(c, obj, "pageCount", JS_NewInt64(c, (int64_t)stats.pageCount));
            JS_SetPropertyStr(c, obj, "evictionCount", JS_NewInt64(c, (int64_t)stats.evictionCount));
            return JSValue(c, obj);
        }));

    // The shaped-line cache (#1116). debugTextLineCache(true) empties it
    // first, so the next frame shapes every line again.
    SetTestOnlyProperty(magerie, "debugTextLineCache", runtime.NewFunction("debugTextLineCache",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ITextEngine* engine = app ? app->GetTextEngine() : nullptr;
            if (engine && argc > 0 && JS_ToBool(c, argv[0])) engine->DebugClearTextLineCache();
            ITextEngine::TextLineCacheStats stats;
            if (!engine || !engine->GetTextLineCacheStats(stats)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "hits", JS_NewInt64(c, (int64_t)stats.hits));
            JS_SetPropertyStr(c, obj, "shaped", JS_NewInt64(c, (int64_t)stats.shaped));
            JS_SetPropertyStr(c, obj, "entries", JS_NewInt64(c, (int64_t)stats.entries));
            JS_SetPropertyStr(c, obj, "bytes", JS_NewInt64(c, (int64_t)stats.bytes));
            JS_SetPropertyStr(c, obj, "budgetBytes", JS_NewInt64(c, (int64_t)stats.budgetBytes));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "debugConfigureGlyphAtlas", runtime.NewFunction("debugConfigureGlyphAtlas",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ITextEngine* engine = app ? app->GetTextEngine() : nullptr;
            if (!engine || argc < 2) {
                return JSValue(c, JS_NewBool(c, false));
            }
            int32_t pageSize = 0, maxPages = 0;
            JS_ToInt32(c, &pageSize, argv[0]);
            JS_ToInt32(c, &maxPages, argv[1]);
            bool ok = engine->DebugConfigureGlyphAtlas(pageSize, maxPages);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    // TestID Registry Debugging Tools

    SetTestOnlyProperty(magerie, "getRegisteredTestIds", runtime.NewFunction("getRegisteredTestIds",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ::JSValue arr = JS_NewArray(c);
            uint32_t idx = 0;
            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            if (state) {
                for (const auto& pair : state->elementsByTestId) {
                    JS_SetPropertyUint32(c, arr, idx++, JS_NewString(c, pair.first.c_str()));
                }
            }
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(magerie, "isTestIdInTree", runtime.NewFunction("isTestIdInTree",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) {
                return JSValue(c, JS_FALSE);
            }
            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) {
                return JSValue(c, JS_FALSE);
            }

            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            if (!state) { JS_FreeCString(c, testId); return JSValue(c, JS_FALSE); }

            auto it = state->elementsByTestId.find(testId);
            JS_FreeCString(c, testId);

            if (it == state->elementsByTestId.end() || !it->second) {
                return JSValue(c, JS_FALSE);
            }

            Element* current = it->second.get();
            while (current) {
                if (!current->GetParent()) {
                    return JSValue(c, JS_TRUE);
                }
                current = current->GetParent();
            }

            return JSValue(c, JS_FALSE);
        }));

    SetTestOnlyProperty(magerie, "debugTestIdRegistry", runtime.NewFunction("debugTestIdRegistry",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            std::vector<std::string> registered;
            std::vector<std::string> inTree;
            std::vector<std::string> orphaned;

            if (!state) {
                ::JSValue result = JS_NewObject(c);
                JS_SetPropertyStr(c, result, "registered", JS_NewArray(c));
                JS_SetPropertyStr(c, result, "inTree", JS_NewArray(c));
                JS_SetPropertyStr(c, result, "orphaned", JS_NewArray(c));
                return JSValue(c, result);
            }

            for (const auto& pair : state->elementsByTestId) {
                registered.push_back(pair.first);

                bool isInTree = false;
                if (pair.second) {
                    Element* current = pair.second.get();
                    while (current) {
                        if (!current->GetParent()) {
                            isInTree = true;
                            break;
                        }
                        current = current->GetParent();
                    }
                }

                if (isInTree) {
                    inTree.push_back(pair.first);
                } else {
                    orphaned.push_back(pair.first);
                }
            }

            ::JSValue obj = JS_NewObject(c);

            ::JSValue regArr = JS_NewArray(c);
            for (uint32_t i = 0; i < registered.size(); i++) {
                JS_SetPropertyUint32(c, regArr, i, JS_NewString(c, registered[i].c_str()));
            }
            JS_SetPropertyStr(c, obj, "registered", regArr);

            ::JSValue treeArr = JS_NewArray(c);
            for (uint32_t i = 0; i < inTree.size(); i++) {
                JS_SetPropertyUint32(c, treeArr, i, JS_NewString(c, inTree[i].c_str()));
            }
            JS_SetPropertyStr(c, obj, "inTree", treeArr);

            ::JSValue orphArr = JS_NewArray(c);
            for (uint32_t i = 0; i < orphaned.size(); i++) {
                JS_SetPropertyUint32(c, orphArr, i, JS_NewString(c, orphaned[i].c_str()));
            }
            JS_SetPropertyStr(c, obj, "orphaned", orphArr);

            return JSValue(c, obj);
        }));

    // Path Element Bounds (for testing connection clicking)

    SetTestOnlyProperty(magerie, "getPathBounds", runtime.NewFunction("getPathBounds",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) {
                return JSValue(c, JS_NULL);
            }

            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) {
                return JSValue(c, JS_NULL);
            }

            auto element = ElementBindings::FindByTestId(c, testId);
            JS_FreeCString(c, testId);

            if (!element) {
                return JSValue(c, JS_NULL);
            }

            // Try to cast to PathElement
            PathElement* pathElement = dynamic_cast<PathElement*>(element.get());
            if (!pathElement) {
                return JSValue(c, JS_NULL);
            }

            Rect bounds = pathElement->GetPathBounds();

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, bounds.x));
            JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, bounds.y));
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, bounds.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, bounds.height));
            return JSValue(c, obj);
        }));

    // Frame Debugger APIs

    SetTestOnlyProperty(magerie, "getRenderStats", runtime.NewFunction("getRenderStats",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);

            RenderStats stats = app->GetRenderer().GetRenderStats();

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "drawCalls", JS_NewInt32(c, stats.drawCalls));
            JS_SetPropertyStr(c, obj, "drawCallsRegular", JS_NewInt32(c, stats.drawCallsRegular));
            JS_SetPropertyStr(c, obj, "drawCallsSDF", JS_NewInt32(c, stats.drawCallsSDF));
            JS_SetPropertyStr(c, obj, "drawCallsGradient", JS_NewInt32(c, stats.drawCallsGradient));
            JS_SetPropertyStr(c, obj, "drawCallsTextured", JS_NewInt32(c, stats.drawCallsTextured));
            JS_SetPropertyStr(c, obj, "totalVertices", JS_NewInt32(c, stats.totalVertices));
            JS_SetPropertyStr(c, obj, "totalIndices", JS_NewInt32(c, stats.totalIndices));
            JS_SetPropertyStr(c, obj, "verticesRegular", JS_NewInt32(c, stats.verticesRegular));
            JS_SetPropertyStr(c, obj, "verticesSDF", JS_NewInt32(c, stats.verticesSDF));
            JS_SetPropertyStr(c, obj, "verticesGradient", JS_NewInt32(c, stats.verticesGradient));
            JS_SetPropertyStr(c, obj, "verticesTextured", JS_NewInt32(c, stats.verticesTextured));
            JS_SetPropertyStr(c, obj, "primitiveCount", JS_NewInt32(c, stats.primitiveCount));
            JS_SetPropertyStr(c, obj, "clipOperations", JS_NewInt32(c, stats.clipOperations));
            JS_SetPropertyStr(c, obj, "maxClipDepth", JS_NewInt32(c, stats.maxClipDepth));
            JS_SetPropertyStr(c, obj, "layoutTimeUs", JS_NewFloat64(c, stats.layoutTimeUs));
            JS_SetPropertyStr(c, obj, "renderTimeUs", JS_NewFloat64(c, stats.renderTimeUs));
            JS_SetPropertyStr(c, obj, "fps", JS_NewFloat64(c, stats.fps));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "getFrameTiming", runtime.NewFunction("getFrameTiming",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "layoutUs", JS_NewFloat64(c, static_cast<double>(app->GetLastLayoutTimeUs())));
            JS_SetPropertyStr(c, obj, "renderUs", JS_NewFloat64(c, static_cast<double>(app->GetLastRenderTimeUs())));
            JS_SetPropertyStr(c, obj, "walkUs", JS_NewFloat64(c, static_cast<double>(app->GetLastWalkTimeUs())));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "getActivityCounters", runtime.NewFunction("getActivityCounters",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JSRuntime* rt = app->GetJSRuntime();
            JS_SetPropertyStr(c, obj, "timerFires", JS_NewFloat64(c, rt ? static_cast<double>(rt->GetTimerFireCount()) : 0.0));
            JS_SetPropertyStr(c, obj, "frameCallbackFires", JS_NewFloat64(c, rt ? static_cast<double>(rt->GetFrameCallbackFireCount()) : 0.0));
            JS_SetPropertyStr(c, obj, "framesRendered", JS_NewFloat64(c, static_cast<double>(app->GetFramesRendered())));
            JS_SetPropertyStr(c, obj, "agentRequestUpdates", JS_NewFloat64(c, static_cast<double>(app->GetAgentRequestUpdates())));
            JS_SetPropertyStr(c, obj, "layoutPasses", JS_NewFloat64(c, static_cast<double>(app->GetLayoutPasses())));
            JS_SetPropertyStr(c, obj, "layoutRectsVisited", JS_NewFloat64(c, static_cast<double>(Element::LayoutRectsVisited())));
            JS_SetPropertyStr(c, obj, "layoutNodesRounded", JS_NewFloat64(c, static_cast<double>(YGMagerieRoundedNodeCount())));
            JS_SetPropertyStr(c, obj, "staleFramesFound", JS_NewFloat64(c, static_cast<double>(app->GetStaleFramesFound())));
            JS_SetPropertyStr(c, obj, "staleChecksRun", JS_NewFloat64(c, static_cast<double>(app->GetStaleChecksRun())));
            const RetainStats& rs = Element::s_retainStats;
            JS_SetPropertyStr(c, obj, "retainSnapshotDraws", JS_NewFloat64(c, static_cast<double>(rs.snapshotDraws)));
            JS_SetPropertyStr(c, obj, "retainFullDraws", JS_NewFloat64(c, static_cast<double>(rs.fullDraws)));
            JS_SetPropertyStr(c, obj, "retainCaptures", JS_NewFloat64(c, static_cast<double>(rs.captures)));
            JS_SetPropertyStr(c, obj, "retainBytes", JS_NewFloat64(c, static_cast<double>(app->GetRenderer().GetRetainedLayerBytes())));
            JS_SetPropertyStr(c, obj, "retainChecksRun", JS_NewFloat64(c, static_cast<double>(app->GetRetainChecksRun())));
            JS_SetPropertyStr(c, obj, "retainMismatches", JS_NewFloat64(c, static_cast<double>(app->GetRetainMismatches())));
            JS_SetPropertyStr(c, obj, "retainMarks", JS_NewFloat64(c, static_cast<double>(rs.marks)));
            ::JSValue timers = JS_NewArray(c);
            if (rt) {
                uint32_t i = 0;
                for (const auto& t : rt->GetPendingTimerInfo()) {
                    ::JSValue o = JS_NewObject(c);
                    JS_SetPropertyStr(c, o, "id", JS_NewUint32(c, t.id));
                    JS_SetPropertyStr(c, o, "interval", JS_NewBool(c, t.isInterval));
                    JS_SetPropertyStr(c, o, "delayMs", JS_NewFloat64(c, t.intervalMs));
                    JS_SetPropertyStr(c, o, "dueInMs", JS_NewFloat64(c, t.dueInMs));
                    JS_SetPropertyStr(c, o, "name", JS_NewString(c, t.name.c_str()));
                    JS_SetPropertyUint32(c, timers, i++, o);
                }
            }
            JS_SetPropertyStr(c, obj, "pendingTimers", timers);
            // The async lanes and the pipelines (#961): what a wait that gives
            // up reports as its counters' movement over the wait.
            ::JSValue lanes = JS_NewObject(c);
            auto putLane = [&](const char* name, TaskQueue* q) {
                if (!q) return;
                const TaskQueue::Counters k = q->GetCounters();
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "submitted", JS_NewFloat64(c, static_cast<double>(k.submitted)));
                JS_SetPropertyStr(c, o, "ran", JS_NewFloat64(c, static_cast<double>(k.ran)));
                JS_SetPropertyStr(c, o, "completed", JS_NewFloat64(c, static_cast<double>(k.completed)));
                JS_SetPropertyStr(c, o, "queued", JS_NewFloat64(c, static_cast<double>(k.queued)));
                JS_SetPropertyStr(c, o, "running", JS_NewFloat64(c, static_cast<double>(k.running)));
                JS_SetPropertyStr(c, o, "awaitingMain", JS_NewFloat64(c, static_cast<double>(k.awaitingMain)));
                JS_SetPropertyStr(c, o, "oldestRunningLabel", k.oldestRunningLabel ? JS_NewString(c, k.oldestRunningLabel) : JS_NULL);
                JS_SetPropertyStr(c, o, "oldestRunningMs", JS_NewFloat64(c, k.oldestRunningMs));
                JS_SetPropertyStr(c, lanes, name, o);
            };
            putLane("task", &app->GetTaskQueue());
            putLane("eval", app->GetEvalLane());
            putLane("history", app->GetHistoryLane());
            JS_SetPropertyStr(c, obj, "lanes", lanes);
            const Pipeline::GlobalCounters p = Pipeline::GetGlobalCounters();
            ::JSValue pipe = JS_NewObject(c);
            JS_SetPropertyStr(c, pipe, "epochsStarted", JS_NewFloat64(c, static_cast<double>(p.epochsStarted)));
            JS_SetPropertyStr(c, pipe, "slicesRun", JS_NewFloat64(c, static_cast<double>(p.slicesRun)));
            JS_SetPropertyStr(c, pipe, "asyncParked", JS_NewFloat64(c, static_cast<double>(p.asyncParked)));
            JS_SetPropertyStr(c, pipe, "asyncSettled", JS_NewFloat64(c, static_cast<double>(p.asyncSettled)));
            JS_SetPropertyStr(c, pipe, "asyncSuperseded", JS_NewFloat64(c, static_cast<double>(p.asyncSuperseded)));
            JS_SetPropertyStr(c, pipe, "asyncHeld", JS_NewFloat64(c, static_cast<double>(p.asyncHeld)));
            JS_SetPropertyStr(c, pipe, "releaseHops", JS_NewFloat64(c, static_cast<double>(p.releaseHops)));
            JS_SetPropertyStr(c, obj, "pipeline", pipe);
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_pipelineParkDelayForTests", runtime.NewFunction("_pipelineParkDelayForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t ms = 0;
            if (argc > 0) JS_ToInt32(c, &ms, argv[0]);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(Pipeline::SetParkDelayForTests(ms))));
        }));

    SetTestOnlyProperty(magerie, "setStaleFrameCheck", runtime.NewFunction("setStaleFrameCheck",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_FALSE);
            app->SetStaleFrameCheck(argc > 0 && JS_ToBool(c, argv[0]));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "setExactRenderingForTests", runtime.NewFunction("setExactRenderingForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_FALSE);
            app->SetExactRenderingForTests(argc > 0 && JS_ToBool(c, argv[0]));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "_frameSampleCountForTests", runtime.NewFunction("_frameSampleCountForTests",
        [](JSContext* c, int, ::JSValue*) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewInt32(c, app->GetRenderer().FrameSampleCount()));
        }));

    SetTestOnlyProperty(magerie, "checkStaleFrame", runtime.NewFunction("checkStaleFrame",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            bool wantBox = false;
            if (argc > 0 && JS_IsObject(argv[0])) {
                ::JSValue v = JS_GetPropertyStr(c, argv[0], "boxPixels");
                wantBox = JS_ToBool(c, v) > 0;
                JS_FreeValue(c, v);
            }
            const App::StaleFrameResult r = app->CheckStaleFrame(wantBox);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "enabled", JS_NewBool(c, r.enabled));
            JS_SetPropertyStr(c, obj, "baseline", JS_NewBool(c, r.baseline));
            JS_SetPropertyStr(c, obj, "pending", JS_NewBool(c, r.pending));
            JS_SetPropertyStr(c, obj, "stale", JS_NewBool(c, r.stale));
            JS_SetPropertyStr(c, obj, "diffPixels", JS_NewInt32(c, r.diffPixels));
            JS_SetPropertyStr(c, obj, "maxDelta", JS_NewInt32(c, r.maxDelta));
            ::JSValue box = JS_NewObject(c);
            JS_SetPropertyStr(c, box, "minX", JS_NewInt32(c, r.minX));
            JS_SetPropertyStr(c, box, "minY", JS_NewInt32(c, r.minY));
            JS_SetPropertyStr(c, box, "maxX", JS_NewInt32(c, r.maxX));
            JS_SetPropertyStr(c, box, "maxY", JS_NewInt32(c, r.maxY));
            JS_SetPropertyStr(c, obj, "box", box);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, r.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, r.height));
            ::JSValue resident = JS_NewObject(c);
            JS_SetPropertyStr(c, resident, "checked", JS_NewBool(c, r.residentChecked));
            JS_SetPropertyStr(c, resident, "changedPixels", JS_NewInt32(c, r.residentPixels));
            JS_SetPropertyStr(c, resident, "maxDelta", JS_NewInt32(c, r.residentMaxDelta));
            ::JSValue rbox = JS_NewObject(c);
            JS_SetPropertyStr(c, rbox, "minX", JS_NewInt32(c, r.residentMinX));
            JS_SetPropertyStr(c, rbox, "minY", JS_NewInt32(c, r.residentMinY));
            JS_SetPropertyStr(c, rbox, "maxX", JS_NewInt32(c, r.residentMaxX));
            JS_SetPropertyStr(c, rbox, "maxY", JS_NewInt32(c, r.residentMaxY));
            JS_SetPropertyStr(c, resident, "box", rbox);
            JS_SetPropertyStr(c, obj, "resident", resident);
            if (!r.boxShown.empty()) {
                ::JSValue px = JS_NewObject(c);
                JS_SetPropertyStr(c, px, "x", JS_NewInt32(c, r.boxPixelsX));
                JS_SetPropertyStr(c, px, "y", JS_NewInt32(c, r.boxPixelsY));
                JS_SetPropertyStr(c, px, "width", JS_NewInt32(c, r.boxPixelsW));
                JS_SetPropertyStr(c, px, "height", JS_NewInt32(c, r.boxPixelsH));
                JS_SetPropertyStr(c, px, "shown", JS_NewUint8ArrayCopy(c, r.boxShown.data(), r.boxShown.size()));
                JS_SetPropertyStr(c, px, "redraw", JS_NewUint8ArrayCopy(c, r.boxRedraw.data(), r.boxRedraw.size()));
                JS_SetPropertyStr(c, obj, "boxPixels", px);
            }
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_plantResidentChangeForTests", runtime.NewFunction("_plantResidentChangeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) return JSValue(c, JS_FALSE);
            int32_t x = -1, y = -1;
            JS_ToInt32(c, &x, argv[0]);
            JS_ToInt32(c, &y, argv[1]);
            return JSValue(c, JS_NewBool(c, app->PlantResidentChangeForTests(x, y)));
        }));

    SetTestOnlyProperty(magerie, "_clearTextureUnmarkedForTests", runtime.NewFunction("_clearTextureUnmarkedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 5 || !app->GetTextureRegistry()) return JSValue(c, JS_FALSE);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JSValue(c, JS_FALSE);
            void* texture = app->GetTextureRegistry()->GetTexture(id);
            JS_FreeCString(c, id);
            if (!texture) return JSValue(c, JS_FALSE);
            double rgba[4] = {};
            for (int i = 0; i < 4; ++i) JS_ToFloat64(c, &rgba[i], argv[1 + i]);
            app->GetRenderer().ClearTexture(texture, static_cast<float>(rgba[0]), static_cast<float>(rgba[1]),
                                            static_cast<float>(rgba[2]), static_cast<float>(rgba[3]));
            return JSValue(c, JS_TRUE);
        }));

    // magerie.snapshotElementTree: ElementSnapshotBindings.cpp.
    RegisterElementSnapshotAPI(runtime, magerie);

    // The keyboard's hooks: KeyInjectionBindings.cpp.
    RegisterKeyInjectionAPIs(runtime, magerie);

    // The clipboard: ClipboardBindings.cpp.
    RegisterClipboardAPIs(runtime, magerie);

    // Text Selection API (for selectable Text elements)

    SetTestOnlyProperty(magerie, "getSelectedTextByTestId", runtime.NewFunction("getSelectedTextByTestId",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) return JSValue(c, JS_NewString(c, ""));

            std::string id(testId);
            JS_FreeCString(c, testId);

            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            if (!state) return JSValue(c, JS_NewString(c, ""));

            auto it = state->elementsByTestId.find(id);
            if (it == state->elementsByTestId.end()) return JSValue(c, JS_NewString(c, ""));

            auto textElem = std::dynamic_pointer_cast<TextElement>(it->second);
            if (!textElem) return JSValue(c, JS_NewString(c, ""));

            std::string selected = textElem->GetSelectedText();
            return JSValue(c, JS_NewString(c, selected.c_str()));
        }));
}

} // namespace internal
} // namespace magerie
