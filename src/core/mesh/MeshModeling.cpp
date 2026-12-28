#include "mesh/MeshModeling.h"

#include "json/Json.h"
#include "mesh/MeshBoxOps.h"
#include "mesh/MeshQuads.h"
#include "mesh/MeshRebuild.h"
#include "mesh/MeshShaping.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <map>
#include <numeric>
#include <set>

namespace magerie::mesh {

namespace {

const char* const kOpenBorder = "an edge on the mesh's open border (open borders come later)";

std::string Count(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

double Num(const json::Value& op, const char* key, double fallback) {
    const double v = op.NumberOr(key, fallback);
    return std::isfinite(v) ? v : fallback;
}

enum class Kind { Vert, Edge, Face };

// The ids under `key` as indices, ascending; "<op>: no face 7" when one is
// not in the mesh.
bool Indices(const json::Value& op, const char* key, Kind kind, const MeshData& m, const std::string& name,
             std::vector<int32_t>& out, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, key, ids, present)) {
        error = name + ": " + key + " is an array of ids";
        return false;
    }
    for (uint32_t id : ids) {
        const int32_t i = kind == Kind::Vert ? m.IndexOfVertex(id) : kind == Kind::Edge ? m.IndexOfEdge(id) : m.IndexOfFace(id);
        if (i == kNone) {
            error = name + ": no " + (kind == Kind::Vert ? "vertex " : kind == Kind::Edge ? "edge " : "face ") + std::to_string(id);
            return false;
        }
        out.push_back(i);
    }
    std::sort(out.begin(), out.end());
    return true;
}

// The faces round a vertex, ascending.
std::vector<int32_t> FacesAround(const MeshData& m, int32_t v) {
    std::set<int32_t> fs;
    for (int32_t e : m.VertexEdges(v)) for (int32_t f : m.EdgeFaces(e)) fs.insert(f);
    return {fs.begin(), fs.end()};
}

int32_t CornerOf(const std::vector<int32_t>& vs, int32_t v) {
    for (size_t i = 0; i < vs.size(); ++i) if (vs[i] == v) return static_cast<int32_t>(i);
    return kNone;
}

// True when face f runs a -> b.
bool Runs(const MeshData& m, int32_t f, int32_t a, int32_t b) {
    const auto vs = m.FaceVertices(f);
    const int32_t i = CornerOf(vs, a);
    return i != kNone && vs[(static_cast<size_t>(i) + 1) % vs.size()] == b;
}

struct Directed {
    int32_t a, b, face;
};

// A region's border: each edge of its faces that no other face of the
// region shares, in its face's winding.
std::vector<Directed> Border(const MeshData& m, const std::vector<char>& in, const std::vector<int32_t>& faces) {
    std::vector<Directed> out;
    for (int32_t f : faces) {
        const auto vs = m.FaceVertices(f);
        for (size_t i = 0; i < vs.size(); ++i) {
            const int32_t a = vs[i], b = vs[(i + 1) % vs.size()];
            int n = 0;
            for (int32_t g : m.EdgeFaces(m.FindEdge(a, b))) n += in[g] ? 1 : 0;
            if (n == 1) out.push_back({a, b, f});
        }
    }
    return out;
}

// The border as one closed loop of corners, or empty when it is not one.
std::vector<int32_t> OneLoop(const std::vector<Directed>& border) {
    std::map<int32_t, int32_t> next;
    for (const Directed& d : border) {
        if (next.count(d.a)) return {};
        next[d.a] = d.b;
    }
    if (next.empty()) return {};
    std::vector<int32_t> loop;
    int32_t v = next.begin()->first;
    do {
        loop.push_back(v);
        auto it = next.find(v);
        if (it == next.end() || loop.size() > next.size()) return {};
        v = it->second;
    } while (v != loop.front());
    return loop.size() == next.size() ? loop : std::vector<int32_t>{};
}

std::vector<int32_t> UniqueCorners(const MeshData& m, const std::vector<int32_t>& faces) {
    std::set<int32_t> vs;
    for (int32_t f : faces) for (int32_t v : m.FaceVertices(f)) vs.insert(v);
    return {vs.begin(), vs.end()};
}

// Extrude and inset make the same shape: the region keeps its vertices
// (moved), a copy of each border vertex stays behind for the faces around,
// and a wall quad joins each border edge to its copy.
bool RunRegion(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error, bool inset) {
    const std::string name = inset ? "inset" : "extrude";
    std::vector<int32_t> faces;
    if (!Indices(op, "faces", Kind::Face, m, name, faces, error)) return false;
    if (faces.empty()) {
        error = name + ": give faces";
        return false;
    }
    std::vector<char> in(m.Faces().size(), 0);
    for (int32_t f : faces) in[f] = 1;
    const std::vector<Directed> border = Border(m, in, faces);
    Vec3 normal{0, 0, 0};
    for (int32_t f : faces) normal = normal + UnitNormal(m, f);
    normal = Unit(normal);
    if (Length(normal) == 0) {
        error = name + ": the faces' normals cancel out";
        return false;
    }
    MeshRebuild rb(m);
    std::vector<int32_t> behind(m.Vertices().size(), kNone);
    for (const Directed& d : border) {
        for (int32_t v : {d.a, d.b}) if (behind[v] == kNone) behind[v] = rb.Add(PositionOf(m, v), {{v, 1.0}});
    }
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) hs.push_back(!in[f] && behind[v] != kNone ? behind[v] : rb.Keep(v));
        const size_t made = rb.MakeFace(hs, f, f);
        if (in[f]) rb.SelectFace(made);
    }
    for (const Directed& d : border) rb.MakeFace({rb.Keep(d.b), rb.Keep(d.a), behind[d.a], behind[d.b]}, kNone, d.face);

    const std::vector<int32_t> corners = UniqueCorners(m, faces);
    if (!inset) {
        const double distance = Num(op, "distance", 0);
        for (int32_t v : corners) rb.Move(rb.Keep(v), PositionOf(m, v) + normal * distance);
    } else {
        const double thickness = Num(op, "thickness", 0), depth = Num(op, "depth", 0);
        // Each border vertex moves inward along the mitre of its two border
        // edges, so the new ring is `thickness` wide all round.
        std::vector<Vec3> inPerp(m.Vertices().size(), Vec3{0, 0, 0}), outPerp(inPerp);
        for (const Directed& d : border) {
            const Vec3 inward = Unit(Cross(UnitNormal(m, d.face), PositionOf(m, d.b) - PositionOf(m, d.a)));
            if (Length(outPerp[d.a]) == 0) outPerp[d.a] = inward;
            if (Length(inPerp[d.b]) == 0) inPerp[d.b] = inward;
        }
        for (int32_t v : corners) {
            Vec3 p = PositionOf(m, v);
            if (behind[v] != kNone) {
                const Vec3 i1 = Length(inPerp[v]) > 0 ? inPerp[v] : outPerp[v];
                const Vec3 i2 = Length(outPerp[v]) > 0 ? outPerp[v] : inPerp[v];
                Vec3 mitre = Unit(i1 + i2);
                if (Length(mitre) == 0) mitre = i1;
                p = p + mitre * (thickness / std::max(Dot(mitre, i1), 0.2));
            }
            rb.Move(rb.Keep(v), p + normal * depth);
        }
    }
    return rb.Finish((inset ? "Inset " : "Extrude ") + Count(faces.size(), "face", "faces"), out, error);
}

