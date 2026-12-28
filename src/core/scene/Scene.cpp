#include "scene/Scene.h"

#include "mesh/MeshDraw.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshGltfRead.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/Animate.h"
#include "mesh/anim/LivePose.h"
#include "mesh/anim/Pose.h"
#include "async/DecodedImage.h"
#include "renderer/IRenderer.h"
#include "renderer/libdeflate/libdeflate.h"
#include "scene/SceneInternal.h"
#include "scene/SceneView.h"

#include <algorithm>
#include <functional>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>

namespace magerie::scene {

namespace {

constexpr char kMagic[7] = {'M', 'G', 'S', 'C', 'E', 'N', 'E'};
constexpr size_t kHeaderBytes = 7 + 2 + 4;

} // namespace

Affine FromTrs(const Trs& p) {
    double x = p.q[0], y = p.q[1], z = p.q[2], w = p.q[3];
    const double len = std::sqrt(x * x + y * y + z * z + w * w);
    if (len > 0) { x /= len; y /= len; z /= len; w /= len; } else { x = y = z = 0; w = 1; }
    const double r[9] = {
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
    };
    Affine m;
    for (int c = 0; c < 3; ++c)
        for (int row = 0; row < 3; ++row) m[static_cast<size_t>(c * 3 + row)] = r[c * 3 + row] * p.s[c];
    m[9] = p.t[0];
    m[10] = p.t[1];
    m[11] = p.t[2];
    return m;
}

// a then b: b * a.
Affine Then(const Affine& b, const Affine& a) {
    Affine m;
    for (int c = 0; c < 4; ++c)
        for (int row = 0; row < 3; ++row) {
            double v = c == 3 ? b[static_cast<size_t>(9 + row)] : 0;
            for (int k = 0; k < 3; ++k) v += b[static_cast<size_t>(k * 3 + row)] * a[static_cast<size_t>(c * 3 + k)];
            m[static_cast<size_t>(c * 3 + row)] = v;
        }
    return m;
}

namespace {

std::array<float, kMeshInstanceFloats> ToFloats(const Affine& m) {
    std::array<float, kMeshInstanceFloats> f;
    for (size_t i = 0; i < f.size(); ++i) f[i] = static_cast<float>(m[i]);
    return f;
}

void BoxUnder(const Affine& m, const float lo[3], const float hi[3], double outLo[3], double outHi[3]) {
    for (int k = 0; k < 3; ++k) {
        outLo[k] = std::numeric_limits<double>::max();
        outHi[k] = std::numeric_limits<double>::lowest();
    }
    for (int corner = 0; corner < 8; ++corner) {
        const double p[3] = {(corner & 1) ? hi[0] : lo[0], (corner & 2) ? hi[1] : lo[1], (corner & 4) ? hi[2] : lo[2]};
        for (int r = 0; r < 3; ++r) {
            const double w = m[static_cast<size_t>(r)] * p[0] + m[static_cast<size_t>(3 + r)] * p[1] + m[static_cast<size_t>(6 + r)] * p[2] + m[static_cast<size_t>(9 + r)];
            outLo[r] = std::min(outLo[r], w);
            outHi[r] = std::max(outHi[r], w);
        }
    }
}

void Grow(bool& any, double lo[3], double hi[3], const double l[3], const double h[3]) {
    for (int k = 0; k < 3; ++k) {
        lo[k] = any ? std::min(lo[k], l[k]) : l[k];
        hi[k] = any ? std::max(hi[k], h[k]) : h[k];
    }
    any = true;
}

// The inverse of an affine map; false when it flattens space.
bool Invert(const Affine& m, Affine& out) {
    const double a = m[0], b = m[3], c = m[6], d = m[1], e = m[4], f = m[7], g = m[2], h = m[5], i = m[8];
    const double det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    if (!(std::fabs(det) > 1e-30)) return false;
    const double k = 1 / det;
    // Row-major inverse r, stored column-major.
    const double r[9] = {(e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k,
                         (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k,
                         (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k};
    for (int row = 0; row < 3; ++row)
        for (int col = 0; col < 3; ++col) out[static_cast<size_t>(col * 3 + row)] = r[row * 3 + col];
    for (int row = 0; row < 3; ++row) {
        double v = 0;
        for (int col = 0; col < 3; ++col) v -= out[static_cast<size_t>(col * 3 + row)] * m[static_cast<size_t>(9 + col)];
        out[static_cast<size_t>(9 + row)] = v;
    }
    return true;
}

// Slab test: where a ray enters a box, or -1.
double RayBox(const double o[3], const double d[3], const double lo[3], const double hi[3]) {
    double t0 = 0, t1 = std::numeric_limits<double>::max();
    for (int k = 0; k < 3; ++k) {
        if (std::fabs(d[k]) < 1e-300) {
            if (o[k] < lo[k] || o[k] > hi[k]) return -1;
            continue;
        }
        double a = (lo[k] - o[k]) / d[k], b = (hi[k] - o[k]) / d[k];
        if (a > b) std::swap(a, b);
        t0 = std::max(t0, a);
        t1 = std::min(t1, b);
        if (t0 > t1) return -1;
    }
    return t0;
}

// Moller-Trumbore, both faces: the ray's parameter, or -1. The edges hold a
// hair (kEdge) so a ray through a shared edge or corner hits a triangle there
// on every compiler: rounding can put u or v a few ulps below 0 on each of
// them (MSVC x64 at the ground's middle; clang arm64 fuses the multiply-adds
// and lands inside).
constexpr double kEdge = 1e-9;
double RayTriangle(const double o[3], const double d[3], const float* a, const float* b, const float* c) {
    const double e1[3] = {double(b[0]) - a[0], double(b[1]) - a[1], double(b[2]) - a[2]};
    const double e2[3] = {double(c[0]) - a[0], double(c[1]) - a[1], double(c[2]) - a[2]};
    const double p[3] = {d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]};
    const double det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (std::fabs(det) < 1e-18) return -1;
    const double inv = 1 / det;
    const double s[3] = {o[0] - a[0], o[1] - a[1], o[2] - a[2]};
    const double u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * inv;
    if (u < -kEdge || u > 1 + kEdge) return -1;
    const double q[3] = {s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]};
    const double v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv;
    if (v < -kEdge || u + v > 1 + kEdge) return -1;
    const double t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
    return t > 0 ? t : -1;
}

// The nearest hit of a ray (in the mesh's own space) on its shown faces.
double RayMesh(const mesh::MeshData& m, const double o[3], const double d[3]) {
    double best = -1;
    std::vector<uint32_t> tris;
    const auto& verts = m.Vertices();
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        if (m.Faces()[fi].flags & mesh::kHidden) continue;
        const std::vector<int32_t> fv = m.FaceVertices(static_cast<int32_t>(fi));
        tris.clear();
        mesh::FaceTriangles(m, static_cast<int32_t>(fi), tris);
        for (size_t t = 0; t + 2 < tris.size(); t += 3) {
            const double hit = RayTriangle(o, d, verts[static_cast<size_t>(fv[tris[t]])].co, verts[static_cast<size_t>(fv[tris[t + 1]])].co,
                                           verts[static_cast<size_t>(fv[tris[t + 2]])].co);
            if (hit > 0 && (best < 0 || hit < best)) best = hit;
        }
    }
    return best;
}

void PutU16(std::vector<uint8_t>& o, uint16_t v) { o.push_back(uint8_t(v)); o.push_back(uint8_t(v >> 8)); }
void PutU32(std::vector<uint8_t>& o, uint32_t v) { for (int k = 0; k < 4; ++k) o.push_back(uint8_t(v >> (8 * k))); }
void PutF32(std::vector<uint8_t>& o, float f) { uint32_t u; std::memcpy(&u, &f, 4); PutU32(o, u); }
void PutF64(std::vector<uint8_t>& o, double d) { uint64_t u; std::memcpy(&u, &d, 8); PutU32(o, uint32_t(u)); PutU32(o, uint32_t(u >> 32)); }
void PutLight(std::vector<uint8_t>& o, const LightObject& l) {
    o.push_back(static_cast<uint8_t>(l.kind));
    for (float f : l.color) PutF32(o, f);
    PutF32(o, l.strength);
    PutF32(o, l.reach);
    PutF32(o, l.cone);
    PutF32(o, l.softness);
    PutF32(o, l.flicker);
    PutU32(o, l.seed);
}

void PutLooks(std::vector<uint8_t>& o, const std::vector<Look>& looks) {
    PutU16(o, static_cast<uint16_t>(looks.size()));
    for (const Look& l : looks) {
        o.push_back(static_cast<uint8_t>(l.mode));
        o.push_back(static_cast<uint8_t>((l.twoSided ? 1 : 0) | (l.unlit ? 2 : 0)));
        o.push_back(l.wrap[0]);
        o.push_back(l.wrap[1]);
        PutF32(o, l.cutoff);
        for (float c : l.color) PutF32(o, c);
    }
}

// The looks' glow, after them (version 11).
void PutGlows(std::vector<uint8_t>& o, const std::vector<Look>& looks) {
    for (const Look& l : looks) {
        for (float g : l.glow) PutF32(o, g);
        PutU32(o, static_cast<uint32_t>(l.glowPicture));
    }
}

void PutName(std::vector<uint8_t>& o, const std::string& s) {
    const size_t n = std::min<size_t>(s.size(), 65535);
    PutU16(o, static_cast<uint16_t>(n));
    o.insert(o.end(), s.begin(), s.begin() + static_cast<long>(n));
}
void PutTrs(std::vector<uint8_t>& o, const Trs& p) {
    for (float f : p.t) PutF32(o, f);
    for (float f : p.q) PutF32(o, f);
    for (float f : p.s) PutF32(o, f);
}

struct Reader {
    const uint8_t* at;
    const uint8_t* end;
    bool ok = true;
    bool Need(size_t n) {
        if (!ok || static_cast<size_t>(end - at) < n) ok = false;
        return ok;
    }
    uint8_t U8() { if (!Need(1)) return 0; return *at++; }
    uint16_t U16() { if (!Need(2)) return 0; const uint16_t v = uint16_t(at[0] | (at[1] << 8)); at += 2; return v; }
    uint32_t U32() {
        if (!Need(4)) return 0;
        const uint32_t v = uint32_t(at[0]) | (uint32_t(at[1]) << 8) | (uint32_t(at[2]) << 16) | (uint32_t(at[3]) << 24);
        at += 4;
        return v;
    }
    float F32() { const uint32_t u = U32(); float f; std::memcpy(&f, &u, 4); if (!std::isfinite(f)) ok = false; return f; }
    double F64() {
        const uint64_t lo = U32(), hi = U32();
        const uint64_t u = lo | (hi << 32);
        double d;
        std::memcpy(&d, &u, 8);
        if (!std::isfinite(d)) ok = false;
        return d;
    }
    std::string Name() {
        const uint16_t n = U16();
        if (!Need(n)) return {};
        std::string s(reinterpret_cast<const char*>(at), n);
        at += n;
        return s;
    }
    // A look's mode past additive or wrap past mirror is damage.
    void ReadLooks(std::vector<Look>& looks) {
        const uint16_t n = U16();
        if (!Need(size_t(n) * 24)) return;
        looks.resize(n);
        for (Look& l : looks) {
            const uint8_t mode = U8(), flags = U8();
            l.wrap[0] = U8();
            l.wrap[1] = U8();
            if (mode > 3 || l.wrap[0] > kLookMirror || l.wrap[1] > kLookMirror) ok = false;
            l.mode = static_cast<LookMode>(mode);
            l.twoSided = (flags & 1) != 0;
            l.unlit = (flags & 2) != 0;
            l.cutoff = F32();
            for (float& c : l.color) c = F32();
        }
    }
    void ReadGlows(std::vector<Look>& looks) {
        for (Look& l : looks) {
            for (float& g : l.glow) {
                g = F32();
                if (g < 0) ok = false;
            }
            l.glowPicture = static_cast<int32_t>(U32());
        }
    }
    Trs ReadTrs() {
        Trs p;
        for (float& f : p.t) f = F32();
        for (float& f : p.q) f = F32();
        for (float& f : p.s) f = F32();
        return p;
    }
};

uint64_t Fnv(uint64_t h, const void* data, size_t n) {
    const auto* p = static_cast<const uint8_t*>(data);
    for (size_t i = 0; i < n; ++i) {
        h ^= p[i];
        h *= 1099511628211ull;
    }
    return h;
}

} // namespace

struct Scene::PrepareJob {
    uint64_t content = 0;
    std::vector<std::shared_ptr<const mesh::MeshData>> meshes;   // by source index
    std::vector<size_t> slots;                                     // by source index: 0 one surface
    std::vector<uint8_t> uvs;                                      // by source index: corners even with no UVs
    std::vector<std::vector<uint16_t>> again;                      // by source index: Source::glowOver
    std::vector<std::vector<uint8_t>> pictures;                    // their bytes
    Impl::Prepared made;
};

bool Look::operator==(const Look& o) const {
    return mode == o.mode && cutoff == o.cutoff && twoSided == o.twoSided && unlit == o.unlit && wrap[0] == o.wrap[0] && wrap[1] == o.wrap[1] &&
           own == o.own && coloured == o.coloured && std::equal(color, color + 4, o.color) && std::equal(glow, glow + 3, o.glow) && glowPicture == o.glowPicture;
}

Scene::Scene() : _impl(std::make_unique<Impl>()) {}
Scene::~Scene() = default;

void Scene::Changed(bool content) {
    ++_revision;
    if (!content) return;
    ++_contentRevision;
    // Sources may have moved or changed: pose again at the next View.
    _impl->posed.clear();
    _impl->needPose = !_blocks.empty();
    _impl->liveEpoch = 0;
}

void Scene::IndexObjects() {
    _impl->byId.clear();
    for (size_t i = 0; i < _objects.size(); ++i) _impl->byId[_objects[i].id] = i;
    _impl->sourceById.clear();
    for (size_t i = 0; i < _sources.size(); ++i) _impl->sourceById[_sources[i].id] = i;
    _impl->worldRevision = 0;
}

const Object* Scene::Find(uint32_t id) const {
    auto it = _impl->byId.find(id);
    return it == _impl->byId.end() ? nullptr : &_objects[it->second];
}

const Source* Scene::FindSource(uint32_t id) const {
    auto it = _impl->sourceById.find(id);
    return it == _impl->sourceById.end() ? nullptr : &_sources[it->second];
}

namespace {

// World matrices and shown state, objects parents first.
// A joint's world matrix in its mesh's space, by the parent's index and the
// joint's name; false for none (the object then hangs from the parent).
using JointOf = std::function<bool(size_t parent, const std::string& joint, Affine& out)>;
// A fired effect past its fire time: its parent's world as it was then.
using ReleasedOf = std::function<bool(size_t index, Affine& parent)>;

void Resolve(const std::vector<Object>& objects, const std::unordered_map<uint32_t, size_t>& byId, std::vector<Affine>& world, std::vector<uint8_t>& shown, const JointOf& jointOf = nullptr, const ReleasedOf& releasedOf = nullptr) {
    world.assign(objects.size(), Identity());
    shown.assign(objects.size(), 1);
    for (size_t i = 0; i < objects.size(); ++i) {
        const Object& o = objects[i];
        const Affine local = FromTrs(o.trs);
        auto parent = o.parent == kNoObject ? byId.end() : byId.find(o.parent);
        Affine released;
        if (releasedOf && o.kind == ObjectKind::Effect && o.effect.fire >= 0 && releasedOf(i, released)) {
            // Let go: where its parent had it at its fire time; its own eye.
            world[i] = Then(released, local);
            shown[i] = !o.hidden;
        } else if (parent != byId.end() && parent->second < i) {
            Affine joint;
            if (!o.joint.empty() && jointOf && jointOf(parent->second, o.joint, joint))
                world[i] = Then(Then(world[parent->second], joint), local);
            else
                world[i] = Then(world[parent->second], local);
            shown[i] = shown[parent->second] && !o.hidden;
        } else {
            world[i] = local;
            shown[i] = !o.hidden;
        }
    }
}

} // namespace

bool Scene::ShownInTree(uint32_t id) const {
    auto it = _impl->byId.find(id);
    if (it == _impl->byId.end()) return false;
    ResolveWorld();
    return _impl->shown[it->second] != 0;
}

bool Scene::SetHidden(uint32_t id, bool hidden) {
    auto it = _impl->byId.find(id);
    if (it == _impl->byId.end() || _objects[it->second].hidden == hidden) return false;
    _objects[it->second].hidden = hidden;
    Changed(false);
    return true;
}

void Scene::Placed(uint32_t id, std::vector<std::pair<uint32_t, std::array<float, kMeshInstanceFloats>>>& out) const {
    out.clear();
    ResolveWorld();
    // The object and everything under it (objects come parents first, so
    // one pass marks a subtree).
    std::vector<uint8_t> in(_objects.size(), 0);
    for (size_t i = 0; i < _objects.size(); ++i) {
        const Object& o = _objects[i];
        if (id == kNoObject || o.id == id) in[i] = 1;
        else if (o.parent != kNoObject) {
            auto p = _impl->byId.find(o.parent);
            if (p != _impl->byId.end() && p->second < i && in[p->second]) in[i] = 1;
        }
        if (!in[i] || !_impl->shown[i]) continue;
        if (o.kind == ObjectKind::Mesh)
            for (uint32_t part : o.sources) out.emplace_back(part, ToFloats(_impl->world[i]));
        if (o.kind == ObjectKind::Set) {
            for (const Placement& p : o.placements) {
                if (p.source >= o.sources.size()) continue;
                out.emplace_back(o.sources[p.source], ToFloats(Then(_impl->world[i], FromTrs(p.trs))));
            }
        }
    }
}

bool Scene::ObjectBounds(uint32_t id, double lo[3], double hi[3]) const {
    std::vector<std::pair<uint32_t, std::array<float, kMeshInstanceFloats>>> placed;
    Placed(id, placed);
    bool any = false;
    for (const auto& [sourceId, m] : placed) {
        const Source* s = FindSource(sourceId);
        if (!s || !s->mesh) continue;
        Affine a;
        for (size_t k = 0; k < a.size(); ++k) a[k] = m[k];
        double l[3], h[3];
        BoxUnder(a, s->lo, s->hi, l, h);
        Grow(any, lo, hi, l, h);
    }
    // An effect has no mesh: a metre's box where it stands (sized as it is),
    // so framing finds a scene that holds only a fireball.
    std::vector<uint8_t> in(_objects.size(), 0);
    for (size_t i = 0; i < _objects.size(); ++i) {
        const Object& o = _objects[i];
        if (id == kNoObject || o.id == id) in[i] = 1;
        else if (o.parent != kNoObject) {
            auto p = _impl->byId.find(o.parent);
            if (p != _impl->byId.end() && p->second < i && in[p->second]) in[i] = 1;
        }
        if (!in[i] || !_impl->shown[i] || o.kind != ObjectKind::Effect) continue;
        const Affine& w = _impl->world[i];
        const double half = 0.5 * std::sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
        double l[3], h[3];
        for (int k = 0; k < 3; ++k) {
            l[k] = w[9 + k] - half;
            h[k] = w[9 + k] + half;
        }
        Grow(any, lo, hi, l, h);
    }
    return any;
}

bool Scene::Bounds(double lo[3], double hi[3]) const { return ObjectBounds(kNoObject, lo, hi); }

uint64_t Scene::ShownTriangles() const {
    std::vector<std::pair<uint32_t, std::array<float, kMeshInstanceFloats>>> placed;
    Placed(kNoObject, placed);
    uint64_t n = 0;
    for (const auto& entry : placed)
        if (const Source* s = FindSource(entry.first); s && s->mesh) n += s->triangles;
    return n;
}

namespace {

// A source's slots: one, or as many as its pictures or looks name (the
// import keeps one when they all draw alike).
size_t SlotsOf(const Source& s) { return std::max<size_t>(1, std::max(s.pictures.size(), s.looks.size())); }
// One build a source, split by slot when it keeps several.
size_t SlotsToBuild(const Source& s) { return SlotsOf(s) > 1 ? SlotsOf(s) : 0; }
std::vector<MeshDrawList> ListsOf(const Source& s, const mesh::MeshData& m) { return SceneView::BuildSlots(m, SlotsToBuild(s), Glowing(s.glows), s.glowOver); }

// A look as the renderer draws a slot. The pass shades encoded colour (the
// picture as stored), so the factor's rgb goes in encoded too: a picture
// times a factor then reads as the file's linear product, and a plain
// factor as its colour on screen. Alpha is linear in both.
MeshSlotSpec SpecOf(const Look& l) {
    MeshSlotSpec spec;
    for (int k = 0; k < 3; ++k) spec.color[k] = mesh::gltf::EncodedFromLinear(l.color[k]);
    spec.color[3] = std::clamp(l.color[3], 0.0f, 1.0f);
    spec.mode = static_cast<MeshSlotMode>(l.mode);
    static_assert(static_cast<int>(MeshSlotMode::Additive) == static_cast<int>(LookMode::Additive), "a look's mode is the renderer's");
    spec.cutoff = l.cutoff;
    spec.twoSided = l.twoSided;
    spec.unlit = l.unlit;
    std::copy(l.glow, l.glow + 3, spec.glow);   // linear: the pass adds it as light
    spec.ownColor = l.own;
    spec.coloured = l.coloured;
    return spec;
}

} // namespace

bool Scene::RunPrepare(PrepareJob& job, IRenderer& decoder, ImportProgress* progress) {
    Impl::Prepared& made = job.made;
    if (progress) {
        progress->phase = 1;
        progress->done = 0;
        progress->total = static_cast<uint32_t>(job.meshes.size() + job.pictures.size());
    }
    const auto step = [&]() {
        if (!progress) return true;
        if (progress->cancel.load(std::memory_order_relaxed)) return false;
        progress->done.fetch_add(1, std::memory_order_relaxed);
        return true;
    };
    made.lists.assign(job.meshes.size(), {});
    for (size_t si = 0; si < job.meshes.size(); ++si) {
        if (!step()) return false;
        if (job.meshes[si]) made.lists[si] = SceneView::BuildSlots(*job.meshes[si], job.slots[si], job.uvs[si] != 0, job.again[si]);
    }
    made.pictures.assign(job.pictures.size(), {});
    for (size_t p = 0; p < job.pictures.size(); ++p) {
        if (!step()) return false;
        if (!job.pictures[p].empty()) made.pictures[p] = decoder.DecodeImageFromData(job.pictures[p].data(), job.pictures[p].size());
    }
    made.content = job.content;
    return true;
}

std::shared_ptr<Scene::PrepareJob> Scene::StartPrepare() {
    auto job = std::make_shared<PrepareJob>();
    job->content = _contentRevision;
    for (const Source& s : _sources) {
        job->meshes.push_back(s.mesh);
        job->slots.push_back(SlotsToBuild(s));
        job->uvs.push_back(Glowing(s.glows) ? 1 : 0);
        job->again.push_back(s.glowOver);
    }
    for (const Picture& p : _pictures) job->pictures.push_back(p.bytes);
    _impl->preparing = _contentRevision;
    return job;
}

bool Scene::TakePrepared(PrepareJob& job) {
    if (_impl->preparing != job.content) return false;   // dropped, or another landed first
    _impl->preparing = 0;
    if (job.content != _contentRevision || job.made.content != _contentRevision) return false;
    _impl->prepared = std::move(job.made);
    Changed(false);   // the viewports draw it now
    return true;
}

bool Scene::Preparing() const { return _impl->preparing != 0 && _impl->preparing == _contentRevision; }

void Scene::GiveUpPrepare() {
    if (_impl->preparing == 0) return;
    _impl->preparing = 0;
    Changed(false);
}

bool Scene::Prepare(IRenderer& decoder, ImportProgress* progress) {
    // A scene no one else holds: its pictures' bytes lent to the job, not copied.
    PrepareJob job;
    job.content = _contentRevision;
    for (const Source& s : _sources) {
        job.meshes.push_back(s.mesh);
        job.slots.push_back(SlotsToBuild(s));
        job.uvs.push_back(Glowing(s.glows) ? 1 : 0);
        job.again.push_back(s.glowOver);
    }
    for (Picture& p : _pictures) job.pictures.push_back(std::move(p.bytes));
    const bool ok = RunPrepare(job, decoder, progress);
    for (size_t p = 0; p < _pictures.size(); ++p) _pictures[p].bytes = std::move(job.pictures[p]);
    if (!ok) return false;
    _impl->prepared = std::move(job.made);
    return true;
}

void Scene::TakeFrom(Scene& other) {
    if (&other == this) return;
    _objects = std::move(other._objects);
    _sources = std::move(other._sources);
    _pictures = std::move(other._pictures);
    _nextObject = other._nextObject;
    _nextSource = other._nextSource;
    _nextPlacement = other._nextPlacement;
    _blocks = other._blocks;
    _time = other._time;
    _nextBlock = other._nextBlock;
    _keys = other._keys;
    _events = other._events;
    _fps = other._fps;
    _light = other._light;
    const bool ready = other._impl->prepared.content == other._contentRevision;
    _impl->prepared = ready ? std::move(other._impl->prepared) : Impl::Prepared{};
    other._objects.clear();
    other._sources.clear();
    other._pictures.clear();
    other._impl->prepared = Impl::Prepared{};
    other.IndexObjects();
    other.Changed(true);
    IndexObjects();
    Changed(true);
    if (ready) _impl->prepared.content = _contentRevision;
}

void Scene::ResolveWorld() const {
    if (_impl->worldRevision == _revision) return;
    Resolve(_objects, _impl->byId, _impl->world, _impl->shown, [this](size_t p, const std::string& j, Affine& m) { return JointAt(p, j, m.data()); },
            [this](size_t i, Affine& m) { return ReleasedParent(i, m.data()); });
    _impl->worldRevision = _revision;
}

bool Scene::World(uint32_t object, double out[12]) const {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end()) return false;
    ResolveWorld();
    std::copy(_impl->world[it->second].begin(), _impl->world[it->second].end(), out);
    return true;
}

