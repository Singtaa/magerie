#include "mesh/MeshData.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <limits>

namespace magerie::mesh {

void MeshData::SetParts(std::vector<MeshPart> parts) {
    // The order kept; a part named twice keeps its first entry.
    _parts.clear();
    _partAt.clear();
    for (MeshPart& p : parts) {
        if (!_partAt.emplace(p.part, static_cast<uint32_t>(_parts.size())).second) continue;
        _parts.push_back(std::move(p));
    }
}

const MeshPart* MeshData::FindPart(uint16_t part) const {
    const auto it = _partAt.find(part);
    return it == _partAt.end() ? nullptr : &_parts[it->second];
}

void MeshData::ApplyPartVisibility() {
    const bool anyHidden = std::any_of(_parts.begin(), _parts.end(), [](const MeshPart& p) { return !p.visible || p.locked; });
    if (!anyHidden) {
        const auto clear = [](auto& items) { for (auto& x : items) x.flags &= static_cast<uint8_t>(~kUntouchable); };
        clear(_verts);
        clear(_edges);
        clear(_faces);
        return;
    }
    std::vector<uint8_t> vertShown(_verts.size(), 0), edgeShown(_edges.size(), 0), vertFaced(_verts.size(), 0), edgeFaced(_edges.size(), 0);
    std::vector<uint8_t> vertLocked(_verts.size(), 0), edgeLocked(_edges.size(), 0);
    for (size_t fi = 0; fi < _faces.size(); ++fi) {
        Face& f = _faces[fi];
        const MeshPart* p = FindPart(f.material);
        const bool shown = !p || p->visible;
        const bool locked = p && p->locked;
        uint8_t flags = static_cast<uint8_t>(f.flags & ~kUntouchable);
        if (!shown) flags |= kHidden;
        if (locked) flags |= kLocked;
        f.flags = (flags & kUntouchable) ? static_cast<uint8_t>(flags & ~kSelected) : flags;
        for (int32_t l : FaceLoops(static_cast<int32_t>(fi))) {
            const Loop& loop = _loops[static_cast<size_t>(l)];
            vertFaced[static_cast<size_t>(loop.v)] = edgeFaced[static_cast<size_t>(loop.e)] = 1;
            if (shown) vertShown[static_cast<size_t>(loop.v)] = edgeShown[static_cast<size_t>(loop.e)] = 1;
            if (locked) vertLocked[static_cast<size_t>(loop.v)] = edgeLocked[static_cast<size_t>(loop.e)] = 1;
        }
    }
    const auto apply = [](auto& items, const std::vector<uint8_t>& faced, const std::vector<uint8_t>& shown, const std::vector<uint8_t>& locked) {
        for (size_t i = 0; i < items.size(); ++i) {
            uint8_t flags = static_cast<uint8_t>(items[i].flags & ~kUntouchable);
            if (faced[i] && !shown[i]) flags |= kHidden;
            if (locked[i]) flags |= kLocked;
            items[i].flags = (flags & kUntouchable) ? static_cast<uint8_t>(flags & ~kSelected) : flags;
        }
    };
    apply(_verts, vertFaced, vertShown, vertLocked);
    apply(_edges, edgeFaced, edgeShown, edgeLocked);
}

bool MeshSocket::operator==(const MeshSocket& o) const {
    return name == o.name && kind == o.kind && joint == o.joint && side == o.side && twin == o.twin && takes == o.takes && blend == o.blend;
}

void MeshData::SetSockets(std::vector<MeshSocket> sockets) {
    std::stable_sort(sockets.begin(), sockets.end(), [](const MeshSocket& a, const MeshSocket& b) { return a.name < b.name; });
    // One a name: the first given stays.
    sockets.erase(std::unique(sockets.begin(), sockets.end(), [](const MeshSocket& a, const MeshSocket& b) { return a.name == b.name; }), sockets.end());
    _sockets = std::move(sockets);
}

const MeshSocket* MeshData::FindSocket(const std::string& name) const {
    auto it = std::lower_bound(_sockets.begin(), _sockets.end(), name, [](const MeshSocket& s, const std::string& n) { return s.name < n; });
    return it != _sockets.end() && it->name == name ? &*it : nullptr;
}

void MeshData::Clear() {
    Edited();
    _verts.clear();
    _edges.clear();
    _faces.clear();
    _loops.clear();
    _weights.clear();
    _floats.clear();
    _corners.clear();
    _rig.reset();
    _wornFrom.clear();
    _builtRig.reset();
    _parts.clear();
    _partAt.clear();
    _sockets.clear();
    _vertIndex.clear();
    _edgeIndex.clear();
    _faceIndex.clear();
    _origin = MeshOrigin{};
    // The counters stay: an id is never reused, even after a clear.
}

namespace {

// A corner's frame, rows t, b, n: the face's unit normal n, the corner's
// outgoing edge made square to it t, and b = n x t. False when degenerate.
bool CornerFrame(const MeshData& m, int32_t face, const std::vector<int32_t>& loops, size_t k, double out[9]) {
    double n[3];
    m.FaceNormal(face, n);
    const double nl = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (nl < 1e-20) return false;
    for (double& c : n) c /= nl;
    const float* a = m.Vertices()[static_cast<size_t>(m.Loops()[static_cast<size_t>(loops[k])].v)].co;
    const float* b = m.Vertices()[static_cast<size_t>(m.Loops()[static_cast<size_t>(loops[(k + 1) % loops.size()])].v)].co;
    double t[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]};
    const double d = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
    for (int i = 0; i < 3; ++i) t[i] -= d * n[i];
    const double tl = std::sqrt(t[0] * t[0] + t[1] * t[1] + t[2] * t[2]);
    if (tl < 1e-20) return false;
    for (double& c : t) c /= tl;
    const double bt[3] = {n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]};
    for (int i = 0; i < 3; ++i) {
        out[i] = t[i];
        out[3 + i] = bt[i];
        out[6 + i] = n[i];
    }
    return true;
}

} // namespace

