#pragma once

#include "fs/FileSystem.h"
#include <vector>
#include <mutex>
#include <functional>
#include <atomic>

namespace magerie {

// Batched watch events - sent to callback after debounce period
struct BatchedWatchEvents {
    std::vector<WatchEvent> events;
};

// Callback type for batched events
using BatchedWatchCallback = std::function<void(const BatchedWatchEvents&)>;

// Platform-specific timer handle
// Forward declare - implemented differently per platform
class WatchEventBatcherTimer;

// WatchEventBatcher accumulates file system events during a debounce window,
// filters ignored paths, coalesces duplicate events, and dispatches batched
// results to a callback.
//
// Thread-safe: AddEvent can be called from any thread.
// Callback is always dispatched on the main thread: the Apple timer fires
// on the GCD main queue; the Windows timer fires on a timer-queue pool
// thread and marshals the flush via MainThreadQueue::Post (WinMain drains
// it each tick). The std::thread fallback (non-shipping platforms) fires
// on its own thread - marshal before doing JS work there.
class WatchEventBatcher {
public:
    WatchEventBatcher(int debounceMs,
                      BatchedWatchCallback callback,
                      std::vector<std::string> ignorePatterns);
    ~WatchEventBatcher();

    // Add an event from the native file watcher
    // Thread-safe - can be called from any thread
    void AddEvent(const WatchEvent& event);

    // Force flush any pending events immediately
    void Flush();

    // Stop the batcher (cancels pending timer, no more callbacks)
    void Stop();

private:
    // Coalesce events: multiple modifies → single modify, create+delete → nothing
    void CoalesceEvents(std::vector<WatchEvent>& events);

    // Check if path should be ignored
    bool ShouldIgnore(const std::string& path) const;

    // Schedule a flush after debounce period (platform-specific)
    void ScheduleFlush();

    // Cancel any pending flush timer (platform-specific)
    void CancelPendingFlush();

    // Actually dispatch the events (called on main thread)
    void DoFlush();

    std::vector<WatchEvent> _pendingEvents;
    std::vector<std::string> _ignorePatterns;
    BatchedWatchCallback _callback;
    int _debounceMs;
    std::mutex _mutex;
    std::atomic<bool> _flushScheduled{false};
    std::atomic<bool> _stopped{false};

    // Platform-specific timer implementation
    std::unique_ptr<WatchEventBatcherTimer> _timer;
};

} // namespace magerie
