#include "mesh/MeshUnwrap.h"

#include "json/Json.h"
#include "mesh/MeshPack.h"
#include "mesh/MeshStack.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <numeric>

namespace magerie::mesh {

namespace {

int32_t Root(std::vector<int32_t>& parent, int32_t i) {
    while (parent[static_cast<size_t>(i)] != i) {
        parent[static_cast<size_t>(i)] = parent[static_cast<size_t>(parent[static_cast<size_t>(i)])];
        i = parent[static_cast<size_t>(i)];
    }
    return i;
}

void Join(std::vector<int32_t>& parent, int32_t a, int32_t b) {
    const int32_t ra = Root(parent, a), rb = Root(parent, b);
    if (ra != rb) parent[static_cast<size_t>(std::max(ra, rb))] = std::min(ra, rb);
}

// The named faces as indices: every face when `faces` is absent.
bool NamedFaces(const json::Value& op, const MeshData& mesh, const char* name, std::vector<int32_t>& faces, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "faces", ids, present)) {
        error = std::string(name) + ": faces is an array of face ids";
        return false;
    }
    if (present) {
        for (uint32_t id : ids) {
            const int32_t f = mesh.IndexOfFace(id);
            if (f == kNone) {
                error = std::string(name) + ": no face " + std::to_string(id);
                return false;
            }
            faces.push_back(f);
        }
    } else {
        for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) faces.push_back(f);
    }
    if (faces.empty()) {
        error = std::string(name) + (present ? ": faces names no face" : ": the mesh has no faces");
        return false;
    }
    std::sort(faces.begin(), faces.end());
    return true;
}

