// MeshView.h's FillMeshLightBlock: the scene light's uniforms, one CPU
// half for both renderers (Metal's MeshUniforms and D3D11's MeshCB end with
// this block).

#include "MeshView.h"
#include "json/Json.h"

#include <cmath>
#include <cstring>

namespace magerie {

// A column-major 4x4's inverse; false (out untouched) when singular.
static bool Invert4(const float m[16], float out[16]) {
    double inv[16], a[16];
    for (int i = 0; i < 16; ++i) a[i] = m[i];
    inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
    inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
    inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
    inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
    inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
    inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
    inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
    inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
    inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
    inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
    inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
    inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
    inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
    inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
    inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
    inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
    const double det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
    if (det == 0) return false;
    for (int i = 0; i < 16; ++i) out[i] = static_cast<float>(inv[i] / det);
    return true;
}

void FillMeshLightBlock(const MeshViewSpec& spec, MeshLightBlock& u) {
    const MeshSceneLight& L = spec.light;
    const float* v = spec.view;
    const auto toView = [&](const float d[3], float out[4], float w) {
        float x = v[0] * d[0] + v[4] * d[1] + v[8] * d[2];
        float y = v[1] * d[0] + v[5] * d[1] + v[9] * d[2];
        float z = v[2] * d[0] + v[6] * d[1] + v[10] * d[2];
        const float len = std::sqrt(x * x + y * y + z * z);
        if (len > 0) x /= len, y /= len, z /= len;
        out[0] = x, out[1] = y, out[2] = z, out[3] = w;
    };
    const auto rgb = [](const float c[3], float out[4], float w) { out[0] = c[0], out[1] = c[1], out[2] = c[2], out[3] = w; };
    const float upWorld[3] = {0, 1, 0};
    toView(L.sunDirection, u.sunDirection, L.on ? 1.f : 0.f);
    toView(upWorld, u.up, 0);
    rgb(L.sunColor, u.sunColor, L.lightFirst ? 1.f : 0.f);
    rgb(L.skyLight, u.skyLight, 0);
    rgb(L.groundLight, u.groundLight, 0);
    rgb(L.skyZenith, u.skyZenith, 0);
    rgb(L.skyHorizon, u.skyHorizon, 0);
    rgb(L.skyBelow, u.skyBelow, L.sky ? 1.f : 0.f);
    float vp[16];
    for (int c = 0; c < 4; ++c)
        for (int r = 0; r < 4; ++r) {
            float s = 0;
            for (int k = 0; k < 4; ++k) s += spec.projection[k * 4 + r] * spec.view[c * 4 + k];
            vp[c * 4 + r] = s;
        }
    const int count = L.lightCount < 0 ? 0 : L.lightCount > kMeshMaxLights ? kMeshMaxLights : L.lightCount;
    std::memset(u.lightInfo, 0, sizeof u.lightInfo + sizeof u.lightPosition + sizeof u.lightColor + sizeof u.lightSpot);
    u.lightInfo[0] = static_cast<float>(count);
    for (int i = 0; i < count; ++i) {
        const MeshPointLight& p = L.lights[i];
        for (int r = 0; r < 3; ++r) u.lightPosition[i][r] = v[r] * p.position[0] + v[4 + r] * p.position[1] + v[8 + r] * p.position[2] + v[12 + r];
        u.lightPosition[i][3] = p.reach;
        rgb(p.color, u.lightColor[i], p.cosInner);
        toView(p.direction, u.lightSpot[i], p.cosOuter);
    }
    if (!Invert4(vp, u.inverseViewProjection)) std::memset(u.inverseViewProjection, 0, sizeof u.inverseViewProjection);
}

// A MeshLight (magerie-mesh.d.ts) as the view's light, on: the ambient is
// the sky's and the ground's alike, no point lights, no sky behind.
bool MeshSceneLightFromJson(const json::Value& v, MeshSceneLight& out, std::string& error) {
    double dir[3], sun[3], ambient[3];
    const auto numbers = [&v](const char* key, double* into) {
        const json::Value* a = v.IsObject() ? v.FindArray(key) : nullptr;
        if (!a || a->AsArray().size() != 3) return false;
        for (const json::Value& e : a->AsArray()) if (!e.IsNumber()) return false;
        for (size_t i = 0; i < 3; ++i) into[i] = a->AsArray()[i].AsNumber();
        return true;
    };
    if (!v.IsObject() || !numbers("sunDirection", dir) || !numbers("sunColor", sun) || !numbers("ambient", ambient)) {
        error = "a light takes { sunDirection: [x, y, z], sunColor: [r, g, b], ambient: [r, g, b], lightFirst? }";
        return false;
    }
    const double len = std::sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]);
    for (int i = 0; i < 3; ++i) {
        if (!std::isfinite(dir[i]) || !std::isfinite(sun[i]) || !std::isfinite(ambient[i]) || sun[i] < 0 || ambient[i] < 0 || !(len > 0)) {
            error = "a light's direction is not zero, its colours finite and not below 0";
            return false;
        }
    }
    out = MeshSceneLight{};
    out.on = true;
    for (int i = 0; i < 3; ++i) {
        out.sunDirection[i] = static_cast<float>(dir[i] / len);
        out.sunColor[i] = static_cast<float>(sun[i]);
        out.skyLight[i] = out.groundLight[i] = static_cast<float>(ambient[i]);
    }
    out.lightFirst = v.BoolOr("lightFirst", false);
    return true;
}

} // namespace magerie
