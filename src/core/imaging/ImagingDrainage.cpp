#include "imaging/ImagingOps.h"

#include <algorithm>
#include <cmath>
#include <vector>

// Fill Hollows and Flow (the map generator's water, docs in their node
// READMEs), exact, on the CPU on purpose: a stated exception to GPU-first, as
// Color Drop's bottleneck map is (ImagingBottleneck.cpp, #1392). Filling a
// hollow and adding up the water that drains through a spot both depend on
// paths that can wind across the whole picture, so a GPU relaxation needs a
// pass for every few turns of the longest one: #1310 measured that kind of
// pass at 0.5 to 29 s at 2048 and 4096, and a pass cap would cut rivers
// short. A bucket queue's cost does not depend on the terrain.
//
// One priority flood (Barnes, Lehman and Mulla 2014) from the outlets, the
// sea and the picture's edge, in order of height. A spot is reached once, at
// the level it ends with: its own height, or the level of the water it was
// reached from when that is higher (the hollow fills to its spill point). The
// spot that reached it is where its water goes, so the flood order run
// backwards adds up each spot's water into the next one down: water crosses a
// filled hollow to its spill point and every drop ends in an outlet. Spots of
// one level leave the queue first in, first out, so water across a flat goes
// the shortest way to where it spills.

namespace magerie {

namespace {

constexpr uint32_t kNone = 0xFFFFFFFFu;
constexpr uint8_t kOutlet = 8;
constexpr int kDX[8] = {1, 1, 0, -1, -1, -1, 0, 1};
constexpr int kDY[8] = {0, 1, 1, 1, 0, -1, -1, -1};

} // namespace

bool ImagingDrainage(uint8_t* px, int width, int height, const DrainageOptions& options,
                     const std::atomic<bool>* cancel) {
    if (!px || width <= 0 || height <= 0) return false;
    const size_t n = static_cast<size_t>(width) * static_cast<size_t>(height);
    if (n >= kNone) return false;
    auto cancelled = [cancel] { return cancel && cancel->load(std::memory_order_relaxed); };

    // The level each spot ends at, 16 bits, starting as its height.
    std::vector<uint16_t> level(n);
    for (size_t i = 0; i < n; i++) level[i] = static_cast<uint16_t>((px[i * 4] << 8) | px[i * 4 + 1]);

    // The bucket queue: a list per level, first in, first out.
    std::vector<uint32_t> head(65536, kNone), tail(65536, kNone), next(n, kNone);
    std::vector<uint8_t> from(n, kNone & 0xFF);   // 0-7: the neighbour the water goes to; kOutlet; 255 not yet reached
    auto push = [&](size_t i) {
        const uint16_t l = level[i];
        if (tail[l] == kNone) head[l] = static_cast<uint32_t>(i);
        else next[tail[l]] = static_cast<uint32_t>(i);
        tail[l] = static_cast<uint32_t>(i);
    };
    auto outlet = [&](size_t i) {
        if (from[i] != 0xFF) return;
        from[i] = kOutlet;
        push(i);
    };
    size_t lowest = 0;
    for (size_t i = 0; i < n; i++) {
        if (level[i] < level[lowest]) lowest = i;
        if (level[i] <= options.seaLevel) outlet(i);
    }
    if (options.edgesDrain) {
        for (int x = 0; x < width; x++) {
            outlet(static_cast<size_t>(x));
            outlet(static_cast<size_t>(height - 1) * width + x);
        }
        for (int y = 0; y < height; y++) {
            outlet(static_cast<size_t>(y) * width);
            outlet(static_cast<size_t>(y) * width + width - 1);
        }
    }
    // No sea and no edge: the lowest spot is where the water leaves.
    if (std::all_of(head.begin(), head.end(), [](uint32_t h) { return h == kNone; })) outlet(lowest);

    std::vector<uint32_t> order;
    order.reserve(n);
    for (uint32_t l = 0; l < 65536; l++) {
        while (head[l] != kNone) {
            const uint32_t c = head[l];
            head[l] = next[c];
            if (head[l] == kNone) tail[l] = kNone;
            order.push_back(c);
            if ((order.size() & 0xFFFF) == 0 && cancelled()) return false;
            const int cx = static_cast<int>(c % width), cy = static_cast<int>(c / width);
            for (uint8_t d = 0; d < 8; d++) {
                const int x = cx + kDX[d], y = cy + kDY[d];
                if (x < 0 || y < 0 || x >= width || y >= height) continue;
                const size_t i = static_cast<size_t>(y) * width + x;
                if (from[i] != 0xFF) continue;
                // Water at i flows back the way the flood came: towards c.
                from[i] = static_cast<uint8_t>((d + 4) & 7);
                level[i] = std::max(level[i], static_cast<uint16_t>(l));
                push(i);
            }
        }
    }
    head = {};
    tail = {};
    next = {};

    // Each spot's water, its rain, added into the spot it drains to, from
    // the last reached (the highest) back to the outlets.
    std::vector<float> water(n);
    for (size_t i = 0; i < n; i++) water[i] = px[i * 4 + 2] / 255.0f;
    for (size_t k = order.size(); k-- > 0;) {
        const uint32_t c = order[k];
        const uint8_t d = from[c];
        if (d == kOutlet) continue;
        const size_t to = static_cast<size_t>(static_cast<int>(c / width) + kDY[d]) * width
            + static_cast<size_t>(static_cast<int>(c % width) + kDX[d]);
        water[to] += water[c];
    }
    if (cancelled()) return false;

    // Out: R and G the filled level (high byte first), B the water on a log
    // scale, log(1 + water) / log(1 + n). A stays 255: a texture's alpha may
    // be premultiplied on its way up (Windows), so it carries nothing.
    const double scale = 255.0 / std::log1p(static_cast<double>(n));
    for (size_t i = 0; i < n; i++) {
        const double w = std::min(255.0, std::log1p(static_cast<double>(water[i])) * scale + 0.5);
        px[i * 4] = static_cast<uint8_t>(level[i] >> 8);
        px[i * 4 + 1] = static_cast<uint8_t>(level[i] & 0xFF);
        px[i * 4 + 2] = static_cast<uint8_t>(w);
        px[i * 4 + 3] = 255;
    }
    return true;
}

} // namespace magerie
