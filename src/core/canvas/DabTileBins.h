#pragma once

// Tile binning for the fused dab-stamp batch (#767 finding 11), shared by the
// Metal and D3D11 renderers. Spec: docs/brush-stamp-batch.md.
//
// A batch's dabs are stamped in ONE dispatch over the union of their regions,
// in kFusedDabTile x kFusedDabTile threadgroups. The union rect is cut into
// BIN tiles of binTile x binTile pixels; every bin carries the indices of the
// dabs whose region touches it, in batch order, so a thread applies exactly
// the dabs that can reach its pixel, in the order the per-dab path would have
// stamped them.
//
// The bin tile scales with the batch's largest dab (FusedBinTile): a dab adds
// one entry per bin it touches, so a fixed 16 px bin made binning cost grow
// with the dab's AREA (a size-200 dab touched ~700 bins, ~3.6 ms a frame on
// the CPU). With the bin at least a quarter of the largest dab's extent, a dab
// touches at most ~25 bins at any size. The result is byte-identical for any
// bin size: a thread still meets every dab that can reach its pixel, in batch
// order, and skips the rest by the single-dab footprint test.
//
// Each dab's region is the single-dab dispatch region of the calling
// platform (the two renderers compute it differently); this header only bins.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace magerie {

// == the fused kernels' threadgroup edge (numthreads in MSL dispatch and HLSL).
inline constexpr int kFusedDabTile = 16;
// The largest bin tile: past it a bin's few extra dab entries cost less than
// more threads looping over dabs that miss their pixel.
inline constexpr int kFusedBinTileMax = 256;

// Half-open pixel rect [minX, maxX) x [minY, maxY), non-empty.
struct FusedDabRect {
    int minX, minY, maxX, maxY;
};

struct FusedDabBins {
    int originX = 0, originY = 0;   // union rect origin, in target pixels
    int regionW = 0, regionH = 0;   // union rect size
    int binTile = kFusedDabTile;    // bin edge in pixels (FusedBinTile)
    int tilesX = 0, tilesY = 0;     // bin grid, in bins
    int groupsX = 0, groupsY = 0;   // dispatch grid, in kFusedDabTile groups
    // Per bin, row-major: (offset, count) into tileDabs.
    std::vector<uint32_t> ranges;
    // Dab indices (into the rects passed to BinFusedDabs), batch order within
    // a tile. Never empty, so it can always back a GPU buffer.
    std::vector<uint32_t> tileDabs;
};

// The fused kernels' work, counted for tests and benches (#770,
// js/tests/bench/stroke-engine-ab.bench.tsx). A fused thread loops over its
// bin's dabs, so a batch's work is the sum over its non-empty bins of (the
// bin's pixels inside the region) x (the bin's dabs): the same count on Metal
// and D3D11, and independent of the GPU's clock, which GPU milliseconds are
// not (a power-capped GPU clocks down when it is kept busier). Off by default:
// BinFusedDabs pays one predictable branch. Main thread only.
struct FusedDabWorkStats {
    uint64_t batches = 0;
    uint64_t dabs = 0;
    double iterations = 0;     // the kernels' thread-dab loop trips
    double regionPixels = 0;   // the dispatched union rects' area
    int maxBinTile = 0;
};

class FusedDabWork {
public:
    static bool On() { return s_on; }

    // Turn the count on or off; either way it restarts at zero.
    static void Enable(bool on) {
        s_on = on;
        s_stats = {};
    }

    // The counts so far; they restart at zero.
    static FusedDabWorkStats Take() {
        const FusedDabWorkStats out = s_stats;
        s_stats = {};
        return out;
    }

