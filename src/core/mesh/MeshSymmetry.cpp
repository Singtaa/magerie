#include "mesh/MeshSymmetry.h"

#include "json/Json.h"
#include "mesh/MeshRebuild.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <unordered_map>

namespace magerie::mesh {

int SymmetryAxisOf(const std::string& word) {
    if (word == "x") return 0;
    if (word == "y") return 1;
    if (word == "z") return 2;
    return -1;
}

bool OpSymmetry(const json::Value& op, int& axis, std::string& error) {
    axis = -1;
    const json::Value* s = op.Find("symmetry");
    if (!s || s->IsNull()) return true;
    if (s->IsString()) axis = SymmetryAxisOf(s->AsString());
    if (axis < 0) {
        error = op.StringOr("op", "op") + ": symmetry is \"x\", \"y\" or \"z\"";
        return false;
    }
    return true;
}

namespace {

const char* const kAxisWord[3] = {"X", "Y", "Z"};

// A cell of the tolerance grid: positions within the tolerance land in the
// same cell or a neighbour.
struct Cell {
    int64_t x, y, z;
    bool operator==(const Cell& o) const { return x == o.x && y == o.y && z == o.z; }
};
struct CellHash {
    size_t operator()(const Cell& c) const {
        return static_cast<size_t>(c.x * 73856093LL ^ c.y * 19349663LL ^ c.z * 83492791LL);
    }
};

Cell CellOf(const double p[3], double size) {
    return {static_cast<int64_t>(std::floor(p[0] / size)), static_cast<int64_t>(std::floor(p[1] / size)),
            static_cast<int64_t>(std::floor(p[2] / size))};
}

json::Value IdsValue(const std::vector<uint32_t>& ids) {
    std::vector<json::Value> a;
    a.reserve(ids.size());
    for (uint32_t id : ids) a.push_back(json::Value::MakeNumber(id));
    return json::Value::MakeArray(std::move(a));
}

void Merge(std::vector<uint32_t>& into, const std::vector<uint32_t>& more) {
    into.insert(into.end(), more.begin(), more.end());
    std::sort(into.begin(), into.end());
    into.erase(std::unique(into.begin(), into.end()), into.end());
}

// The face over exactly these corners (any order), kNone for none.
class FaceFinder {
public:
    explicit FaceFinder(const MeshData& m) {
        for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
            std::vector<int32_t> vs = m.FaceVertices(f);
            std::sort(vs.begin(), vs.end());
            _faces.emplace(std::move(vs), f);
        }
    }
    int32_t Find(std::vector<int32_t> corners) const {
        std::sort(corners.begin(), corners.end());
        auto it = _faces.find(corners);
        return it == _faces.end() ? kNone : it->second;
    }

private:
    std::map<std::vector<int32_t>, int32_t> _faces;
};

// The mirror of face `id`, as a number; `fallback` when it has none.
json::Value MirrorFace(const MeshData& m, const FaceFinder& faces, const std::vector<int32_t>& twin, uint32_t id,
                       const json::Value& fallback) {
    const int32_t f = m.IndexOfFace(id);
    if (f == kNone) return fallback;
    std::vector<int32_t> corners;
    for (int32_t v : m.FaceVertices(f)) {
        if (twin[static_cast<size_t>(v)] == kNone) return fallback;
        corners.push_back(twin[static_cast<size_t>(v)]);
    }
    const int32_t t = faces.Find(corners);
    return t == kNone ? fallback : json::Value::MakeNumber(m.Faces()[static_cast<size_t>(t)].id);
}

// A knife's path mirrored: each point's twin (an edge's factor turned round
// when its twin runs the other way), every one still in `after`. False when
// a point has no twin, or the path is its own mirror.
bool MirrorPath(const MeshData& m, const std::vector<int32_t>& twin, const json::Value& path, const MeshData& after,
                json::Value& out) {
    std::vector<json::Value> points;
    bool moved = false;
    for (const json::Value& p : path.AsArray()) {
        if (!p.IsObject()) return false;
        if (const json::Value* v = p.Find("vert"); v && v->IsNumber()) {
            const int32_t i = m.IndexOfVertex(static_cast<uint32_t>(v->AsNumber()));
            if (i == kNone || twin[static_cast<size_t>(i)] == kNone) return false;
            const uint32_t id = m.Vertices()[static_cast<size_t>(twin[static_cast<size_t>(i)])].id;
            if (after.IndexOfVertex(id) == kNone) return false;
            moved = moved || twin[static_cast<size_t>(i)] != i;
            points.push_back(json::Value::MakeObject({{"vert", json::Value::MakeNumber(id)}}));
        } else if (const json::Value* e = p.Find("edge"); e && e->IsNumber()) {
            const int32_t i = m.IndexOfEdge(static_cast<uint32_t>(e->AsNumber()));
            if (i == kNone) return false;
            const Edge& ed = m.Edges()[static_cast<size_t>(i)];
            const int32_t a = twin[static_cast<size_t>(ed.v[0])], b = twin[static_cast<size_t>(ed.v[1])];
            const int32_t t = a != kNone && b != kNone ? m.FindEdge(a, b) : kNone;
            if (t == kNone) return false;
            const uint32_t id = m.Edges()[static_cast<size_t>(t)].id;
            if (after.IndexOfEdge(id) == kNone) return false;
            double factor = p.NumberOr("factor", 0.5);
            if (m.Edges()[static_cast<size_t>(t)].v[0] != a) factor = 1.0 - factor;
            moved = moved || t != i;
            points.push_back(json::Value::MakeObject({{"edge", json::Value::MakeNumber(id)}, {"factor", json::Value::MakeNumber(factor)}}));
        } else {
            return false;
        }
    }
    if (!moved) return false;
    out = json::Value::MakeArray(std::move(points));
    return true;
}

} // namespace

std::vector<uint8_t> MirroredSelection(const MeshData& mesh, int axis, int kind) {
    const auto& verts = mesh.Vertices();
    const auto& edges = mesh.Edges();
    const auto& faces = mesh.Faces();
    const size_t n = kind == 0 ? verts.size() : kind == 1 ? edges.size() : faces.size();
    std::vector<uint8_t> mark(n, 0);
    if (axis < 0 || axis > 2 || kind < 0 || kind > 2) return mark;
    bool any = false;
    for (size_t i = 0; i < n && !any; ++i) {
        const uint8_t flags = kind == 0 ? verts[i].flags : kind == 1 ? edges[i].flags : faces[i].flags;
        any = (flags & kSelected) != 0;
    }
    if (!any) return mark;
    const std::vector<int32_t> twin = Twins(mesh, axis);
    if (kind == 0) {
        for (size_t i = 0; i < n; ++i) {
            if (!(verts[i].flags & kSelected)) continue;
            const int32_t t = twin[i];
            if (t != kNone && !(verts[static_cast<size_t>(t)].flags & (kSelected | kUntouchable))) mark[static_cast<size_t>(t)] = 1;
        }
    } else if (kind == 1) {
        for (size_t i = 0; i < n; ++i) {
            if (!(edges[i].flags & kSelected)) continue;
            const int32_t a = twin[static_cast<size_t>(edges[i].v[0])], b = twin[static_cast<size_t>(edges[i].v[1])];
            if (a == kNone || b == kNone) continue;
            const int32_t t = mesh.FindEdge(a, b);
            if (t != kNone && !(edges[static_cast<size_t>(t)].flags & (kSelected | kUntouchable))) mark[static_cast<size_t>(t)] = 1;
        }
    } else {
        // Faces by their vertex set: the mirror of a face has its corners' twins.
        auto corners = [&](int32_t f, bool mirrored, std::vector<int32_t>& out) {
            out.clear();
            for (int32_t l : mesh.FaceLoops(f)) {
                const int32_t v = mesh.Loops()[static_cast<size_t>(l)].v;
                const int32_t c = mirrored ? twin[static_cast<size_t>(v)] : v;
                if (c == kNone) return false;
                out.push_back(c);
            }
            std::sort(out.begin(), out.end());
            return true;
        };
        std::map<std::vector<int32_t>, int32_t> bySet;
        std::vector<int32_t> key;
        for (int32_t f = 0; f < static_cast<int32_t>(n); ++f)
            if (!(faces[static_cast<size_t>(f)].flags & (kSelected | kUntouchable)) && corners(f, false, key)) bySet.emplace(key, f);
        for (int32_t f = 0; f < static_cast<int32_t>(n); ++f) {
            if (!(faces[static_cast<size_t>(f)].flags & kSelected) || !corners(f, true, key)) continue;
            const auto it = bySet.find(key);
            if (it != bySet.end()) mark[static_cast<size_t>(it->second)] = 1;
        }
    }
    return mark;
}

