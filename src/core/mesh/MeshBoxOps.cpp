#include "mesh/MeshBoxOps.h"

#include "json/Json.h"
#include "mesh/MeshParts.h"
#include "mesh/MeshRebuild.h"

#include <algorithm>
#include <cmath>
#include <deque>
#include <map>
#include <set>

namespace magerie::mesh {

namespace {

std::string Count(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

enum class Kind { Vert, Edge, Face };

// The ids under `key` as indices, ascending; "<op>: no face 7" when one is
// not in the mesh.
bool Indices(const json::Value& op, const char* key, Kind kind, const MeshData& m, const std::string& name,
             std::vector<int32_t>& out, std::string& error, bool* present = nullptr) {
    std::vector<uint32_t> ids;
    bool here = false;
    if (!OpIds(op, key, ids, here)) {
        error = name + ": " + key + " is an array of ids";
        return false;
    }
    if (present) *present = here;
    for (uint32_t id : ids) {
        const int32_t i = kind == Kind::Vert ? m.IndexOfVertex(id) : kind == Kind::Edge ? m.IndexOfEdge(id) : m.IndexOfFace(id);
        if (i == kNone) {
            error = name + ": no " + (kind == Kind::Vert ? "vertex " : kind == Kind::Edge ? "edge " : "face ") + std::to_string(id);
            return false;
        }
        out.push_back(i);
    }
    std::sort(out.begin(), out.end());
    out.erase(std::unique(out.begin(), out.end()), out.end());
    return true;
}

bool NeedSome(const std::vector<int32_t>& items, const std::string& name, const char* key, std::string& error) {
    if (!items.empty()) return true;
    error = name + ": give " + key;
    return false;
}

int32_t CornerOf(const std::vector<int32_t>& vs, int32_t v) {
    for (size_t i = 0; i < vs.size(); ++i) if (vs[i] == v) return static_cast<int32_t>(i);
    return kNone;
}

// Every face as it is: its corners kept, its id and look its own.
void KeepAll(const MeshData& m, MeshRebuild& rb) {
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) hs.push_back(rb.Keep(v));
        rb.MakeFace(hs, f, f);
    }
}

// A cut through faces, for connect and knife: the points first (on edges,
// or vertices), then the faces with the new points in their sides, then
// each split along a segment between two points of one face.
class Cutter {
public:
    explicit Cutter(const MeshData& m) : _m(m), _rb(m) {}

    /** A point on edge `e` at `t` from its first end; a vertex near an end. */
    int32_t OnEdge(int32_t e, double t) {
        const Edge& ed = _m.Edges()[static_cast<size_t>(e)];
        if (t <= 1e-6) return _rb.Keep(ed.v[0]);
        if (t >= 1 - 1e-6) return _rb.Keep(ed.v[1]);
        auto& pts = _onEdge[e];
        for (const auto& [pt, h] : pts) if (std::fabs(pt - t) < 1e-6) return h;
        const Vec3 a = PositionOf(_m, ed.v[0]), b = PositionOf(_m, ed.v[1]);
        const int32_t h = _rb.Add(a + (b - a) * t, {{ed.v[0], 1 - t}, {ed.v[1], t}});
        pts.emplace_back(t, h);
        return h;
    }
    int32_t AtVertex(int32_t v) { return _rb.Keep(v); }

    /** The faces, with every point on their sides; call once, before Split. */
    void Build() {
        for (auto& [e, pts] : _onEdge) std::sort(pts.begin(), pts.end());
        for (int32_t f = 0; f < static_cast<int32_t>(_m.Faces().size()); ++f) {
            const auto vs = _m.FaceVertices(f);
            Poly p;
            p.origin = f;
            for (size_t i = 0; i < vs.size(); ++i) {
                const int32_t a = vs[i], b = vs[(i + 1) % vs.size()];
                p.hs.push_back(_rb.Keep(a));
                auto it = _onEdge.find(_m.FindEdge(a, b));
                if (it == _onEdge.end()) continue;
                const bool forward = _m.Edges()[static_cast<size_t>(it->first)].v[0] == a;
                if (forward) for (const auto& pt : it->second) p.hs.push_back(pt.second);
                else for (auto r = it->second.rbegin(); r != it->second.rend(); ++r) p.hs.push_back(r->second);
            }
            _polys.push_back(std::move(p));
        }
    }