// A number in -1..1 fixed by a place and a seed (Bevel's vary): the same
// corner gets the same number whatever else the mesh holds.
double PlaceSpread(const Vec3& p, double seed) {
    uint64_t h = 1469598103934665603ull ^ (static_cast<uint64_t>(std::llround(seed)) * 0x9E3779B97F4A7C15ull);
    for (double c : p) {
        h ^= static_cast<uint64_t>(std::llround(c * 1e4));
        h *= 1099511628211ull;
        h ^= h >> 29;
    }
    h *= 0xBF58476D1CE4E5B9ull;
    h ^= h >> 32;
    return static_cast<double>(h >> 11) * (2.0 / 9007199254740992.0) - 1.0;
}

// Bevel, one segment: each selected edge becomes a face `width` across.
// At an end, each face's corner is replaced by points slid along its
// unselected edges, or by a mitre point inside it between two selected
// edges; a hole left in the middle of a corner gets its own face.
// `vary` (0 to 0.9, default 0) moves each corner's width by up to that part
// of it, up or down, a number a corner fixed by `seed`: the cut then
// widens and narrows along an edge, as a worn block's does.
bool RunBevel(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> edges;
    if (!Indices(op, "edges", Kind::Edge, m, "bevel", edges, error)) return false;
    // No edges and an angle: every edge whose two faces bend more than that
    // many degrees (the Modifiers' Bevel, docs/design/painted-textures.md).
    const json::Value* angle = op.Find("angle");
    if (!op.Find("edges") && angle && angle->IsNumber()) {
        const double limit = std::cos(std::clamp(angle->AsNumber(), 0.0, 180.0) * 3.14159265358979323846 / 180.0);
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) {
            const auto fs = m.EdgeFaces(e);
            if (fs.size() == 2 && Dot(UnitNormal(m, fs[0]), UnitNormal(m, fs[1])) < limit - 1e-9) edges.push_back(e);
        }
        if (edges.empty()) {
            error = "bevel: no edge bends more than " + std::to_string(static_cast<int>(angle->AsNumber())) + " degrees";
            return false;
        }
    }
    if (edges.empty()) {
        error = "bevel: give edges";
        return false;
    }
    const double width = Num(op, "width", 0);
    if (!(width > 0)) {
        error = "bevel: width is above 0";
        return false;
    }
    const double vary = Num(op, "vary", 0), seed = Num(op, "seed", 1);
    if (!(vary >= 0 && vary <= 0.9) || !std::isfinite(seed)) {
        error = "bevel: vary is 0 to 0.9 (how far a corner's width wanders), seed a number";
        return false;
    }
    std::vector<char> sel(m.Edges().size(), 0), beveled(m.Vertices().size(), 0);
    for (int32_t e : edges) {
        const size_t n = m.EdgeFaces(e).size();
        if (n != 2) {
            error = n < 2 ? std::string("bevel: ") + kOpenBorder : "bevel: an edge shared by more than two faces";
            return false;
        }
        sel[e] = 1;
        beveled[m.Edges()[e].v[0]] = beveled[m.Edges()[e].v[1]] = 1;
    }
    for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v) {
        if (!beveled[v]) continue;
        for (int32_t e : m.VertexEdges(v)) {
            if (m.EdgeFaces(e).size() != 2) {
                error = std::string("bevel: ") + kOpenBorder;
                return false;
            }
        }
    }
    MeshRebuild rb(m);
    const size_t nf = m.Faces().size();
    std::vector<std::vector<int32_t>> own(nf);   // per face, per corner
    std::map<std::pair<int32_t, int32_t>, std::pair<Vec3, int>> want;   // (vertex, edge) -> sum, count
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        const auto vs = m.FaceVertices(f);
        const size_t n = vs.size();
        own[f].assign(n, kNone);
        for (size_t i = 0; i < n; ++i) {
            const int32_t v = vs[i];
            if (!beveled[v]) continue;
            const int32_t u = vs[(i + n - 1) % n], x = vs[(i + 1) % n];
            const int32_t ein = m.FindEdge(u, v), eout = m.FindEdge(v, x);
            const Vec3 p = PositionOf(m, v);
            const Vec3 toU = PositionOf(m, u) - p, toX = PositionOf(m, x) - p;
            const double s = std::max(Length(Cross(Unit(toU), Unit(toX))), 0.05);
            const double here = vary > 0 ? width * (1.0 + vary * PlaceSpread(p, seed)) : width;
            if (sel[ein] && sel[eout]) {
                own[f][i] = rb.Add(p + (Unit(toU) + Unit(toX)) * (here / s), {{v, 1.0}});
            } else if (sel[ein] || sel[eout]) {
                const Vec3 along = sel[ein] ? toX : toU;
                const int32_t e = sel[ein] ? eout : ein;
                auto& w = want[{v, e}];
                w.first = w.first + p + Unit(along) * std::min(here / s, 0.45 * Length(along));
                w.second += 1;
            }
        }
    }
    std::map<std::pair<int32_t, int32_t>, int32_t> slide;
    for (const auto& [key, w] : want) slide[key] = rb.Add(w.first * (1.0 / w.second), {{key.first, 1.0}});
    auto slideOr = [&](int32_t v, int32_t e) {
        auto it = slide.find({v, e});
        return it != slide.end() ? it->second : rb.Keep(v);
    };
    // Each face's corner lists; the faces themselves.
    std::vector<std::vector<std::vector<int32_t>>> lists(nf);
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        const auto vs = m.FaceVertices(f);
        const size_t n = vs.size();
        lists[f].resize(n);
        std::vector<int32_t> hs;
        for (size_t i = 0; i < n; ++i) {
            const int32_t v = vs[i];
            if (!beveled[v]) {
                hs.push_back(rb.Keep(v));
                continue;
            }
            const int32_t ein = m.FindEdge(vs[(i + n - 1) % n], v), eout = m.FindEdge(v, vs[(i + 1) % n]);
            int32_t mine = own[f][i];
            if (mine == kNone && sel[ein]) mine = slideOr(v, eout);
            if (mine == kNone && sel[eout]) mine = slideOr(v, ein);
            own[f][i] = mine;
            const int32_t inPt = sel[ein] ? mine : slideOr(v, ein);
            const int32_t outPt = sel[eout] ? mine : slideOr(v, eout);
            std::vector<int32_t> list;
            for (int32_t h : {inPt, mine, outPt}) {
                if (h != kNone && (list.empty() || list.back() != h)) list.push_back(h);
            }
            lists[f][i] = list;
            hs.insert(hs.end(), list.begin(), list.end());
        }
        rb.MakeFace(hs, f, f);
    }
    auto ownAt = [&](int32_t f, int32_t v) { return own[f][CornerOf(m.FaceVertices(f), v)]; };
    // The chamfers: f runs a -> b, g runs b -> a.
    std::map<int32_t, std::pair<int32_t, int32_t>> sides;
    for (int32_t e : edges) {
        const int32_t a = m.Edges()[e].v[0], b = m.Edges()[e].v[1];
        auto fs = m.EdgeFaces(e);
        int32_t f = fs[0], g = fs[1];
        if (!Runs(m, f, a, b)) std::swap(f, g);
        sides[e] = {f, g};
        rb.SelectFace(rb.MakeFace({ownAt(f, b), ownAt(f, a), ownAt(g, a), ownAt(g, b)}, kNone, f));
    }
    // The corners: walk the hole each beveled vertex leaves, from the edges
    // round it reversed (its faces' corner lists and the chamfers' ends).
    for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v) {
        if (!beveled[v]) continue;
        std::map<int32_t, int32_t> next;
        bool ok = true;
        auto hole = [&](int32_t x, int32_t y) {
            if (x == y) return;
            auto it = next.find(x);
            if (it != next.end() && it->second != y) ok = false;
            next[x] = y;
        };
        const auto around = FacesAround(m, v);
        for (int32_t f : around) {
            const auto& list = lists[f][CornerOf(m.FaceVertices(f), v)];
            for (size_t k = 0; k + 1 < list.size(); ++k) hole(list[k + 1], list[k]);
        }
        for (int32_t e : m.VertexEdges(v)) {
            if (!sel[e]) continue;
            const auto [f, g] = sides[e];
            if (m.Edges()[e].v[0] == v) hole(ownAt(g, v), ownAt(f, v));
            else hole(ownAt(f, v), ownAt(g, v));
        }
        if (next.empty()) continue;
        std::vector<int32_t> cycle;
        int32_t x = next.begin()->first;
        while (ok && cycle.size() <= next.size()) {
            cycle.push_back(x);
            auto it = next.find(x);
            if (it == next.end()) { ok = false; break; }
            x = it->second;
            if (x == cycle.front()) break;
        }
        if (!ok || cycle.size() != next.size()) {
            error = "bevel: could not close the corner at vertex " + std::to_string(m.Vertices()[v].id);
            return false;
        }
        if (cycle.size() >= 3) rb.MakeFace(cycle, kNone, around.front());
    }
    return rb.Finish("Bevel " + Count(edges.size(), "edge", "edges"), out, error);
}

