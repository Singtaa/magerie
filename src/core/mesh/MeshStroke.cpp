#include "mesh/MeshStroke.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace magerie::mesh {

namespace {

// Cells along the stroke's longer side, at most.
constexpr double kCells = 256.0;

// A corner on the grid's plane. `front` grows towards the eye and is linear
// across a triangle on screen: 1 / depth in perspective, -depth without.
struct Corner { double x, y, front; };

struct Grid {
    double x0 = 0, y0 = 0, step = 1;
    int w = 1, h = 1;
    std::vector<uint8_t> in;   // the stroke's cells
    std::vector<double> front;  // the nearest surface a cell
    std::vector<int32_t> face;

    size_t At(int x, int y) const { return static_cast<size_t>(y) * static_cast<size_t>(w) + static_cast<size_t>(x); }
    // The cell a point is in, or -1.
    int64_t CellOf(double px, double py) const {
        const double cx = std::floor((px - x0) / step), cy = std::floor((py - y0) / step);
        if (!(cx >= 0 && cy >= 0 && cx < w && cy < h)) return -1;
        return static_cast<int64_t>(At(static_cast<int>(cx), static_cast<int>(cy)));
    }
};

// A loop drawn round twice, or past its own start, is one loop: any winding is inside.
void FillLoop(Grid& g, const std::vector<double>& p) {
    const size_t n = p.size() / 2;
    std::vector<std::pair<double, int>> cross;
    for (int y = 0; y < g.h; ++y) {
        const double cy = g.y0 + (y + 0.5) * g.step;
        cross.clear();
        for (size_t i = 0, j = n - 1; i < n; j = i++) {
            const double ay = p[j * 2 + 1], by = p[i * 2 + 1];
            if ((ay > cy) == (by > cy)) continue;
            cross.push_back({p[j * 2] + (p[i * 2] - p[j * 2]) * (cy - ay) / (by - ay), by > ay ? 1 : -1});
        }
        std::sort(cross.begin(), cross.end());
        int winding = 0;
        for (size_t k = 0; k + 1 < cross.size(); ++k) {
            winding += cross[k].second;
            if (winding == 0) continue;
            const int from = static_cast<int>(std::max(0.0, std::ceil((cross[k].first - g.x0) / g.step - 0.5)));
            const int to = static_cast<int>(std::min<double>(g.w - 1, std::floor((cross[k + 1].first - g.x0) / g.step - 0.5)));
            for (int x = from; x <= to; ++x) g.in[g.At(x, y)] = 1;
        }
    }
}

void MarkLine(Grid& g, const std::vector<double>& p) {
    const auto mark = [&](double x, double y) {
        const int64_t c = g.CellOf(x, y);
        if (c >= 0) g.in[static_cast<size_t>(c)] = 1;
    };
    mark(p[0], p[1]);
    for (size_t i = 2; i + 1 < p.size(); i += 2) {
        const double dx = p[i] - p[i - 2], dy = p[i + 1] - p[i - 1];
        const int steps = std::max(1, static_cast<int>(std::ceil(std::hypot(dx, dy) / g.step * 2.0)));
        for (int k = 1; k <= steps; ++k) mark(p[i - 2] + dx * k / steps, p[i - 1] + dy * k / steps);
    }
}

Grid GridOver(const std::vector<double>& p, bool loop, double pixel) {
    double lo[2] = {p[0], p[1]}, hi[2] = {p[0], p[1]};
    for (size_t i = 0; i + 1 < p.size(); i += 2)
        for (size_t k = 0; k < 2; ++k) {
            lo[k] = std::min(lo[k], p[i + k]);
            hi[k] = std::max(hi[k], p[i + k]);
        }
    Grid g;
    g.step = std::max({(std::max(hi[0] - lo[0], hi[1] - lo[1])) / kCells, pixel, 1e-9});
    // Half a cell round it, so a point is its cell's centre.
    g.x0 = lo[0] - g.step * 0.5;
    g.y0 = lo[1] - g.step * 0.5;
    g.w = static_cast<int>((hi[0] - lo[0]) / g.step + 0.5) + 1;
    g.h = static_cast<int>((hi[1] - lo[1]) / g.step + 0.5) + 1;
    g.in.assign(static_cast<size_t>(g.w) * static_cast<size_t>(g.h), 0);
    if (loop && p.size() >= 6) FillLoop(g, p);
    else MarkLine(g, p);
    return g;
}

double Cross(const Corner& a, const Corner& b, double x, double y) { return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x); }