namespace {

// The vertices in a grid of cells twice the tolerance wide: a place's
// neighbours within the tolerance are in its cell or the 26 round it.
struct PointGrid {
    const std::vector<Vertex>& verts;
    double cell;
    std::unordered_multimap<Cell, int32_t, CellHash> map;

    PointGrid(const MeshData& mesh, double tolerance, bool shownOnly) : verts(mesh.Vertices()), cell(std::max(tolerance, 1e-9) * 2) {
        map.reserve(verts.size());
        for (int32_t i = 0; i < static_cast<int32_t>(verts.size()); ++i) {
            if (shownOnly && (verts[static_cast<size_t>(i)].flags & kUntouchable)) continue;
            const double p[3] = {verts[static_cast<size_t>(i)].co[0], verts[static_cast<size_t>(i)].co[1], verts[static_cast<size_t>(i)].co[2]};
            map.emplace(CellOf(p, cell), i);
        }
    }
    // f(index, squared distance) for every vertex in the cells round q.
    template <typename F> void Near(const double q[3], F&& f) const {
        const Cell c = CellOf(q, cell);
        for (int64_t dx = -1; dx <= 1; ++dx)
            for (int64_t dy = -1; dy <= 1; ++dy)
                for (int64_t dz = -1; dz <= 1; ++dz) {
                    auto range = map.equal_range(Cell{c.x + dx, c.y + dy, c.z + dz});
                    for (auto it = range.first; it != range.second; ++it) {
                        const float* o = verts[static_cast<size_t>(it->second)].co;
                        f(it->second, (o[0] - q[0]) * (o[0] - q[0]) + (o[1] - q[1]) * (o[1] - q[1]) + (o[2] - q[2]) * (o[2] - q[2]));
                    }
                }
    }
};

} // namespace

double PairTolerance(const MeshData& mesh) {
    const auto& verts = mesh.Vertices();
    double lo[3] = {1e300, 1e300, 1e300}, hi[3] = {-1e300, -1e300, -1e300};
    bool shown = false;
    for (const Vertex& v : verts) shown = shown || !(v.flags & kUntouchable);
    for (const Vertex& v : verts) {
        if (shown && (v.flags & kUntouchable)) continue;
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], static_cast<double>(v.co[k]));
            hi[k] = std::max(hi[k], static_cast<double>(v.co[k]));
        }
    }
    double extent = 0;
    for (int k = 0; k < 3; ++k) if (hi[k] > lo[k]) extent = std::max(extent, hi[k] - lo[k]);
    return std::max(kTwinTolerance, kPairPerMetre * extent);
}

bool OpTolerance(const json::Value& op, const char* name, const MeshData& mesh, double& tolerance, std::string& error) {
    const json::Value* t = op.Find("tolerance");
    if (!t) {
        tolerance = PairTolerance(mesh);
        return true;
    }
    if (!t->IsNumber() || !(t->AsNumber() > 0 && t->AsNumber() <= 0.1)) {
        error = std::string(name) + ": tolerance is metres, over 0 and up to 0.1";
        return false;
    }
    tolerance = t->AsNumber();
    return true;
}

namespace {

std::map<uint16_t, uint16_t> PartMirror(const MeshData& mesh);

// Copies at one place (a point a part copies, a seam split) sit within this
// of each other: float noise, never the pairing tolerance, so two points a
// hair apart (an eyelid's rows, a shell over the skin) stay two.
constexpr double kPlaceTolerance = 1e-5;

// Each vertex's place: the first vertex within kPlaceTolerance of it (kNone
// for a hidden one when shownOnly).
std::vector<int32_t> Places(const MeshData& mesh, bool shownOnly) {
    const auto& verts = mesh.Vertices();
    std::vector<int32_t> place(verts.size(), kNone);
    const PointGrid grid(mesh, kPlaceTolerance, shownOnly);
    const double tol2 = kPlaceTolerance * kPlaceTolerance;
    for (int32_t i = 0; i < static_cast<int32_t>(verts.size()); ++i) {
        if (shownOnly && (verts[static_cast<size_t>(i)].flags & kUntouchable)) continue;
        const double q[3] = {verts[static_cast<size_t>(i)].co[0], verts[static_cast<size_t>(i)].co[1], verts[static_cast<size_t>(i)].co[2]};
        int32_t first = i;
        grid.Near(q, [&](int32_t j, double d2) { if (d2 <= tol2 && j < first) first = j; });
        place[static_cast<size_t>(i)] = place[static_cast<size_t>(first)] != kNone ? place[static_cast<size_t>(first)] : first;
    }
    return place;
}

// How far a vertex is from its twin's mirror (from the plane for its own).
double TwinGap(const std::vector<Vertex>& verts, int axis, int32_t i, int32_t t) {
    const float* a = verts[static_cast<size_t>(i)].co;
    if (t == i) return std::fabs(a[axis]);
    const float* b = verts[static_cast<size_t>(t)].co;
    double d2 = 0;
    for (int k = 0; k < 3; ++k) {
        const double d = (k == axis ? -b[k] : b[k]) - a[k];
        d2 += d * d;
    }
    return std::sqrt(d2);
}

// The places matched across the plane, one to one: each candidate pair
// within the tolerance, a pair whose parts mirror by name (or match, for a
// part with no side) first, then the nearest, each place taken once.
struct PlaceMatch {
    std::vector<int32_t> place;    // per vertex: its place, a vertex index
    std::vector<char> active;      // per place: taking part (shown, or every one)
    std::vector<int32_t> twin;     // per place: its twin place, kNone for none
    std::vector<double> at;        // per place: its mean position, 3 numbers
    std::vector<int32_t> next;     // per vertex: the next of its place, kNone at the end
    std::vector<int32_t> part;     // per vertex: its first face's part, -1 for none
    std::map<uint16_t, uint16_t> mirrorPart;
    int32_t MirrorOf(int32_t p) const {
        if (p < 0) return p;
        const auto it = mirrorPart.find(static_cast<uint16_t>(p));
        return it == mirrorPart.end() ? p : it->second;
    }
};

PlaceMatch MatchPlaces(const MeshData& mesh, int axis, double tolerance, bool shownOnly) {
    PlaceMatch m;
    const auto& verts = mesh.Vertices();
    const size_t n = verts.size();
    m.place = Places(mesh, false);
    m.active.assign(n, 0);
    m.twin.assign(n, kNone);
    m.at.assign(n * 3, 0.0);
    m.next.assign(n, kNone);
    m.part.assign(n, -1);
    m.mirrorPart = PartMirror(mesh);
    for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f)
        for (int32_t v : mesh.FaceVertices(f))
            if (m.part[static_cast<size_t>(v)] < 0) m.part[static_cast<size_t>(v)] = mesh.Faces()[static_cast<size_t>(f)].material;
    std::vector<uint32_t> count(n, 0);
    std::vector<int32_t> last(n, kNone);
    for (size_t i = 0; i < n; ++i) {
        const size_t p = static_cast<size_t>(m.place[i]);
        if (!shownOnly || !(verts[i].flags & kUntouchable)) m.active[p] = 1;
        for (int k = 0; k < 3; ++k) m.at[p * 3 + static_cast<size_t>(k)] += verts[i].co[k];
        ++count[p];
        if (last[p] != kNone) m.next[static_cast<size_t>(last[p])] = static_cast<int32_t>(i);
        last[p] = static_cast<int32_t>(i);
    }
    std::unordered_multimap<Cell, int32_t, CellHash> grid;
    const double cell = std::max(tolerance, 1e-9) * 2;
    for (size_t p = 0; p < n; ++p) {
        if (count[p] == 0) continue;
        for (int k = 0; k < 3; ++k) m.at[p * 3 + static_cast<size_t>(k)] /= count[p];
        if (m.active[p]) grid.emplace(CellOf(&m.at[p * 3], cell), static_cast<int32_t>(p));
    }
    // A place's parts compatible with another's: one of them the mirror of one of the other's.
    auto partsMatch = [&](int32_t a, int32_t b) {
        for (int32_t i = a; i != kNone; i = m.next[static_cast<size_t>(i)])
            for (int32_t j = b; j != kNone; j = m.next[static_cast<size_t>(j)])
                if (m.MirrorOf(m.part[static_cast<size_t>(i)]) == m.part[static_cast<size_t>(j)]) return true;
        return false;
    };
    struct Candidate { int rank; double d; int32_t a, b; };
    std::vector<Candidate> candidates;
    const double tol2 = tolerance * tolerance;
    for (const auto& [c0, p] : grid) {
        const double* at = &m.at[static_cast<size_t>(p) * 3];
        if (std::fabs(at[axis]) <= tolerance) candidates.push_back({0, std::fabs(at[axis]), p, p});
        double q[3] = {at[0], at[1], at[2]};
        q[axis] = -q[axis];
        const Cell c = CellOf(q, cell);
        for (int64_t dx = -1; dx <= 1; ++dx)
            for (int64_t dy = -1; dy <= 1; ++dy)
                for (int64_t dz = -1; dz <= 1; ++dz) {
                    auto range = grid.equal_range(Cell{c.x + dx, c.y + dy, c.z + dz});
                    for (auto it = range.first; it != range.second; ++it) {
                        const int32_t o = it->second;
                        if (o <= p) continue;   // each pair once, from its lower place
                        const double* b = &m.at[static_cast<size_t>(o) * 3];
                        const double d2 = (b[0] - q[0]) * (b[0] - q[0]) + (b[1] - q[1]) * (b[1] - q[1]) + (b[2] - q[2]) * (b[2] - q[2]);
                        if (d2 <= tol2) candidates.push_back({partsMatch(p, o) ? 0 : 1, std::sqrt(d2), p, o});
                    }
                }
    }
    std::sort(candidates.begin(), candidates.end(), [](const Candidate& x, const Candidate& y) {
        if (x.rank != y.rank) return x.rank < y.rank;
        if (x.d != y.d) return x.d < y.d;
        return x.a != y.a ? x.a < y.a : x.b < y.b;
    });
    for (const Candidate& c : candidates) {
        if (m.twin[static_cast<size_t>(c.a)] != kNone || m.twin[static_cast<size_t>(c.b)] != kNone) continue;
        m.twin[static_cast<size_t>(c.a)] = c.b;
        m.twin[static_cast<size_t>(c.b)] = c.a;
    }
    return m;
}

} // namespace

