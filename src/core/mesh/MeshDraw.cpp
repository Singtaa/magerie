#include "mesh/MeshDraw.h"

#include "json/Json.h"
#include "mesh/MeshPrimitives.h"
#include "mesh/MeshSlots.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <climits>
#include <cstdint>
#include <memory>
#include <unordered_map>
#include <utility>

namespace magerie::mesh {

namespace {

void Normalize(double v[3]) {
    const double len = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (len > 1e-20) {
        v[0] /= len;
        v[1] /= len;
        v[2] /= len;
    }
}

// Seam twins: parts that meet keep a vertex each at the seam (a game's
// parts own their vertices, so a glove swaps for a forearm), and each
// twin's sum sees only its own part's faces: lit, the seam is a hard line.
// A vertex on a part's open border joins the other parts' vertices at its
// place (on their border, or inside, where an ear's open base sits on the
// head): their sums add up, every twin shading as one surface. Not across
// a turn of 90 degrees or more (a crease a sum that far apart means; a seam
// rebuilt part by part splits up to about 72), not two vertices of one part
// (a split the part made on purpose, an ankle's hard edge), and not where
// a border edge is marked sharp. Hidden faces count in the sums, so
// swapping a glove for a forearm does not move the seam.
constexpr double kSeamTolerance = 1e-5;

} // namespace

// The pairs that may join, found once a mesh and kept with it (MeshData
// drops them on an edit; a pose keeps them, moving twins together). A draw
// tests only these, so its cost is the seam's, not the mesh's.
struct SeamTwins {
    size_t verts = 0, edges = 0, faces = 0, loops = 0;   // the mesh they were found on
    std::vector<int32_t> members;                        // every vertex in a pair
    std::vector<std::pair<uint32_t, uint32_t>> pairs;    // into members
};

namespace {

std::shared_ptr<const SeamTwins> FindSeamTwins(const MeshData& m) {
    const auto& verts = m.Vertices();
    const auto& loops = m.Loops();
    const auto& faces = m.Faces();
    const auto& edges = m.Edges();
    auto twins = std::make_shared<SeamTwins>();
    twins->verts = verts.size();
    twins->edges = edges.size();
    twins->faces = faces.size();
    twins->loops = loops.size();
    // A hard edge's ends keep their corners' own normals (BuildSurface).
    std::vector<uint8_t> split(verts.size(), 0);
    for (const Edge& e : edges)
        if (e.flags & kSharp) split[static_cast<size_t>(e.v[0])] = split[static_cast<size_t>(e.v[1])] = 1;
    // Each vertex's part (-1 none); `border`: 1 on its part's open border,
    // 2 where a sharp border edge keeps it hard.
    std::vector<int32_t> partOf(verts.size(), -1);
    std::vector<uint8_t> border(verts.size(), 0);
    bool anyBorder = false;
    for (int32_t l = 0; l < static_cast<int32_t>(loops.size()); ++l) {
        const Loop& a = loops[static_cast<size_t>(l)];
        if (a.f == kNone) continue;
        partOf[static_cast<size_t>(a.v)] = faces[static_cast<size_t>(a.f)].material;
        if (a.radialNext != l) continue;
        const uint8_t mark = (edges[static_cast<size_t>(a.e)].flags & kSharp) ? 2 : 1;
        for (int32_t v : {a.v, loops[static_cast<size_t>(a.next)].v}) border[static_cast<size_t>(v)] = std::max(border[static_cast<size_t>(v)], mark);
        anyBorder = true;
    }
    if (!anyBorder) return twins;
    // Cells 16 tolerances wide: a vertex's reach mostly falls in one.
    constexpr double kCell = 16 * kSeamTolerance;
    const auto cell = [](double c) { return static_cast<int64_t>(std::floor(c / kCell)); };
    const auto key = [](int64_t x, int64_t y, int64_t z) {
        return static_cast<uint64_t>(x) * 0x9E3779B97F4A7C15ull ^ static_cast<uint64_t>(y) * 0xC2B2AE3D27D4EB4Full ^ static_cast<uint64_t>(z) * 0x165667B19E3779F9ull;
    };
    // Each border vertex in its cell, the cells sorted by key, and a bit a
    // key (`seen`) so a vertex near no border costs a test or two.
    std::vector<std::pair<uint64_t, int32_t>> cells;
    for (size_t v = 0; v < verts.size(); ++v) {
        if (border[v] != 1 || split[v]) continue;
        const float* c = verts[v].co;
        cells.emplace_back(key(cell(c[0]), cell(c[1]), cell(c[2])), static_cast<int32_t>(v));
    }
    if (cells.empty()) return twins;
    std::sort(cells.begin(), cells.end());
    size_t bits = 64;
    while (bits < cells.size() * 16) bits *= 2;
    std::vector<uint64_t> seen(bits / 64, 0);
    for (const auto& c : cells) seen[(c.first & (bits - 1)) >> 6] |= uint64_t(1) << (c.first & 63);
    std::unordered_map<int32_t, uint32_t> member;
    const auto memberOf = [&](int32_t v) {
        const auto [at, made] = member.emplace(v, static_cast<uint32_t>(twins->members.size()));
        if (made) twins->members.push_back(v);
        return at->second;
    };
    const double tol2 = kSeamTolerance * kSeamTolerance;
    // Vertex v's pairs with the border vertices in cell `at`.
    const auto visit = [&](int32_t v, uint64_t at) {
        if (!(seen[(at & (bits - 1)) >> 6] & (uint64_t(1) << (at & 63)))) return;
        const float* pv = verts[static_cast<size_t>(v)].co;
        for (auto c = std::lower_bound(cells.begin(), cells.end(), std::make_pair(at, INT32_MIN)); c != cells.end() && c->first == at; ++c) {
            const int32_t b = c->second;
            if (b == v || partOf[static_cast<size_t>(b)] == partOf[static_cast<size_t>(v)]) continue;
            // Two border vertices find each other both ways: once is the pair.
            if (border[static_cast<size_t>(v)] == 1 && b < v) continue;
            const float* pb = verts[static_cast<size_t>(b)].co;
            const double d2 = (pv[0] - pb[0]) * (pv[0] - pb[0]) + (pv[1] - pb[1]) * (pv[1] - pb[1]) + (pv[2] - pb[2]) * (pv[2] - pb[2]);
            if (d2 <= tol2) twins->pairs.emplace_back(memberOf(v), memberOf(b));
        }
    };
    for (int32_t v = 0; v < static_cast<int32_t>(verts.size()); ++v) {
        if (partOf[static_cast<size_t>(v)] < 0 || border[static_cast<size_t>(v)] == 2 || split[static_cast<size_t>(v)]) continue;
        const float* pv = verts[static_cast<size_t>(v)].co;
        int64_t lo[3], hi[3];
        for (int k = 0; k < 3; ++k) {
            lo[k] = cell(pv[k] - kSeamTolerance);
            hi[k] = cell(pv[k] + kSeamTolerance);
        }
        for (int64_t x = lo[0]; x <= hi[0]; ++x)
            for (int64_t y = lo[1]; y <= hi[1]; ++y)
                for (int64_t z = lo[2]; z <= hi[2]; ++z) visit(v, key(x, y, z));
    }
    return twins;
}

// The mesh's kept twins, found and kept when it has none (or they were
// found on another shape of it).
const SeamTwins& SeamTwinsOf(const MeshData& m) {
    const std::shared_ptr<const SeamTwins>& kept = m.KeptSeamTwins();
    if (kept && kept->verts == m.Vertices().size() && kept->edges == m.Edges().size() && kept->faces == m.Faces().size() &&
        kept->loops == m.Loops().size())
        return *kept;
    m.KeepSeamTwins(FindSeamTwins(m));
    return *m.KeptSeamTwins();
}

// Every pair still at one place (a pose can part a seam whose twins weigh
// otherwise) and under 90 degrees apart joins; each group's twins take its sum.
void JoinSeamTwins(const MeshData& m, std::vector<double>& smooth, std::vector<double>& reach) {
    const SeamTwins& twins = SeamTwinsOf(m);
    if (twins.pairs.empty()) return;
    const auto& verts = m.Vertices();
    std::vector<uint32_t> join(twins.members.size());
    for (uint32_t i = 0; i < join.size(); ++i) join[i] = i;
    const auto root = [&](uint32_t i) {
        while (join[i] != i) i = join[i] = join[join[i]];
        return i;
    };
    const double tol2 = kSeamTolerance * kSeamTolerance;
    bool any = false;
    for (const auto& [i, j] : twins.pairs) {
        const size_t a = static_cast<size_t>(twins.members[i]), b = static_cast<size_t>(twins.members[j]);
        const float* pa = verts[a].co;
        const float* pb = verts[b].co;
        const double d2 = (pa[0] - pb[0]) * (pa[0] - pb[0]) + (pa[1] - pb[1]) * (pa[1] - pb[1]) + (pa[2] - pb[2]) * (pa[2] - pb[2]);
        const double* sa = &smooth[a * 3];
        const double* sb = &smooth[b * 3];
        if (d2 > tol2 || sa[0] * sb[0] + sa[1] * sb[1] + sa[2] * sb[2] <= 0) continue;
        const uint32_t ra = root(i), rb = root(j);
        if (ra != rb) join[std::max(ra, rb)] = std::min(ra, rb);
        any = true;
    }
    if (!any) return;
    // Every twin takes its group's sum, from the sums as each part had them.
    std::vector<std::array<double, 4>> group(twins.members.size(), std::array<double, 4>{0, 0, 0, 0});
    for (uint32_t i = 0; i < twins.members.size(); ++i) {
        const size_t v = static_cast<size_t>(twins.members[i]);
        std::array<double, 4>& g = group[root(i)];
        for (size_t k = 0; k < 3; ++k) g[k] += smooth[v * 3 + k];
        g[3] += reach[v];
    }
    for (uint32_t i = 0; i < twins.members.size(); ++i) {
        const size_t v = static_cast<size_t>(twins.members[i]);
        const std::array<double, 4>& g = group[root(i)];
        for (size_t k = 0; k < 3; ++k) smooth[v * 3 + k] = g[k];
        reach[v] = g[3];
    }
}

void Triangulate(const std::vector<std::array<double, 2>>& p, bool ccw, std::vector<uint32_t>& out) {
    const size_t n = p.size();
    if (n == 3) {
        out.insert(out.end(), {0, 1, 2});
        return;
    }
    auto cross = [&](size_t a, size_t b, size_t c) {
        const double v = (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
        return ccw ? v : -v;
    };
    bool convex = true;
    for (size_t i = 0; i < n && convex; ++i) {
        if (cross(i, (i + 1) % n, (i + 2) % n) < 0) convex = false;
    }
    if (convex) {
        for (size_t i = 1; i + 1 < n; ++i) out.insert(out.end(), {0u, static_cast<uint32_t>(i), static_cast<uint32_t>(i + 1)});
        return;
    }
    std::vector<size_t> idx(n);
    for (size_t i = 0; i < n; ++i) idx[i] = i;
    size_t guard = 0;
    while (idx.size() > 3 && guard++ < n * n) {
        bool clipped = false;
        for (size_t i = 0; i < idx.size(); ++i) {
            const size_t a = idx[(i + idx.size() - 1) % idx.size()], b = idx[i], c = idx[(i + 1) % idx.size()];
            if (cross(a, b, c) <= 0) continue;
            bool inside = false;
            for (size_t k : idx) {
                if (k == a || k == b || k == c) continue;
                if (cross(a, b, k) >= 0 && cross(b, c, k) >= 0 && cross(c, a, k) >= 0) {
                    inside = true;
                    break;
                }
            }
            if (inside) continue;
            out.insert(out.end(), {static_cast<uint32_t>(a), static_cast<uint32_t>(b), static_cast<uint32_t>(c)});
            idx.erase(idx.begin() + static_cast<std::ptrdiff_t>(i));
            clipped = true;
            break;
        }
        if (!clipped) break;
    }
    if (idx.size() == 3) {
        out.insert(out.end(), {static_cast<uint32_t>(idx[0]), static_cast<uint32_t>(idx[1]), static_cast<uint32_t>(idx[2])});
    } else {
        for (size_t i = 1; i + 1 < idx.size(); ++i) {
            out.insert(out.end(), {static_cast<uint32_t>(idx[0]), static_cast<uint32_t>(idx[i]), static_cast<uint32_t>(idx[i + 1])});
        }
    }
}

} // namespace

void FaceTriangles(const MeshData& m, int32_t face, std::vector<uint32_t>& out) {
    const std::vector<int32_t> vs = m.FaceVertices(face);
    double fn[3];
    m.FaceNormal(face, fn);
    int drop = 0;
    if (std::fabs(fn[1]) > std::fabs(fn[drop])) drop = 1;
    if (std::fabs(fn[2]) > std::fabs(fn[drop])) drop = 2;
    const int ax = (drop + 1) % 3, ay = (drop + 2) % 3;
    std::vector<std::array<double, 2>> p2;
    p2.reserve(vs.size());
    for (int32_t v : vs) p2.push_back({m.Vertices()[v].co[ax], m.Vertices()[v].co[ay]});
    Triangulate(p2, fn[drop] >= 0, out);
}

namespace {

double Tan(double degrees) {
    double s, c;
    DetSinCos(degrees / 360.0, s, c);
    return s / c;
}

} // namespace

static_assert(kMaxSlots == static_cast<size_t>(kMeshMaxSlots), "a mesh's slots and a draw's are one limit");

bool GlowHasUVs(const MeshData& m, size_t slot) {
    const bool second = slot < m.Slots().size() && m.Slots()[slot].glowSecondUVs;
    return second ? m.Corners(CornerKind::GlowUV) != nullptr : m.HasUVs();
}

std::vector<uint8_t> GlowLayers(const MeshData& m, void* const* glows, size_t glowCount) {
    std::vector<uint8_t> layers;
    if (!m.Corners(CornerKind::GlowUV)) return layers;
    const size_t slots = m.Slots().size();
    for (size_t i = 0; i < slots && i < glowCount && slots + layers.size() < kMaxSlots; ++i)
        if (m.Slots()[i].glowSecondUVs && glows[i]) layers.push_back(static_cast<uint8_t>(i));
    return layers;
}

void FillSlotSpecs(const MeshData& m, void* const* pictures, size_t pictureCount, MeshViewSpec& spec, void* const* glows, size_t glowCount) {
    bool perSlot = false;   // something only a slot of its own can say
    for (size_t i = 1; i < pictureCount; ++i) perSlot = perSlot || pictures[i] != nullptr;
    for (size_t i = 0; i < glowCount; ++i) perSlot = perSlot || glows[i] != nullptr;
    if (IsDefaultSlots(m.Slots()) && !perSlot) {
        spec.slotCount = 0;
        if (pictureCount > 0 && pictures[0]) spec.albedo = pictures[0];
        return;
    }
    spec.slotCount = static_cast<int>(std::min<size_t>(m.Slots().size(), kMeshMaxSlots));
    for (int i = 0; i < spec.slotCount; ++i) {
        const MaterialSlot& slot = m.Slots()[static_cast<size_t>(i)];
        MeshSlotSpec& s = spec.slots[i];
        s.albedo = static_cast<size_t>(i) < pictureCount ? pictures[i] : nullptr;
        if (i == 0 && !s.albedo) s.albedo = spec.albedo;
        for (int k = 0; k < 4; ++k) s.color[k] = slot.color[k];
        s.coloured = slot.Coloured();
        s.mode = static_cast<MeshSlotMode>(slot.mode);
        s.cutoff = slot.cutoff;
        s.twoSided = slot.twoSided;
        s.unlit = slot.unlit;
        s.glowMap = static_cast<size_t>(i) < glowCount && !slot.glowSecondUVs ? glows[i] : nullptr;
        // The material's picture is the whole glow, its colour already in it.
        for (float& g : s.glow) g = s.glowMap ? 1.0f : 0.0f;
    }
    // As a Scene draws a .glb's (MeshGltfScene.cpp): black, and only its light added.
    for (uint8_t of : GlowLayers(m, glows, glowCount)) {
        MeshSlotSpec& s = spec.slots[spec.slotCount++];
        s = MeshSlotSpec{};
        for (int k = 0; k < 3; ++k) s.color[k] = 0.0f;
        s.mode = MeshSlotMode::Additive;
        s.twoSided = m.Slots()[of].twoSided;
        s.unlit = true;
        s.glowMap = glows[of];
        for (float& g : s.glow) g = 1.0f;
    }
}

void ApplySlotsLook(const MeshData& m, MeshViewSpec& spec) {
    spec.slotCount = static_cast<int>(std::clamp<size_t>(m.Slots().size(), 1, kMeshMaxSlots));
    spec.albedo = nullptr;
    spec.shading = kMeshShadingLit;
    // The swatch as it is: the plain surface's grey would darken it.
    spec.surfaceColor[0] = spec.surfaceColor[1] = spec.surfaceColor[2] = 1.0f;
    for (int i = 0; i < spec.slotCount; ++i) {
        MeshSlotSpec& s = spec.slots[i];
        const bool twoSided = static_cast<size_t>(i) < m.Slots().size() && m.Slots()[static_cast<size_t>(i)].twoSided;
        s = MeshSlotSpec{};
        SlotSwatch(i, s.color);
        s.twoSided = twoSided;
    }
    spec.vertexColors = false;
}

void BuildDrawList(const MeshData& m, bool lines, MeshDrawList& out) {
    out = MeshDrawList{};
    BuildSurface(m, nullptr, out, false, false, SurfaceOrder::BySlot);
    if (lines) AppendEdgeLines(m, out);
}

void BuildSurface(const MeshData& m, const std::vector<uint8_t>* faceInks, MeshDrawList& out, bool hidden, bool uvs, SurfaceOrder order,
                  std::vector<SurfaceFaceRun>* runs, const std::vector<float>* vertexWeights,
                  const std::vector<uint8_t>* glowLayers) {
    const auto& verts = m.Vertices();
    const auto& faces = m.Faces();
    // A part's slot by part number, and the triangles of each slot.
    const size_t slotCount = order == SurfaceOrder::BySlot ? m.Slots().size() : 1;
    std::vector<uint8_t> slotOfPart;
    if (slotCount > 1) {
        for (const MeshPart& p : m.Parts()) {
            if (p.part >= slotOfPart.size()) slotOfPart.resize(static_cast<size_t>(p.part) + 1, 0);
            slotOfPart[p.part] = p.slot < slotCount ? p.slot : 0;
        }
    }
    std::vector<std::vector<uint32_t>> bySlotTris(slotCount > 1 ? slotCount : 0);
    const size_t firstRun = runs ? runs->size() : 0;
    std::vector<size_t> runSlot;   // each run's slot, when grouped
    // The faces a glow layer lies on: laid again after the mesh's own.
    const CornerLayer* secondUVs = uvs && order == SurfaceOrder::BySlot && glowLayers && !glowLayers->empty() ? m.Corners(CornerKind::GlowUV) : nullptr;
    struct LaidFace {
        uint32_t base = 0;
        std::vector<int32_t> loops;
        std::vector<uint32_t> triangles;   // corners of the face
    };
    std::vector<std::vector<LaidFace>> laid(secondUVs ? glowLayers->size() : 0);
    // Smooth vertex normals: the sum of the smooth faces' area-weighted normals.
    // `reach`: the sum of those normals' lengths, to tell a sum that
    // cancels (a back sheet on the same vertices) from a small one.
    std::vector<double> smooth(verts.size() * 3, 0.0), reach(verts.size(), 0.0);
    std::vector<std::array<double, 3>> faceNormal(faces.size());
    for (size_t fi = 0; fi < faces.size(); ++fi) {
        double n[3];
        m.FaceNormal(static_cast<int32_t>(fi), n);
        faceNormal[fi] = {n[0], n[1], n[2]};
        if (faces[fi].flags & kSmooth) {
            const double length = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
            for (int32_t v : m.FaceVertices(static_cast<int32_t>(fi))) {
                reach[static_cast<size_t>(v)] += length;
                for (int k = 0; k < 3; ++k) smooth[static_cast<size_t>(v) * 3 + k] += n[k];
            }
        }
    }
    // Hard edges (kSharp): round a vertex that has one, a smooth corner takes
    // the normals of the smooth faces it reaches without crossing a hard
    // edge, so the corners of one vertex can differ. `fan` joins the loops of
    // such a vertex that share a normal; a vertex with no hard edge keeps
    // the one sum above.
    const auto& edges = m.Edges();
    const auto& loops = m.Loops();
    std::vector<uint8_t> split(verts.size(), 0);
    bool anySharp = false;
    for (const Edge& e : edges) {
        if (!(e.flags & kSharp)) continue;
        split[static_cast<size_t>(e.v[0])] = split[static_cast<size_t>(e.v[1])] = 1;
        anySharp = true;
    }
    // Parts that meet: their seam twins share a normal.
    if (std::any_of(faces.begin(), faces.end(), [&](const Face& f) { return f.material != faces.front().material; }))
        JoinSeamTwins(m, smooth, reach);
    std::vector<int32_t> fan;
    std::vector<double> fanSum;
    auto root = [&](int32_t i) {
        while (fan[static_cast<size_t>(i)] != i) {
            fan[static_cast<size_t>(i)] = fan[static_cast<size_t>(fan[static_cast<size_t>(i)])];
            i = fan[static_cast<size_t>(i)];
        }
        return i;
    };
    if (anySharp) {
        fan.resize(loops.size());
        for (size_t i = 0; i < fan.size(); ++i) fan[i] = static_cast<int32_t>(i);
        for (int32_t l = 0; l < static_cast<int32_t>(loops.size()); ++l) {
            const Loop& a = loops[static_cast<size_t>(l)];
            if (a.f == kNone || !(faces[static_cast<size_t>(a.f)].flags & kSmooth) || (edges[static_cast<size_t>(a.e)].flags & kSharp)) continue;
            const int32_t ends[2] = {a.v, loops[static_cast<size_t>(a.next)].v};
            int guard = 0;
            for (int32_t r = a.radialNext; r != l && r != kNone && guard < 4096; r = loops[static_cast<size_t>(r)].radialNext, ++guard) {
                const Loop& b = loops[static_cast<size_t>(r)];
                if (!(faces[static_cast<size_t>(b.f)].flags & kSmooth)) continue;
                for (int32_t v : ends) {
                    if (!split[static_cast<size_t>(v)]) continue;
                    const int32_t la = root(a.v == v ? l : a.next), lb = root(b.v == v ? r : b.next);
                    if (la != lb) fan[static_cast<size_t>(std::max(la, lb))] = std::min(la, lb);
                }
            }
        }
        fanSum.assign(loops.size() * 3, 0.0);
        for (int32_t l = 0; l < static_cast<int32_t>(loops.size()); ++l) {
            const Loop& a = loops[static_cast<size_t>(l)];
            if (a.f == kNone || !split[static_cast<size_t>(a.v)] || !(faces[static_cast<size_t>(a.f)].flags & kSmooth)) continue;
            const size_t at = static_cast<size_t>(root(l)) * 3;
            for (int k = 0; k < 3; ++k) fanSum[at + static_cast<size_t>(k)] += faceNormal[static_cast<size_t>(a.f)][static_cast<size_t>(k)];
        }
    }
    // Two-sided cloth is often a sheet and the same faces wound the other
    // way on the same vertices: the vertex's normals sum to nothing, and the
    // GPU's normalize of nothing is not a number (drawn white or black). A
    // corner there takes the smooth faces round the vertex that face its
    // own face's way, so each sheet shades smooth on its own side; with none
    // (or that cancelling too) it takes its face's normal. No corner leaves
    // with a zero normal. `facesAt` is built only when a vertex cancels.
    const auto cancels = [&](const double* sum, size_t v) {
        return sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2] <= 1e-12 * reach[v] * reach[v];
    };
    std::vector<std::vector<int32_t>> facesAt;
    const auto sameWay = [&](size_t v, const double fn[3], double out[3]) {
        if (facesAt.empty()) {
            facesAt.resize(verts.size());
            for (size_t g = 0; g < faces.size(); ++g) {
                if (!(faces[g].flags & kSmooth)) continue;
                for (int32_t w : m.FaceVertices(static_cast<int32_t>(g))) facesAt[static_cast<size_t>(w)].push_back(static_cast<int32_t>(g));
            }
        }
        out[0] = out[1] = out[2] = 0;
        for (int32_t g : facesAt[v]) {
            const std::array<double, 3>& gn = faceNormal[static_cast<size_t>(g)];
            if (gn[0] * fn[0] + gn[1] * fn[1] + gn[2] * fn[2] <= 0) continue;
            for (int k = 0; k < 3; ++k) out[k] += gn[static_cast<size_t>(k)];
        }
    };
    for (size_t fi = 0; fi < faces.size(); ++fi) {
        const Face& f = faces[fi];
        if ((f.flags & kHidden) && !hidden) continue;
        const std::vector<int32_t> vs = m.FaceVertices(static_cast<int32_t>(fi));
        const std::vector<int32_t> cornerLoops = m.FaceLoops(static_cast<int32_t>(fi));
        double fn[3] = {faceNormal[fi][0], faceNormal[fi][1], faceNormal[fi][2]};
        Normalize(fn);
        // Project onto the plane the largest normal axis drops.
        int drop = 0;
        if (std::fabs(fn[1]) > std::fabs(fn[drop])) drop = 1;
        if (std::fabs(fn[2]) > std::fabs(fn[drop])) drop = 2;
        const int ax = (drop + 1) % 3, ay = (drop + 2) % 3;
        std::vector<std::array<double, 2>> p2;
        p2.reserve(vs.size());
        for (int32_t v : vs) p2.push_back({verts[v].co[ax], verts[v].co[ay]});
        const bool ccw = fn[drop] >= 0;
        const uint32_t base = static_cast<uint32_t>(out.surface.size() / 8);
        const CornerLayer* authored = m.Corners(CornerKind::Normal);
        const CornerLayer* painted = m.Corners(CornerKind::Colour);
        const float selected = faceInks ? static_cast<float>((*faceInks)[fi]) : ((f.flags & kSelected) ? 1.0f : 0.0f);
        for (size_t ci = 0; ci < vs.size(); ++ci) {
            const int32_t v = vs[ci];
            double n[3] = {fn[0], fn[1], fn[2]};
            if (f.flags & kSmooth) {
                const double* sum = split[static_cast<size_t>(v)] ? &fanSum[static_cast<size_t>(root(cornerLoops[ci])) * 3] : &smooth[static_cast<size_t>(v) * 3];
                n[0] = sum[0];
                n[1] = sum[1];
                n[2] = sum[2];
                if (cancels(sum, static_cast<size_t>(v))) sameWay(static_cast<size_t>(v), fn, n);
                Normalize(n);
                if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 0.5) {
                    n[0] = fn[0];
                    n[1] = fn[1];
                    n[2] = fn[2];
                }
            }
            // An authored normal (docs/design/3d-vertex-normals.md) over the
            // computed one; a corner left at zero keeps the computed.
            if (authored) {
                const float* a = authored->values.data() + static_cast<size_t>(cornerLoops[ci]) * 3;
                double an[3] = {a[0], a[1], a[2]};
                if (an[0] * an[0] + an[1] * an[1] + an[2] * an[2] > 1e-12) {
                    Normalize(an);
                    n[0] = an[0];
                    n[1] = an[1];
                    n[2] = an[2];
                }
            }
            const float* co = verts[v].co;
            const float weight = vertexWeights && static_cast<size_t>(v) < vertexWeights->size() ? (*vertexWeights)[static_cast<size_t>(v)] : 0.0f;
            out.surface.insert(out.surface.end(), {co[0], co[1], co[2], static_cast<float>(n[0]), static_cast<float>(n[1]),
                                                   static_cast<float>(n[2]), selected, weight});
        }
        if (uvs) {
            for (int32_t l : cornerLoops) {
                out.uvs.push_back(m.Loops()[l].uv[0]);
                out.uvs.push_back(m.Loops()[l].uv[1]);
            }
        }
        if (painted) {
            for (int32_t l : cornerLoops) {
                const float* c = painted->values.data() + static_cast<size_t>(l) * 4;
                out.colors.insert(out.colors.end(), c, c + 4);
            }
        }
        std::vector<uint32_t> tris;
        Triangulate(p2, ccw, tris);
        std::vector<uint32_t>& into = slotCount > 1 ? bySlotTris[f.material < slotOfPart.size() ? slotOfPart[f.material] : 0] : out.triangles;
        if (runs) {
            runs->push_back({static_cast<int32_t>(fi), base, static_cast<uint32_t>(vs.size()), static_cast<uint32_t>(into.size() / 3),
                             static_cast<uint32_t>(tris.size() / 3)});
            if (slotCount > 1) runSlot.push_back(&into - bySlotTris.data());
        }
        for (uint32_t t : tris) into.push_back(base + t);
        for (size_t k = 0; k < laid.size(); ++k) {
            const size_t slot = f.material < slotOfPart.size() ? slotOfPart[f.material] : 0;
            if (slot == (*glowLayers)[k]) laid[k].push_back({base, cornerLoops, tris});
        }
    }
    std::vector<uint32_t> slotStart(bySlotTris.size(), 0);   // in triangles
    for (size_t s = 0; s < bySlotTris.size(); ++s) {
        if (bySlotTris[s].empty()) continue;
        slotStart[s] = static_cast<uint32_t>(out.triangles.size() / 3);
        out.ranges.push_back({static_cast<uint32_t>(out.triangles.size()), static_cast<uint32_t>(bySlotTris[s].size()), static_cast<uint32_t>(s)});
        out.triangles.insert(out.triangles.end(), bySlotTris[s].begin(), bySlotTris[s].end());
    }
    if (!laid.empty() && out.ranges.empty() && !out.triangles.empty()) out.ranges.push_back({0, static_cast<uint32_t>(out.triangles.size()), 0});
    for (size_t k = 0; k < laid.size(); ++k) {
        const uint32_t first = static_cast<uint32_t>(out.triangles.size());
        for (const LaidFace& face : laid[k]) {
            const uint32_t base = static_cast<uint32_t>(out.surface.size() / 8);
            for (size_t c = 0; c < face.loops.size(); ++c) {
                // The face's place and normal, with no ink: the tint is the face's own.
                float corner[8] = {};
                std::copy_n(out.surface.begin() + static_cast<std::ptrdiff_t>((face.base + c) * 8), 6, corner);
                out.surface.insert(out.surface.end(), corner, corner + 8);
                const float* uv = &secondUVs->values[static_cast<size_t>(face.loops[c]) * 2];
                out.uvs.insert(out.uvs.end(), uv, uv + 2);
                if (m.Corners(CornerKind::Colour)) out.colors.insert(out.colors.end(), 4, 1.0f);
            }
            for (uint32_t t : face.triangles) out.triangles.push_back(base + t);
        }
        const uint32_t count = static_cast<uint32_t>(out.triangles.size()) - first;
        if (count) out.ranges.push_back({first, count, static_cast<uint32_t>(m.Slots().size() + k)});
    }
    // A grouped run's triangles counted from its slot's start; now from the list's.
    for (size_t i = 0; i < runSlot.size(); ++i) (*runs)[firstRun + i].triangle += slotStart[runSlot[i]];
}

