// A .glb's node tree and one mesh at a time, for a Scene (GlbDocument,
// MeshGltf.h).

#include "mesh/MeshGltf.h"
#include "mesh/MeshGltfRead.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>

namespace magerie::mesh {

using namespace gltf;

// The node tree and per-mesh reads for a Scene (GlbDocument, MeshGltf.h).

namespace gltf {

const json::Value* BaseTexture(const json::Value* material) {
    const json::Value* pbr = material && material->IsObject() ? material->FindObject("pbrMetallicRoughness") : nullptr;
    return pbr ? pbr->FindObject("baseColorTexture") : nullptr;
}

const json::Value* GlowTexture(const json::Value* material) {
    return material && material->IsObject() ? material->FindObject("emissiveTexture") : nullptr;
}

bool GlowFactor(const json::Value* material, float out[3]) {
    double f[3] = {0, 0, 0};
    if (!material || !material->IsObject() || !Numbers(material->Find("emissiveFactor"), 3, f)) return false;
    const json::Value* ext = material->FindObject("extensions");
    const json::Value* bright = ext ? ext->FindObject("KHR_materials_emissive_strength") : nullptr;
    const double strength = bright ? bright->NumberOr("emissiveStrength", 1) : 1;
    for (int k = 0; k < 3; ++k) {
        const double v = f[k] * strength;
        out[k] = std::isfinite(v) ? static_cast<float>(std::clamp(v, 0.0, 1000.0)) : 0.0f;
    }
    return out[0] > 0 || out[1] > 0 || out[2] > 0;
}

UvRule UvRuleOf(const json::Value* base) {
    UvRule rule;
    if (!base) return rule;
    rule.set = static_cast<int>(base->NumberOr("texCoord", 0));
    const json::Value* ext = base->FindObject("extensions");
    const json::Value* t = ext ? ext->FindObject("KHR_texture_transform") : nullptr;
    if (!t) return rule;
    if (t->Find("texCoord")) rule.set = static_cast<int>(t->NumberOr("texCoord", rule.set));
    double offset[2] = {0, 0}, scale[2] = {1, 1};
    Numbers(t->Find("offset"), 2, offset);
    Numbers(t->Find("scale"), 2, scale);
    const double rot = t->NumberOr("rotation", 0), c = std::cos(rot), s = std::sin(rot);
    const double m[6] = {c * scale[0], s * scale[1], offset[0], -s * scale[0], c * scale[1], offset[1]};
    std::copy(m, m + 6, rule.m);
    return rule;
}

bool PictureOf(const GlbReader& r, const json::Value* info, GlbPicture& out, int32_t* imageOut) {
    const json::Value* texture = info ? r.At("textures", info->NumberOr("index", -1)) : nullptr;
    const double imageIndex = texture && texture->IsObject() ? texture->NumberOr("source", -1) : -1;
    const json::Value* image = r.At("images", imageIndex);
    const json::Value* view = image && image->IsObject() ? r.At("bufferViews", image->NumberOr("bufferView", -1)) : nullptr;
    if (!view || !view->IsObject() || view->NumberOr("buffer", 0) != 0 || !r.bin) return false;
    const double offset = view->NumberOr("byteOffset", 0), length = view->NumberOr("byteLength", 0);
    if (!(offset >= 0) || !(length >= 8) || offset + length > static_cast<double>(r.binSize)) return false;
    const uint8_t* at = r.bin + static_cast<size_t>(offset);
    // By what the bytes are, not what the file calls them.
    const bool png = at[0] == 0x89 && at[1] == 'P' && at[2] == 'N' && at[3] == 'G';
    const bool jpeg = at[0] == 0xFF && at[1] == 0xD8;
    if (!png && !jpeg) return false;
    out.extension = png ? "png" : "jpg";
    out.bytes.assign(at, at + static_cast<size_t>(length));
    if (imageOut) *imageOut = static_cast<int32_t>(imageIndex);
    return true;
}

} // namespace gltf

namespace {

// Whether a material's glow needs a layer of its own (MeshGltf.h).
bool GlowIsLayer(const json::Value* material) {
    float f[3];
    const json::Value* base = BaseTexture(material);
    const json::Value* glow = GlowTexture(material);
    return base && glow && GlowFactor(material, f) && !(UvRuleOf(base) == UvRuleOf(glow));
}

// A node's own transform as TRS: its matrix decomposed (glTF allows only
// decomposable ones), a mirror kept as a negative X scale.
void LocalTrs(const json::Value& node, double t[3], double q[4], double s[3]) {
    double m[16];
    if (Numbers(node.Find("matrix"), 16, m)) {
        Mat4 mm;
        std::copy(m, m + 16, mm.begin());
        for (int c = 0; c < 3; ++c) s[c] = std::sqrt(m[c * 4] * m[c * 4] + m[c * 4 + 1] * m[c * 4 + 1] + m[c * 4 + 2] * m[c * 4 + 2]);
        const double det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
        if (det < 0) {
            s[0] = -s[0];
            for (int row = 0; row < 3; ++row) mm[static_cast<size_t>(row)] = -mm[static_cast<size_t>(row)];
        }
        TurnOf(mm, q);
        for (int k = 0; k < 3; ++k) t[k] = m[12 + k];
        return;
    }
    Numbers(node.Find("translation"), 3, t);
    if (Numbers(node.Find("rotation"), 4, q)) {
        const double l = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
        if (l > 1e-12) for (int k = 0; k < 4; ++k) q[k] /= l;
        else { q[0] = q[1] = q[2] = 0; q[3] = 1; }
    }
    Numbers(node.Find("scale"), 3, s);
}

} // namespace

struct GlbDocument::Impl {
    json::Value root;
    GlbReader r;
    GlbTree tree;