// Calls cell(index, front) for each cell whose centre the triangle covers.
template <typename Cell>
void EachCell(const Grid& g, const Corner& a, const Corner& b, const Corner& c, Cell cell) {
    const double area = Cross(a, b, c.x, c.y);
    if (std::fabs(area) < 1e-18) return;
    const auto first = [&](double v, double origin) { return std::max(0.0, std::ceil((v - origin) / g.step - 0.5)); };
    const auto last = [&](double v, double origin, int n) { return std::min<double>(n - 1, std::floor((v - origin) / g.step - 0.5)); };
    const double fx = first(std::min({a.x, b.x, c.x}), g.x0), tx = last(std::max({a.x, b.x, c.x}), g.x0, g.w);
    const double fy = first(std::min({a.y, b.y, c.y}), g.y0), ty = last(std::max({a.y, b.y, c.y}), g.y0, g.h);
    if (!(fx <= tx && fy <= ty)) return;
    for (int y = static_cast<int>(fy); y <= static_cast<int>(ty); ++y) {
        const double py = g.y0 + (y + 0.5) * g.step;
        for (int x = static_cast<int>(fx); x <= static_cast<int>(tx); ++x) {
            const double px = g.x0 + (x + 0.5) * g.step;
            const double wa = Cross(b, c, px, py) / area, wb = Cross(c, a, px, py) / area, wc = 1.0 - wa - wb;
            if (wa < 0 || wb < 0 || wc < 0) continue;
            cell(g.At(x, y), wa * a.front + wb * b.front + wc * c.front);
        }
    }
}

double Area(const std::vector<Corner>& p) {
    double sum = 0;
    for (size_t i = 1; i + 1 < p.size(); ++i) sum += std::fabs(Cross(p[0], p[i], p[i + 1].x, p[i + 1].y)) * 0.5;
    return sum;
}

// Which of the faces counted are in the stroke (see the header).
std::vector<StrokeFace> Held(const Grid& g, bool loop, const std::vector<int32_t>& cells, const std::vector<double>& area, const std::vector<uint8_t>& centred) {
    int64_t total = 0;
    for (int32_t n : cells) total += n;
    std::vector<StrokeFace> out;
    for (size_t f = 0; f < cells.size(); ++f) {
        const bool half = cells[f] > 0 && cells[f] * g.step * g.step >= area[f] * 0.5;
        const bool most = cells[f] > 0 && static_cast<int64_t>(cells[f]) * 3 >= total;
        if (loop ? !(centred[f] || half || most) : cells[f] == 0) continue;
        out.push_back({static_cast<int32_t>(f), cells[f]});
    }
    return out;
}

} // namespace

