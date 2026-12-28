#include "mesh/MeshUVView.h"

#include <algorithm>
#include <cmath>
#include <set>
#include <utility>

namespace magerie::mesh {

namespace {

// View-space unit normals that set the mesh pass's k (MeshView.h): the
// light's own direction (k clamps to 1, the picture as it is) and one the
// light misses (k about 0.39).
const float kLit[3] = {-0.4502f, 0.6003f, 0.6603f};
const float kDim[3] = {0.4502f, -0.6003f, 0.6603f};

void Corner(MeshDrawList& out, float u, float v, float z, const float n[3], float ink) {
    out.surface.insert(out.surface.end(), {u, v, z, n[0], n[1], n[2], ink, 0.0f});
    out.uvs.push_back(u);
    out.uvs.push_back(v);
}

bool Inside(const float* a, const float* b, const float* c, const float* p) {
    auto side = [](const float* s, const float* t, const float* q) {
        return static_cast<double>(t[0] - s[0]) * (q[1] - s[1]) - static_cast<double>(t[1] - s[1]) * (q[0] - s[0]);
    };
    return side(a, b, p) >= 0 && side(b, c, p) >= 0 && side(c, a, p) >= 0;
}

// Ear clipping of a counter-clockwise polygon (corner numbers into `p`, two
// floats each); a fan when no ear is found.
void Ears(const std::vector<float>& p, std::vector<uint32_t> idx, std::vector<uint32_t>& out) {
    auto at = [&](uint32_t i) { return &p[static_cast<size_t>(i) * 2]; };
    auto cross = [&](uint32_t a, uint32_t b, uint32_t c) {
        return static_cast<double>(at(b)[0] - at(a)[0]) * (at(c)[1] - at(a)[1]) - static_cast<double>(at(b)[1] - at(a)[1]) * (at(c)[0] - at(a)[0]);
    };
    size_t guard = 0;
    const size_t limit = idx.size() * idx.size();
    while (idx.size() > 3 && guard++ < limit) {
        bool clipped = false;
        for (size_t i = 0; i < idx.size(); ++i) {
            const uint32_t a = idx[(i + idx.size() - 1) % idx.size()], b = idx[i], c = idx[(i + 1) % idx.size()];
            if (cross(a, b, c) <= 0) continue;
            bool blocked = false;
            for (uint32_t k : idx) {
                if (k != a && k != b && k != c && Inside(at(a), at(b), at(c), at(k))) {
                    blocked = true;
                    break;
                }
            }
            if (blocked) continue;
            out.insert(out.end(), {a, b, c});
            idx.erase(idx.begin() + static_cast<std::ptrdiff_t>(i));
            clipped = true;
            break;
        }
        if (!clipped) break;
    }
    for (size_t i = 1; i + 1 < idx.size(); ++i) out.insert(out.end(), {idx[0], idx[i], idx[i + 1]});
}

} // namespace

namespace {

// The layout, and for the UV Editor (`editor`) the selected faces lit in
// ink 1 with their edges, moved by `move` while a drag holds them; a
// mirrored face then takes ink 2 (the picture's mirrored ink 1 otherwise).
void BuildUV(const MeshData& m, const std::vector<uint8_t>* selected, const double* move, SlotMask slots, MeshDrawList& out, float bounds[4]) {
    out = MeshDrawList{};
    bounds[0] = bounds[1] = 0.0f;
    bounds[2] = bounds[3] = 1.0f;
    // The picture's square, behind the faces.
    const float z = -0.01f;
    Corner(out, 0, 0, z, kDim, 0);
    Corner(out, 1, 0, z, kDim, 0);
    Corner(out, 1, 1, z, kDim, 0);
    Corner(out, 0, 1, z, kDim, 0);
    out.triangles.insert(out.triangles.end(), {0, 1, 2, 0, 2, 3});

    using Point = std::pair<float, float>;
    std::set<std::pair<Point, Point>> edges, litEdges;
    std::set<Point> points, litPoints;
    const auto& faces = m.Faces();
    const auto& loops = m.Loops();
    std::vector<float> p;
    std::vector<uint32_t> order, tris;
    for (size_t fi = 0; fi < faces.size(); ++fi) {
        if ((faces[fi].flags & kHidden) || !m.InSlots(static_cast<int32_t>(fi), slots)) continue;
        const bool lit = selected && (*selected)[fi];
        const std::vector<int32_t> ls = m.FaceLoops(static_cast<int32_t>(fi));
        const size_t n = ls.size();
        p.clear();
        for (int32_t l : ls) {
            float u = loops[static_cast<size_t>(l)].uv[0], v = loops[static_cast<size_t>(l)].uv[1];
            if (lit && move) {
                const double mu = move[0] * u + move[2] * v + move[4], mv = move[1] * u + move[3] * v + move[5];
                u = static_cast<float>(mu);
                v = static_cast<float>(mv);
            }
            if (!std::isfinite(u) || !std::isfinite(v)) {
                p.clear();
                break;
            }
            p.push_back(u);
            p.push_back(v);
        }
        if (p.size() != n * 2 || n < 3) continue;
        double area = 0;
        for (size_t i = 0; i < n; ++i) {
            const size_t j = (i + 1) % n;
            area += static_cast<double>(p[i * 2]) * p[j * 2 + 1] - static_cast<double>(p[j * 2]) * p[i * 2 + 1];
            bounds[0] = std::min(bounds[0], p[i * 2]);
            bounds[1] = std::min(bounds[1], p[i * 2 + 1]);
            bounds[2] = std::max(bounds[2], p[i * 2]);
            bounds[3] = std::max(bounds[3], p[i * 2 + 1]);
            const Point a{p[i * 2], p[i * 2 + 1]}, b{p[j * 2], p[j * 2 + 1]};
            (lit ? litPoints : points).insert(a);
            if (a != b) (lit ? litEdges : edges).insert(a < b ? std::make_pair(a, b) : std::make_pair(b, a));
        }
        if (std::fabs(area) < 1e-12) continue;
        const bool mirrored = area < 0;
        const float ink = lit ? 1.0f : mirrored ? (selected ? 2.0f : 1.0f) : 0.0f;
        const uint32_t base = static_cast<uint32_t>(out.surface.size() / 8);
        for (size_t i = 0; i < n; ++i) Corner(out, p[i * 2], p[i * 2 + 1], lit ? 0.001f : 0.0f, kLit, ink);
        // Counter-clockwise for the ear clipper and for the pass, which
        // culls what winds the other way.
        order.resize(n);
        for (size_t i = 0; i < n; ++i) order[i] = static_cast<uint32_t>(mirrored ? n - 1 - i : i);
        tris.clear();
        Ears(p, order, tris);
        for (uint32_t t : tris) out.triangles.push_back(base + t);
    }
    for (const auto& e : edges) {
        out.lines.insert(out.lines.end(), {e.first.first, e.first.second, 0.0f, e.second.first, e.second.second, 0.0f, 0.0f, 1.0f});
    }
    for (const Point& q : points) out.joins.insert(out.joins.end(), {q.first, q.second, 0.0f, 0.0f});
    for (const auto& e : litEdges) {
        out.lines.insert(out.lines.end(), {e.first.first, e.first.second, 0.002f, e.second.first, e.second.second, 0.002f, 1.0f, 1.0f});
    }
    for (const Point& q : litPoints) out.joins.insert(out.joins.end(), {q.first, q.second, 0.002f, 1.0f});
}

} // namespace

void BuildUVDrawList(const MeshData& m, MeshDrawList& out, float bounds[4]) {
    BuildUV(m, nullptr, nullptr, kAllSlots, out, bounds);
}

void BuildUVEditorDrawList(const MeshData& m, const std::vector<uint8_t>& selected, const double* move, SlotMask slots, MeshDrawList& out) {
    float bounds[4];
    BuildUV(m, &selected, move, slots, out, bounds);
}

void BuildUVLayoutLines(const MeshData& m, SlotMask slots, MeshDrawList& out) {
    out = MeshDrawList{};
    using Point = std::pair<float, float>;
    std::set<std::pair<Point, Point>> edges;
    std::set<Point> points;
    const auto& loops = m.Loops();
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        if (!m.InSlots(static_cast<int32_t>(fi), slots)) continue;
        const std::vector<int32_t> ls = m.FaceLoops(static_cast<int32_t>(fi));
        const size_t n = ls.size();
        for (size_t i = 0; i < n; ++i) {
            const float* a = loops[static_cast<size_t>(ls[i])].uv;
            const float* b = loops[static_cast<size_t>(ls[(i + 1) % n])].uv;
            if (!std::isfinite(a[0]) || !std::isfinite(a[1]) || !std::isfinite(b[0]) || !std::isfinite(b[1])) continue;
            const Point p{a[0], a[1]}, q{b[0], b[1]};
            points.insert(p);
            if (p != q) edges.insert(p < q ? std::make_pair(p, q) : std::make_pair(q, p));
        }
    }
    for (const auto& e : edges) {
        out.lines.insert(out.lines.end(), {e.first.first, e.first.second, 0.0f, e.second.first, e.second.second, 0.0f, 0.0f, 1.0f});
    }
    for (const Point& q : points) out.joins.insert(out.joins.end(), {q.first, q.second, 0.0f, 0.0f});
}

