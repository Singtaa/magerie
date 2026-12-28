// BuildScatterInstances: computeScatterPlacements + flattenScatterInstances
// line for line. Every value is computed in doubles in the JS order and
// rounded to float once on store, as a Float32Array stores it. Built with
// -ffp-contract=off (CMakeLists.txt): a fused multiply-add rounds once where
// JS rounds twice.

#include "renderer/ScatterLayout.h"
#include "JsMath.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <memory>

namespace magerie {

namespace {

constexpr int kFloats = 16;
constexpr double kDegToRad = 3.141592653589793 / 180;   // Math.PI / 180

// mulberry32((seed * salt) ^ ((idx + 1) * 0x9E3779B1)): each copy's own
// stream for one property. JS multiplies in doubles, then ToInt32s each side.
jsmath::Mulberry32 CopyStream(double seed, double salt, int idx) {
    const int32_t a = jsmath::ToInt32(seed * salt);
    const int32_t b = jsmath::ToInt32((static_cast<double>(idx) + 1) * 2654435761.0);
    return jsmath::Mulberry32(static_cast<uint32_t>(a ^ b));
}

struct Placement {
    double cx, cy, scale, rotation, opacity;
    int idx;
};

// spacingField in core.ts: the copies kept so far, bucketed by cells at least
// the spacing wide (at most 1024 a side), the 3 x 3 around a spot read.
class SpacingField {
public:
    SpacingField(int outW, int outH, double minPx, bool wraps)
        : w_(outW), h_(outH), wraps_(wraps), min2_(minPx * minPx) {
        cell_ = std::max(minPx, static_cast<double>(std::max(outW, outH)) / 1024);
        cols_ = std::max(1, static_cast<int>(std::ceil(outW / cell_)));
        rows_ = std::max(1, static_cast<int>(std::ceil(outH / cell_)));
        head_.assign(static_cast<size_t>(cols_) * rows_, -1);
    }

    bool Free(double x, double y) const {
        const int cx = CellOf(x, cols_), cy = CellOf(y, rows_);
        for (int oy = -1; oy <= 1; oy++) {
            int gy = cy + oy;
            if (wraps_) gy = (gy + rows_) % rows_;
            else if (gy < 0 || gy >= rows_) continue;
            for (int ox = -1; ox <= 1; ox++) {
                int gx = cx + ox;
                if (wraps_) gx = (gx + cols_) % cols_;
                else if (gx < 0 || gx >= cols_) continue;
                for (int k = head_[static_cast<size_t>(gy) * cols_ + gx]; k >= 0; k = next_[k]) {
                    double dx = std::abs(xs_[k] - x), dy = std::abs(ys_[k] - y);
                    if (wraps_) {
                        dx = std::min(dx, w_ - dx);
                        dy = std::min(dy, h_ - dy);
                    }
                    if (dx * dx + dy * dy < min2_) return false;
                }
            }
        }
        return true;
    }

    void Add(double x, double y) {
        const size_t c = static_cast<size_t>(CellOf(y, rows_)) * cols_ + CellOf(x, cols_);
        next_.push_back(head_[c]);
        head_[c] = static_cast<int>(xs_.size());
        xs_.push_back(x);
        ys_.push_back(y);
    }

private:
    int CellOf(double v, int n) const {
        return std::min(n - 1, std::max(0, static_cast<int>(std::floor(v / cell_))));
    }

