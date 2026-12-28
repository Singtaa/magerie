#include "scene/SceneView.h"

#include "mesh/MeshDraw.h"
#include "renderer/IRenderer.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <map>
#include <tuple>

namespace magerie::scene {

namespace {

const std::string kNoAlbedo;

bool Finite(const float* v, size_t n) {
    for (size_t i = 0; i < n; ++i)
        if (!std::isfinite(v[i])) return false;
    return true;
}

// The world box of a local box under an affine matrix, from its eight
// corners: under the identity it is the box itself, to the bit, so a scene
// of one frames as its mesh does.
void TransformBox(const float m[kMeshInstanceFloats], const float lo[3], const float hi[3], float outLo[3], float outHi[3]) {
    for (int k = 0; k < 3; ++k) {
        outLo[k] = std::numeric_limits<float>::max();
        outHi[k] = std::numeric_limits<float>::lowest();
    }
    for (int corner = 0; corner < 8; ++corner) {
        const float p[3] = {(corner & 1) ? hi[0] : lo[0], (corner & 2) ? hi[1] : lo[1], (corner & 4) ? hi[2] : lo[2]};
        for (int r = 0; r < 3; ++r) {
            const float w = m[r] * p[0] + m[3 + r] * p[1] + m[6 + r] * p[2] + m[9 + r];
            outLo[r] = std::min(outLo[r], w);
            outHi[r] = std::max(outHi[r], w);
        }
    }
}

} // namespace

void ModelMatrix(const float t[3], const float q[4], const float s[3], float out[kMeshInstanceFloats]) {
    double x = q[0], y = q[1], z = q[2], w = q[3];
    const double len = std::sqrt(x * x + y * y + z * z + w * w);
    if (len > 0) {
        x /= len; y /= len; z /= len; w /= len;
    } else {
        x = y = z = 0; w = 1;
    }
    // The rotation's columns (column-major), each scaled by its axis.
    const double r[9] = {
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
    };
    for (int col = 0; col < 3; ++col)
        for (int row = 0; row < 3; ++row) out[col * 3 + row] = static_cast<float>(r[col * 3 + row] * s[col]);
    out[9] = t[0];
    out[10] = t[1];
    out[11] = t[2];
}

void FrustumPlanes(const float m[16], float planes[6][4]) {
    // Row i of the column-major matrix: m[i], m[4 + i], m[8 + i], m[12 + i].
    auto row = [&](int i, float out[4]) {
        for (int k = 0; k < 4; ++k) out[k] = m[k * 4 + i];
    };
    float r0[4], r1[4], r2[4], r3[4];
    row(0, r0);
    row(1, r1);
    row(2, r2);
    row(3, r3);
    for (int k = 0; k < 4; ++k) {
        planes[0][k] = r3[k] + r0[k];   // left
        planes[1][k] = r3[k] - r0[k];   // right
        planes[2][k] = r3[k] + r1[k];   // bottom
        planes[3][k] = r3[k] - r1[k];   // top
        planes[4][k] = r2[k];           // near (depth 0..1)
        planes[5][k] = r3[k] - r2[k];   // far
    }
}

bool BoxInFrustum(const float planes[6][4], const float lo[3], const float hi[3]) {
    for (int p = 0; p < 6; ++p) {
        const float* n = planes[p];
        // The box's corner furthest along the plane's normal.
        const float x = n[0] >= 0 ? hi[0] : lo[0];
        const float y = n[1] >= 0 ? hi[1] : lo[1];
        const float z = n[2] >= 0 ? hi[2] : lo[2];
        if (n[0] * x + n[1] * y + n[2] * z + n[3] < 0) return false;
    }
    return true;
}

SceneView::~SceneView() {
    for (Source& s : _sources) {
        if (s.surface) _renderer->ReleaseMeshSurface(s.surface);
        if (s.texture && s.ownsTexture) _renderer->ReleaseTexture(s.texture);
        if (s.glowTexture && s.ownsGlow) _renderer->ReleaseTexture(s.glowTexture);
    }
}

namespace {

// The mesh's surface built once and split into one list a material slot
// 0..slots-1 (a face's corners are its own, so its run copies out whole).
// The slots share the whole mesh's smooth normals, so a piece's seam shades
// as the whole does.
std::vector<MeshDrawList> SurfaceBySlot(const mesh::MeshData& m, size_t all, bool blankUVs = false, const std::vector<uint16_t>& again = {}) {
    std::vector<MeshDrawList> out(all);
    const size_t slots = all - std::min(all, again.size());
    if (slots == 0) return out;
    const std::vector<uint8_t> none(m.Faces().size(), 0);
    const bool uvs = blankUVs || m.HasUVs(), colors = m.Corners(mesh::CornerKind::Colour) != nullptr;
    MeshDrawList whole;
    std::vector<mesh::SurfaceFaceRun> runs;
    mesh::BuildSurface(m, &none, whole, false, uvs, mesh::SurfaceOrder::Faces, &runs);
    std::vector<size_t> corners(slots, 0), triangles(slots, 0);
    for (const mesh::SurfaceFaceRun& run : runs) {
        const size_t slot = m.Faces()[static_cast<size_t>(run.face)].material;
        if (slot >= slots) continue;
        corners[slot] += run.corners;
        triangles[slot] += run.triangles;
    }
    for (size_t k = 0; k < slots; ++k) {
        out[k].surface.reserve(corners[k] * 8);
        if (uvs) out[k].uvs.reserve(corners[k] * 2);
        if (colors) out[k].colors.reserve(corners[k] * 4);
        out[k].triangles.reserve(triangles[k] * 3);
    }
    for (const mesh::SurfaceFaceRun& run : runs) {
        const size_t slot = m.Faces()[static_cast<size_t>(run.face)].material;
        if (slot >= slots) continue;
        MeshDrawList& list = out[slot];
        const uint32_t base = static_cast<uint32_t>(list.surface.size() / 8);
        list.surface.insert(list.surface.end(), whole.surface.begin() + run.corner * 8, whole.surface.begin() + (run.corner + run.corners) * 8);
        if (uvs) list.uvs.insert(list.uvs.end(), whole.uvs.begin() + run.corner * 2, whole.uvs.begin() + (run.corner + run.corners) * 2);
        if (colors) list.colors.insert(list.colors.end(), whole.colors.begin() + run.corner * 4, whole.colors.begin() + (run.corner + run.corners) * 4);
        for (uint32_t i = run.triangle * 3; i < (run.triangle + run.triangles) * 3; ++i) list.triangles.push_back(whole.triangles[i] - run.corner + base);
    }
    const mesh::CornerLayer* second = again.empty() ? nullptr : m.Corners(mesh::CornerKind::GlowUV);
    for (size_t k = 0; second && k < again.size(); ++k) {
        if (again[k] >= slots) continue;
        MeshDrawList& list = out[slots + k];
        list.surface = out[again[k]].surface;
        list.triangles = out[again[k]].triangles;
        list.uvs.reserve(corners[again[k]] * 2);
        for (const mesh::SurfaceFaceRun& run : runs) {
            if (m.Faces()[static_cast<size_t>(run.face)].material != again[k]) continue;
            for (int32_t l : m.FaceLoops(run.face)) {
                const float* uv = &second->values[static_cast<size_t>(l) * 2];
                list.uvs.insert(list.uvs.end(), uv, uv + 2);
            }
        }
    }
    return out;
}

} // namespace

int SceneView::AddSource(const mesh::MeshData& m, int material) {
    if (material >= 0) return AddList(SurfaceBySlot(m, static_cast<size_t>(material) + 1).back());
    const std::vector<uint8_t> none(m.Faces().size(), 0);
    MeshDrawList list;
    mesh::BuildSurface(m, &none, list, false, m.HasUVs());
    return AddList(list);
}

std::vector<MeshDrawList> SceneView::BuildSlots(const mesh::MeshData& m, size_t slots, bool uvs, const std::vector<uint16_t>& again) {
    if (slots > 0) return SurfaceBySlot(m, slots, uvs, again);
    std::vector<MeshDrawList> one(1);
    const std::vector<uint8_t> none(m.Faces().size(), 0);
    mesh::BuildSurface(m, &none, one[0], false, uvs || m.HasUVs());
    return one;
}

std::vector<int> SceneView::AddSourceSlots(const mesh::MeshData& m, size_t slots) {
    std::vector<int> made;
    made.reserve(slots);
    for (const MeshDrawList& list : SurfaceBySlot(m, slots)) made.push_back(AddList(list));
    return made;
}

namespace {

void ListBox(const MeshDrawList& list, float lo[3], float hi[3]) {
    for (int k = 0; k < 3; ++k) {
        lo[k] = std::numeric_limits<float>::max();
        hi[k] = std::numeric_limits<float>::lowest();
    }
    for (size_t i = 0; i + 8 <= list.surface.size(); i += 8)
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], list.surface[i + k]);
            hi[k] = std::max(hi[k], list.surface[i + k]);
        }
}

} // namespace

