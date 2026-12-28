#include "async/MainThreadQueue.h"
#include "runtime/MainLoop.h"

#include <mutex>
#include <vector>

namespace magerie {
namespace MainThreadQueue {

namespace {
std::mutex g_mutex;
std::vector<std::function<void()>> g_queue;
}

void Post(std::function<void()> fn) {
    if (!fn) return;
    // The stall detector watches this queue (one probe for the process).
    static const int s_probe = mainloop::RegisterPendingProbe("MainThreadQueue", [] {
        std::lock_guard<std::mutex> lock(g_mutex);
        return !g_queue.empty();
    });
    (void)s_probe;
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        g_queue.push_back(std::move(fn));
    }
    // Enqueue, THEN wake: a drain that consumed the previous wake still sees it.
    mainloop::Wake();
}

bool Drain() {
    std::vector<std::function<void()>> drained;
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        if (g_queue.empty()) return false;
        drained.swap(g_queue);
    }
    // Execute outside the lock so a callback re-posting another lambda
    // doesn't deadlock.
    for (auto& fn : drained) {
        fn();
    }
    return true;
}

} // namespace MainThreadQueue
} // namespace magerie
