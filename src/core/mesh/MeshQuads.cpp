#include "mesh/MeshQuads.h"

#include "json/Json.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRebuild.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <unordered_map>

namespace magerie::mesh {

namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr float kUVApart = 1e-5f;     // two corners' UVs this close are one place in the picture
constexpr float kColourApart = 1.0f / 255.0f;  // two corners' painted colours this close are one colour
constexpr double kWeightsApart = 0.5;  // half the weight on other joints: a joint's reach ends between

struct Keep {
    bool uvs = true, sharp = true, parts = true, weights = true, colors = true;
};

// One way two triangles join over their shared edge p-q: triangle a is
// (p, q, A), triangle b is (q, p, B), the quad p, B, q, A.
struct Pair {
    double error = 0;
    int32_t edge = kNone, a = kNone, b = kNone;
    int32_t p = kNone, q = kNone, apexA = kNone, apexB = kNone;
};

double AngleBetween(const Vec3& a, const Vec3& b) {
    const double la = Length(a), lb = Length(b);
    if (la <= 0 || lb <= 0) return kPi;
    return std::acos(std::clamp(Dot(a, b) / (la * lb), -1.0, 1.0));
}

double TriArea(const Vec3& a, const Vec3& b, const Vec3& c) { return Length(Cross(b - a, c - a)) * 0.5; }

// The corner of `face` at vertex `v`.
int32_t CornerAt(const MeshData& m, int32_t face, int32_t v) {
    for (int32_t l : m.FaceLoops(face)) if (m.Loops()[l].v == v) return l;
    return kNone;
}

bool SameUV(const MeshData& m, int32_t la, int32_t lb) {
    const float* x = m.Loops()[la].uv;
    const float* y = m.Loops()[lb].uv;
    return std::fabs(x[0] - y[0]) <= kUVApart && std::fabs(x[1] - y[1]) <= kUVApart;
}

bool SameSecondUV(const CornerLayer& second, int32_t la, int32_t lb) {
    const float* x = &second.values[static_cast<size_t>(la) * 2];
    const float* y = &second.values[static_cast<size_t>(lb) * 2];
    return std::fabs(x[0] - y[0]) <= kUVApart && std::fabs(x[1] - y[1]) <= kUVApart;
}

bool SameColour(const CornerLayer& painted, int32_t la, int32_t lb) {
    const float* x = &painted.values[static_cast<size_t>(la) * 4];
    const float* y = &painted.values[static_cast<size_t>(lb) * 4];
    for (int c = 0; c < 4; ++c) if (std::fabs(x[c] - y[c]) > kColourApart) return false;
    return true;
}

// Half the summed difference of two vertices' joint weights: 0 the same, 1 no joint shared.
double WeightsApart(const VertexWeights& x, const VertexWeights& y) {
    std::map<uint16_t, double> d;
    for (int i = 0; i < 4; ++i) {
        if (x.weight[i] > 0) d[x.joint[i]] += x.weight[i];
        if (y.weight[i] > 0) d[y.joint[i]] -= y.weight[i];
    }
    double sum = 0;
    for (const auto& [joint, w] : d) sum += std::fabs(w);
    return sum * 0.5;
}

// A border the pair may not join across.
bool Kept(const MeshData& m, const Pair& c, const Keep& keep) {
    const Edge& e = m.Edges()[c.edge];
    const Face& fa = m.Faces()[c.a];
    const Face& fb = m.Faces()[c.b];
    if (keep.uvs && (e.flags & kSeam)) return true;
    if (keep.sharp && ((e.flags & kSharp) || (fa.flags & kSmooth) != (fb.flags & kSmooth))) return true;
    if (keep.parts && fa.material != fb.material) return true;
    if (keep.uvs && m.HasUVs()) {
        for (int32_t v : {c.p, c.q}) {
            if (!SameUV(m, CornerAt(m, c.a, v), CornerAt(m, c.b, v))) return true;
        }
    }
    if (const CornerLayer* second = keep.uvs ? m.Corners(CornerKind::GlowUV) : nullptr) {
        for (int32_t v : {c.p, c.q}) {
            if (!SameSecondUV(*second, CornerAt(m, c.a, v), CornerAt(m, c.b, v))) return true;
        }
    }
    // A colour edge: a quad has one colour a corner, so one side's would go.
    // (Where they meet alike the quad looks as the pair did: it draws split
    // along the edge it was joined over.)
    if (const CornerLayer* painted = keep.colors ? m.Corners(CornerKind::Colour) : nullptr) {
        for (int32_t v : {c.p, c.q}) {
            if (!SameColour(*painted, CornerAt(m, c.a, v), CornerAt(m, c.b, v))) return true;
        }
    }
    // The edge runs along a contour of the weights (its ends alike) with the
    // two far corners on different joints: a quad would straddle the change.
    // A band between two rings on two joints has its ends unalike, and joins.
    if (keep.weights && m.HasWeights()) {
        const auto& w = m.Weights();
        if (WeightsApart(w[c.p], w[c.q]) <= kWeightsApart / 2 && WeightsApart(w[c.apexA], w[c.apexB]) > kWeightsApart) return true;
    }
    return false;
}

// Blender's quad_calc_error over the quad v[0..3], with its limits: false
// when the quad is a bow-tie or concave, or past either angle.
bool Score(const Vec3 (&v)[4], double faceLimit, double shapeLimit, double& error) {
    // Flatness: the bend of both ways to split it, across its two diagonals.
    const Vec3 n1 = Cross(v[1] - v[0], v[2] - v[0]), n2 = Cross(v[2] - v[0], v[3] - v[0]);
    const Vec3 n3 = Cross(v[2] - v[1], v[3] - v[1]), n4 = Cross(v[3] - v[1], v[0] - v[1]);
    if (Dot(n1, n2) <= 0 || Dot(n3, n4) <= 0) return false;  // a bow-tie or concave quad
    const double bendA = AngleBetween(n1, n2), bendB = AngleBetween(n3, n4);
    if (std::max(bendA, bendB) > faceLimit) return false;
    const double flat = (bendA + bendB) / (2 * kPi);
    // Squareness: each corner's distance from a right angle.
    double square = 0;
    for (int i = 0; i < 4; ++i) {
        const Vec3 in = v[(i + 3) % 4] - v[i], out = v[(i + 1) % 4] - v[i];
        const double off = std::fabs(AngleBetween(in, out) - kPi / 2);
        if (off > shapeLimit) return false;
        square += off;
    }
    square /= 2 * kPi;
    // Concavity: the two splits' areas, equal for a flat convex quad.
    const double areaA = TriArea(v[0], v[1], v[2]) + TriArea(v[0], v[2], v[3]);
    const double areaB = TriArea(v[1], v[2], v[3]) + TriArea(v[3], v[0], v[1]);
    const double most = std::max(areaA, areaB);
    const double concave = most > 0 ? 1.0 - std::min(areaA, areaB) / most : 1.0;
    error = flat + square + concave;
    return true;
}

bool Degrees(const json::Value& op, const char* key, double fallback, double& out, std::string& error) {
    const json::Value* v = op.Find(key);
    if (!v) {
        out = fallback * kPi / 180;
        return true;
    }
    if (!v->IsNumber() || !(v->AsNumber() >= 0 && v->AsNumber() <= 180)) {
        error = std::string("trisToQuads: ") + key + " is degrees from 0 to 180";
        return false;
    }
    out = v->AsNumber() * kPi / 180;
    return true;
}

bool ReadKeep(const json::Value& op, Keep& keep, std::string& error) {
    const json::Value* k = op.Find("keep");
    if (!k) return true;
    if (!k->IsObject()) {
        error = "trisToQuads: keep is { uvs, sharp, parts, weights, colors }, each true or false";
        return false;
    }
    for (const auto& [name, field] : std::initializer_list<std::pair<const char*, bool*>>{
             {"uvs", &keep.uvs}, {"sharp", &keep.sharp}, {"parts", &keep.parts}, {"weights", &keep.weights}, {"colors", &keep.colors}}) {
        const json::Value* v = k->Find(name);
        if (!v) continue;
        if (!v->IsBool()) {
            error = std::string("trisToQuads: keep.") + name + " is true or false";
            return false;
        }
        *field = v->AsBool();
    }
    return true;
}

std::string Count(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

} // namespace

bool RunTrisToQuads(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    double faceLimit = 0, shapeLimit = 0;
    Keep keep;
    if (!Degrees(op, "faceAngle", 40, faceLimit, error) || !Degrees(op, "shapeAngle", 40, shapeLimit, error) ||
        !ReadKeep(op, keep, error))
        return false;
    const size_t nf = m.Faces().size();
    std::vector<char> in(nf, 0);
    std::vector<uint32_t> ids;
    bool named = false;
    if (!OpIds(op, "faces", ids, named)) {
        error = "trisToQuads: faces is an array of ids";
        return false;
    }
    // The mirror plane the pairs are chosen across: the op's symmetry, else X.
    int axis = -1;
    if (!OpSymmetry(op, axis, error)) return false;
    if (axis < 0) axis = 0;
    double tolerance = 0;
    if (!OpTolerance(op, "trisToQuads", m, tolerance, error)) return false;
    const std::vector<int32_t> twin = Twins(m, axis, tolerance);
    if (named) {
        for (uint32_t id : ids) {
            const int32_t f = m.IndexOfFace(id);
            if (f == kNone) {
                error = "trisToQuads: no face " + std::to_string(id);
                return false;
            }
            in[f] = 1;
        }
        // Under symmetry the named faces' mirrors join too.
        if (op.Find("symmetry") && ids.size() != 2) {
            const std::vector<char> named0 = in;
            std::map<std::vector<int32_t>, int32_t> bySet;
            for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
                std::vector<int32_t> vs = m.FaceVertices(f);
                std::sort(vs.begin(), vs.end());
                bySet.emplace(std::move(vs), f);
            }
            for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
                if (!named0[f]) continue;
                std::vector<int32_t> vs;
                for (int32_t v : m.FaceVertices(f)) vs.push_back(twin[v]);
                if (std::find(vs.begin(), vs.end(), kNone) != vs.end()) continue;
                std::sort(vs.begin(), vs.end());
                if (auto it = bySet.find(vs); it != bySet.end()) in[it->second] = 1;
            }
        }
    } else {
        std::fill(in.begin(), in.end(), 1);
    }
    std::vector<char> tri(nf, 0);
    size_t tris = 0;
    for (size_t f = 0; f < nf; ++f) {
        tri[f] = in[f] && m.Faces()[f].corners == 3 && !(m.Faces()[f].flags & kUntouchable);
        tris += tri[f];
    }
    // Two triangles named alone join whatever their angles (Blender's rule).
    if (named && ids.size() == 2 && tris == 2) faceLimit = shapeLimit = kPi;

    std::vector<Pair> pairs;
    for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) {
        const std::vector<int32_t> fs = m.EdgeFaces(e);
        if (fs.size() != 2 || !tri[fs[0]] || !tri[fs[1]]) continue;
        Pair c;
        c.edge = e;
        c.a = fs[0];
        c.b = fs[1];
        int32_t la = kNone, lb = kNone;
        for (int32_t l : m.FaceLoops(c.a)) if (m.Loops()[l].e == e) la = l;
        for (int32_t l : m.FaceLoops(c.b)) if (m.Loops()[l].e == e) lb = l;
        const Loop& A = m.Loops()[la];
        const Loop& B = m.Loops()[lb];
        c.p = A.v;
        c.q = m.Loops()[A.next].v;
        c.apexA = m.Loops()[A.prev].v;
        c.apexB = m.Loops()[B.prev].v;
        // Wound against each other (the edge runs the same way in both), or the
        // two corners meet: no quad.
        if (B.v != c.q || c.apexA == c.apexB) continue;
        if (Kept(m, c, keep)) continue;
        const Vec3 quad[4] = {PositionOf(m, c.p), PositionOf(m, c.apexB), PositionOf(m, c.q), PositionOf(m, c.apexA)};
        if (!Score(quad, faceLimit, shapeLimit, c.error)) continue;
        pairs.push_back(c);
    }
    // Best first; ties by the edge's place, so the same mesh joins the same way.
    std::stable_sort(pairs.begin(), pairs.end(), [](const Pair& x, const Pair& y) { return x.error < y.error; });
    // Each pair's mirror across the plane, by its edge's twin: a symmetric
    // mesh joins symmetrically, a pair and its mirror together or neither
    // (two scores a hair apart would otherwise pick differently each side).
    // A pair whose edge has no twin (where the sides differ) joins alone;
    // one across the plane is its own mirror.
    // Edges are matched by their ends' places, not their vertices: a twin
    // is one vertex of those at its point, and a copy there (another
    // part's corner, a seam split) would hide the mirror edge from one side
    // only, so that side joined alone and the other was refused.
    const std::vector<int32_t> place = VertexPlaces(m, false);
    auto key = [&](int32_t a, int32_t b) {
        const int32_t pa = place[static_cast<size_t>(a)], pb = place[static_cast<size_t>(b)];
        return (static_cast<uint64_t>(static_cast<uint32_t>(std::min(pa, pb))) << 32) | static_cast<uint32_t>(std::max(pa, pb));
    };
    std::unordered_map<uint64_t, int32_t> pairAt, edgeAt;
    for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) {
        const Edge& ed = m.Edges()[static_cast<size_t>(e)];
        const std::vector<int32_t> fs = m.EdgeFaces(e);
        // Of the edges at one place, the one between two of the op's triangles.
        auto [it, fresh] = edgeAt.emplace(key(ed.v[0], ed.v[1]), e);
        if (!fresh && fs.size() == 2 && tri[fs[0]] && tri[fs[1]]) it->second = e;
    }
    for (size_t i = 0; i < pairs.size(); ++i) {
        const Edge& ed = m.Edges()[static_cast<size_t>(pairs[i].edge)];
        pairAt.emplace(key(ed.v[0], ed.v[1]), static_cast<int32_t>(i));
    }
    auto mirrorPair = [&](const Pair& c) -> int32_t {
        const Edge& e = m.Edges()[c.edge];
        const int32_t a = twin[e.v[0]], b = twin[e.v[1]];
        if (a == kNone || b == kNone) return -2;  // no twin edge: alone
        const uint64_t k = key(a, b);
        if (k == key(e.v[0], e.v[1])) return -3;  // its own mirror
        if (!edgeAt.count(k)) return -2;
        auto it = pairAt.find(k);
        return it == pairAt.end() ? kNone : it->second;  // kNone: the mirror cannot join
    };
    std::vector<int32_t> partner(nf, kNone);
    std::vector<const Pair*> joinOf(nf, nullptr);
    size_t joined = 0;
    auto join = [&](const Pair& c) {
        partner[c.a] = c.b;
        partner[c.b] = c.a;
        joinOf[std::min(c.a, c.b)] = &c;
        ++joined;
    };
    for (const Pair& c : pairs) {
        if (partner[c.a] != kNone || partner[c.b] != kNone) continue;
        const int32_t mp = mirrorPair(c);
        if (mp == -2 || mp == -3) {
            join(c);
            continue;
        }
        if (mp == kNone) {
            // The mirror edge's triangles exist but cannot join: the sides
            // differ there, so this side joins alone only when the mirror
            // edge's faces are not both triangles of the op.
            const Edge& e = m.Edges()[c.edge];
            const std::vector<int32_t> fs = m.EdgeFaces(edgeAt.at(key(twin[e.v[0]], twin[e.v[1]])));
            const bool mirrorIsPair = fs.size() == 2 && tri[fs[0]] && tri[fs[1]];
            if (!mirrorIsPair) join(c);
            continue;
        }
        const Pair& d = pairs[static_cast<size_t>(mp)];
        if (partner[d.a] != kNone || partner[d.b] != kNone) continue;
        if (d.a == c.a || d.a == c.b || d.b == c.a || d.b == c.b) continue;
        join(c);
        join(d);
    }

    MeshRebuild rb(m);
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        if (partner[f] != kNone && partner[f] < f) continue;  // made with its partner
        std::vector<int32_t> hs;
        if (const Pair* c = joinOf[f]) {
            for (int32_t v : {c->p, c->apexB, c->q, c->apexA}) hs.push_back(rb.Keep(v));
            const size_t made = rb.MakeFace(hs, f, f);
            rb.AlsoLike(made, partner[f]);
            continue;
        }
        for (int32_t v : m.FaceVertices(f)) hs.push_back(rb.Keep(v));
        const size_t made = rb.MakeFace(hs, f, f);
        if (tri[f]) rb.SelectFace(made);  // a triangle left: where to look next
    }
    const size_t left = tris - 2 * joined;
    out.factsJson = "\"quads\":{\"joined\":" + std::to_string(joined) + ",\"left\":" + std::to_string(left) + "}";
    return rb.Finish("Tris to Quads (" + Count(joined, "quad", "quads") + ", " + Count(left, "triangle", "triangles") + " left)", out, error);
}

