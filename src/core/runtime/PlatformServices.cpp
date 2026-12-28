#include "runtime/PlatformServices.h"
#include "runtime/RealDataGuard.h"
#include "runtime/TestEnvironment.h"
#include "runtime/TestConfig.h"
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <stdexcept>
#include <type_traits>

namespace magerie {

namespace {

static_assert(std::is_trivially_destructible_v<PlatformServices>,
              "the installed services must outlive every atexit handler");

PlatformServices g_services;
std::atomic<bool> g_installed{false};
thread_local bool t_hiddenForTests = false;

[[noreturn]] void FailLoudly(const char* what) {
    if (g_testConfig.testMode) throw std::logic_error(what);
    std::fprintf(stderr, "[platform] %s\n", what);
    std::fflush(stderr);
    std::abort();
}

} // namespace

void InstallPlatformServices(const PlatformServices& services) {
    if (g_installed.load(std::memory_order_acquire)) FailLoudly("InstallPlatformServices called twice");
    if (!services.fileSystem || !services.updater || !services.dialogs || !services.inference || !services.clipboard || !services.webpage || !services.speech || !services.voiceWindow ||
        !services.createVideoEngine || !services.createTerminalEngine) {
        FailLoudly("InstallPlatformServices: every service must be set (a Null updater or inference runtime is an explicit choice)");
    }
    g_services = services;
    // Under --test every file-system call goes through the guard that notes
    // a path in the person's own data (RealDataGuard.h, #1405).
    if (g_testConfig.testMode) g_services.fileSystem = RealDataGuard::Wrap(services.fileSystem);
    g_installed.store(true, std::memory_order_release);
    // ...and every child it starts reads this run's agent dir, steered by
    // nothing the run was launched with (TestEnvironment.h, #1424). After the
    // install: the agent dir is under TestTempDir, which asks the file system.
    if (g_testConfig.testMode) TestEnvironment::Isolate(*g_services.fileSystem);
}

const PlatformServices& Platform() {
    if (t_hiddenForTests || !g_installed.load(std::memory_order_acquire)) {
        FailLoudly("Platform() before InstallPlatformServices");
    }
    return g_services;
}

bool HasPlatform() {
    return !t_hiddenForTests && g_installed.load(std::memory_order_acquire);
}

void SetPlatformHiddenForTests(bool hidden) {
    t_hiddenForTests = hidden;
}

} // namespace magerie