std::vector<int32_t> Twins(const MeshData& mesh, int axis, double tolerance, bool shownOnly) {
    const auto& verts = mesh.Vertices();
    std::vector<int32_t> twin(verts.size(), kNone);
    if (axis < 0 || axis > 2) return twin;
    if (tolerance < 0) tolerance = PairTolerance(mesh);
    const PlaceMatch m = MatchPlaces(mesh, axis, tolerance, shownOnly);
    for (size_t v = 0; v < verts.size(); ++v) {
        if (shownOnly && (verts[v].flags & kUntouchable)) continue;
        const int32_t p = m.place[v];
        const int32_t tp = m.twin[static_cast<size_t>(p)];
        if (tp == kNone) continue;
        if (tp == p) {
            twin[v] = static_cast<int32_t>(v);
            continue;
        }
        // The copy in the twin place whose part mirrors this one's, else its first.
        int32_t pick = tp;
        const int32_t want = m.MirrorOf(m.part[v]);
        for (int32_t j = tp; j != kNone; j = m.next[static_cast<size_t>(j)])
            if (m.part[static_cast<size_t>(j)] == want && (!shownOnly || !(verts[static_cast<size_t>(j)].flags & kUntouchable))) { pick = j; break; }
        twin[v] = pick;
    }
    return twin;
}

SymmetricMove PlanSymmetricMove(const MeshData& mesh, int axis, const std::vector<int32_t>& selected) {
    SymmetricMove move;
    const std::vector<int32_t> twin = Twins(mesh, axis);
    std::vector<char> in(mesh.Vertices().size(), 0);
    for (int32_t v : selected) in[static_cast<size_t>(v)] = 1;
    std::vector<char> follows(mesh.Vertices().size(), 0);
    for (int32_t v : selected) {
        const int32_t t = twin[static_cast<size_t>(v)];
        // Of a pair both selected, the side at or above the plane leads.
        if (t != kNone && t != v && in[static_cast<size_t>(t)] && mesh.Vertices()[static_cast<size_t>(v)].co[axis] < 0) continue;
        move.leaders.push_back(v);
        const bool free = t != kNone && (t == v || !follows[static_cast<size_t>(t)]);
        move.follower.push_back(free ? t : kNone);
        if (free && t != v) follows[static_cast<size_t>(t)] = 1;
    }
    return move;
}

void FollowMirrored(std::vector<Vertex>& verts, int axis, const SymmetricMove& move) {
    for (size_t k = 0; k < move.leaders.size(); ++k) {
        Vertex& lead = verts[static_cast<size_t>(move.leaders[k])];
        const int32_t t = move.follower[k];
        if (t == kNone) continue;
        if (t == move.leaders[k]) {
            lead.co[axis] = 0;
            continue;
        }
        float* co = verts[static_cast<size_t>(t)].co;
        co[0] = lead.co[0];
        co[1] = lead.co[1];
        co[2] = lead.co[2];
        co[axis] = -lead.co[axis];
    }
}