// Loop cut: the ring of quads across an edge, each split by `cuts` new
// edges; the new points sit at `factor` from the same side all round.
bool RunLoopCut(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    const json::Value* ev = op.Find("edge");
    if (!ev || !ev->IsNumber() || !(ev->AsNumber() >= 1)) {
        error = "loopCut: give edge, an edge id";
        return false;
    }
    const uint32_t id = static_cast<uint32_t>(ev->AsNumber());
    const int32_t e0 = m.IndexOfEdge(id);
    if (e0 == kNone) {
        error = "loopCut: no edge " + std::to_string(id);
        return false;
    }
    const int cuts = std::clamp(static_cast<int>(Num(op, "cuts", 1)), 1, 64);
    const double factor = std::clamp(Num(op, "factor", 0.5), 0.02, 0.98);
    auto across = [&](int32_t f, int32_t e) -> int32_t {
        const auto ls = m.FaceLoops(f);
        if (ls.size() != 4) return kNone;
        for (size_t k = 0; k < 4; ++k) if (m.Loops()[ls[k]].e == e) return m.Loops()[ls[(k + 2) % 4]].e;
        return kNone;
    };
    bool closed = false;
    auto walk = [&](int32_t f, std::vector<int32_t>& es, std::vector<int32_t>& qs) {
        int32_t e = e0;
        while (f != kNone) {
            const int32_t o = across(f, e);
            if (o == kNone || std::find(qs.begin(), qs.end(), f) != qs.end()) return;
            qs.push_back(f);
            if (o == e0) { closed = true; return; }
            es.push_back(o);
            const auto fs = m.EdgeFaces(o);
            if (fs.size() != 2) return;
            f = fs[0] == f ? fs[1] : fs[0];
            e = o;
        }
    };
    const auto start = m.EdgeFaces(e0);
    std::vector<int32_t> es1, qs1, es2, qs2;
    if (!start.empty()) walk(start[0], es1, qs1);
    if (!closed && start.size() == 2) walk(start[1], es2, qs2);
    std::vector<int32_t> ring(es2.rbegin(), es2.rend()), quads(qs2.rbegin(), qs2.rend());
    ring.push_back(e0);
    ring.insert(ring.end(), es1.begin(), es1.end());
    quads.insert(quads.end(), qs1.begin(), qs1.end());
    if (quads.empty()) {
        error = "loopCut: the edge has no quad beside it";
        return false;
    }
    // Each ring edge's start, carried across each quad by its rails.
    std::map<int32_t, int32_t> at;   // ring edge -> its place in `ring`
    for (size_t i = 0; i < ring.size(); ++i) at[ring[i]] = static_cast<int32_t>(i);
    std::vector<int32_t> startOf(ring.size(), kNone);
    startOf[0] = m.Edges()[ring[0]].v[0];
    for (size_t i = 0; i + 1 < ring.size(); ++i) {
        const auto vs = m.FaceVertices(quads[i]);
        const int32_t s = startOf[i];
        const int32_t k = CornerOf(vs, s);
        const Edge& ed = m.Edges()[ring[i]];
        const int32_t other = ed.v[0] == s ? ed.v[1] : ed.v[0];
        const int32_t prev = vs[(k + 3) % 4], next = vs[(k + 1) % 4];
        startOf[i + 1] = prev == other ? next : prev;
    }
    std::vector<char> inQuad(m.Faces().size(), 0);
    for (int32_t q : quads) inQuad[q] = 1;
    MeshRebuild rb(m);
    std::vector<std::vector<int32_t>> points(ring.size());
    for (size_t i = 0; i < ring.size(); ++i) {
        const Edge& ed = m.Edges()[ring[i]];
        const int32_t endOf = ed.v[0] == startOf[i] ? ed.v[1] : ed.v[0];
        const Vec3 a = PositionOf(m, startOf[i]), b = PositionOf(m, endOf);
        for (int k = 1; k <= cuts; ++k) {
            const double t = cuts == 1 ? factor : static_cast<double>(k) / (cuts + 1);
            points[i].push_back(rb.Add(a + (b - a) * t, {{startOf[i], 1.0 - t}, {endOf, t}}));
        }
    }
    // The new points on edge a-b, in the order a face running a -> b meets them.
    auto inserted = [&](int32_t a, int32_t b) -> std::vector<int32_t> {
        auto it = at.find(m.FindEdge(a, b));
        if (it == at.end()) return {};
        std::vector<int32_t> p = points[it->second];
        if (startOf[it->second] != a) std::reverse(p.begin(), p.end());
        return p;
    };
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        const auto vs = m.FaceVertices(f);
        const size_t n = vs.size();
        if (!inQuad[f]) {
            std::vector<int32_t> hs;
            for (size_t i = 0; i < n; ++i) {
                hs.push_back(rb.Keep(vs[i]));
                for (int32_t h : inserted(vs[i], vs[(i + 1) % n])) hs.push_back(h);
            }
            rb.MakeFace(hs, f, f);
            continue;
        }
        size_t k = 0, ringEdges = 0;
        for (size_t i = 0; i < 4; ++i) {
            if (at.count(m.FindEdge(vs[i], vs[(i + 1) % 4]))) {
                if (ringEdges++ == 0) k = i;
            }
        }
        if (ringEdges != 2) {
            error = "loopCut: the ring crosses itself";
            return false;
        }
        const int32_t a = vs[k], b = vs[(k + 1) % 4], c = vs[(k + 2) % 4], d = vs[(k + 3) % 4];
        std::vector<int32_t> as{rb.Keep(a)}, cs{rb.Keep(c)};
        for (int32_t h : inserted(a, b)) as.push_back(h);
        as.push_back(rb.Keep(b));
        for (int32_t h : inserted(c, d)) cs.push_back(h);
        cs.push_back(rb.Keep(d));
        std::reverse(cs.begin(), cs.end());
        for (int j = 0; j <= cuts; ++j) {
            rb.MakeFace({as[j], as[j + 1], cs[j + 1], cs[j]}, j == 0 ? f : kNone, f);
            if (j > 0) rb.SelectEdge(as[j], cs[j]);
        }
    }
    return rb.Finish("Loop cut", out, error);
}

