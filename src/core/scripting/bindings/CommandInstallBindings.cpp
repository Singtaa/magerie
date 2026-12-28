// magerie.commandLine (Mac): the `magerie` command on PATH, which a Connect
// links when none is there (os/CommandInstall.h). PATH checks and edits run
// on workers and hand their outcomes to callbacks on the main thread.
// Install and Remove wait on the per-user lock. The link's source is the
// bundle's own Resources/bin/magerie and its folders are fixed.

#include "scripting/bindings/CommandInstallBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/HeldCallback.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "async/MainThreadQueue.h"
#include "os/CommandInstall.h"
#include "fs/FileSystem.h"

#include <functional>
#include <optional>
#include <string>
#include <thread>
#include <variant>

namespace magerie {
namespace {

// _rootsForTests: scratch folders in place of HOME and the login PATH.
// Main thread; copied into each job.
std::optional<os::CommandRoots>& TestRoots() {
    static std::optional<os::CommandRoots> roots;
    return roots;
}

// The folder of Magerie's record and its lock, from HOME alone: every build
// and data folder (~/.magerie, ~/.magerie-dev) of the person's shares it.
std::string RecordDir(const std::string& home) {
    return home + "/Library/Application Support/Magerie";
}

// Magerie's record of the links it made, under `home`, replaced whole by a
// temp file and one rename (os/CommandInstall.h: only under the lock).
os::CommandRecordStore RecordStore(const std::string& home) {
    const std::string dir = RecordDir(home);
    const std::string path = dir + "/command-links";
    os::CommandRecordStore store;
    store.read = [path](std::optional<std::string>& text) {
        auto read = GetFileSystem().ReadFile(path);
        if (auto* got = std::get_if<std::string>(&read)) {
            text = std::move(*got);
            return true;
        }
        // No record: nothing is Magerie's yet. Any other failure is not
        // an empty record (os/CommandInstall.h).
        text.reset();
        return std::get<FSError>(read).code == FSErrorCode::NotFound;
    };
    store.where = path;
    store.write = [dir, path](const std::string& next) {
        IFileSystem& fs = GetFileSystem();
        if (!fs.Exists(dir)) fs.Mkdir(dir);
        return !std::holds_alternative<FSError>(fs.UpdateFileAtomic(path, next));
    };
    return store;
}

// Under --test with no roots set: the process's own scratch profile, the
// one MCPBindings' agents use, with ~/.local/bin on its PATH. A test's
// Connect links the command too, and it must never reach the person's
// ~/.local/bin (the agents' configs' lesson).
os::CommandRoots RootsWithoutRecord() {
    if (TestRoots()) return *TestRoots();
    if (!g_testConfig.testMode) return os::DefaultCommandRoots();
    IFileSystem& fs = GetFileSystem();
    const std::string profile = fs.Join({TestTempDir::ForProcess(), "agent-profile"});
    os::CommandRoots roots;
    roots.home = profile;
    roots.loginPath = fs.Join({profile, ".local", "bin"}) + ":/usr/bin:/bin";
    return roots;
}

os::CommandRoots RootsNow() {
    os::CommandRoots roots = RootsWithoutRecord();
    roots.record = RecordStore(roots.home);
    roots.lockPath = RecordDir(roots.home) + "/command-links.lock";
    return roots;
}

std::string SourcePath() {
    const std::string res = GetFileSystem().BundleResourceDir();
    return res.empty() ? std::string() : res + "/bin/magerie";
}

// `cb` is borrowed: the job holds its own reference.
void Submit(JSContext* c, ::JSValue cb, std::function<os::CommandOutcome()> work) {
    auto held = HoldJSCallback(c, JS_DupValue(c, cb), "commandLine callback");
    std::thread([held, work = std::move(work)] {
        os::CommandOutcome r = work();
        MainThreadQueue::Post([held, r = std::move(r)] {
            JSContext* c = held->Context();
            if (!c) return;   // the runtime went in a reload (#828)
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, r.ok));
            JS_SetPropertyStr(c, obj, "notOnPath", JS_NewBool(c, r.notOnPath));
            auto text = [&](const char* key, const std::string& value) {
                if (!value.empty()) JS_SetPropertyStr(c, obj, key, JS_NewString(c, value.c_str()));
            };
            text("path", r.path);
            text("blocker", r.blocker);
            text("shadow", r.shadow);
            text("found", r.found);
            text("error", r.error);
            ::JSValue removed = JS_NewArray(c);
            for (uint32_t i = 0; i < r.removed.size(); i++) {
                JS_SetPropertyUint32(c, removed, i, JS_NewString(c, r.removed[i].c_str()));
            }
            JS_SetPropertyStr(c, obj, "removed", removed);
            ::JSValue result = held->Call(1, &obj);
            JS_FreeValue(c, result);
            JS_FreeValue(c, obj);
            held->Release();
        });
    }).detach();
}