bool RunSymmetricModeling(const json::Value& op, const MeshData& mesh, int axis, const ModelingRunner& run, OpOutcome& out,
                          std::string& error) {
    OpOutcome first;
    if (!run(op, mesh, first, error)) return false;
    if (!first.replacement) {
        out = std::move(first);
        return true;
    }
    // What the op named, and its mirror (what it did not name itself).
    const std::vector<int32_t> twin = Twins(mesh, axis);
    const std::string name = op.StringOr("op", "");
    std::vector<std::pair<std::string, json::Value>> members;
    bool mirrored = false;
    FaceFinder faces(mesh);
    for (const auto& [key, value] : op.AsObject()) {
        if (key == "symmetry") continue;
        // shade's sharp and soft, and seam's mark and clear, are edges too.
        const bool edgeKey = key == "edges" || key == "sharp" || key == "soft" || (name == "seam" && (key == "mark" || key == "clear"));
        if ((key == "verts" || edgeKey || key == "faces") && value.IsArray()) {
            std::set<int32_t> named, mirror;
            for (const json::Value& idv : value.AsArray()) {
                if (!idv.IsNumber()) continue;
                const uint32_t id = static_cast<uint32_t>(idv.AsNumber());
                const int32_t i = key == "verts" ? mesh.IndexOfVertex(id) : edgeKey ? mesh.IndexOfEdge(id) : mesh.IndexOfFace(id);
                if (i != kNone) named.insert(i);
            }
            for (int32_t i : named) {
                int32_t t = kNone;
                if (key == "verts") {
                    t = twin[static_cast<size_t>(i)];
                } else if (edgeKey) {
                    const Edge& e = mesh.Edges()[static_cast<size_t>(i)];
                    const int32_t a = twin[static_cast<size_t>(e.v[0])], b = twin[static_cast<size_t>(e.v[1])];
                    if (a != kNone && b != kNone) t = mesh.FindEdge(a, b);
                } else {
                    std::vector<int32_t> corners;
                    bool whole = true;
                    for (int32_t v : mesh.FaceVertices(i)) {
                        const int32_t tv = twin[static_cast<size_t>(v)];
                        if (tv == kNone) whole = false;
                        corners.push_back(tv);
                    }
                    if (whole) t = faces.Find(corners);
                }
                if (t != kNone && !named.count(t)) mirror.insert(t);
            }
            // The mirror's ids in the first result (the op keeps the ids of
            // what it did not touch).
            const MeshData& after = *first.replacement;
            std::vector<uint32_t> ids;
            for (int32_t t : mirror) {
                const uint32_t id = key == "verts" ? mesh.Vertices()[static_cast<size_t>(t)].id
                                  : edgeKey ? mesh.Edges()[static_cast<size_t>(t)].id
                                            : mesh.Faces()[static_cast<size_t>(t)].id;
                const int32_t still = key == "verts" ? after.IndexOfVertex(id) : edgeKey ? after.IndexOfEdge(id) : after.IndexOfFace(id);
                if (still != kNone) ids.push_back(id);
            }
            if (!ids.empty()) mirrored = true;
            members.emplace_back(key, IdsValue(ids));
        } else if (key == "face" && name == "edgeSlide" && value.IsNumber()) {
            // The side to slide to: its mirror on the other half.
            members.emplace_back(key, MirrorFace(mesh, faces, twin, static_cast<uint32_t>(value.AsNumber()), value));
        } else if (key == "path" && name == "knife" && value.IsArray()) {
            json::Value path;
            if (MirrorPath(mesh, twin, value, *first.replacement, path)) {
                members.emplace_back(key, std::move(path));
                mirrored = true;
            } else {
                members.emplace_back(key, value);
            }
        } else if (key == "edge" && name == "loopCut" && value.IsNumber()) {
            const int32_t e0 = mesh.IndexOfEdge(static_cast<uint32_t>(value.AsNumber()));
            int32_t t = kNone;
            if (e0 != kNone) {
                const Edge& e = mesh.Edges()[static_cast<size_t>(e0)];
                const int32_t a = twin[static_cast<size_t>(e.v[0])], b = twin[static_cast<size_t>(e.v[1])];
                if (a != kNone && b != kNone) t = mesh.FindEdge(a, b);
            }
            // A ring that crosses the plane is its own mirror: one cut.
            if (t != kNone && t != e0) {
                const uint32_t id = mesh.Edges()[static_cast<size_t>(t)].id;
                if (first.replacement->IndexOfEdge(id) != kNone) {
                    members.emplace_back(key, json::Value::MakeNumber(id));
                    mirrored = true;
                    continue;
                }
            }
            members.emplace_back(key, value);
        } else {
            members.emplace_back(key, value);
        }
    }
    if (!mirrored) {
        out = std::move(first);
        return true;
    }
    // The loop cut's factor runs from the edge's first end: the mirror edge
    // may run the other way.
    if (name == "loopCut") {
        const int32_t e0 = mesh.IndexOfEdge(static_cast<uint32_t>(op.NumberOr("edge", 0)));
        for (auto& [key, value] : members) {
            if (key != "edge" || e0 == kNone) continue;
            const int32_t t = mesh.IndexOfEdge(static_cast<uint32_t>(value.AsNumber()));
            if (t == kNone) continue;
            const Edge& e = mesh.Edges()[static_cast<size_t>(e0)];
            const bool reversed = mesh.Edges()[static_cast<size_t>(t)].v[0] != twin[static_cast<size_t>(e.v[0])];
            if (reversed) {
                bool set = false;
                for (auto& [k2, v2] : members)
                    if (k2 == "factor") { v2 = json::Value::MakeNumber(1.0 - op.NumberOr("factor", 0.5)); set = true; }
                if (!set) members.emplace_back("factor", json::Value::MakeNumber(1.0 - op.NumberOr("factor", 0.5)));
            }
        }
    }
    const json::Value second = json::Value::MakeObject(std::move(members));
    OpOutcome again;
    if (!run(second, *first.replacement, again, error)) {
        error = name + " (mirrored): " + error;
        return false;
    }
    out = std::move(again);
    // The selection is both halves' (each op selects what it made), and so
    // is what it made.
    MeshData& m = *out.replacement;
    const MeshData& half = *first.replacement;
    for (const Vertex& v : half.Vertices())
        if (v.flags & kSelected) if (int32_t i = m.IndexOfVertex(v.id); i != kNone) m.MutableVertices()[static_cast<size_t>(i)].flags |= kSelected;
    for (const Edge& e : half.Edges())
        if (e.flags & kSelected) if (int32_t i = m.IndexOfEdge(e.id); i != kNone) m.MutableEdges()[static_cast<size_t>(i)].flags |= kSelected;
    for (const Face& f : half.Faces())
        if (f.flags & kSelected) if (int32_t i = m.IndexOfFace(f.id); i != kNone) m.MutableFaces()[static_cast<size_t>(i)].flags |= kSelected;
    Merge(out.made.verts, first.made.verts);
    Merge(out.made.edges, first.made.edges);
    Merge(out.made.faces, first.made.faces);
    // The centre stays on the plane; a hidden part's points stay where they were.
    for (Vertex& v : m.MutableVertices()) if (!(v.flags & kHidden) && std::fabs(v.co[axis]) <= kTwinTolerance) v.co[axis] = 0;
    out.label = first.label + ", mirrored";
    return true;
}

namespace {

// Each named part's mirror by name (Glove_L to Glove_R), where both exist.
std::map<uint16_t, uint16_t> PartMirror(const MeshData& mesh) {
    std::map<uint16_t, uint16_t> map;
    for (const MeshPart& p : mesh.Parts()) {
        if (p.name.empty()) continue;
        const std::string twin = MirrorName(p.name);
        if (twin == p.name) continue;
        for (const MeshPart& q : mesh.Parts()) if (q.name == twin) map[p.part] = q.part;
    }
    return map;
}

struct SymmetrizeSpec {
    const char* name = "mirror";        // for the errors
    std::string label;
    int axis = 0;
    double sign = 1;                    // the side kept: +1 or -1
    double snap = kTwinTolerance;       // within it of the plane: on it
    double pairing = kTwinTolerance;    // a border vertex's twin within it
    bool cut = false;                   // a face across the plane is cut there, not refused
    std::vector<char> region;           // empty: the whole mesh; else the faces to make whole
};

// A face of the result made as the mirror of another: its source face (by
// the result's id) and its corners reversed.
struct MirrorRec {
    uint32_t sourceId = 0;
};

std::string BorderWords(size_t lost) {
    return "Symmetrize: " + std::to_string(lost) + (lost == 1 ? " point" : " points") + " on the selection's edge " +
           (lost == 1 ? "has" : "have") + " no twin on the other side (marked). Select a little more, or the whole mesh";
}

// The kept-side vertices on the region's border with no twin on the dropped
// side: where the mirror could not meet the rest.
std::vector<int32_t> BorderMisses(const MeshData& mesh, const SymmetrizeSpec& spec, const std::vector<int32_t>& twin) {
    const auto& verts = mesh.Vertices();
    const size_t nf = mesh.Faces().size();
    auto sideOf = [&](int32_t v) {
        const double s = verts[static_cast<size_t>(v)].co[spec.axis] * spec.sign;
        return s > spec.snap ? 1 : s < -spec.snap ? -1 : 0;
    };
    std::vector<char> usedK(verts.size(), 0), usedOther(verts.size(), 0);
    for (size_t f = 0; f < nf; ++f) {
        bool plus = false;
        const auto vs = mesh.FaceVertices(static_cast<int32_t>(f));
        for (int32_t v : vs) plus = plus || sideOf(v) > 0;
        const bool k = spec.region[f] && plus;
        for (int32_t v : vs) (k ? usedK : usedOther)[static_cast<size_t>(v)] = 1;
    }
    std::vector<int32_t> lost;
    for (size_t v = 0; v < verts.size(); ++v) {
        if (!usedK[v] || !usedOther[v] || sideOf(static_cast<int32_t>(v)) <= 0) continue;
        const int32_t t = twin[v];
        if (t == kNone || sideOf(t) >= 0) lost.push_back(static_cast<int32_t>(v));
    }
    return lost;
}

// Grows a selection ring by ring (the kept-side faces round each border
// point with no twin) until every border point has one, at most kGrowRings
// rings. The faces added; `lost` the selection's own border points with no
// twin when it still does not fit (what the person can see and fix), none
// when it fits.
constexpr int kGrowRings = 8;
size_t GrowToFit(const MeshData& mesh, SymmetrizeSpec& spec, std::vector<int32_t>& lost) {
    const std::vector<int32_t> twin = Twins(mesh, spec.axis, std::max(spec.snap, spec.pairing));
    size_t added = 0;
    const std::vector<int32_t> first = BorderMisses(mesh, spec, twin);
    lost = first;
    for (int ring = 0; ring < kGrowRings && !lost.empty(); ++ring) {
        std::vector<char> at(mesh.Vertices().size(), 0);
        for (int32_t v : lost) at[static_cast<size_t>(v)] = 1;
        for (size_t f = 0; f < spec.region.size(); ++f) {
            if (spec.region[f] || (mesh.Faces()[f].flags & kUntouchable)) continue;
            bool touches = false, kept = false;
            for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) {
                touches = touches || at[static_cast<size_t>(v)];
                kept = kept || mesh.Vertices()[static_cast<size_t>(v)].co[spec.axis] * spec.sign > spec.snap;
            }
            if (touches && kept) {
                spec.region[f] = 1;
                ++added;
            }
        }
        lost = BorderMisses(mesh, spec, twin);
    }
    if (!lost.empty()) lost = first;
    return added;
}