// Merge: at the centre, the vertices become one at their middle; by
// distance, each group lying within `distance` of each other does. The
// lowest id in a group stays.
bool RunMerge(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> verts;
    if (!Indices(op, "verts", Kind::Vert, m, "merge", verts, error)) return false;
    if (verts.size() < 2) {
        error = "merge: give two or more vertices";
        return false;
    }
    const std::string at = op.StringOr("at", "centre");
    if (at != "centre" && at != "distance") {
        error = "merge: at is centre or distance";
        return false;
    }
    const size_t nv = m.Vertices().size();
    std::vector<int32_t> parent(nv);
    std::iota(parent.begin(), parent.end(), 0);
    std::function<int32_t(int32_t)> root = [&](int32_t v) { return parent[v] == v ? v : parent[v] = root(parent[v]); };
    auto join = [&](int32_t a, int32_t b) {
        a = root(a), b = root(b);
        if (a == b) return;
        if (m.Vertices()[a].id < m.Vertices()[b].id) parent[b] = a;
        else parent[a] = b;
    };
    if (at == "centre") {
        for (size_t i = 1; i < verts.size(); ++i) join(verts[0], verts[i]);
    } else {
        const double d = std::max(Num(op, "distance", 0.001), 0.0);
        std::vector<int32_t> byX = verts;
        std::sort(byX.begin(), byX.end(), [&](int32_t a, int32_t b) {
            const double xa = m.Vertices()[a].co[0], xb = m.Vertices()[b].co[0];
            return xa != xb ? xa < xb : a < b;
        });
        for (size_t i = 0; i < byX.size(); ++i) {
            const Vec3 p = PositionOf(m, byX[i]);
            for (size_t j = i + 1; j < byX.size(); ++j) {
                const Vec3 q = PositionOf(m, byX[j]);
                if (q[0] - p[0] > d) break;
                if (Length(q - p) <= d) join(byX[i], byX[j]);
            }
        }
    }
    std::map<int32_t, std::vector<int32_t>> groups;
    for (int32_t v : verts) groups[root(v)].push_back(v);
    size_t merged = 0;
    for (const auto& [r, g] : groups) merged += g.size() > 1 ? g.size() : 0;
    if (merged == 0) {
        out.edit = false;
        out.label = "Merge 0 vertices";
        return true;
    }
    MeshRebuild rb(m);
    for (const auto& [r, g] : groups) {
        if (g.size() < 2) continue;
        Vec3 c{0, 0, 0};
        for (int32_t v : g) c = c + PositionOf(m, v);
        rb.Move(rb.Keep(r), c * (1.0 / g.size()));
        rb.SelectVertex(rb.Keep(r));
    }
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> vs;
        for (int32_t v : m.FaceVertices(f)) {
            const int32_t r = root(v);
            if (vs.empty() || vs.back() != r) vs.push_back(r);
        }
        while (vs.size() > 1 && vs.front() == vs.back()) vs.pop_back();
        std::vector<int32_t> sorted = vs;
        std::sort(sorted.begin(), sorted.end());
        // A face pinched through one corner twice, or under three, goes.
        if (vs.size() < 3 || std::adjacent_find(sorted.begin(), sorted.end()) != sorted.end()) continue;
        std::vector<int32_t> hs;
        for (int32_t v : vs) hs.push_back(rb.Keep(v));
        rb.MakeFace(hs, f, f);
    }
    return rb.Finish("Merge " + Count(merged, "vertex", "vertices"), out, error);
}

