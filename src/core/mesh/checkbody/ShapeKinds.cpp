// Check Body's shape kinds: place, symmetry, topology, budgets, parts, UVs.
// Each reads the rule's numbers and writes one row (Kinds.h).

#include "mesh/checkbody/Kinds.h"
#include "mesh/MeshSymmetry.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <set>
#include <unordered_map>

namespace magerie::mesh::checkbody {
namespace {

uint64_t Triangles(const MeshData& mesh, int32_t f) {
    const uint32_t n = mesh.Faces()[static_cast<size_t>(f)].corners;
    return n >= 3 ? n - 2 : 0;
}

// The vertices the counted faces use.
std::vector<bool> UsedBy(const MeshData& mesh, const std::vector<bool>& faces) {
    std::vector<bool> used(mesh.Vertices().size(), false);
    for (size_t f = 0; f < faces.size(); ++f) {
        if (!faces[f]) continue;
        for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) used[static_cast<size_t>(v)] = true;
    }
    return used;
}

double Co(const MeshData& mesh, size_t v, int axis) { return mesh.Vertices()[v].co[axis]; }

// Points by a grid of `cell`: for "is another point within d" over a mesh.
class PointGrid {
public:
    explicit PointGrid(double cell) : _cell(std::max(cell, 1e-9)) {}
    void Add(int32_t index, const float* co) { _cells[Key(Cell(co[0]), Cell(co[1]), Cell(co[2]))].push_back(index); }
    template <typename Fn> void Near(const float* co, Fn&& fn) const {
        const int64_t x = Cell(co[0]), y = Cell(co[1]), z = Cell(co[2]);
        for (int64_t i = -1; i <= 1; ++i)
            for (int64_t j = -1; j <= 1; ++j)
                for (int64_t k = -1; k <= 1; ++k) {
                    const auto it = _cells.find(Key(x + i, y + j, z + k));
                    if (it == _cells.end()) continue;
                    for (int32_t p : it->second) fn(p);
                }
    }

private:
    int64_t Cell(double v) const { return static_cast<int64_t>(std::floor(v / _cell)); }
    static uint64_t Key(int64_t x, int64_t y, int64_t z) {
        return (static_cast<uint64_t>(x & 0x1FFFFF) << 42) | (static_cast<uint64_t>(y & 0x1FFFFF) << 21) | static_cast<uint64_t>(z & 0x1FFFFF);
    }
    double _cell;
    std::unordered_map<uint64_t, std::vector<int32_t>> _cells;
};

double Dist(const float* a, const float* b) {
    const double dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return std::sqrt(dx * dx + dy * dy + dz * dz);
}

// The parts that have faces, by number.
std::set<uint16_t> PartsInUse(const MeshData& mesh) {
    std::set<uint16_t> used;
    for (const Face& f : mesh.Faces()) used.insert(f.material);
    return used;
}

std::string PartLabel(const Context& c, uint16_t part) {
    const std::string& n = part < c.partName.size() ? c.partName[part] : std::string();
    return n.empty() ? "(unnamed " + std::to_string(part) + ")" : n;
}

bool PartHidden(const Context& c, uint16_t part) { return part < c.partHidden.size() && c.partHidden[part]; }

void Height(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> used = UsedBy(c.mesh, CountedFaces(c, rule));
    double lo = 1e300, hi = -1e300;
    for (size_t v = 0; v < used.size(); ++v)
        if (used[v]) {
            lo = std::min(lo, Co(c.mesh, v, 1));
            hi = std::max(hi, Co(c.mesh, v, 1));
        }
    if (hi < lo) return row.NotChecked("no shown faces to measure");
    double target = 0;
    if (!Number(c, rule, "target", target)) return row.NotChecked(c.body.empty() && rule.FindObject("target") ? "the target is per body: run it with a body" : "the rule has no target");
    const double tol = NumberOr(c, rule, "tol", 0);
    const double h = hi - lo;
    row.Measured(h, "m");
    row.line = Num(target - tol) + " to " + Num(target + tol) + " m";
    row.status = std::fabs(h - target) <= tol + 1e-9 ? Status::Pass : Status::Fail;
    row.count = row.status == Status::Fail ? 1 : 0;
}

void Grounded(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> used = UsedBy(c.mesh, CountedFaces(c, rule));
    double lo = 1e300;
    for (size_t v = 0; v < used.size(); ++v)
        if (used[v]) lo = std::min(lo, Co(c.mesh, v, 1));
    if (lo > 1e299) return row.NotChecked("no shown faces to measure");
    const double tol = NumberOr(c, rule, "tol", 0), centre = NumberOr(c, rule, "centreTol", 0), band = NumberOr(c, rule, "band", 0.01);
    // The soles: the points within the band of the lowest, their extent's middle.
    double x0 = 1e300, x1 = -1e300, z0 = 1e300, z1 = -1e300;
    for (size_t v = 0; v < used.size(); ++v) {
        if (!used[v] || Co(c.mesh, v, 1) > lo + band) continue;
        x0 = std::min(x0, Co(c.mesh, v, 0));
        x1 = std::max(x1, Co(c.mesh, v, 0));
        z0 = std::min(z0, Co(c.mesh, v, 2));
        z1 = std::max(z1, Co(c.mesh, v, 2));
    }
    const double mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    row.Measured(lo, "m");
    row.line = "lowest y within " + Num(tol) + " m of 0, the soles' middle within " + Num(centre) + " m of x = 0, z = 0";
    row.count = (std::fabs(lo) > tol + 1e-12) + (std::fabs(mx) > centre + 1e-12) + (std::fabs(mz) > centre + 1e-12);
    row.status = row.count == 0 ? Status::Pass : Status::Fail;
    row.note = "soles' middle at x " + Num(mx) + ", z " + Num(mz) + " m";
}

// Vertices whose every face is in a skipped part.
std::vector<bool> SkippedVerts(const Context& c, const std::vector<std::string>& skip) {
    std::vector<bool> kept(c.mesh.Vertices().size(), false);
    for (size_t f = 0; f < c.mesh.Faces().size(); ++f) {
        if (MatchesAny(skip, c.PartOf(static_cast<int32_t>(f)))) continue;
        for (int32_t v : c.mesh.FaceVertices(static_cast<int32_t>(f))) kept[static_cast<size_t>(v)] = true;
    }
    std::vector<bool> skipped(kept.size());
    for (size_t v = 0; v < kept.size(); ++v) skipped[v] = !kept[v];
    return skipped;
}

void Twinless(const Context& c, const json::Value& rule, Row& row, bool faces) {
    const int axis = AxisOf(rule);
    if (axis < 0) return row.NotChecked("axis is x, y or z");
    const double within = NumberOr(c, rule, "within", -1);
    const Unpaired found = FindUnpaired(c.mesh, axis, within > 0 ? within : -1);
    const std::vector<std::string> skip = Strings(rule.Find("skipParts"));
    if (faces) {
        row.kind = Offenders::Faces;
        for (int32_t f : found.faces)
            if (!MatchesAny(skip, c.PartOf(f))) row.elements.push_back(f);
    } else {
        row.kind = Offenders::Verts;
        const std::vector<bool> skipped = SkippedVerts(c, skip);
        for (int32_t v : found.verts)
            if (!skipped[static_cast<size_t>(v)]) row.elements.push_back(v);
    }
    AtMost(row, rule, row.elements.size());
    row.note = "paired within " + Num(found.tolerance) + " m, shown parts only";
}

void Twins(const Context& c, const json::Value& rule, Row& row) { Twinless(c, rule, row, false); }
void FaceTwins(const Context& c, const json::Value& rule, Row& row) { Twinless(c, rule, row, true); }

void CentreLine(const Context& c, const json::Value& rule, Row& row) {
    // MeshCheck's offPlane: a point that is its own twin (none across the
    // plane) yet is off it. A narrow pair beside the plane is two twins, not
    // a fault. `exact` raises the bar above float noise.
    const int axis = AxisOf(rule);
    if (axis < 0) return row.NotChecked("axis is x, y or z");
    const MeshHealth& h = c.Health(axis, rule.BoolOr("hidden", false));
    const double exact = NumberOr(c, rule, "exact", 0);
    const std::vector<bool> counted = UsedBy(c.mesh, CountedFaces(c, rule));
    row.kind = Offenders::Verts;
    double largest = 0;
    for (int32_t v : h.offPlane) {
        const double d = std::fabs(Co(c.mesh, static_cast<size_t>(v), axis));
        if (!counted[static_cast<size_t>(v)] || d <= exact) continue;
        row.elements.push_back(v);
        largest = std::max(largest, d);
    }
    AtMost(row, rule, row.elements.size());
    if (!row.elements.empty()) row.note = "the farthest " + Num(largest) + " m off the plane";
}

void OneSidedParts(const Context& c, const json::Value& rule, Row& row) {
    const int axis = AxisOf(rule);
    if (axis < 0) return row.NotChecked("axis is x, y or z");
    const std::string suffix = rule.StringOr("suffix", "");
    const Unpaired found = FindUnpaired(c.mesh, axis, NumberOr(c, rule, "within", -1));
    std::set<uint16_t> parts;
    for (int32_t v : found.verts)
        for (int32_t e : c.mesh.VertexEdges(v))
            for (int32_t f : c.mesh.EdgeFaces(e)) parts.insert(c.mesh.Faces()[static_cast<size_t>(f)].material);
    row.kind = Offenders::Parts;
    for (uint16_t p : parts) {
        const std::string name = PartLabel(c, p);
        const bool marked = !suffix.empty() && name.size() >= suffix.size() && name.compare(name.size() - suffix.size(), suffix.size(), suffix) == 0;
        if (!marked) row.names.push_back(name);
    }
    AtMost(row, rule, row.names.size());
    row.note = "shown parts only";
}

void Ngons(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> counted = CountedFaces(c, rule);
    row.kind = Offenders::Faces;
    for (size_t f = 0; f < counted.size(); ++f)
        if (counted[f] && c.mesh.Faces()[f].corners >= 5) row.elements.push_back(static_cast<int32_t>(f));
    AtMost(row, rule, row.elements.size());
}

void TriangleShare(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> counted = CountedFaces(c, rule);
    size_t all = 0;
    row.kind = Offenders::Faces;
    for (size_t f = 0; f < counted.size(); ++f) {
        if (!counted[f]) continue;
        ++all;
        if (c.mesh.Faces()[f].corners == 3) row.elements.push_back(static_cast<int32_t>(f));
    }
    if (all == 0) return row.NotChecked("no shown faces to measure");
    const double share = static_cast<double>(row.elements.size()) / static_cast<double>(all), max = NumberOr(c, rule, "max", 0);
    row.Measured(share);
    row.count = row.elements.size();
    row.line = "at most " + Num(max) + " of the faces";
    row.status = share <= max + 1e-12 ? Status::Pass : Status::Fail;
}

// Border edges; a border whose ends both sit on another part's border
// within `weld` is a seam, and passes.
void OpenEdges(const Context& c, const json::Value& rule, Row& row) {
    // MeshCheck's welded view: points at one place joined across parts, as a
    // renderer sees one surface, so a part's border on another's is a seam.
    // An edge whose faces are all in parts the rule leaves out is not counted.
    const MeshHealth& h = c.Health(-1, rule.BoolOr("hidden", false));
    const std::vector<bool> counted = CountedFaces(c, rule);
    row.kind = Offenders::Edges;
    for (int32_t e : h.weldedOpen) {
        if (e < 0) continue;
        bool in = false;
        for (int32_t f : c.mesh.EdgeFaces(e)) in = in || counted[static_cast<size_t>(f)];
        if (in) row.elements.push_back(e);
    }
    AtMost(row, rule, row.elements.size());
    row.note = "welded where points share a place";
    if (rule.Find("weld")) row.note += "; a weld distance is not read yet";
}

void NonManifold(const Context& c, const json::Value& rule, Row& row) {
    // Welded across parts, so three faces at one edge across a seam count.
    const MeshHealth& h = c.Health(-1, rule.BoolOr("hidden", false));
    row.kind = Offenders::Edges;
    for (int32_t e : h.weldedNonManifold)
        if (e >= 0) row.elements.push_back(e);
    AtMost(row, rule, h.weldedNonManifold.size());
    row.note = "welded across parts";
}

void DoubledFaces(const Context& c, const json::Value& rule, Row& row) {
    std::map<std::vector<int32_t>, int32_t> seen;
    row.kind = Offenders::Faces;
    for (size_t f = 0; f < c.mesh.Faces().size(); ++f) {
        std::vector<int32_t> key = c.mesh.FaceVertices(static_cast<int32_t>(f));
        std::sort(key.begin(), key.end());
        if (!seen.emplace(std::move(key), static_cast<int32_t>(f)).second) row.elements.push_back(static_cast<int32_t>(f));
    }
    AtMost(row, rule, row.elements.size());
}

void TinyFaces(const Context& c, const json::Value& rule, Row& row) {
    const double min = NumberOr(c, rule, "minArea", 0);
    row.kind = Offenders::Faces;
    for (size_t f = 0; f < c.mesh.Faces().size(); ++f) {
        double nrm[3];
        c.mesh.FaceNormal(static_cast<int32_t>(f), nrm);
        if (std::sqrt(nrm[0] * nrm[0] + nrm[1] * nrm[1] + nrm[2] * nrm[2]) / 2 < min) row.elements.push_back(static_cast<int32_t>(f));
    }
    AtMost(row, rule, row.elements.size());
    row.note = "under " + Num(min) + " square metres";
}

// Two points of one part within `within` that are not one point.
void NearPoints(const Context& c, const json::Value& rule, Row& row) {
    const double within = NumberOr(c, rule, "within", 0);
    if (within <= 0) return row.NotChecked("the rule has no within");
    std::vector<int32_t> part(c.mesh.Vertices().size(), -1);
    for (size_t f = 0; f < c.mesh.Faces().size(); ++f)
        for (int32_t v : c.mesh.FaceVertices(static_cast<int32_t>(f))) part[static_cast<size_t>(v)] = c.mesh.Faces()[f].material;
    PointGrid grid(within * 2);
    for (size_t v = 0; v < part.size(); ++v)
        if (part[v] >= 0) grid.Add(static_cast<int32_t>(v), c.mesh.Vertices()[v].co);
    std::set<int32_t> hit;
    size_t pairs = 0;
    for (size_t v = 0; v < part.size(); ++v) {
        if (part[v] < 0) continue;
        const float* co = c.mesh.Vertices()[v].co;
        grid.Near(co, [&](int32_t p) {
            if (p <= static_cast<int32_t>(v) || part[static_cast<size_t>(p)] != part[v]) return;
            if (Dist(co, c.mesh.Vertices()[static_cast<size_t>(p)].co) > within) return;
            ++pairs;
            hit.insert(static_cast<int32_t>(v));
            hit.insert(p);
        });
    }
    row.kind = Offenders::Verts;
    row.elements.assign(hit.begin(), hit.end());
    AtMost(row, rule, pairs);
    row.note = "pairs within one part; points of two parts at one place are a seam";
}

void StrayPoints(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> used = UsedBy(c.mesh, std::vector<bool>(c.mesh.Faces().size(), true));
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < used.size(); ++v)
        if (!used[v]) row.elements.push_back(static_cast<int32_t>(v));
    AtMost(row, rule, row.elements.size());
}