void AppendEdgeLines(const MeshData& m, MeshDrawList& out, bool marks) {
    const auto& verts = m.Vertices();
    const auto& faces = m.Faces();
    const auto& edges = m.Edges();
    std::vector<uint8_t> edgeSelected(edges.size(), 0);
    std::vector<uint8_t> vertState(verts.size(), 0);  // 1 ends a line, 2 ends a selected line
    for (size_t ei = 0; ei < edges.size(); ++ei) {
        bool sel = marks && (edges[ei].flags & kSelected) != 0;
        for (int32_t fi : m.EdgeFaces(static_cast<int32_t>(ei))) {
            if (marks && (faces[fi].flags & kSelected)) sel = true;
        }
        edgeSelected[ei] = sel ? 1 : 0;
    }
    for (int pass = 0; pass < 2; ++pass) {
        for (size_t ei = 0; ei < edges.size(); ++ei) {
            const Edge& e = edges[ei];
            if ((e.flags & kHidden) || edgeSelected[ei] != pass) continue;
            const float* a = verts[e.v[0]].co;
            const float* b = verts[e.v[1]].co;
            out.lines.insert(out.lines.end(), {a[0], a[1], a[2], b[0], b[1], b[2], static_cast<float>(pass), 1.0f});
            for (int end = 0; end < 2; ++end) {
                uint8_t& s = vertState[e.v[end]];
                s = std::max<uint8_t>(s, static_cast<uint8_t>(pass + 1));
            }
        }
    }
    for (int pass = 1; pass <= 2; ++pass) {
        for (size_t vi = 0; vi < verts.size(); ++vi) {
            if (vertState[vi] != pass) continue;
            const float* co = verts[vi].co;
            out.joins.insert(out.joins.end(), {co[0], co[1], co[2], pass == 2 ? 1.0f : 0.0f});
        }
    }
}