    void WalkTree(double index, int32_t parent, int depth, size_t& budget) {
        if (depth > 64 || budget == 0) return;
        --budget;
        const json::Value* node = r.At("nodes", index);
        if (!node || !node->IsObject()) return;
        GlbTreeNode n;
        n.name = node->StringOr("name", "");
        if (n.name.size() > 256) n.name.resize(256);
        n.parent = parent;
        LocalTrs(*node, n.t, n.q, n.s);
        if (const json::Value* m = node->Find("mesh"); m && m->IsNumber()) n.mesh = static_cast<int32_t>(m->AsNumber());
        if (const json::Value* sk = node->Find("skin"); sk && sk->IsNumber()) n.skin = static_cast<int32_t>(sk->AsNumber());
        n.visible = NodeVisible(*node);
        n.camera = node->Find("camera") != nullptr;
        if (const json::Value* ext = node->FindObject("extensions")) {
            n.light = ext->FindObject("KHR_lights_punctual") != nullptr;
            if (const json::Value* inst = ext->FindObject("EXT_mesh_gpu_instancing"); inst && n.mesh >= 0) ReadInstances(*inst, n.instances);
        }
        const int32_t me = static_cast<int32_t>(tree.nodes.size());
        tree.nodes.push_back(std::move(n));
        if (const json::Value* kids = node->FindArray("children")) {
            for (const json::Value& k : kids->AsArray()) if (k.IsNumber()) WalkTree(k.AsNumber(), me, depth + 1, budget);
        }
    }

