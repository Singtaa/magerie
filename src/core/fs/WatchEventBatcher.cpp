#include "fs/WatchEventBatcher.h"
#include <unordered_map>

// Platform-specific includes
#if defined(__APPLE__)
#include <dispatch/dispatch.h>
#elif defined(_WIN32)
#include <windows.h>
#include "async/MainThreadQueue.h"
#else
// Fallback uses std::thread
#include <thread>
#include <chrono>
#endif

namespace magerie {

// Platform-specific timer implementation
class WatchEventBatcherTimer {
public:
    virtual ~WatchEventBatcherTimer() = default;
    virtual void Schedule(int delayMs, std::function<void()> callback) = 0;
    virtual void Cancel() = 0;
};

#if defined(__APPLE__)

// macOS implementation using GCD dispatch_after. A queued block cannot be
// taken back, so it holds the timer's shared state, never the timer: a
// watcher let go inside its debounce window leaves a block that finds its
// generation moved on and does nothing. Capturing `this` here locked a freed
// mutex when such a block fired ("mutex lock failed", #1335).
class AppleWatchTimer : public WatchEventBatcherTimer {
public:
    AppleWatchTimer() = default;

    ~AppleWatchTimer() override {
        Cancel();
    }

    void Schedule(int delayMs, std::function<void()> callback) override {
        std::shared_ptr<State> state = _state;
        uint64_t currentGen;
        {
            std::lock_guard<std::mutex> lock(state->mutex);
            currentGen = ++state->generation;
            state->callback = std::move(callback);
        }

        dispatch_time_t when = dispatch_time(DISPATCH_TIME_NOW,
            static_cast<int64_t>(delayMs) * NSEC_PER_MSEC);

        dispatch_after(when, dispatch_get_main_queue(), ^{
            // unique_lock, NOT lock_guard: we must release before invoking
            // the callback (it re-enters AddEvent/ScheduleFlush, which
            // schedules again under this mutex). (#287 item 12)
            std::unique_lock<std::mutex> innerLock(state->mutex);
            // Only fire if generation matches (not cancelled or replaced)
            if (state->generation == currentGen && state->callback) {
                auto cb = std::move(state->callback);
                state->callback = nullptr;
                innerLock.unlock();
                cb();
            }
        });
    }

    void Cancel() override {
        std::lock_guard<std::mutex> lock(_state->mutex);
        _state->generation++;
        _state->callback = nullptr;
    }

private:
    struct State {
        std::mutex mutex;
        std::function<void()> callback;
        uint64_t generation = 0;
    };
    // Shared with every queued block, so it outlives the timer until the
    // last one has run.
    std::shared_ptr<State> _state = std::make_shared<State>();
};

#elif defined(_WIN32)

// Windows implementation using CreateTimerQueueTimer
class WindowsWatchTimer : public WatchEventBatcherTimer {
public:
    WindowsWatchTimer() {
        _timerQueue = CreateTimerQueue();
    }

    ~WindowsWatchTimer() override {
        Cancel();
        // Dtor and MainThreadQueue::Drain both run on the main thread, so
        // setting this here turns any posted-but-undrained flush into a
        // no-op instead of a use-after-free of the owning batcher.
        _destroyed->store(true);
        if (_timerQueue) {
            DeleteTimerQueue(_timerQueue);
        }
    }

