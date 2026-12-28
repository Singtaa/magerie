// Geodesic voxel binding (Dionne and de Lasa, SCA 2013,
// https://doi.org/10.1145/2485895.2485919; Maya's Bind Skin "Geodesic Voxel",
// https://help.autodesk.com/cloudhelp/2016/ENU/Maya/files/GUID-5EFDB81B-E332-4D6C-B1BB-0B989AD2F2C7.htm):
// the whole mesh as one solid of voxels, every bone's distance through it.
//
// 1. Surface: every voxel a triangle touches (Akenine-Moller's box test).
// 2. Inside: six rays from each voxel's centre (+-x, +-y, +-z), each counting
//    the mesh's signed crossings; a voxel at least four rays call inside is
//    inside. Signed crossings make overlapping pieces add up instead of
//    cancelling (a sleeve over an arm), and the vote keeps an open end, a
//    hood or a cape from leaking the inside out (Nooruddin and Turk 2003's
//    ray voting, https://doi.org/10.1109/TVCG.2003.1196006, with the winding
//    number's sign in place of parity).
// 3. Distance: from the voxels each bone passes through, a Dijkstra walk
//    over the solid's 26 neighbours (steps h, h*sqrt2, h*sqrt3). Each voxel
//    keeps its kLabels nearest bones, not every bone, so the walk costs the
//    solid times kLabels, not times the bones.
// 4. A vertex reads its own voxel and the solid ones around it: a bone's
//    distance plus the straight step from that voxel's centre.

#include "mesh/bind/BindInternal.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::bind::detail {

namespace {

constexpr int kLabels = 8;
constexpr int kPad = 2;

struct Grid {
    int nx = 0, ny = 0, nz = 0;
    V3 origin;  // the low corner of voxel (0, 0, 0)
    double h = 0;
    size_t Index(int x, int y, int z) const { return (static_cast<size_t>(z) * ny + y) * nx + x; }
    size_t Count() const { return static_cast<size_t>(nx) * ny * nz; }
    V3 Centre(size_t i) const {
        const int x = static_cast<int>(i % nx), y = static_cast<int>((i / nx) % ny), z = static_cast<int>(i / (static_cast<size_t>(nx) * ny));
        return {origin.x + (x + 0.5) * h, origin.y + (y + 0.5) * h, origin.z + (z + 0.5) * h};
    }
    int Cell(double c, int axis) const {
        const double o = axis == 0 ? origin.x : axis == 1 ? origin.y : origin.z;
        const int n = axis == 0 ? nx : axis == 1 ? ny : nz;
        int i = static_cast<int>(std::floor((c - o) / h));
        return i < 0 ? 0 : i >= n ? n - 1 : i;
    }
};

// Akenine-Moller, "Fast 3D Triangle-Box Overlap Testing" (2001): the 13 axes.
bool TriBoxOverlap(V3 centre, double half, V3 a, V3 b, V3 c) {
    const V3 v0 = a - centre, v1 = b - centre, v2 = c - centre;
    const V3 e[3] = {v1 - v0, v2 - v1, v0 - v2};
    const V3 v[3] = {v0, v1, v2};
    for (int i = 0; i < 3; ++i) {
        for (int k = 0; k < 3; ++k) {
            const V3 unit = k == 0 ? V3{1, 0, 0} : k == 1 ? V3{0, 1, 0} : V3{0, 0, 1};
            const V3 axis = Cross(unit, e[i]);
            const double p0 = Dot(v[0], axis), p1 = Dot(v[1], axis), p2 = Dot(v[2], axis);
            const double r = half * (std::fabs(axis.x) + std::fabs(axis.y) + std::fabs(axis.z));
            if (std::min({p0, p1, p2}) > r || std::max({p0, p1, p2}) < -r) return false;
        }
    }
    for (int k = 0; k < 3; ++k) {
        const double lo = std::min({Get(v0, k), Get(v1, k), Get(v2, k)});
        const double hi = std::max({Get(v0, k), Get(v1, k), Get(v2, k)});
        if (lo > half || hi < -half) return false;
    }
    const V3 n = Cross(e[0], e[1]);
    const double d = Dot(n, v0);
    const double r = half * (std::fabs(n.x) + std::fabs(n.y) + std::fabs(n.z));
    return std::fabs(d) <= r;
}

struct Hit {
    uint32_t line;
    float t;
    int8_t sign;
};

struct Entry {
    float d;
    uint16_t bone;
    uint32_t solid;
};
// The heap's order: nearest first, then bone, then voxel: a total order, so
// the walk is the same on every platform.
struct Later {
    bool operator()(const Entry& a, const Entry& b) const {
        if (a.d != b.d) return a.d > b.d;
        if (a.bone != b.bone) return a.bone > b.bone;
        return a.solid > b.solid;
    }
};

Grid Layout(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution) {
    V3 lo, hi;
    Bounds(m, lo, hi);
    for (const Bone& b : bones) {
        for (V3 p : {b.a, b.b}) {
            lo = {std::min(lo.x, p.x), std::min(lo.y, p.y), std::min(lo.z, p.z)};
            hi = {std::max(hi.x, p.x), std::max(hi.y, p.y), std::max(hi.z, p.z)};
        }
    }
    const uint32_t res = std::clamp<uint32_t>(resolution, 16, 512);
    const V3 ext = hi - lo;
    double longest = std::max({ext.x, ext.y, ext.z});
    if (!(longest > 0)) longest = 1e-3;
    Grid g;
    g.h = longest / res;
    g.nx = static_cast<int>(std::ceil(ext.x / g.h)) + 1 + 2 * kPad;
    g.ny = static_cast<int>(std::ceil(ext.y / g.h)) + 1 + 2 * kPad;
    g.nz = static_cast<int>(std::ceil(ext.z / g.h)) + 1 + 2 * kPad;
    g.origin = lo - V3{kPad * g.h, kPad * g.h, kPad * g.h};
    return g;
}

} // namespace

