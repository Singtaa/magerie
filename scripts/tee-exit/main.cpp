// The stderr tee at exit (#1374), for check-tee-exit.mjs: the tee's reader is
// detached and wakes at the pipe's end, which exit's OnExit closes. A static
// here is constructed before the tee's and destroyed after them, and waits,
// so the process outlives the tee's statics as the app does (its own
// destructors, a child holding fd 2). A reader that met a destroyed lock
// there aborted: "mutex lock failed: Invalid argument", exit 134.

#include "os/StderrTee.h"

#include <chrono>
#include <cstdio>
#include <thread>

namespace {

struct Linger {
    ~Linger() { std::this_thread::sleep_for(std::chrono::milliseconds(50)); }
};
Linger g_linger;

void Sink(const char*, size_t) {}

} // namespace

int main() {
    if (!magerie::os::StartStderrTee(Sink)) return 2;
    std::fprintf(stderr, "tee-exit line\n");
    std::fflush(stderr);
    return 0;
}
