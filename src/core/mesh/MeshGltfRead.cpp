#include "mesh/MeshGltfRead.h"

#include "mesh/MeshGltf.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace magerie::mesh::gltf {

Mat4 Mul(const Mat4& a, const Mat4& b) {
    Mat4 r{};
    for (int c = 0; c < 4; ++c) {
        for (int row = 0; row < 4; ++row) {
            double s = 0;
            for (int k = 0; k < 4; ++k) s += a[static_cast<size_t>(k * 4 + row)] * b[static_cast<size_t>(c * 4 + k)];
            r[static_cast<size_t>(c * 4 + row)] = s;
        }
    }
    return r;
}

bool Numbers(const json::Value* v, size_t n, double* out) {
    if (!v || !v->IsArray() || v->AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& e = v->AsArray()[i];
        if (!e.IsNumber() || !std::isfinite(e.AsNumber())) return false;
        out[i] = e.AsNumber();
    }
    return true;
}

Mat4 FromTrs(const double t[3], const double q[4], const double s[3]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    return {(1 - 2 * (y * y + z * z)) * s[0], (2 * (x * y + z * w)) * s[0], (2 * (x * z - y * w)) * s[0], 0,
            (2 * (x * y - z * w)) * s[1], (1 - 2 * (x * x + z * z)) * s[1], (2 * (y * z + x * w)) * s[1], 0,
            (2 * (x * z + y * w)) * s[2], (2 * (y * z - x * w)) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
            t[0], t[1], t[2], 1};
}

// A node's own transform: its matrix, or translation * rotation * scale.
Mat4 Local(const json::Value& node) {
    Mat4 m = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    if (Numbers(node.Find("matrix"), 16, m.data())) return m;
    double t[3] = {0, 0, 0}, q[4] = {0, 0, 0, 1}, s[3] = {1, 1, 1};
    Numbers(node.Find("translation"), 3, t);
    Numbers(node.Find("rotation"), 4, q);
    Numbers(node.Find("scale"), 3, s);
    return FromTrs(t, q, s);
}

// Whether a node says it is shown: KHR_node_visibility's { visible } first
// (the Khronos extension; a hidden node hides its subtree), else a boolean
// extra an exporter wrote: visible_by_default, visible, or hidden.
bool NodeVisible(const json::Value& node) {
    if (const json::Value* ext = node.FindObject("extensions")) {
        if (const json::Value* k = ext->FindObject("KHR_node_visibility")) {
            if (const json::Value* v = k->Find("visible"); v && v->IsBool()) return v->AsBool();
        }
    }
    if (const json::Value* extras = node.FindObject("extras")) {
        for (const char* key : {"visible_by_default", "visible"}) {
            if (const json::Value* v = extras->Find(key); v && v->IsBool()) return v->AsBool();
        }
        if (const json::Value* v = extras->Find("hidden"); v && v->IsBool()) return !v->AsBool();
    }
    return true;
}

// The turn a matrix makes, its scale taken out, as x, y, z, w.
void TurnOf(const Mat4& m, double q[4]) {
    double r[3][3];
    for (int c = 0; c < 3; ++c) {
        const double length = std::sqrt(m[c * 4] * m[c * 4] + m[c * 4 + 1] * m[c * 4 + 1] + m[c * 4 + 2] * m[c * 4 + 2]);
        for (int row = 0; row < 3; ++row) r[row][c] = length > 1e-12 ? m[static_cast<size_t>(c * 4 + row)] / length : (row == c ? 1.0 : 0.0);
    }
    const double trace = r[0][0] + r[1][1] + r[2][2];
    if (trace > 0) {
        const double s = std::sqrt(trace + 1) * 2;
        q[3] = s / 4; q[0] = (r[2][1] - r[1][2]) / s; q[1] = (r[0][2] - r[2][0]) / s; q[2] = (r[1][0] - r[0][1]) / s;
    } else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) {
        const double s = std::sqrt(1 + r[0][0] - r[1][1] - r[2][2]) * 2;
        q[3] = (r[2][1] - r[1][2]) / s; q[0] = s / 4; q[1] = (r[0][1] + r[1][0]) / s; q[2] = (r[0][2] + r[2][0]) / s;
    } else if (r[1][1] > r[2][2]) {
        const double s = std::sqrt(1 + r[1][1] - r[0][0] - r[2][2]) * 2;
        q[3] = (r[0][2] - r[2][0]) / s; q[0] = (r[0][1] + r[1][0]) / s; q[1] = s / 4; q[2] = (r[1][2] + r[2][1]) / s;
    } else {
        const double s = std::sqrt(1 + r[2][2] - r[0][0] - r[1][1]) * 2;
        q[3] = (r[1][0] - r[0][1]) / s; q[0] = (r[0][2] + r[2][0]) / s; q[1] = (r[1][2] + r[2][1]) / s; q[2] = s / 4;
    }
    const double length = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (int k = 0; k < 4; ++k) q[k] = length > 1e-12 ? q[k] / length : (k == 3 ? 1.0 : 0.0);
}