void MeshData::SetPosedPositions(const std::vector<float>& at, const MeshData* rest) {
    // Authored normals in their corners' rest frames, before the pose moves them.
    std::vector<float> local;
    const CornerLayer* own = Corners(CornerKind::Normal);
    if (own) {
        const MeshData& from = rest && rest->Loops().size() == _loops.size() && rest->Faces().size() == _faces.size() && rest->Corners(CornerKind::Normal) ? *rest : *this;
        const std::vector<float>& values = from.Corners(CornerKind::Normal)->values;
        local.assign(values.size(), 0.0f);
        for (int32_t f = 0; f < static_cast<int32_t>(_faces.size()); ++f) {
            const std::vector<int32_t> loops = from.FaceLoops(f);
            for (size_t k = 0; k < loops.size(); ++k) {
                const size_t at3 = static_cast<size_t>(loops[k]) * 3;
                const float* n = &values[at3];
                double fr[9];
                if ((n[0] == 0.0f && n[1] == 0.0f && n[2] == 0.0f) || !CornerFrame(from, f, loops, k, fr)) {
                    local[at3] = local[at3 + 1] = local[at3 + 2] = 0.0f;
                    continue;
                }
                for (int r = 0; r < 3; ++r) local[at3 + static_cast<size_t>(r)] = static_cast<float>(fr[r * 3] * n[0] + fr[r * 3 + 1] * n[1] + fr[r * 3 + 2] * n[2]);
            }
        }
    }
    for (size_t v = 0; v < _verts.size() && v * 3 + 2 < at.size(); ++v)
        for (size_t k = 0; k < 3; ++k) _verts[v].co[k] = at[v * 3 + k];
    if (!own) return;
    // Out of the posed frames. A corner whose frame folds flat keeps its
    // rest normal's place, unturned.
    std::vector<float>& values = EnsureCorners(CornerKind::Normal).values;
    for (int32_t f = 0; f < static_cast<int32_t>(_faces.size()); ++f) {
        const std::vector<int32_t> loops = FaceLoops(f);
        for (size_t k = 0; k < loops.size(); ++k) {
            const size_t at3 = static_cast<size_t>(loops[k]) * 3;
            const float* l = &local[at3];
            if (l[0] == 0.0f && l[1] == 0.0f && l[2] == 0.0f) {
                values[at3] = values[at3 + 1] = values[at3 + 2] = 0.0f;
                continue;
            }
            double fr[9];
            if (!CornerFrame(*this, f, loops, k, fr)) continue;
            for (int c = 0; c < 3; ++c) values[at3 + static_cast<size_t>(c)] = static_cast<float>(l[0] * fr[c] + l[1] * fr[3 + c] + l[2] * fr[6 + c]);
        }
    }
}

