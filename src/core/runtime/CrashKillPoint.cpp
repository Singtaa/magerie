#include "runtime/CrashKillPoint.h"

#include "os/StderrTee.h"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <system_error>

#ifdef _WIN32
#include <windows.h>
#else
#include <csignal>
#include <unistd.h>
#endif

namespace magerie {

void CrashKillPointForTests(const char* point) {
    static const std::string at = [] {
        const char* v = std::getenv("MAGERIE_TIMELAPSE_KILL_AT");
        return std::string(v ? v : "");
    }();
    if (at.empty() || at != point) return;
    const char* arm = std::getenv("MAGERIE_TIMELAPSE_KILL_ARM");
    std::error_code ec;
    if (!arm || !std::filesystem::exists(std::filesystem::u8path(arm), ec)) return;
    fprintf(stderr, "[TimelapseSegments] MAGERIE_TIMELAPSE_KILL_AT=%s reached, armed: killing the process\n", point);
    // SIGKILL runs no handler, so the stderr tee's pipe would keep the line
    // (and the golden that waits for it would never see it): forwarded first.
    os::FlushStderrTee();
#ifdef _WIN32
    TerminateProcess(GetCurrentProcess(), 137);
#else
    kill(getpid(), SIGKILL);
#endif
}

} // namespace magerie
