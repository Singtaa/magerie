// os/StderrTee.h on POSIX: a pipe in front of fd 2, read by a detached
// thread that forwards each read to the original stderr and hands it to the
// sink.

#include "os/StderrTee.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <fcntl.h>
#include <mutex>
#include <poll.h>
#include <thread>
#include <unistd.h>

namespace magerie::os {

namespace {

std::atomic<bool> g_started{false};
std::atomic<int> g_readFd{-1};
std::atomic<int> g_originalFd{-1};   // where stderr went before the tee
std::atomic<int> g_forwardFd{-1};    // g_originalFd, or -1 once quiet
StderrSink g_sink = nullptr;
// Set at exit, under ForwardLock: the sink's own statics go next, so a read
// after that is forwarded to the original stderr only.
std::atomic<bool> g_exiting{false};

// Held from a read of the pipe until its bytes are forwarded, by the tee's
// thread and FlushStderrTee: once Flush holds it, every byte read before was
// forwarded, and the rest is still in the pipe. Never destroyed: the reader
// is detached and can wake at the pipe's end after exit's static destructors
// ran, and a global std::mutex was gone by then (#1374, exit 134).
std::mutex& ForwardLock() {
    static std::mutex* lock = new std::mutex;
    return *lock;
}
std::atomic<int> g_readerDelayMsForTests{0};

void WriteAll(int fd, const char* bytes, size_t length) {
    while (fd >= 0 && length > 0) {
        const ssize_t n = ::write(fd, bytes, length);
        if (n <= 0) return;
        bytes += n;
        length -= static_cast<size_t>(n);
    }
}

// With ForwardLock held: forward what the pipe (non-blocking) holds now.
// False at its end (every write end closed) or on an error.
bool ForwardWaiting(int readFd, bool reader) {
    char buf[4096];
    for (;;) {
        const ssize_t n = ::read(readFd, buf, sizeof buf);
        if (n > 0) {
            if (reader) {
                if (const int ms = g_readerDelayMsForTests.load(); ms > 0) std::this_thread::sleep_for(std::chrono::milliseconds(ms));
            }
            WriteAll(g_forwardFd.load(), buf, static_cast<size_t>(n));
            if (g_sink && !g_exiting.load()) g_sink(buf, static_cast<size_t>(n));
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        return n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK);
    }
}

void ReadLoop(int readFd) {
    for (;;) {
        pollfd p = {readFd, POLLIN, 0};
        if (::poll(&p, 1, -1) < 0) {
            if (errno == EINTR) continue;
            return;
        }
        std::lock_guard<std::mutex> lock(ForwardLock());
        if (!ForwardWaiting(readFd, true)) return;
    }
}

// What is still in the pipe goes to the original stderr, and fd 2 goes back
// to it: whatever the crash writes next lands directly. Async-signal-safe
// calls only, so no lock: a read the tee's thread has not forwarded yet can
// still be lost here (FlushStderrTee, outside a handler, cannot lose it).
void DrainAndRestore() {
    const int original = g_originalFd.load();
    const int readFd = g_readFd.load();
    if (original < 0 || readFd < 0) return;
    ::dup2(original, STDERR_FILENO);
    const int flags = ::fcntl(readFd, F_GETFL);
    if (flags >= 0) ::fcntl(readFd, F_SETFL, flags | O_NONBLOCK);
    char buf[4096];
    for (;;) {
        const ssize_t n = ::read(readFd, buf, sizeof buf);
        if (n <= 0) break;
        WriteAll(original, buf, static_cast<size_t>(n));
    }
}

constexpr int kFatalSignals[] = {SIGABRT, SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGTRAP};
struct sigaction g_previous[sizeof kFatalSignals / sizeof kFatalSignals[0]];

void OnFatalSignal(int sig) {
    DrainAndRestore();
    // The handler that was there before, then the signal again: the crash
    // report and the exit status are what they would have been.
    for (size_t i = 0; i < sizeof kFatalSignals / sizeof kFatalSignals[0]; i++) {
        if (kFatalSignals[i] == sig) ::sigaction(sig, &g_previous[i], nullptr);
    }
    ::raise(sig);
}

void OnExit() {
    // Lines still in the pipe reach the original stderr before the process
    // goes. The reader is detached and never joined: a child that inherited
    // fd 2 can hold the pipe open past this process.
    FlushStderrTee();
    {
        std::lock_guard<std::mutex> lock(ForwardLock());
        g_exiting = true;
    }
    DrainAndRestore();
}

} // namespace

bool StartStderrTee(StderrSink sink) {
    if (g_started.exchange(true)) return true;
    int fds[2];
    if (::pipe(fds) != 0) { g_started = false; return false; }
    const int original = ::dup(STDERR_FILENO);
    if (original < 0) { ::close(fds[0]); ::close(fds[1]); g_started = false; return false; }
    ::fcntl(fds[0], F_SETFD, FD_CLOEXEC);
    // The thread polls, then reads what is there without blocking, under
    // the lock FlushStderrTee takes.
    ::fcntl(fds[0], F_SETFL, ::fcntl(fds[0], F_GETFL) | O_NONBLOCK);
    ::fcntl(original, F_SETFD, FD_CLOEXEC);
    std::fflush(stderr);
    if (::dup2(fds[1], STDERR_FILENO) < 0) {
        ::close(fds[0]); ::close(fds[1]); ::close(original);
        g_started = false;
        return false;
    }
    ::close(fds[1]);
    g_sink = sink;
    g_readFd = fds[0];
    g_originalFd = original;
    g_forwardFd = original;
    std::thread(ReadLoop, fds[0]).detach();
    for (size_t i = 0; i < sizeof kFatalSignals / sizeof kFatalSignals[0]; i++) {
        struct sigaction action = {};
        action.sa_handler = OnFatalSignal;
        sigemptyset(&action.sa_mask);
        action.sa_flags = SA_ONSTACK;
        ::sigaction(kFatalSignals[i], &action, &g_previous[i]);
    }
    std::atexit(OnExit);
    return true;
}

void FlushStderrTee() {
    std::fflush(stderr);
    const int readFd = g_readFd.load();
    if (readFd < 0) return;
    std::lock_guard<std::mutex> lock(ForwardLock());
    ForwardWaiting(readFd, false);
}

void DelayStderrTeeReaderForTests(int ms) {
    g_readerDelayMsForTests = ms > 0 ? ms : 0;
}

void WriteOriginalStderr(const char* bytes, size_t length) {
    if (StdioQuiet()) return;
    const int original = g_originalFd.load();
    WriteAll(original >= 0 ? original : STDERR_FILENO, bytes, length);
}

void QuietStdio() {
    g_forwardFd = -1;
    std::fflush(stdout);
    const int devNull = ::open("/dev/null", O_WRONLY | O_CLOEXEC);
    if (devNull >= 0) {
        ::dup2(devNull, STDOUT_FILENO);
        ::close(devNull);
    }
}

bool StdioQuiet() {
    return g_started.load() && g_forwardFd.load() < 0;
}

} // namespace magerie::os
