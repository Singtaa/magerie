#include "async/TaskQueue.h"
#include "runtime/MainLoop.h"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>

namespace magerie {

struct TaskQueue::Impl {
    // What a worker is running, for GetCounters. label null = idle.
    struct RunningSlot {
        const char* label = nullptr;
        std::chrono::steady_clock::time_point since;
    };

    void WorkerLoop(size_t worker);

    std::vector<std::thread> workers;
    int probe = 0;   // mainloop::RegisterPendingProbe id
    std::queue<std::unique_ptr<TaskBase>> pending;    // guarded by mutex
    std::vector<std::unique_ptr<TaskBase>> completed;  // guarded by mutex
    std::vector<RunningSlot> running;                  // one per worker, guarded by mutex
    uint64_t submitted = 0;                            // guarded by mutex
    uint64_t ran = 0;                                  // guarded by mutex
    std::atomic<uint64_t> completedCount{0};
    std::mutex mutex;
    std::condition_variable cv;
    bool shutdown = false;
};

TaskQueue::TaskQueue(size_t numWorkers) : _impl(std::make_unique<Impl>()) {
    if (numWorkers == 0) {
        auto hw = std::thread::hardware_concurrency();
        numWorkers = std::max(1u, std::min(4u, hw / 2));
    }

    Impl& d = *_impl;
    d.running.resize(numWorkers);
    for (size_t i = 0; i < numWorkers; ++i) {
        d.workers.emplace_back(&Impl::WorkerLoop, &d, i);
    }
    // The main-loop stall detector watches this queue's completions.
    d.probe = mainloop::RegisterPendingProbe("TaskQueue", [this] { return HasCompletions(); });
}

TaskQueue::~TaskQueue() {
    Impl& d = *_impl;
    mainloop::UnregisterPendingProbe(d.probe);   // before anything it reads goes
    {
        std::lock_guard<std::mutex> lock(d.mutex);
        d.shutdown = true;
    }
    d.cv.notify_all();

    for (auto& w : d.workers) {
        if (w.joinable()) w.join();
    }
}

void TaskQueue::Enqueue(std::unique_ptr<TaskBase> task) {
    Impl& d = *_impl;
    {
        std::lock_guard<std::mutex> lock(d.mutex);
        d.pending.push(std::move(task));
        ++d.submitted;
    }
    d.cv.notify_one();
}

void TaskQueue::Impl::WorkerLoop(size_t worker) {
    while (true) {
        std::unique_ptr<TaskBase> task;
        {
            std::unique_lock<std::mutex> lock(mutex);
            cv.wait(lock, [this] { return shutdown || !pending.empty(); });

            if (shutdown && pending.empty()) return;

            task = std::move(pending.front());
            pending.pop();
            running[worker] = { task->label, std::chrono::steady_clock::now() };
        }

        // Run work on worker thread
        if (!task->IsCancelled()) {
            task->Run();
        }

        // Push to completed list, then wake the main loop to run it.
        {
            std::lock_guard<std::mutex> lock(mutex);
            running[worker].label = nullptr;
            ++ran;
            completed.push_back(std::move(task));
        }
        mainloop::Wake();
    }
}

bool TaskQueue::HasCompletions() {
    std::lock_guard<std::mutex> lock(_impl->mutex);
    return !_impl->completed.empty();
}

TaskQueue::Counters TaskQueue::GetCounters() {
    Counters c;
    const auto now = std::chrono::steady_clock::now();
    Impl& d = *_impl;
    std::lock_guard<std::mutex> lock(d.mutex);
    c.submitted = d.submitted;
    c.ran = d.ran;
    c.completed = d.completedCount.load(std::memory_order_relaxed);
    c.queued = d.pending.size();
    c.awaitingMain = d.completed.size();
    for (const auto& slot : d.running) {
        if (!slot.label) continue;
        ++c.running;
        const double ms = std::chrono::duration<double, std::milli>(now - slot.since).count();
        if (!c.oldestRunningLabel || ms > c.oldestRunningMs) {
            c.oldestRunningLabel = slot.label;
            c.oldestRunningMs = ms;
        }
    }
    return c;
}

bool TaskQueue::ProcessCompletions(int64_t budgetUs) {
    Impl& d = *_impl;
    std::vector<std::unique_ptr<TaskBase>> completed;
    {
        std::lock_guard<std::mutex> lock(d.mutex);
        completed.swap(d.completed);
    }
    if (completed.empty()) return false;

    // Per-completion spike log, gated on env MAGERIE_TASK_SPIKE_US (µs
    // threshold). Names the task via its Submit label so a main-thread
    // freeze attributed to "taskQueue" by [UPDATE-SPIKE] can be drilled
    // into without guessing.
    static const int64_t s_spikeUs = []() {
        const char* e = std::getenv("MAGERIE_TASK_SPIKE_US");
        if (!e || !*e) return INT64_C(0);
        int64_t v = std::atoll(e);
        return v > 0 ? v : INT64_C(0);
    }();

    // Put completed[from..] back, IN ORDER, ahead of anything that completed
    // while we were draining (workers append to the back). It is still work
    // that arrived: wake for the next pass rather than wait for a frame that
    // may not come.
    auto deferFrom = [&](size_t from) {
        if (from >= completed.size()) return;
        {
            std::lock_guard<std::mutex> lock(d.mutex);
            d.completed.insert(d.completed.begin(),
                              std::make_move_iterator(completed.begin() + from),
                              std::make_move_iterator(completed.end()));
        }
        mainloop::Wake();
    };

    bool ranAny = false;
    auto start = std::chrono::steady_clock::now();
    size_t processed = 0;
    for (auto& task : completed) {
        // Before Complete: one that throws is consumed all the same.
        d.completedCount.fetch_add(1, std::memory_order_relaxed);
        if (!task->IsCancelled()) {
            // A completion that throws is the caller's to report, but it must
            // not take the rest of the batch with it: they defer to the next
            // drain as a budget cut does (#826, where a lost eval-lane
            // completion leaves its pipeline in flight for good).
            try {
            if (s_spikeUs > 0) {
                auto t0 = std::chrono::steady_clock::now();
                task->Complete();
                int64_t us = std::chrono::duration_cast<std::chrono::microseconds>(
                    std::chrono::steady_clock::now() - t0).count();
                if (us >= s_spikeUs) {
                    fprintf(stderr, "[TASK-SPIKE] label=%s complete=%lldus\n",
                            task->label, static_cast<long long>(us));
                    fflush(stderr);
                }
            } else {
                task->Complete();
            }
            } catch (...) {
                deferFrom(processed + 1);
                throw;
            }
            ranAny = true;
        }
        ++processed;
        if (budgetUs > 0 && processed < completed.size()) {
            int64_t elapsed = std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - start).count();
            if (elapsed >= budgetUs) break;
        }
    }

    deferFrom(processed);   // what the budget left
    return ranAny;
}

} // namespace magerie