bool Scene::Pose() {
    Impl& I = *_impl;
    bool any = false;
    for (const Object& o : _objects) {
        if (o.kind != ObjectKind::Mesh || o.sources.empty()) continue;
        if (std::none_of(_blocks.begin(), _blocks.end(), [&](const ClipBlock& b) { return b.object == o.id; })) continue;
        // Each part plays the block on its own rig (a Character's parts wear
        // one Skeleton, so they hold the same clips).
        for (uint32_t part : o.sources) {
            auto si = I.sourceById.find(part);
            if (si == I.sourceById.end()) continue;
            const Source& s = _sources[si->second];
            const mesh::Rig* rig = s.mesh ? s.mesh->GetRig() : nullptr;
            if (!rig) continue;
            mesh::anim::ClipLayer layers[2];
            const size_t count = LayersAt(_blocks, o.id, *rig, _time, layers);
            mesh::anim::PoseLayers(*rig, layers, count, I.poseWorld);
            mesh::anim::SkinInto(*s.mesh, I.poseWorld, I.positions);
            Impl::Posed& p = I.posed[si->second];
            if (p.from != s.mesh) {
                p.from = s.mesh;
                p.mesh = std::make_shared<mesh::MeshData>(*s.mesh);
            }
            p.mesh->SetPosedPositions(I.positions, s.mesh.get());
            p.lists = ListsOf(s, *p.mesh);
            p.joints = I.poseWorld;
            p.revision = ++I.poseRevision;
            any = true;
        }
    }
    if (any && std::any_of(_objects.begin(), _objects.end(), [](const Object& o) { return !o.joint.empty(); })) {
        // What hangs from a joint moves with the pose.
        ++I.jointRevision;
        I.worldRevision = 0;
    }
    return any;
}

