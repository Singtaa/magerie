#include "imaging/ImagingOps.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>

// Color Drop's bottleneck map (#1392), exact, on the CPU on purpose: it is a
// stated exception to GPU-first. A GPU relaxation needs a pass for every few
// turns of the path from the seed, so a maze or winding line art takes seconds
// whatever the kernel: measured on #1310, plain relaxation (the kernel this
// replaced, capped at 4096 passes and so wrong past it), row and column sweeps,
// 32x32 tiles relaxed in threadgroup memory, and tiles plus sweeps all took
// 0.5 to 29 s on a maze at 2048 and 4096. A bucket queue's cost does not
// depend on the path: about 0.1 s at 2048 and 0.4 s at 4096 on any image.

namespace magerie {

namespace {

constexpr uint32_t kNone = 0xFFFFFFFFu;

// The squared RGBA distance in bytes (0 to 4 * 255^2) to the quantised
// colour distance: sqrt(sum) / 255 / 2, in [0, 1], times 65535, rounded. The
// GPU kernel computed the same in floats; this is exact.
const std::vector<uint16_t>& DistanceTable() {
    static const std::vector<uint16_t> table = [] {
        std::vector<uint16_t> t(4 * 255 * 255 + 1);
        for (size_t i = 0; i < t.size(); i++) {
            const double d = std::min(std::sqrt(static_cast<double>(i)) / 510.0, 1.0);
            t[i] = static_cast<uint16_t>(d * 65535.0 + 0.5);
        }
        return t;
    }();
    return table;
}

} // namespace

bool ImagingBottleneckMap(uint8_t* px, int width, int height, int seedX, int seedY,
                          const std::atomic<bool>* cancel) {
    if (!px || width <= 0 || height <= 0) return false;
    const size_t n = static_cast<size_t>(width) * static_cast<size_t>(height);
    if (n >= kNone) return false;
    seedX = std::clamp(seedX, 0, width - 1);
    seedY = std::clamp(seedY, 0, height - 1);
    const std::vector<uint16_t>& dist = DistanceTable();
    uint8_t seed[4];
    std::memcpy(seed, px + (static_cast<size_t>(seedY) * width + seedX) * 4, 4);

    // A pixel is queued once, at the value it ends with: values leave the
    // queue in order, so the first neighbour to reach a pixel reaches it at
    // the least value any path can. Its colour is spent then, so its four
    // bytes hold the bucket's next link until it leaves the queue and they
    // take the map value. Extra memory: n / 8 bytes and 256 KB of heads.
    std::vector<uint64_t> queued((n + 63) / 64, 0);
    std::vector<uint32_t> head(65536, kNone);
    auto push = [&](size_t i, uint32_t from) {
        uint8_t* p = px + i * 4;
        int sum = 0;
        for (int k = 0; k < 4; k++) {
            const int d = static_cast<int>(p[k]) - static_cast<int>(seed[k]);
            sum += d * d;
        }
        const uint32_t v = std::max<uint32_t>(dist[static_cast<size_t>(sum)], from);
        queued[i >> 6] |= uint64_t(1) << (i & 63);
        std::memcpy(p, &head[v], 4);
        head[v] = static_cast<uint32_t>(i);
    };
    auto isQueued = [&](size_t i) { return (queued[i >> 6] >> (i & 63)) & 1; };

    push(static_cast<size_t>(seedY) * width + seedX, 0);
    size_t done = 0;
    for (uint32_t v = 0; v < 65536; v++) {
        while (head[v] != kNone) {
            const uint32_t i = head[v];
            uint8_t* p = px + static_cast<size_t>(i) * 4;
            std::memcpy(&head[v], p, 4);
            p[0] = static_cast<uint8_t>(v & 0xFF);
            p[1] = static_cast<uint8_t>(v >> 8);
            p[2] = 0;
            p[3] = 255;
            const int x = static_cast<int>(i % static_cast<uint32_t>(width));
            const int y = static_cast<int>(i / static_cast<uint32_t>(width));
            if (x > 0 && !isQueued(i - 1)) push(i - 1, v);
            if (x + 1 < width && !isQueued(i + 1)) push(i + 1, v);
            if (y > 0 && !isQueued(i - width)) push(i - width, v);
            if (y + 1 < height && !isQueued(i + width)) push(i + width, v);
            if ((++done & 0xFFFF) == 0 && cancel && cancel->load(std::memory_order_relaxed)) return false;
        }
    }
    return true;
}

} // namespace magerie
