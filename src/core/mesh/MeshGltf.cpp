#include "mesh/MeshGltf.h"
#include "mesh/MeshGltfRead.h"

#include "json/Json.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <unordered_map>

namespace magerie::mesh {

using namespace gltf;

namespace {

// A float as JSON reads it back to the same float.
std::string Num(float v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.9g", static_cast<double>(v));
    return buf;
}

std::string Quote(const std::string& s) {
    std::string out = "\"";
    for (unsigned char ch : s) {
        if (ch == '"' || ch == '\\') {
            out += '\\';
            out += static_cast<char>(ch);
        } else if (ch < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", ch);
            out += buf;
        } else {
            out += static_cast<char>(ch);
        }
    }
    return out + "\"";
}

void PutU32(std::vector<uint8_t>& out, uint32_t v) {
    for (int i = 0; i < 4; ++i) out.push_back(static_cast<uint8_t>(v >> (8 * i)));
}

void Pad4(std::vector<uint8_t>& out, uint8_t with) {
    while (out.size() % 4) out.push_back(with);
}

struct Corner {
    uint32_t bits[13];  // position, normal, UV, the vertex it is when skinned, painted colour
    bool operator<(const Corner& o) const { return std::memcmp(bits, o.bits, sizeof(bits)) < 0; }
};

void PutFloat(std::vector<uint8_t>& out, float f) {
    uint32_t bits;
    std::memcpy(&bits, &f, 4);
    PutU32(out, bits);
}

// A track's key at frame a blended toward frame b: a place in a line, a
// rotation the short way round.
void Between(const std::vector<float>& keys, size_t width, uint32_t a, uint32_t b, double t, double out[4]) {
    const float* p = &keys[static_cast<size_t>(a) * width];
    const float* q = &keys[static_cast<size_t>(b) * width];
    if (width == 3) {
        for (int k = 0; k < 3; ++k) out[k] = p[k] + (q[k] - p[k]) * t;
        return;
    }
    double dot = 0;
    for (int k = 0; k < 4; ++k) dot += static_cast<double>(p[k]) * q[k];
    dot = std::min(1.0, std::max(-1.0, dot));
    const double angle = std::acos(dot), s = std::sin(angle);
    const double wa = s > 1e-6 ? std::sin((1 - t) * angle) / s : 1 - t;
    const double wb = s > 1e-6 ? std::sin(t * angle) / s : t;
    for (int k = 0; k < 4; ++k) out[k] = wa * p[k] + wb * q[k];
}

// The frames of a track worth writing: all of them, or with `thin` above 0
// only those the kept ones either side do not give back.
std::vector<uint32_t> KeptFrames(const std::vector<float>& keys, size_t width, uint32_t frames, double thin) {
    std::vector<uint32_t> kept;
    if (!(thin > 0) || frames <= 2) {
        for (uint32_t f = 0; f < frames; ++f) kept.push_back(f);
        return kept;
    }
    const auto fits = [&](uint32_t a, uint32_t b) {
        for (uint32_t mid = a + 1; mid < b; ++mid) {
            double at[4];
            Between(keys, width, a, b, static_cast<double>(mid - a) / (b - a), at);
            for (size_t k = 0; k < width; ++k) {
                if (std::fabs(at[k] - keys[static_cast<size_t>(mid) * width + k]) > thin) return false;
            }
        }
        return true;
    };
    // A joint that holds still for the whole clip is the common case.
    bool still = true;
    for (uint32_t f = 1; still && f < frames; ++f) {
        for (size_t k = 0; k < width; ++k) still = still && std::fabs(keys[static_cast<size_t>(f) * width + k] - keys[k]) <= thin;
    }
    if (still) return {0, frames - 1};
    // Else each kept key reaches as far as it can, up to a span that keeps
    // the search short.
    constexpr uint32_t kSpan = 256;
    kept.push_back(0);
    uint32_t anchor = 0;
    while (anchor < frames - 1) {
        uint32_t end = anchor + 1;
        while (end + 1 < frames && end + 1 - anchor <= kSpan && fits(anchor, end + 1)) ++end;
        kept.push_back(end);
        anchor = end;
    }
    return kept;
}

} // namespace

std::vector<uint8_t> WriteGlb(const MeshData& mesh, const std::string& name, GlbFacts* facts, std::string* why,
                              const std::vector<uint8_t>* albedoPng, const GlbOptions* options) {
    const Rig* rig = mesh.GetRig();
    const bool skinned = rig && !rig->joints.empty() && mesh.HasWeights();
    uint32_t unweighted = 0;
    if (skinned) {
        for (const VertexWeights& w : mesh.Weights()) {
            if (!(w.weight[0] > 0)) ++unweighted;
            for (int k = 0; k < 4; ++k) {
                if (w.weight[k] > 0 && w.joint[k] >= rig->joints.size()) {
                    if (why) *why = "a vertex's weights name joint " + std::to_string(w.joint[k]) + ", and the skeleton has " + std::to_string(rig->joints.size());
                    return {};
                }
            }
        }
    }
    MeshDrawList list;
    BuildSurface(mesh, nullptr, list, true);
    if (list.triangles.empty()) {
        if (why) *why = "the mesh has no faces to write";
        return {};
    }

    // The surface holds every face's corners in face order, so the corners'
    // UVs line up with it. glTF's v runs down from the picture's top.
    const bool hasUVs = mesh.HasUVs();
    std::vector<float> uvs;
    if (hasUVs) {
        uvs.reserve(list.surface.size() / 4);
        for (size_t fi = 0; fi < mesh.Faces().size(); ++fi) {
            for (int32_t l : mesh.FaceLoops(static_cast<int32_t>(fi))) {
                uvs.push_back(mesh.Loops()[l].uv[0]);
                uvs.push_back(1.0f - mesh.Loops()[l].uv[1]);
            }
        }
    }

    // The vertex each corner of the surface is: two vertices at one place
    // can ride different joints, so a skinned mesh welds only within one.
    // Named numbers asked for go out a vertex too, so those corners keep theirs.
    std::vector<const FloatLayer*> layers;
    if (options) {
        for (const std::string& wanted : options->attributes) {
            const FloatLayer* layer = mesh.FindFloatLayer(wanted);
            if (!layer) {
                if (why) *why = "the mesh has no attribute named " + wanted;
                return {};
            }
            if (std::find(layers.begin(), layers.end(), layer) == layers.end()) layers.push_back(layer);
        }
    }
    // The vertex each corner of the surface is: two vertices at one place
    // can ride different joints, so a skinned mesh welds only within one.
    // Named numbers asked for go out a vertex too, so those corners keep theirs.
    const bool byVertex = skinned || !layers.empty();
    std::vector<uint32_t> cornerVert;
    for (size_t fi = 0; fi < mesh.Faces().size(); ++fi) {
        for (int32_t l : mesh.FaceLoops(static_cast<int32_t>(fi))) cornerVert.push_back(static_cast<uint32_t>(mesh.Loops()[l].v));
    }
    std::vector<uint32_t> packedVert;  // the mesh vertex of each written one, when byVertex
    std::vector<uint32_t> cornerOut(cornerVert.size(), UINT32_MAX);  // each corner's written vertex

    // Weld corners that agree on position, normal, UV and colour, in first-seen order.
    std::vector<float> packed;  // 6 floats a vertex
    std::vector<float> packedUV;  // 2 floats a vertex, when the mesh has UVs
    const bool painted = !list.colors.empty();
    std::vector<float> packedColour;  // 4 floats a vertex, when the mesh is painted
    std::vector<uint32_t> indices;
    indices.reserve(list.triangles.size());
    std::map<Corner, uint32_t> seen;
    for (uint32_t corner : list.triangles) {
        const float* src = &list.surface[static_cast<size_t>(corner) * 8];
        float v[8] = {0, 0, 0, 0, 0, 0, 0, 0};
        for (int k = 0; k < 6; ++k) v[k] = src[k] == 0.0f ? 0.0f : src[k];  // -0 and 0 are one place
        if (hasUVs) {
            for (int k = 0; k < 2; ++k) {
                const float t = uvs[static_cast<size_t>(corner) * 2 + k];
                v[6 + k] = t == 0.0f ? 0.0f : t;
            }
        }
        Corner key;
        std::memcpy(key.bits, v, sizeof(v));
        key.bits[8] = byVertex ? cornerVert[corner] : 0;
        float rgba[4] = {0, 0, 0, 0};
        for (size_t k = 0; painted && k < 4; ++k) rgba[k] = list.colors[static_cast<size_t>(corner) * 4 + k] + 0.0f;  // -0 is 0
        std::memcpy(key.bits + 9, rgba, sizeof(rgba));
        auto found = seen.find(key);
        if (found == seen.end()) {
            found = seen.emplace(key, static_cast<uint32_t>(packed.size() / 6)).first;
            packed.insert(packed.end(), v, v + 6);
            if (hasUVs) packedUV.insert(packedUV.end(), v + 6, v + 8);
            if (painted) packedColour.insert(packedColour.end(), rgba, rgba + 4);
            if (byVertex) packedVert.push_back(cornerVert[corner]);
        }
        indices.push_back(found->second);
        cornerOut[corner] = found->second;
    }
    const uint32_t vertexCount = static_cast<uint32_t>(packed.size() / 6);
    const uint32_t indexCount = static_cast<uint32_t>(indices.size());

    // A mesh in parts goes out a node and a mesh a part, every one on the
    // one vertex list (and the one skin): the triangles grouped by part, each
    // part's run of indices its own accessor. A mesh of one unnamed part is
    // the one node it always was.
    struct PartRun {
        uint16_t part;
        uint32_t first, count;
    };
    std::vector<PartRun> runs;
    {
        std::vector<uint16_t> cornerPart;
        cornerPart.reserve(list.surface.size() / 8);
        for (const Face& f : mesh.Faces()) cornerPart.insert(cornerPart.end(), f.corners, f.material);
        bool several = !mesh.Parts().empty();
        for (size_t c = 1; c < cornerPart.size() && !several; ++c) several = cornerPart[c] != cornerPart[0];
        if (several && cornerPart.size() * 8 == list.surface.size()) {
            std::map<uint16_t, std::vector<uint32_t>> byPart;
            for (size_t t = 0; t * 3 < indices.size(); ++t) {
                auto& into = byPart[cornerPart[list.triangles[t * 3]]];
                into.insert(into.end(), indices.begin() + static_cast<std::ptrdiff_t>(t * 3), indices.begin() + static_cast<std::ptrdiff_t>(t * 3 + 3));
            }
            indices.clear();
            // In the parts table's order (the Parts panel's), then by number.
            std::vector<uint16_t> order;
            for (const MeshPart& p : mesh.Parts()) if (byPart.count(p.part)) order.push_back(p.part);
            for (const auto& [part, tris] : byPart) if (!mesh.FindPart(part)) order.push_back(part);
            for (uint16_t part : order) {
                const std::vector<uint32_t>& tris = byPart[part];
                runs.push_back({part, static_cast<uint32_t>(indices.size()), static_cast<uint32_t>(tris.size())});
                indices.insert(indices.end(), tris.begin(), tris.end());
            }
        }
    }
    const bool byParts = !runs.empty();
    if (runs.empty()) runs.push_back({0, 0, indexCount});
    const bool partedOut = runs.size() > 1 || !mesh.Parts().empty();
    const uint32_t jointBase = static_cast<uint32_t>(runs.size());  // the first joint's node
    const bool wide = vertexCount > 65535;

    float mn[3] = {packed[0], packed[1], packed[2]}, mx[3] = {packed[0], packed[1], packed[2]};
    for (uint32_t i = 0; i < vertexCount; ++i) {
        for (int k = 0; k < 3; ++k) {
            mn[k] = std::min(mn[k], packed[static_cast<size_t>(i) * 6 + k]);
            mx[k] = std::max(mx[k], packed[static_cast<size_t>(i) * 6 + k]);
        }
    }

    // The binary chunk: positions, normals, indices, each on a 4-byte start.
    std::vector<uint8_t> bin;
    const auto putFloats = [&](int offset) {
        for (uint32_t i = 0; i < vertexCount; ++i) {
            for (int k = 0; k < 3; ++k) {
                uint32_t bits;
                std::memcpy(&bits, &packed[static_cast<size_t>(i) * 6 + offset + k], 4);
                PutU32(bin, bits);
            }
        }
    };
    const size_t posAt = bin.size();
    putFloats(0);
    const size_t norAt = bin.size();
    putFloats(3);
    const size_t uvAt = bin.size();
    for (float t : packedUV) {
        uint32_t bits;
        std::memcpy(&bits, &t, 4);
        PutU32(bin, bits);
    }
    const size_t idxAt = bin.size();
    for (uint32_t i : indices) {
        if (wide) {
            PutU32(bin, i);
        } else {
            bin.push_back(static_cast<uint8_t>(i));
            bin.push_back(static_cast<uint8_t>(i >> 8));
        }
    }
    const size_t idxBytes = bin.size() - idxAt;
    Pad4(bin, 0);
    // The picture, whole, as the file it is.
    const bool textured = hasUVs && albedoPng && !albedoPng->empty();
    const bool slotted = !IsDefaultSlots(mesh.Slots());
    const size_t imgAt = bin.size();
    if (textured) {
        bin.insert(bin.end(), albedoPng->begin(), albedoPng->end());
        Pad4(bin, 0);
    }

    // The rig, after everything a plain mesh writes.
    std::string moreAccessors, moreViews, skinJson, animationsJson, jointNodes, rootNodes, skinAttributes, armatureKids;
    bool armatured = false, armatureMoves = false;
    uint32_t jointCount = 0;
    uint32_t nextAccessor = hasUVs ? 4 : 3, nextView = 3 + (hasUVs ? 1 : 0) + (textured ? 1 : 0);
    uint32_t keysWritten = 0;
    if (painted) {
        const size_t at = bin.size();
        for (float c : packedColour) PutFloat(bin, c);
        moreViews += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(at) + ",\"byteLength\":" + std::to_string(bin.size() - at) + ",\"target\":34962}";
        moreAccessors += ",{\"bufferView\":" + std::to_string(nextView++) + ",\"componentType\":5126,\"count\":" + std::to_string(vertexCount) + ",\"type\":\"VEC4\"}";
        skinAttributes += ",\"COLOR_0\":" + std::to_string(nextAccessor++);
    }
    // A named number is the application's own attribute: _NAME, a float a vertex.
    for (const FloatLayer* layer : layers) {
        const size_t at = bin.size();
        float low = 0, high = 0;
        for (size_t i = 0; i < packedVert.size(); ++i) {
            const float value = layer->values[packedVert[i]];
            low = i == 0 ? value : std::min(low, value);
            high = i == 0 ? value : std::max(high, value);
            PutFloat(bin, value == 0.0f ? 0.0f : value);
        }
        moreViews += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(at) + ",\"byteLength\":" + std::to_string(bin.size() - at) + ",\"target\":34962}";
        moreAccessors += ",{\"bufferView\":" + std::to_string(nextView++) + ",\"componentType\":5126,\"count\":" + std::to_string(vertexCount) +
                         ",\"type\":\"SCALAR\",\"min\":[" + Num(low) + "],\"max\":[" + Num(high) + "]}";
        std::string upper;
        for (char ch : layer->name) upper += (ch >= 'a' && ch <= 'z') ? static_cast<char>(ch - 32) : (ch == '-' || ch == '.') ? '_' : ch;
        skinAttributes += ",\"_" + upper + "\":" + std::to_string(nextAccessor++);
    }
    if (skinned) {
        const auto view = [&](size_t at, bool attribute) {
            moreViews += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(at) + ",\"byteLength\":" + std::to_string(bin.size() - at) + (attribute ? ",\"target\":34962}" : "}");
            return nextView++;
        };
        const auto accessor = [&](uint32_t ofView, int component, size_t count, const char* type, const std::string& more = {}) {
            moreAccessors += ",{\"bufferView\":" + std::to_string(ofView) + ",\"componentType\":" + std::to_string(component) + ",\"count\":" + std::to_string(count) +
                             ",\"type\":\"" + type + "\"" + more + "}";
            return nextAccessor++;
        };
        size_t at = bin.size();
        for (uint32_t vert : packedVert) {
            const VertexWeights& w = mesh.Weights()[vert];
            for (int k = 0; k < 4; ++k) {
                const uint16_t j = w.weight[k] > 0 ? w.joint[k] : uint16_t{0};
                bin.push_back(static_cast<uint8_t>(j));
                bin.push_back(static_cast<uint8_t>(j >> 8));
            }
        }
        const uint32_t jointsAccessor = accessor(view(at, true), 5123, vertexCount, "VEC4");
        at = bin.size();
        for (uint32_t vert : packedVert) {
            const VertexWeights& w = mesh.Weights()[vert];
            const bool none = !(w.weight[0] > 0);
            for (int k = 0; k < 4; ++k) PutFloat(bin, none ? (k == 0 ? 1.0f : 0.0f) : w.weight[k]);
        }
        const uint32_t weightsAccessor = accessor(view(at, true), 5126, vertexCount, "VEC4");
        skinAttributes += ",\"JOINTS_0\":" + std::to_string(jointsAccessor) + ",\"WEIGHTS_0\":" + std::to_string(weightsAccessor);
        // A joint rests unturned at its place, so its inverse bind matrix only moves back.
        at = bin.size();
        for (const Joint& j : rig->joints) {
            const float m[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.at[0], -j.at[1], -j.at[2], 1};
            for (float c : m) PutFloat(bin, c == 0.0f ? 0.0f : c);
        }
        const uint32_t bindAccessor = accessor(view(at, false), 5126, rig->joints.size(), "MAT4");

        // The file's armature (the skin's root node a glb import kept) goes
        // back over the root joints, which are then written in its space: a
        // root joint's place and keys through its inverse, its rest turned
        // and scaled back, so every joint's world is as it was. An armature
        // scaled unevenly goes out with no transform (the joints' worlds
        // kept, its own lost).
        const Rig::Armature& arm = rig->armature;
        armatured = IsJointName(arm.name);
        const float scaleTop = std::max({std::fabs(arm.s[0]), std::fabs(arm.s[1]), std::fabs(arm.s[2])});
        const bool even = arm.s[0] > 0 && std::fabs(arm.s[0] - arm.s[1]) <= 1e-5f * scaleTop && std::fabs(arm.s[0] - arm.s[2]) <= 1e-5f * scaleTop;
        armatureMoves = armatured && even;
        double inv[4] = {0, 0, 0, 1};
        if (armatureMoves) {
            const double length = std::sqrt(static_cast<double>(arm.r[0]) * arm.r[0] + static_cast<double>(arm.r[1]) * arm.r[1] +
                                            static_cast<double>(arm.r[2]) * arm.r[2] + static_cast<double>(arm.r[3]) * arm.r[3]);
            for (int k = 0; k < 4; ++k) inv[k] = length > 1e-12 ? (k < 3 ? -arm.r[k] : arm.r[k]) / length : (k == 3 ? 1.0 : 0.0);
        }
        const auto turnPoint = [&](const double v[3], double out[3]) {
            const double* q = inv;
            const double t[3] = {2 * (q[1] * v[2] - q[2] * v[1]), 2 * (q[2] * v[0] - q[0] * v[2]), 2 * (q[0] * v[1] - q[1] * v[0])};
            out[0] = v[0] + q[3] * t[0] + (q[1] * t[2] - q[2] * t[1]);
            out[1] = v[1] + q[3] * t[1] + (q[2] * t[0] - q[0] * t[2]);
            out[2] = v[2] + q[3] * t[2] + (q[0] * t[1] - q[1] * t[0]);
        };
        // A root joint's place in the armature's space.
        const auto intoArmature = [&](const float* place, float* out) {
            if (!armatureMoves) {
                for (int k = 0; k < 3; ++k) out[k] = place[k];
                return;
            }
            const double d[3] = {static_cast<double>(place[0]) - arm.t[0], static_cast<double>(place[1]) - arm.t[1], static_cast<double>(place[2]) - arm.t[2]};
            double turned[3];
            turnPoint(d, turned);
            for (int k = 0; k < 3; ++k) out[k] = static_cast<float>(turned[k] / arm.s[0]);
        };
        // A root joint's turn in the armature's space: inv * q.
        const auto turnIntoArmature = [&](const float* q, float* out) {
            if (!armatureMoves) {
                for (int k = 0; k < 4; ++k) out[k] = q[k];
                return;
            }
            const double* a = inv;
            out[0] = static_cast<float>(a[3] * q[0] + a[0] * q[3] + a[1] * q[2] - a[2] * q[1]);
            out[1] = static_cast<float>(a[3] * q[1] - a[0] * q[2] + a[1] * q[3] + a[2] * q[0]);
            out[2] = static_cast<float>(a[3] * q[2] + a[0] * q[1] - a[1] * q[0] + a[2] * q[3]);
            out[3] = static_cast<float>(a[3] * q[3] - a[0] * q[0] - a[1] * q[1] - a[2] * q[2]);
        };

        std::string jointList;
        for (size_t j = 0; j < rig->joints.size(); ++j) {
            const Joint& joint = rig->joints[j];
            float place[3];
            for (int k = 0; k < 3; ++k) place[k] = joint.at[k] - (joint.parent == -1 ? 0.0f : rig->joints[static_cast<size_t>(joint.parent)].at[k]);
            std::string rest;
            if (joint.parent == -1 && armatureMoves) {
                const float unturned[4] = {0, 0, 0, 1};
                float turn[4];
                turnIntoArmature(unturned, turn);
                float at[3];
                intoArmature(place, at);
                for (int k = 0; k < 3; ++k) place[k] = at[k];
                if (turn[0] != 0 || turn[1] != 0 || turn[2] != 0) rest += ",\"rotation\":[" + Num(turn[0]) + "," + Num(turn[1]) + "," + Num(turn[2]) + "," + Num(turn[3]) + "]";
                if (arm.s[0] != 1.0f) {
                    const std::string back = Num(1.0f / arm.s[0]);
                    rest += ",\"scale\":[" + back + "," + back + "," + back + "]";
                }
            }
            std::string children;
            for (size_t c = j + 1; c < rig->joints.size(); ++c) {
                if (rig->joints[c].parent == static_cast<int32_t>(j)) children += (children.empty() ? "" : ",") + std::to_string(c + jointBase);
            }
            jointNodes += ",{\"name\":" + Quote(joint.name) + ",\"translation\":[" + Num(place[0]) + "," + Num(place[1]) + "," + Num(place[2]) + "]" + rest +
                          (children.empty() ? "" : ",\"children\":[" + children + "]") + "}";
            if (joint.parent == -1) {
                if (armatured) armatureKids += (armatureKids.empty() ? "" : ",") + std::to_string(j + jointBase);
                else rootNodes += "," + std::to_string(j + jointBase);
            }
            jointList += (j ? "," : "") + std::to_string(j + jointBase);
        }
        jointCount = static_cast<uint32_t>(rig->joints.size());
        skinJson = "\"skins\":[{\"name\":" + Quote(name.empty() ? "Mesh" : name) + ",\"inverseBindMatrices\":" + std::to_string(bindAccessor) + ",\"joints\":[" + jointList + "]}],";

        const double thin = options ? options->thin : 0;
        for (const auto& own : rig->clips) {
            // A game reads keys, not twist joints: their share is baked in.
            const std::shared_ptr<const Clip> clip = WithTwistsBaked(*rig, own);
            // Times: one list for every track that keeps all its keys, and
            // one of its own for a track that was thinned.
            const auto times = [&](const std::vector<uint32_t>& frames) {
                const size_t start = bin.size();
                for (uint32_t f : frames) PutFloat(bin, static_cast<float>(f / static_cast<double>(clip->fps)));
                return accessor(view(start, false), 5126, frames.size(), "SCALAR",
                                ",\"min\":[" + Num(static_cast<float>(frames.front() / static_cast<double>(clip->fps))) + "],\"max\":[" + Num(static_cast<float>(frames.back() / static_cast<double>(clip->fps))) + "]");
            };
            int64_t everyFrame = -1;
            std::string channels, samplers;
            uint32_t sampler = 0;
            for (int pass = 0; pass < 2; ++pass) {
                const size_t width = pass == 0 ? 4 : 3;
                for (const Track& track : pass == 0 ? clip->rotations : clip->translations) {
                    const std::vector<uint32_t> kept = KeptFrames(track.keys, width, clip->frames, thin);
                    uint32_t input;
                    if (kept.size() == clip->frames) {
                        if (everyFrame < 0) everyFrame = times(kept);
                        input = static_cast<uint32_t>(everyFrame);
                    } else {
                        input = times(kept);
                    }
                    const size_t start = bin.size();
                    const bool root = armatureMoves && rig->joints[static_cast<size_t>(track.joint)].parent == -1;
                    for (uint32_t f : kept) {
                        const float* key = &track.keys[static_cast<size_t>(f) * width];
                        float moved[4];
                        if (root && width == 4) turnIntoArmature(key, moved);
                        else if (root) intoArmature(key, moved);
                        for (size_t k = 0; k < width; ++k) PutFloat(bin, root ? moved[k] : key[k]);
                    }
                    const uint32_t output = accessor(view(start, false), 5126, kept.size(), width == 4 ? "VEC4" : "VEC3");
                    keysWritten += static_cast<uint32_t>(kept.size());
                    samplers += std::string(sampler ? "," : "") + "{\"input\":" + std::to_string(input) + ",\"interpolation\":\"LINEAR\",\"output\":" + std::to_string(output) + "}";
                    channels += std::string(sampler ? "," : "") + "{\"sampler\":" + std::to_string(sampler) + ",\"target\":{\"node\":" + std::to_string(static_cast<uint32_t>(track.joint) + jointBase) +
                                ",\"path\":\"" + (width == 4 ? "rotation" : "translation") + "\"}}";
                    ++sampler;
                }
            }
            std::string markers;
            for (const auto& [marker, when] : clip->markers) markers += (markers.empty() ? "" : ",") + Quote(marker) + ":" + Num(when);
            animationsJson += std::string(animationsJson.empty() ? "" : ",") + "{\"name\":" + Quote(clip->name) + ",\"channels\":[" + channels + "],\"samplers\":[" + samplers +
                              "],\"extras\":{\"fps\":" + Num(clip->fps) + ",\"frames\":" + std::to_string(clip->frames) + ",\"loop\":" + (clip->loop ? "true" : "false") + ",\"markers\":{" + markers + "}}}";
        }
        if (!animationsJson.empty()) animationsJson = "\"animations\":[" + animationsJson + "],";
    }

    // glTF draws triangles only: a quad or any face of more corners goes
    // out cut, and comes back cut in another reader. For our own import,
    // each primitive's extras name an accessor of no target, "faces": each
    // face as its corner count, then each corner's written vertex and the
    // mesh vertex it is, so the faces and the welds come back as they were
    // (corners at one place are one written vertex when nothing tells them
    // apart, and two mesh vertices still).
    std::vector<std::string> topology(runs.size());
    {
        std::vector<size_t> firstCorner(mesh.Faces().size() + 1, 0);
        for (size_t fi = 0; fi < mesh.Faces().size(); ++fi) firstCorner[fi + 1] = firstCorner[fi] + mesh.Faces()[fi].corners;
        bool whole = firstCorner.back() == cornerOut.size();
        for (uint32_t c : cornerOut) whole = whole && c != UINT32_MAX;
        if (whole) {
            const auto uintAccessor = [&](const std::vector<uint32_t>& values) {
                const size_t at = bin.size();
                for (uint32_t v : values) PutU32(bin, v);
                moreViews += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(at) + ",\"byteLength\":" + std::to_string(bin.size() - at) + "}";
                moreAccessors += ",{\"bufferView\":" + std::to_string(nextView++) + ",\"componentType\":5125,\"count\":" + std::to_string(values.size()) + ",\"type\":\"SCALAR\"}";
                return nextAccessor++;
            };
            for (size_t i = 0; i < runs.size(); ++i) {
                std::vector<uint32_t> faces;
                for (size_t fi = 0; fi < mesh.Faces().size(); ++fi) {
                    if (byParts && mesh.Faces()[fi].material != runs[i].part) continue;
                    faces.push_back(mesh.Faces()[fi].corners);
                    for (size_t c = firstCorner[fi]; c < firstCorner[fi + 1]; ++c) {
                        faces.push_back(cornerOut[c]);
                        faces.push_back(cornerVert[c]);
                    }
                }
                topology[i] = ",\"extras\":{\"magerie\":{\"faces\":" + std::to_string(uintAccessor(faces)) + "}}";
            }
        }
    }

    const std::string vec3Bytes = std::to_string(static_cast<size_t>(vertexCount) * 12);
    const std::string n = Quote(name.empty() ? "Mesh" : name);
    // Each part's node: its name, its extras (group, variant, and whether it
    // shows by default, as visible_by_default), and KHR_node_visibility when
    // hidden by default. The default, not what the editor shows now: Set as
    // Default makes one the other, so the game starts as the person chose.
    std::string partNodes, partMeshes, sceneParts, indexAccessors;
    bool anyHidden = false;
    const std::string attributes = "{\"POSITION\":0,\"NORMAL\":1" + std::string(hasUVs ? ",\"TEXCOORD_0\":3" : "") + skinAttributes + "}";
    for (size_t i = 0; i < runs.size(); ++i) {
        const PartRun& run = runs[i];
        uint32_t indexAccessor = 2;
        if (i > 0) {
            indexAccessor = nextAccessor++;
            indexAccessors += ",{\"bufferView\":2,\"byteOffset\":" + std::to_string(static_cast<size_t>(run.first) * (wide ? 4 : 2)) + ",\"componentType\":" +
                              std::string(wide ? "5125" : "5123") + ",\"count\":" + std::to_string(run.count) + ",\"type\":\"SCALAR\"}";
        }
        const MeshPart* p = mesh.FindPart(run.part);
        std::string partName = name.empty() ? "Mesh" : name;
        if (partedOut) partName = p && !p->name.empty() ? p->name : partName + " part " + std::to_string(run.part);
        std::string extras;
        if (partedOut) {
            extras = ",\"extras\":{";
            // The file's own extras the mesh does not model, back as they came.
            json::Value kept;
            if (p && !p->extras.empty() && json::Parse(p->extras, kept) && kept.IsObject()) {
                for (const auto& [key, value] : kept.AsObject()) {
                    if (key == "group" || key == "variant" || key == "locked" || key == "visible_by_default" || key == "visible" || key == "hidden") continue;
                    extras += json::Quote(key) + ":" + json::Stringify(value) + ",";
                }
            }
            if (p && !p->group.empty()) extras += "\"group\":" + Quote(p->group) + ",";
            if (p && !p->variant.empty()) extras += "\"variant\":" + Quote(p->variant) + ",";
            if (p && p->locked) extras += "\"locked\":true,";
            extras += std::string("\"visible_by_default\":") + (!p || p->shownByDefault ? "true" : "false") + "}";
        }
        const bool hidden = p && !p->shownByDefault;
        anyHidden = anyHidden || hidden;
        partNodes += std::string(i ? "," : "") + "{\"name\":" + Quote(partName) + ",\"mesh\":" + std::to_string(i) + (skinned ? ",\"skin\":0" : "") + extras +
                     (hidden ? ",\"extensions\":{\"KHR_node_visibility\":{\"visible\":false}}" : "") + "}";
        partMeshes += std::string(i ? "," : "") + "{\"name\":" + Quote(partName) + ",\"primitives\":[{\"attributes\":" + attributes + ",\"indices\":" + std::to_string(indexAccessor) +
                      ",\"material\":" + std::to_string(slotted ? mesh.SlotOfPart(run.part) : 0) + ",\"mode\":4" + topology[i] + "}]}";
        if (!p || p->group.empty() || !partedOut) sceneParts += std::string(sceneParts.empty() ? "" : ",") + std::to_string(i);
    }
    moreAccessors += indexAccessors;
    // The folders as mesh-less nodes after the joints, each over its parts
    // and its folders, so a game or another 3D app sees the same tree (the
    // part's extras group keeps the path too).
    std::string folderNodes;
    uint32_t folderCount = 0;
    if (partedOut) {
        std::vector<std::string> folders;                 // paths, parents first
        std::vector<std::vector<uint32_t>> children;      // node indices under each
        auto folderOf = [&](const std::string& path, auto&& self) -> size_t {
            for (size_t f = 0; f < folders.size(); ++f) if (folders[f] == path) return f;
            const size_t slash = path.rfind('/');
            const size_t parent = slash == std::string::npos ? SIZE_MAX : self(path.substr(0, slash), self);
            folders.push_back(path);
            children.emplace_back();
            if (parent != SIZE_MAX) children[parent].push_back(jointBase + jointCount + static_cast<uint32_t>(folders.size() - 1));
            return folders.size() - 1;
        };
        for (size_t i = 0; i < runs.size(); ++i) {
            const MeshPart* p = mesh.FindPart(runs[i].part);
            if (p && !p->group.empty()) children[folderOf(p->group, folderOf)].push_back(static_cast<uint32_t>(i));
        }
        for (size_t f = 0; f < folders.size(); ++f) {
            std::string kids;
            for (uint32_t k : children[f]) kids += (kids.empty() ? "" : ",") + std::to_string(k);
            const size_t slash = folders[f].rfind('/');
            folderNodes += ",{\"name\":" + Quote(slash == std::string::npos ? folders[f] : folders[f].substr(slash + 1)) + ",\"children\":[" + kids + "]}";
            if (slash == std::string::npos) sceneParts += std::string(sceneParts.empty() ? "" : ",") + std::to_string(jointBase + jointCount + f);
        }
        folderCount = static_cast<uint32_t>(folders.size());
    }
    // The armature node, after the folders, over the root joints.
    std::string armatureNode;
    if (armatured) {
        const Rig::Armature& arm = rig->armature;
        const uint32_t at = jointBase + jointCount + folderCount;
        armatureNode = ",{\"name\":" + Quote(arm.name);
        if (armatureMoves) {
            armatureNode += ",\"translation\":[" + Num(arm.t[0]) + "," + Num(arm.t[1]) + "," + Num(arm.t[2]) + "],\"rotation\":[" + Num(arm.r[0]) + "," + Num(arm.r[1]) + "," +
                            Num(arm.r[2]) + "," + Num(arm.r[3]) + "],\"scale\":[" + Num(arm.s[0]) + "," + Num(arm.s[1]) + "," + Num(arm.s[2]) + "]";
        }
        armatureNode += ",\"children\":[" + armatureKids + "]}";
        rootNodes += "," + std::to_string(at);
    }
    // More than one part or folder at the top: one root over them, named for
    // the mesh, so the file reads as one object in another 3D app and in our
    // own drop (OpensAsScene counts roots). The import drops a folder over
    // every part, so the parts come back as they were.
    std::string modelNode;
    if (sceneParts.find(',') != std::string::npos) {
        modelNode = ",{\"name\":" + n + ",\"children\":[" + sceneParts + "]}";
        sceneParts = std::to_string(jointBase + jointCount + folderCount + (armatured ? 1 : 0));
    }

    // The materials (docs/design/3d-material-slots.md section 4). A mesh on
    // the single default slot writes the one plain material it always did
    // (white under painted colours, as it draws here);
    // else one a slot, each with its picture when given (slot 0's is
    // `albedoPng`, the rest `options->slotPictures`), marked as ours in its
    // extras so our import keeps the slots as they were.
    std::string materials, textures, images;
    bool anyUnlit = false;
    // A picture laid once (every UV on it) is clamped, so no edge bleeds
    // round from the other side; one that tiles repeats.
    bool once = true;
    for (float u : uvs) once = once && u >= -1e-4f && u <= 1.0001f;
    const char* wrap = once ? "33071" : "10497";
    if (!slotted) {
        materials = "{\"name\":" + n + ",\"pbrMetallicRoughness\":{" + std::string(textured ? "\"baseColorTexture\":{\"index\":0}" : painted ? "\"baseColorFactor\":[1,1,1,1]" : "\"baseColorFactor\":[0.8,0.8,0.8,1]") +
                    ",\"metallicFactor\":0,\"roughnessFactor\":1}}";
        if (textured) {
            textures = "{\"sampler\":0,\"source\":0}";
            images = "{\"bufferView\":" + std::string(hasUVs ? "4" : "3") + ",\"mimeType\":\"image/png\"}";
        }
    } else {
        uint32_t pictures = 0;
        for (size_t si = 0; si < mesh.Slots().size(); ++si) {
            const MaterialSlot& slot = mesh.Slots()[si];
            int64_t texture = -1;
            if (si == 0 && textured) {
                images += "{\"bufferView\":" + std::string(hasUVs ? "4" : "3") + ",\"mimeType\":\"image/png\"}";
                texture = pictures++;
            } else if (si > 0 && hasUVs && options && si < options->slotPictures.size() && !options->slotPictures[si].empty()) {
                const std::vector<uint8_t>& png = options->slotPictures[si];
                const size_t at = bin.size();
                bin.insert(bin.end(), png.begin(), png.end());
                Pad4(bin, 0);
                moreViews += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(at) + ",\"byteLength\":" + std::to_string(png.size()) + "}";
                images += std::string(images.empty() ? "" : ",") + "{\"bufferView\":" + std::to_string(nextView++) + ",\"mimeType\":\"image/png\"}";
                texture = pictures++;
            }
            if (texture >= 0) textures += std::string(textures.empty() ? "" : ",") + "{\"sampler\":0,\"source\":" + std::to_string(texture) + "}";
            const bool white = slot.color[0] == 1 && slot.color[1] == 1 && slot.color[2] == 1 && slot.color[3] == 1;
            std::string pbr = texture >= 0 ? "\"baseColorTexture\":{\"index\":" + std::to_string(texture) + "}," : "";
            if (!white) pbr += "\"baseColorFactor\":[" + Num(LinearFromEncoded(slot.color[0])) + "," + Num(LinearFromEncoded(slot.color[1])) + "," + Num(LinearFromEncoded(slot.color[2])) + "," + Num(slot.color[3]) + "],";
            std::string mode, mine = "\"slot\":" + std::to_string(si);
            if (slot.mode == SlotMode::AlphaTest) mode = ",\"alphaMode\":\"MASK\",\"alphaCutoff\":" + Num(slot.cutoff);
            else if (slot.mode != SlotMode::Opaque) mode = ",\"alphaMode\":\"BLEND\"";
            if (slot.mode == SlotMode::Additive) mine += ",\"additive\":true";
            if (slot.white) mine += ",\"white\":true";
            // glTF has a cutoff for MASK only; ours keeps another mode's.
            if (slot.mode != SlotMode::AlphaTest && slot.cutoff != 0.5f) mine += ",\"cutoff\":" + Num(slot.cutoff);
            anyUnlit = anyUnlit || slot.unlit;
            materials += std::string(si ? "," : "") + "{\"name\":" + Quote(slot.name) + ",\"pbrMetallicRoughness\":{" + pbr + "\"metallicFactor\":0,\"roughnessFactor\":1}" + mode +
                         (slot.twoSided ? ",\"doubleSided\":true" : "") + (slot.unlit ? ",\"extensions\":{\"KHR_materials_unlit\":{}}" : "") +
                         ",\"extras\":{\"magerie\":{" + mine + "}}}";
        }
    }
    std::string used;
    if (anyHidden) used += "\"KHR_node_visibility\"";
    if (anyUnlit) used += std::string(used.empty() ? "" : ",") + "\"KHR_materials_unlit\"";
    std::string json = "{\"asset\":{\"version\":\"2.0\",\"generator\":\"Magerie\"}," + (used.empty() ? std::string() : "\"extensionsUsed\":[" + used + "],") +
                       "\"scene\":0,\"scenes\":[{\"nodes\":[" + sceneParts + rootNodes + "]}],";
    json += "\"nodes\":[" + partNodes + jointNodes + folderNodes + armatureNode + modelNode + "],";
    json += "\"meshes\":[" + partMeshes + "],";
    json += "\"materials\":[" + materials + "],";
    if (!textures.empty()) {
        json += "\"textures\":[" + textures + "],\"samplers\":[{\"magFilter\":9729,\"minFilter\":9987,\"wrapS\":" + std::string(wrap) + ",\"wrapT\":" + wrap + "}],";
        json += "\"images\":[" + images + "],";
    }
    json += skinJson + animationsJson;
    json += "\"accessors\":[";
    json += "{\"bufferView\":0,\"componentType\":5126,\"count\":" + std::to_string(vertexCount) + ",\"type\":\"VEC3\",\"min\":[" + Num(mn[0]) + "," + Num(mn[1]) + "," + Num(mn[2]) +
            "],\"max\":[" + Num(mx[0]) + "," + Num(mx[1]) + "," + Num(mx[2]) + "]},";
    json += "{\"bufferView\":1,\"componentType\":5126,\"count\":" + std::to_string(vertexCount) + ",\"type\":\"VEC3\"},";
    json += "{\"bufferView\":2,\"componentType\":" + std::string(wide ? "5125" : "5123") + ",\"count\":" + std::to_string(runs[0].count) + ",\"type\":\"SCALAR\"}";
    if (hasUVs) json += ",{\"bufferView\":3,\"componentType\":5126,\"count\":" + std::to_string(vertexCount) + ",\"type\":\"VEC2\"}";
    json += moreAccessors + "],";
    json += "\"bufferViews\":[";
    json += "{\"buffer\":0,\"byteOffset\":" + std::to_string(posAt) + ",\"byteLength\":" + vec3Bytes + ",\"target\":34962},";
    json += "{\"buffer\":0,\"byteOffset\":" + std::to_string(norAt) + ",\"byteLength\":" + vec3Bytes + ",\"target\":34962},";
    json += "{\"buffer\":0,\"byteOffset\":" + std::to_string(idxAt) + ",\"byteLength\":" + std::to_string(idxBytes) + ",\"target\":34963}";
    if (hasUVs) json += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(uvAt) + ",\"byteLength\":" + std::to_string(static_cast<size_t>(vertexCount) * 8) + ",\"target\":34962}";
    if (textured) json += ",{\"buffer\":0,\"byteOffset\":" + std::to_string(imgAt) + ",\"byteLength\":" + std::to_string(albedoPng->size()) + "}";
    json += moreViews + "],";
    json += "\"buffers\":[{\"byteLength\":" + std::to_string(bin.size()) + "}]}";

    std::vector<uint8_t> jsonChunk(json.begin(), json.end());
    Pad4(jsonChunk, 0x20);

    std::vector<uint8_t> out;
    out.reserve(12 + 8 + jsonChunk.size() + 8 + bin.size());
    PutU32(out, 0x46546C67);  // "glTF"
    PutU32(out, 2);
    PutU32(out, static_cast<uint32_t>(12 + 8 + jsonChunk.size() + 8 + bin.size()));
    PutU32(out, static_cast<uint32_t>(jsonChunk.size()));
    PutU32(out, 0x4E4F534A);  // "JSON"
    out.insert(out.end(), jsonChunk.begin(), jsonChunk.end());
    PutU32(out, static_cast<uint32_t>(bin.size()));
    PutU32(out, 0x004E4942);  // "BIN"
    out.insert(out.end(), bin.begin(), bin.end());

    if (facts) {
        facts->vertices = vertexCount;
        facts->triangles = indexCount / 3;
        facts->textured = textured;
        facts->joints = skinned ? static_cast<uint32_t>(rig->joints.size()) : 0;
        facts->clips = skinned ? static_cast<uint32_t>(rig->clips.size()) : 0;
        facts->keys = keysWritten;
        facts->unweighted = unweighted;
    }
    return out;
}

} // namespace magerie::mesh