std::string StringProp(JSContext* c, ::JSValue obj, const char* key) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    std::string s;
    if (JS_IsString(v)) {
        const char* p = JS_ToCString(c, v);
        if (p) s = p;
        JS_FreeCString(c, p);
    }
    JS_FreeValue(c, v);
    return s;
}

} // namespace

void CommandInstallBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    if (!os::CommandInstallSupported()) return;
    auto ns = runtime.NewObject();

    ns.SetProperty("install", runtime.NewFunction("install",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            const std::string source = SourcePath();
            const os::CommandRoots roots = RootsNow();
            Submit(c, argv[0], [source, roots] { return os::InstallCommand(source, roots); });
            return JSValue(c, JS_TRUE);
        }));

    ns.SetProperty("installedAt", runtime.NewFunction("installedAt",
        [](JSContext* c, int, ::JSValue*) {
            const std::string path = os::InstalledCommand(RootsNow());
            return JSValue(c, JS_NewString(c, path.c_str()));
        }));

    ns.SetProperty("checkPath", runtime.NewFunction("checkPath",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            const os::CommandRoots roots = RootsNow();
            Submit(c, argv[0], [roots] { return os::CheckCommandPath(roots); });
            return JSValue(c, JS_TRUE);
        }));

    ns.SetProperty("remove", runtime.NewFunction("remove",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            const os::CommandRoots roots = RootsNow();
            Submit(c, argv[0], [roots] { return os::RemoveCommand(roots); });
            return JSValue(c, JS_TRUE);
        }));

    // Test-only: Magerie's record says it made the link at `link` (under
    // the test roots), as Install would write it.
    SetTestOnlyProperty(ns, "_recordForTests", runtime.NewFunction("_recordForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !TestRoots()) return JSValue(c, JS_FALSE);
            const char* link = JS_ToCString(c, argv[0]);
            const bool ok = link && os::RecordLinkForTests(RootsNow(), link);
            if (link) JS_FreeCString(c, link);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    // Test-only: { home, loginPath, raceTarget?, raceRollback?, raceAside?,
    // handshake? } in place of the real ones (the race fields:
    // os/CommandInstall.h); null puts them back.
    SetTestOnlyProperty(ns, "_rootsForTests", runtime.NewFunction("_rootsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0])) {
                TestRoots().reset();
                return JSValue(c, JS_TRUE);
            }
            os::CommandRoots roots;
            roots.home = StringProp(c, argv[0], "home");
            roots.loginPath = StringProp(c, argv[0], "loginPath");
            roots.raceTargetForTests = StringProp(c, argv[0], "raceTarget");
            roots.raceAsideForTests = StringProp(c, argv[0], "raceAside");
            ::JSValue rollback = JS_GetPropertyStr(c, argv[0], "raceRollback");
            roots.raceRollbackForTests = JS_ToBool(c, rollback) == 1;
            JS_FreeValue(c, rollback);
            roots.handshakeForTests = StringProp(c, argv[0], "handshake");
            if (roots.home.empty()) return JSValue(c, JS_FALSE);
            TestRoots() = roots;
            return JSValue(c, JS_TRUE);
        }));

    magerieNS.SetProperty("commandLine", std::move(ns));
}

} // namespace magerie
