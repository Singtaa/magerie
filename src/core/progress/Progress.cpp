#include "progress/Progress.h"

#include <algorithm>
#include <chrono>
#include <utility>

namespace magerie {

namespace {
constexpr int64_t kThrottleMs = 50;
constexpr double kThrottleDelta = 0.01; // 1% of total

// startedAtMs uses system_clock so it's comparable with JS's Date.now()
// (Unix epoch in ms). lastNotifiedMs uses the same source for consistency —
// it's only ever compared to itself, but the difference between wall-clock
// and monotonic over a sub-second throttle window is negligible.
int64_t NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}
} // namespace

ProgressRegistry::ProgressRegistry() = default;
ProgressRegistry::~ProgressRegistry() = default;

uint64_t ProgressRegistry::Start(std::string label, uint64_t total) {
    uint64_t id;
    {
        std::lock_guard<std::mutex> lk(_mu);
        id = _nextEntryId++;
        auto data = std::make_shared<EntryData>();
        data->entry.id = id;
        data->entry.label = std::move(label);
        data->entry.current = 0;
        data->entry.total = total;
        data->entry.startedAtMs = NowMs();
        data->entry.status = ProgressStatus::Active;
        data->lastNotifiedMs = data->entry.startedAtMs;
        data->lastNotifiedCurrent = 0;
        _entries[id] = std::move(data);
    }
    NotifyAll();
    return id;
}

void ProgressRegistry::Update(uint64_t id, uint64_t current) {
    bool shouldNotify = false;
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return;
        auto& data = *it->second;
        if (data.entry.status != ProgressStatus::Active) return;

        // Clamp into [previous, total]. current must monotonically increase;
        // a caller passing a smaller value is ignored (no-op).
        if (current < data.entry.current) return;
        if (data.entry.total > 0 && current > data.entry.total) {
            current = data.entry.total;
        }
        data.entry.current = current;

        // Throttle: emit if status changed (handled by Done/Fail/Cancel),
        // if indeterminate (total == 0) and 50 ms elapsed, if completed,
        // or if either the 1% delta OR the 50 ms threshold tripped.
        int64_t now = NowMs();
        bool timeElapsed = (now - data.lastNotifiedMs) >= kThrottleMs;
        bool deltaLarge = data.entry.total > 0
            ? (current - data.lastNotifiedCurrent) >= static_cast<uint64_t>(
                std::max<double>(1.0, kThrottleDelta * static_cast<double>(data.entry.total)))
            : false;
        bool reachedTotal = data.entry.total > 0 && current == data.entry.total;
        if (deltaLarge || (data.entry.total == 0 && timeElapsed) || reachedTotal) {
            data.lastNotifiedMs = now;
            data.lastNotifiedCurrent = current;
            shouldNotify = true;
        }
    }
    if (shouldNotify) NotifyAll();
}

void ProgressRegistry::Done(uint64_t id) {
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return;
        auto& data = *it->second;
        if (data.entry.status != ProgressStatus::Active) return;
        // Snap current to total when total is known — UI shouldn't show
        // "47/50 Done".
        if (data.entry.total > 0 && data.entry.current < data.entry.total) {
            data.entry.current = data.entry.total;
        }
        data.entry.status = ProgressStatus::Done;
    }
    NotifyAll();
}

void ProgressRegistry::Fail(uint64_t id, std::string error) {
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return;
        auto& data = *it->second;
        if (data.entry.status != ProgressStatus::Active) return;
        data.entry.status = ProgressStatus::Failed;
        data.entry.error = std::move(error);
    }
    NotifyAll();
}

void ProgressRegistry::Cancel(uint64_t id) {
    bool transitioned = false;
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return;
        auto& data = *it->second;
        // The atomic is always set so a worker checking IsCancelled sees it,
        // even if Cancel races with Done/Fail.
        data.cancelRequested.store(true, std::memory_order_relaxed);
        if (data.entry.status == ProgressStatus::Active) {
            data.entry.status = ProgressStatus::Cancelled;
            transitioned = true;
        }
    }
    if (transitioned) NotifyAll();
}

bool ProgressRegistry::IsCancelled(uint64_t id) const {
    std::shared_ptr<EntryData> data;
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return false;
        data = it->second;
    }
    return data->cancelRequested.load(std::memory_order_relaxed);
}

void ProgressRegistry::Clear(uint64_t id) {
    bool removed = false;
    {
        std::lock_guard<std::mutex> lk(_mu);
        auto it = _entries.find(id);
        if (it == _entries.end()) return;
        // Only clear terminal entries — clearing an active entry would leave
        // workers updating a phantom id.
        if (it->second->entry.status == ProgressStatus::Active) return;
        _entries.erase(it);
        removed = true;
    }
    if (removed) NotifyAll();
}

ProgressRegistry::Snapshot ProgressRegistry::GetSnapshot() const {
    std::lock_guard<std::mutex> lk(_mu);
    return BuildSnapshotLocked();
}

uint64_t ProgressRegistry::Subscribe(Subscriber cb) {
    uint64_t id;
    {
        std::lock_guard<std::mutex> lk(_mu);
        id = _nextSubId++;
        _subscribers[id] = std::move(cb);
    }
    return id;
}

void ProgressRegistry::Unsubscribe(uint64_t subId) {
    std::lock_guard<std::mutex> lk(_mu);
    _subscribers.erase(subId);
}

ProgressRegistry::Snapshot ProgressRegistry::BuildSnapshotLocked() const {
    Snapshot out;
    out.reserve(_entries.size());
    for (auto& kv : _entries) out.push_back(kv.second->entry);
    // Stable order by id (== insertion order) so the UI doesn't re-shuffle.
    std::sort(out.begin(), out.end(), [](const ProgressEntry& a, const ProgressEntry& b) {
        return a.id < b.id;
    });
    return out;
}

void ProgressRegistry::NotifyAll() {
    Snapshot snap;
    std::vector<Subscriber> subs;
    {
        std::lock_guard<std::mutex> lk(_mu);
        snap = BuildSnapshotLocked();
        subs.reserve(_subscribers.size());
        for (auto& kv : _subscribers) subs.push_back(kv.second);
    }
    // Invoke without the lock so subscribers can call back in safely.
    for (auto& cb : subs) cb(snap);
}

} // namespace magerie
