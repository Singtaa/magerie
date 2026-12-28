#include "mesh/MeshShaping.h"

#include "json/Json.h"
#include "mesh/MeshRebuild.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <queue>
#include <unordered_map>

namespace magerie::mesh {

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

std::string Plural(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

// Each vertex's neighbours along edges, in edge order (compressed rows).
struct Adjacency {
    std::vector<int32_t> start;  // size verts + 1
    std::vector<int32_t> vert;   // the neighbour
    std::vector<int32_t> edge;   // through this edge

    explicit Adjacency(const MeshData& m) {
        const size_t n = m.Vertices().size();
        start.assign(n + 1, 0);
        for (const Edge& e : m.Edges()) {
            ++start[static_cast<size_t>(e.v[0]) + 1];
            ++start[static_cast<size_t>(e.v[1]) + 1];
        }
        for (size_t i = 0; i < n; ++i) start[i + 1] += start[i];
        vert.assign(static_cast<size_t>(start[n]), kNone);
        edge.assign(static_cast<size_t>(start[n]), kNone);
        std::vector<int32_t> at(start.begin(), start.end() - 1);
        const auto& edges = m.Edges();
        for (int32_t ei = 0; ei < static_cast<int32_t>(edges.size()); ++ei) {
            const Edge& e = edges[static_cast<size_t>(ei)];
            for (int k = 0; k < 2; ++k) {
                const size_t slot = static_cast<size_t>(at[static_cast<size_t>(e.v[k])]++);
                vert[slot] = e.v[1 - k];
                edge[slot] = ei;
            }
        }
    }
};

// How many faces each edge borders (its radial cycle's length).
std::vector<int32_t> EdgeFaceCounts(const MeshData& m) {
    std::vector<int32_t> count(m.Edges().size(), 0);
    for (const Loop& l : m.Loops())
        if (l.e != kNone) ++count[static_cast<size_t>(l.e)];
    return count;
}

double Distance(const float* a, const float* b) {
    const double dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return std::sqrt(dx * dx + dy * dy + dz * dz);
}

// Vertex ids to indices; false with `error` naming the first unknown.
bool VertexIndices(const json::Value& op, const char* key, const MeshData& m, std::vector<int32_t>& out, std::string& error, bool required = true) {
    out.clear();
    const json::Value* a = op.Find(key);
    const std::string name = op.StringOr("op", "");
    if (!a) {
        if (!required) return true;
        error = name + ": " + key + " is an array of vertex ids";
        return false;
    }
    if (!a->IsArray()) {
        error = name + ": " + key + " is an array of vertex ids";
        return false;
    }
    for (const json::Value& v : a->AsArray()) {
        if (!v.IsNumber() || v.AsNumber() < 0) {
            error = name + ": " + key + " is an array of vertex ids";
            return false;
        }
        const int32_t i = m.IndexOfVertex(static_cast<uint32_t>(v.AsNumber()));
        if (i == kNone) {
            error = name + ": no vertex " + Num(v.AsNumber());
            return false;
        }
        out.push_back(i);
    }
    return true;
}

void Rodrigues(const double a[3], double theta, double r[9]) {
    const double c = std::cos(theta), s = std::sin(theta), ic = 1 - c;
    const double x = a[0], y = a[1], z = a[2];
    // Row-major here.
    r[0] = c + x * x * ic;     r[1] = x * y * ic - z * s; r[2] = x * z * ic + y * s;
    r[3] = y * x * ic + z * s; r[4] = c + y * y * ic;     r[5] = y * z * ic - x * s;
    r[6] = z * x * ic - y * s; r[7] = z * y * ic + x * s; r[8] = c + z * z * ic;
}

// The nearest point to p on triangle abc (Ericson, Real-Time Collision
// Detection 5.1.5).
Vec3 ClosestOnTriangle(const Vec3& p, const Vec3& a, const Vec3& b, const Vec3& c) {
    const Vec3 ab = b - a, ac = c - a, ap = p - a;
    const double d1 = Dot(ab, ap), d2 = Dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const Vec3 bp = p - b;
    const double d3 = Dot(ab, bp), d4 = Dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const double vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return a + ab * (d1 / (d1 - d3));
    const Vec3 cp = p - c;
    const double d5 = Dot(ab, cp), d6 = Dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const double vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return a + ac * (d2 / (d2 - d6));
    const double va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) return b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
    const double denom = 1.0 / (va + vb + vc);
    return a + ab * (vb * denom) + ac * (vc * denom);
}

Vec3 ClosestOnSegment(const Vec3& p, const Vec3& a, const Vec3& b) {
    const Vec3 ab = b - a;
    const double len2 = Dot(ab, ab);
    const double t = len2 > 1e-20 ? std::clamp(Dot(p - a, ab) / len2, 0.0, 1.0) : 0.0;
    return a + ab * t;
}

Vec3 Co(const std::vector<Vertex>& verts, int32_t v) {
    const float* c = verts[static_cast<size_t>(v)].co;
    return {c[0], c[1], c[2]};
}

void SetCo(std::vector<Vertex>& verts, int32_t v, const Vec3& p) {
    float* c = verts[static_cast<size_t>(v)].co;
    c[0] = static_cast<float>(p[0]);
    c[1] = static_cast<float>(p[1]);
    c[2] = static_cast<float>(p[2]);
}

// What a vertex smooths along (smooth and relax): every neighbour; on an
// open border the two border neighbours; on a hard edge line the two hard
// neighbours; a corner of borders or hard edges (one, or three and more)
// stays put. Rule 0 free, 1 along a line, 2 pinned.
struct SmoothRules {
    std::vector<uint8_t> rule;
    std::vector<int32_t> lineStart, line;   // the line's neighbours (rule 1)
};

// Whether the line a, v, b runs on through v, turning less than a corner
// does (30 degrees): a border or crease vertex smooths along it, a corner
// of the outline stays put.
bool Straight(const MeshData& m, int32_t v, int32_t a, int32_t b) {
    const Vec3 c = Co(m.Vertices(), v);
    const Vec3 in = c - Co(m.Vertices(), a), out = Co(m.Vertices(), b) - c;
    const double li = std::sqrt(Dot(in, in)), lo = std::sqrt(Dot(out, out));
    if (li < 1e-12 || lo < 1e-12) return false;
    return Dot(in, out) / (li * lo) > 0.8660254037844387;
}

SmoothRules RulesFor(const MeshData& m, const Adjacency& adj) {
    const std::vector<int32_t> faces = EdgeFaceCounts(m);
    const size_t n = m.Vertices().size();
    SmoothRules r;
    r.rule.assign(n, 0);
    r.lineStart.assign(n + 1, 0);
    std::vector<std::vector<int32_t>> lines(n);
    for (size_t v = 0; v < n; ++v) {
        std::vector<int32_t> border, hard;
        for (int32_t k = adj.start[v]; k < adj.start[v + 1]; ++k) {
            const size_t e = static_cast<size_t>(adj.edge[static_cast<size_t>(k)]);
            if (faces[e] <= 1) border.push_back(adj.vert[static_cast<size_t>(k)]);
            else if (m.Edges()[e].flags & kSharp) hard.push_back(adj.vert[static_cast<size_t>(k)]);
        }
        const std::vector<int32_t>& along = !border.empty() ? border : hard;
        if (along.empty()) continue;
        if (along.size() == 2 && Straight(m, static_cast<int32_t>(v), along[0], along[1])) {
            r.rule[v] = 1;
            lines[v] = along;
        } else {
            r.rule[v] = 2;
        }
    }
    for (size_t v = 0; v < n; ++v) r.lineStart[v + 1] = r.lineStart[v] + static_cast<int32_t>(lines[v].size());
    for (size_t v = 0; v < n; ++v) r.line.insert(r.line.end(), lines[v].begin(), lines[v].end());
    return r;
}

// The middle of what `v` smooths toward, at `verts`; false when it stays.
bool SmoothTarget(const std::vector<Vertex>& verts, const Adjacency& adj, const SmoothRules& r, int32_t v, Vec3& out) {
    const size_t i = static_cast<size_t>(v);
    if (r.rule[i] == 2) return false;
    Vec3 sum{0, 0, 0};
    int count = 0;
    if (r.rule[i] == 1) {
        for (int32_t k = r.lineStart[i]; k < r.lineStart[i + 1]; ++k) {
            sum = sum + Co(verts, r.line[static_cast<size_t>(k)]);
            ++count;
        }
    } else {
        for (int32_t k = adj.start[i]; k < adj.start[i + 1]; ++k) {
            sum = sum + Co(verts, adj.vert[static_cast<size_t>(k)]);
            ++count;
        }
    }
    if (count == 0) return false;
    out = sum * (1.0 / count);
    return true;
}

// Vertex -> its faces (compressed rows, face order).
struct VertexFaces {
    std::vector<int32_t> start, face;
    explicit VertexFaces(const MeshData& m) {
        const size_t n = m.Vertices().size();
        start.assign(n + 1, 0);
        for (const Loop& l : m.Loops()) if (l.v != kNone) ++start[static_cast<size_t>(l.v) + 1];
        for (size_t i = 0; i < n; ++i) start[i + 1] += start[i];
        face.assign(static_cast<size_t>(start[n]), kNone);
        std::vector<int32_t> at(start.begin(), start.end() - 1);
        for (const Loop& l : m.Loops())
            if (l.v != kNone) face[static_cast<size_t>(at[static_cast<size_t>(l.v)]++)] = l.f;
    }
};

// The positions after a shaping op, and who moved.
struct ShapingResult {
    std::vector<Vertex> after;
    std::vector<int32_t> touched;
    std::string label;
};

bool OpFactor(const json::Value& op, const char* key, double fallback, double lo, double hi, double& out, std::string& error) {
    out = fallback;
    if (const json::Value* v = op.Find(key)) {
        if (!v->IsNumber() || !std::isfinite(v->AsNumber()) || v->AsNumber() < lo || v->AsNumber() > hi) {
            error = op.StringOr("op", "") + ": " + key + " is a number from " + Num(lo) + " to " + Num(hi);
            return false;
        }
        out = v->AsNumber();
    }
    return true;
}

bool RunShrinkFatten(const json::Value& op, const MeshData& m, int axis, ShapingResult& r, std::string& error) {
    std::vector<int32_t> sel;
    if (!VertexIndices(op, "verts", m, sel, error)) return false;
    const json::Value* d = op.Find("distance");
    if (!d || !d->IsNumber() || !std::isfinite(d->AsNumber())) {
        error = "shrinkFatten: distance is a number of metres (negative shrinks)";
        return false;
    }
    SoftSelect soft;
    if (!OpSoft(op, soft, error)) return false;
    const double distance = d->AsNumber();
    const ShapeMove plan = PlanShapeMove(m, sel, axis, soft);
    const std::vector<Vec3> normals = VertexNormals(m);
    r.after = m.Vertices();
    for (size_t k = 0; k < plan.leaders.size(); ++k) {
        const int32_t v = plan.leaders[k];
        SetCo(r.after, v, Co(r.after, v) + normals[static_cast<size_t>(v)] * (distance * plan.weight[k]));
    }
    if (axis >= 0) FollowMirrored(r.after, axis, plan.mirror);
    r.touched = plan.Touched();
    r.label = std::string(distance < 0 ? "Shrink " : "Fatten ") + Plural(r.touched.size(), "vertex", "vertices");
    return true;
}

bool RunSmoothOrRelax(const json::Value& op, const MeshData& m, int axis, bool relax, ShapingResult& r, std::string& error) {
    std::vector<int32_t> sel;
    if (!VertexIndices(op, "verts", m, sel, error)) return false;
    double factor = 0.5, repeat = 1;
    if (!OpFactor(op, "factor", 0.5, 0.0, 1.0, factor, error)) return false;
    if (!OpFactor(op, "repeat", 1, 1, 100, repeat, error)) return false;
    const int passes = static_cast<int>(std::lround(repeat));
    const ShapeMove plan = PlanShapeMove(m, sel, axis, SoftSelect{});
    const Adjacency adj(m);
    const SmoothRules rules = RulesFor(m, adj);
    r.after = m.Vertices();
    std::vector<Vertex> before;
    // Relax: back onto the surface the vertex had, its faces at the start.
    const VertexFaces vf(m);
    const std::vector<Vec3> normals = relax ? VertexNormals(m) : std::vector<Vec3>();
    auto ontoStart = [&](int32_t v, const Vec3& p) {
        const size_t i = static_cast<size_t>(v);
        if (rules.rule[i] == 1) {
            // Along the border or hard line: the nearer of its two edges.
            Vec3 best = p;
            double bestD = 1e300;
            for (int32_t k = rules.lineStart[i]; k < rules.lineStart[i + 1]; ++k) {
                const Vec3 q = ClosestOnSegment(p, PositionOf(m, v), PositionOf(m, rules.line[static_cast<size_t>(k)]));
                const double dd = Length(q - p);
                if (dd < bestD) { bestD = dd; best = q; }
            }
            return best;
        }
        Vec3 best = p;
        double bestD = 1e300;
        for (int32_t k = vf.start[i]; k < vf.start[i + 1]; ++k) {
            const std::vector<int32_t> vs = m.FaceVertices(vf.face[static_cast<size_t>(k)]);
            for (size_t t = 1; t + 1 < vs.size(); ++t) {
                const Vec3 q = ClosestOnTriangle(p, PositionOf(m, vs[0]), PositionOf(m, vs[t]), PositionOf(m, vs[t + 1]));
                const double dd = Length(q - p);
                if (dd < bestD) { bestD = dd; best = q; }
            }
        }
        return best;
    };
    // Smooth: Taubin's two steps a pass, in by the factor, then out a little
    // more (pass band 0.1), so the selection does not shrink as a whole.
    const double lambda = factor;
    const double mu = factor > 0 ? 1.0 / (0.1 - 1.0 / factor) : 0.0;
    auto step = [&](double s) {
        before = r.after;
        for (int32_t v : plan.leaders) {
            Vec3 target;
            if (!SmoothTarget(before, adj, rules, v, target)) continue;
            const Vec3 p = Co(before, v);
            Vec3 moved = p + (target - p) * s;
            if (relax) {
                if (rules.rule[static_cast<size_t>(v)] == 0) {
                    const Vec3& n = normals[static_cast<size_t>(v)];
                    const Vec3 dlt = moved - p;
                    moved = p + (dlt - n * Dot(dlt, n));
                }
                moved = ontoStart(v, moved);
            }
            SetCo(r.after, v, moved);
        }
        if (axis >= 0) FollowMirrored(r.after, axis, plan.mirror);
    };
    for (int p = 0; p < passes && factor > 0; ++p) {
        step(lambda);
        if (!relax) step(mu);
    }
    r.touched = plan.Touched();
    r.label = std::string(relax ? "Relax " : "Smooth ") + Plural(r.touched.size(), "vertex", "vertices");
    return true;
}

bool RunVertexSlide(const json::Value& op, const MeshData& m, int axis, ShapingResult& r, std::string& error) {
    std::vector<int32_t> sel, toward;
    if (!VertexIndices(op, "verts", m, sel, error)) return false;
    if (!VertexIndices(op, "toward", m, toward, error)) return false;
    if (toward.size() != sel.size()) {
        error = "vertexSlide: toward names one neighbour for each vertex";
        return false;
    }
    double factor = 0;
    if (!OpFactor(op, "factor", 0, 0.0, 1.0, factor, error)) return false;
    std::unordered_map<int32_t, int32_t> target;
    for (size_t k = 0; k < sel.size(); ++k) {
        if (m.FindEdge(sel[k], toward[k]) == kNone) {
            error = "vertexSlide: vertex " + std::to_string(m.Vertices()[static_cast<size_t>(sel[k])].id) + " has no edge to " +
                    std::to_string(m.Vertices()[static_cast<size_t>(toward[k])].id);
            return false;
        }
        target[sel[k]] = toward[k];
    }
    const ShapeMove plan = PlanShapeMove(m, sel, axis, SoftSelect{});
    r.after = m.Vertices();
    for (int32_t v : plan.leaders) {
        const auto it = target.find(v);
        if (it == target.end()) continue;
        const Vec3 p = PositionOf(m, v);
        SetCo(r.after, v, p + (PositionOf(m, it->second) - p) * factor);
    }
    if (axis >= 0) FollowMirrored(r.after, axis, plan.mirror);
    r.touched = plan.Touched();
    r.label = "Slide " + Plural(r.touched.size(), "vertex", "vertices");
    return true;
}

bool Shape(const json::Value& op, const MeshData& m, ShapingResult& r, std::string& error) {
    int axis = -1;
    if (!OpSymmetry(op, axis, error)) return false;
    const std::string name = op.StringOr("op", "");
    if (name == "shrinkFatten") return RunShrinkFatten(op, m, axis, r, error);
    if (name == "smooth") return RunSmoothOrRelax(op, m, axis, false, r, error);
    if (name == "relax") return RunSmoothOrRelax(op, m, axis, true, r, error);
    if (name == "vertexSlide") return RunVertexSlide(op, m, axis, r, error);
    error = "no shaping op \"" + name + "\"";
    return false;
}

void RecordMoved(MeshData& mesh, const std::vector<int32_t>& touched, const std::vector<Vertex>& after, InverseRecord& inv) {
    inv.kind = InverseRecord::Kind::Moved;
    inv.indices = touched;
    inv.oldOrigin = mesh.Origin();
    if (!touched.empty()) mesh.SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    inv.newOrigin = mesh.Origin();
    auto& verts = mesh.MutableVertices();
    inv.oldCo.reserve(touched.size() * 3);
    inv.newCo.reserve(touched.size() * 3);
    for (int32_t i : touched) {
        float* co = verts[static_cast<size_t>(i)].co;
        inv.oldCo.insert(inv.oldCo.end(), {co[0], co[1], co[2]});
        const float* to = after[static_cast<size_t>(i)].co;
        co[0] = to[0];
        co[1] = to[1];
        co[2] = to[2];
        inv.newCo.insert(inv.newCo.end(), {co[0], co[1], co[2]});
    }
}

} // namespace