std::vector<StrokeFace> StrokeFaces(const MeshData& m, const PickView& view, const std::vector<double>& points, bool loop) {
    if (points.size() < 2) return {};
    Grid g = GridOver(points, loop, 1.0);
    g.front.assign(g.in.size(), -std::numeric_limits<double>::infinity());
    g.face.assign(g.in.size(), kNone);

    const OrbitCamera& cam = view.camera;
    const CameraBasis basis = BasisOf(cam);
    const double tan = TanHalfFov(cam.fovY);
    const double nearest = std::max(1e-6, cam.distance * 1e-4);
    struct Eye { double x, y, z; };
    std::vector<Eye> eye;
    eye.reserve(m.Vertices().size());
    for (const Vertex& v : m.Vertices()) {
        const double d[3] = {v.co[0] - basis.eye[0], v.co[1] - basis.eye[1], v.co[2] - basis.eye[2]};
        const auto along = [&](const double a[3]) { return d[0] * a[0] + d[1] * a[1] + d[2] * a[2]; };
        eye.push_back({along(basis.right), along(basis.up), along(basis.forward)});
    }
    const auto onScreen = [&](const Eye& e) {
        const double s = (cam.ortho ? cam.distance : e.z) * tan;
        return Corner{(e.x / (s * view.Aspect()) + 1.0) * 0.5 * view.width, (1.0 - e.y / s) * 0.5 * view.height, cam.ortho ? -e.z : 1.0 / e.z};
    };
    // A face's outline on screen, cut where it passes the eye.
    std::vector<Eye> ring;
    std::vector<Corner> shown;
    const auto outline = [&](const std::vector<int32_t>& vs) {
        ring.clear();
        shown.clear();
        for (size_t i = 0; i < vs.size(); ++i) {
            const Eye& a = eye[static_cast<size_t>(vs[i])];
            const Eye& b = eye[static_cast<size_t>(vs[(i + 1) % vs.size()])];
            if (a.z >= nearest) ring.push_back(a);
            if ((a.z >= nearest) == (b.z >= nearest)) continue;
            const double t = (nearest - a.z) / (b.z - a.z);
            ring.push_back({a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, nearest});
        }
        for (const Eye& e : ring) shown.push_back(onScreen(e));
    };

    const size_t faces = m.Faces().size();
    std::vector<double> area(faces, 0.0);
    for (size_t f = 0; f < faces; ++f) {
        if (m.Faces()[f].flags & kHidden) continue;
        outline(m.FaceVertices(static_cast<int32_t>(f)));
        if (shown.size() < 3) continue;
        area[f] = Area(shown);
        for (size_t i = 1; i + 1 < shown.size(); ++i)
            EachCell(g, shown[0], shown[i], shown[i + 1], [&](size_t c, double front) {
                if (front <= g.front[c]) return;
                g.front[c] = front;
                g.face[c] = static_cast<int32_t>(f);
            });
    }
    std::vector<int32_t> cells(faces, 0);
    for (size_t c = 0; c < g.in.size(); ++c)
        if (g.in[c] && g.face[c] != kNone) ++cells[static_cast<size_t>(g.face[c])];

    // Faces smaller than a cell cover no cell's centre: their own centre is
    // seen when no surface is nearer by more than a few cells' width.
    std::vector<uint8_t> centred(faces, 0);
    for (size_t f = 0; loop && f < faces; ++f) {
        if (m.Faces()[f].flags & kHidden) continue;
        const std::vector<int32_t> vs = m.FaceVertices(static_cast<int32_t>(f));
        Eye mid{0, 0, 0};
        for (int32_t v : vs) {
            const Eye& e = eye[static_cast<size_t>(v)];
            mid.x += e.x / static_cast<double>(vs.size());
            mid.y += e.y / static_cast<double>(vs.size());
            mid.z += e.z / static_cast<double>(vs.size());
        }
        if (mid.z < nearest) continue;
        const Corner at = onScreen(mid);
        const int64_t c = g.CellOf(at.x, at.y);
        if (c < 0 || !g.in[static_cast<size_t>(c)]) continue;
        if (g.face[static_cast<size_t>(c)] == static_cast<int32_t>(f)) { centred[f] = 1; continue; }
        const double cellWide = 2.0 * (cam.ortho ? cam.distance : mid.z) * tan / std::max(1.0, view.height) * g.step;
        const double seen = cam.ortho ? -g.front[static_cast<size_t>(c)] : 1.0 / g.front[static_cast<size_t>(c)];
        centred[f] = g.face[static_cast<size_t>(c)] == kNone || mid.z <= seen + cellWide * 3.0;
    }
    return Held(g, loop, cells, area, centred);
}

std::vector<StrokeFace> StrokeUVFaces(const MeshData& m, const std::vector<double>& points, bool loop, double pixel, SlotMask slots) {
    if (points.size() < 2 || !m.HasUVs()) return {};
    const Grid g = GridOver(points, loop, pixel);
    const size_t faces = m.Faces().size();
    std::vector<int32_t> cells(faces, 0);
    std::vector<double> area(faces, 0.0);
    std::vector<uint8_t> centred(faces, 0);
    std::vector<Corner> shown;
    for (size_t f = 0; f < faces; ++f) {
        const int32_t fi = static_cast<int32_t>(f);
        if ((m.Faces()[f].flags & kHidden) || !m.InSlots(fi, slots)) continue;
        shown.clear();
        Corner mid{0, 0, 0};
        const std::vector<int32_t> ls = m.FaceLoops(fi);
        for (int32_t l : ls) {
            const float* uv = m.Loops()[static_cast<size_t>(l)].uv;
            shown.push_back({uv[0], uv[1], 0});
            mid.x += uv[0] / static_cast<double>(ls.size());
            mid.y += uv[1] / static_cast<double>(ls.size());
        }
        area[f] = Area(shown);
        for (size_t i = 1; i + 1 < shown.size(); ++i)
            EachCell(g, shown[0], shown[i], shown[i + 1], [&](size_t c, double) { cells[f] += g.in[c]; });
        const int64_t c = g.CellOf(mid.x, mid.y);
        centred[f] = c >= 0 && g.in[static_cast<size_t>(c)];
    }
    return Held(g, loop, cells, area, centred);
}

} // namespace magerie::mesh