// Bridge: two loops of the same length joined by a ring of quads, each
// loop the corners of a face (the face goes) or an open border.
bool RunBridge(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    const char* const usage = "bridge: give two faces, or the edges of two open loops";
    std::vector<int32_t> faces, edges;
    if (!Indices(op, "faces", Kind::Face, m, "bridge", faces, error)) return false;
    if (!Indices(op, "edges", Kind::Edge, m, "bridge", edges, error)) return false;
    std::vector<std::vector<int32_t>> loops;
    std::vector<char> drop(m.Faces().size(), 0);
    int32_t like = kNone;
    if (faces.size() == 2 && edges.empty()) {
        for (int32_t f : faces) {
            loops.push_back(m.FaceVertices(f));
            drop[f] = 1;
        }
        like = faces[0];
    } else if (faces.empty() && !edges.empty()) {
        // Each border edge as the missing face beside it would run it.
        std::map<int32_t, int32_t> next;
        for (int32_t e : edges) {
            const auto fs = m.EdgeFaces(e);
            if (fs.size() != 1) {
                error = "bridge: an edge that is not on an open border";
                return false;
            }
            const int32_t a = m.Edges()[e].v[0], b = m.Edges()[e].v[1];
            const bool ab = Runs(m, fs[0], a, b);
            const int32_t from = ab ? b : a, to = ab ? a : b;
            if (next.count(from)) {
                error = usage;
                return false;
            }
            next[from] = to;
            if (like == kNone) like = fs[0];
        }
        std::set<int32_t> seen;
        for (const auto& [first, unused] : next) {
            if (seen.count(first)) continue;
            std::vector<int32_t> loop;
            int32_t v = first;
            do {
                if (!next.count(v) || seen.count(v)) {
                    error = usage;
                    return false;
                }
                seen.insert(v);
                loop.push_back(v);
                v = next[v];
            } while (v != first);
            loops.push_back(loop);
        }
    }
    if (loops.size() != 2) {
        error = usage;
        return false;
    }
    const auto& la = loops[0];
    const auto& lb = loops[1];
    const size_t n = la.size();
    if (lb.size() != n) {
        error = "bridge: the two loops have " + std::to_string(n) + " and " + std::to_string(lb.size()) + " corners; give two of the same";
        return false;
    }
    for (int32_t v : la) {
        if (std::find(lb.begin(), lb.end(), v) != lb.end()) {
            error = "bridge: the two loops share a corner";
            return false;
        }
    }
    // a_i meets b_(k - i): the k with the shortest joins.
    size_t best = 0;
    double bestCost = -1;
    for (size_t k = 0; k < n; ++k) {
        double cost = 0;
        for (size_t i = 0; i < n; ++i) {
            const Vec3 d = PositionOf(m, la[i]) - PositionOf(m, lb[(k + n - i) % n]);
            cost += Dot(d, d);
        }
        if (bestCost < 0 || cost < bestCost - 1e-12) {
            bestCost = cost;
            best = k;
        }
    }
    MeshRebuild rb(m);
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        if (drop[f]) continue;
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) hs.push_back(rb.Keep(v));
        rb.MakeFace(hs, f, f);
    }
    for (size_t i = 0; i < n; ++i) {
        const int32_t b0 = lb[(best + 2 * n - i - 1) % n], b1 = lb[(best + n - i) % n];
        rb.SelectFace(rb.MakeFace({rb.Keep(la[i]), rb.Keep(la[(i + 1) % n]), rb.Keep(b0), rb.Keep(b1)}, kNone, like));
    }
    return rb.Finish("Bridge", out, error);
}

