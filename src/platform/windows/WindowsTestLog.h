#pragma once

#include <string>

namespace magerie {

// Test mode's log: CRT and iostream channels into one unbuffered file, one
// write position (#663); MAGERIE_TEST_LOG names it for tests reading it back.
// Unhandled exception: __MAGERIE_CRASH__ block with a symbolized stack, then
// exit (#308); with MAGERIE_CRASH_DUMP_DIR set, a full-memory minidump of the
// process in that folder first (#1163). MAGERIE_CRASH_AT_START_FOR_TESTS=1
// crashes right after the tracer is installed (scripts/check-crash-dump.ps1).
// path: UTF-8; empty = magerie_test_output.txt beside the exe.
void OpenTestLog(const std::string& path);
// Flush; restore iostreams if the fallback swapped them.
void CloseTestLog();

// The session log (#1079): a launch outside --test whose stderr nobody
// redirected writes it to <SessionRoot>\logs\<pid>.log, the same capture and
// crash trace as the test log, after pruning earlier runs (runtime/
// SessionLog.h). MAGERIE_SESSION_LOG names it (the agent instance's logPath).
// Returns the path, or "" when it could not open (the streams stay as they
// were). MAGERIE_SESSION_LOG_PROBE_FOR_TESTS=1 writes one line through each
// channel, for the golden path's check; off by default.
std::string OpenSessionLog();

} // namespace magerie