// a then b as one turn: b * a.
void TurnTimes(const double b[4], const double a[4], double out[4]) {
    out[0] = b[3] * a[0] + b[0] * a[3] + b[1] * a[2] - b[2] * a[1];
    out[1] = b[3] * a[1] - b[0] * a[2] + b[1] * a[3] + b[2] * a[0];
    out[2] = b[3] * a[2] + b[0] * a[1] - b[1] * a[0] + b[2] * a[3];
    out[3] = b[3] * a[3] - b[0] * a[0] - b[1] * a[1] - b[2] * a[2];
}

void TurnPoint(const double q[4], const double p[3], double out[3]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    out[0] = (1 - 2 * (y * y + z * z)) * p[0] + 2 * (x * y - z * w) * p[1] + 2 * (x * z + y * w) * p[2];
    out[1] = 2 * (x * y + z * w) * p[0] + (1 - 2 * (x * x + z * z)) * p[1] + 2 * (y * z - x * w) * p[2];
    out[2] = 2 * (x * z - y * w) * p[0] + 2 * (y * z + x * w) * p[1] + (1 - 2 * (x * x + y * y)) * p[2];
}

GlbColours::GlbColours(GlbReader& r, const json::Value& attributes, size_t vertices) {
    const json::Value* index = attributes.Find("COLOR_0");
    if (!index || !index->IsNumber()) return;
    // Colours the reader cannot take leave the primitive unpainted: they
    // never fail the file, nor stand as its error.
    const std::string before = r.error;
    ok = r.Accessor(index->AsNumber(), "colours", view) && (view.components == 3 || view.components == 4) && view.count >= vertices &&
         (view.componentType == 5126 || ((view.componentType == 5121 || view.componentType == 5123) && view.normalized));
    r.error = before;
}

void GlbColours::At(size_t i, float out[4]) const {
    for (int k = 0; k < 4; ++k) {
        const double c = k < view.components ? GlbReader::Component(view, i, k) : 1.0;
        out[k] = std::isfinite(c) ? static_cast<float>(std::clamp(c, 0.0, 1.0)) : 1.0f;
    }
}

void GlbColours::Paint(MeshData& m, int32_t face, const size_t* at) const {
    if (!ok) return;
    CornerLayer& layer = m.EnsureCorners(CornerKind::Colour);
    const std::vector<int32_t> loops = m.FaceLoops(face);
    for (size_t k = 0; k < loops.size(); ++k) At(at[k], &layer.values[static_cast<size_t>(loops[k]) * 4]);
}

MaterialSlot SlotFromMaterial(const json::Value& material, size_t slot) {
    MaterialSlot out;
    out.name.clear();
    for (char ch : material.StringOr("name", "")) if (out.name.size() < 64) out.name += ch;
    if (out.name.empty()) out.name = "Material " + std::to_string(slot + 1);
    if (const json::Value* pbr = material.FindObject("pbrMetallicRoughness")) {
        double c[4] = {1, 1, 1, 1};
        if (Numbers(pbr->Find("baseColorFactor"), 4, c)) {
            for (int k = 0; k < 4; ++k) out.color[k] = std::isfinite(c[k]) ? static_cast<float>(std::clamp(c[k], 0.0, 1.0)) : 1.0f;
        }
    }
    const json::Value* mine = material.FindObject("extras") ? material.FindObject("extras")->FindObject("magerie") : nullptr;
    const std::string mode = material.StringOr("alphaMode", "OPAQUE");
    if (mode == "MASK") out.mode = SlotMode::AlphaTest;
    else if (mode == "BLEND") out.mode = mine && mine->BoolOr("additive", false) ? SlotMode::Additive : SlotMode::AlphaBlend;
    const double cutoff = material.NumberOr("alphaCutoff", 0.5);
    out.cutoff = std::isfinite(cutoff) ? static_cast<float>(std::clamp(cutoff, 0.0, 1.0)) : 0.5f;
    // Ours keeps a cutoff for a mode glTF gives none.
    if (mine && out.mode != SlotMode::AlphaTest) {
        const double kept = mine->NumberOr("cutoff", 0.5);
        if (std::isfinite(kept)) out.cutoff = static_cast<float>(std::clamp(kept, 0.0, 1.0));
    }
    out.twoSided = material.BoolOr("doubleSided", false);
    const json::Value* extensions = material.FindObject("extensions");
    out.unlit = extensions && extensions->FindObject("KHR_materials_unlit");
    return out;
}