// Which of verts, edges, faces the op gives: exactly one, or an error.
bool OneKind(const json::Value& op, const MeshData& m, const std::string& name, Kind& kind,
             std::vector<int32_t>& items, std::string& error) {
    std::vector<int32_t> vs, es, fs;
    if (!Indices(op, "verts", Kind::Vert, m, name, vs, error)) return false;
    if (!Indices(op, "edges", Kind::Edge, m, name, es, error)) return false;
    if (!Indices(op, "faces", Kind::Face, m, name, fs, error)) return false;
    const int given = (vs.empty() ? 0 : 1) + (es.empty() ? 0 : 1) + (fs.empty() ? 0 : 1);
    if (given != 1) {
        error = name + ": give verts, edges or faces";
        return false;
    }
    kind = !vs.empty() ? Kind::Vert : !es.empty() ? Kind::Edge : Kind::Face;
    items = !vs.empty() ? vs : !es.empty() ? es : fs;
    return true;
}

std::string Named(Kind kind, size_t n) {
    return kind == Kind::Vert ? Count(n, "vertex", "vertices") : kind == Kind::Edge ? Count(n, "edge", "edges") : Count(n, "face", "faces");
}

// Whether b lies on the straight line from a to c, between them.
bool OnStraightRun(const MeshData& m, int32_t a, int32_t b, int32_t c) {
    const Vec3 in = Unit(PositionOf(m, b) - PositionOf(m, a)), out = Unit(PositionOf(m, c) - PositionOf(m, b));
    return Dot(in, out) > 0 && Length(Cross(in, out)) < 1e-4;
}