const char* FalloffWord(SoftFalloff f) {
    switch (f) {
        case SoftFalloff::Sphere: return "sphere";
        case SoftFalloff::Root: return "root";
        case SoftFalloff::InverseSquare: return "inverseSquare";
        case SoftFalloff::Sharp: return "sharp";
        case SoftFalloff::Linear: return "linear";
        case SoftFalloff::Constant: return "constant";
        default: return "smooth";
    }
}

bool FalloffOf(const std::string& word, SoftFalloff& out) {
    for (SoftFalloff f : {SoftFalloff::Smooth, SoftFalloff::Sphere, SoftFalloff::Root, SoftFalloff::InverseSquare, SoftFalloff::Sharp,
                          SoftFalloff::Linear, SoftFalloff::Constant}) {
        if (word == FalloffWord(f)) {
            out = f;
            return true;
        }
    }
    return false;
}

double FalloffShare(SoftFalloff f, double t) {
    t = std::clamp(t, 0.0, 1.0);
    switch (f) {
        case SoftFalloff::Sphere: return std::sqrt(2 * t - t * t);
        case SoftFalloff::Root: return std::sqrt(t);
        case SoftFalloff::InverseSquare: return t * (2 - t);
        case SoftFalloff::Sharp: return t * t;
        case SoftFalloff::Linear: return t;
        case SoftFalloff::Constant: return t > 0 ? 1.0 : 0.0;
        default: return t * t * (3 - 2 * t);
    }
}

