#include "imaging/ImagingOps.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <utility>
#include <vector>

// Route (the map generator's roads, docs in the node's README): the cheapest
// way across a cost picture, exact, on the CPU on purpose, a stated exception
// to GPU-first as the drainage is (ImagingDrainage.cpp): a least-cost path is
// a frontier grown in order of cost, one spot at a time, and a GPU relaxation
// needs a pass for every few turns of the path (#1310 measured that kind of
// pass at 0.5 to 29 s).
//
// A* over the 8 neighbours. A step's cost is its length times Base plus the
// mean of the two spots' costs, so Base is what a step costs on free ground:
// raised, the route goes straighter over costly ground. The heuristic is the
// octile distance times Base, never more than the true cost, so the route is
// the cheapest one. A diagonal step may not cut the corner of a wall.
//
// Smooth straightens and rounds what the search found, as a road is laid
// out after its way is known. Two passes, each held to the cost the search
// paid: a straight run replaces a stretch of the route when it touches no
// wall and costs at most smooth x 10% more than the stretch (the search's own
// g gives the stretch's exact price), then each corner is cut a quarter of
// the way along its two sides (Chaikin), one to three times, a corner kept
// where the cut would cost more by the same rule. So the line stays off
// walls, and off water or a hillside priced dear, where the search kept off
// them. Simplified last, to 160 points at most: Path's own cap.