    void Schedule(int delayMs, std::function<void()> callback) override {
        // NOTE: must use CancelLocked() here - the previous code called
        // Cancel() while already holding _mutex (non-recursive), a
        // guaranteed self-deadlock on the second Schedule. It never fired
        // in practice only because the watcher's OVERLAPPED bug (#287
        // item 13) meant no events ever arrived to schedule a flush.
        std::lock_guard<std::mutex> lock(_mutex);
        CancelLocked();

        _callback = std::make_shared<std::function<void()>>(std::move(callback));
        // The timer owns its context: a timer cancelled before it fires
        // never runs the callback, so a context the callback freed leaked
        // on every Unwatch or Flush inside a window. CancelLocked waits for
        // a running callback (INVALID_HANDLE_VALUE) before it lets go.
        _ctx = std::make_unique<PostContext>(PostContext{_callback, _destroyed});
        auto* ctx = _ctx.get();

        CreateTimerQueueTimer(
            &_timer,
            _timerQueue,
            [](PVOID param, BOOLEAN) {
                auto* ctx = static_cast<PostContext*>(param);
                auto fn = ctx->callback;
                auto destroyed = ctx->destroyed;
                // Timer-queue callbacks run on a pool thread, and the flush
                // ends in FileSystemBindings' lambda which calls straight
                // into QuickJS - a single-threaded VM. Marshal to the main
                // thread (WinMain drains MainThreadQueue every tick) so the
                // header's "callback is always dispatched on the main
                // thread" contract holds on Windows like it does on macOS
                // (where the timer fires on the GCD main queue).
                // (#287 item 12)
                MainThreadQueue::Post([fn, destroyed]() {
                    if (destroyed->load()) return;
                    if (fn && *fn) (*fn)();
                });
            },
            ctx,
            static_cast<DWORD>(delayMs),
            0,  // No repeat
            WT_EXECUTEONLYONCE
        );
    }

    void Cancel() override {
        std::lock_guard<std::mutex> lock(_mutex);
        CancelLocked();
    }

private:
    struct PostContext {
        std::shared_ptr<std::function<void()>> callback;
        std::shared_ptr<std::atomic<bool>> destroyed;
    };

    // Caller must hold _mutex.
    void CancelLocked() {
        if (_timer) {
            DeleteTimerQueueTimer(_timerQueue, _timer, INVALID_HANDLE_VALUE);
            _timer = nullptr;
        }
        _ctx.reset();
        _callback = nullptr;
    }

    std::mutex _mutex;
    HANDLE _timerQueue = nullptr;
    HANDLE _timer = nullptr;
    std::shared_ptr<std::function<void()>> _callback;
    std::unique_ptr<PostContext> _ctx;
    std::shared_ptr<std::atomic<bool>> _destroyed = std::make_shared<std::atomic<bool>>(false);
};

#else

// Fallback implementation using std::thread
class ThreadWatchTimer : public WatchEventBatcherTimer {
public:
    ~ThreadWatchTimer() override {
        Cancel();
    }

    void Schedule(int delayMs, std::function<void()> callback) override {
        Cancel();

        _cancelled = false;
        _thread = std::thread([this, delayMs, cb = std::move(callback)]() {
            std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
            if (!_cancelled) {
                cb();
            }
        });
    }