bool OpSoft(const json::Value& op, SoftSelect& soft, std::string& error) {
    soft = SoftSelect{};
    const json::Value* s = op.Find("soft");
    if (!s || s->IsNull()) return true;
    const std::string name = op.StringOr("op", "");
    if (!s->IsObject()) {
        error = name + ": soft is { radius, falloff, connected }";
        return false;
    }
    const json::Value* r = s->Find("radius");
    if (!r || !r->IsNumber() || !std::isfinite(r->AsNumber()) || r->AsNumber() < 0) {
        error = name + ": soft's radius is a number of metres, 0 or more";
        return false;
    }
    soft.on = true;
    soft.radius = r->AsNumber();
    if (const json::Value* f = s->Find("falloff")) {
        if (!f->IsString() || !FalloffOf(f->AsString(), soft.falloff)) {
            error = name + ": soft's falloff is smooth, sphere, root, inverseSquare, sharp, linear or constant";
            return false;
        }
    }
    soft.connected = s->BoolOr("connected", false);
    return true;
}

std::string SoftJson(const SoftSelect& soft) {
    return "{\"radius\":" + Num(soft.radius) + ",\"falloff\":\"" + FalloffWord(soft.falloff) + "\",\"connected\":" + (soft.connected ? "true" : "false") + "}";
}