size_t LayersAt(const std::vector<ClipBlock>& blocks, uint32_t object, const mesh::Rig& rig, double t, mesh::anim::ClipLayer layers[2]) {
    // Both ends are inclusive. At a shared boundary the later block wins.
    // A frame divided by fps can differ from start + length by one double step.
    const ClipBlock* now = nullptr;
    const ClipBlock* before = nullptr;
    for (const ClipBlock& b : blocks)
        if (b.object == object && b.start <= t && t <= std::nextafter(b.start + b.length, std::numeric_limits<double>::infinity())
            && (!now || b.start > now->start)) now = &b;
    if (!now) return 0;
    for (const ClipBlock& b : blocks)
        if (b.object == object && b.id != now->id && b.start < now->start && (!before || b.start > before->start)) before = &b;
    const auto atEnd = [t](const ClipBlock& b) { return t >= std::nextafter(b.start + b.length, 0.0); };
    const bool final = atEnd(*now);
    const double into = final ? now->length : t - now->start;
    const double w = now->blendIn > 0 && before ? std::min(1.0, into / now->blendIn) : 1.0;
    size_t count = 0;
    layers[count++] = {rig.FindClip(now->clip), into * now->speed, w, final};
    if (w < 1) {
        const bool held = atEnd(*before);
        const double elapsed = held ? before->length : t - before->start;
        layers[count++] = {rig.FindClip(before->clip), elapsed * before->speed, 1 - w, held};
    }
    return count;
}