    // TRANSLATION, ROTATION and SCALE, each optional, as many as the first
    // one present has.
    void ReadInstances(const json::Value& inst, std::vector<float>& out) {
        const json::Value* attrs = inst.FindObject("attributes");
        if (!attrs) return;
        GlbReader::View v[3];
        bool has[3] = {false, false, false};
        size_t count = 0;
        const char* names[3] = {"TRANSLATION", "ROTATION", "SCALE"};
        const int comps[3] = {3, 4, 3};
        for (int a = 0; a < 3; ++a) {
            const json::Value* i = attrs->Find(names[a]);
            if (!i || !i->IsNumber() || !r.Accessor(i->AsNumber(), "instances", v[a]) || v[a].components != comps[a]) continue;
            has[a] = true;
            count = count ? std::min(count, v[a].count) : v[a].count;
        }
        out.reserve(count * 10);
        for (size_t i = 0; i < count; ++i) {
            float row[10] = {0, 0, 0, 0, 0, 0, 1, 1, 1, 1};
            if (has[0]) for (int k = 0; k < 3; ++k) row[k] = static_cast<float>(GlbReader::Component(v[0], i, k));
            if (has[1]) for (int k = 0; k < 4; ++k) row[3 + k] = static_cast<float>(GlbReader::Component(v[1], i, k));
            if (has[2]) for (int k = 0; k < 3; ++k) row[7 + k] = static_cast<float>(GlbReader::Component(v[2], i, k));
            bool finite = true;
            for (float f : row) finite = finite && std::isfinite(f);
            if (finite) out.insert(out.end(), row, row + 10);
        }
    }
};

bool OpensAsScene(const GlbTree& tree) {
    std::map<int32_t, int> uses;
    size_t meshNodes = 0;
    bool many = tree.roots > 1;
    for (const GlbTreeNode& n : tree.nodes) {
        if (n.skin >= 0) return false;
        if (n.light || n.camera || !n.instances.empty()) many = true;
        if (n.mesh >= 0) {
            ++meshNodes;
            if (++uses[n.mesh] > 1) many = true;
        }
    }
    return many || meshNodes > 64;
}

GlbDocument::GlbDocument() : _impl(std::make_unique<Impl>()) {}
GlbDocument::~GlbDocument() = default;

bool GlbDocument::Open(const uint8_t* bytes, size_t size, std::string* why) {
    _impl->tree = GlbTree{};
    if (!OpenGlb(bytes, size, _impl->root, _impl->r, why)) return false;
    if (const json::Value* meshes = _impl->root.FindArray("meshes")) {
        for (const json::Value& m : meshes->AsArray()) _impl->tree.meshNames.push_back(m.IsObject() ? m.StringOr("name", "") : "");
    }
    size_t budget = 1000000;
    if (const json::Value* scene = _impl->r.At("scenes", _impl->root.NumberOr("scene", 0)); scene && scene->IsObject()) {
        if (const json::Value* roots = scene->FindArray("nodes")) {
            for (const json::Value& n : roots->AsArray()) {
                if (!n.IsNumber()) continue;
                ++_impl->tree.roots;
                _impl->WalkTree(n.AsNumber(), -1, 0, budget);
            }
        }
    } else {
        // No scene: every mesh once, where it is, each a root.
        for (size_t i = 0; i < _impl->tree.meshNames.size(); ++i) {
            GlbTreeNode n;
            n.mesh = static_cast<int32_t>(i);
            n.name = _impl->tree.meshNames[i];
            _impl->tree.nodes.push_back(std::move(n));
            ++_impl->tree.roots;
        }
    }
    return true;
}

const GlbTree& GlbDocument::Tree() const { return _impl->tree; }

bool GlbDocument::ReadMesh(int32_t meshIndex, MeshData& out, std::vector<int32_t>& materials, uint32_t* trianglesOut, std::string* why) const {
    GlbReader& r = _impl->r;
    const auto fail = [&](const std::string& s) {
        if (why) *why = s;
        return false;
    };
    const json::Value* mesh = r.At("meshes", meshIndex);
    const json::Value* prims = mesh && mesh->IsObject() ? mesh->FindArray("primitives") : nullptr;
    if (!prims) return fail("the file names a mesh it does not have");
    MeshData m;
    materials.clear();
    using Weld = std::map<std::array<float, 3>, int32_t>;
    Weld weld, glowWeld;   // a glow layer's vertices are its own
    uint32_t triangles = 0;
    const auto addPrimitive = [&](const json::Value& prim, bool layer) {
        // Triangles, strips and fans; points and lines draw nothing here.
        const int mode = static_cast<int>(prim.NumberOr("mode", 4));
        if (!prim.IsObject() || mode < 4 || mode > 6) return true;
        const json::Value* attrs = prim.FindObject("attributes");
        const json::Value* posIndex = attrs ? attrs->Find("POSITION") : nullptr;
        if (!posIndex || !posIndex->IsNumber()) return true;
        GlbReader::View pos, uv, nor, idx;
        if (!r.Accessor(posIndex->AsNumber(), "positions", pos)) return fail(r.error);
        // Floats, or whole numbers under KHR_mesh_quantization (the node's
        // transform scales them back).
        if (pos.components != 3) return fail("the file's positions are not three numbers each");
        const int32_t materialIndex = static_cast<int32_t>(prim.NumberOr("material", -1));
        const json::Value* fileMaterial = r.At("materials", materialIndex);
        if (layer && !GlowIsLayer(fileMaterial)) return true;
        // The base picture's UVs, else the glow's (a flame with no base picture).
        const json::Value* baseTexture = BaseTexture(fileMaterial);
        const UvRule uvRule = UvRuleOf(baseTexture && !layer ? baseTexture : GlowTexture(fileMaterial));
        const json::Value* uvIndex = attrs->Find("TEXCOORD_" + std::to_string(uvRule.set));
        const bool hasUV = uvIndex && uvIndex->IsNumber() && r.Accessor(uvIndex->AsNumber(), "UVs", uv) && uv.components == 2 && uv.count >= pos.count;
        const json::Value* norIndex = attrs->Find("NORMAL");
        const bool hasNormal = norIndex && norIndex->IsNumber() && r.Accessor(norIndex->AsNumber(), "normals", nor) && nor.components == 3 &&
                               nor.count >= pos.count;
        const GlbColours colours(r, *attrs, pos.count);
        const json::Value* indices = prim.Find("indices");
        const bool indexed = indices && indices->IsNumber();
        if (indexed) {
            if (!r.Accessor(indices->AsNumber(), "indices", idx)) return fail(r.error);
            if (idx.components != 1 || (idx.componentType != 5121 && idx.componentType != 5123 && idx.componentType != 5125)) return fail("the file's indices are not whole numbers");
        }
        const int32_t material = layer ? GlowLayer(materialIndex) : materialIndex;
        auto slotAt = std::find(materials.begin(), materials.end(), material);
        if (slotAt == materials.end()) {
            if (materials.size() >= 65535) return true;
            materials.push_back(material);
            slotAt = materials.end() - 1;
        }
        const uint16_t slot = static_cast<uint16_t>(slotAt - materials.begin());
        Weld& welded = layer ? glowWeld : weld;
        std::vector<int32_t> vertOf(pos.count, kNone);
        const auto vert = [&](size_t i) {
            if (vertOf[i] != kNone) return vertOf[i];
            std::array<float, 3> co;
            for (int k = 0; k < 3; ++k) {
                co[static_cast<size_t>(k)] = static_cast<float>(GlbReader::Component(pos, i, k));
                if (!std::isfinite(co[static_cast<size_t>(k)])) return kNone;
            }
            auto found = welded.find(co);
            if (found == welded.end()) found = welded.emplace(co, m.AddVertex(co[0], co[1], co[2])).first;
            return vertOf[i] = found->second;
        };
        const size_t corners = indexed ? idx.count : pos.count;
        const auto cornerAt = [&](size_t c) { return indexed ? static_cast<size_t>(GlbReader::Component(idx, c, 0)) : c; };
        // The primitive's triangles as corner numbers (glTF 3.7.2.1: a
        // strip's odd triangles turn back to keep the winding).
        const size_t triangleCount = mode == 4 ? corners / 3 : corners >= 3 ? corners - 2 : 0;
        for (size_t tri = 0; tri < triangleCount; ++tri) {
            size_t c3[3];
            if (mode == 4) c3[0] = tri * 3, c3[1] = tri * 3 + 1, c3[2] = tri * 3 + 2;
            else if (mode == 5) c3[0] = tri, c3[1] = tri + 1 + tri % 2, c3[2] = tri + 2 - tri % 2;
            else c3[0] = tri + 1, c3[1] = tri + 2, c3[2] = 0;
            size_t at[3];
            for (size_t k = 0; k < 3; ++k) {
                at[k] = cornerAt(c3[k]);
                if (at[k] >= pos.count) return fail("the file's indices name a vertex it does not have");
            }
            const std::vector<int32_t> vs = {vert(at[0]), vert(at[1]), vert(at[2])};
            if (vs[0] == kNone || vs[1] == kNone || vs[2] == kNone) return fail("the file has a position that is not a number");
            float uvs[6] = {0, 0, 0, 0, 0, 0};
            if (hasUV) {
                for (size_t k = 0; k < 3; ++k) {
                    const double u0 = GlbReader::Component(uv, at[k], 0), v0 = GlbReader::Component(uv, at[k], 1);
                    const double* t = uvRule.m;
                    uvs[k * 2] = static_cast<float>(t[0] * u0 + t[1] * v0 + t[2]);
                    uvs[k * 2 + 1] = static_cast<float>(1.0 - (t[3] * u0 + t[4] * v0 + t[5]));
                    if (!std::isfinite(uvs[k * 2]) || !std::isfinite(uvs[k * 2 + 1])) return fail("the file has a UV that is not a number");
                }
            }
            uint8_t flags = 0;
            if (hasNormal) {
                for (size_t k = 1; k < 3 && !flags; ++k)
                    if (std::memcmp(nor.at + at[0] * nor.stride, nor.at + at[k] * nor.stride, 12) != 0) flags = kSmooth;
            }
            const int32_t face = m.AddFace(vs, flags, hasUV ? uvs : nullptr);
            if (face == kNone) continue;
            m.MutableFaces()[static_cast<size_t>(face)].material = slot;
            // A glow layer is light alone: the paint is on the material's own faces.
            if (!layer) colours.Paint(m, face, at);
            if (!layer) ++triangles;
        }
        return true;
    };
    for (const json::Value& prim : prims->AsArray()) {
        if (!addPrimitive(prim, false) || !addPrimitive(prim, true)) return false;
    }
    if (triangles == 0) return fail("the mesh has no triangles");
    m.SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    std::string reason;
    if (!m.Validate(&reason)) return fail("the mesh's triangles do not make a valid mesh: " + reason);
    if (trianglesOut) *trianglesOut = triangles;
    out = std::move(m);
    return true;
}

GlbLook GlbDocument::MaterialLook(int32_t materialIndex) const {
    GlbReader& r = _impl->r;
    GlbLook out;
    const bool layer = IsGlowLayer(materialIndex);
    if (layer) materialIndex = GlowLayer(materialIndex);
    const json::Value* material = r.At("materials", materialIndex);
    if (!material || !material->IsObject()) return out;
    out.slot = SlotFromMaterial(*material, static_cast<size_t>(materialIndex));
    if (layer) {
        // Only its light, over the faces the material draws.
        out.slot.mode = SlotMode::Additive;
        out.slot.unlit = true;
        for (int k = 0; k < 3; ++k) out.slot.color[k] = 0;
        out.slot.color[3] = 1;
    }
    if (layer || !GlowIsLayer(material)) GlowFactor(material, out.glow);
    const json::Value* base = layer ? nullptr : BaseTexture(material);
    const json::Value* info = base ? base : GlowTexture(material);
    const json::Value* texture = info ? r.At("textures", info->NumberOr("index", -1)) : nullptr;
    const json::Value* sampler = texture && texture->IsObject() ? r.At("samplers", texture->NumberOr("sampler", -1)) : nullptr;
    if (sampler && sampler->IsObject()) {
        out.wrap[0] = WrapOf(sampler->NumberOr("wrapS", 10497));
        out.wrap[1] = WrapOf(sampler->NumberOr("wrapT", 10497));
    }
    return out;
}

bool GlbDocument::MaterialPicture(int32_t materialIndex, GlbPicture& out, int32_t* imageOut) const {
    GlbReader& r = _impl->r;
    if (materialIndex < 0) return false;
    return PictureOf(r, BaseTexture(r.At("materials", materialIndex)), out, imageOut);
}

bool GlbDocument::GlowPicture(int32_t materialIndex, GlbPicture& out, int32_t* imageOut) const {
    GlbReader& r = _impl->r;
    const bool layer = IsGlowLayer(materialIndex);
    const json::Value* material = r.At("materials", layer ? GlowLayer(materialIndex) : materialIndex);
    float glow[3];
    if (!GlowFactor(material, glow) || (!layer && GlowIsLayer(material))) return false;
    return PictureOf(r, GlowTexture(material), out, imageOut);
}

} // namespace magerie::mesh