std::vector<float> SoftWeights(const MeshData& m, const std::vector<int32_t>& seeds, const SoftSelect& soft) {
    const auto& verts = m.Vertices();
    const size_t n = verts.size();
    std::vector<float> w(n, 0.0f);
    std::vector<char> seed(n, 0);
    for (int32_t s : seeds) {
        seed[static_cast<size_t>(s)] = 1;
        w[static_cast<size_t>(s)] = 1.0f;
    }
    const double r = soft.radius;
    if (seeds.empty() || r <= 0) return w;
    auto share = [&](double d) { return static_cast<float>(FalloffShare(soft.falloff, 1.0 - d / r)); };
    if (soft.connected) {
        // Along the edges, nearest first, as far as the radius.
        const Adjacency adj(m);
        std::vector<double> dist(n, 1e300);
        using Item = std::pair<double, int32_t>;
        std::priority_queue<Item, std::vector<Item>, std::greater<Item>> q;
        for (int32_t s : seeds) {
            dist[static_cast<size_t>(s)] = 0;
            q.push({0.0, s});
        }
        while (!q.empty()) {
            const auto [d, v] = q.top();
            q.pop();
            if (d > dist[static_cast<size_t>(v)]) continue;
            for (int32_t k = adj.start[static_cast<size_t>(v)]; k < adj.start[static_cast<size_t>(v) + 1]; ++k) {
                const int32_t u = adj.vert[static_cast<size_t>(k)];
                if (verts[static_cast<size_t>(u)].flags & kHidden) continue;
                const double nd = d + Distance(verts[static_cast<size_t>(v)].co, verts[static_cast<size_t>(u)].co);
                if (nd >= r || nd >= dist[static_cast<size_t>(u)]) continue;
                dist[static_cast<size_t>(u)] = nd;
                q.push({nd, u});
            }
        }
        for (size_t i = 0; i < n; ++i)
            if (!seed[i] && dist[i] < r) w[i] = share(dist[i]);
        return w;
    }
    // In space: the seeds in cells a radius wide, each vertex against the 27
    // cells round its own.
    auto cell = [&](double x) { return static_cast<int64_t>(std::floor(x / r)); };
    auto key = [](int64_t x, int64_t y, int64_t z) {
        return (static_cast<uint64_t>(x & 0x1FFFFF) << 42) | (static_cast<uint64_t>(y & 0x1FFFFF) << 21) | static_cast<uint64_t>(z & 0x1FFFFF);
    };
    std::unordered_map<uint64_t, std::vector<int32_t>> grid;
    for (int32_t s : seeds) {
        const float* c = verts[static_cast<size_t>(s)].co;
        grid[key(cell(c[0]), cell(c[1]), cell(c[2]))].push_back(s);
    }
    for (size_t i = 0; i < n; ++i) {
        if (seed[i] || (verts[i].flags & kHidden)) continue;
        const float* c = verts[i].co;
        const int64_t cx = cell(c[0]), cy = cell(c[1]), cz = cell(c[2]);
        double best = r;
        for (int64_t dx = -1; dx <= 1; ++dx)
            for (int64_t dy = -1; dy <= 1; ++dy)
                for (int64_t dz = -1; dz <= 1; ++dz) {
                    const auto it = grid.find(key(cx + dx, cy + dy, cz + dz));
                    if (it == grid.end()) continue;
                    for (int32_t s : it->second) best = std::min(best, Distance(c, verts[static_cast<size_t>(s)].co));
                }
        if (best < r) w[i] = share(best);
    }
    return w;
}