bool Scene::PoseLive() {
    Impl& I = *_impl;
    bool any = false;
    for (size_t si = 0; si < _sources.size(); ++si) {
        const Source& s = _sources[si];
        if (!s.mesh || !s.mesh->GetRig()) continue;
        // A body a block plays is Pose's.
        bool played = false;
        for (const Object& o : _objects) {
            if (o.kind != ObjectKind::Mesh || std::find(o.sources.begin(), o.sources.end(), s.id) == o.sources.end()) continue;
            for (const ClipBlock& b : _blocks) played = played || b.object == o.id;
        }
        if (played) continue;
        // The live pose for the Rig the body wears now, else its kept pose.
        const mesh::anim::LivePose* pose = mesh::anim::ShowPose(s.mesh->WornFrom(), s.mesh->SharedRig());
        auto found = I.posed.find(si);
        if (!pose) {
            if (found == I.posed.end() || found->second.live == 0) continue;
            // The pose went: the rest again.
            found->second.lists = ListsOf(s, *s.mesh);
            found->second.joints.clear();
            found->second.live = 0;
            found->second.revision = ++I.poseRevision;
            any = true;
            continue;
        }
        if (found != I.posed.end() && found->second.from == s.mesh && found->second.live == pose->version) continue;
        mesh::anim::SkinInto(*s.mesh, pose->world, I.positions);
        Impl::Posed& p = I.posed[si];
        if (p.from != s.mesh) {
            p.from = s.mesh;
            p.mesh = std::make_shared<mesh::MeshData>(*s.mesh);
        }
        p.mesh->SetPosedPositions(I.positions, s.mesh.get());
        p.lists = ListsOf(s, *p.mesh);
        p.joints = pose->world;
        p.live = pose->version;
        p.revision = ++I.poseRevision;
        any = true;
    }
    if (any && std::any_of(_objects.begin(), _objects.end(), [](const Object& o) { return !o.joint.empty(); })) {
        ++I.jointRevision;
        I.worldRevision = 0;
    }
    return any;
}