// Two faces over one edge that run it the same way: wound against each other.
void Flipped(const Context& c, const json::Value& rule, Row& row) {
    // Neighbours wound against each other, welded across parts.
    const MeshHealth& h = c.Health(-1, rule.BoolOr("hidden", false));
    row.kind = Offenders::Edges;
    for (int32_t e : h.weldedFlipped)
        if (e >= 0) row.elements.push_back(e);
    AtMost(row, rule, h.weldedFlipped.size());
    row.note = "welded across parts, counted by edge";
}

void TriangleBudget(const Context& c, const json::Value& rule, Row& row) {
    const std::vector<bool> counted = CountedFaces(c, rule);
    uint64_t tris = 0;
    for (size_t f = 0; f < counted.size(); ++f)
        if (counted[f]) tris += Triangles(c.mesh, static_cast<int32_t>(f));
    double max = 0;
    if (!Number(c, rule, "max", max)) return row.NotChecked("the rule has no max");
    row.Measured(static_cast<double>(tris));
    row.line = "at most " + Num(max);
    row.status = static_cast<double>(tris) <= max ? Status::Pass : Status::Fail;
    row.count = row.status == Status::Fail ? 1 : 0;
}

// Each part matching `parts`, hidden ones too: its triangles against max.
void PartTriangles(const Context& c, const json::Value& rule, Row& row) {
    double max = 0;
    if (!Number(c, rule, "max", max)) return row.NotChecked("the rule has no max");
    const std::vector<std::string> only = Strings(rule.Find("parts"));
    std::map<uint16_t, uint64_t> tris;
    for (size_t f = 0; f < c.mesh.Faces().size(); ++f) {
        const uint16_t p = c.mesh.Faces()[f].material;
        if (only.empty() || MatchesAny(only, c.PartOf(static_cast<int32_t>(f)))) tris[p] += Triangles(c.mesh, static_cast<int32_t>(f));
    }
    if (tris.empty()) return row.NotChecked("no part matches");
    uint64_t largest = 0;
    row.kind = Offenders::Parts;
    for (const auto& [p, n] : tris) {
        largest = std::max(largest, n);
        if (static_cast<double>(n) > max) row.names.push_back(PartLabel(c, p));
    }
    row.Measured(static_cast<double>(largest));
    row.count = row.names.size();
    row.line = "at most " + Num(max) + " a part (" + std::to_string(tris.size()) + " parts)";
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

enum class PartTest { Present, Hidden, Shown, Absent, Only };

void Parts(const Context& c, const json::Value& rule, Row& row, PartTest test) {
    const std::vector<std::string> patterns = Strings(rule.Find("parts"));
    if (patterns.empty()) return row.NotChecked("the rule lists no parts");
    const std::set<uint16_t> used = PartsInUse(c.mesh);
    row.kind = Offenders::Parts;
    if (test == PartTest::Only) {
        for (uint16_t p : used)
            if (!MatchesAny(patterns, p < c.partName.size() ? c.partName[p] : std::string())) row.names.push_back(PartLabel(c, p));
        return AtMost(row, rule, row.names.size());
    }
    for (const std::string& pattern : patterns) {
        bool any = false;
        for (uint16_t p : used) {
            const std::string name = p < c.partName.size() ? c.partName[p] : std::string();
            if (!Matches(pattern, name)) continue;
            any = true;
            if ((test == PartTest::Hidden && !PartHidden(c, p)) || (test == PartTest::Shown && PartHidden(c, p)) || test == PartTest::Absent)
                row.names.push_back(PartLabel(c, p));
        }
        // A missing part fails present and shown; hidden and absent are
        // about the parts that are there.
        if (!any && (test == PartTest::Present || test == PartTest::Shown)) row.names.push_back(pattern + " (missing)");
    }
    row.count = row.names.size();
    row.line = test == PartTest::Present ? "every one present" : test == PartTest::Hidden ? "every one hidden" : test == PartTest::Shown ? "every one shown" : "none present";
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

void PartsPresent(const Context& c, const json::Value& r, Row& row) { Parts(c, r, row, PartTest::Present); }
void PartsHidden(const Context& c, const json::Value& r, Row& row) { Parts(c, r, row, PartTest::Hidden); }
void PartsShown(const Context& c, const json::Value& r, Row& row) { Parts(c, r, row, PartTest::Shown); }
void PartsAbsent(const Context& c, const json::Value& r, Row& row) { Parts(c, r, row, PartTest::Absent); }
void OnlyParts(const Context& c, const json::Value& r, Row& row) { Parts(c, r, row, PartTest::Only); }

void UvRange(const Context& c, const json::Value& rule, Row& row) {
    if (!c.mesh.HasUVs()) return row.NotChecked("the mesh has no UVs");
    constexpr float kSlack = 1e-6f;
    std::set<int32_t> faces;
    for (const Loop& l : c.mesh.Loops()) {
        if (l.f < 0) continue;
        if (l.uv[0] < -kSlack || l.uv[0] > 1 + kSlack || l.uv[1] < -kSlack || l.uv[1] > 1 + kSlack) faces.insert(l.f);
    }
    row.kind = Offenders::Faces;
    row.elements.assign(faces.begin(), faces.end());
    AtMost(row, rule, row.elements.size());
}

struct Named { const char* name; KindFn fn; };
constexpr Named kKinds[] = {
    {"height", Height}, {"grounded", Grounded}, {"twins", Twins}, {"faceTwins", FaceTwins}, {"centreLine", CentreLine},
    {"oneSidedParts", OneSidedParts}, {"ngons", Ngons}, {"triangleShare", TriangleShare}, {"openEdges", OpenEdges},
    {"nonManifold", NonManifold}, {"doubledFaces", DoubledFaces}, {"tinyFaces", TinyFaces}, {"nearPoints", NearPoints},
    {"strayPoints", StrayPoints}, {"flipped", Flipped}, {"triangles", TriangleBudget}, {"partTriangles", PartTriangles},
    {"partsPresent", PartsPresent}, {"partsHidden", PartsHidden}, {"partsShown", PartsShown}, {"partsAbsent", PartsAbsent},
    {"onlyParts", OnlyParts}, {"uvRange", UvRange},
};

} // namespace

KindFn ShapeKind(const std::string& kind) {
    for (const Named& k : kKinds)
        if (kind == k.name) return k.fn;
    return nullptr;
}

} // namespace magerie::mesh::checkbody