bool RunTriangulate(const json::Value& op, const MeshData& m, OpOutcome& out, std::string& error) {
    const size_t nf = m.Faces().size();
    std::vector<char> in(nf, 0);
    std::vector<uint32_t> ids;
    bool named = false;
    if (!OpIds(op, "faces", ids, named)) {
        error = "triangulate: faces is an array of ids";
        return false;
    }
    if (named) {
        for (uint32_t id : ids) {
            const int32_t f = m.IndexOfFace(id);
            if (f == kNone) {
                error = "triangulate: no face " + std::to_string(id);
                return false;
            }
            in[f] = 1;
        }
    } else {
        for (size_t f = 0; f < nf; ++f) in[f] = !(m.Faces()[f].flags & kUntouchable);
    }
    MeshRebuild rb(m);
    size_t cut = 0, made = 0;
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        const std::vector<int32_t> vs = m.FaceVertices(f);
        std::vector<int32_t> hs;
        for (int32_t v : vs) hs.push_back(rb.Keep(v));
        if (!in[f] || vs.size() < 4) {
            rb.MakeFace(hs, f, f);
            continue;
        }
        std::vector<uint32_t> tris;
        if (vs.size() == 4) {
            // The shorter diagonal: 0-2 or 1-3.
            const double d02 = Length(PositionOf(m, vs[2]) - PositionOf(m, vs[0]));
            const double d13 = Length(PositionOf(m, vs[3]) - PositionOf(m, vs[1]));
            tris = d02 <= d13 ? std::vector<uint32_t>{0, 1, 2, 0, 2, 3} : std::vector<uint32_t>{0, 1, 3, 1, 2, 3};
        } else {
            FaceTriangles(m, f, tris);
        }
        ++cut;
        for (size_t t = 0; t + 2 < tris.size(); t += 3) {
            const size_t face = rb.MakeFace({hs[tris[t]], hs[tris[t + 1]], hs[tris[t + 2]]}, t == 0 ? f : kNone, f);
            rb.SelectFace(face);
            ++made;
        }
    }
    if (cut == 0) {
        error = "triangulate: no face of four corners or more";
        return false;
    }
    out.factsJson = "\"triangulated\":{\"faces\":" + std::to_string(cut) + ",\"triangles\":" + std::to_string(made) + "}";
    return rb.Finish("Triangulate (" + Count(cut, "face", "faces") + ")", out, error);
}

} // namespace magerie::mesh