float EncodedFromLinear(float linear) {
    const float c = std::clamp(linear, 0.0f, 1.0f);
    return c <= 0.0031308f ? c * 12.92f : 1.055f * std::pow(c, 1.0f / 2.4f) - 0.055f;
}

float LinearFromEncoded(float encoded) {
    const float c = std::clamp(encoded, 0.0f, 1.0f);
    return c <= 0.04045f ? c / 12.92f : std::pow((c + 0.055f) / 1.055f, 2.4f);
}

uint8_t WrapOf(double glWrap) {
    return glWrap == 33071 ? kWrapClamp : glWrap == 33648 ? kWrapMirror : kWrapRepeat;
}

// The file's two chunks: its JSON into `root`, and `r` set to read it.
bool OpenGlb(const uint8_t* bytes, size_t size, json::Value& root, GlbReader& r, std::string* why) {
    const auto fail = [&](const std::string& s) {
        if (why) *why = s;
        return false;
    };
    const auto u32 = [&](size_t at) {
        uint32_t v;
        std::memcpy(&v, bytes + at, 4);
        return v;
    };
    if (!bytes || size < 20 || u32(0) != 0x46546C67) return fail("not a .glb file (binary glTF)");
    if (u32(4) != 2) return fail("a .glb of glTF version " + std::to_string(u32(4)) + "; this reader takes version 2");
    const size_t jsonBytes = u32(12);
    if (u32(16) != 0x4E4F534A || jsonBytes > size - 20) return fail("a damaged .glb (its JSON chunk is missing or cut short)");
    if (!json::Parse(std::string_view(reinterpret_cast<const char*>(bytes + 20), jsonBytes), root) || !root.IsObject()) {
        return fail("a damaged .glb (its JSON does not parse)");
    }
    r.root = &root;
    const size_t binAt = 20 + jsonBytes;
    if (size >= binAt + 8 && u32(binAt + 4) == 0x004E4942) {
        const size_t binBytes = u32(binAt);
        if (binBytes > size - binAt - 8) return fail("a damaged .glb (its data chunk is cut short)");
        r.bin = bytes + binAt + 8;
        r.binSize = binBytes;
    }
    // An extension the file says it cannot be read without: refused by name
    // unless this reader takes it (one it merely uses is read around).
    if (const json::Value* required = root.FindArray("extensionsRequired")) {
        static const char* const kTaken[] = {"KHR_mesh_quantization", "EXT_mesh_gpu_instancing", "KHR_texture_transform", "KHR_node_visibility",
                                             "KHR_materials_unlit"};
        for (const json::Value& e : required->AsArray()) {
            if (!e.IsString()) continue;
            const std::string& name = e.AsString();
            if (std::find(std::begin(kTaken), std::end(kTaken), name) != std::end(kTaken)) continue;
            const char* what = name == "KHR_draco_mesh_compression" ? "Draco-compressed meshes"
                             : name == "EXT_meshopt_compression" || name == "KHR_meshopt_compression" ? "meshopt-compressed meshes"
                             : name == "KHR_texture_basisu" ? "KTX2 (Basis Universal) pictures"
                             : name == "EXT_texture_webp" ? "WebP pictures"
                             : nullptr;
            return fail(what ? std::string("the file needs ") + what + " (" + name + "), which Magerie does not read yet"
                             : "the file needs the glTF extension " + name + ", which Magerie does not read");
        }
    }
    return true;
}

} // namespace magerie::mesh::gltf
