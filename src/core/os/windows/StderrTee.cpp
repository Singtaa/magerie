// os/StderrTee.h on Windows: no tee yet. The Windows headless host (after the
// Mac slices) brings one; until then fd 2 is left as it is (under
// --test, WindowsTestLog points it at the run's log file), and the in-app
// log holds the console, tool calls and dialogs without native stderr.

#include "os/StderrTee.h"

#include <cstdio>

namespace magerie::os {

bool StartStderrTee(StderrSink) {
    return false;
}

void FlushStderrTee() {
    std::fflush(stderr);
}

void DelayStderrTeeReaderForTests(int) {}

void WriteOriginalStderr(const char* bytes, size_t length) {
    std::fwrite(bytes, 1, length, stderr);
    std::fflush(stderr);
}

void QuietStdio() {}

bool StdioQuiet() {
    return false;
}

} // namespace magerie::os
