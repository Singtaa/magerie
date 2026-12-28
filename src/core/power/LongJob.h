// LongJob - keep the machine awake while a long job the person started runs.
//
// An export or a Render can take many minutes, and the person walks away;
// idle system sleep then stops the job until someone wakes the machine
// (#941). Each such job takes a Hold for exactly its duration (VideoBindings:
// a composition export until its onDone, a frame export from Create until
// its Finish's onDone or its Cancel). Holds are counted, and while any is
// taken the platform keeps the system out of idle sleep. Never the display:
// display sleep and the screen lock stay the person's.
//
// Threads: a Hold is taken and released on any thread (a job's callback can
// be destroyed on a worker); that only moves an atomic count and wakes the
// main loop. The platform calls happen on the main thread alone, in Tick
// (Windows' SetThreadExecutionState is per thread).
#pragma once

#include <atomic>
#include <cstdint>
#include <memory>

namespace magerie {
namespace longjob {

// What a hold is for, so a caller waiting on the app can name the job still
// running (headless `wait`).
enum class Kind { VideoExport, Proxy, FrameExport, Download };
constexpr int kKindCount = 4;
// "video export", "proxy", "render", "add-on download".
const char* KindName(Kind kind);

// One job's share of the hold, from construction until Release (or
// destruction, whichever comes first).
class Hold {
public:
    explicit Hold(Kind kind);
    ~Hold();
    Hold(const Hold&) = delete;
    Hold& operator=(const Hold&) = delete;
    void Release();   // idempotent

private:
    Kind _kind;
    std::atomic<bool> _released{false};
};

// Shared, so a job's std::function callbacks can carry it.
std::shared_ptr<Hold> Take(Kind kind);

// Main thread: begins the platform hold when a job holds and none is held,
// ends it once no job does. The bindings run it as they take and release a
// hold; App::Update / App::Service run it each pass for a hold released on a
// worker.
void Tick();

struct State {
    bool held = false;   // the platform hold
    int64_t jobs = 0;    // holds taken and not released
    int64_t jobsByKind[kKindCount] = {};   // indexed by Kind
    uint64_t begins = 0;
    uint64_t ends = 0;
};
State GetState();

// One implementation per platform (AppleUserActivity.mm,
// WindowsUserActivity.cpp). Main thread only; Tick pairs them.
void PlatformBegin();
void PlatformEnd();

}  // namespace longjob
}  // namespace magerie