    /** Splits the face that holds both points. False when none does; true
     *  with nothing made when they are one side of a face already. */
    bool Split(int32_t hp, int32_t hq) {
        if (hp == hq) return true;
        for (size_t k = 0; k < _polys.size(); ++k) {
            const auto& hs = _polys[k].hs;
            const int32_t ip = CornerOf(hs, hp), iq = CornerOf(hs, hq);
            if (ip == kNone || iq == kNone) continue;
            const size_t n = hs.size();
            if ((static_cast<size_t>(ip) + 1) % n == static_cast<size_t>(iq) || (static_cast<size_t>(iq) + 1) % n == static_cast<size_t>(ip)) return true;
            std::vector<int32_t> one, two;
            for (size_t i = static_cast<size_t>(ip);; i = (i + 1) % n) {
                one.push_back(hs[i]);
                if (i == static_cast<size_t>(iq)) break;
            }
            for (size_t i = static_cast<size_t>(iq);; i = (i + 1) % n) {
                two.push_back(hs[i]);
                if (i == static_cast<size_t>(ip)) break;
            }
            Poly second;
            second.origin = _polys[k].origin;
            second.fresh = true;
            second.hs = std::move(two);
            _polys[k].hs = std::move(one);
            _polys.push_back(std::move(second));
            _cuts.push_back({hp, hq});
            return true;
        }
        return false;
    }

    size_t Cuts() const { return _cuts.size(); }

    bool Finish(const std::string& label, OpOutcome& out, std::string& error) {
        for (const Poly& p : _polys) _rb.MakeFace(p.hs, p.fresh ? kNone : p.origin, p.origin);
        for (const auto& c : _cuts) _rb.SelectEdge(c[0], c[1]);
        return _rb.Finish(label, out, error);
    }

private:
    struct Poly {
        std::vector<int32_t> hs;
        int32_t origin = kNone;
        bool fresh = false;
    };
    const MeshData& _m;
    MeshRebuild _rb;
    std::map<int32_t, std::vector<std::pair<double, int32_t>>> _onEdge;
    std::vector<Poly> _polys;
    std::vector<std::array<int32_t, 2>> _cuts;
};

// Fill Hole: each loop of open-border edges a face, wound against the faces
// round it so it faces out with them.
bool RunFill(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> edges;
    bool present = false;
    if (!Indices(op, "edges", Kind::Edge, m, "fill", edges, error, &present)) return false;
    if (!present) {
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) if (m.EdgeFaces(e).size() == 1) edges.push_back(e);
        if (edges.empty()) {
            error = "fill: the mesh has no holes";
            return false;
        }
    }
    if (!NeedSome(edges, "fill", "edges", error)) return false;
    std::map<int32_t, int32_t> next;
    std::map<int32_t, int32_t> faceOf;
    for (int32_t e : edges) {
        const auto fs = m.EdgeFaces(e);
        if (fs.size() != 1) {
            error = "fill: edge " + std::to_string(m.Edges()[static_cast<size_t>(e)].id) + " is not on an open border";
            return false;
        }
        const Edge& ed = m.Edges()[static_cast<size_t>(e)];
        const auto vs = m.FaceVertices(fs[0]);
        const int32_t k = CornerOf(vs, ed.v[0]);
        const bool forward = vs[(static_cast<size_t>(k) + 1) % vs.size()] == ed.v[1];
        const int32_t a = forward ? ed.v[1] : ed.v[0], b = forward ? ed.v[0] : ed.v[1];
        if (next.count(a)) {
            error = "fill: the edges branch at vertex " + std::to_string(m.Vertices()[static_cast<size_t>(a)].id);
            return false;
        }
        next[a] = b;
        faceOf[a] = fs[0];
    }
    std::vector<std::vector<int32_t>> holes;
    std::set<int32_t> done;
    for (const auto& [start, unused] : next) {
        if (done.count(start)) continue;
        std::vector<int32_t> loop;
        int32_t v = start;
        while (!done.count(v)) {
            done.insert(v);
            loop.push_back(v);
            auto it = next.find(v);
            if (it == next.end()) {
                error = "fill: the edges do not close a hole";
                return false;
            }
            v = it->second;
        }
        if (v != start || loop.size() < 3) {
            error = "fill: the edges do not close a hole";
            return false;
        }
        holes.push_back(std::move(loop));
    }
    MeshRebuild rb(m);
    KeepAll(m, rb);
    for (const auto& loop : holes) {
        std::vector<int32_t> hs;
        for (int32_t v : loop) hs.push_back(rb.Keep(v));
        rb.SelectFace(rb.MakeFace(hs, kNone, faceOf[loop.front()]));
    }
    return rb.Finish("Fill " + Count(holes.size(), "hole", "holes"), out, error);
}