    void Cancel() override {
        _cancelled = true;
        if (_thread.joinable()) {
            _thread.join();
        }
    }

private:
    std::thread _thread;
    std::atomic<bool> _cancelled{false};
};

#endif

// Factory function
static std::unique_ptr<WatchEventBatcherTimer> CreateTimer() {
#if defined(__APPLE__)
    return std::make_unique<AppleWatchTimer>();
#elif defined(_WIN32)
    return std::make_unique<WindowsWatchTimer>();
#else
    return std::make_unique<ThreadWatchTimer>();
#endif
}

// WatchEventBatcher Implementation

WatchEventBatcher::WatchEventBatcher(int debounceMs,
                                     BatchedWatchCallback callback,
                                     std::vector<std::string> ignorePatterns)
    : _debounceMs(debounceMs)
    , _callback(std::move(callback))
    , _ignorePatterns(std::move(ignorePatterns))
    , _timer(CreateTimer())
{
}

WatchEventBatcher::~WatchEventBatcher() {
    Stop();
}

void WatchEventBatcher::Stop() {
    _stopped = true;
    CancelPendingFlush();
}

bool WatchEventBatcher::ShouldIgnore(const std::string& path) const {
    return MatchesIgnorePattern(path, _ignorePatterns);
}

void WatchEventBatcher::AddEvent(const WatchEvent& event) {
    if (_stopped) return;

    // Filter ignored paths
    if (ShouldIgnore(event.path)) {
        return;
    }

    {
        std::lock_guard<std::mutex> lock(_mutex);
        _pendingEvents.push_back(event);
    }

    // Schedule flush if not already scheduled
    if (!_flushScheduled.exchange(true)) {
        ScheduleFlush();
    }
}

void WatchEventBatcher::ScheduleFlush() {
    _timer->Schedule(_debounceMs, [this]() {
        DoFlush();
    });
}

void WatchEventBatcher::CancelPendingFlush() {
    _timer->Cancel();
    _flushScheduled = false;
}

void WatchEventBatcher::Flush() {
    CancelPendingFlush();
    DoFlush();
}

void WatchEventBatcher::DoFlush() {
    if (_stopped) return;

    std::vector<WatchEvent> events;
    {
        std::lock_guard<std::mutex> lock(_mutex);
        events = std::move(_pendingEvents);
        _pendingEvents.clear();
        _flushScheduled = false;
    }

    if (events.empty()) return;

    // Coalesce events
    CoalesceEvents(events);

    if (events.empty()) return;

    // Dispatch to callback
    if (_callback) {
        BatchedWatchEvents batch;
        batch.events = std::move(events);
        _callback(batch);
    }
}

void WatchEventBatcher::CoalesceEvents(std::vector<WatchEvent>& events) {
    // Group events by path
    std::unordered_map<std::string, std::vector<WatchEvent>> byPath;
    for (auto& event : events) {
        byPath[event.path].push_back(std::move(event));
    }

    events.clear();

    for (auto& [path, pathEvents] : byPath) {
        if (pathEvents.size() == 1) {
            events.push_back(std::move(pathEvents[0]));
            continue;
        }

        // Multiple events for same path - determine final state
        bool hasCreate = false;
        bool hasDelete = false;
        bool hasModify = false;
        bool hasRename = false;
        std::string oldPath;

        for (const auto& e : pathEvents) {
            switch (e.type) {
                case WatchEventType::Create:
                    hasCreate = true;
                    break;
                case WatchEventType::Delete:
                    hasDelete = true;
                    break;
                case WatchEventType::Modify:
                    hasModify = true;
                    break;
                case WatchEventType::Rename:
                    hasRename = true;
                    if (!e.oldPath.empty()) {
                        oldPath = e.oldPath;
                    }
                    break;
            }
        }

        // Create then delete within same batch = file was temporary, no event
        if (hasCreate && hasDelete && !hasRename) {
            continue;
        }

        // Delete then create = file was replaced, emit modify
        if (hasDelete && hasCreate) {
            WatchEvent coalesced;
            coalesced.type = WatchEventType::Modify;
            coalesced.path = path;
            events.push_back(coalesced);
            continue;
        }

        // Rename takes precedence
        if (hasRename) {
            WatchEvent coalesced;
            coalesced.type = WatchEventType::Rename;
            coalesced.path = path;
            coalesced.oldPath = oldPath;
            events.push_back(coalesced);
            continue;
        }

        // Multiple modifies = single modify
        if (hasModify) {
            WatchEvent coalesced;
            coalesced.type = WatchEventType::Modify;
            coalesced.path = path;
            events.push_back(coalesced);
            continue;
        }

        // Single create or delete
        if (hasCreate) {
            WatchEvent coalesced;
            coalesced.type = WatchEventType::Create;
            coalesced.path = path;
            events.push_back(coalesced);
        } else if (hasDelete) {
            WatchEvent coalesced;
            coalesced.type = WatchEventType::Delete;
            coalesced.path = path;
            events.push_back(coalesced);
        }
    }
}

} // namespace magerie
