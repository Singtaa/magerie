// The staging pool behind both renderers' async readback (IRenderer.h,
// #766, #1141): the Metal one pools shared MTLBuffers, the D3D11 one staging
// textures. One policy for both, here:
//
// - A request takes the smallest idle item of its format that covers it on
//   both sides, up to kMaxSlack times its bytes. A readback fills the item's
//   top-left and the view keeps the request's own size and the item's pitch,
//   so the bytes a reader sees do not depend on which item served it.
// - A returned item goes in last, and the least recently returned leave
//   first while the idle items pass kKeepBytes. Before #1141 the pool turned
//   the returned item away instead, so one 4096^2 Base (64 MB, kKeepBytes
//   exactly) left idle filled it for good: every stroke patch after it was
//   freed on its way back and allocated again, 1.5-15 ms each on the main
//   thread on Windows (#1141 comment 16891).
//
// Acquire on the main thread, Return on any (a Ready view's last owner, an
// encode worker usually); the pool locks. Items leaving the pool are freed
// outside the lock.
#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <utility>
#include <vector>

namespace magerie {

// Process-wide, since the last reset: where each BeginReadback's staging came
// from, and what left the pool unused (tests, MAGERIE_ENCODE_DIAG).
struct ReadbackStagingStats {
    uint64_t created = 0;    // allocated for a request
    uint64_t reused = 0;     // an idle item served it
    uint64_t reusedLarger = 0;   // of those, an item bigger than the request's bucket
    uint64_t returned = 0;   // handed back by a reader (pooled or not)
    uint64_t evicted = 0;    // an idle item freed to make room
    uint64_t refused = 0;    // a returned item freed, not pooled: over kKeepBytes alone (or the legacy policy's refusal)
};

namespace readback_staging {
inline std::atomic<uint64_t> g_created{0};
inline std::atomic<uint64_t> g_reused{0};
inline std::atomic<uint64_t> g_reusedLarger{0};
inline std::atomic<uint64_t> g_returned{0};
inline std::atomic<uint64_t> g_evicted{0};
inline std::atomic<uint64_t> g_refused{0};
// Tests and the bench: the policy before #1141 (an exact bucket only, and a
// return that would pass kKeepBytes refused), the twin the new one is
// measured against in one process. Process-wide; the suite globals restore it.
inline std::atomic<bool> g_legacyPolicy{false};
} // namespace readback_staging

inline void SetReadbackStagingLegacyForTests(bool on) { readback_staging::g_legacyPolicy = on; }

namespace readback_staging {
// Every live pool, so a test can empty them all without reaching a renderer.
// Leaked: a pool can go after static destruction has begun (the last lease
// drops on a worker, or at exit).
struct PoolEntry {
    void* pool;
    void (*drain)(void*);
};
struct PoolRegistry {
    std::mutex m;
    std::vector<PoolEntry> pools;
};
inline PoolRegistry& Pools() {
    static PoolRegistry* r = new PoolRegistry;
    return *r;
}
} // namespace readback_staging

// Tests and the bench: free every idle item in every pool, the state a fresh
// process starts from. The pool is process-wide, so what an earlier file left
// idle decides what a later one's requests and returns meet (the legacy
// policy refuses a Base returned beside any idle item). Leased items are not
// touched; they come back as usual. Not counted in the stats.
inline void DrainReadbackStagingForTests() {
    readback_staging::PoolRegistry& reg = readback_staging::Pools();
    std::lock_guard<std::mutex> lock(reg.m);
    for (const readback_staging::PoolEntry& e : reg.pools) e.drain(e.pool);
}

inline ReadbackStagingStats ReadbackStagingStatsForTests() {
    using namespace readback_staging;
    return { g_created.load(), g_reused.load(), g_reusedLarger.load(), g_returned.load(), g_evicted.load(), g_refused.load() };
}

inline void ResetReadbackStagingStatsForTests() {
    using namespace readback_staging;
    g_created = 0;
    g_reused = 0;
    g_reusedLarger = 0;
    g_returned = 0;
    g_evicted = 0;
    g_refused = 0;
}

// An item's size class: texels per side on D3D11, bytes x 1 on Metal (a
// buffer has one side), and the pixel format (0 where there is one).
struct ReadbackStagingShape {
    size_t w = 0, h = 0;
    uint32_t format = 0;
};

// The power of two at or above n, at least `floor`.
inline size_t ReadbackStagingBucket(size_t n, size_t floor) {
    size_t b = floor;
    while (b < n) b <<= 1;
    return b;
}

template <class Resource>
class ReadbackStagingPool {
public:
    static constexpr size_t kKeepBytes = size_t(64) << 20;
    static constexpr size_t kMaxSlack = 4;