GridShape ShapeOfGrid(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution) {
    const Grid g = Layout(m, bones, resolution);
    GridShape out;
    out.h = g.h;
    out.longest = g.h * std::clamp<uint32_t>(resolution, 16, 512);
    out.cells = static_cast<uint64_t>(g.Count());
    return out;
}

namespace {
VoxelDistances Voxelise(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                        const std::vector<uint32_t>& shellOf, Progress& progress, Report& report, bool solidOnly);
} // namespace

VoxelDistances GeodesicDistances(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                                 const std::vector<uint32_t>& shellOf, Progress& progress, Report& report) {
    return Voxelise(m, bones, resolution, shellOf, progress, report, false);
}

uint32_t CountSolid(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                    const std::vector<uint32_t>& shellOf) {
    static const std::function<bool(float, const char*)> none;
    Progress quiet(none);
    Report r;
    Voxelise(m, bones, resolution, shellOf, quiet, r, true);
    return r.solidVoxels;
}

namespace {

VoxelDistances Voxelise(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                        const std::vector<uint32_t>& shellOf, Progress& progress, Report& report, bool solidOnly) {
    const int64_t t0 = NowNs();
    const uint32_t nv = m.VertexCount(), nt = m.TriangleCount();
    VoxelDistances out;
    out.start.assign(nv + 1, 0);
    const Grid g = Layout(m, bones, resolution);
    report.resolution = std::clamp<uint32_t>(resolution, 16, 512);
    report.grid[0] = static_cast<uint32_t>(g.nx);
    report.grid[1] = static_cast<uint32_t>(g.ny);
    report.grid[2] = static_cast<uint32_t>(g.nz);
    report.voxelSize = static_cast<float>(g.h);
    const size_t total = g.Count();

    // 0 outside, 1 surface, 2 inside.
    std::vector<uint8_t> state(total, 0);
    const double half = g.h * 0.5 * (1 + 1e-6);
    if (!progress.Phase(0, 0.1, "voxels")) return out.cancelled = true, out;
    for (uint32_t t = 0; t < nt; ++t) {
        if (!progress.Tick(t, nt)) return out.cancelled = true, out;
        const V3 a = Pos(m, m.triangles[t * 3]), b = Pos(m, m.triangles[t * 3 + 1]), c = Pos(m, m.triangles[t * 3 + 2]);
        const int x0 = g.Cell(std::min({a.x, b.x, c.x}) - half, 0), x1 = g.Cell(std::max({a.x, b.x, c.x}) + half, 0);
        const int y0 = g.Cell(std::min({a.y, b.y, c.y}) - half, 1), y1 = g.Cell(std::max({a.y, b.y, c.y}) + half, 1);
        const int z0 = g.Cell(std::min({a.z, b.z, c.z}) - half, 2), z1 = g.Cell(std::max({a.z, b.z, c.z}) + half, 2);
        for (int z = z0; z <= z1; ++z) {
            for (int y = y0; y <= y1; ++y) {
                for (int x = x0; x <= x1; ++x) {
                    const size_t i = g.Index(x, y, z);
                    if (state[i]) continue;
                    if (TriBoxOverlap(g.Centre(i), half, a, b, c)) state[i] = 1;
                }
            }
        }
    }
    for (uint32_t v = 0; v < nv; ++v) {
        const V3 p = Pos(m, v);
        state[g.Index(g.Cell(p.x, 0), g.Cell(p.y, 1), g.Cell(p.z, 2))] = 1;
    }

    // Closed shells facing in are read the other way round (their signed
    // volume is negative); an open shell's sign is taken as it comes.
    uint32_t shellCount = 0;
    for (uint32_t s : shellOf) shellCount = std::max(shellCount, s + 1);
    std::vector<double> volume(shellCount, 0);
    std::vector<int8_t> flip(shellCount, 1);
    {
        std::vector<std::pair<uint64_t, uint32_t>> edges;  // (directed edge, shell)
        edges.reserve(static_cast<size_t>(nt) * 3);
        for (uint32_t t = 0; t < nt; ++t) {
            const uint32_t a = m.triangles[t * 3], b = m.triangles[t * 3 + 1], c = m.triangles[t * 3 + 2];
            volume[shellOf[a]] += Dot(Pos(m, a), Cross(Pos(m, b), Pos(m, c)));
            const uint32_t vs[3] = {a, b, c};
            for (int k = 0; k < 3; ++k) {
                const uint32_t p = vs[k], q = vs[(k + 1) % 3];
                edges.emplace_back((static_cast<uint64_t>(std::min(p, q)) << 32) | std::max(p, q), shellOf[a]);
            }
        }
        std::sort(edges.begin(), edges.end());
        std::vector<uint8_t> open(shellCount, 0);
        for (size_t i = 0; i < edges.size();) {
            size_t j = i;
            while (j < edges.size() && edges[j].first == edges[i].first) ++j;
            if (j - i != 2) open[edges[i].second] = 1;
            i = j;
        }
        for (uint32_t s = 0; s < shellCount; ++s) {
            if (!open[s] && volume[s] < 0) {
                flip[s] = -1;
                ++report.inwardShells;
            }
        }
    }

    // Signed crossings along the voxel-centre lines of each axis. The lines
    // sit a hair off the centres, so a box-modeled edge lying exactly on one
    // is not counted twice.
    std::vector<uint8_t> votes(total, 0);
    std::vector<Hit> hits;
    const double jitter[3] = {g.h * 1.234567e-4, g.h * 2.345678e-4, g.h * 3.456789e-4};
    if (!progress.Phase(0.1, 0.25, "solid")) return out.cancelled = true, out;
    for (int axis = 0; axis < 3; ++axis) {
        if (!progress.Tick(static_cast<uint64_t>(axis), 3)) return out.cancelled = true, out;
        const int u = (axis + 1) % 3, w = (axis + 2) % 3;
        const int nu = u == 0 ? g.nx : u == 1 ? g.ny : g.nz;
        const int nw = w == 0 ? g.nx : w == 1 ? g.ny : g.nz;
        const int na = axis == 0 ? g.nx : axis == 1 ? g.ny : g.nz;
        const double ou = Get(g.origin, u) + jitter[u], ow = Get(g.origin, w) + jitter[w], oa = Get(g.origin, axis);
        hits.clear();
        for (uint32_t t = 0; t < nt; ++t) {
            const uint32_t ia = m.triangles[t * 3];
            const V3 a = Pos(m, ia), b = Pos(m, m.triangles[t * 3 + 1]), c = Pos(m, m.triangles[t * 3 + 2]);
            const V3 n = Cross(b - a, c - a);
            const double na_ = Get(n, axis);
            if (na_ == 0) continue;
            const int8_t sign = static_cast<int8_t>((na_ > 0 ? 1 : -1) * flip[shellOf[ia]]);
            const double au = Get(a, u), aw = Get(a, w), bu = Get(b, u), bw = Get(b, w), cu = Get(c, u), cw = Get(c, w);
            const int u0 = std::max(0, static_cast<int>(std::ceil((std::min({au, bu, cu}) - ou) / g.h - 0.5)));
            const int u1 = std::min(nu - 1, static_cast<int>(std::floor((std::max({au, bu, cu}) - ou) / g.h - 0.5)));
            const int w0 = std::max(0, static_cast<int>(std::ceil((std::min({aw, bw, cw}) - ow) / g.h - 0.5)));
            const int w1 = std::min(nw - 1, static_cast<int>(std::floor((std::max({aw, bw, cw}) - ow) / g.h - 0.5)));
            for (int iw = w0; iw <= w1; ++iw) {
                const double pw = ow + (iw + 0.5) * g.h;
                for (int iu = u0; iu <= u1; ++iu) {
                    const double pu = ou + (iu + 0.5) * g.h;
                    const double e0 = (bu - au) * (pw - aw) - (bw - aw) * (pu - au);
                    const double e1 = (cu - bu) * (pw - bw) - (cw - bw) * (pu - bu);
                    const double e2 = (au - cu) * (pw - cw) - (aw - cw) * (pu - cu);
                    const bool in = (e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0);
                    if (!in) continue;
                    // The plane's height along the axis at (pu, pw).
                    const double ta = Get(a, axis) - (Get(n, u) * (pu - au) + Get(n, w) * (pw - aw)) / na_;
                    hits.push_back({static_cast<uint32_t>(iw * nu + iu), static_cast<float>(ta), sign});
                }
            }
        }
        std::sort(hits.begin(), hits.end(), [](const Hit& x, const Hit& y) {
            if (x.line != y.line) return x.line < y.line;
            if (x.t != y.t) return x.t < y.t;
            return x.sign < y.sign;
        });
        for (size_t i = 0; i < hits.size();) {
            size_t j = i;
            int totalSign = 0;
            while (j < hits.size() && hits[j].line == hits[i].line) totalSign += hits[j++].sign;
            const int iu = static_cast<int>(hits[i].line % nu), iw = static_cast<int>(hits[i].line / nu);
            int below = 0;  // the signed crossings before this voxel
            size_t k = i;
            for (int ia = 0; ia < na; ++ia) {
                const double ca = oa + (ia + 0.5) * g.h;
                while (k < j && hits[k].t < ca) below += hits[k++].sign;
                const int toward = totalSign - below;  // + axis: crossings ahead, outward-facing count +1
                const int back = -below;               // - axis
                int xyz[3];
                xyz[axis] = ia;
                xyz[u] = iu;
                xyz[w] = iw;
                const size_t vi = g.Index(xyz[0], xyz[1], xyz[2]);
                votes[vi] = static_cast<uint8_t>(votes[vi] + (toward > 0) + (back > 0));
            }
            i = j;
        }
    }
    uint32_t solid = 0;
    std::vector<int32_t> solidOf(total, -1);
    std::vector<uint32_t> solidVoxel;
    for (size_t i = 0; i < total; ++i) {
        if (!state[i] && votes[i] >= 4) state[i] = 2;
        if (state[i]) {
            solidOf[i] = static_cast<int32_t>(solid++);
            solidVoxel.push_back(static_cast<uint32_t>(i));
        }
    }
    report.solidVoxels = solid;
    std::vector<uint8_t>().swap(votes);
    report.voxelMs = MsSince(t0);
    if (solidOnly) return out;

    // The walk. Labels: kLabels a solid voxel, nearest kept.
    const int64_t t1 = NowNs();
    std::vector<uint16_t> lBone(static_cast<size_t>(solid) * kLabels);
    std::vector<float> lDist(static_cast<size_t>(solid) * kLabels);
    std::vector<uint8_t> lCount(solid, 0);
    std::vector<Entry> heap;
    heap.reserve(static_cast<size_t>(solid) * 2);
    auto offer = [&](uint32_t s, uint16_t bone, float d) {
        const size_t base = static_cast<size_t>(s) * kLabels;
        const int n = lCount[s];
        int worst = -1;
        for (int k = 0; k < n; ++k) {
            if (lBone[base + k] == bone) {
                if (d < lDist[base + k]) {
                    lDist[base + k] = d;
                    heap.push_back({d, bone, s});
                    std::push_heap(heap.begin(), heap.end(), Later{});
                }
                return;
            }
            if (worst < 0 || lDist[base + k] > lDist[base + worst]
                || (lDist[base + k] == lDist[base + worst] && lBone[base + k] > lBone[base + worst])) {
                worst = k;
            }
        }
        int slot = n;
        if (n == kLabels) {
            if (!(d < lDist[base + worst])) return;
            slot = worst;
        } else {
            lCount[s] = static_cast<uint8_t>(n + 1);
        }
        lBone[base + slot] = bone;
        lDist[base + slot] = d;
        heap.push_back({d, bone, s});
        std::push_heap(heap.begin(), heap.end(), Later{});
    };

    // Seeds: the voxels along each bone, every half voxel.
    std::vector<uint8_t> touched(bones.size(), 0);
    for (size_t bi = 0; bi < bones.size(); ++bi) {
        const Bone& b = bones[bi];
        const double len = Len(b.b - b.a);
        const int steps = std::max(1, static_cast<int>(std::ceil(len / (g.h * 0.5))));
        for (int k = 0; k <= steps; ++k) {
            const V3 p = b.a + (b.b - b.a) * (static_cast<double>(k) / steps);
            const size_t vi = g.Index(g.Cell(p.x, 0), g.Cell(p.y, 1), g.Cell(p.z, 2));
            if (solidOf[vi] < 0) continue;
            touched[bi] = 1;
            offer(static_cast<uint32_t>(solidOf[vi]), static_cast<uint16_t>(bi),
                  static_cast<float>(SegmentDistance(g.Centre(vi), b.a, b.b)));
        }
    }
    {
        std::vector<uint16_t> outside;
        for (size_t bi = 0; bi < bones.size(); ++bi) {
            if (!touched[bi]) outside.push_back(bones[bi].joint);
        }
        std::sort(outside.begin(), outside.end());
        outside.erase(std::unique(outside.begin(), outside.end()), outside.end());
        // A joint is outside when none of its bones touches the solid.
        for (uint16_t j : outside) {
            bool any = false;
            for (size_t bi = 0; bi < bones.size(); ++bi) any = any || (bones[bi].joint == j && touched[bi]);
            if (!any) report.jointsOutside.push_back(j);
        }
    }

    int64_t offs[26];
    float cost[26];
    {
        int k = 0;
        for (int dz = -1; dz <= 1; ++dz) {
            for (int dy = -1; dy <= 1; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    const int n = (dx != 0) + (dy != 0) + (dz != 0);
                    if (!n) continue;
                    offs[k] = (static_cast<int64_t>(dz) * g.ny + dy) * g.nx + dx;
                    cost[k] = static_cast<float>(g.h * (n == 1 ? 1.0 : n == 2 ? std::sqrt(2.0) : std::sqrt(3.0)));
                    ++k;
                }
            }
        }
    }
    // Each voxel settles about once a label it keeps: the walk's work, for
    // the progress fraction only.
    if (!progress.Phase(0.25, 0.95, "distances")) return out.cancelled = true, out;
    const uint64_t walkWork = static_cast<uint64_t>(solid) * kLabels;
    uint64_t pops = 0;
    while (!heap.empty()) {
        if (!progress.Tick(++pops, walkWork)) return out.cancelled = true, out;
        std::pop_heap(heap.begin(), heap.end(), Later{});
        const Entry e = heap.back();
        heap.pop_back();
        const size_t base = static_cast<size_t>(e.solid) * kLabels;
        bool live = false;
        for (int k = 0; k < lCount[e.solid]; ++k) live = live || (lBone[base + k] == e.bone && lDist[base + k] == e.d);
        if (!live) continue;
        const int64_t vi = solidVoxel[e.solid];
        for (int k = 0; k < 26; ++k) {
            const int32_t ns = solidOf[static_cast<size_t>(vi + offs[k])];  // the padding keeps the walk inside
            if (ns >= 0) offer(static_cast<uint32_t>(ns), e.bone, e.d + cost[k]);
        }
    }
    report.distanceMs = MsSince(t1);