void UVLayoutMatrices(float view[16], float projection[16]) {
    // The square's middle at the eye's axis, one unit in front.
    const float v[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -0.5f, -0.5f, -1, 1};
    const float nearZ = 0.5f, farZ = 1.5f;
    const float p[16] = {2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1.0f / (nearZ - farZ), 0, 0, 0, nearZ / (nearZ - farZ), 1};
    for (int i = 0; i < 16; ++i) {
        view[i] = v[i];
        projection[i] = p[i];
    }
}

void UVViewMatrices(const float bounds[4], double aspect, float view[16], float projection[16]) {
    const double cx = 0.5 * (static_cast<double>(bounds[0]) + bounds[2]), cy = 0.5 * (static_cast<double>(bounds[1]) + bounds[3]);
    const double half = 0.5 * std::max({static_cast<double>(bounds[2]) - bounds[0], static_cast<double>(bounds[3]) - bounds[1], 1e-6}) * 1.04;
    const double a = aspect > 1e-6 ? aspect : 1.0;
    // The narrower side holds the square.
    const double hx = a >= 1.0 ? half * a : half, hy = a >= 1.0 ? half : half / a;
    const double v[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -cy, -1, 1};
    const double nearZ = 0.5, farZ = 1.5;
    const double p[16] = {1.0 / hx, 0, 0, 0, 0, 1.0 / hy, 0, 0, 0, 0, 1.0 / (nearZ - farZ), 0, 0, 0, nearZ / (nearZ - farZ), 1};
    for (int i = 0; i < 16; ++i) {
        view[i] = static_cast<float>(v[i]);
        projection[i] = static_cast<float>(p[i]);
    }
}