bool Symmetrize(const MeshData& mesh, const SymmetrizeSpec& spec, OpOutcome& out, std::string& error) {
    const int axis = spec.axis;
    const auto& verts = mesh.Vertices();
    const size_t nf = mesh.Faces().size();
    const std::string side = std::string(spec.sign > 0 ? "+" : "-") + kAxisWord[axis];
    if (nf == 0) {
        error = std::string(spec.name) + ": the mesh has no faces";
        return false;
    }
    const bool whole = spec.region.empty();
    auto inRegion = [&](size_t f) { return whole || spec.region[f]; };
    // What the snap onto the plane may move: a corner of a face being made
    // whole (with a selection, only its faces), never a point of a hidden
    // face (the gear a game shows on a switch stays where it was made).
    std::vector<char> mayMove(verts.size(), 0);
    for (size_t f = 0; f < nf; ++f) {
        const bool hidden = mesh.Faces()[f].flags & kHidden;
        for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) {
            char& m = mayMove[static_cast<size_t>(v)];
            if (hidden) m = -1;
            else if (m == 0 && inRegion(f)) m = 1;
        }
    }
    // A vertex's side: 1 kept, -1 dropped, 0 on the plane (within snap).
    std::vector<int8_t> sideOf(verts.size(), 0);
    size_t snapped = 0;
    for (size_t v = 0; v < verts.size(); ++v) {
        const double s = verts[v].co[axis] * spec.sign;
        sideOf[v] = s > spec.snap ? 1 : s < -spec.snap ? -1 : 0;
        if (sideOf[v] == 0 && verts[v].co[axis] != 0 && mayMove[v] == 1) ++snapped;
    }
    // Each face: 1 kept, -1 dropped, 2 across, 0 in the plane.
    std::vector<int8_t> kind(nf, 0);
    size_t across = 0, keptCount = 0;
    for (size_t f = 0; f < nf; ++f) {
        bool plus = false, minus = false;
        for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) {
            plus = plus || sideOf[static_cast<size_t>(v)] > 0;
            minus = minus || sideOf[static_cast<size_t>(v)] < 0;
        }
        kind[f] = plus && minus ? 2 : plus ? 1 : minus ? -1 : 0;
        if (!inRegion(f)) continue;
        if (kind[f] == 2) ++across;
        if (kind[f] >= 1) ++keptCount;
    }
    if (across && !spec.cut) {
        error = std::string(spec.name) + ": " + std::to_string(across) + (across == 1 ? " face crosses" : " faces cross") +
                " the middle; cut a loop along it first (Loop Cut), or Symmetrize, which cuts it";
        return false;
    }
    if (keptCount == 0) {
        error = std::string(spec.name) + ": no face on the " + side + " side" + (whole ? "" : " of the selection");
        return false;
    }
    // K: the faces made whole (kept or cut, in the region). D: the faces
    // their mirror replaces.
    std::vector<char> inK(nf, 0), inD(nf, 0);
    for (size_t f = 0; f < nf; ++f) if (inRegion(f) && kind[f] >= 1) inK[f] = 1;
    const double tolerance = std::max(spec.snap, spec.pairing);
    std::vector<int32_t> twin;
    // A kept-side vertex the mirror must meet: one of K's that a face outside
    // K also uses (the selection's border); it meets its twin.
    std::vector<int32_t> meets(verts.size(), kNone);
    if (whole) {
        for (size_t f = 0; f < nf; ++f) if (kind[f] == -1) inD[f] = 1;
    } else {
        twin = Twins(mesh, axis, tolerance);
        std::vector<char> usedK(verts.size(), 0), usedOther(verts.size(), 0);
        for (size_t f = 0; f < nf; ++f)
            for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) (inK[f] ? usedK : usedOther)[static_cast<size_t>(v)] = 1;
        size_t lost = 0;
        for (size_t v = 0; v < verts.size(); ++v) {
            if (!usedK[v] || !usedOther[v] || sideOf[v] <= 0) continue;
            const int32_t t = twin[v];
            if (t == kNone || sideOf[static_cast<size_t>(t)] >= 0) ++lost;
            else meets[v] = t;
        }
        if (lost) {
            error = BorderWords(lost);
            return false;
        }
        // The mirror of K's border: edges D may not reach across. D: the
        // dropped faces those edges close in, reached from beside them.
        std::vector<char> wall(mesh.Edges().size(), 0);
        std::vector<int32_t> seeds;
        auto centroid = [&](int32_t f) {
            Vec3 c{0, 0, 0};
            const auto vs = mesh.FaceVertices(f);
            for (int32_t v : vs) c = c + PositionOf(mesh, v);
            return c * (1.0 / static_cast<double>(vs.size()));
        };
        auto mirrorOf = [&](int32_t v) { return sideOf[static_cast<size_t>(v)] == 0 ? v : meets[static_cast<size_t>(v)]; };
        for (int32_t e = 0; e < static_cast<int32_t>(mesh.Edges().size()); ++e) {
            const std::vector<int32_t> fs = mesh.EdgeFaces(e);
            int32_t kf = kNone;
            bool outside = false;
            for (int32_t f : fs) {
                if (inK[static_cast<size_t>(f)]) kf = f;
                else outside = true;
            }
            if (kf == kNone || !outside) continue;
            const Edge& ed = mesh.Edges()[static_cast<size_t>(e)];
            if (sideOf[static_cast<size_t>(ed.v[0])] == 0 && sideOf[static_cast<size_t>(ed.v[1])] == 0) continue;  // the centre line
            const int32_t a = mirrorOf(ed.v[0]), b = mirrorOf(ed.v[1]);
            const int32_t t = a != kNone && b != kNone ? mesh.FindEdge(a, b) : kNone;
            if (t == kNone) {
                error = std::string(spec.name) + ": the selection's border has no matching edges on the other side; select up to a loop both sides share";
                return false;
            }
            wall[static_cast<size_t>(t)] = 1;
            // The face beside the mirror edge nearest the mirror of K's face.
            Vec3 c = centroid(kf);
            c[axis] = -c[axis];
            int32_t best = kNone;
            double bestD = 0;
            for (int32_t f : mesh.EdgeFaces(t)) {
                if (kind[static_cast<size_t>(f)] != -1) continue;
                const double d = Length(centroid(f) - c);
                if (best == kNone || d < bestD) { best = f; bestD = d; }
            }
            if (best != kNone) seeds.push_back(best);
        }
        // Flood across dropped faces, never through a wall.
        std::vector<int32_t> stack = seeds;
        for (int32_t f : seeds) inD[static_cast<size_t>(f)] = 1;
        while (!stack.empty()) {
            const int32_t f = stack.back();
            stack.pop_back();
            for (int32_t l : mesh.FaceLoops(f)) {
                const int32_t e = mesh.Loops()[static_cast<size_t>(l)].e;
                if (wall[static_cast<size_t>(e)]) continue;
                for (int32_t g : mesh.EdgeFaces(e)) {
                    if (kind[static_cast<size_t>(g)] != -1 || inD[static_cast<size_t>(g)]) continue;
                    inD[static_cast<size_t>(g)] = 1;
                    stack.push_back(g);
                }
            }
        }
        // Faces on the far side the user selected go too.
        for (size_t f = 0; f < nf; ++f) if (spec.region[f] && kind[f] == -1) inD[f] = 1;
        size_t dropped = 0, reached = 0;
        for (size_t f = 0; f < nf; ++f) {
            dropped += kind[f] == -1;
            reached += inD[f];
        }
        bool restKept = false;
        for (size_t f = 0; f < nf && !restKept; ++f) restKept = !inK[f] && kind[f] >= 1;
        if (restKept && reached == dropped && dropped > 0 && !seeds.empty()) {
            // The walls did not close: the whole far side would go.
            bool anyWall = false;
            for (char w : wall) anyWall = anyWall || w;
            if (anyWall) {
                error = std::string(spec.name) + ": the selection's mirror does not close on the other side; select up to a loop both sides share";
                return false;
            }
        }
    }

    MeshRebuild rb(mesh);
    // A cut edge's point on the plane, one an edge.
    std::map<int32_t, int32_t> cutAt;
    auto keepOnPlane = [&](int32_t v) {
        const int32_t h = rb.Keep(v);
        if (sideOf[static_cast<size_t>(v)] == 0 && mayMove[static_cast<size_t>(v)] == 1) {
            Vec3 p = rb.Position(h);
            p[axis] = 0;
            rb.Move(h, p);
        }
        return h;
    };
    // Old vertex handle -> its mirror handle; a cut point is its own.
    std::map<int32_t, int32_t> mirrorHandle;
    std::vector<int32_t> copyOf(verts.size(), kNone);
    std::vector<MirrorRec> mirrors;
    std::vector<size_t> made;
    size_t cutFaces = 0, keptFaces = 0;
    auto dedup = [](std::vector<int32_t> hs) {
        std::vector<int32_t> o;
        for (int32_t h : hs) if (o.empty() || o.back() != h) o.push_back(h);
        while (o.size() > 1 && o.front() == o.back()) o.pop_back();
        return o;
    };
    // Kept faces first (they keep their ids), then the mirrors as made.
    std::vector<std::pair<int32_t, std::vector<int32_t>>> sources;   // old face, its handles in the result
    for (int32_t f = 0; f < static_cast<int32_t>(nf); ++f) {
        const size_t fi = static_cast<size_t>(f);
        if (inD[fi]) continue;
        if (inRegion(fi) && kind[fi] == -1) continue;
        const std::vector<int32_t> vs = mesh.FaceVertices(f);
        std::vector<int32_t> hs;
        if (inK[fi] && kind[fi] == 2) {
            // Cut along the plane: the kept side's corners and a point where
            // each edge crosses.
            ++cutFaces;
            const std::vector<int32_t> loops = mesh.FaceLoops(f);
            for (size_t k = 0; k < vs.size(); ++k) {
                const int32_t a = vs[k], b = vs[(k + 1) % vs.size()];
                const int8_t sa = sideOf[static_cast<size_t>(a)], sb = sideOf[static_cast<size_t>(b)];
                if (sa >= 0) hs.push_back(keepOnPlane(a));
                if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) {
                    const int32_t e = mesh.Loops()[static_cast<size_t>(loops[k])].e;
                    auto it = cutAt.find(e);
                    if (it == cutAt.end()) {
                        const Vec3 pa = PositionOf(mesh, a), pb = PositionOf(mesh, b);
                        const double t = pa[axis] / (pa[axis] - pb[axis]);
                        Vec3 p = pa + (pb - pa) * t;
                        p[axis] = 0;
                        const int32_t h = rb.Add(p, {{a, 1.0 - t}, {b, t}});
                        mirrorHandle[h] = h;
                        it = cutAt.emplace(e, h).first;
                    }
                    hs.push_back(it->second);
                }
            }
        } else {
            for (int32_t v : vs) hs.push_back(keepOnPlane(v));
        }
        hs = dedup(hs);
        if (hs.size() < 3) continue;
        rb.MakeFace(hs, f, f);
        if (inK[fi]) {
            ++keptFaces;
            if (kind[fi] != 0) sources.emplace_back(f, hs);
        }
    }
    // The mirrors, each over the twins of its source's corners, reversed.
    for (const auto& [f, hs] : sources) {
        std::vector<int32_t> ms;
        for (int32_t h : hs) {
            auto it = mirrorHandle.find(h);
            if (it != mirrorHandle.end()) {
                ms.push_back(it->second);
                continue;
            }
            // An old vertex: on the plane its own; on the border its twin,
            // put exactly at its mirror; else a copy.
            int32_t v = kNone;
            for (int32_t c : mesh.FaceVertices(f)) if (rb.Keep(c) == h) v = c;
            int32_t m = kNone;
            if (v == kNone || sideOf[static_cast<size_t>(v)] == 0) {
                m = h;
            } else {
                Vec3 p = rb.Position(h);
                p[axis] = -p[axis];
                if (meets[static_cast<size_t>(v)] != kNone) {
                    m = rb.Keep(meets[static_cast<size_t>(v)]);
                    rb.Move(m, p);
                } else {
                    m = rb.Add(p, {{v, 1.0}});
                }
            }
            mirrorHandle[h] = m;
            ms.push_back(m);
        }
        std::reverse(ms.begin(), ms.end());
        made.push_back(rb.MakeFace(ms, kNone, f));
        mirrors.push_back(MirrorRec{mesh.Faces()[static_cast<size_t>(f)].id});
    }
    for (size_t f : made) rb.SelectFace(f);
    const uint32_t firstNewFace = mesh.NextFaceId(), firstNewEdge = mesh.NextEdgeId(), firstNewVert = mesh.NextVertexId();
    // The joints by the one rule (MeshSides.h): by name, then by rest place.
    const Rig* rig = mesh.GetRig();
    const JointPairs pairs = rig ? PairJoints(*rig, axis) : JointPairs{};
    // Its label is its report: "Symmetrize +X (4 faces cut, 3 vertices snapped)".
    // A weight on an unpaired joint is copied as it is: said, never silent.
    std::string label = spec.label;
    std::vector<std::string> said;
    if (spec.cut && cutFaces) said.push_back(std::to_string(cutFaces) + (cutFaces == 1 ? " face cut" : " faces cut"));
    if (spec.cut && snapped) said.push_back(std::to_string(snapped) + (snapped == 1 ? " vertex snapped" : " vertices snapped"));
    if (pairs.unpaired && mesh.HasWeights())
        said.push_back(std::to_string(pairs.unpaired) + (pairs.unpaired == 1 ? " joint unpaired" : " joints unpaired"));
    for (size_t i = 0; i < said.size(); ++i) label += (i ? ", " : " (") + said[i] + (i + 1 == said.size() ? ")" : "");
    if (!rb.Finish(label, out, error)) {
        error = std::string(spec.name) + ": " + error;
        return false;
    }
    // What the rebuild cannot know: a mirror's corners take its source's
    // UVs (the picture mirrored with the shape), its edges the source's
    // hard edges and seams, its corners the mirrored joints, and its part
    // the mirrored part.
    MeshData& m = *out.replacement;
    const std::vector<uint16_t>& joints = pairs.twin;
    const std::map<uint16_t, uint16_t> parts = PartMirror(mesh);
    size_t next = 0;
    std::vector<char> remapped(m.Vertices().size(), 0);
    for (int32_t mf = 0; mf < static_cast<int32_t>(m.Faces().size()); ++mf) {
        if (m.Faces()[static_cast<size_t>(mf)].id < firstNewFace) continue;
        if (next >= mirrors.size()) break;
        const int32_t sf = m.IndexOfFace(mirrors[next++].sourceId);
        if (sf == kNone) continue;
        const std::vector<int32_t> sl = m.FaceLoops(sf), ml = m.FaceLoops(mf);
        const size_t n = sl.size();
        if (ml.size() != n) continue;
        for (size_t k = 0; k < n; ++k) {
            const Loop& src = m.Loops()[static_cast<size_t>(sl[n - 1 - k])];
            m.SetLoopUV(ml[k], src.uv[0], src.uv[1]);
            // Corner layers too (MeshData CornerLayer), a normal reflected across the plane.
            for (const CornerLayer& layer : m.CornerLayers()) {
                const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
                CornerLayer& into = m.EnsureCorners(layer.kind);
                const float* from = &into.values[static_cast<size_t>(sl[n - 1 - k]) * comps];
                float* to = &into.values[static_cast<size_t>(ml[k]) * comps];
                for (size_t c = 0; c < comps; ++c) to[c] = from[c];
                if (layer.kind == CornerKind::Normal) to[axis] = -to[axis];
            }
            // Mirror corner k to k+1 runs over source corners n-1-k to n-2-k:
            // the source edge of loop n-2-k.
            const int32_t me = m.Loops()[static_cast<size_t>(ml[k])].e;
            const int32_t se = m.Loops()[static_cast<size_t>(sl[(2 * n - 2 - k) % n])].e;
            Edge& e = m.MutableEdges()[static_cast<size_t>(me)];
            if (e.id >= firstNewEdge) {
                const Edge& s = m.Edges()[static_cast<size_t>(se)];
                e.flags = static_cast<uint8_t>((e.flags & ~kContentFlags) | (s.flags & (kSharp | kSeam)));
                e.crease = s.crease;
            }
            // A copy's joints mirrored by name.
            const int32_t v = m.Loops()[static_cast<size_t>(ml[k])].v;
            if (!joints.empty() && m.HasWeights() && m.Vertices()[static_cast<size_t>(v)].id >= firstNewVert &&
                m.Vertices()[static_cast<size_t>(v)].co[axis] * spec.sign < 0 && !remapped[static_cast<size_t>(v)]) {
                remapped[static_cast<size_t>(v)] = 1;
                const VertexWeights w = m.Weights()[static_cast<size_t>(v)];
                std::vector<std::pair<uint16_t, double>> pairs;
                for (int i = 0; i < 4; ++i)
                    if (w.weight[i] > 0) pairs.emplace_back(w.joint[i] < joints.size() ? joints[w.joint[i]] : w.joint[i], w.weight[i]);
                m.SetWeights(v, NormalisedWeights(std::move(pairs)));
            }
        }
        Face& face = m.MutableFaces()[static_cast<size_t>(mf)];
        if (auto it = parts.find(face.material); it != parts.end()) face.material = it->second;
    }
    if (!parts.empty()) m.ApplyPartVisibility();
    out.factsJson = "\"symmetrize\":{\"kept\":" + std::to_string(keptFaces) + ",\"mirrored\":" + std::to_string(made.size()) +
                    ",\"cut\":" + std::to_string(cutFaces) + ",\"snapped\":" + std::to_string(snapped) + "}";
    if (rig) out.factsJson += "," + JointPairsJson(pairs);
    return true;
}

