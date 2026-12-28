#include "mesh/MeshRebuild.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

double Dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

Vec3 Cross(const Vec3& a, const Vec3& b) {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}

double Length(const Vec3& a) { return std::sqrt(Dot(a, a)); }

Vec3 Unit(const Vec3& a) {
    const double l = Length(a);
    return l > 1e-12 ? a * (1.0 / l) : Vec3{0, 0, 0};
}

Vec3 PositionOf(const MeshData& m, int32_t vert) {
    const float* c = m.Vertices()[static_cast<size_t>(vert)].co;
    return {c[0], c[1], c[2]};
}

Vec3 UnitNormal(const MeshData& m, int32_t face) {
    double n[3];
    m.FaceNormal(face, n);
    return Unit({n[0], n[1], n[2]});
}

namespace {

// A per-corner value of point `p` on old face `face` (`D` floats; `valueOf`
// gives a loop's): its mean value coordinates among the face's corners, in
// the plane the face's normal drops (so a point off the face reads as the
// point under it). Square roots only, so both platforms agree. The UV is
// D = 2; a corner layer (MeshData CornerLayer) is its kind's components.
template <int D, typename ValueOf>
void FaceValueAt(const MeshData& m, int32_t face, const Vec3& p, ValueOf valueOf, float out[D]) {
    const std::vector<int32_t> loops = m.FaceLoops(face);
    const size_t n = loops.size();
    for (int d = 0; d < D; ++d) out[d] = 0.0f;
    if (n < 3) return;
    double fn[3];
    m.FaceNormal(face, fn);
    int drop = 0;
    if (std::fabs(fn[1]) > std::fabs(fn[drop])) drop = 1;
    if (std::fabs(fn[2]) > std::fabs(fn[drop])) drop = 2;
    const int ax = (drop + 1) % 3, ay = (drop + 2) % 3;
    std::vector<std::array<double, 2>> s(n);
    std::vector<double> r(n);
    double scale = 0;
    for (size_t i = 0; i < n; ++i) {
        const float* co = m.Vertices()[m.Loops()[loops[i]].v].co;
        s[i] = {co[ax] - p[ax], co[ay] - p[ay]};
        r[i] = std::sqrt(s[i][0] * s[i][0] + s[i][1] * s[i][1]);
        scale = std::max(scale, r[i]);
    }
    const double eps = std::max(scale, 1e-12) * 1e-9;
    const auto uvOf = [&](size_t i) { return valueOf(loops[i]); };
    for (size_t i = 0; i < n; ++i) {
        if (r[i] <= eps) {
            for (int d = 0; d < D; ++d) out[d] = uvOf(i)[d];
            return;
        }
    }
    std::vector<double> tanHalf(n);
    for (size_t i = 0; i < n; ++i) {
        const size_t j = (i + 1) % n;
        const double cross = s[i][0] * s[j][1] - s[i][1] * s[j][0];
        const double dot = s[i][0] * s[j][0] + s[i][1] * s[j][1];
        if (std::fabs(cross) <= eps * scale) {
            if (dot < 0) {
                // On the edge between the two corners.
                const double t = r[i] / (r[i] + r[j]);
                for (int d = 0; d < D; ++d) out[d] = static_cast<float>(uvOf(i)[d] + (uvOf(j)[d] - uvOf(i)[d]) * t);
                return;
            }
            tanHalf[i] = 0;
        } else {
            tanHalf[i] = (r[i] * r[j] - dot) / cross;
        }
    }
    double sum = 0, acc[D] = {};
    for (size_t i = 0; i < n; ++i) {
        const double w = (tanHalf[(i + n - 1) % n] + tanHalf[i]) / r[i];
        sum += w;
        for (int d = 0; d < D; ++d) acc[d] += w * uvOf(i)[d];
    }
    bool finite = std::fabs(sum) > 1e-300;
    for (int d = 0; d < D && finite; ++d) finite = std::isfinite(acc[d] / sum);
    if (!finite) {
        size_t nearest = 0;
        for (size_t i = 1; i < n; ++i) if (r[i] < r[nearest]) nearest = i;
        for (int d = 0; d < D; ++d) out[d] = uvOf(nearest)[d];
        return;
    }
    for (int d = 0; d < D; ++d) out[d] = static_cast<float>(acc[d] / sum);
}

} // namespace