std::string Plural(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

void Sub(const float* a, const float* b, double out[3]) {
    for (int k = 0; k < 3; ++k) out[k] = static_cast<double>(a[k]) - b[k];
}
double Dot(const double a[3], const double b[3]) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
void Cross(const double a[3], const double b[3], double out[3]) {
    out[0] = a[1] * b[2] - a[2] * b[1];
    out[1] = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
}
bool Normalise(double v[3]) {
    const double l = std::sqrt(Dot(v, v));
    if (!(l > 1e-20)) return false;
    for (int k = 0; k < 3; ++k) v[k] /= l;
    return true;
}

// One unwrap's working state over the whole mesh.
struct Unwrapper {
    const MeshData& m;
    std::vector<int32_t> pieceOf;     // a face's piece, -1 when not named
    std::vector<double> uv;           // two a loop, the result

    explicit Unwrapper(const MeshData& mesh) : m(mesh), pieceOf(mesh.Faces().size(), -1), uv(mesh.Loops().size() * 2, 0.0) {}

    const Loop& L(int32_t l) const { return m.Loops()[static_cast<size_t>(l)]; }

    // The other loop on `l`'s edge when the edge joins `l`'s face to exactly
    // one more face of the same piece, running the other way, and is no
    // seam; else kNone. Such an edge is inside the piece; every other one
    // is a cut.
    int32_t Across(int32_t l) const {
        const Loop& a = L(l);
        const int32_t piece = pieceOf[static_cast<size_t>(a.f)];
        if (piece < 0 || (m.Edges()[static_cast<size_t>(a.e)].flags & kSeam)) return kNone;
        int32_t other = kNone;
        int guard = 0;
        for (int32_t r = a.radialNext; r != l && r != kNone && guard < 4096; r = L(r).radialNext, ++guard) {
            const Loop& b = L(r);
            if (b.f == kNone || pieceOf[static_cast<size_t>(b.f)] < 0) continue;
            if (other != kNone) return kNone;   // three or more named faces
            other = r;
        }
        if (other == kNone) return kNone;
        const Loop& b = L(other);
        if (b.f == a.f || pieceOf[static_cast<size_t>(b.f)] != piece || b.v == a.v) return kNone;
        return other;
    }

    // Pieces: the faces joined through inside edges, where `same` says two
    // neighbours may share one. Renumbers pieceOf from 0 in face order and
    // returns the count.
    template <typename Same>
    int32_t Split(const std::vector<int32_t>& faces, Same same) {
        std::vector<int32_t> parent(m.Faces().size());
        std::iota(parent.begin(), parent.end(), 0);
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                const int32_t r = Across(l);
                if (r != kNone && same(f, L(r).f)) Join(parent, f, L(r).f);
            }
        }
        std::vector<int32_t> number(m.Faces().size(), -1);
        int32_t count = 0;
        for (int32_t f : faces) {
            const int32_t root = Root(parent, f);
            if (number[static_cast<size_t>(root)] < 0) number[static_cast<size_t>(root)] = count++;
        }
        for (int32_t f : faces) pieceOf[static_cast<size_t>(f)] = number[static_cast<size_t>(Root(parent, f))];
        return count;
    }

    // A piece's corners grouped into wedges: the corners of one vertex
    // reached from each other across inside edges. A seam inside a piece
    // gives its vertices two wedges. wedgeOf gets each of the piece's loops'
    // wedge (dense from 0); returns the count, and `disc` whether the piece
    // is a disc (Euler characteristic 1).
    int32_t Wedges(const std::vector<int32_t>& faces, std::vector<int32_t>& parent, std::vector<int32_t>& wedgeOf, bool& disc) const {
        int64_t sidesCut = 0, sidesInside = 0;
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                parent[static_cast<size_t>(l)] = l;
            }
        }
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                const int32_t r = Across(l);
                if (r == kNone) {
                    ++sidesCut;
                    continue;
                }
                ++sidesInside;
                // l runs a -> b and r runs b -> a: l's corner at a is r's
                // next's, and l's next's (at b) is r's.
                Join(parent, l, L(r).next);
                Join(parent, L(l).next, r);
            }
        }
        int32_t count = 0;
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                const int32_t root = Root(parent, l);
                if (root == l) wedgeOf[static_cast<size_t>(l)] = count++;
            }
        }
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) wedgeOf[static_cast<size_t>(l)] = wedgeOf[static_cast<size_t>(Root(parent, l))];
        }
        const int64_t edges = sidesCut + sidesInside / 2;
        disc = static_cast<int64_t>(count) - edges + static_cast<int64_t>(faces.size()) == 1;
        return count;
    }

    // The piece laid flat along its mean normal, its first edge along u.
    void Planar(const std::vector<int32_t>& faces) {
        double n[3] = {0, 0, 0};
        for (int32_t f : faces) {
            double fn[3];
            m.FaceNormal(f, fn);
            for (int k = 0; k < 3; ++k) n[k] += fn[k];
        }
        if (!Normalise(n)) n[0] = 0, n[1] = 0, n[2] = 1;
        // Any direction across the normal: the axis it leans on least.
        double x[3] = {0, 0, 0};
        const double ax = std::fabs(n[0]), ay = std::fabs(n[1]), az = std::fabs(n[2]);
        double pick[3] = {ax <= ay && ax <= az ? 1.0 : 0.0, ay < ax && ay <= az ? 1.0 : 0.0, az < ax && az < ay ? 1.0 : 0.0};
        double y[3];
        Cross(n, pick, y);
        Normalise(y);
        Cross(y, n, x);
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                const float* p = m.Vertices()[static_cast<size_t>(L(l).v)].co;
                const double q[3] = {p[0], p[1], p[2]};
                uv[static_cast<size_t>(l) * 2] = Dot(q, x);
                uv[static_cast<size_t>(l) * 2 + 1] = Dot(q, y);
            }
        }
    }

    // LSCM over a disc piece. False (nothing written) when it degenerates.
    bool Conformal(const std::vector<int32_t>& faces, const std::vector<int32_t>& wedgeOf, int32_t wedgeCount) {
        // Each wedge's place and the triangles (a fan a face) over wedges.
        std::vector<int32_t> vertOf(static_cast<size_t>(wedgeCount), kNone);
        struct Tri { int32_t w[3]; };
        std::vector<Tri> tris;
        for (int32_t f : faces) {
            const std::vector<int32_t> ls = m.FaceLoops(f);
            for (int32_t l : ls) vertOf[static_cast<size_t>(wedgeOf[static_cast<size_t>(l)])] = L(l).v;
            for (size_t i = 1; i + 1 < ls.size(); ++i)
                tris.push_back({{wedgeOf[static_cast<size_t>(ls[0])], wedgeOf[static_cast<size_t>(ls[i])], wedgeOf[static_cast<size_t>(ls[i + 1])]}});
        }
        auto co = [&](int32_t w) { return m.Vertices()[static_cast<size_t>(vertOf[static_cast<size_t>(w)])].co; };

        // The rows: the conformal condition (the map's d/dz-bar, real and
        // imaginary) a triangle, in its own plane, weighted by its area.
        struct Row { int32_t i[6]; double c[6]; };
        std::vector<Row> rows;
        rows.reserve(tris.size() * 2);
        double n[3] = {0, 0, 0};
        for (const Tri& t : tris) {
            double e1[3], e2[3], tn[3];
            Sub(co(t.w[1]), co(t.w[0]), e1);
            Sub(co(t.w[2]), co(t.w[0]), e2);
            Cross(e1, e2, tn);
            const double twice = std::sqrt(Dot(tn, tn));
            if (!(twice > 1e-14)) continue;
            for (int k = 0; k < 3; ++k) n[k] += tn[k];
            double x[3] = {e1[0], e1[1], e1[2]};
            if (!Normalise(x)) continue;
            double nn[3] = {tn[0] / twice, tn[1] / twice, tn[2] / twice}, y[3];
            Cross(nn, x, y);
            const double q[3][2] = {{0, 0}, {Dot(e1, x), 0}, {Dot(e2, x), Dot(e2, y)}};
            const double s = 1.0 / (2.0 * std::sqrt(twice * 0.5));
            Row re{}, im{};
            for (int j = 0; j < 3; ++j) {
                // The edge across from corner j, counter-clockwise.
                const double ex = q[(j + 2) % 3][0] - q[(j + 1) % 3][0];
                const double ey = q[(j + 2) % 3][1] - q[(j + 1) % 3][1];
                re.i[j * 2] = t.w[j] * 2;
                re.c[j * 2] = -ey * s;
                re.i[j * 2 + 1] = t.w[j] * 2 + 1;
                re.c[j * 2 + 1] = -ex * s;
                im.i[j * 2] = t.w[j] * 2;
                im.c[j * 2] = ex * s;
                im.i[j * 2 + 1] = t.w[j] * 2 + 1;
                im.c[j * 2 + 1] = -ey * s;
            }
            rows.push_back(re);
            rows.push_back(im);
        }
        if (rows.empty()) return false;

        // The pins: the wedges furthest apart along the piece's longest side.
        double lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};
        for (int32_t w = 0; w < wedgeCount; ++w) {
            for (int k = 0; k < 3; ++k) {
                const double c = co(w)[k];
                if (w == 0 || c < lo[k]) lo[k] = c;
                if (w == 0 || c > hi[k]) hi[k] = c;
            }
        }
        int axis = 0;
        for (int k = 1; k < 3; ++k) if (hi[k] - lo[k] > hi[axis] - lo[axis]) axis = k;
        int32_t pa = 0, pb = 0;
        for (int32_t w = 1; w < wedgeCount; ++w) {
            if (co(w)[axis] < co(pa)[axis]) pa = w;
            if (co(w)[axis] > co(pb)[axis]) pb = w;
        }
        if (pa == pb) return false;

        // The first guess: the piece flat along its mean normal, the pins'
        // line along u. The pins keep their guessed places.
        double d[3];
        Sub(co(pb), co(pa), d);
        // A piece whose normals cancel (a tube cut open) or lean along the
        // pins' line has no plane of its own: any plane through the line.
        const bool leans = !Normalise(n) || std::fabs(Dot(d, n)) > 0.999 * std::sqrt(Dot(d, d));
        if (leans) {
            const double ax = std::fabs(d[0]), ay = std::fabs(d[1]), az = std::fabs(d[2]);
            const double least[3] = {ax <= ay && ax <= az ? 1.0 : 0.0, ay < ax && ay <= az ? 1.0 : 0.0, az < ax && az < ay ? 1.0 : 0.0};
            Cross(d, least, n);
            if (!Normalise(n)) return false;
        }
        double x[3] = {d[0] - n[0] * Dot(d, n), d[1] - n[1] * Dot(d, n), d[2] - n[2] * Dot(d, n)};
        if (!Normalise(x)) return false;
        double y[3];
        Cross(n, x, y);
        std::vector<double> sol(static_cast<size_t>(wedgeCount) * 2);
        for (int32_t w = 0; w < wedgeCount; ++w) {
            double p[3];
            Sub(co(w), co(pa), p);
            sol[static_cast<size_t>(w) * 2] = Dot(p, x);
            sol[static_cast<size_t>(w) * 2 + 1] = Dot(p, y);
        }
        sol[static_cast<size_t>(pb) * 2 + 1] = 0;
        std::vector<uint8_t> pinned(sol.size(), 0);
        pinned[static_cast<size_t>(pa) * 2] = pinned[static_cast<size_t>(pa) * 2 + 1] = 1;
        pinned[static_cast<size_t>(pb) * 2] = pinned[static_cast<size_t>(pb) * 2 + 1] = 1;

        // CGLS: least squares of rows . sol = 0 over the free entries.
        auto apply = [&](const std::vector<double>& v, std::vector<double>& out) {
            out.assign(rows.size(), 0.0);
            for (size_t r = 0; r < rows.size(); ++r) {
                double a = 0;
                for (int k = 0; k < 6; ++k) a += rows[r].c[k] * v[static_cast<size_t>(rows[r].i[k])];
                out[r] = a;
            }
        };
        auto applyT = [&](const std::vector<double>& v, std::vector<double>& out) {
            out.assign(sol.size(), 0.0);
            for (size_t r = 0; r < rows.size(); ++r) {
                for (int k = 0; k < 6; ++k) out[static_cast<size_t>(rows[r].i[k])] += rows[r].c[k] * v[r];
            }
            for (size_t i = 0; i < out.size(); ++i) if (pinned[i]) out[i] = 0;
        };
        std::vector<double> res, s, p, q;
        apply(sol, res);
        for (double& v : res) v = -v;
        applyT(res, s);
        p = s;
        double gamma = std::inner_product(s.begin(), s.end(), s.begin(), 0.0);
        const double stop = gamma * 1e-20;
        const int most = std::max(2000, wedgeCount * 4);
        for (int it = 0; it < most && gamma > stop && gamma > 1e-300; ++it) {
            apply(p, q);
            const double qq = std::inner_product(q.begin(), q.end(), q.begin(), 0.0);
            if (!(qq > 0)) break;
            const double alpha = gamma / qq;
            for (size_t i = 0; i < sol.size(); ++i) sol[i] += alpha * p[i];
            for (size_t r = 0; r < res.size(); ++r) res[r] -= alpha * q[r];
            applyT(res, s);
            const double next = std::inner_product(s.begin(), s.end(), s.begin(), 0.0);
            const double beta = next / gamma;
            gamma = next;
            for (size_t i = 0; i < p.size(); ++i) p[i] = s[i] + beta * p[i];
        }
        for (double v : sol) if (!std::isfinite(v)) return false;

        // Folded over as a whole (more area clockwise): mirror across u.
        double area = 0;
        for (const Tri& t : tris) {
            const double* a = &sol[static_cast<size_t>(t.w[0]) * 2];
            const double* b = &sol[static_cast<size_t>(t.w[1]) * 2];
            const double* c = &sol[static_cast<size_t>(t.w[2]) * 2];
            area += (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        }
        const double flip = area < 0 ? -1.0 : 1.0;
        for (int32_t f : faces) {
            for (int32_t l : m.FaceLoops(f)) {
                const int32_t w = wedgeOf[static_cast<size_t>(l)];
                uv[static_cast<size_t>(l) * 2] = sol[static_cast<size_t>(w) * 2];
                uv[static_cast<size_t>(l) * 2 + 1] = flip * sol[static_cast<size_t>(w) * 2 + 1];
            }
        }
        return true;
    }
};

