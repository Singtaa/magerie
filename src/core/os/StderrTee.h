#pragma once

#include <cstddef>

// This process's stderr, teed at the file descriptor (#926 A13 layer), so
// everything written to fd 2 (native fprintf, the C++ runtime, a library)
// reaches the in-app log (runtime/AgentLog.h) as well as where stderr went
// before. The bodies are in os/posix/StderrTee.cpp and
// os/windows/StderrTee.cpp (no tee there yet: the Windows headless host
// brings one).
//
// A pipe in front of fd 2 can lose what a crash writes last, so a fatal
// signal (abort, a bad access) first drains the pipe into the original
// stderr and puts fd 2 back, then lets the signal go on as before. A signal
// no handler sees (SIGKILL) cannot, so code that ends this process with one
// calls FlushStderrTee first (runtime/CrashKillPoint.cpp).

namespace magerie::os {

// Bytes read from fd 2, on the tee's own thread, in order. Partial lines
// arrive as they are written.
using StderrSink = void (*)(const char* bytes, size_t length);

// Tee fd 2. True when the tee runs (also when it already did); false where
// the platform has none, and fd 2 is left as it was.
bool StartStderrTee(StderrSink sink);

// Everything written to fd 2 before this call has reached the original
// stderr and the sink when it returns: what the tee's thread had read is
// forwarded first (it forwards under a lock this takes), then what is still
// in the pipe. fd 2 stays teed. Not for a signal handler (it locks). Without
// a tee it flushes stderr.
void FlushStderrTee();

// Tests: the tee's thread waits `ms` between a read and its forward, as a
// thread the scheduler is slow to run would (0 ends it).
void DelayStderrTeeReaderForTests(int ms);

// Write straight to where stderr went before the tee (fd 2 itself without
// one), so a line the log already holds is not read back into it. Nothing
// once QuietStdio has run.
void WriteOriginalStderr(const char* bytes, size_t length);

// A headless app's log file holds everything from now on: stop forwarding
// to the inherited stderr and point stdout at the null device, so the
// launcher's start-up log stops growing. The tee keeps feeding the sink.
void QuietStdio();

// Whether QuietStdio has run.
bool StdioQuiet();

} // namespace magerie::os