MeshRebuild::MeshRebuild(const MeshData& from)
    : _from(from), _handleOf(from.Vertices().size(), kNone) {}

int32_t MeshRebuild::Keep(int32_t index) {
    int32_t& h = _handleOf[static_cast<size_t>(index)];
    if (h == kNone) {
        VertRec v;
        v.old = index;
        v.co = PositionOf(_from, index);
        h = static_cast<int32_t>(_verts.size());
        _verts.push_back(v);
    }
    return h;
}

int32_t MeshRebuild::Add(const Vec3& co, std::vector<std::pair<int32_t, double>> like) {
    VertRec v;
    v.co = co;
    v.like = std::move(like);
    _verts.push_back(v);
    return static_cast<int32_t>(_verts.size() - 1);
}

void MeshRebuild::Move(int32_t handle, const Vec3& co) { _verts[static_cast<size_t>(handle)].co = co; }

Vec3 MeshRebuild::Position(int32_t handle) const { return _verts[static_cast<size_t>(handle)].co; }

size_t MeshRebuild::MakeFace(const std::vector<int32_t>& handles, int32_t keep, int32_t like) {
    FaceRec f;
    for (int32_t h : handles) {
        if (f.handles.empty() || f.handles.back() != h) f.handles.push_back(h);
    }
    while (f.handles.size() > 1 && f.handles.front() == f.handles.back()) f.handles.pop_back();
    f.keep = keep;
    f.like = like;
    _faces.push_back(std::move(f));
    return _faces.size() - 1;
}

void MeshRebuild::SelectFace(size_t face) { _faces[face].selected = true; }

void MeshRebuild::AlsoLike(size_t face, int32_t old) { _faces[face].also = old; }
void MeshRebuild::SelectEdge(int32_t a, int32_t b) { _edgeSel.push_back({a, b}); }
void MeshRebuild::SelectVertex(int32_t handle) { _verts[static_cast<size_t>(handle)].selected = true; }

