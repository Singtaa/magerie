// Small pieces Conform.cpp and PoseCheck.cpp share: numbers and names as
// JSON text, a [x, y, z] read, and a body's rest and weights as the fit and
// the checks take them. Internal to src/core/mesh/retarget.

#pragma once

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/retarget/Retarget.h"

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace magerie::mesh::retarget::text {

inline std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.6g", v);
    return buf;
}

// A string as JSON, for names a map file gives.
inline std::string Quoted(const std::string& text) {
    std::string s = "\"";
    for (char ch : text) {
        if (ch == '"' || ch == '\\') s += '\\';
        if (static_cast<unsigned char>(ch) >= 32) s += ch;
    }
    return s + "\"";
}

inline bool Vec3Of(const json::Value* v, V3& out) {
    if (!v || !v->IsArray() || v->AsArray().size() != 3) return false;
    for (size_t i = 0; i < 3; ++i) {
        const json::Value& c = v->AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

inline std::string IntList(const std::vector<int32_t>& v) {
    std::string s = "[";
    for (size_t i = 0; i < v.size(); ++i) s += (i ? "," : "") + std::to_string(v[i]);
    return s + "]";
}

inline std::vector<retarget::Weights4> WeightsOf(const MeshData& mesh) {
    std::vector<retarget::Weights4> out(mesh.Vertices().size());
    if (!mesh.HasWeights()) return out;
    for (size_t v = 0; v < out.size(); ++v) {
        for (int k = 0; k < 4; ++k) {
            out[v].joint[k] = mesh.Weights()[v].joint[k];
            out[v].weight[k] = mesh.Weights()[v].weight[k];
        }
    }
    return out;
}

inline std::vector<float> RestOf(const MeshData& mesh) {
    std::vector<float> out(mesh.Vertices().size() * 3);
    for (size_t v = 0; v < mesh.Vertices().size(); ++v) for (size_t k = 0; k < 3; ++k) out[v * 3 + k] = mesh.Vertices()[v].co[k];
    return out;
}

} // namespace magerie::mesh::retarget::text