bool ReadSide(const json::Value& op, const char* name, int& axis, double& sign, std::string& error) {
    axis = SymmetryAxisOf(op.StringOr("axis", "x"));
    if (axis < 0) {
        error = std::string(name) + ": axis is \"x\", \"y\" or \"z\"";
        return false;
    }
    const std::string side = op.StringOr("side", "+");
    if (side != "+" && side != "-") {
        error = std::string(name) + ": side is \"+\" or \"-\"";
        return false;
    }
    sign = side == "+" ? 1.0 : -1.0;
    return true;
}

} // namespace

namespace {

// The one rule (MeshParts.h): with a part hidden or locked, only the
// editable faces are made whole; the rest stay as they are. True when it
// narrowed the region.
bool EditableOnly(const MeshData& mesh, SymmetrizeSpec& spec) {
    const auto& faces = mesh.Faces();
    if (std::none_of(faces.begin(), faces.end(), [](const Face& f) { return (f.flags & kUntouchable) != 0; })) return false;
    if (spec.region.empty()) spec.region.assign(faces.size(), 1);
    for (size_t f = 0; f < faces.size(); ++f) if (faces[f].flags & kUntouchable) spec.region[f] = 0;
    return true;
}

// The whole mesh's run with a part hidden or locked: refused where a shown
// part meets one of them off its twin (the mirror could not meet it).
bool FitsShown(const MeshData& mesh, const SymmetrizeSpec& spec, std::string& error) {
    const std::vector<int32_t> lost = BorderMisses(mesh, spec, Twins(mesh, spec.axis, std::max(spec.snap, spec.pairing)));
    if (lost.empty()) return true;
    error = std::string(spec.name == std::string("mirror") ? "Mirror: " : "Symmetrize: ") + std::to_string(lost.size()) +
            (lost.size() == 1 ? " point where a shown part meets a hidden or locked one has" : " points where shown parts meet hidden or locked ones have") +
            " no twin on the other side. Show and unlock those parts, or select less";
    return false;
}

} // namespace