void UVCheckerPixels(int size, std::vector<uint8_t>& rgba) {
    size = std::max(8, size - size % 8);
    const int cell = size / 8;
    const int notch = std::max(1, cell / 4);
    // A hue a column, soft enough that light and dark still read.
    static const int kHue[8][3] = {{230, 90, 80}, {235, 150, 60}, {225, 210, 70}, {120, 200, 90}, {70, 195, 180}, {80, 140, 230}, {150, 110, 225}, {220, 100, 190}};
    rgba.assign(static_cast<size_t>(size) * size * 4, 255);
    for (int y = 0; y < size; ++y) {
        const int row = 7 - y / cell;           // the cell's row counted up from v = 0
        const int inY = cell - 1 - y % cell;    // pixels above the cell's low-v side
        for (int x = 0; x < size; ++x) {
            const int col = x / cell, inX = x % cell;
            const bool light = ((col + row) & 1) == 0;
            // Grey with the column's hue mixed in, brighter up the picture.
            int grey = light ? 200 : 96;
            grey = grey * (70 + 30 * row / 7) / 100;
            const bool mark = inX < notch && inY < notch;
            uint8_t* px = &rgba[(static_cast<size_t>(y) * size + x) * 4];
            for (int k = 0; k < 3; ++k) {
                int c = (grey * 65 + kHue[col][k] * (70 + 30 * row / 7) / 100 * 35) / 100;
                if (mark) c = c * 30 / 100;
                px[k] = static_cast<uint8_t>(std::clamp(c, 0, 255));
            }
        }
    }
}

} // namespace magerie::mesh