double BoundsRadius(const MeshData& m) {
    double mn[3], mx[3];
    return m.Bounds(mn, mx) ? BoundsRadius(mn, mx) : BoundsRadius(nullptr, nullptr);
}

double BoundsRadius(const double* mn, const double* mx) {
    if (!mn || !mx) return 0.5;
    const double dx = mx[0] - mn[0], dy = mx[1] - mn[1], dz = mx[2] - mn[2];
    return std::max(0.01, 0.5 * std::sqrt(dx * dx + dy * dy + dz * dz));
}

OrbitCamera FrameMesh(const MeshData& m, double aspect, double yaw, double pitch) {
    double mn[3], mx[3];
    const bool any = m.Bounds(mn, mx);
    return FrameBounds(any ? mn : nullptr, any ? mx : nullptr, aspect, yaw, pitch);
}

OrbitCamera FrameBounds(const double* mn, const double* mx, double aspect, double yaw, double pitch) {
    OrbitCamera c;
    c.yaw = yaw;
    c.pitch = pitch;
    if (mn && mx) {
        for (int k = 0; k < 3; ++k) c.target[k] = 0.5 * (mn[k] + mx[k]);
    }
    const double r = BoundsRadius(mn, mx);
    // The narrower of the two fields of view holds the sphere.
    const double tanHalfY = Tan(c.fovY * 0.5);
    const double tanHalf = std::min(tanHalfY, tanHalfY * std::max(0.05, aspect));
    // Distance where a sphere of radius r touches the view's edge, with a margin.
    c.distance = (r / tanHalf) * std::sqrt(1.0 + tanHalf * tanHalf) * 1.08;
    return c;
}