std::vector<int32_t> ShapeMove::Touched() const {
    std::vector<int32_t> out = leaders;
    for (int32_t t : mirror.follower) if (t != kNone) out.push_back(t);
    std::sort(out.begin(), out.end());
    out.erase(std::unique(out.begin(), out.end()), out.end());
    return out;
}

ShapeMove PlanShapeMove(const MeshData& m, const std::vector<int32_t>& selected, int axis, const SoftSelect& soft) {
    ShapeMove plan;
    const SymmetricMove hard = axis >= 0 ? PlanSymmetricMove(m, axis, selected) : SymmetricMove{selected, {}};
    if (!soft.on) {
        plan.leaders = hard.leaders;
        plan.weight.assign(plan.leaders.size(), 1.0f);
        if (axis >= 0) plan.mirror = hard;
        return plan;
    }
    // The falloff starts at the selection and, with symmetry, at its mirror.
    std::vector<int32_t> seeds = hard.leaders;
    for (int32_t t : hard.follower) if (t != kNone) seeds.push_back(t);
    std::sort(seeds.begin(), seeds.end());
    seeds.erase(std::unique(seeds.begin(), seeds.end()), seeds.end());
    const std::vector<float> w = SoftWeights(m, seeds, soft);
    const auto& verts = m.Vertices();
    if (axis < 0) {
        for (size_t i = 0; i < w.size(); ++i)
            if (w[i] > 0) {
                plan.leaders.push_back(static_cast<int32_t>(i));
                plan.weight.push_back(w[i]);
            }
        return plan;
    }
    // The side the selection leads on leads for the soft vertices too.
    double side = 0;
    for (int32_t v : hard.leaders) side += verts[static_cast<size_t>(v)].co[axis];
    const double s = side < 0 ? -1.0 : 1.0;
    const std::vector<int32_t> twin = Twins(m, axis);
    for (size_t i = 0; i < w.size(); ++i) {
        if (w[i] <= 0) continue;
        const int32_t v = static_cast<int32_t>(i), t = twin[i];
        int32_t follower = kNone;
        if (t == v) {
            follower = v;
        } else if (t != kNone && w[static_cast<size_t>(t)] > 0) {
            const double here = verts[i].co[axis] * s, there = verts[static_cast<size_t>(t)].co[axis] * s;
            if (here < there || (here == there && v > t)) continue;  // it follows its twin
            follower = t;
        }
        plan.leaders.push_back(v);
        plan.weight.push_back(w[i]);
        plan.mirror.leaders.push_back(v);
        plan.mirror.follower.push_back(follower);
    }
    return plan;
}