bool Scene::JointAt(size_t index, const std::string& joint, double out[12]) const {
    Impl& I = *_impl;
    if (index >= _objects.size()) return false;
    const Object& o = _objects[index];
    if (o.kind != ObjectKind::Mesh) return false;
    // The first part whose rig has the joint (a Character's parts share one).
    auto si = I.sourceById.end();
    const mesh::Rig* rig = nullptr;
    int32_t j = -1;
    for (uint32_t part : o.sources) {
        auto found = I.sourceById.find(part);
        if (found == I.sourceById.end()) continue;
        const Source& candidate = _sources[found->second];
        const mesh::Rig* r = candidate.mesh ? candidate.mesh->GetRig() : nullptr;
        if (!r || r->JointIndex(joint) < 0) continue;
        si = found;
        rig = r;
        j = r->JointIndex(joint);
        break;
    }
    if (!rig) return false;
    const Source& s = _sources[si->second];
    const std::vector<double>* joints = nullptr;
    auto posed = I.posed.find(si->second);
    if (posed != I.posed.end() && posed->second.from == s.mesh && !posed->second.joints.empty()) {
        joints = &posed->second.joints;
    } else {
        Impl::Rest& r = I.rest[si->second];
        if (r.from != s.mesh) {
            r.from = s.mesh;
            mesh::anim::PoseLayers(*rig, nullptr, 0, r.joints);
        }
        joints = &r.joints;
    }
    const size_t at = static_cast<size_t>(j) * 16;
    if (joints->size() < at + 16) return false;
    const double* m = joints->data() + at;
    const size_t pick[12] = {0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14};
    for (size_t k = 0; k < 12; ++k) out[k] = m[pick[k]];
    return true;
}

bool Scene::SetParent(uint32_t object, uint32_t parent, const std::string& joint) {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end() || object == parent) return false;
    size_t parentIndex = 0;
    if (parent != kNoObject) {
        auto p = _impl->byId.find(parent);
        if (p == _impl->byId.end()) return false;
        parentIndex = p->second;
        // Not under the object itself.
        for (uint32_t up = parent; up != kNoObject;) {
            if (up == object) return false;
            auto u = _impl->byId.find(up);
            up = u == _impl->byId.end() ? kNoObject : _objects[u->second].parent;
        }
        double m[12];
        if (!joint.empty() && !JointAt(parentIndex, joint, m)) return false;
    } else if (!joint.empty()) {
        return false;
    }
    Object& o = _objects[it->second];
    o.parent = parent;
    o.joint = joint;
    // Parents first again: the moved object's subtree goes after its parent.
    std::vector<Object> sorted;
    sorted.reserve(_objects.size());
    std::vector<uint8_t> placed(_objects.size(), 0);
    std::function<void(size_t)> visit = [&](size_t i) {
        if (placed[i]) return;
        placed[i] = 1;
        sorted.push_back(_objects[i]);
        for (size_t k = 0; k < _objects.size(); ++k)
            if (!placed[k] && _objects[k].parent == _objects[i].id) visit(k);
    };
    for (size_t i = 0; i < _objects.size(); ++i)
        if (_objects[i].parent == kNoObject || _impl->byId.find(_objects[i].parent) == _impl->byId.end()) visit(i);
    for (size_t i = 0; i < _objects.size(); ++i) visit(i);
    _objects = std::move(sorted);
    IndexObjects();
    _impl->posed.clear();
    _impl->rest.clear();
    _impl->needPose = !_blocks.empty();
    Changed(false);
    return true;
}

bool Scene::SetTrs(uint32_t object, const Trs& trs) {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end()) return false;
    for (float v : trs.t) if (!std::isfinite(v)) return false;
    for (float v : trs.q) if (!std::isfinite(v)) return false;
    for (float v : trs.s) if (!std::isfinite(v)) return false;
    _objects[it->second].trs = trs;
    Changed(false);
    return true;
}

SceneView* Scene::View(IRenderer& renderer) {
    Impl& I = *_impl;
    if (I.needPose) {
        I.needPose = false;
        Pose();
    }
    if (I.liveEpoch != mesh::anim::LivePoseEpoch()) {
        I.liveEpoch = mesh::anim::LivePoseEpoch();
        PoseLive();
    }
    if (I.view && (I.renderer != &renderer || I.viewContent != _contentRevision)) I.view.reset();
    if (!I.view && Preparing()) return nullptr;   // a worker makes it: draw nothing meanwhile
    if (!I.view) {
        I.view = std::make_unique<SceneView>(renderer);
        I.renderer = &renderer;
        I.viewPose = 0;
        I.viewContent = _contentRevision;
        I.viewRevision = 0;
        I.pieces.assign(_sources.size(), {});
        // Made ahead (Prepare, on a worker), or made here.
        Impl::Prepared prepared = std::move(I.prepared);
        I.prepared = Impl::Prepared{};
        const bool ahead = prepared.content == _contentRevision && prepared.lists.size() == _sources.size();
        // One texture a picture, owned by the first piece on it, borrowed by the rest.
        std::vector<void*> textures(_pictures.size(), nullptr);
        std::vector<uint8_t> tried(_pictures.size(), 0);
        const auto textureOf = [&](size_t p) -> void* {
            if (tried[p]) return textures[p];
            tried[p] = 1;
            if (ahead && p < prepared.pictures.size()) {
                if (prepared.pictures[p].valid()) textures[p] = renderer.UploadTexture(prepared.pictures[p]);
                prepared.pictures[p] = DecodedImage{};   // its pixels go as soon as they are up
            } else if (!_pictures[p].bytes.empty()) {
                textures[p] = renderer.LoadImageFromData(_pictures[p].bytes.data(), _pictures[p].bytes.size());
            }
            return textures[p];
        };
        std::vector<uint8_t> owned(_pictures.size(), 0);
        for (size_t si = 0; si < _sources.size(); ++si) {
            const Source& s = _sources[si];
            if (!s.mesh) continue;
            const size_t slots = SlotsOf(s);
            std::vector<MeshDrawList> lists = ahead ? std::move(prepared.lists[si]) : ListsOf(s, *s.mesh);
            for (const MeshDrawList& list : lists) I.pieces[si].push_back(I.view->AddList(list));
            I.pieces[si].resize(slots, -1);
            lists.clear();
            for (size_t slot = 0; slot < slots; ++slot) {
                const int index = I.pieces[si][slot];
                if (index >= 0 && slot < s.looks.size() && s.looks[slot] != Look{}) I.view->SetSourceLook(index, SpecOf(s.looks[slot]));
                if (index >= 0 && s.wired && slot < s.albedos.size()) I.view->SetSourceAlbedo(index, s.albedos[slot]);
                if (index >= 0 && s.wired && slot < s.glows.size()) I.view->SetSourceGlowId(index, s.glows[slot]);
                if (index < 0) continue;
                const auto give = [&](int32_t pic, bool glow) {
                    if (pic < 0 || static_cast<size_t>(pic) >= _pictures.size()) return;
                    const size_t p = static_cast<size_t>(pic);
                    void* texture = textureOf(p);
                    if (!texture) return;
                    if (glow) I.view->SetSourceGlow(index, texture, !owned[p]);
                    else I.view->SetSourceTexture(index, texture, !owned[p]);
                    owned[p] = 1;
                };
                give(slot < s.pictures.size() ? s.pictures[slot] : -1, false);
                if (slot < s.looks.size() && s.looks[slot].Glows()) give(s.looks[slot].glowPicture, true);
            }
        }
        // A picture no piece took (its pieces had no faces): let it go.
        for (size_t p = 0; p < textures.size(); ++p)
            if (textures[p] && !owned[p]) renderer.ReleaseTexture(textures[p]);
        if (I.view->SourceCount() == 0 && !_sources.empty()) {
            // Nothing kept: the renderer has no scene pass.
            bool anyMesh = false;
            for (const Source& s : _sources) anyMesh = anyMesh || (s.mesh && s.triangles > 0);
            if (anyMesh) {
                I.view.reset();
                return nullptr;
            }
        }
    }
    if (I.viewRevision != _revision || I.viewJoints != I.jointRevision) {
        I.viewJoints = I.jointRevision;
        std::vector<std::pair<uint32_t, std::array<float, kMeshInstanceFloats>>> placed;
        Placed(kNoObject, placed);
        std::vector<float> rows;
        rows.reserve(placed.size() * 13);
        for (const auto& [sourceId, m] : placed) {
            auto si = I.sourceById.find(sourceId);
            if (si == I.sourceById.end()) continue;
            for (int piece : I.pieces[si->second]) {
                if (piece < 0) continue;
                rows.push_back(static_cast<float>(piece));
                rows.insert(rows.end(), m.begin(), m.end());
            }
        }
        I.view->ClearPlacements();
        I.view->PlaceMatrices(rows.data(), rows.size() / 13);
        I.viewRevision = _revision;
    }
    if (I.viewPose != I.poseRevision) {
        for (auto& [si, p] : I.posed) {
            if (p.revision <= I.viewPose || si >= I.pieces.size()) continue;
            for (size_t k = 0; k < p.lists.size() && k < I.pieces[si].size(); ++k)
                if (I.pieces[si][k] >= 0) I.view->ReplaceList(I.pieces[si][k], p.lists[k]);
        }
        I.viewPose = I.poseRevision;
    }
    return I.view.get();
}