// Reverse: the named faces wound the other way round.
bool RunFlip(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> faces;
    if (!Indices(op, "faces", Kind::Face, m, "flip", faces, error) || !NeedSome(faces, "flip", "faces", error)) return false;
    std::vector<char> in(m.Faces().size(), 0);
    for (int32_t f : faces) in[static_cast<size_t>(f)] = 1;
    MeshRebuild rb(m);
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) hs.push_back(rb.Keep(v));
        if (in[static_cast<size_t>(f)]) std::reverse(hs.begin(), hs.end());
        const size_t made = rb.MakeFace(hs, f, f);
        if (in[static_cast<size_t>(f)]) rb.SelectFace(made);
    }
    return rb.Finish("Flip " + Count(faces.size(), "face", "faces"), out, error);
}

// Duplicate Face: the faces copied over new vertices, one piece where they
// touch, apart from the mesh. With part "new" (the editor's Cmd+D) the copy
// is a thing of its own: each part's copy a new part named after it ("Cube
// 2"), in the one step.
bool RunDuplicate(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> faces;
    if (!Indices(op, "faces", Kind::Face, m, "duplicate", faces, error) || !NeedSome(faces, "duplicate", "faces", error)) return false;
    const json::Value* part = op.Find("part");
    if (part && !(part->IsString() && part->AsString() == "new")) {
        error = "duplicate: part is \"new\": the copy in new submeshes, each named after its own";
        return false;
    }
    MeshRebuild rb(m);
    KeepAll(m, rb);
    std::map<int32_t, int32_t> copy;
    for (int32_t f : faces) {
        std::vector<int32_t> hs;
        for (int32_t v : m.FaceVertices(f)) {
            auto it = copy.find(v);
            if (it == copy.end()) it = copy.emplace(v, rb.Add(PositionOf(m, v), {{v, 1.0}})).first;
            hs.push_back(it->second);
        }
        rb.SelectFace(rb.MakeFace(hs, kNone, f));
    }
    if (!rb.Finish("Duplicate " + Count(faces.size(), "face", "faces"), out, error)) return false;
    if (part && out.replacement) {
        // The kept faces come first (MeshRebuild), the copies after them.
        PutCopiesInNewParts(*out.replacement, m.Faces().size(), m, true);
        std::vector<uint16_t> made;
        for (size_t i = m.Faces().size(); i < out.replacement->Faces().size(); ++i) {
            const uint16_t n = out.replacement->Faces()[i].material;
            if (std::find(made.begin(), made.end(), n) == made.end()) made.push_back(n);
        }
        const MeshPart* one = made.size() == 1 ? out.replacement->FindPart(made[0]) : nullptr;
        out.label = one ? "Duplicate as " + one->name : "Duplicate as " + Count(made.size(), "part", "parts");
    }
    return true;
}