int SceneView::AddList(const MeshDrawList& list) {
    if (_sources.size() >= std::numeric_limits<uint16_t>::max()) return -1;
    if (list.triangles.empty()) return -1;
    void* surface = _renderer->CreateMeshSurface(list);
    if (!surface) return -1;
    Source s;
    s.surface = surface;
    s.triangles = static_cast<uint32_t>(list.triangles.size() / 3);
    ListBox(list, s.lo, s.hi);
    _sources.push_back(std::move(s));
    _cellsDirty = true;
    return static_cast<int>(_sources.size() - 1);
}

bool SceneView::ReplaceList(int source, const MeshDrawList& list) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size() || list.triangles.empty()) return false;
    void* surface = _renderer->CreateMeshSurface(list);
    if (!surface) return false;
    Source& s = _sources[static_cast<size_t>(source)];
    if (s.surface) _renderer->ReleaseMeshSurface(s.surface);
    s.surface = surface;
    s.triangles = static_cast<uint32_t>(list.triangles.size() / 3);
    ListBox(list, s.lo, s.hi);
    _cellsDirty = true;
    return true;
}

bool SceneView::SetSourceTexture(int source, void* texture, bool owned) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return false;
    Source& s = _sources[static_cast<size_t>(source)];
    if (s.texture && s.ownsTexture && s.texture != texture) _renderer->ReleaseTexture(s.texture);
    s.texture = texture;
    s.ownsTexture = owned;
    return true;
}