    struct Item {
        Resource res{};
        ReadbackStagingShape shape;
        size_t bytes = 0;
    };

    // An idle item for `want` (`wantBytes` of it), or false: the caller then
    // creates one (outside the lock: a D3D11 staging texture costs ms) and
    // says so with NoteCreated.
    bool TakeIdle(const ReadbackStagingShape& want, size_t wantBytes, Item& out) {
        const bool legacy = readback_staging::g_legacyPolicy.load();
        std::lock_guard<std::mutex> lock(_m);
        size_t best = _idle.size();
        for (size_t i = 0; i < _idle.size(); ++i) {
            const Item& it = _idle[i];
            if (it.shape.format != want.format || it.shape.w < want.w || it.shape.h < want.h) continue;
            if (it.bytes > wantBytes * kMaxSlack) continue;
            if (legacy && (it.shape.w != want.w || it.shape.h != want.h)) continue;
            if (best == _idle.size() || it.bytes < _idle[best].bytes) best = i;
        }
        if (best == _idle.size()) return false;
        out = std::move(_idle[best]);
        _idle.erase(_idle.begin() + static_cast<std::ptrdiff_t>(best));
        _idleBytes -= out.bytes;
        readback_staging::g_reused++;
        if (out.bytes > wantBytes) readback_staging::g_reusedLarger++;
        return true;
    }

    static void NoteCreated() { readback_staging::g_created++; }

    ReadbackStagingPool() {
        readback_staging::PoolRegistry& reg = readback_staging::Pools();
        std::lock_guard<std::mutex> lock(reg.m);
        reg.pools.push_back({ this, &DrainThunk });
    }
    ~ReadbackStagingPool() {
        readback_staging::PoolRegistry& reg = readback_staging::Pools();
        std::lock_guard<std::mutex> lock(reg.m);
        auto& pools = reg.pools;
        for (size_t i = 0; i < pools.size(); ++i) {
            if (pools[i].pool == this) { pools.erase(pools.begin() + static_cast<std::ptrdiff_t>(i)); break; }
        }
    }
    ReadbackStagingPool(const ReadbackStagingPool&) = delete;
    ReadbackStagingPool& operator=(const ReadbackStagingPool&) = delete;

    // Any thread.
    void Return(Item&& item) {
        std::vector<Item> leaving;   // freed after the lock
        readback_staging::g_returned++;
        if (item.bytes > kKeepBytes) {
            readback_staging::g_refused++;
            leaving.push_back(std::move(item));
            return;
        }
        std::lock_guard<std::mutex> lock(_m);
        if (readback_staging::g_legacyPolicy.load() && _idleBytes + item.bytes > kKeepBytes) {
            readback_staging::g_refused++;
            leaving.push_back(std::move(item));
            return;
        }
        _idleBytes += item.bytes;
        _idle.push_back(std::move(item));
        size_t drop = 0;
        while (_idleBytes > kKeepBytes) {
            _idleBytes -= _idle[drop].bytes;
            drop++;
        }
        if (drop == 0) return;
        readback_staging::g_evicted += drop;
        leaving.reserve(drop);
        for (size_t i = 0; i < drop; ++i) leaving.push_back(std::move(_idle[i]));
        _idle.erase(_idle.begin(), _idle.begin() + static_cast<std::ptrdiff_t>(drop));
    }

private:
    static void DrainThunk(void* self) { static_cast<ReadbackStagingPool*>(self)->DrainIdle(); }

    void DrainIdle() {
        std::vector<Item> leaving;   // freed after the lock
        {
            std::lock_guard<std::mutex> lock(_m);
            leaving.swap(_idle);
            _idleBytes = 0;
        }
    }

    std::mutex _m;
    std::vector<Item> _idle;   // least recently returned first
    size_t _idleBytes = 0;
};

} // namespace magerie