// Add Divisions, once: each face into a quad a corner round a point at its
// middle; the point on each side is shared with the face beside it.
bool RunSubdivide(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> faces;
    if (!Indices(op, "faces", Kind::Face, m, "subdivide", faces, error) || !NeedSome(faces, "subdivide", "faces", error)) return false;
    std::vector<char> in(m.Faces().size(), 0);
    for (int32_t f : faces) in[static_cast<size_t>(f)] = 1;
    MeshRebuild rb(m);
    std::map<int32_t, int32_t> mid;   // edge -> its middle
    for (int32_t f : faces) {
        for (int32_t l : m.FaceLoops(f)) {
            const int32_t e = m.Loops()[static_cast<size_t>(l)].e;
            if (mid.count(e)) continue;
            const Edge& ed = m.Edges()[static_cast<size_t>(e)];
            mid[e] = rb.Add((PositionOf(m, ed.v[0]) + PositionOf(m, ed.v[1])) * 0.5, {{ed.v[0], 0.5}, {ed.v[1], 0.5}});
        }
    }
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        const auto vs = m.FaceVertices(f);
        const size_t n = vs.size();
        if (!in[static_cast<size_t>(f)]) {
            std::vector<int32_t> hs;
            for (size_t i = 0; i < n; ++i) {
                hs.push_back(rb.Keep(vs[i]));
                auto it = mid.find(m.FindEdge(vs[i], vs[(i + 1) % n]));
                if (it != mid.end()) hs.push_back(it->second);
            }
            rb.MakeFace(hs, f, f);
            continue;
        }
        Vec3 c{0, 0, 0};
        std::vector<std::pair<int32_t, double>> like;
        for (int32_t v : vs) {
            c = c + PositionOf(m, v);
            like.emplace_back(v, 1.0 / static_cast<double>(n));
        }
        const int32_t centre = rb.Add(c * (1.0 / static_cast<double>(n)), like);
        for (size_t i = 0; i < n; ++i) {
            const int32_t after = mid[m.FindEdge(vs[i], vs[(i + 1) % n])];
            const int32_t before = mid[m.FindEdge(vs[(i + n - 1) % n], vs[i])];
            rb.SelectFace(rb.MakeFace({rb.Keep(vs[i]), after, centre, before}, i == 0 ? f : kNone, f));
        }
    }
    return rb.Finish("Subdivide " + Count(faces.size(), "face", "faces"), out, error);
}

// Connect: in each face with exactly two of the edges, an edge between
// their middles; with exactly two of the vertices (not side by side), an
// edge between them.
bool RunConnect(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> edges, verts;
    if (!Indices(op, "edges", Kind::Edge, m, "connect", edges, error) || !Indices(op, "verts", Kind::Vert, m, "connect", verts, error)) return false;
    if (edges.empty() == verts.empty()) {
        error = "connect: give edges or verts";
        return false;
    }
    std::vector<char> in(edges.empty() ? m.Vertices().size() : m.Edges().size(), 0);
    for (int32_t i : edges.empty() ? verts : edges) in[static_cast<size_t>(i)] = 1;
    Cutter cut(m);
    std::vector<std::array<int32_t, 2>> pairs;
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> hits;
        if (!edges.empty()) {
            for (int32_t l : m.FaceLoops(f)) if (in[static_cast<size_t>(m.Loops()[static_cast<size_t>(l)].e)]) hits.push_back(m.Loops()[static_cast<size_t>(l)].e);
        } else {
            for (int32_t v : m.FaceVertices(f)) if (in[static_cast<size_t>(v)]) hits.push_back(v);
        }
        if (hits.size() != 2) continue;
        if (!edges.empty()) pairs.push_back({cut.OnEdge(hits[0], 0.5), cut.OnEdge(hits[1], 0.5)});
        else if (m.FindEdge(hits[0], hits[1]) == kNone) pairs.push_back({cut.AtVertex(hits[0]), cut.AtVertex(hits[1])});
    }
    if (pairs.empty()) {
        error = edges.empty() ? "connect: no face has two of the vertices apart" : "connect: no face has two of the edges";
        return false;
    }
    cut.Build();
    for (const auto& p : pairs) cut.Split(p[0], p[1]);
    return cut.Finish("Connect " + (edges.empty() ? Count(verts.size(), "vertex", "vertices") : Count(edges.size(), "edge", "edges")), out, error);
}