    // Each vertex: its voxel and the solid ones around it.
    std::vector<std::pair<uint16_t, float>> cand;
    cand.reserve(27 * kLabels);
    out.pairs.reserve(static_cast<size_t>(nv) * kLabels);
    if (!progress.Phase(0.95, 1, "vertices")) return out.cancelled = true, out;
    for (uint32_t v = 0; v < nv; ++v) {
        if (!progress.Tick(v, nv)) return out.cancelled = true, out;
        const V3 p = Pos(m, v);
        const int cx = g.Cell(p.x, 0), cy = g.Cell(p.y, 1), cz = g.Cell(p.z, 2);
        cand.clear();
        for (int dz = -1; dz <= 1; ++dz) {
            for (int dy = -1; dy <= 1; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    const size_t vi = g.Index(cx + dx, cy + dy, cz + dz);
                    const int32_t s = solidOf[vi];
                    if (s < 0) continue;
                    const float step = static_cast<float>(Len(p - g.Centre(vi)));
                    const size_t base = static_cast<size_t>(s) * kLabels;
                    for (int k = 0; k < lCount[s]; ++k) cand.emplace_back(lBone[base + k], lDist[base + k] + step);
                }
            }
        }
        std::sort(cand.begin(), cand.end(), [](const auto& a, const auto& b) {
            return a.first != b.first ? a.first < b.first : a.second < b.second;
        });
        cand.erase(std::unique(cand.begin(), cand.end(), [](const auto& a, const auto& b) { return a.first == b.first; }),
                   cand.end());
        std::sort(cand.begin(), cand.end(), [](const auto& a, const auto& b) {
            return a.second != b.second ? a.second < b.second : a.first < b.first;
        });
        if (cand.size() > static_cast<size_t>(kLabels)) cand.resize(kLabels);
        out.pairs.insert(out.pairs.end(), cand.begin(), cand.end());
        out.start[v + 1] = static_cast<uint32_t>(out.pairs.size());
    }
    return out;
}

} // namespace

} // namespace magerie::mesh::bind::detail