bool RunMirror(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    SymmetrizeSpec spec;
    if (!ReadSide(op, "mirror", spec.axis, spec.sign, error)) return false;
    spec.snap = std::clamp(op.NumberOr("weld", kTwinTolerance), 0.0, 1.0);
    spec.pairing = PairTolerance(mesh);
    const bool shown = EditableOnly(mesh, spec);
    if (shown && !FitsShown(mesh, spec, error)) return false;
    spec.label = std::string("Mirror ") + kAxisWord[spec.axis] + (shown ? " (shown parts)" : "");
    return Symmetrize(mesh, spec, out, error);
}

namespace {

bool ReadSymmetrize(const json::Value& op, const MeshData& mesh, SymmetrizeSpec& spec, bool& named, std::string& error) {
    spec.name = "symmetrize";
    spec.cut = true;
    if (!ReadSide(op, "symmetrize", spec.axis, spec.sign, error)) return false;
    const json::Value* snap = op.Find("snap");
    if (snap && (!snap->IsNumber() || !(snap->AsNumber() >= 0 && snap->AsNumber() <= 1))) {
        error = "symmetrize: snap is metres from 0 to 1";
        return false;
    }
    if (!OpTolerance(op, "symmetrize", mesh, spec.pairing, error)) return false;
    spec.snap = snap ? snap->AsNumber() : std::max(kSymmetrizeSnap, spec.pairing);
    std::vector<uint32_t> ids;
    named = false;
    if (!OpIds(op, "faces", ids, named)) {
        error = "symmetrize: faces is an array of ids";
        return false;
    }
    if (named) {
        spec.region.assign(mesh.Faces().size(), 0);
        for (uint32_t id : ids) {
            const int32_t f = mesh.IndexOfFace(id);
            if (f == kNone) {
                error = "symmetrize: no face " + std::to_string(id);
                return false;
            }
            // A hidden face is no part of a selection.
            if (!(mesh.Faces()[static_cast<size_t>(f)].flags & kHidden)) spec.region[static_cast<size_t>(f)] = 1;
        }
        EditableOnly(mesh, spec);
    }
    return true;
}

} // namespace

std::vector<int32_t> SymmetrizeMisses(const json::Value& op, const MeshData& mesh) {
    SymmetrizeSpec spec;
    bool named = false;
    std::string error;
    std::vector<int32_t> lost;
    if (ReadSymmetrize(op, mesh, spec, named, error) && named) GrowToFit(mesh, spec, lost);
    return lost;
}