// Dissolve: the faces round each vertex, across each edge, or the touching
// faces, become one face each; for edges and faces, as Maya's Delete Edge,
// an end left on two edges goes too. On the mesh's open border such an end
// is the outline's: faces keep it, edges drop it on a straight run only (a
// loop cut taken back out of a sheet), so the outline never changes.
bool RunDissolve(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    Kind kind;
    std::vector<int32_t> items;
    if (!OneKind(op, m, "dissolve", kind, items, error)) return false;
    const size_t nf = m.Faces().size(), nv = m.Vertices().size();
    std::vector<int32_t> parent(nf);
    std::iota(parent.begin(), parent.end(), 0);
    std::function<int32_t(int32_t)> root = [&](int32_t f) { return parent[f] == f ? f : parent[f] = root(parent[f]); };
    auto join = [&](int32_t a, int32_t b) {
        a = root(a), b = root(b);
        if (a != b) parent[std::max(a, b)] = std::min(a, b);
    };
    std::vector<char> inGroup(nf, 0), gone(nv, 0), loose(nv, 0);
    if (kind == Kind::Vert) {
        for (int32_t v : items) {
            const auto fs = FacesAround(m, v);
            for (int32_t f : fs) {
                inGroup[f] = 1;
                join(fs.front(), f);
            }
            gone[v] = 1;
        }
    } else if (kind == Kind::Edge) {
        for (int32_t e : items) {
            const auto fs = m.EdgeFaces(e);
            if (fs.size() != 2) {
                error = std::string("dissolve: ") + kOpenBorder;
                return false;
            }
            inGroup[fs[0]] = inGroup[fs[1]] = 1;
            join(fs[0], fs[1]);
            loose[m.Edges()[e].v[0]] = loose[m.Edges()[e].v[1]] = 1;
        }
    } else {
        std::vector<char> chosen(nf, 0);
        for (int32_t f : items) chosen[f] = inGroup[f] = 1;
        for (int32_t f : items) {
            for (int32_t l : m.FaceLoops(f)) {
                const int32_t e = m.Loops()[l].e;
                for (int32_t g : m.EdgeFaces(e)) {
                    if (g == f || !chosen[g]) continue;
                    join(f, g);
                    loose[m.Edges()[e].v[0]] = loose[m.Edges()[e].v[1]] = 1;
                }
            }
        }
    }
    std::map<int32_t, std::vector<int32_t>> groups;
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) if (inGroup[f]) groups[root(f)].push_back(f);
    // The result's faces as corner lists, in old face order.
    std::vector<std::pair<int32_t, std::vector<int32_t>>> result;
    std::vector<int32_t> mergedFaces;
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        if (!inGroup[f]) {
            result.push_back({f, m.FaceVertices(f)});
            continue;
        }
        if (root(f) != f) continue;
        const auto& group = groups[f];
        std::vector<char> in(nf, 0);
        for (int32_t g : group) in[g] = 1;
        std::vector<int32_t> loop = OneLoop(Border(m, in, group));
        if (loop.empty()) {
            error = "dissolve: the faces would make one face with a hole in it";
            return false;
        }
        std::vector<int32_t> kept;
        for (int32_t v : loop) if (!gone[v]) kept.push_back(v);
        result.push_back({f, kept});
        mergedFaces.push_back(f);
    }
    // An end of a dissolved edge left on two edges goes from every face.
    std::map<int32_t, std::set<int32_t>> neighbours;
    for (const auto& [f, vs] : result) {
        for (size_t i = 0; i < vs.size(); ++i) {
            const int32_t a = vs[i], b = vs[(i + 1) % vs.size()];
            neighbours[a].insert(b);
            neighbours[b].insert(a);
        }
    }
    std::vector<char> border(nv, 0);
    for (size_t e = 0; e < m.Edges().size(); ++e) {
        if (m.EdgeFaces(static_cast<int32_t>(e)).size() == 1) border[m.Edges()[e].v[0]] = border[m.Edges()[e].v[1]] = 1;
    }
    for (int32_t v = 0; v < static_cast<int32_t>(nv); ++v) {
        if (!loose[v] || neighbours[v].size() != 2) continue;
        const bool straight = OnStraightRun(m, *neighbours[v].begin(), v, *neighbours[v].rbegin());
        if (!border[v] || (kind == Kind::Edge && straight)) gone[v] = 1;
    }
    MeshRebuild rb(m);
    for (const auto& [f, vs] : result) {
        std::vector<int32_t> hs;
        for (int32_t v : vs) if (!gone[v]) hs.push_back(rb.Keep(v));
        const size_t made = rb.MakeFace(hs, f, f);
        if (std::find(mergedFaces.begin(), mergedFaces.end(), f) != mergedFaces.end()) rb.SelectFace(made);
    }
    return rb.Finish("Dissolve " + Named(kind, items.size()), out, error);
}