    double w_, h_;
    bool wraps_;
    double min2_, cell_ = 1;
    int cols_ = 1, rows_ = 1;
    std::vector<int> head_, next_;
    std::vector<double> xs_, ys_;
};

}  // namespace

std::vector<float> BuildScatterInstances(const ScatterLayout& L, int outW, int outH) {
    std::vector<Placement> placements;
    jsmath::Mulberry32 rand(static_cast<uint32_t>(jsmath::ToInt32(L.seed)));
    const double rotationBase = L.rotationCentred ? -0.5 * L.rotationRange : 0;
    auto draw = [&](double cx, double cy, int idx) -> Placement {
        const double scale = L.scaleMin + rand.Next() * (L.scaleMax - L.scaleMin);
        const double rotation = (rotationBase + rand.Next() * L.rotationRange) * kDegToRad;
        const double opacity = L.opacityMin + rand.Next() * (L.opacityMax - L.opacityMin);
        return { cx, cy, scale, rotation, opacity, idx };
    };
    if (L.grid) {
        const double cellW = static_cast<double>(outW) / L.gridX;
        const double cellH = static_cast<double>(outH) / L.gridY;
        placements.reserve(static_cast<size_t>(L.gridX) * L.gridY);
        for (int gy = 0; gy < L.gridY; gy++) {
            for (int gx = 0; gx < L.gridX; gx++) {
                const double baseCx = (gx + 0.5) * cellW;
                const double baseCy = (gy + 0.5) * cellH;
                const double jx = (rand.Next() - 0.5) * 2 * L.jitter * (cellW * 0.5);
                const double jy = (rand.Next() - 0.5) * 2 * L.jitter * (cellH * 0.5);
                placements.push_back(draw(baseCx + jx, baseCy + jy, static_cast<int>(placements.size())));
            }
        }
    } else {
        placements.reserve(static_cast<size_t>(std::max(0, L.count)));
        const double minPx = L.spacing * std::max(outW, outH);
        std::unique_ptr<SpacingField> field;
        if (minPx > 0) field = std::make_unique<SpacingField>(outW, outH, minPx, L.spacingWraps);
        for (int n = 0; n < L.count; n++) {
            const double cx = rand.Next() * outW;
            const double cy = rand.Next() * outH;
            Placement p = draw(cx, cy, n);
            if (field) {
                // Its own place first, then tries from its own stream; no
                // room and it is dropped.
                if (!field->Free(p.cx, p.cy)) {
                    jsmath::Mulberry32 tries = CopyStream(L.seed, 0x3C6E, n);
                    bool found = false;
                    for (int t = 1; t < kScatterSpacingTries && !found; t++) {
                        p.cx = tries.Next() * outW;
                        p.cy = tries.Next() * outH;
                        found = field->Free(p.cx, p.cy);
                    }
                    if (!found) continue;
                }
                field->Add(p.cx, p.cy);
            }
            placements.push_back(p);
        }
    }

    const bool soft = !(L.softnessMax <= 0 && L.softnessMin <= 0);
    const int cells = L.atlasCols * L.atlasRows;
    std::vector<float> flat(placements.size() * kFloats, 0.0f);
    for (size_t i = 0; i < placements.size(); i++) {
        const Placement& p = placements[i];
        const int idx = p.idx;
        float* o = flat.data() + i * kFloats;
        // instanceColor: one draw thrown away, then three bytes.
        jsmath::Mulberry32 color = CopyStream(L.seed, 0xF3A1, idx);
        color.Next();
        const double ir = std::floor(color.Next() * 256);
        const double ig = std::floor(color.Next() * 256);
        const double ib = std::floor(color.Next() * 256);
        o[0] = static_cast<float>(p.cx);
        o[1] = static_cast<float>(p.cy);
        o[2] = static_cast<float>(p.scale);
        o[3] = static_cast<float>(p.rotation);
        o[4] = static_cast<float>(p.opacity);
        o[5] = static_cast<float>(ir / 255);
        o[6] = static_cast<float>(ig / 255);
        o[7] = static_cast<float>(ib / 255);
        o[8] = static_cast<float>(p.scale);
        o[9] = o[10] = o[11] = 1.0f;
        o[12] = soft ? static_cast<float>(L.softnessMin + CopyStream(L.seed, 0x2F6B, idx).Next() * (L.softnessMax - L.softnessMin)) : 0.0f;
        o[13] = static_cast<float>(CopyStream(L.seed, 0x5BD1, idx).Next());
        if (cells > 1) {
            const double r = CopyStream(L.seed, 0x7A3D, idx).Next();
            o[14] = static_cast<float>(std::min<double>(cells - 1, std::floor(r * cells)));
        }
    }
    return flat;
}

}  // namespace magerie
