// LassoMask — native rasterizer + Marching Squares boundary tracer.
//
// Mirrors the JS implementation in js/src/lasso/{polygonRasterize,
// marchingSquares}.ts so output polylines match within rounding. The
// algorithm:
//
//   1. For each op, scanline-fill its polygon into a temp Uint8 buffer
//      (2× supersampled for AA), then composite into the running mask
//      per the op's type (replace/union/subtract/intersect).
//   2. Walk the mask's (W-1)×(H-1) cells with Marching Squares; emit
//      sub-pixel-accurate boundary segments via linear interpolation
//      between corner alpha samples.
//   3. Chain segments endpoint-to-endpoint into closed polylines using a
//      packed-int hash key for O(1) lookup.

#include "lasso/LassoMask.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <unordered_map>

namespace magerie {

namespace {

constexpr float kSubLo = 0.25f;
constexpr float kSubHi = 0.75f;
constexpr uint8_t kThreshold = 128;

// Off only in tests: every pixel then takes the per-pixel walk, the
// reference the run fill must match byte for byte (#1077).
bool gRunFill = true;

struct Edge {
    float yMin, yMax;
    float xAtMin;
    float slope;
};

// Rasterize one polygon into `out` (every pixel written): the w x h window
// of mask pixels whose top-left is mask pixel (x0, y0).
void RasterizePolygonInto(
    const float* polyX, const float* polyY, int polyN,
    float originX, float originY, float pxPerUnit,
    int x0, int y0, int w, int h,
    uint8_t* out,
    std::vector<Edge>& edgeScratch,
    std::vector<float>& crossings0,
    std::vector<float>& crossings1
) {
    edgeScratch.clear();
    edgeScratch.reserve((size_t)polyN);
    for (int i = 0; i < polyN; i++) {
        int j = (i + 1) % polyN;
        float x1 = (polyX[i] - originX) * pxPerUnit;
        float y1 = (polyY[i] - originY) * pxPerUnit;
        float x2 = (polyX[j] - originX) * pxPerUnit;
        float y2 = (polyY[j] - originY) * pxPerUnit;
        if (y1 == y2) continue;
        Edge e;
        if (y1 < y2) { e.yMin = y1; e.yMax = y2; e.xAtMin = x1; }
        else         { e.yMin = y2; e.yMax = y1; e.xAtMin = x2; }
        e.slope = (x2 - x1) / (y2 - y1);
        edgeScratch.push_back(e);
    }

    const bool runFill = gRunFill && x0 > -(1 << 22) && x0 + w < (1 << 22);

    // A window computes every pixel from the same mask coordinates the whole
    // mask would (each row's crossings, the parity walk from the left, which
    // has consumed the same crossings by the window's first column), so it
    // is byte-for-byte that rect of the whole mask (#452).
    for (int row = 0; row < h; row++) {
        const int y = y0 + row;
        crossings0.clear();
        crossings1.clear();
        float yA = (float)y + kSubLo;
        float yB = (float)y + kSubHi;
        for (const auto& e : edgeScratch) {
            if (yA >= e.yMin && yA < e.yMax)
                crossings0.push_back(e.xAtMin + (yA - e.yMin) * e.slope);
            if (yB >= e.yMin && yB < e.yMax)
                crossings1.push_back(e.xAtMin + (yB - e.yMin) * e.slope);
        }
        std::sort(crossings0.begin(), crossings0.end());
        std::sort(crossings1.begin(), crossings1.end());

        size_t i0 = 0, i1 = 0;
        bool inside0 = false, inside1 = false;
        size_t rowOffset = (size_t)row * (size_t)w;

        for (int col = 0; col < w; col++) {
            const int x = x0 + col;
            // A run of pixels whose right sample point passes no pending
            // crossing keeps the state it enters with, so it is one value
            // (#1077: a canvas-sized clip is mostly interior). A crossing c
            // is consumed at the first x with c < x + kSubHi; below 2^22 that
            // sum is exact in float, so the x is floor(c - kSubHi) + 1 in
            // double. A NaN head is never consumed: the walk handles it.
            if (runFill) {
                const double n0 = i0 < crossings0.size() ? crossings0[i0] : HUGE_VAL;
                const double n1 = i1 < crossings1.size() ? crossings1[i1] : HUGE_VAL;
                int runEnd = col;
                if (n0 == n0 && n1 == n1) {
                    const double firstX = std::floor(std::min(n0, n1) - (double)kSubHi) + 1.0;
                    if (firstX >= (double)(x0 + w)) runEnd = w;
                    else if (firstX > (double)x) runEnd = (int)firstX - x0;
                }
                if (runEnd > col) {
                    const int v = (inside0 ? 2 : 0) + (inside1 ? 2 : 0);
                    std::memset(out + rowOffset + (size_t)col, (v * 255 + 2) >> 2, (size_t)(runEnd - col));
                    col = runEnd - 1;
                    continue;
                }
            }
            float xLo = (float)x + kSubLo;
            float xHi = (float)x + kSubHi;
            while (i0 < crossings0.size() && crossings0[i0] < xLo) { inside0 = !inside0; i0++; }
            int a = inside0 ? 1 : 0;
            while (i0 < crossings0.size() && crossings0[i0] < xHi) { inside0 = !inside0; i0++; }
            int b = inside0 ? 1 : 0;
            while (i1 < crossings1.size() && crossings1[i1] < xLo) { inside1 = !inside1; i1++; }
            int c = inside1 ? 1 : 0;
            while (i1 < crossings1.size() && crossings1[i1] < xHi) { inside1 = !inside1; i1++; }
            int d = inside1 ? 1 : 0;

            out[rowOffset + (size_t)col] = (uint8_t)(((a + b + c + d) * 255 + 2) >> 2);
        }
    }
}

void Composite(uint8_t* dst, const uint8_t* src, size_t n, LassoOpType op) {
    switch (op) {
        case LassoOpType::Replace:
            std::memcpy(dst, src, n);
            break;
        case LassoOpType::Union:
            for (size_t i = 0; i < n; i++)
                if (src[i] > dst[i]) dst[i] = src[i];
            break;
        case LassoOpType::Subtract:
            for (size_t i = 0; i < n; i++) {
                int v = (int)dst[i] - (int)src[i];
                dst[i] = v < 0 ? 0 : (uint8_t)v;
            }
            break;
        case LassoOpType::Intersect:
            for (size_t i = 0; i < n; i++)
                if (src[i] < dst[i]) dst[i] = src[i];
            break;
        case LassoOpType::Xor:
            // Exact for the binary interior, |a - b| on the AA fringe (the
            // standard coverage approximation of symmetric difference).
            for (size_t i = 0; i < n; i++) {
                int v = (int)dst[i] - (int)src[i];
                dst[i] = (uint8_t)(v < 0 ? -v : v);
            }
            break;
    }
}

// Marching Squares cell segment endpoint.
struct Segment {
    float ax, ay;
    float bx, by;
};

// Inlined linear-interp helper. low/high are corner alpha samples (0..255);
// returns t in [0,1] where lerp(low, high, t) == kThreshold. If both
// corners coincide we shouldn't reach this case (cell would be all-in or
// all-out), but guard anyway so we never divide by zero.
inline float CrossingT(int low, int high) {
    if (low == high) return 0.5f;
    return (float)(kThreshold - low) / (float)(high - low);
}

void CollectSegments(const uint8_t* mask, int w, int h,
                     std::vector<Segment>& out) {
    if (w < 2 || h < 2) return;
    // Empirically ~5% of cells emit segments for typical selection masks;
    // reserve up front to avoid repeated vector growth.
    out.reserve((size_t)((w - 1) * (h - 1) / 20));

    for (int cy = 0; cy < h - 1; cy++) {
        size_t rowOffset = (size_t)cy * (size_t)w;
        size_t nextRowOffset = (size_t)(cy + 1) * (size_t)w;
        float fcy = (float)cy;
        for (int cx = 0; cx < w - 1; cx++) {
            int tl = mask[rowOffset + (size_t)cx];
            int tr = mask[rowOffset + (size_t)cx + 1];
            int br = mask[nextRowOffset + (size_t)cx + 1];
            int bl = mask[nextRowOffset + (size_t)cx];
            int code =
                (tl >= kThreshold ? 1 : 0) |
                (tr >= kThreshold ? 2 : 0) |
                (br >= kThreshold ? 4 : 0) |
                (bl >= kThreshold ? 8 : 0);
            if (code == 0 || code == 15) continue;

            float fcx = (float)cx;

            switch (code) {
                case 1: {
                    float tx = fcx + CrossingT(tl, tr);
                    float ly = fcy + CrossingT(tl, bl);
                    out.push_back({tx, fcy, fcx, ly});
                    break;
                }
                case 2: {
                    float ry = fcy + CrossingT(tr, br);
                    float tx = fcx + CrossingT(tl, tr);
                    out.push_back({fcx + 1.0f, ry, tx, fcy});
                    break;
                }
                case 3: {
                    float ry = fcy + CrossingT(tr, br);
                    float ly = fcy + CrossingT(tl, bl);
                    out.push_back({fcx + 1.0f, ry, fcx, ly});
                    break;
                }
                case 4: {
                    float bx = fcx + CrossingT(bl, br);
                    float ry = fcy + CrossingT(tr, br);
                    out.push_back({bx, fcy + 1.0f, fcx + 1.0f, ry});
                    break;
                }
                case 5: {
                    // Saddle: TL+BR inside, TR+BL outside.
                    float tx = fcx + CrossingT(tl, tr);
                    float ry = fcy + CrossingT(tr, br);
                    float bx = fcx + CrossingT(bl, br);
                    float ly = fcy + CrossingT(tl, bl);
                    bool centerInside = ((tl + tr + br + bl) >> 2) >= kThreshold;
                    if (centerInside) {
                        out.push_back({tx, fcy, fcx + 1.0f, ry});
                        out.push_back({bx, fcy + 1.0f, fcx, ly});
                    } else {
                        out.push_back({tx, fcy, fcx, ly});
                        out.push_back({bx, fcy + 1.0f, fcx + 1.0f, ry});
                    }
                    break;
                }
                case 6: {
                    float bx = fcx + CrossingT(bl, br);
                    float tx = fcx + CrossingT(tl, tr);
                    out.push_back({bx, fcy + 1.0f, tx, fcy});
                    break;
                }
                case 7: {
                    float bx = fcx + CrossingT(bl, br);
                    float ly = fcy + CrossingT(tl, bl);
                    out.push_back({bx, fcy + 1.0f, fcx, ly});
                    break;
                }
                case 8: {
                    float ly = fcy + CrossingT(tl, bl);
                    float bx = fcx + CrossingT(bl, br);
                    out.push_back({fcx, ly, bx, fcy + 1.0f});
                    break;
                }
                case 9: {
                    float tx = fcx + CrossingT(tl, tr);
                    float bx = fcx + CrossingT(bl, br);
                    out.push_back({tx, fcy, bx, fcy + 1.0f});
                    break;
                }
                case 10: {
                    // Other saddle: TR+BL inside, TL+BR outside.
                    float tx = fcx + CrossingT(tl, tr);
                    float ry = fcy + CrossingT(tr, br);
                    float bx = fcx + CrossingT(bl, br);
                    float ly = fcy + CrossingT(tl, bl);
                    bool centerInside = ((tl + tr + br + bl) >> 2) >= kThreshold;
                    if (centerInside) {
                        out.push_back({fcx + 1.0f, ry, bx, fcy + 1.0f});
                        out.push_back({fcx, ly, tx, fcy});
                    } else {
                        out.push_back({fcx + 1.0f, ry, tx, fcy});
                        out.push_back({fcx, ly, bx, fcy + 1.0f});
                    }
                    break;
                }
                case 11: {
                    float ry = fcy + CrossingT(tr, br);
                    float bx = fcx + CrossingT(bl, br);
                    out.push_back({fcx + 1.0f, ry, bx, fcy + 1.0f});
                    break;
                }
                case 12: {
                    float ly = fcy + CrossingT(tl, bl);
                    float ry = fcy + CrossingT(tr, br);
                    out.push_back({fcx, ly, fcx + 1.0f, ry});
                    break;
                }
                case 13: {
                    float tx = fcx + CrossingT(tl, tr);
                    float ry = fcy + CrossingT(tr, br);
                    out.push_back({tx, fcy, fcx + 1.0f, ry});
                    break;
                }
                case 14: {
                    float ly = fcy + CrossingT(tl, bl);
                    float tx = fcx + CrossingT(tl, tr);
                    out.push_back({fcx, ly, tx, fcy});
                    break;
                }
            }
        }
    }
}

// Quantize a (x, y) pair to a packed integer key. Marching Squares produces
// crossings exactly on integer cell edges or at lerp positions along them;
// 0.001-unit quantization absorbs floating-point drift while keeping
// neighboring distinct edges distinct.
inline int64_t KeyOf(float x, float y) {
    int64_t qx = (int64_t)(x * 1000.0f);
    int64_t qy = (int64_t)(y * 1000.0f);
    return qx * (int64_t)16777216 + qy;
}

void ChainSegments(const std::vector<Segment>& segments,
                   std::vector<LassoPolyline>& out) {
    if (segments.empty()) return;

    // Most endpoints touch exactly two segments. The vector inside the map
    // typically holds 1-2 ints — small but variable.
    std::unordered_map<int64_t, std::vector<int>> endpointMap;
    endpointMap.reserve(segments.size());
    for (size_t i = 0; i < segments.size(); i++) {
        const auto& s = segments[i];
        endpointMap[KeyOf(s.ax, s.ay)].push_back((int)i);
        endpointMap[KeyOf(s.bx, s.by)].push_back((int)i);
    }

    std::vector<uint8_t> used(segments.size(), 0);

    for (size_t startIdx = 0; startIdx < segments.size(); startIdx++) {
        if (used[startIdx]) continue;
        used[startIdx] = 1;

        LassoPolyline poly;
        poly.x.push_back(segments[startIdx].ax);
        poly.y.push_back(segments[startIdx].ay);
        poly.x.push_back(segments[startIdx].bx);
        poly.y.push_back(segments[startIdx].by);

        int64_t startKey = KeyOf(segments[startIdx].ax, segments[startIdx].ay);
        int64_t prevEndKey = KeyOf(segments[startIdx].bx, segments[startIdx].by);

        while (true) {
            auto it = endpointMap.find(prevEndKey);
            if (it == endpointMap.end()) break;
            int next = -1;
            for (int idx : it->second) {
                if (!used[idx]) { next = idx; break; }
            }
            if (next < 0) break;
            used[next] = 1;
            const auto& seg = segments[next];
            int64_t segAKey = KeyOf(seg.ax, seg.ay);
            float endX, endY;
            if (segAKey == prevEndKey) { endX = seg.bx; endY = seg.by; }
            else                       { endX = seg.ax; endY = seg.ay; }
            int64_t endKey = KeyOf(endX, endY);
            if (endKey == startKey) break;  // closed the loop
            poly.x.push_back(endX);
            poly.y.push_back(endY);
            prevEndKey = endKey;
        }

        if (poly.x.size() >= 3) {
            out.push_back(std::move(poly));
        }
    }
}

} // anonymous namespace

void LassoMask::SetRunFillForTests(bool on) {
    gRunFill = on;
}

std::vector<uint8_t> LassoMask::Rasterize(
    const std::vector<LassoOp>& ops,
    float originX, float originY,
    float pxPerUnit,
    int w, int h,
    const std::vector<LassoClipPolygon>& clipPolygons,
    int winX, int winY
) {
    size_t pixels = (size_t)w * (size_t)h;
    std::vector<uint8_t> mask(pixels, 0);
    if (w <= 0 || h <= 0) return mask;
    if (ops.empty()) return mask;

    // Sized on first use: a lone replace op (a clip, a plain fill) writes
    // straight into the mask, which is what copying it in would give.
    std::vector<uint8_t> tmp;

    // Reusable scratch buffers — passed into RasterizePolygonInto so the
    // per-op cost is zero allocations once steady-state.
    std::vector<Edge> edgeScratch;
    std::vector<float> crossings0;
    std::vector<float> crossings1;

    for (const auto& op : ops) {
        if (op.polygonX.size() < 3) continue;
        const bool direct = op.type == LassoOpType::Replace;
        if (!direct && tmp.empty()) tmp.resize(pixels);
        RasterizePolygonInto(
            op.polygonX.data(), op.polygonY.data(), (int)op.polygonX.size(),
            originX, originY, pxPerUnit,
            winX, winY, w, h, direct ? mask.data() : tmp.data(),
            edgeScratch, crossings0, crossings1
        );
        if (!direct) Composite(mask.data(), tmp.data(), pixels, op.type);
    }

    // Optional clipping pass: AND the user mask with the rasterized union
    // of clipPolygons. Used by lasso resolution to constrain selections
    // to the visible footprint of the on-screen Image nodes — pixels
    // outside any node should never become selected.
    if (!clipPolygons.empty()) {
        if (tmp.empty()) tmp.resize(pixels);
        std::vector<uint8_t> clipMask(pixels, 0);
        bool anyValid = false;
        for (const auto& cp : clipPolygons) {
            if (cp.x.size() < 3) continue;
            RasterizePolygonInto(
                cp.x.data(), cp.y.data(), (int)cp.x.size(),
                originX, originY, pxPerUnit,
                winX, winY, w, h, tmp.data(),
                edgeScratch, crossings0, crossings1
            );
            // Union: clipMask = max(clipMask, tmp)
            for (size_t i = 0; i < pixels; i++) {
                if (tmp[i] > clipMask[i]) clipMask[i] = tmp[i];
            }
            anyValid = true;
        }
        if (anyValid) {
            // mask = min(mask, clipMask) — AND in alpha terms
            for (size_t i = 0; i < pixels; i++) {
                if (clipMask[i] < mask[i]) mask[i] = clipMask[i];
            }
        } else {
            // clipPolygons was provided but all entries were degenerate;
            // treat as "nothing visible" → empty mask.
            std::fill(mask.begin(), mask.end(), 0);
        }
    }

    return mask;
}

std::vector<LassoPolyline> LassoMask::RasterizeAndTrace(
    const std::vector<LassoOp>& ops,
    const LassoBbox& bbox,
    float pxPerUnit,
    const std::vector<LassoClipPolygon>& clipPolygons
) {
    // 1px world-unit margin so AA edges don't clip at mask boundary.
    float margin = 1.0f / pxPerUnit;
    float originX = bbox.minX - margin;
    float originY = bbox.minY - margin;
    int w = std::max(1, (int)std::ceil((bbox.maxX - bbox.minX + 2.0f * margin) * pxPerUnit));
    int h = std::max(1, (int)std::ceil((bbox.maxY - bbox.minY + 2.0f * margin) * pxPerUnit));

    std::vector<uint8_t> mask = Rasterize(ops, originX, originY, pxPerUnit, w, h, clipPolygons);

    std::vector<Segment> segments;
    CollectSegments(mask.data(), w, h, segments);

    std::vector<LassoPolyline> polylines;
    ChainSegments(segments, polylines);
    return polylines;
}

} // namespace magerie