bool SceneView::SetSourceGlow(int source, void* texture, bool owned) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return false;
    Source& s = _sources[static_cast<size_t>(source)];
    if (s.glowTexture && s.ownsGlow && s.glowTexture != texture) _renderer->ReleaseTexture(s.glowTexture);
    s.glowTexture = texture;
    s.ownsGlow = owned;
    s.look.glowMap = texture;
    return true;
}

bool SceneView::SetSourceGlowId(int source, const std::string& textureId) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return false;
    Source& s = _sources[static_cast<size_t>(source)];
    s.glowId = textureId;
    if (textureId.empty()) {   // as SetSourceLook leaves a wired source
        s.look.glowMap = s.glowTexture;
        for (float& g : s.look.glow) g = 0;
    }
    return true;
}

bool SceneView::SetSourceAlbedo(int source, const std::string& textureId) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return false;
    _sources[static_cast<size_t>(source)].albedo = textureId;
    return true;
}

bool SceneView::SetSourceLook(int source, const MeshSlotSpec& look) {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return false;
    Source& s = _sources[static_cast<size_t>(source)];
    s.look = look;
    s.look.albedo = nullptr;   // the draw's picture is the source's texture
    s.look.glowMap = s.glowTexture;
    s.hasLook = true;
    return true;
}

const std::string& SceneView::SourceAlbedo(int source) const {
    if (source < 0 || static_cast<size_t>(source) >= _sources.size()) return kNoAlbedo;
    return _sources[static_cast<size_t>(source)].albedo;
}

bool SceneView::Place(const float* rows, size_t count, std::string& error) {
    constexpr size_t kRow = 11;
    std::vector<Placement> made;
    made.reserve(count);
    for (size_t i = 0; i < count; ++i) {
        const float* r = rows + i * kRow;
        if (!Finite(r, kRow)) {
            error = "placement " + std::to_string(i) + ": a number that is not finite";
            return false;
        }
        const float src = r[0];
        if (src < 0 || src != std::floor(src) || static_cast<size_t>(src) >= _sources.size()) {
            error = "placement " + std::to_string(i) + ": no source " + std::to_string(src);
            return false;
        }
        Placement p;
        p.source = static_cast<uint16_t>(src);
        ModelMatrix(r + 1, r + 4, r + 8, p.model);
        made.push_back(p);
    }
    _placements.insert(_placements.end(), made.begin(), made.end());
    _cellsDirty = true;
    return true;
}

void SceneView::PlaceMatrices(const float* rows, size_t count) {
    constexpr size_t kRow = 1 + kMeshInstanceFloats;
    _placements.reserve(_placements.size() + count);
    for (size_t i = 0; i < count; ++i) {
        const float* r = rows + i * kRow;
        if (!(r[0] >= 0) || static_cast<size_t>(r[0]) >= _sources.size() || !Finite(r + 1, kMeshInstanceFloats)) continue;
        Placement p;
        p.source = static_cast<uint16_t>(r[0]);
        std::memcpy(p.model, r + 1, sizeof p.model);
        _placements.push_back(p);
    }
    _cellsDirty = true;
}

void SceneView::ClearPlacements() {
    _placements.clear();
    _cellsDirty = true;
}

void SceneView::SetCellSize(double metres) {
    if (!(metres > 0) || !std::isfinite(metres) || metres == _cellSize) return;
    _cellSize = metres;
    _cellsDirty = true;
}

bool SceneView::Bounds(double lo[3], double hi[3]) const {
    bool any = false;
    for (const Placement& p : _placements) {
        const Source& s = _sources[p.source];
        float wl[3], wh[3];
        TransformBox(p.model, s.lo, s.hi, wl, wh);
        for (int k = 0; k < 3; ++k) {
            lo[k] = any ? std::min(lo[k], double(wl[k])) : wl[k];
            hi[k] = any ? std::max(hi[k], double(wh[k])) : wh[k];
        }
        any = true;
    }
    return any;
}