// Delete: the faces, or every face using the edges or vertices; whatever
// no face uses any more goes with them.
bool RunDelete(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    Kind kind;
    std::vector<int32_t> items;
    if (!OneKind(op, m, "delete", kind, items, error)) return false;
    std::vector<char> drop(m.Faces().size(), 0);
    for (int32_t i : items) {
        if (kind == Kind::Face) drop[i] = 1;
        else if (kind == Kind::Edge) for (int32_t f : m.EdgeFaces(i)) drop[f] = 1;
        else for (int32_t f : FacesAround(m, i)) drop[f] = 1;
    }
    MeshRebuild rb(m);
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        if (drop[f]) continue;
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) hs.push_back(rb.Keep(v));
        rb.MakeFace(hs, f, f);
    }
    return rb.Finish("Delete " + Named(kind, items.size()), out, error);
}

} // namespace

bool IsModelingOp(const std::string& name) {
    return name == "extrude" || name == "inset" || name == "bevel" || name == "loopCut" || name == "merge" ||
           name == "bridge" || name == "dissolve" || name == "delete" || name == "trisToQuads" || name == "triangulate" || IsBoxOp(name) ||
           IsShapingOp(name);
}

namespace {

bool RunOneModelingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    if (name == "extrude") return RunRegion(op, mesh, out, error, false);
    if (name == "inset") return RunRegion(op, mesh, out, error, true);
    if (name == "bevel") return RunBevel(op, mesh, out, error);
    if (name == "loopCut") return RunLoopCut(op, mesh, out, error);
    if (name == "merge") return RunMerge(op, mesh, out, error);
    if (name == "bridge") return RunBridge(op, mesh, out, error);
    if (name == "dissolve") return RunDissolve(op, mesh, out, error);
    if (name == "delete") return RunDelete(op, mesh, out, error);
    if (name == "trisToQuads") return RunTrisToQuads(op, mesh, out, error);
    if (name == "triangulate") return RunTriangulate(op, mesh, out, error);
    if (IsBoxOp(name)) return RunBoxOp(op, mesh, out, error);
    error = "no modeling op \"" + name + "\"";
    return false;
}

} // namespace

bool RunModelingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    int axis = -1;
    if (!OpSymmetry(op, axis, error)) return false;
    // The shaping ops mirror their own moves (MeshShaping.h).
    if (IsShapingOp(op.StringOr("op", ""))) return RunShapingOp(op, mesh, out, error);
    // Tris to Quads pairs both sides at once itself (MeshQuads.h).
    if (axis < 0 || op.StringOr("op", "") == "trisToQuads") return RunOneModelingOp(op, mesh, out, error);
    return RunSymmetricModeling(op, mesh, axis, RunOneModelingOp, out, error);
}

} // namespace magerie::mesh