void Scene::DropView() {
    Impl& I = *_impl;
    I.view.reset();
    I.renderer = nullptr;
    I.pieces.clear();
    I.prepared = Impl::Prepared{};
    I.preparing = 0;
    I.posed.clear();
    I.rest.clear();
    I.sims.clear();
    I.once.clear();
    I.positions = {};
    I.needPose = !_blocks.empty();
    I.liveEpoch = 0;
}

Hit Scene::Pick(const double origin[3], const double dir[3]) const {
    Hit best;
    ResolveWorld();
    auto test = [&](const Affine& m, const Source& s, uint32_t object, int32_t placement) {
        double lo[3], hi[3];
        BoxUnder(m, s.lo, s.hi, lo, hi);
        const double enter = RayBox(origin, dir, lo, hi);
        if (enter < 0 || (best.object != kNoObject && enter > best.distance)) return;
        Affine inv;
        if (!Invert(m, inv)) return;
        double o[3], d[3];
        for (int r = 0; r < 3; ++r) {
            o[r] = inv[static_cast<size_t>(9 + r)];
            d[r] = 0;
            for (int k = 0; k < 3; ++k) {
                o[r] += inv[static_cast<size_t>(k * 3 + r)] * origin[k];
                d[r] += inv[static_cast<size_t>(k * 3 + r)] * dir[k];
            }
        }
        const double t = RayMesh(*s.mesh, o, d);
        if (t > 0 && (best.object == kNoObject || t < best.distance)) {
            best.object = object;
            best.placement = placement;
            best.distance = t;
        }
    };
    for (size_t i = 0; i < _objects.size(); ++i) {
        const Object& o = _objects[i];
        if (!_impl->shown[i]) continue;
        if (o.kind == ObjectKind::Mesh) {
            for (uint32_t part : o.sources) {
                const Source* s = FindSource(part);
                if (s && s->mesh) test(_impl->world[i], *s, o.id, -1);
            }
        } else if (o.kind == ObjectKind::Set) {
            for (size_t p = 0; p < o.placements.size(); ++p) {
                const Placement& pl = o.placements[p];
                const Source* s = pl.source < o.sources.size() ? FindSource(o.sources[pl.source]) : nullptr;
                if (s && s->mesh) test(Then(_impl->world[i], FromTrs(pl.trs)), *s, o.id, static_cast<int32_t>(p));
            }
        }
    }
    return best;
}

// The timeline and the light as saved (version 7) and hashed: fps, the
// light, the clip blocks, the keys and the events.
void Scene::PutTimeline(std::vector<uint8_t>& o) const {
    PutF64(o, _fps);
    PutName(o, _light.preset);
    PutF32(o, _light.sunHeading);
    PutF32(o, _light.sunElevation);
    for (float f : _light.sunColor) PutF32(o, f);
    PutF32(o, _light.sunStrength);
    for (const float* c : {_light.skyLight, _light.groundLight, _light.zenith, _light.horizon, _light.below})
        for (int i = 0; i < 3; ++i) PutF32(o, c[i]);
    PutU32(o, _nextBlock);
    PutU32(o, static_cast<uint32_t>(_blocks.size()));
    for (const ClipBlock& b : _blocks) {
        PutU32(o, b.id);
        PutU32(o, b.object);
        PutName(o, b.clip);
        PutF64(o, b.start);
        PutF64(o, b.length);
        PutF64(o, b.speed);
        PutF64(o, b.blendIn);
    }
    PutU32(o, static_cast<uint32_t>(_keys.size()));
    for (const Key& k : _keys) {
        PutU32(o, k.object);
        o.push_back(static_cast<uint8_t>(k.field));
        PutF64(o, k.time);
        for (float f : k.value) PutF32(o, f);
        o.push_back(static_cast<uint8_t>(k.ease));
    }
    PutU32(o, static_cast<uint32_t>(_events.size()));
    for (const Event& e : _events) {
        PutName(o, e.name);
        PutF64(o, e.time);
    }
}

std::vector<uint8_t> Scene::Bytes() const {
    std::vector<uint8_t> body;
    PutU32(body, _nextObject);
    PutU32(body, _nextSource);
    PutU32(body, _nextPlacement);
    PutU32(body, static_cast<uint32_t>(std::count_if(_sources.begin(), _sources.end(), [](const Source& s) { return !s.wired; })));
    for (const Source& s : _sources) {
        if (s.wired) continue;   // its mesh comes from the wire
        PutU32(body, s.id);
        PutName(body, s.name);
        PutU32(body, s.triangles);
        PutU16(body, static_cast<uint16_t>(s.pictures.size()));
        for (int32_t p : s.pictures) PutU32(body, static_cast<uint32_t>(p));
        for (float f : s.lo) PutF32(body, f);
        for (float f : s.hi) PutF32(body, f);
        PutLooks(body, s.looks);
        PutGlows(body, s.looks);
    }
    PutU32(body, static_cast<uint32_t>(_pictures.size()));
    for (const Picture& p : _pictures) {
        body.push_back(static_cast<uint8_t>(std::min<size_t>(p.extension.size(), 255)));
        body.insert(body.end(), p.extension.begin(), p.extension.begin() + static_cast<long>(std::min<size_t>(p.extension.size(), 255)));
    }
    PutU32(body, static_cast<uint32_t>(_objects.size()));
    for (const Object& o : _objects) {
        PutU32(body, o.id);
        PutU32(body, o.parent);
        PutName(body, o.name);
        body.push_back(static_cast<uint8_t>(o.kind));
        body.push_back(o.hidden ? 1 : 0);
        PutName(body, o.port);
        PutName(body, o.joint);
        PutTrs(body, o.trs);
        const bool wired = !o.port.empty();
        PutU16(body, wired ? 0 : static_cast<uint16_t>(o.sources.size()));
        if (!wired)
            for (uint32_t s : o.sources) PutU32(body, s);
        PutU32(body, static_cast<uint32_t>(o.placements.size()));
        for (const Placement& p : o.placements) {
            PutU32(body, p.id);
            PutU16(body, p.source);
            PutTrs(body, p.trs);
        }
        if (o.kind == ObjectKind::Effect) {
            body.push_back(static_cast<uint8_t>(o.effect.kind));
            PutF32(body, o.effect.size);
            for (float f : o.effect.core) PutF32(body, f);
            for (float f : o.effect.edge) PutF32(body, f);
            PutF32(body, o.effect.trail);
            PutU32(body, o.effect.seed);
            PutF32(body, o.effect.light);
            PutF32(body, o.effect.lightReach);
            PutF64(body, o.effect.fire);
        }
        if (o.kind == ObjectKind::Light) PutLight(body, o.light);
    }
    PutTimeline(body);
    std::unique_ptr<libdeflate_compressor, decltype(&libdeflate_free_compressor)> compressor(libdeflate_alloc_compressor(6), libdeflate_free_compressor);
    if (!compressor) return {};
    std::vector<uint8_t> out(kMagic, kMagic + 7);
    PutU16(out, kSceneFormatVersion);
    PutU32(out, static_cast<uint32_t>(body.size()));
    const size_t bound = libdeflate_deflate_compress_bound(compressor.get(), body.size());
    out.resize(kHeaderBytes + bound);
    const size_t packed = libdeflate_deflate_compress(compressor.get(), body.data(), body.size(), out.data() + kHeaderBytes, bound);
    if (packed == 0) return {};
    out.resize(kHeaderBytes + packed);
    return out;
}