void SceneView::BuildCells() {
    _cells.clear();
    _cellMatrices.clear();
    // Placements by (source, cell x, cell z), in placement order within a
    // cell, so the same scene always draws in the same order.
    std::map<std::tuple<uint16_t, int64_t, int64_t>, std::vector<size_t>> byCell;
    for (size_t i = 0; i < _placements.size(); ++i) {
        const Placement& p = _placements[i];
        const int64_t cx = static_cast<int64_t>(std::floor(p.model[9] / _cellSize));
        const int64_t cz = static_cast<int64_t>(std::floor(p.model[11] / _cellSize));
        byCell[{p.source, cx, cz}].push_back(i);
    }
    _cellMatrices.reserve(_placements.size() * kMeshInstanceFloats);
    for (const auto& [key, members] : byCell) {
        Cell c;
        c.source = std::get<0>(key);
        c.first = _cellMatrices.size() / kMeshInstanceFloats;
        c.count = members.size();
        const Source& s = _sources[c.source];
        for (int k = 0; k < 3; ++k) {
            c.lo[k] = std::numeric_limits<float>::max();
            c.hi[k] = std::numeric_limits<float>::lowest();
        }
        for (size_t i : members) {
            const Placement& p = _placements[i];
            _cellMatrices.insert(_cellMatrices.end(), p.model, p.model + kMeshInstanceFloats);
            float wl[3], wh[3];
            TransformBox(p.model, s.lo, s.hi, wl, wh);
            for (int k = 0; k < 3; ++k) {
                c.lo[k] = std::min(c.lo[k], wl[k]);
                c.hi[k] = std::max(c.hi[k], wh[k]);
            }
        }
        _cells.push_back(c);
    }
    _cellsDirty = false;
}

void SceneView::Gather(const float viewProjection[16], bool cull, ViewStats& stats) {
    if (_cellsDirty) BuildCells();
    stats = ViewStats{};
    stats.sources = static_cast<uint32_t>(_sources.size());
    stats.cells = static_cast<uint32_t>(_cells.size());
    stats.instances = static_cast<uint32_t>(_placements.size());
    float planes[6][4];
    FrustumPlanes(viewProjection, planes);
    _visible.resize(_sources.size());
    for (auto& v : _visible) v.clear();
    for (const Cell& c : _cells) {
        if (cull && !BoxInFrustum(planes, c.lo, c.hi)) continue;
        ++stats.visibleCells;
        const float* from = _cellMatrices.data() + c.first * kMeshInstanceFloats;
        _visible[c.source].insert(_visible[c.source].end(), from, from + c.count * kMeshInstanceFloats);
    }
    _draws.clear();
    _drawSource.clear();
    // 0 opaque and alpha-tested (depth written), 1 alpha-blended, 2 additive.
    const auto phaseOf = [](const Source& src) {
        if (!src.hasLook) return 0;
        return src.look.mode == MeshSlotMode::Additive ? 2 : src.look.mode == MeshSlotMode::AlphaBlend ? 1 : 0;
    };
    for (int phase = 0; phase < 3; ++phase) {
        for (size_t s = 0; s < _sources.size(); ++s) {
            const size_t n = _visible[s].size() / kMeshInstanceFloats;
            if (n == 0 || phaseOf(_sources[s]) != phase) continue;
            MeshSurfaceDraw d;
            d.surface = _sources[s].surface;
            d.instances = _visible[s].data();
            d.instanceCount = static_cast<uint32_t>(n);
            _draws.push_back(d);
            _drawSource.push_back(static_cast<int>(s));
            stats.visibleInstances += static_cast<uint32_t>(n);
            // A glow layer lies over faces already counted.
            const MeshSlotSpec& look = _sources[s].look;
            const bool layer = phase == 2 && look.color[0] == 0 && look.color[1] == 0 && look.color[2] == 0;
            if (!layer) stats.triangles += uint64_t(n) * _sources[s].triangles;
        }
    }
    stats.draws = static_cast<uint32_t>(_draws.size());
}

std::string SceneViewRegistry::Create(IRenderer& renderer) {
    std::string id = "sceneview_" + std::to_string(_next++);
    _views.emplace(id, std::make_unique<SceneView>(renderer));
    return id;
}

SceneView* SceneViewRegistry::Get(const std::string& id) const {
    auto it = _views.find(id);
    return it == _views.end() ? nullptr : it->second.get();
}

bool SceneViewRegistry::Release(const std::string& id) {
    return _views.erase(id) > 0;
}

} // namespace magerie::scene