int32_t MeshData::AddVertex(double x, double y, double z) {
    const float co[3] = {static_cast<float>(x), static_cast<float>(y), static_cast<float>(z)};
    return AddVertexWithId(_nextVertexId, co, 0);
}

int32_t MeshData::AddVertexWithId(uint32_t id, const float co[3], uint8_t flags) {
    Edited();
    Vertex v;
    v.id = id;
    v.co[0] = co[0];
    v.co[1] = co[1];
    v.co[2] = co[2];
    v.flags = flags;
    const int32_t index = static_cast<int32_t>(_verts.size());
    _verts.push_back(v);
    if (!_weights.empty()) _weights.emplace_back();
    for (FloatLayer& layer : _floats) layer.values.push_back(0.0f);
    _vertIndex[id] = index;
    if (id >= _nextVertexId) _nextVertexId = id + 1;
    return index;
}

int32_t MeshData::FindEdge(int32_t a, int32_t b) const {
    if (a < 0 || b < 0 || a >= static_cast<int32_t>(_verts.size()) || b >= static_cast<int32_t>(_verts.size())) return kNone;
    const int32_t first = _verts[a].edge;
    if (first == kNone) return kNone;
    int32_t e = first;
    do {
        const Edge& edge = _edges[e];
        if ((edge.v[0] == a && edge.v[1] == b) || (edge.v[0] == b && edge.v[1] == a)) return e;
        e = edge.diskNext[EndOf(edge, a)];
    } while (e != first && e != kNone);
    return kNone;
}

void MeshData::DiskInsert(int32_t edgeIndex, int end) {
    Edge& e = _edges[edgeIndex];
    const int32_t vert = e.v[end];
    Vertex& v = _verts[vert];
    if (v.edge == kNone) {
        v.edge = edgeIndex;
        e.diskNext[end] = edgeIndex;
        e.diskPrev[end] = edgeIndex;
        return;
    }
    // Insert after the vertex's first edge.
    const int32_t first = v.edge;
    Edge& f = _edges[first];
    const int fe = EndOf(f, vert);
    const int32_t after = f.diskNext[fe];
    e.diskPrev[end] = first;
    e.diskNext[end] = after;
    f.diskNext[fe] = edgeIndex;
    Edge& a = _edges[after];
    a.diskPrev[EndOf(a, vert)] = edgeIndex;
}

int32_t MeshData::EnsureEdge(int32_t a, int32_t b) {
    if (a == b) return kNone;
    const int32_t existing = FindEdge(a, b);
    if (existing != kNone) return existing;
    Edited();
    Edge e;
    e.id = _nextEdgeId++;
    e.v[0] = a;
    e.v[1] = b;
    const int32_t index = static_cast<int32_t>(_edges.size());
    _edges.push_back(e);
    _edgeIndex[e.id] = index;
    DiskInsert(index, 0);
    DiskInsert(index, 1);
    return index;
}

void MeshData::RadialInsert(int32_t edgeIndex, int32_t loopIndex) {
    Edge& e = _edges[edgeIndex];
    Loop& l = _loops[loopIndex];
    if (e.loop == kNone) {
        e.loop = loopIndex;
        l.radialNext = loopIndex;
        l.radialPrev = loopIndex;
        return;
    }
    const int32_t first = e.loop;
    const int32_t after = _loops[first].radialNext;
    l.radialPrev = first;
    l.radialNext = after;
    _loops[first].radialNext = loopIndex;
    _loops[after].radialPrev = loopIndex;
}

