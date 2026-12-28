#include "runtime/AppDataDir.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "fs/FileSystem.h"

#include <cstdlib>

namespace magerie {
namespace AppData {

bool IsDevFor(bool devBuild, const std::string& bundleId) {
    if (!devBuild) return false;
    return bundleId != "com.magerie.app";
}

bool IsDev(IFileSystem& fs) {
    return IsDevFor(IsDevBuild(), fs.BundleIdentifier());
}

namespace {

// A background export's child keeps all its state in its job's folder
// (TestConfig::ExportWorker): none of the person's.
std::string WorkerRoot(IFileSystem& fs) {
    return g_testConfig.ExportWorker() ? fs.Join({g_testConfig.exportJob, "data"}) : std::string{};
}

} // namespace

std::string Dir(IFileSystem& fs) {
    if (const std::string root = WorkerRoot(fs); !root.empty()) return root;
    const std::string home = fs.HomeDir();
    if (home.empty()) return std::string{};
    return fs.Join({home, IsDev(fs) ? ".magerie-dev" : ".magerie"});
}

std::string ScriptDirFor(IFileSystem& fs, bool testMode) {
    return testMode ? fs.Join({TestTempDir::ForProcess(), "app-data"}) : Dir(fs);
}

std::string ScriptDir(IFileSystem& fs) {
    return ScriptDirFor(fs, g_testConfig.testMode);
}

std::vector<std::string> PersonDirs(IFileSystem& fs) {
    const std::string home = fs.HomeDir();
    if (home.empty()) return {};
    return {fs.Join({home, ".magerie"}), fs.Join({home, ".magerie-dev"})};
}

std::string AgentDirFor(IFileSystem& fs, bool testMode) {
    if (testMode) return fs.Join({TestTempDir::ForProcess(), "agent"});
    if (const std::string root = WorkerRoot(fs); !root.empty()) return fs.Join({root, "agent"});
    // The one the CLI side reads too (magerie-route, the launchers, the auth
    // helpers): an app a test shell starts publishes where that shell looks.
    // Never read back by a --test process, which set it for its children: its
    // own rule for a real launch (_agentDirForTests(false)) stays ~/.magerie.
    if (!g_testConfig.testMode) {
        if (const char* dir = std::getenv("MAGERIE_AGENT_DIR"); dir && *dir) return dir;
    }
    const std::string home = fs.HomeDir();
    if (home.empty()) return std::string{};
    return fs.Join({home, ".magerie"});
}

std::string AgentDir(IFileSystem& fs) {
    return AgentDirFor(fs, g_testConfig.testMode);
}

std::string OldSessionRoot(IFileSystem& fs) {
    return fs.Join({fs.TempDir(), IsDev(fs) ? "magerie-session-dev" : "magerie-session"});
}

std::string DataDirFor(IFileSystem& fs, const std::string& name, bool testMode) {
    if (testMode) return fs.Join({TestTempDir::ForProcess(), name});
    const std::string dir = Dir(fs);
    return dir.empty() ? std::string{} : fs.Join({dir, name});
}

std::string SessionRootFor(IFileSystem& fs, bool testMode) {
    const std::string root = DataDirFor(fs, "session", testMode);
    return root.empty() ? OldSessionRoot(fs) : root;
}

std::string SessionRoot(IFileSystem& fs) {
    // An agent's window (--agent-window): <Dir>/agent-sessions/<name>, so it
    // never offers the person's dead boards, and its own come back only to
    // the next agent window of the same name.
    if (g_testConfig.AgentWindow()) {
        const std::string dir = Dir(fs);
        const std::string& name = g_testConfig.instanceName;
        if (!dir.empty()) return fs.Join({dir, "agent-sessions", name.empty() ? std::string("unnamed") : name});
    }
    return SessionRootFor(fs, g_testConfig.testMode);
}

std::string UserLibraryDirFor(IFileSystem& fs, bool testMode) {
    return DataDirFor(fs, "user-library", testMode);
}

std::string UserLibraryDir(IFileSystem& fs) {
    return UserLibraryDirFor(fs, g_testConfig.testMode);
}

std::string ExtensionsDir(IFileSystem& fs) {
    return DataDirFor(fs, "extensions", g_testConfig.testMode);
}

std::string WorkingRoot(IFileSystem& fs) {
    return DataDirFor(fs, "working", g_testConfig.testMode);
}

} // namespace AppData
} // namespace magerie