bool MeshRebuild::Finish(const std::string& label, OpOutcome& out, std::string& error) {
    const MeshData& from = _from;
    // Faces under three corners are gone; their corners may be unused now.
    std::vector<const FaceRec*> faces;
    for (const FaceRec& f : _faces) if (f.handles.size() >= 3) faces.push_back(&f);
    // Kept faces in old order, then new ones as added.
    std::stable_sort(faces.begin(), faces.end(), [](const FaceRec* a, const FaceRec* b) {
        const bool ka = a->keep != kNone, kb = b->keep != kNone;
        if (ka != kb) return ka;
        return ka && a->keep < b->keep;
    });
    std::vector<char> used(_verts.size(), 0);
    for (const FaceRec* f : faces) for (int32_t h : f->handles) used[static_cast<size_t>(h)] = 1;
    // Kept vertices in old order, then new ones as added.
    std::vector<int32_t> order;
    for (int32_t h = 0; h < static_cast<int32_t>(_verts.size()); ++h) if (used[h]) order.push_back(h);
    std::stable_sort(order.begin(), order.end(), [&](int32_t a, int32_t b) {
        const int32_t oa = _verts[a].old, ob = _verts[b].old;
        if ((oa != kNone) != (ob != kNone)) return oa != kNone;
        return oa != kNone && oa < ob;
    });

    auto m = std::make_shared<MeshData>();
    m->SetRig(from.SharedRig());
    // Still the wearer of its Skeleton node: a modelling step cuts no wire.
    m->SetWornFrom(from.WornFrom());
    m->SetBuiltRig(from.SharedBuiltRig());
    m->SetParts(from.Parts());
    m->SetSlots(from.Slots());
    m->SetSockets(from.Sockets());
    uint32_t nextV = from.NextVertexId(), nextE = from.NextEdgeId(), nextF = from.NextFaceId();
    std::vector<int32_t> indexOf(_verts.size(), kNone);
    for (int32_t h : order) {
        const VertRec& v = _verts[h];
        uint32_t id;
        uint8_t flags = 0;
        if (v.old != kNone) {
            id = from.Vertices()[v.old].id;
            flags = static_cast<uint8_t>(from.Vertices()[v.old].flags & ~kSelected);
        } else {
            id = nextV++;
        }
        if (v.selected) flags |= kSelected;
        const float co[3] = {static_cast<float>(v.co[0]), static_cast<float>(v.co[1]), static_cast<float>(v.co[2])};
        indexOf[h] = m->AddVertexWithId(id, co, flags);
    }
    // The attribute layers: a kept vertex its own, a new one its sources' blend.
    if (from.HasWeights() || !from.FloatLayers().empty()) {
        for (int32_t h : order) {
            const VertRec& v = _verts[h];
            if (v.old != kNone) m->BlendVertexFrom(from, indexOf[h], {{v.old, 1.0}});
            else m->BlendVertexFrom(from, indexOf[h], v.like);
        }
    }
    // Faces and edges mint from a scratch range, then take their real ids.
    const uint32_t scratch = 0x80000000u;
    m->SetNextIds(nextV, scratch, scratch);
    for (const FaceRec* f : faces) {
        std::vector<int32_t> vs;
        vs.reserve(f->handles.size());
        for (int32_t h : f->handles) vs.push_back(indexOf[h]);
        if (m->AddFace(vs) == kNone) {
            error = "the result would have a face that runs through one corner twice";
            return false;
        }
    }
    auto& edges = m->MutableEdges();
    for (Edge& e : edges) {
        // A vertex's index in the new mesh is its place in `order`.
        const int32_t oa = _verts[order[e.v[0]]].old, ob = _verts[order[e.v[1]]].old;
        const int32_t old = (oa != kNone && ob != kNone) ? from.FindEdge(oa, ob) : kNone;
        if (old != kNone) {
            const Edge& src = from.Edges()[old];
            e.id = src.id;
            e.flags = static_cast<uint8_t>(src.flags & ~kSelected);
            e.crease = src.crease;
        } else {
            e.id = nextE++;
            e.flags = 0;
        }
    }
    auto& outFaces = m->MutableFaces();
    std::vector<char> keptOnce(from.Faces().size(), 0);
    for (size_t i = 0; i < faces.size(); ++i) {
        const FaceRec& rec = *faces[i];
        mesh::Face& f = outFaces[i];
        if (rec.keep != kNone && !keptOnce[rec.keep]) {
            keptOnce[rec.keep] = 1;
            f.id = from.Faces()[rec.keep].id;
        } else {
            f.id = nextF++;
        }
        if (rec.like != kNone) {
            f.material = from.Faces()[rec.like].material;
            f.flags = static_cast<uint8_t>(from.Faces()[rec.like].flags & ~kSelected);
        }
    }
    // UVs follow the face each new face is like (or keeps): a corner that
    // was a corner of that face and has not moved keeps its UV, any other
    // takes the UV of the point under it on that face. So a cut or an inset keeps the picture
    // where it was, and an extrude's walls take their base edge's UVs (the
    // uv op lays them out).
    if (from.HasUVs()) {
        for (size_t i = 0; i < faces.size(); ++i) {
            const FaceRec& rec = *faces[i];
            const int32_t src = rec.like != kNone ? rec.like : rec.keep;
            if (src == kNone) continue;
            std::vector<int32_t> srcLoops = from.FaceLoops(src);
            if (rec.also != kNone) for (int32_t l : from.FaceLoops(rec.also)) srcLoops.push_back(l);
            const std::vector<int32_t> loops = m->FaceLoops(static_cast<int32_t>(i));
            for (size_t k = 0; k < loops.size() && k < rec.handles.size(); ++k) {
                const VertRec& v = _verts[rec.handles[k]];
                float uv[2];
                bool found = false;
                if (v.old != kNone && v.co == PositionOf(from, v.old)) {
                    for (int32_t sl : srcLoops) {
                        if (from.Loops()[sl].v != v.old) continue;
                        uv[0] = from.Loops()[sl].uv[0];
                        uv[1] = from.Loops()[sl].uv[1];
                        found = true;
                        break;
                    }
                }
                if (!found) FaceValueAt<2>(from, src, v.co, [&](int32_t l) { return from.Loops()[l].uv; }, uv);
                m->SetLoopUV(loops[k], uv[0], uv[1]);
            }
        }
    }
    // Corner layers (MeshData CornerLayer) by the UVs' rule: an unmoved corner
    // of the face a new face is like keeps its value, any other takes the
    // value of the point under it on that face. A normal is renormalised; one
    // that comes out near zero (between unset corners) stays unset. A colour
    // stays within 0 to 1.
    for (const CornerLayer& old : from.CornerLayers()) {
        const int comps = CornerComponents(old.kind);
        CornerLayer& layer = m->EnsureCorners(old.kind);
        const auto at = [&](int32_t l) { return old.values.data() + static_cast<size_t>(l) * static_cast<size_t>(comps); };
        for (size_t i = 0; i < faces.size(); ++i) {
            const FaceRec& rec = *faces[i];
            const int32_t src = rec.like != kNone ? rec.like : rec.keep;
            if (src == kNone) continue;
            std::vector<int32_t> srcLoops = from.FaceLoops(src);
            if (rec.also != kNone) for (int32_t l : from.FaceLoops(rec.also)) srcLoops.push_back(l);
            const std::vector<int32_t> loops = m->FaceLoops(static_cast<int32_t>(i));
            for (size_t k = 0; k < loops.size() && k < rec.handles.size(); ++k) {
                const VertRec& v = _verts[rec.handles[k]];
                float value[4] = {0, 0, 0, 0};
                bool found = false;
                if (v.old != kNone && v.co == PositionOf(from, v.old)) {
                    for (int32_t sl : srcLoops) {
                        if (from.Loops()[sl].v != v.old) continue;
                        for (int c = 0; c < comps; ++c) value[c] = at(sl)[c];
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    if (comps == 4) FaceValueAt<4>(from, src, v.co, at, value);
                    else if (comps == 2) FaceValueAt<2>(from, src, v.co, at, value);
                    else FaceValueAt<3>(from, src, v.co, at, value);
                    if (old.kind == CornerKind::Normal) {
                        const double l = std::sqrt(double(value[0]) * value[0] + double(value[1]) * value[1] + double(value[2]) * value[2]);
                        for (int c = 0; c < 3; ++c) value[c] = l > 0.25 ? static_cast<float>(value[c] / l) : 0.0f;
                    }
                    // A point past the face's edge takes weights below zero.
                    if (old.kind == CornerKind::Colour) for (float& c : value) c = std::clamp(c, 0.0f, 1.0f);
                }
                float* dst = layer.values.data() + static_cast<size_t>(loops[k]) * static_cast<size_t>(comps);
                for (int c = 0; c < comps; ++c) dst[c] = value[c];
            }
        }
    }
    // The selection: faces bring their edges and corners, edges their ends.
    auto& verts = m->MutableVertices();
    for (size_t i = 0; i < faces.size(); ++i) {
        if (!faces[i]->selected) continue;
        outFaces[i].flags |= kSelected;
        for (int32_t l : m->FaceLoops(static_cast<int32_t>(i))) {
            verts[m->Loops()[l].v].flags |= kSelected;
            edges[m->Loops()[l].e].flags |= kSelected;
        }
    }
    for (const auto& pair : _edgeSel) {
        const int32_t a = indexOf[pair[0]], b = indexOf[pair[1]];
        if (a == kNone || b == kNone) continue;
        const int32_t e = m->FindEdge(a, b);
        if (e == kNone) continue;
        edges[e].flags |= kSelected;
        verts[a].flags |= kSelected;
        verts[b].flags |= kSelected;
    }
    m->ApplyPartVisibility();
    m->RebuildIdMaps();
    m->SetNextIds(nextV, nextE, nextF);
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    std::string why;
    if (!m->Validate(&why)) {
        error = "the result is not a valid mesh: " + why;
        return false;
    }
    for (const Vertex& v : m->Vertices()) if (v.id >= from.NextVertexId()) out.made.verts.push_back(v.id);
    for (const Edge& e : m->Edges()) if (e.id >= from.NextEdgeId()) out.made.edges.push_back(e.id);
    for (const mesh::Face& f : m->Faces()) if (f.id >= from.NextFaceId()) out.made.faces.push_back(f.id);
    std::sort(out.made.verts.begin(), out.made.verts.end());
    std::sort(out.made.edges.begin(), out.made.edges.end());
    std::sort(out.made.faces.begin(), out.made.faces.end());
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
