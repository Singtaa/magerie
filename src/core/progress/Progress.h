#pragma once

// Progress registry — single source of truth for in-flight long-running ops
// across JS and native callers (file drop, image export, .mage save, pipeline
// executes, video/audio ingest, AI inference).
//
// Design notes:
// - Per-App lifetime (wrapped by ProgressBindingState in the bindings file)
//   so multi-window doesn't cross-pollute. A drop in window A doesn't show
//   a toast in window B.
// - Thread-safe. Native ops on worker threads can call Update/IsCancelled
//   without bouncing through QuickJS.
// - Notifications fire synchronously to whichever thread mutates. Callers
//   that need JS-thread invocation (the bindings layer is the only one
//   today) must marshal via MainThreadQueue::Post.
// - Throttled: Updates that change `current` by <1% of total AND fire
//   within 50 ms of the previous notification are coalesced. Terminal
//   state changes (Done/Fail/Cancel) always notify.
// - Cancellation is cooperative: Cancel() flips an atomic flag; the op
//   has to check IsCancelled() periodically and unwind cleanly. No
//   forcible interruption.
// - Terminal entries stay in the registry. The UI is responsible for
//   stopping its toast display after its fade animation; the next snapshot
//   that omits the entry (via Clear) is the canonical "this is gone" signal.
//   Auto-pruning by TTL can be added later if memory pressure becomes real.

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

enum class ProgressStatus {
    Active,
    Cancelled,
    Failed,
    Done,
};

struct ProgressEntry {
    uint64_t id = 0;
    std::string label;
    uint64_t current = 0;
    uint64_t total = 0;             // 0 = indeterminate
    int64_t startedAtMs = 0;        // epoch ms; ms-precision is enough for UI
    ProgressStatus status = ProgressStatus::Active;
    std::string error;              // populated only when status == Failed
};

class ProgressRegistry {
public:
    using Snapshot = std::vector<ProgressEntry>;
    using Subscriber = std::function<void(const Snapshot&)>;

    ProgressRegistry();
    ~ProgressRegistry();

    // Non-copyable.
    ProgressRegistry(const ProgressRegistry&) = delete;
    ProgressRegistry& operator=(const ProgressRegistry&) = delete;

    // Start a new entry. `total == 0` means indeterminate (marquee in UI).
    // Returns a never-zero id used for subsequent operations.
    uint64_t Start(std::string label, uint64_t total);

    // Advance an entry. No-op if id unknown or entry already terminal.
    // `current` is clamped to `total` when total > 0. Throttled.
    void Update(uint64_t id, uint64_t current);

    // Terminal transitions. Always notify subscribers (no throttle).
    // The entry stays in the registry until Clear(id) — the UI uses the
    // terminal-state snapshot to drive its own fade-out, then either
    // calls Clear or simply stops rendering.
    void Done(uint64_t id);
    void Fail(uint64_t id, std::string error);
    void Cancel(uint64_t id);

    // Lock-free hot path for op loops. Returns false for unknown ids.
    bool IsCancelled(uint64_t id) const;

    // Drop a terminal entry from the registry. Active entries are not
    // cleared (call Cancel first). Triggers a notification so the next
    // snapshot omits the entry.
    void Clear(uint64_t id);

    Snapshot GetSnapshot() const;

    // Subscribe to changes. Subscribers are invoked on the mutator's
    // thread; thread marshaling is the caller's responsibility.
    // Returns a non-zero id used for Unsubscribe.
    uint64_t Subscribe(Subscriber cb);
    void Unsubscribe(uint64_t subId);

private:
    struct EntryData {
        ProgressEntry entry;
        std::atomic<bool> cancelRequested{false};
        int64_t lastNotifiedMs = 0;
        uint64_t lastNotifiedCurrent = 0;
    };

    // Builds a snapshot of all current entries. Caller must hold `_mu`.
    Snapshot BuildSnapshotLocked() const;

    // Invokes subscribers with the current snapshot. Drops the lock
    // before invocation so subscribers can call back in safely.
    void NotifyAll();

    mutable std::mutex _mu;
    std::unordered_map<uint64_t, std::shared_ptr<EntryData>> _entries;
    std::unordered_map<uint64_t, Subscriber> _subscribers;
    uint64_t _nextEntryId = 1;
    uint64_t _nextSubId = 1;
};

} // namespace magerie