// The axis direction a face points along most: 0..5 for +x -x +y -y +z -z.
int Facing(const MeshData& m, int32_t f) {
    double n[3];
    m.FaceNormal(f, n);
    int axis = 0;
    for (int k = 1; k < 3; ++k) if (std::fabs(n[k]) > std::fabs(n[axis])) axis = k;
    return axis * 2 + (n[axis] < 0 ? 1 : 0);
}

} // namespace

bool RunSeam(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    std::vector<uint32_t> markIds, clearIds;
    bool hasMark = false, hasClear = false;
    if (!OpIds(op, "mark", markIds, hasMark) || !OpIds(op, "clear", clearIds, hasClear)) {
        error = "seam: mark and clear are arrays of edge ids";
        return false;
    }
    if (!hasMark && !hasClear) {
        error = "seam: say which, { op: \"seam\", mark: [edges] } or clear: [edges]";
        return false;
    }
    std::vector<int32_t> mark, clear;
    for (int pass = 0; pass < 2; ++pass) {
        for (uint32_t id : pass == 0 ? markIds : clearIds) {
            const int32_t e = mesh.IndexOfEdge(id);
            if (e == kNone) {
                error = "seam: no edge " + std::to_string(id);
                return false;
            }
            (pass == 0 ? mark : clear).push_back(e);
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    for (int32_t e : clear) m->MutableEdges()[static_cast<size_t>(e)].flags &= static_cast<uint8_t>(~kSeam);
    for (int32_t e : mark) m->MutableEdges()[static_cast<size_t>(e)].flags |= kSeam;
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = !mark.empty() && clear.empty() ? "Mark Seam on " + Plural(mark.size(), "edge", "edges")
              : mark.empty() ? "Clear Seam on " + Plural(clear.size(), "edge", "edges")
              : "Mark and clear seams";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// Turns an island about the origin so its box is the smallest it can be
// (the rotating calipers over its convex hull: the best box has a side
// along a hull edge). LSCM leaves an island at whatever angle its pins
// gave, so a square face would lie as a diamond; upright, it packs tight
// and reads as the mesh does. A tie keeps the first edge found.
static void Upright(const MeshData& mesh, const std::vector<int32_t>& faces, std::vector<double>& uv) {
    using P = std::pair<double, double>;
    std::vector<P> p;
    for (int32_t f : faces)
        for (int32_t l : mesh.FaceLoops(f)) p.emplace_back(uv[static_cast<size_t>(l) * 2], uv[static_cast<size_t>(l) * 2 + 1]);
    std::sort(p.begin(), p.end());
    p.erase(std::unique(p.begin(), p.end()), p.end());
    if (p.size() < 3) return;
    // Andrew's monotone chain.
    auto cross = [](const P& o, const P& a, const P& b) {
        return (a.first - o.first) * (b.second - o.second) - (a.second - o.second) * (b.first - o.first);
    };
    std::vector<P> hull(p.size() * 2);
    size_t k = 0;
    for (size_t i = 0; i < p.size(); ++i) {
        while (k >= 2 && cross(hull[k - 2], hull[k - 1], p[i]) <= 0) --k;
        hull[k++] = p[i];
    }
    for (size_t i = p.size() - 1, t = k + 1; i-- > 0;) {
        while (k >= t && cross(hull[k - 2], hull[k - 1], p[i]) <= 0) --k;
        hull[k++] = p[i];
    }
    hull.resize(k - 1);
    if (hull.size() < 3) return;
    double bestArea = 0, bestC = 1, bestS = 0;
    bool found = false;
    for (size_t i = 0; i < hull.size(); ++i) {
        const P& a = hull[i];
        const P& b = hull[(i + 1) % hull.size()];
        const double len = std::hypot(b.first - a.first, b.second - a.second);
        if (len < 1e-15) continue;
        // Turned by minus the edge's angle, the edge lies along u.
        const double c = (b.first - a.first) / len, sn = (b.second - a.second) / len;
        double lo[2] = {1e300, 1e300}, hi[2] = {-1e300, -1e300};
        for (const P& q : hull) {
            const double x = c * q.first + sn * q.second, y = -sn * q.first + c * q.second;
            lo[0] = std::min(lo[0], x), hi[0] = std::max(hi[0], x);
            lo[1] = std::min(lo[1], y), hi[1] = std::max(hi[1], y);
        }
        const double area = (hi[0] - lo[0]) * (hi[1] - lo[1]);
        if (!found || area < bestArea * (1 - 1e-9)) {
            found = true;
            bestArea = area;
            bestC = c;
            bestS = sn;
        }
    }
    if (!found) return;
    for (int32_t f : faces) {
        for (int32_t l : mesh.FaceLoops(f)) {
            double& x = uv[static_cast<size_t>(l) * 2];
            double& y = uv[static_cast<size_t>(l) * 2 + 1];
            const double nx = bestC * x + bestS * y, ny = -bestS * x + bestC * y;
            x = nx;
            y = ny;
        }
    }
}

// The way the mesh's `axis` coordinate (times `sign`) climbs over an island
// in the picture: each triangle's gradient of it in UV, scaled to the
// triangle's own size there (so a face standing straight along the axis
// counts 1, one lying across it 0), summed by the triangles' areas on the
// mesh. `lean` gets the sum's length over the summed area, 0 to 1.
static void Climb(const MeshData& mesh, const std::vector<int32_t>& faces, const std::vector<double>& uv, int axis, double sign,
                  double g[2], double& lean) {
    g[0] = g[1] = 0;
    double weight = 0;
    for (int32_t f : faces) {
        const std::vector<int32_t> ls = mesh.FaceLoops(f);
        for (size_t i = 1; i + 1 < ls.size(); ++i) {
            const int32_t l[3] = {ls[0], ls[i], ls[i + 1]};
            const float* p[3];
            double q[3][2];
            for (int k = 0; k < 3; ++k) {
                p[k] = mesh.Vertices()[static_cast<size_t>(mesh.Loops()[static_cast<size_t>(l[k])].v)].co;
                q[k][0] = uv[static_cast<size_t>(l[k]) * 2];
                q[k][1] = uv[static_cast<size_t>(l[k]) * 2 + 1];
            }
            const double e1[2] = {q[1][0] - q[0][0], q[1][1] - q[0][1]}, e2[2] = {q[2][0] - q[0][0], q[2][1] - q[0][1]};
            const double det = e1[0] * e2[1] - e1[1] * e2[0];
            double a[3], b[3], n[3];
            Sub(p[1], p[0], a);
            Sub(p[2], p[0], b);
            Cross(a, b, n);
            const double area = 0.5 * std::sqrt(Dot(n, n)), areaUV = 0.5 * std::fabs(det);
            if (!(areaUV > 1e-18) || !(area > 1e-18)) continue;
            const double d1 = sign * (p[1][axis] - p[0][axis]), d2 = sign * (p[2][axis] - p[0][axis]);
            // The gradient solves e1 . g = d1, e2 . g = d2; times the
            // picture's size of a metre here, it is the face's own slope.
            const double s = std::sqrt(areaUV / area);
            g[0] += area * s * (d1 * e2[1] - d2 * e1[1]) / det;
            g[1] += area * s * (e1[0] * d2 - e2[0] * d1) / det;
            weight += area;
        }
    }
    lean = weight > 0 ? std::hypot(g[0], g[1]) / weight : 0;
}

// Turns an island about the origin so the mesh's up runs up the picture
// (+v), as a painter holds a limb or a face. Up is +Y unless the op names
// an axis (`axis` 0..2, `sign` +1 or -1). With +Y by default, an island
// lying mostly across Y (a cap, a sole: Y leans under a half) takes the
// back (-Z) as its up instead, as a view from above has the front at the
// bottom, so a sole stands heel up. The turn is the exact angle, not a
// quarter: it follows the mesh, so a dial that changes the proportions
// leaves the island standing the same way. An island with no lean keeps
// Upright's turn.
static void UpAlongV(const MeshData& mesh, const std::vector<int32_t>& faces, std::vector<double>& uv, int axis, double sign, bool fallback) {
    double g[2], lean = 0;
    Climb(mesh, faces, uv, axis, sign, g, lean);
    if (fallback && lean < 0.5) {
        double gz[2], leanZ = 0;
        Climb(mesh, faces, uv, 2, -1.0, gz, leanZ);
        if (leanZ > lean) g[0] = gz[0], g[1] = gz[1], lean = leanZ;
    }
    if (!(lean > 1e-6)) return;
    // Turned by the angle from g to +v: g's direction goes to (0, 1).
    const double len = std::hypot(g[0], g[1]);
    const double c = g[1] / len, sn = g[0] / len;
    for (int32_t f : faces) {
        for (int32_t l : mesh.FaceLoops(f)) {
            double& x = uv[static_cast<size_t>(l) * 2];
            double& y = uv[static_cast<size_t>(l) * 2 + 1];
            const double nx = c * x - sn * y, ny = sn * x + c * y;
            x = nx;
            y = ny;
        }
    }
}

bool RunUnwrap(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    std::vector<int32_t> faces;
    if (!NamedFaces(op, mesh, "unwrap", faces, error)) return false;
    // up: the mesh direction each island stands along (+v); +Y when absent.
    int upAxis = 1;
    double upSign = 1;
    const bool upNamed = op.Find("up") != nullptr;
    if (upNamed) {
        const std::string up = op.StringOr("up", "");
        const std::string name = !up.empty() && (up[0] == '-' || up[0] == '+') ? up.substr(1) : up;
        upSign = !up.empty() && up[0] == '-' ? -1 : 1;
        upAxis = name == "x" ? 0 : name == "y" ? 1 : name == "z" ? 2 : -1;
        if (upAxis < 0) {
            error = "unwrap: up is the mesh direction an island stands along: \"y\" (the default), \"-y\", \"x\", \"-x\", \"z\" or \"-z\"";
            return false;
        }
    }
    Unwrapper u(mesh);
    for (int32_t f : faces) u.pieceOf[static_cast<size_t>(f)] = 0;
    const int32_t first = u.Split(faces, [](int32_t, int32_t) { return true; });

    std::vector<std::vector<int32_t>> pieces(static_cast<size_t>(first));
    for (int32_t f : faces) pieces[static_cast<size_t>(u.pieceOf[static_cast<size_t>(f)])].push_back(f);
    std::vector<int32_t> parent(mesh.Loops().size(), 0), wedgeOf(mesh.Loops().size(), -1);

    // A piece that is no disc splits by facing; its parts take new numbers
    // after the first pieces, so pieceOf stays one number a face.
    std::vector<int32_t> islandOf(mesh.Faces().size(), -1);
    int32_t islands = 0;
    size_t split = 0;
    int32_t nextNumber = first;
    for (const std::vector<int32_t>& piece : pieces) {
        bool disc = false;
        const int32_t wedges = u.Wedges(piece, parent, wedgeOf, disc);
        if (disc && u.Conformal(piece, wedgeOf, wedges)) {
            for (int32_t f : piece) islandOf[static_cast<size_t>(f)] = islands;
            ++islands;
            continue;
        }
        ++split;
        // Within this piece alone: faces facing one way join.
        std::vector<int32_t> facing(mesh.Faces().size(), -1);
        for (int32_t f : piece) facing[static_cast<size_t>(f)] = Facing(mesh, f);
        // Split numbers the parts from 0: shifted past every number given
        // so far, so no part shares one with a neighbour across a cut.
        const int32_t parts = u.Split(piece, [&](int32_t a, int32_t b) { return facing[static_cast<size_t>(a)] == facing[static_cast<size_t>(b)]; });
        for (int32_t f : piece) u.pieceOf[static_cast<size_t>(f)] += nextNumber;
        std::vector<std::vector<int32_t>> sub(static_cast<size_t>(parts));
        for (int32_t f : piece) sub[static_cast<size_t>(u.pieceOf[static_cast<size_t>(f)] - nextNumber)].push_back(f);
        nextNumber += parts;
        for (const std::vector<int32_t>& part : sub) {
            bool partDisc = false;
            const int32_t w = u.Wedges(part, parent, wedgeOf, partDisc);
            if (!partDisc || !u.Conformal(part, wedgeOf, w)) u.Planar(part);
            for (int32_t f : part) islandOf[static_cast<size_t>(f)] = islands;
            ++islands;
        }
    }

    std::vector<std::vector<int32_t>> byIsland(static_cast<size_t>(islands));
    for (int32_t f : faces) byIsland[static_cast<size_t>(islandOf[static_cast<size_t>(f)])].push_back(f);
    for (const std::vector<int32_t>& island : byIsland) {
        Upright(mesh, island, u.uv);
        UpAlongV(mesh, island, u.uv, upAxis, upSign, !upNamed);
    }

    // Mirrored halves flattened once (MeshStack.h): across the Symmetry's
    // plane, X when it is off; stack false lays them apart.
    const json::Value* stackValue = op.Find("stack");
    if (stackValue && !stackValue->IsBool()) {
        error = "unwrap: stack is true or false";
        return false;
    }
    int axis = -1;
    if (!OpSymmetry(op, axis, error)) {
        error = "unwrap: " + error;
        return false;
    }
    const int32_t stacked = (!stackValue || stackValue->AsBool()) ? StackMirroredIslands(mesh, axis < 0 ? 0 : axis, islandOf, islands, u.uv) : 0;

    auto m = std::make_shared<MeshData>(mesh);
    for (int32_t f : faces) {
        for (int32_t l : mesh.FaceLoops(f))
            m->SetLoopUV(l, static_cast<float>(u.uv[static_cast<size_t>(l) * 2]), static_cast<float>(u.uv[static_cast<size_t>(l) * 2 + 1]));
    }
    OpOutcome packed;
    // Islands stand as UpAlongV set them: no quarter turn unless asked.
    if (!PackIslands(op, *m, islandOf, islands, packed, error, false)) {
        error = "unwrap: " + (error.rfind("pack: ", 0) == 0 ? error.substr(6) : error);
        return false;
    }
    out = std::move(packed);
    out.op = "unwrap";
    out.label = "Unwrap " + Plural(faces.size(), "face", "faces") + " into " + Plural(static_cast<size_t>(islands), "UV island", "UV islands");
    out.factsJson = "\"unwrapped\":{\"islands\":" + std::to_string(islands) + ",\"split\":" + std::to_string(split) + ",\"mirrored\":" + std::to_string(stacked) + "}," + out.factsJson;
    return true;
}

void TransformFaceUVs(const MeshData& from, MeshData& to, const std::vector<int32_t>& faces, const double k[6]) {
    for (int32_t f : faces) {
        for (int32_t l : from.FaceLoops(f)) {
            const float* p = from.Loops()[static_cast<size_t>(l)].uv;
            const double u = p[0], v = p[1];
            to.SetLoopUV(l, static_cast<float>(k[0] * u + k[2] * v + k[4]), static_cast<float>(k[1] * u + k[3] * v + k[5]));
        }
    }
}

bool RunUVTransform(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* mv = op.Find("matrix");
    double k[6] = {1, 0, 0, 1, 0, 0};
    bool ok = mv && mv->IsArray() && mv->AsArray().size() == 6;
    for (size_t i = 0; ok && i < 6; ++i) {
        const json::Value& e = mv->AsArray()[i];
        ok = e.IsNumber() && std::isfinite(e.AsNumber());
        if (ok) k[i] = e.AsNumber();
    }
    if (!ok) {
        error = "uvTransform: matrix is [a, b, c, d, e, f]: u' = a u + c v + e, v' = b u + d v + f";
        return false;
    }
    std::vector<int32_t> faces;
    if (!NamedFaces(op, mesh, "uvTransform", faces, error)) return false;
    auto m = std::make_shared<MeshData>(mesh);
    TransformFaceUVs(mesh, *m, faces, k);
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Move the UVs of " + Plural(faces.size(), "face", "faces");
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

int32_t UVFaceAt(const MeshData& mesh, double u, double v, SlotMask slots) {
    const auto& loops = mesh.Loops();
    for (int32_t f = static_cast<int32_t>(mesh.Faces().size()) - 1; f >= 0; --f) {
        if ((mesh.Faces()[static_cast<size_t>(f)].flags & kHidden) || !mesh.InSlots(f, slots)) continue;
        const std::vector<int32_t> ls = mesh.FaceLoops(f);
        bool inside = false;
        for (size_t i = 0, j = ls.size() - 1; i < ls.size(); j = i++) {
            const float* a = loops[static_cast<size_t>(ls[i])].uv;
            const float* b = loops[static_cast<size_t>(ls[j])].uv;
            if ((a[1] > v) != (b[1] > v) && u < (b[0] - a[0]) * (v - a[1]) / (static_cast<double>(b[1]) - a[1]) + a[0]) inside = !inside;
        }
        if (inside) return f;
    }
    return kNone;
}

} // namespace magerie::mesh