namespace magerie {

namespace {

constexpr float kInf = std::numeric_limits<float>::infinity();
constexpr int kDX[8] = { 1, -1, 0, 0, 1, 1, -1, -1 };
constexpr int kDY[8] = { 0, 0, 1, -1, 1, -1, 1, -1 };
constexpr float kLen[8] = { 1.f, 1.f, 1.f, 1.f, 1.41421356f, 1.41421356f, 1.41421356f, 1.41421356f };
constexpr uint8_t kNoStep = 255;

float Octile(int dx, int dy) {
    const int a = std::abs(dx), b = std::abs(dy);
    return static_cast<float>(std::max(a, b)) + 0.41421356f * static_cast<float>(std::min(a, b));
}

using Pt = std::pair<float, float>;
constexpr size_t kMostSmoothPoints = 160;

Pt Lerp(const Pt& a, const Pt& b, float t) {
    return { a.first + (b.first - a.first) * t, a.second + (b.second - a.second) * t };
}

// Ramer-Douglas-Peucker on [first, last], keeping points further than `tol`
// from the chord.
void Simplify(const std::vector<Pt>& pts, size_t first, size_t last, float tol, std::vector<uint8_t>& keep) {
    if (last <= first + 1) return;
    const float ax = pts[first].first, ay = pts[first].second;
    const float dx = pts[last].first - ax, dy = pts[last].second - ay;
    const float len = std::sqrt(dx * dx + dy * dy);
    float worst = -1;
    size_t at = first;
    for (size_t i = first + 1; i < last; i++) {
        const float px = pts[i].first - ax, py = pts[i].second - ay;
        const float d = len > 0 ? std::fabs(px * dy - py * dx) / len : std::sqrt(px * px + py * py);
        if (d > worst) { worst = d; at = i; }
    }
    if (worst <= tol) return;
    keep[at] = 1;
    Simplify(pts, first, at, tol, keep);
    Simplify(pts, at, last, tol, keep);
}

std::vector<Pt> Simplified(const std::vector<Pt>& pts, float tol) {
    if (pts.size() < 3) return pts;
    std::vector<uint8_t> keep(pts.size(), 0);
    keep.front() = 1;
    keep.back() = 1;
    Simplify(pts, 0, pts.size() - 1, tol, keep);
    std::vector<Pt> out;
    for (size_t i = 0; i < pts.size(); i++) {
        if (keep[i]) out.push_back(pts[i]);
    }
    return out;
}

} // namespace

bool ImagingRoute(const uint8_t* px, int width, int height, const RouteOptions& options,
                  std::vector<float>& points, const std::atomic<bool>* cancel) {
    points.clear();
    if (width <= 0 || height <= 0) return true;
    const size_t n = static_cast<size_t>(width) * static_cast<size_t>(height);
    const auto clampX = [width](int x) { return std::clamp(x, 0, width - 1); };
    const auto clampY = [height](int y) { return std::clamp(y, 0, height - 1); };
    const int sx = clampX(options.startX), sy = clampY(options.startY);
    const int ex = clampX(options.endX), ey = clampY(options.endY);
    const size_t start = static_cast<size_t>(sy) * width + sx;
    const size_t end = static_cast<size_t>(ey) * width + ex;
    const float base = std::max(options.base, 1e-4f);

    const auto cost = [px](size_t i) {
        return static_cast<float>(px[i * 4] * 256 + px[i * 4 + 1]) / 65535.f;
    };
    const auto wall = [px, &options, start, end](size_t i) {
        if (i == start || i == end) return false;
        return static_cast<int32_t>(px[i * 4] * 256 + px[i * 4 + 1]) >= options.block;
    };

    std::vector<float> g(n, kInf);
    std::vector<uint8_t> step(n, kNoStep);
    std::vector<uint8_t> closed(n, 0);
    using Entry = std::pair<float, uint32_t>;
    std::vector<Entry> open;
    const auto later = std::greater<Entry>();
    g[start] = 0;
    open.emplace_back(base * Octile(ex - sx, ey - sy), static_cast<uint32_t>(start));

    size_t popped = 0;
    bool reached = start == end;
    while (!open.empty() && !reached) {
        if ((++popped & 0xFFFF) == 0 && cancel && cancel->load()) return false;
        std::pop_heap(open.begin(), open.end(), later);
        const size_t i = open.back().second;
        open.pop_back();
        if (closed[i]) continue;
        closed[i] = 1;
        if (i == end) { reached = true; break; }
        const int x = static_cast<int>(i % width), y = static_cast<int>(i / width);
        const float ci = cost(i);
        for (int d = 0; d < 8; d++) {
            const int nx = x + kDX[d], ny = y + kDY[d];
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const size_t j = static_cast<size_t>(ny) * width + nx;
            if (closed[j] || wall(j)) continue;
            if (d >= 4 && (wall(static_cast<size_t>(y) * width + nx) || wall(static_cast<size_t>(ny) * width + x))) continue;
            const float gj = g[i] + kLen[d] * (base + 0.5f * (ci + cost(j)));
            if (gj >= g[j]) continue;
            g[j] = gj;
            step[j] = static_cast<uint8_t>(d);
            open.emplace_back(gj + base * Octile(ex - nx, ey - ny), static_cast<uint32_t>(j));
            std::push_heap(open.begin(), open.end(), later);
        }
    }
    if (!reached) return true;   // walled off: no route, an empty list

    // The route back from the end, as pixel centres, with what the search
    // paid to reach each.
    std::vector<Pt> chain;
    std::vector<float> paid;
    for (size_t i = end;;) {
        chain.emplace_back(static_cast<float>(i % width) + 0.5f, static_cast<float>(i / width) + 0.5f);
        paid.push_back(g[i]);
        if (i == start) break;
        const int d = step[i];
        i = static_cast<size_t>(static_cast<int>(i / width) - kDY[d]) * width + static_cast<size_t>(static_cast<int>(i % width) - kDX[d]);
    }
    std::reverse(chain.begin(), chain.end());
    std::reverse(paid.begin(), paid.end());

    std::vector<Pt> route;
    if (options.smooth <= 0.f || chain.size() < 3) {
        route = Simplified(chain, 0.75f);
    } else {
        const float slack = 1.f + 0.1f * std::min(options.smooth, 1.f);
        // A straight run's price, as the search prices a step (base plus the
        // ground, per pixel of length), sampled every quarter pixel; a wall
        // makes it infinite.
        const auto runCost = [&](const Pt& a, const Pt& b) {
            const float dx = b.first - a.first, dy = b.second - a.second;
            const float len = std::sqrt(dx * dx + dy * dy);
            const int samples = std::max(1, static_cast<int>(std::ceil(len * 4.f)));
            float sum = 0;
            for (int k = 0; k < samples; k++) {
                const float t = (static_cast<float>(k) + 0.5f) / static_cast<float>(samples);
                const int x = clampX(static_cast<int>(std::floor(a.first + dx * t)));
                const int y = clampY(static_cast<int>(std::floor(a.second + dy * t)));
                const size_t i = static_cast<size_t>(y) * width + x;
                if (wall(i)) return kInf;
                sum += base + cost(i);
            }
            return sum * len / static_cast<float>(samples);
        };
        // Straight runs: from each kept point, the furthest one along the
        // route a run reaches within the slack. A run that fails 64 points
        // past the last that held stops the look.
        route.push_back(chain.front());
        for (size_t a = 0; a + 1 < chain.size();) {
            if (cancel && cancel->load()) return false;
            size_t best = a + 1;
            for (size_t j = a + 2; j < chain.size() && j - best <= 64; j++) {
                if (runCost(chain[a], chain[j]) <= (paid[j] - paid[a]) * slack) best = j;
            }
            route.push_back(chain[best]);
            a = best;
        }
        // Rounded corners.
        const int rounds = 1 + static_cast<int>(std::lround(std::min(options.smooth, 1.f) * 2.f));
        for (int r = 0; r < rounds && route.size() >= 3; r++) {
            std::vector<Pt> next{ route.front() };
            for (size_t i = 1; i + 1 < route.size(); i++) {
                const Pt a = Lerp(route[i - 1], route[i], 0.75f);
                const Pt b = Lerp(route[i], route[i + 1], 0.25f);
                next.push_back(a);
                if (runCost(a, b) > (runCost(a, route[i]) + runCost(route[i], b)) * slack) next.push_back(route[i]);
                next.push_back(b);
            }
            next.push_back(route.back());
            route = std::move(next);
        }
        float tol = 0.25f;
        route = Simplified(route, tol);
        while (route.size() > kMostSmoothPoints) {
            tol *= 1.5f;
            route = Simplified(route, tol);
        }
    }
    for (const Pt& p : route) {
        points.push_back(p.first);
        points.push_back(p.second);
    }
    return true;
}

} // namespace magerie