OrbitCamera ReadCamera(const json::Value* v, const OrbitCamera& framed) {
    OrbitCamera c = framed;
    if (!v || !v->IsObject()) return c;
    auto finite = [](double d, double fallback) { return std::isfinite(d) ? d : fallback; };
    c.yaw = finite(v->NumberOr("yaw", c.yaw), framed.yaw);
    c.pitch = std::clamp(finite(v->NumberOr("pitch", c.pitch), framed.pitch), -90.0, 90.0);
    c.distance = std::clamp(finite(v->NumberOr("distance", c.distance), framed.distance), 0.01, 100000.0);
    c.fovY = std::clamp(finite(v->NumberOr("fovY", c.fovY), framed.fovY), 5.0, 120.0);
    c.ortho = v->BoolOr("ortho", c.ortho);
    if (const json::Value* t = v->FindArray("target"); t && t->AsArray().size() == 3) {
        for (int k = 0; k < 3; ++k) {
            const json::Value& e = t->AsArray()[static_cast<size_t>(k)];
            if (e.IsNumber() && std::isfinite(e.AsNumber())) c.target[k] = e.AsNumber();
        }
    }
    return c;
}

void CameraMatrices(const OrbitCamera& c, double aspect, double radius, float view[16], float projection[16]) {
    double sy, cy, sp, cp;
    DetSinCos(c.yaw / 360.0, sy, cy);
    DetSinCos(c.pitch / 360.0, sp, cp);
    const double eye[3] = {c.target[0] + c.distance * cp * sy, c.target[1] + c.distance * sp, c.target[2] + c.distance * cp * cy};
    double f[3] = {c.target[0] - eye[0], c.target[1] - eye[1], c.target[2] - eye[2]};
    Normalize(f);
    // Straight down or up (the Top and Bottom views), +Y is the view
    // direction: screen-up is then the yaw's ground direction away from the eye.
    double up[3] = {0, 1, 0};
    if (std::fabs(cp) < 1e-9) {
        up[0] = -sy * (sp > 0 ? 1 : -1);
        up[1] = 0;
        up[2] = -cy * (sp > 0 ? 1 : -1);
    }
    double s[3] = {f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]};
    Normalize(s);
    const double u[3] = {s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]};
    auto dot = [](const double* a, const double* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
    const double v[16] = {s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1};
    for (int i = 0; i < 16; ++i) view[i] = static_cast<float>(v[i]);
    const double reach = std::max(radius, 0.01) * 1.5;
    const double nearZ = std::max(c.distance - reach, c.distance * 0.01);
    const double farZ = c.distance + reach;
    const double t = 1.0 / Tan(c.fovY * 0.5);
    const double a = aspect > 1e-6 ? aspect : 1.0;
    if (c.ortho) {
        // x and y over the half extents at the target; view z from -near to
        // -far onto depth 0 to 1.
        const double k = t / std::max(c.distance, 1e-9);
        const double p[16] = {k / a, 0, 0, 0, 0, k, 0, 0, 0, 0, 1.0 / (nearZ - farZ), 0, 0, 0, nearZ / (nearZ - farZ), 1};
        for (int i = 0; i < 16; ++i) projection[i] = static_cast<float>(p[i]);
        return;
    }
    const double p[16] = {t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, farZ / (nearZ - farZ), -1, 0, 0, nearZ * farZ / (nearZ - farZ), 0};
    for (int i = 0; i < 16; ++i) projection[i] = static_cast<float>(p[i]);
}

} // namespace magerie::mesh
