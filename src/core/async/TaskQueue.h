#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>

namespace magerie {

// Cancel token — shared between submitter and worker
using CancelToken = std::shared_ptr<std::atomic<bool>>;

inline CancelToken MakeCancelToken() {
    return std::make_shared<std::atomic<bool>>(false);
}

class TaskQueue {
public:
    // numWorkers: 0 = auto (max(1, min(4, hw_concurrency/2)))
    TaskQueue(size_t numWorkers = 0);
    ~TaskQueue();

    // Submit work (called from main thread)
    // - workFn runs on worker thread (must be thread-safe, no JS/Metal/D2D calls)
    // - completionFn runs on main thread with workFn's result
    // - cancel token: if set to true before completion, completionFn is skipped
    // - label: static string identifying the task for the MAGERIE_TASK_SPIKE_US
    //   diagnostic (must outlive the task — string literals only)
    template<typename T>
    void Submit(std::function<T()> workFn,
                std::function<void(T)> completionFn,
                CancelToken cancel = nullptr,
                const char* label = "task");

    // Process completed tasks — call from main thread each frame.
    // Returns true if any completions ran. A completion marks no frame by
    // itself (#940): what it changes on screen marks it.
    // budgetUs > 0 caps main-thread time per call: at least one completion
    // always runs (forward progress), the rest defer IN ORDER to the next
    // call. budgetUs == 0 drains everything (legacy behavior).
    bool ProcessCompletions(int64_t budgetUs = 0);

    // Any thread: completions are waiting for ProcessCompletions (the
    // main-loop stall detector's probe, runtime/MainLoop.h).
    bool HasCompletions();

    // Any thread (#961): a wait that gives up reads these at its start and
    // end, so it can say whether work was never submitted, queued and never
    // run, or run and never completed on main. The counts are monotonic; a
    // cancelled task counts as ran and completed though neither function ran.
    struct Counters {
        uint64_t submitted = 0;
        uint64_t ran = 0;
        uint64_t completed = 0;
        size_t queued = 0;          // waiting for a worker now
        size_t running = 0;         // inside a worker now
        size_t awaitingMain = 0;    // done, waiting for ProcessCompletions now
        const char* oldestRunningLabel = nullptr;   // the running task that started first
        double oldestRunningMs = 0;
    };
    Counters GetCounters();

    // Non-copyable, non-movable
    TaskQueue(const TaskQueue&) = delete;
    TaskQueue& operator=(const TaskQueue&) = delete;

private:
    struct TaskBase {
        virtual ~TaskBase() = default;
        virtual void Run() = 0;          // worker thread
        virtual void Complete() = 0;      // main thread
        CancelToken cancel;
        const char* label = "task";       // static string, for diagnostics
        bool IsCancelled() const { return cancel && cancel->load(); }
    };

    template<typename T>
    struct Task : TaskBase {
        std::function<T()> workFn;
        std::function<void(T)> completionFn;
        T result{};

        void Run() override { result = workFn(); }
        void Complete() override { completionFn(std::move(result)); }
    };

    // Queues a built task and wakes a worker (TaskQueue.cpp).
    void Enqueue(std::unique_ptr<TaskBase> task);

    // The workers, the queues and their lock (TaskQueue.cpp): the threading
    // headers stay out of the 50-odd files that include this one (#926 A14).
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

// Template implementation
template<typename T>
void TaskQueue::Submit(std::function<T()> workFn,
                       std::function<void(T)> completionFn,
                       CancelToken cancel,
                       const char* label) {
    auto task = std::make_unique<Task<T>>();
    task->workFn = std::move(workFn);
    task->completionFn = std::move(completionFn);
    task->cancel = std::move(cancel);
    task->label = label ? label : "task";
    Enqueue(std::move(task));
}

} // namespace magerie
