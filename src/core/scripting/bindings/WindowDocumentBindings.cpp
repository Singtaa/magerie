// magerie.window's document commands: a new window, a file in a window of
// its own, a new window adopting a baked board, and the headless app's and
// an agent window's own (isHeadless, isAgentWindow, quitApp). ElementBindings::Register calls it while it
// builds magerie.window; the chrome (minimize, live pointer) stays there.

#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include "runtime/TestConfig.h"
#include <algorithm>
#include <mutex>
#include <string>
#include <vector>

namespace magerie {

namespace {

// Boards baked for a new window to adopt (openNewAdopting), across the
// process's windows: each window has its own runtime.
class PendingAdoptQueue {
public:
    void Push(const std::string& path) {
        std::lock_guard<std::mutex> lock(_mutex);
        _paths.push_back(path);
    }
    void Remove(const std::string& path) {
        std::lock_guard<std::mutex> lock(_mutex);
        _paths.erase(std::remove(_paths.begin(), _paths.end(), path), _paths.end());
    }
    std::string Take() {
        std::lock_guard<std::mutex> lock(_mutex);
        if (_paths.empty()) return "";
        std::string path = std::move(_paths.front());
        _paths.erase(_paths.begin());
        return path;
    }

private:
    std::mutex _mutex;
    std::vector<std::string> _paths;
};

PendingAdoptQueue& PendingAdopts() {
    static PendingAdoptQueue queue;
    return queue;
}

} // namespace

std::string ElementBindings::TakePendingAdopt() {
    return PendingAdopts().Take();
}

void ElementBindings::QueuePendingAdopt(const std::string& path) {
    if (!path.empty()) PendingAdopts().Push(path);
}

namespace internal {

void RegisterWindowDocumentAPIs(JSRuntime& runtime, JSValue& windowNS) {
    // isHeadless(): this process is the app with no window
    // (docs/design/headless.md, TestConfig::HeadlessApp).
    windowNS.SetProperty("isHeadless", runtime.NewFunction("isHeadless",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewBool(c, g_testConfig.HeadlessApp()));
        }));
    // isAgentWindow(): a window an agent session started for the person to
    // work in (--agent-window, TestConfig::AgentWindow).
    windowNS.SetProperty("isAgentWindow", runtime.NewFunction("isAgentWindow",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewBool(c, g_testConfig.AgentWindow()));
        }));
    // exportJob(): the job folder when this app is a background export's
    // child (--export-job, record/BackgroundTakeExport.h), else "".
    windowNS.SetProperty("exportJob", runtime.NewFunction("exportJob",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewString(c, g_testConfig.ExportWorker() ? g_testConfig.exportJob.c_str() : ""));
        }));
    // quitApp(): a headless instance shuts down cleanly a moment later
    // (the reply in hand reaches its client first), and so does an agent's
    // window, with no save prompt (the caller saved or discarded first).
    // False anywhere else: a windowed app is the person's to quit.
    windowNS.SetProperty("quitApp", runtime.NewFunction("quitApp",
        [](JSContext* c, int, ::JSValue*) {
            App* app = ElementBindings::GetApp(c);
            const bool own = g_testConfig.HeadlessApp() || g_testConfig.AgentWindow();
            const bool quitting = app && own && app->PerformDocumentCommand("quit", "");
            return JSValue(c, JS_NewBool(c, quitting));
        }));
    windowNS.SetProperty("openNew", runtime.NewFunction("openNew",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            bool opened = app && !g_testConfig.testMode && app->PerformDocumentCommand("newWindow", "");
            return JSValue(c, JS_NewBool(c, opened));
        }));
    // openFile(path): the file in a window of its own (a .mgr opens as
    // a replay), as a double-click in Finder does. False in tests and
    // where the platform has no such open.
    windowNS.SetProperty("openFile", runtime.NewFunction("openFile",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            std::string path;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) {
                    path = s;
                    JS_FreeCString(c, s);
                }
            }
            bool opened = app && !path.empty() && !g_testConfig.testMode && app->PerformDocumentCommand("openWindow", path);
            return JSValue(c, JS_NewBool(c, opened));
        }));
    // openNewAdopting(archivePath): a new window whose board is the baked
    // archive, untitled and unsaved (a replay's Continue from here). The
    // new window takes it at boot with takePendingAdopt. False in tests
    // and where the platform opens no new window; nothing stays queued.
    windowNS.SetProperty("openNewAdopting", runtime.NewFunction("openNewAdopting",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            std::string path;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) {
                    path = s;
                    JS_FreeCString(c, s);
                }
            }
            if (!app || path.empty() || g_testConfig.testMode) return JSValue(c, JS_FALSE);
            PendingAdopts().Push(path);
            const bool opened = app->PerformDocumentCommand("newWindow", "");
            if (!opened) PendingAdopts().Remove(path);
            return JSValue(c, JS_NewBool(c, opened));
        }));
    // takePendingAdopt() -> string | null: the archive an openNewAdopting
    // queued for the next new window, once.
    windowNS.SetProperty("takePendingAdopt", runtime.NewFunction("takePendingAdopt",
        [](JSContext* c, int, ::JSValue*) {
            std::string path = PendingAdopts().Take();
            return path.empty() ? JSValue(c, JS_NULL) : JSValue(c, JS_NewStringLen(c, path.data(), path.size()));
        }));
}

} // namespace internal
} // namespace magerie