    static void Add(const FusedDabBins& b, size_t dabs) {
        s_stats.batches++;
        s_stats.dabs += dabs;
        s_stats.regionPixels += static_cast<double>(b.regionW) * b.regionH;
        s_stats.maxBinTile = std::max(s_stats.maxBinTile, b.binTile);
        for (int ty = 0; ty < b.tilesY; ty++) {
            const int h = std::min(b.binTile, b.regionH - ty * b.binTile);
            for (int tx = 0; tx < b.tilesX; tx++) {
                const uint32_t n = b.ranges[(static_cast<size_t>(ty) * b.tilesX + tx) * 2 + 1];
                if (n) s_stats.iterations += static_cast<double>(std::min(b.binTile, b.regionW - tx * b.binTile)) * h * n;
            }
        }
    }

private:
    static inline bool s_on = false;
    static inline FusedDabWorkStats s_stats;
};

// The bin edge for a batch: the smallest power of two from kFusedDabTile up
// to kFusedBinTileMax at which the batch's largest dab region spans at most
// four bins across.
inline int FusedBinTile(const std::vector<FusedDabRect>& rects) {
    int extent = 0;
    for (const FusedDabRect& r : rects)
        extent = std::max(extent, std::max(r.maxX - r.minX, r.maxY - r.minY));
    int tile = kFusedDabTile;
    while (tile < kFusedBinTileMax && tile * 4 < extent) tile *= 2;
    return tile;
}

// `rects` must be non-empty and every rect non-empty.
inline FusedDabBins BinFusedDabs(const std::vector<FusedDabRect>& rects) {
    FusedDabBins b;
    int uMinX = rects[0].minX, uMinY = rects[0].minY;
    int uMaxX = rects[0].maxX, uMaxY = rects[0].maxY;
    for (const FusedDabRect& r : rects) {
        uMinX = std::min(uMinX, r.minX);
        uMinY = std::min(uMinY, r.minY);
        uMaxX = std::max(uMaxX, r.maxX);
        uMaxY = std::max(uMaxY, r.maxY);
    }
    b.originX = uMinX;
    b.originY = uMinY;
    b.regionW = uMaxX - uMinX;
    b.regionH = uMaxY - uMinY;
    b.binTile = FusedBinTile(rects);
    b.tilesX = (b.regionW + b.binTile - 1) / b.binTile;
    b.tilesY = (b.regionH + b.binTile - 1) / b.binTile;
    b.groupsX = (b.regionW + kFusedDabTile - 1) / kFusedDabTile;
    b.groupsY = (b.regionH + kFusedDabTile - 1) / kFusedDabTile;
    const size_t tiles = static_cast<size_t>(b.tilesX) * b.tilesY;
    b.ranges.assign(tiles * 2, 0);

    auto forEachTile = [&](const FusedDabRect& r, auto&& fn) {
        const int tx0 = (r.minX - uMinX) / b.binTile;
        const int tx1 = (r.maxX - 1 - uMinX) / b.binTile;
        const int ty0 = (r.minY - uMinY) / b.binTile;
        const int ty1 = (r.maxY - 1 - uMinY) / b.binTile;
        for (int ty = ty0; ty <= ty1; ty++)
            for (int tx = tx0; tx <= tx1; tx++)
                fn(static_cast<size_t>(ty) * b.tilesX + tx);
    };
    for (const FusedDabRect& r : rects) {
        forEachTile(r, [&](size_t t) { b.ranges[t * 2 + 1]++; });
    }
    uint32_t offset = 0;
    for (size_t t = 0; t < tiles; t++) {
        b.ranges[t * 2] = offset;
        offset += b.ranges[t * 2 + 1];
        b.ranges[t * 2 + 1] = 0;   // refilled below as the write cursor
    }
    b.tileDabs.assign(std::max<uint32_t>(offset, 1), 0);
    for (size_t d = 0; d < rects.size(); d++) {
        forEachTile(rects[d], [&](size_t t) {
            b.tileDabs[b.ranges[t * 2] + b.ranges[t * 2 + 1]++] = static_cast<uint32_t>(d);
        });
    }
    if (FusedDabWork::On()) FusedDabWork::Add(b, rects.size());
    return b;
}

}  // namespace magerie