WeightedMatrix::WeightedMatrix(const double m[16]) {
    std::copy(m, m + 16, _m);
    // L(row r, column c) is m[c * 4 + r].
    auto L = [&](int r, int c) { return m[c * 4 + r]; };
    double off = 0;
    for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) {
            double dot = 0;
            for (int k = 0; k < 3; ++k) dot += L(k, i) * L(k, j);
            off = std::max(off, std::fabs(dot - (i == j ? 1.0 : 0.0)));
        }
    const double det = L(0, 0) * (L(1, 1) * L(2, 2) - L(1, 2) * L(2, 1)) - L(0, 1) * (L(1, 0) * L(2, 2) - L(1, 2) * L(2, 0)) +
                       L(0, 2) * (L(1, 0) * L(2, 1) - L(1, 1) * L(2, 0));
    if (off > 1e-6 || det <= 0) return;
    const double c = std::clamp((L(0, 0) + L(1, 1) + L(2, 2) - 1) / 2, -1.0, 1.0);
    const double angle = std::acos(c);
    if (angle < 1e-9) return;  // no turn: the blend is exact
    double a[3] = {L(2, 1) - L(1, 2), L(0, 2) - L(2, 0), L(1, 0) - L(0, 1)};
    double len = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    if (len < 1e-6) {
        // Half a turn: the axis from the diagonal, signed by the largest.
        int big = 0;
        for (int k = 1; k < 3; ++k) if (L(k, k) > L(big, big)) big = k;
        a[big] = std::sqrt(std::max(0.0, (L(big, big) + 1) / 2));
        for (int k = 0; k < 3; ++k) if (k != big) a[k] = (L(k, big) + L(big, k)) / (4 * a[big]);
        len = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    }
    for (int k = 0; k < 3; ++k) _axis[k] = a[k] / len;
    _angle = angle;
    _rotation = true;
}