bool Scene::Load(const uint8_t* bytes, size_t size, std::string* why) {
    const auto fail = [&](const char* s) {
        if (why) *why = s;
        return false;
    };
    if (!bytes || size < kHeaderBytes || std::memcmp(bytes, kMagic, 7) != 0) return fail("not a .mscene file");
    const uint16_t version = uint16_t(bytes[7] | (bytes[8] << 8));
    if (version > kSceneFormatVersion) return fail("a .mscene from a newer Magerie");
    const uint32_t bodyBytes = uint32_t(bytes[9]) | (uint32_t(bytes[10]) << 8) | (uint32_t(bytes[11]) << 16) | (uint32_t(bytes[12]) << 24);
    if (bodyBytes > (1u << 30)) return fail("a damaged .mscene (its size)");
    std::vector<uint8_t> body(bodyBytes);
    std::unique_ptr<libdeflate_decompressor, decltype(&libdeflate_free_decompressor)> d(libdeflate_alloc_decompressor(), libdeflate_free_decompressor);
    size_t got = 0;
    if (!d || libdeflate_deflate_decompress(d.get(), bytes + kHeaderBytes, size - kHeaderBytes, body.data(), body.size(), &got) != LIBDEFLATE_SUCCESS ||
        got != bodyBytes) {
        return fail("a damaged .mscene (it does not inflate)");
    }
    Reader r{body.data(), body.data() + body.size()};
    const uint32_t nextObject = r.U32(), nextSource = r.U32(), nextPlacement = r.U32();
    std::vector<Source> sources(std::min<uint32_t>(r.U32(), 1u << 20));
    for (Source& s : sources) {
        s.id = r.U32();
        s.name = r.Name();
        s.triangles = r.U32();
        s.pictures.resize(r.U16());
        for (int32_t& p : s.pictures) p = static_cast<int32_t>(r.U32());
        for (float& f : s.lo) f = r.F32();
        for (float& f : s.hi) f = r.F32();
        if (version >= 2) r.ReadLooks(s.looks);
        if (version >= 11) r.ReadGlows(s.looks);
    }
    std::vector<Picture> pictures(std::min<uint32_t>(r.U32(), 1u << 20));
    for (Picture& p : pictures) {
        const uint8_t n = r.U8();
        if (r.Need(n)) {
            p.extension.assign(reinterpret_cast<const char*>(r.at), n);
            r.at += n;
        }
    }
    std::vector<Object> objects(std::min<uint32_t>(r.U32(), 1u << 24));
    for (Object& o : objects) {
        o.id = r.U32();
        o.parent = r.U32();
        o.name = r.Name();
        const uint8_t kind = r.U8();
        if (kind > 4 || (kind == 3 && version < 5) || (kind == 4 && version < 6)) r.ok = false;
        o.kind = static_cast<ObjectKind>(kind);
        o.hidden = (r.U8() & 1) != 0;
        if (version >= 3) o.port = r.Name();
        if (version >= 4) o.joint = r.Name();
        o.trs = r.ReadTrs();
        o.sources.resize(r.U16());
        for (uint32_t& s : o.sources) s = r.U32();
        const uint32_t n = r.U32();
        if (!r.Need(size_t(n) * 46)) break;
        o.placements.resize(n);
        for (Placement& p : o.placements) {
            p.id = r.U32();
            p.source = r.U16();
            p.trs = r.ReadTrs();
        }
        if (o.kind == ObjectKind::Effect) {
            const uint8_t ek = r.U8();
            if (ek > (version >= 9 ? 3 : 2)) r.ok = false;
            o.effect.kind = static_cast<EffectKind>(ek);
            o.effect.size = r.F32();
            for (float& f : o.effect.core) f = r.F32();
            for (float& f : o.effect.edge) f = r.F32();
            o.effect.trail = r.F32();
            o.effect.seed = r.U32();
            if (version >= 6) {
                o.effect.light = r.F32();
                o.effect.lightReach = r.F32();
            }
            if (version >= 10) {
                o.effect.fire = r.F64();
                if (!std::isfinite(o.effect.fire)) r.ok = false;
                if (o.effect.fire < 0) o.effect.fire = -1;
            }
        }
        if (o.kind == ObjectKind::Light) {
            const uint8_t lk = r.U8();
            if (lk > 1) r.ok = false;
            o.light.kind = static_cast<LightKind>(lk);
            for (float& f : o.light.color) f = r.F32();
            o.light.strength = r.F32();
            o.light.reach = r.F32();
            o.light.cone = r.F32();
            o.light.softness = r.F32();
            o.light.flicker = r.F32();
            o.light.seed = r.U32();
            if (!FiniteLight(o.light)) r.ok = false;
        }
    }
    // The timeline and the light (version 7); older files start with none, at 30 fps, in the studio light.
    double fps = 30;
    SceneLight light;
    uint32_t nextBlock = 1;
    std::vector<ClipBlock> blocks;
    std::vector<Key> keys;
    std::vector<Event> events;
    if (version >= 7 && r.ok) {
        fps = r.F64();
        if (!(fps > 0) || fps > 1000) r.ok = false;
        light.preset = r.Name();
        light.sunHeading = r.F32();
        light.sunElevation = r.F32();
        for (float& f : light.sunColor) f = r.F32();
        light.sunStrength = r.F32();
        for (float* c : {light.skyLight, light.groundLight, light.zenith, light.horizon, light.below})
            for (int i = 0; i < 3; ++i) c[i] = r.F32();
        nextBlock = r.U32();
        const uint32_t nb = r.U32();
        if (r.Need(size_t(nb) * 42)) blocks.resize(nb);
        for (ClipBlock& b : blocks) {
            b.id = r.U32();
            b.object = r.U32();
            b.clip = r.Name();
            b.start = r.F64();
            b.length = r.F64();
            b.speed = r.F64();
            b.blendIn = r.F64();
        }
        const uint32_t nk = r.U32();
        if (r.Need(size_t(nk) * 26)) keys.resize(nk);
        for (Key& k : keys) {
            k.object = r.U32();
            const uint8_t field = r.U8();
            k.time = r.F64();
            for (float& f : k.value) f = r.F32();
            const uint8_t ease = r.U8();
            if (field >= kKeyFields || (field == static_cast<uint8_t>(KeyField::Turn) && version < 8) || ease > 2) r.ok = false;
            k.field = static_cast<KeyField>(field);
            k.ease = static_cast<KeyEase>(ease);
        }
        const uint32_t ne = r.U32();
        if (r.Need(size_t(ne) * 10)) events.resize(ne);
        for (Event& e : events) {
            e.name = r.Name();
            e.time = r.F64();
        }
    }
    if (!r.ok) return fail("a damaged .mscene (it ends early or holds a number that is not one)");
    for (const Source& s : sources) {
        for (int32_t p : s.pictures)
            if (p < -1 || p >= static_cast<int32_t>(pictures.size())) return fail("a damaged .mscene (a picture out of range)");
        for (const Look& l : s.looks)
            if (l.glowPicture < -1 || l.glowPicture >= static_cast<int32_t>(pictures.size())) return fail("a damaged .mscene (a picture out of range)");
    }
    _objects = std::move(objects);
    _sources = std::move(sources);
    _pictures = std::move(pictures);
    _nextObject = nextObject;
    _nextSource = nextSource;
    _nextPlacement = nextPlacement;
    _fps = fps;
    _light = light;
    _nextBlock = std::max(nextBlock, 1u);
    _blocks = std::move(blocks);
    _keys = std::move(keys);
    _events = std::move(events);
    _time = 0;
    IndexObjects();
    Changed(true);
    // At time 0: keyed fields take their values; bodies pose at the next View.
    ApplyKeys();
    return true;
}