bool RunSymmetrize(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    SymmetrizeSpec spec;
    bool named = false;
    if (!ReadSymmetrize(op, mesh, spec, named, error)) return false;
    size_t grown = 0;
    bool shown = false;
    if (named) {
        std::vector<int32_t> lost;
        grown = GrowToFit(mesh, spec, lost);
        if (!lost.empty()) {
            error = BorderWords(lost.size());
            return false;
        }
    } else if ((shown = EditableOnly(mesh, spec)) && !FitsShown(mesh, spec, error)) {
        return false;
    }
    spec.label = std::string("Symmetrize ") + (spec.sign > 0 ? "+" : "-") + kAxisWord[spec.axis] +
                 (shown ? " (shown parts)" : !named ? "" : grown == 0 ? " (selection)" : " (selection, grown by " + std::to_string(grown) + (grown == 1 ? " face)" : " faces)"));
    return Symmetrize(mesh, spec, out, error);
}

Unpaired FindUnpaired(const MeshData& mesh, int axis, double tolerance) {
    Unpaired found;
    found.tolerance = tolerance < 0 ? PairTolerance(mesh) : tolerance;
    const auto& verts = mesh.Vertices();
    const std::vector<int32_t> twin = Twins(mesh, axis, found.tolerance, true);
    const std::vector<int32_t> place = Places(mesh, true);
    std::set<int32_t> places, nearPlaces;
    for (int32_t i = 0; i < static_cast<int32_t>(verts.size()); ++i) {
        if (verts[static_cast<size_t>(i)].flags & kUntouchable) continue;
        const int32_t t = twin[static_cast<size_t>(i)];
        if (t == kNone) {
            found.verts.push_back(i);
            places.insert(place[static_cast<size_t>(i)]);
        } else if (TwinGap(verts, axis, i, t) > kExactTwin) {
            found.offTwin.push_back(i);
            nearPlaces.insert(place[static_cast<size_t>(i)]);
        }
    }
    found.places = places.size();
    found.nearPlaces = nearPlaces.size();
    // Faces by their corners' places: the mirror of a face is over its
    // corners' twins' places, whichever copy the twin is.
    const auto& faces = mesh.Faces();
    std::set<std::vector<int32_t>> shownFaces;
    std::vector<int32_t> key;
    auto keyOf = [&](int32_t f, bool mirrored) {
        key.clear();
        for (int32_t v : mesh.FaceVertices(f)) {
            const int32_t c = mirrored ? twin[static_cast<size_t>(v)] : v;
            if (c == kNone) return false;
            key.push_back(place[static_cast<size_t>(c)]);
        }
        std::sort(key.begin(), key.end());
        key.erase(std::unique(key.begin(), key.end()), key.end());
        return true;
    };
    for (int32_t f = 0; f < static_cast<int32_t>(faces.size()); ++f)
        if (!(faces[static_cast<size_t>(f)].flags & kUntouchable) && keyOf(f, false)) shownFaces.insert(key);
    for (int32_t f = 0; f < static_cast<int32_t>(faces.size()); ++f) {
        if (faces[static_cast<size_t>(f)].flags & kUntouchable) continue;
        if (!keyOf(f, true) || !shownFaces.count(key)) found.faces.push_back(f);
    }
    return found;
}

std::string UnpairedWords(const Unpaired& found, bool faces, int axis) {
    const double mm = found.tolerance * 1000;
    char within[32];
    std::snprintf(within, sizeof within, mm >= 0.1 ? "%.1f mm" : "%.2f mm", mm);
    const size_t n = faces ? found.faces.size() : found.places;
    const char* kind = faces ? (n == 1 ? " face" : " faces") : (n == 1 ? " vertex" : " vertices");
    const char* across = kAxisWord[axis >= 0 && axis <= 2 ? axis : 0];
    if (n == 0 && found.nearPlaces == 0) return std::string("Both sides match exactly across ") + across;
    std::string text = n == 0 ? std::string("Every ") + (faces ? "face" : "vertex") + " has a mirror twin within " + within
                              : std::to_string(n) + kind + " with no mirror twin across " + across + " within " + within;
    if (!faces && found.verts.size() > found.places) text += " (" + std::to_string(found.verts.size()) + " with copies)";
    if (found.nearPlaces > 0)
        text += ". " + std::to_string(found.nearPlaces) + (n == 0 ? (found.nearPlaces == 1 ? " is" : " are") : (found.nearPlaces == 1 ? " more is" : " more are")) +
                " off by a hair: Snap to Symmetry";
    return text;
}

bool RunSnapSymmetry(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    const int axis = SymmetryAxisOf(op.StringOr("axis", "x"));
    if (axis < 0) {
        error = "snapSymmetry: axis is \"x\", \"y\" or \"z\"";
        return false;
    }
    double tolerance = 0;
    if (!OpTolerance(op, "snapSymmetry", mesh, tolerance, error)) return false;
    // The one rule (MeshParts.h): the shown, unlocked parts' places; a
    // hidden or locked vertex never moves.
    const PlaceMatch m = MatchPlaces(mesh, axis, tolerance, true);
    auto& verts = mesh.MutableVertices();
    std::vector<int32_t> indices;
    std::vector<float> oldCo, newCo;
    size_t moved = 0;
    double largest = 0;
    for (size_t i = 0; i < verts.size(); ++i) {
        const size_t p = static_cast<size_t>(m.place[i]);
        const int32_t t = m.twin[p];
        if (!m.active[p] || t == kNone || (verts[i].flags & kUntouchable)) continue;
        // Halfway to the twin place's mirror: both land on each other's mirror.
        const size_t q = static_cast<size_t>(t);
        float to[3];
        for (int k = 0; k < 3; ++k) {
            const double theirs = m.at[q * 3 + static_cast<size_t>(k)] * (k == axis ? -1.0 : 1.0);
            to[k] = static_cast<float>((m.at[p * 3 + static_cast<size_t>(k)] + theirs) * 0.5);
        }
        if (q == p) to[axis] = 0;
        float* co = verts[i].co;
        if (to[0] == co[0] && to[1] == co[1] && to[2] == co[2]) continue;
        const double d = std::sqrt((to[0] - co[0]) * (to[0] - co[0]) + (to[1] - co[1]) * (to[1] - co[1]) + (to[2] - co[2]) * (to[2] - co[2]));
        if (d > kExactTwin) ++moved;
        largest = std::max(largest, d);
        indices.push_back(static_cast<int32_t>(i));
        oldCo.insert(oldCo.end(), {co[0], co[1], co[2]});
        for (int k = 0; k < 3; ++k) co[k] = to[k];
        newCo.insert(newCo.end(), {co[0], co[1], co[2]});
    }
    const double mm = tolerance * 1000;
    char within[32];
    std::snprintf(within, sizeof within, mm >= 0.1 ? "%.1f mm" : "%.2f mm", mm);
    if (indices.empty()) {
        error = std::string("Nothing to snap: every twin within ") + within + " is exact already";
        return false;
    }
    InverseRecord& inv = out.inverse;
    inv.kind = InverseRecord::Kind::Moved;
    inv.indices = std::move(indices);
    inv.oldCo = std::move(oldCo);
    inv.newCo = std::move(newCo);
    inv.oldOrigin = mesh.Origin();
    mesh.SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    inv.newOrigin = mesh.Origin();
    out.edit = true;
    out.geometry = true;
    // Moved: by more than kExactTwin; the float noise under it is evened out too.
    char most[32];
    std::snprintf(most, sizeof most, largest * 1000 >= 0.01 ? "%.2f mm" : "%.4f mm", largest * 1000);
    out.label = moved == 0 ? std::string("Snap to Symmetry (float noise evened out, within ") + within + ")"
                           : std::string("Snap to Symmetry (") + std::to_string(moved) + (moved == 1 ? " vertex" : " vertices") +
                                 " moved, the largest " + most + ", within " + within + ")";
    char largestJson[32];
    std::snprintf(largestJson, sizeof largestJson, "%.6g", largest);
    out.factsJson = "\"snapped\":" + std::to_string(moved) + ",\"largest\":" + largestJson;
    return true;
}

std::vector<int32_t> VertexPlaces(const MeshData& mesh, bool shownOnly) {
    return Places(mesh, shownOnly);
}

} // namespace magerie::mesh