void WeightedMatrix::Apply(double w, const double rel[3], double out[3]) const {
    const double* m = _m;
    if (_rotation) {
        double r[9];
        Rodrigues(_axis, _angle * w, r);
        for (int k = 0; k < 3; ++k) out[k] = r[k * 3] * rel[0] + r[k * 3 + 1] * rel[1] + r[k * 3 + 2] * rel[2] + m[12 + k] * w;
        return;
    }
    for (int k = 0; k < 3; ++k) {
        const double full = m[k] * rel[0] + m[4 + k] * rel[1] + m[8 + k] * rel[2] + m[12 + k];
        out[k] = rel[k] + (full - rel[k]) * w;
    }
}

std::vector<Vec3> VertexNormals(const MeshData& m) {
    std::vector<Vec3> n(m.Vertices().size(), Vec3{0, 0, 0});
    const auto& loops = m.Loops();
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        double fn[3];
        m.FaceNormal(f, fn);
        const Face& face = m.Faces()[static_cast<size_t>(f)];
        int32_t l = face.firstLoop;
        for (uint32_t k = 0; k < face.corners && l != kNone; ++k) {
            Vec3& v = n[static_cast<size_t>(loops[static_cast<size_t>(l)].v)];
            v = v + Vec3{fn[0], fn[1], fn[2]};
            l = loops[static_cast<size_t>(l)].next;
        }
    }
    for (Vec3& v : n) v = Unit(v);
    return n;
}