VertexWeights NormalisedWeights(std::vector<std::pair<uint16_t, double>> pairs) {
    // A joint named twice counts once, with the sum.
    std::sort(pairs.begin(), pairs.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    std::vector<std::pair<uint16_t, double>> merged;
    for (const auto& p : pairs) {
        if (!(p.second > 0)) continue;
        if (!merged.empty() && merged.back().first == p.first) merged.back().second += p.second;
        else merged.push_back(p);
    }
    // Heaviest first; equal weights by joint, so the order never depends on the input's.
    std::stable_sort(merged.begin(), merged.end(), [](const auto& a, const auto& b) { return a.second > b.second; });
    if (merged.size() > 4) merged.resize(4);
    double sum = 0;
    for (const auto& p : merged) sum += p.second;
    VertexWeights w;
    for (size_t i = 0; i < merged.size() && sum > 0; ++i) {
        w.joint[i] = merged[i].first;
        w.weight[i] = static_cast<float>(merged[i].second / sum);
    }
    return w;
}

std::string FolderPath(std::string_view path) {
    std::string out;
    size_t i = 0;
    while (i <= path.size()) {
        size_t j = path.find('/', i);
        if (j == std::string_view::npos) j = path.size();
        std::string_view name = path.substr(i, j - i);
        while (!name.empty() && std::isspace(static_cast<unsigned char>(name.front()))) name.remove_prefix(1);
        while (!name.empty() && std::isspace(static_cast<unsigned char>(name.back()))) name.remove_suffix(1);
        if (!name.empty()) out += (out.empty() ? "" : "/") + std::string(name);
        i = j + 1;
    }
    return out;
}

bool IsJointName(const std::string& name) {
    if (name.empty() || name.size() > 64) return false;
    for (char ch : name) {
        if (ch < ' ' || ch > '~' || ch == '"' || ch == '\\') return false;
    }
    return true;
}

bool MaterialSlot::operator==(const MaterialSlot& o) const {
    return name == o.name && mode == o.mode && cutoff == o.cutoff && twoSided == o.twoSided && unlit == o.unlit &&
           std::equal(color, color + 4, o.color) && white == o.white && glowSecondUVs == o.glowSecondUVs;
}

bool IsDefaultSlots(const std::vector<MaterialSlot>& slots) {
    return slots.size() == 1 && slots[0] == MaterialSlot{};
}

void MeshData::SetSlots(std::vector<MaterialSlot> slots) {
    if (slots.empty()) slots.resize(1);
    if (slots.size() > kMaxSlots) slots.resize(kMaxSlots);
    _slots = std::move(slots);
}

uint8_t MeshData::SlotOfPart(uint16_t part) const {
    const MeshPart* p = FindPart(part);
    return p && p->slot < _slots.size() ? p->slot : 0;
}

bool IsLayerName(const std::string& name) {
    if (name.empty() || name.size() > 64) return false;
    for (char ch : name) {
        const bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.';
        if (!ok) return false;
    }
    return true;
}

void MeshData::SetWeights(int32_t vert, const VertexWeights& w) {
    if (_weights.empty()) _weights.resize(_verts.size());
    _weights[static_cast<size_t>(vert)] = w;
}

const FloatLayer* MeshData::FindFloatLayer(const std::string& name) const {
    for (const FloatLayer& layer : _floats) if (layer.name == name) return &layer;
    return nullptr;
}

void MeshData::SetFloat(const std::string& name, int32_t vert, float value) {
    auto at = std::lower_bound(_floats.begin(), _floats.end(), name, [](const FloatLayer& l, const std::string& n) { return l.name < n; });
    if (at == _floats.end() || at->name != name) {
        FloatLayer layer;
        layer.name = name;
        layer.values.assign(_verts.size(), 0.0f);
        at = _floats.insert(at, std::move(layer));
    }
    at->values[static_cast<size_t>(vert)] = value;
}

void MeshData::BlendVertexFrom(const MeshData& from, int32_t vert, const std::vector<std::pair<int32_t, double>>& sources) {
    if (sources.empty()) return;
    if (from.HasWeights()) {
        if (sources.size() == 1) {
            SetWeights(vert, from._weights[static_cast<size_t>(sources[0].first)]);
        } else {
            std::vector<std::pair<uint16_t, double>> pairs;
            for (const auto& [src, share] : sources) {
                const VertexWeights& w = from._weights[static_cast<size_t>(src)];
                for (int k = 0; k < 4; ++k) if (w.weight[k] > 0) pairs.emplace_back(w.joint[k], share * w.weight[k]);
            }
            SetWeights(vert, NormalisedWeights(std::move(pairs)));
        }
    }
    for (const FloatLayer& layer : from._floats) {
        double total = 0, value = 0;
        for (const auto& [src, share] : sources) {
            total += share;
            value += share * layer.values[static_cast<size_t>(src)];
        }
        SetFloat(layer.name, vert, sources.size() == 1 ? layer.values[static_cast<size_t>(sources[0].first)] : static_cast<float>(total > 0 ? value / total : 0));
    }
}

bool MeshData::HasUVs() const {
    for (const Loop& l : _loops) if (l.uv[0] != 0.0f || l.uv[1] != 0.0f) return true;
    return false;
}

int32_t MeshData::AddFace(const std::vector<int32_t>& verts, uint8_t flags, const float* uvs) {
    const size_t n = verts.size();
    if (n < 3) return kNone;
    Edited();
    for (size_t i = 0; i < n; ++i) {
        if (verts[i] < 0 || verts[i] >= static_cast<int32_t>(_verts.size())) return kNone;
        for (size_t j = i + 1; j < n; ++j) {
            if (verts[i] == verts[j]) return kNone;
        }
    }
    Face f;
    f.id = _nextFaceId++;
    f.corners = static_cast<uint32_t>(n);
    f.flags = flags;
    const int32_t faceIndex = static_cast<int32_t>(_faces.size());
    const int32_t base = static_cast<int32_t>(_loops.size());
    f.firstLoop = base;
    _faces.push_back(f);
    _faceIndex[f.id] = faceIndex;
    // Edges first, in corner order, so ids mint in a fixed order.
    std::vector<int32_t> edges(n);
    for (size_t i = 0; i < n; ++i) edges[i] = EnsureEdge(verts[i], verts[(i + 1) % n]);
    for (size_t i = 0; i < n; ++i) {
        Loop l;
        l.v = verts[i];
        l.e = edges[i];
        l.f = faceIndex;
        l.next = base + static_cast<int32_t>((i + 1) % n);
        l.prev = base + static_cast<int32_t>((i + n - 1) % n);
        if (uvs) {
            l.uv[0] = uvs[i * 2];
            l.uv[1] = uvs[i * 2 + 1];
        }
        _loops.push_back(l);
    }
    for (size_t i = 0; i < n; ++i) RadialInsert(edges[i], base + static_cast<int32_t>(i));
    GrowCorners();
    return faceIndex;
}

int CornerComponents(CornerKind kind) {
    return kind == CornerKind::Colour ? 4 : kind == CornerKind::GlowUV ? 2 : 3;
}

float CornerUnset(CornerKind kind) {
    return kind == CornerKind::Colour ? 1.0f : 0.0f;
}

void MeshData::GrowCorners() {
    for (CornerLayer& layer : _corners) layer.values.resize(_loops.size() * static_cast<size_t>(CornerComponents(layer.kind)), CornerUnset(layer.kind));
}

const CornerLayer* MeshData::Corners(CornerKind kind) const {
    for (const CornerLayer& layer : _corners) if (layer.kind == kind) return &layer;
    return nullptr;
}

CornerLayer& MeshData::EnsureCorners(CornerKind kind) {
    Edited();
    for (CornerLayer& layer : _corners) if (layer.kind == kind) return layer;
    auto at = std::lower_bound(_corners.begin(), _corners.end(), kind, [](const CornerLayer& l, CornerKind k) { return l.kind < k; });
    at = _corners.insert(at, CornerLayer{kind, {}});
    at->values.assign(_loops.size() * static_cast<size_t>(CornerComponents(kind)), CornerUnset(kind));
    return *at;
}

void MeshData::DropCorners(CornerKind kind) {
    Edited();
    _corners.erase(std::remove_if(_corners.begin(), _corners.end(), [kind](const CornerLayer& l) { return l.kind == kind; }), _corners.end());
}

const float* MeshData::CornerValue(CornerKind kind, int32_t loop) const {
    const CornerLayer* layer = Corners(kind);
    if (!layer || loop < 0 || static_cast<size_t>(loop) >= _loops.size()) return nullptr;
    return layer->values.data() + static_cast<size_t>(loop) * static_cast<size_t>(CornerComponents(kind));
}

bool MeshData::Relink() {
    Edited();
    for (Vertex& v : _verts) v.edge = kNone;
    for (Edge& e : _edges) {
        e.loop = kNone;
        e.diskNext[0] = e.diskNext[1] = e.diskPrev[0] = e.diskPrev[1] = kNone;
    }
    const int32_t nv = static_cast<int32_t>(_verts.size());
    for (int32_t i = 0; i < static_cast<int32_t>(_edges.size()); ++i) {
        const Edge& e = _edges[i];
        if (e.v[0] < 0 || e.v[0] >= nv || e.v[1] < 0 || e.v[1] >= nv || e.v[0] == e.v[1]) return false;
        DiskInsert(i, 0);
        DiskInsert(i, 1);
    }
    const int32_t nl = static_cast<int32_t>(_loops.size());
    const int32_t ne = static_cast<int32_t>(_edges.size());
    for (int32_t fi = 0; fi < static_cast<int32_t>(_faces.size()); ++fi) {
        const Face& f = _faces[fi];
        if (f.corners < 3 || f.firstLoop < 0 || f.firstLoop + static_cast<int64_t>(f.corners) > nl) return false;
        for (uint32_t c = 0; c < f.corners; ++c) {
            const int32_t li = f.firstLoop + static_cast<int32_t>(c);
            Loop& l = _loops[li];
            if (l.v < 0 || l.v >= nv || l.e < 0 || l.e >= ne) return false;
            l.f = fi;
            l.next = f.firstLoop + static_cast<int32_t>((c + 1) % f.corners);
            l.prev = f.firstLoop + static_cast<int32_t>((c + f.corners - 1) % f.corners);
            l.radialNext = l.radialPrev = kNone;
        }
    }
    for (int32_t li = 0; li < nl; ++li) {
        if (_loops[li].f == kNone) return false;
        RadialInsert(_loops[li].e, li);
    }
    RebuildIdMaps();
    return true;
}

void MeshData::RebuildIdMaps() {
    _vertIndex.clear();
    _edgeIndex.clear();
    _faceIndex.clear();
    for (int32_t i = 0; i < static_cast<int32_t>(_verts.size()); ++i) _vertIndex[_verts[i].id] = i;
    for (int32_t i = 0; i < static_cast<int32_t>(_edges.size()); ++i) _edgeIndex[_edges[i].id] = i;
    for (int32_t i = 0; i < static_cast<int32_t>(_faces.size()); ++i) _faceIndex[_faces[i].id] = i;
}

namespace {
int32_t Lookup(const std::unordered_map<uint32_t, int32_t>& m, uint32_t id) {
    auto it = m.find(id);
    return it == m.end() ? kNone : it->second;
}
} // namespace

int32_t MeshData::IndexOfVertex(uint32_t id) const { return Lookup(_vertIndex, id); }
int32_t MeshData::IndexOfEdge(uint32_t id) const { return Lookup(_edgeIndex, id); }
int32_t MeshData::IndexOfFace(uint32_t id) const { return Lookup(_faceIndex, id); }

std::vector<int32_t> MeshData::FaceLoops(int32_t face) const {
    std::vector<int32_t> out;
    if (face < 0 || face >= static_cast<int32_t>(_faces.size())) return out;
    const Face& f = _faces[face];
    out.reserve(f.corners);
    int32_t l = f.firstLoop;
    for (uint32_t i = 0; i < f.corners && l != kNone; ++i) {
        out.push_back(l);
        l = _loops[l].next;
    }
    return out;
}

std::vector<int32_t> MeshData::FaceVertices(int32_t face) const {
    std::vector<int32_t> out;
    for (int32_t l : FaceLoops(face)) out.push_back(_loops[l].v);
    return out;
}

std::vector<int32_t> MeshData::VertexEdges(int32_t vert) const {
    std::vector<int32_t> out;
    if (vert < 0 || vert >= static_cast<int32_t>(_verts.size())) return out;
    const int32_t first = _verts[vert].edge;
    if (first == kNone) return out;
    int32_t e = first;
    do {
        out.push_back(e);
        e = _edges[e].diskNext[EndOf(_edges[e], vert)];
    } while (e != first && e != kNone && out.size() <= _edges.size());
    return out;
}

std::vector<int32_t> MeshData::EdgeFaces(int32_t edge) const {
    std::vector<int32_t> out;
    if (edge < 0 || edge >= static_cast<int32_t>(_edges.size())) return out;
    const int32_t first = _edges[edge].loop;
    if (first == kNone) return out;
    int32_t l = first;
    do {
        out.push_back(_loops[l].f);
        l = _loops[l].radialNext;
    } while (l != first && l != kNone && out.size() <= _loops.size());
    return out;
}

void MeshData::FaceNormal(int32_t face, double out[3]) const {
    out[0] = out[1] = out[2] = 0;
    const std::vector<int32_t> vs = FaceVertices(face);
    const size_t n = vs.size();
    for (size_t i = 0; i < n; ++i) {
        const float* a = _verts[vs[i]].co;
        const float* b = _verts[vs[(i + 1) % n]].co;
        out[0] += (static_cast<double>(a[1]) - b[1]) * (static_cast<double>(a[2]) + b[2]);
        out[1] += (static_cast<double>(a[2]) - b[2]) * (static_cast<double>(a[0]) + b[0]);
        out[2] += (static_cast<double>(a[0]) - b[0]) * (static_cast<double>(a[1]) + b[1]);
    }
}

bool MeshData::Bounds(double mn[3], double mx[3]) const {
    if (_verts.empty()) return false;
    for (int k = 0; k < 3; ++k) {
        mn[k] = std::numeric_limits<double>::max();
        mx[k] = std::numeric_limits<double>::lowest();
    }
    for (const Vertex& v : _verts) {
        for (int k = 0; k < 3; ++k) {
            mn[k] = std::min(mn[k], static_cast<double>(v.co[k]));
            mx[k] = std::max(mx[k], static_cast<double>(v.co[k]));
        }
    }
    return true;
}

bool MeshData::Validate(std::string* why) const {
    auto fail = [&](const std::string& s) {
        if (why) *why = s;
        return false;
    };
    const int32_t nv = static_cast<int32_t>(_verts.size());
    const int32_t ne = static_cast<int32_t>(_edges.size());
    // Every edge sits in both its vertices' disk cycles.
    for (int32_t ei = 0; ei < ne; ++ei) {
        const Edge& e = _edges[ei];
        for (int end = 0; end < 2; ++end) {
            if (e.v[end] < 0 || e.v[end] >= nv) return fail("edge " + std::to_string(e.id) + " has a bad vertex");
            const std::vector<int32_t> disk = VertexEdges(e.v[end]);
            if (std::find(disk.begin(), disk.end(), ei) == disk.end()) {
                return fail("edge " + std::to_string(e.id) + " is missing from a vertex's disk cycle");
            }
        }
    }
    // Every loop: its edge joins its vertex and the next loop's vertex, and
    // the loop sits in that edge's radial cycle.
    for (int32_t fi = 0; fi < static_cast<int32_t>(_faces.size()); ++fi) {
        const std::vector<int32_t> loops = FaceLoops(fi);
        if (loops.size() != _faces[fi].corners || loops.size() < 3) return fail("face " + std::to_string(_faces[fi].id) + " has a bad corner count");
        for (int32_t li : loops) {
            const Loop& l = _loops[li];
            if (l.f != fi) return fail("a loop names the wrong face");
            const Edge& e = _edges[l.e];
            const int32_t nextV = _loops[l.next].v;
            const bool joins = (e.v[0] == l.v && e.v[1] == nextV) || (e.v[1] == l.v && e.v[0] == nextV);
            if (!joins) return fail("face " + std::to_string(_faces[fi].id) + " has a loop whose edge does not join its corners");
            int32_t r = e.loop;
            bool found = false;
            size_t guard = 0;
            do {
                if (r == li) found = true;
                r = _loops[r].radialNext;
            } while (r != e.loop && r != kNone && ++guard <= _loops.size());
            if (!found) return fail("a loop is missing from its edge's radial cycle");
        }
    }
    for (int32_t i = 0; i < nv; ++i) {
        if (IndexOfVertex(_verts[i].id) != i) return fail("vertex id map is stale");
    }
    return true;
}

} // namespace magerie::mesh