// Multi-Cut: a cut through the face each two points in a row share.
bool RunKnife(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    const json::Value* path = op.Find("path");
    if (!path || !path->IsArray() || path->AsArray().size() < 2) {
        error = "knife: give path, two points or more: { edge, factor } or { vert }";
        return false;
    }
    Cutter cut(m);
    std::vector<int32_t> points;
    for (const json::Value& p : path->AsArray()) {
        if (!p.IsObject()) {
            error = "knife: a point is { edge, factor } or { vert }";
            return false;
        }
        if (const json::Value* v = p.Find("vert"); v && v->IsNumber()) {
            const int32_t i = m.IndexOfVertex(static_cast<uint32_t>(v->AsNumber()));
            if (i == kNone) {
                error = "knife: no vertex " + std::to_string(static_cast<uint32_t>(v->AsNumber()));
                return false;
            }
            points.push_back(cut.AtVertex(i));
        } else if (const json::Value* e = p.Find("edge"); e && e->IsNumber()) {
            const int32_t i = m.IndexOfEdge(static_cast<uint32_t>(e->AsNumber()));
            if (i == kNone) {
                error = "knife: no edge " + std::to_string(static_cast<uint32_t>(e->AsNumber()));
                return false;
            }
            const double t = p.NumberOr("factor", 0.5);
            points.push_back(cut.OnEdge(i, std::isfinite(t) ? std::clamp(t, 0.0, 1.0) : 0.5));
        } else {
            error = "knife: a point is { edge, factor } or { vert }";
            return false;
        }
    }
    cut.Build();
    for (size_t k = 0; k + 1 < points.size(); ++k) {
        if (!cut.Split(points[k], points[k + 1])) {
            error = "knife: points " + std::to_string(k + 1) + " and " + std::to_string(k + 2) + " share no face";
            return false;
        }
    }
    if (cut.Cuts() == 0) {
        error = "knife: the path cuts no face";
        return false;
    }
    return cut.Finish("Knife " + Count(cut.Cuts(), "cut", "cuts"), out, error);
}