bool Scene::LoadSource(uint32_t sourceId, const uint8_t* bytes, size_t size, std::string* why) {
    auto it = _impl->sourceById.find(sourceId);
    if (it == _impl->sourceById.end()) {
        if (why) *why = "the scene has no such source";
        return false;
    }
    auto m = std::make_shared<mesh::MeshData>();
    if (!mesh::Deserialize(bytes, size, *m, why)) return false;
    _sources[it->second].mesh = std::move(m);
    Changed(true);
    return true;
}

bool Scene::LoadPicture(uint32_t index, const uint8_t* bytes, size_t size) {
    if (index >= _pictures.size() || !bytes || size == 0) return false;
    _pictures[index].bytes.assign(bytes, bytes + size);
    Changed(true);
    return true;
}

void Scene::CopyFrom(const Scene& other) {
    if (&other == this) return;
    _objects = other._objects;
    _sources = other._sources;
    _pictures = other._pictures;
    _nextObject = other._nextObject;
    _nextSource = other._nextSource;
    _nextPlacement = other._nextPlacement;
    _blocks = other._blocks;
    _time = other._time;
    _nextBlock = other._nextBlock;
    _keys = other._keys;
    _events = other._events;
    _fps = other._fps;
    _light = other._light;
    IndexObjects();
    Changed(true);
}

EditState Scene::Capture() const {
    EditState s;
    s.objects = _objects;
    s.blocks = _blocks;
    s.keys = _keys;
    s.events = _events;
    s.fps = _fps;
    s.light = _light;
    s.nextObject = _nextObject;
    s.nextPlacement = _nextPlacement;
    s.nextBlock = _nextBlock;
    s.content = _contentRevision;
    s.time = _time;
    return s;
}

bool Scene::Restore(const EditState& s) {
    if (s.content != _contentRevision) return false;
    // An object left with no block draws its mesh as it is again (as RemoveClipBlock).
    bool unposed = false;
    for (const ClipBlock& b : _blocks) {
        if (std::any_of(s.blocks.begin(), s.blocks.end(), [&](const ClipBlock& o) { return o.object == b.object; })) continue;
        if (const Object* o = Find(b.object))
            for (uint32_t sid : o->sources) {
                auto si = _impl->sourceById.find(sid);
                if (si != _impl->sourceById.end()) _impl->posed.erase(si->second);
            }
        unposed = true;
    }
    if (unposed) {
        _impl->viewPose = 0;
        _impl->view.reset();
    }
    _objects = s.objects;
    _blocks = s.blocks;
    _keys = s.keys;
    _events = s.events;
    _fps = s.fps;
    _light = s.light;
    _nextObject = s.nextObject;
    _nextPlacement = s.nextPlacement;
    _nextBlock = s.nextBlock;
    IndexObjects();
    // At the capture's time the objects are as they were, an unkeyed set on
    // a keyed field included; at another (a scrub since) keys rule there.
    if (s.time != _time) ApplyKeys();
    Pose();
    Changed(false);
    return true;
}

std::vector<uint8_t> Scene::SourceBytes(uint32_t sourceId) const {
    const Source* s = FindSource(sourceId);
    return s && s->mesh ? mesh::Serialize(*s->mesh) : std::vector<uint8_t>{};
}

std::string Scene::Hash() const {
    // The saved tables (the eye included: a scene's look is content here),
    // then each source's mesh hash.
    uint64_t h = 1469598103934665603ull;
    std::vector<uint8_t> tables;
    for (const Object& o : _objects) {
        PutU32(tables, o.id);
        PutU32(tables, o.parent);
        PutName(tables, o.name);
        tables.push_back(static_cast<uint8_t>(o.kind));
        tables.push_back(o.hidden ? 1 : 0);
        if (o.kind == ObjectKind::Effect) {
            tables.push_back(static_cast<uint8_t>(o.effect.kind));
            PutF32(tables, o.effect.size);
            for (float f : o.effect.core) PutF32(tables, f);
            for (float f : o.effect.edge) PutF32(tables, f);
            PutF32(tables, o.effect.trail);
            PutU32(tables, o.effect.seed);
            PutF32(tables, o.effect.light);
            PutF32(tables, o.effect.lightReach);
            // Only when fired: an unfired scene hashes as before.
            if (o.effect.fire >= 0) PutF64(tables, o.effect.fire);
        }
        if (o.kind == ObjectKind::Light) PutLight(tables, o.light);
        PutName(tables, o.port);
        // TRS to 1e-5, as the mesh hash quantises positions.
        auto q = [&](float f) { PutU32(tables, static_cast<uint32_t>(static_cast<int64_t>(std::llround(double(f) * 1e5)))); };
        auto trs = [&](const Trs& p) { for (float f : p.t) q(f); for (float f : p.q) q(f); for (float f : p.s) q(f); };
        trs(o.trs);
        for (uint32_t s : o.sources) PutU32(tables, s);
        for (const Placement& p : o.placements) {
            PutU32(tables, p.id);
            PutU16(tables, p.source);
            trs(p.trs);
        }
    }
    PutTimeline(tables);
    h = Fnv(h, tables.data(), tables.size());
    for (const Source& s : _sources) {
        if (s.wired) continue;   // the Mesh node's content, not the scene's
        const std::string mh = s.mesh ? mesh::ContentHash(*s.mesh) : std::string("-");
        h = Fnv(h, &s.id, 4);
        h = Fnv(h, mh.data(), mh.size());
        std::vector<uint8_t> looks;
        PutLooks(looks, s.looks);
        // Only when one glows, so a scene without keeps its hash.
        if (std::any_of(s.looks.begin(), s.looks.end(), [](const Look& l) { return l.Glows(); })) PutGlows(looks, s.looks);
        h = Fnv(h, looks.data(), looks.size());
    }
    for (const Picture& p : _pictures) h = Fnv(h, p.bytes.data(), p.bytes.size());
    char buf[17];
    std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(h));
    return buf;
}

std::string SceneRegistry::Create() {
    std::string id = "scene_" + std::to_string(_next++);
    _scenes.emplace(id, std::make_unique<Scene>());
    return id;
}

Scene* SceneRegistry::Get(const std::string& id) const {
    auto it = _scenes.find(id);
    return it == _scenes.end() ? nullptr : it->second.get();
}

bool SceneRegistry::Release(const std::string& id) {
    for (auto it = _nodeScene.begin(); it != _nodeScene.end();) it = it->second == id ? _nodeScene.erase(it) : std::next(it);
    return _scenes.erase(id) > 0;
}

void SceneRegistry::BindNode(const std::string& sceneId, const std::string& nodeId) { _nodeScene[nodeId] = sceneId; }

Scene* SceneRegistry::ForNode(const std::string& nodeId) const {
    auto it = _nodeScene.find(nodeId);
    return it == _nodeScene.end() ? nullptr : Get(it->second);
}

} // namespace magerie::scene
