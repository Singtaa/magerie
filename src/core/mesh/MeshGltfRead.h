#pragma once

// The .glb reader both glTF readers share (MeshGltfImport.cpp, a mesh;
// MeshGltfScene.cpp, a scene's node tree): the file's two chunks, its
// accessors, and the node transform helpers. Internal to mesh/.

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshGltf.h"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <string>

namespace magerie::mesh::gltf {

struct GlbReader {
    const json::Value* root = nullptr;
    const uint8_t* bin = nullptr;
    size_t binSize = 0;
    std::string error;

    bool Fail(const std::string& why) {
        if (error.empty()) error = why;
        return false;
    }

    const json::Value* At(const char* list, double index) const {
        const json::Value* a = root->FindArray(list);
        if (!a || !(index >= 0) || index >= static_cast<double>(a->AsArray().size())) return nullptr;
        return &a->AsArray()[static_cast<size_t>(index)];
    }

    struct View {
        const uint8_t* at = nullptr;
        size_t stride = 0;
        size_t count = 0;
        int componentType = 0;
        int components = 0;
        bool normalized = false;
    };

    static size_t ComponentBytes(int type) {
        switch (type) {
            case 5120: case 5121: return 1;
            case 5122: case 5123: return 2;
            case 5125: case 5126: return 4;
        }
        return 0;
    }

    // An accessor's bytes inside the file's own binary chunk.
    bool Accessor(double index, const char* what, View& out) {
        const json::Value* a = At("accessors", index);
        if (!a || !a->IsObject()) return Fail(std::string("the file's ") + what + " names a missing accessor");
        if (a->Find("sparse")) return Fail(std::string("the file's ") + what + " is a sparse accessor, which this reader does not take");
        const json::Value* bv = At("bufferViews", a->NumberOr("bufferView", -1));
        if (!bv || !bv->IsObject()) return Fail(std::string("the file's ") + what + " has no buffer view");
        if (bv->NumberOr("buffer", 0) != 0 || !bin) return Fail("the file keeps its data outside itself (a .gltf with a .bin, or a second buffer): save it as one .glb");
        const std::string type = a->StringOr("type", "");
        out.components = type == "SCALAR" ? 1 : type == "VEC2" ? 2 : type == "VEC3" ? 3 : type == "VEC4" ? 4 : type == "MAT4" ? 16 : 0;
        out.componentType = static_cast<int>(a->NumberOr("componentType", 0));
        out.normalized = a->BoolOr("normalized", false);
        const size_t each = ComponentBytes(out.componentType) * static_cast<size_t>(out.components);
        if (each == 0) return Fail(std::string("the file's ") + what + " has a type this reader does not take");
        const double count = a->NumberOr("count", 0);
        const double offset = bv->NumberOr("byteOffset", 0) + a->NumberOr("byteOffset", 0);
        const double stride = bv->NumberOr("byteStride", 0);
        if (!(count >= 0) || count > 16.0e6 || !(offset >= 0) || !(stride >= 0) || stride > 4096) return Fail(std::string("the file's ") + what + " has bad counts");
        out.count = static_cast<size_t>(count);
        out.stride = stride > 0 ? static_cast<size_t>(stride) : each;
        if (out.stride < each) return Fail(std::string("the file's ") + what + " has a stride under its size");
        const double end = out.count == 0 ? offset : offset + static_cast<double>(out.stride) * static_cast<double>(out.count - 1) + static_cast<double>(each);
        if (end > static_cast<double>(binSize)) return Fail(std::string("the file's ") + what + " runs past its data");
        out.at = bin + static_cast<size_t>(offset);
        return true;
    }

    static double Component(const View& v, size_t i, int k) {
        const uint8_t* p = v.at + i * v.stride + static_cast<size_t>(k) * ComponentBytes(v.componentType);
        switch (v.componentType) {
            case 5126: { float f; std::memcpy(&f, p, 4); return f; }
            case 5125: { uint32_t u; std::memcpy(&u, p, 4); return u; }
            case 5123: { uint16_t u; std::memcpy(&u, p, 2); return v.normalized ? u / 65535.0 : u; }
            case 5121: return v.normalized ? p[0] / 255.0 : p[0];
            case 5122: { int16_t s; std::memcpy(&s, p, 2); return v.normalized ? std::max(s / 32767.0, -1.0) : s; }
            case 5120: { const int8_t s = static_cast<int8_t>(p[0]); return v.normalized ? std::max(s / 127.0, -1.0) : s; }
        }
        return 0;
    }
};

// A primitive's painted colours (COLOR_0: RGB or RGBA, floats or normalized
// whole numbers), linear and straight as the file has them. `ok` false when it
// has none that fit its `vertices`: the primitive draws unpainted.
struct GlbColours {
    GlbReader::View view;
    bool ok = false;
    GlbColours(GlbReader& r, const json::Value& attributes, size_t vertices);
    // Vertex i's: clamped to 0..1, 1 where a value is not a number, alpha 1 for an RGB.
    void At(size_t i, float out[4]) const;
    // Onto a new face's corners, the file's vertices `at` in its corner order.
    void Paint(MeshData& m, int32_t face, const size_t* at) const;
};

using Mat4 = std::array<double, 16>;  // column-major

Mat4 Mul(const Mat4& a, const Mat4& b);
bool Numbers(const json::Value* v, size_t n, double* out);
Mat4 FromTrs(const double t[3], const double q[4], const double s[3]);
Mat4 Local(const json::Value& node);
bool NodeVisible(const json::Value& node);
void TurnOf(const Mat4& m, double q[4]);
void TurnTimes(const double b[4], const double a[4], double out[4]);
void TurnPoint(const double q[4], const double p[3], double out[3]);
bool OpenGlb(const uint8_t* bytes, size_t size, json::Value& root, GlbReader& r, std::string* why);
// A file material as a slot: its name (or "Material <slot + 1>"),
// baseColorFactor (linear here, as the file has it), alphaMode and cutoff,
// doubleSided, KHR_materials_unlit.
MaterialSlot SlotFromMaterial(const json::Value& material, size_t slot);

// A colour's component between glTF's linear light and the encoded (sRGB)
// value a mesh's slot holds and draws; held to 0..1.
float EncodedFromLinear(float linear);
float LinearFromEncoded(float encoded);
// A sampler's wrapS / wrapT (GL enum) as kWrapRepeat / kWrapClamp / kWrapMirror.
uint8_t WrapOf(double glWrap);

// A material's pictures by their textureInfo: baseColorTexture and
// emissiveTexture, null for none.
const json::Value* BaseTexture(const json::Value* material);
const json::Value* GlowTexture(const json::Value* material);
// emissiveFactor times KHR_materials_emissive_strength, linear. False for no glow.
bool GlowFactor(const json::Value* material, float out[3]);
// Which UV set a picture reads (texCoord, or its KHR_texture_transform's),
// and that transform as u' = a u + b v + c, v' = d u + e v + f in glTF's UV
// space (offset, rotation, scale: T R S). Null: the first set as it is.
struct UvRule {
    int set = 0;
    double m[6] = {1, 0, 0, 0, 1, 0};
    bool operator==(const UvRule& o) const { return set == o.set && std::equal(m, m + 6, o.m); }
};
UvRule UvRuleOf(const json::Value* textureInfo);
// The bytes of the picture a textureInfo names, when the file holds a PNG or
// JPEG, and its image index.
bool PictureOf(const GlbReader& r, const json::Value* textureInfo, GlbPicture& out, int32_t* image = nullptr);

} // namespace magerie::mesh::gltf