// Slide Edge: each vertex of the edges along its rail (the unselected edge
// of a face beside the edges) on the side of `face`.
bool RunEdgeSlide(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    std::vector<int32_t> edges;
    if (!Indices(op, "edges", Kind::Edge, m, "edgeSlide", edges, error) || !NeedSome(edges, "edgeSlide", "edges", error)) return false;
    const json::Value* fv = op.Find("face");
    const int32_t side = fv && fv->IsNumber() ? m.IndexOfFace(static_cast<uint32_t>(fv->AsNumber())) : kNone;
    if (side == kNone) {
        error = "edgeSlide: give face, a face beside the edges: they slide toward it";
        return false;
    }
    const double raw = op.NumberOr("factor", 0);
    const double factor = std::isfinite(raw) ? std::clamp(raw, 0.0, 0.98) : 0.0;
    std::vector<char> sel(m.Edges().size(), 0), selV(m.Vertices().size(), 0);
    for (int32_t e : edges) {
        sel[static_cast<size_t>(e)] = 1;
        selV[static_cast<size_t>(m.Edges()[static_cast<size_t>(e)].v[0])] = 1;
        selV[static_cast<size_t>(m.Edges()[static_cast<size_t>(e)].v[1])] = 1;
    }
    // Face f's rail at v: its other edge at v when exactly one of the two is selected.
    auto railOf = [&](int32_t f, int32_t v) -> int32_t {
        const auto vs = m.FaceVertices(f);
        const int32_t k = CornerOf(vs, v);
        if (k == kNone) return kNone;
        const size_t n = vs.size();
        const int32_t e1 = m.FindEdge(v, vs[(static_cast<size_t>(k) + n - 1) % n]), e2 = m.FindEdge(v, vs[(static_cast<size_t>(k) + 1) % n]);
        if (sel[static_cast<size_t>(e1)] && !sel[static_cast<size_t>(e2)]) return e2;
        if (sel[static_cast<size_t>(e2)] && !sel[static_cast<size_t>(e1)]) return e1;
        return kNone;
    };
    // The two sides, spread from `face` across the edges (to the other side)
    // and across the rails (the same side).
    std::vector<int8_t> label(m.Faces().size(), -1);
    bool beside = false;
    for (int32_t l : m.FaceLoops(side)) beside = beside || sel[static_cast<size_t>(m.Loops()[static_cast<size_t>(l)].e)];
    if (!beside) {
        error = "edgeSlide: face " + std::to_string(m.Faces()[static_cast<size_t>(side)].id) + " is not beside the edges";
        return false;
    }
    std::deque<int32_t> queue{side};
    label[static_cast<size_t>(side)] = 0;
    while (!queue.empty()) {
        const int32_t f = queue.front();
        queue.pop_front();
        const int8_t s = label[static_cast<size_t>(f)];
        auto reach = [&](int32_t g, int8_t want) -> bool {
            if (label[static_cast<size_t>(g)] == -1) {
                label[static_cast<size_t>(g)] = want;
                queue.push_back(g);
            }
            return label[static_cast<size_t>(g)] == want;
        };
        for (int32_t l : m.FaceLoops(f)) {
            const int32_t e = m.Loops()[static_cast<size_t>(l)].e;
            if (!sel[static_cast<size_t>(e)]) continue;
            for (int32_t g : m.EdgeFaces(e)) {
                if (g != f && !reach(g, static_cast<int8_t>(1 - s))) {
                    error = "edgeSlide: the edges have no one side to slide to";
                    return false;
                }
            }
        }
        for (int32_t v : m.FaceVertices(f)) {
            if (!selV[static_cast<size_t>(v)]) continue;
            const int32_t r = railOf(f, v);
            if (r == kNone) continue;
            for (int32_t g : m.EdgeFaces(r)) {
                if (g != f && railOf(g, v) == r && !reach(g, s)) {
                    error = "edgeSlide: the edges have no one side to slide to";
                    return false;
                }
            }
        }
    }
    MeshRebuild rb(m);
    KeepAll(m, rb);
    for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v) {
        if (!selV[static_cast<size_t>(v)]) continue;
        std::set<int32_t> around;
        for (int32_t e : m.VertexEdges(v)) for (int32_t f : m.EdgeFaces(e)) around.insert(f);
        for (int32_t f : around) {
            if (label[static_cast<size_t>(f)] != 0) continue;
            const int32_t r = railOf(f, v);
            if (r == kNone) continue;
            const Edge& re = m.Edges()[static_cast<size_t>(r)];
            const int32_t w = re.v[0] == v ? re.v[1] : re.v[0];
            rb.Move(rb.Keep(v), PositionOf(m, v) + (PositionOf(m, w) - PositionOf(m, v)) * factor);
            break;
        }
    }
    for (int32_t e : edges) rb.SelectEdge(rb.Keep(m.Edges()[static_cast<size_t>(e)].v[0]), rb.Keep(m.Edges()[static_cast<size_t>(e)].v[1]));
    return rb.Finish("Slide " + Count(edges.size(), "edge", "edges"), out, error);
}

} // namespace

bool IsBoxOp(const std::string& name) {
    return name == "fill" || name == "flip" || name == "duplicate" || name == "subdivide" || name == "connect" ||
           name == "knife" || name == "edgeSlide";
}

bool RunBoxOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    if (name == "fill") return RunFill(op, mesh, out, error);
    if (name == "flip") return RunFlip(op, mesh, out, error);
    if (name == "duplicate") return RunDuplicate(op, mesh, out, error);
    if (name == "subdivide") return RunSubdivide(op, mesh, out, error);
    if (name == "connect") return RunConnect(op, mesh, out, error);
    if (name == "knife") return RunKnife(op, mesh, out, error);
    if (name == "edgeSlide") return RunEdgeSlide(op, mesh, out, error);
    error = "no box op \"" + name + "\"";
    return false;
}

} // namespace magerie::mesh