bool SelectionFrame(const MeshData& m, int kind, double axes[3][3]) {
    Vec3 z{0, 0, 0};
    std::vector<int32_t> picked;  // the vertices of the selection
    int32_t oneEdge = kNone;
    size_t edges = 0;
    if (kind == 2) {
        for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
            if (!(m.Faces()[static_cast<size_t>(f)].flags & kSelected)) continue;
            double fn[3];
            m.FaceNormal(f, fn);
            z = z + Vec3{fn[0], fn[1], fn[2]};
        }
    } else {
        if (kind == 1) {
            for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) {
                const Edge& ed = m.Edges()[static_cast<size_t>(e)];
                if (!(ed.flags & kSelected)) continue;
                picked.push_back(ed.v[0]);
                picked.push_back(ed.v[1]);
                oneEdge = e;
                ++edges;
            }
            std::sort(picked.begin(), picked.end());
            picked.erase(std::unique(picked.begin(), picked.end()), picked.end());
        } else {
            for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v)
                if (m.Vertices()[static_cast<size_t>(v)].flags & kSelected) picked.push_back(v);
        }
        const std::vector<Vec3> normals = VertexNormals(m);
        for (int32_t v : picked) z = z + normals[static_cast<size_t>(v)];
    }
    z = Unit(z);
    if (Length(z) < 0.5) return false;
    // Y: along the one edge (or between two vertices), else the world's up
    // laid on the plane (its Z when the normal points up).
    Vec3 y{0, 1, 0};
    if (kind == 1 && edges == 1) y = PositionOf(m, m.Edges()[static_cast<size_t>(oneEdge)].v[1]) - PositionOf(m, m.Edges()[static_cast<size_t>(oneEdge)].v[0]);
    else if (kind == 0 && picked.size() == 2) y = PositionOf(m, picked[1]) - PositionOf(m, picked[0]);
    y = y - z * Dot(y, z);
    if (Length(y) < 1e-6) {
        y = Vec3{0, 0, -1};
        y = y - z * Dot(y, z);
    }
    y = Unit(y);
    const Vec3 x = Cross(y, z);
    for (int k = 0; k < 3; ++k) {
        axes[0][k] = x[k];
        axes[1][k] = y[k];
        axes[2][k] = z[k];
    }
    return true;
}

bool IsShapingOp(const std::string& name) {
    return name == "shrinkFatten" || name == "smooth" || name == "relax" || name == "vertexSlide";
}

bool RunShapingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    ShapingResult r;
    if (!Shape(op, mesh, r, error)) return false;
    auto copy = std::make_shared<MeshData>(mesh);
    InverseRecord unused;
    RecordMoved(*copy, r.touched, r.after, unused);
    out.op = op.StringOr("op", "");
    out.edit = true;
    out.geometry = true;
    out.label = r.label;
    out.replacement = std::move(copy);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool RunShapingOpInPlace(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    ShapingResult r;
    if (!Shape(op, mesh, r, error)) return false;
    RecordMoved(mesh, r.touched, r.after, out.inverse);
    out.op = op.StringOr("op", "");
    out.edit = true;
    out.geometry = true;
    out.label = r.label;
    return true;
}

void ApplySoftTransform(MeshData& mesh, const ShapeMove& plan, int axis, const double m[16], const double pivot[3], InverseRecord& inv) {
    const WeightedMatrix wm(m);
    std::vector<Vertex> after = mesh.Vertices();
    for (size_t k = 0; k < plan.leaders.size(); ++k) {
        float* co = after[static_cast<size_t>(plan.leaders[k])].co;
        const double rel[3] = {co[0] - pivot[0], co[1] - pivot[1], co[2] - pivot[2]};
        double o[3];
        wm.Apply(plan.weight[k], rel, o);
        for (int c = 0; c < 3; ++c) co[c] = static_cast<float>(o[c] + pivot[c]);
    }
    if (axis >= 0) FollowMirrored(after, axis, plan.mirror);
    RecordMoved(mesh, plan.Touched(), after, inv);
}

} // namespace magerie::mesh
