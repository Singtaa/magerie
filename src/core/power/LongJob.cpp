#include "power/LongJob.h"

#include "runtime/MainLoop.h"

namespace magerie {
namespace longjob {

namespace {

std::atomic<int64_t> g_jobs{0};
std::atomic<int64_t> g_jobsByKind[kKindCount] = {};

// Main thread only.
bool g_held = false;
uint64_t g_begins = 0;
uint64_t g_ends = 0;

}  // namespace

const char* KindName(Kind kind) {
    switch (kind) {
        case Kind::VideoExport: return "video export";
        case Kind::Proxy: return "proxy";
        case Kind::FrameExport: return "render";
        case Kind::Download: return "add-on download";
    }
    return "job";
}

Hold::Hold(Kind kind) : _kind(kind) {
    g_jobsByKind[static_cast<int>(kind)].fetch_add(1);
    g_jobs.fetch_add(1);
    mainloop::Wake();
}

Hold::~Hold() {
    Release();
}

void Hold::Release() {
    if (_released.exchange(true)) return;
    g_jobs.fetch_sub(1);
    g_jobsByKind[static_cast<int>(_kind)].fetch_sub(1);
    mainloop::Wake();
}

std::shared_ptr<Hold> Take(Kind kind) {
    return std::make_shared<Hold>(kind);
}

void Tick() {
    const bool want = g_jobs.load() > 0;
    if (want == g_held) return;
    if (want) {
        PlatformBegin();
        g_begins++;
    } else {
        PlatformEnd();
        g_ends++;
    }
    g_held = want;
}

State GetState() {
    State s;
    s.held = g_held;
    s.jobs = g_jobs.load();
    for (int i = 0; i < kKindCount; i++) s.jobsByKind[i] = g_jobsByKind[i].load();
    s.begins = g_begins;
    s.ends = g_ends;
    return s;
}

}  // namespace longjob
}  // namespace magerie
