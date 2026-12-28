#include "mesh/MeshNormals.h"

#include "MeshView.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshOps.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

namespace magerie::mesh {

namespace {

constexpr double kPi = 3.14159265358979323846;

void Normalize(double v[3]) {
    const double l = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (l < 1e-20) return;
    v[0] /= l;
    v[1] /= l;
    v[2] /= l;
}

// A [x, y, z] member, false when present and not three finite numbers.
bool Vec3(const json::Value& op, const char* key, double out[3], bool& present) {
    const json::Value* v = op.Find(key);
    present = v != nullptr;
    if (!v) return true;
    if (!v->IsArray() || v->AsArray().size() != 3) return false;
    for (int i = 0; i < 3; ++i) {
        const json::Value& c = v->AsArray()[static_cast<size_t>(i)];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

// The normal each corner draws with now (stored or computed), 3 a loop.
std::vector<double> DrawnNormals(const MeshData& mesh) {
    std::vector<double> drawn(mesh.Loops().size() * 3, 0.0);
    MeshDrawList list;
    std::vector<SurfaceFaceRun> runs;
    BuildSurface(mesh, nullptr, list, true, false, SurfaceOrder::Faces, &runs);
    for (const SurfaceFaceRun& run : runs) {
        const std::vector<int32_t> loops = mesh.FaceLoops(run.face);
        for (uint32_t c = 0; c < run.corners && c < loops.size(); ++c) {
            const float* s = &list.surface[(static_cast<size_t>(run.corner) + c) * 8];
            double* d = &drawn[static_cast<size_t>(loops[c]) * 3];
            d[0] = s[3];
            d[1] = s[4];
            d[2] = s[5];
        }
    }
    return drawn;
}

// No corner keeps a normal: the layer goes, so the mesh saves as before.
void DropIfUnset(MeshData& mesh) {
    const CornerLayer* layer = mesh.Corners(CornerKind::Normal);
    if (!layer) return;
    for (float v : layer->values) if (v != 0.0f) return;
    mesh.DropCorners(CornerKind::Normal);
}

} // namespace

void ClearAuthoredNormals(MeshData& mesh, const std::vector<int32_t>& faces) {
    if (!mesh.Corners(CornerKind::Normal)) return;
    CornerLayer& layer = mesh.EnsureCorners(CornerKind::Normal);
    for (int32_t f : faces) {
        for (int32_t l : mesh.FaceLoops(f)) {
            float* n = &layer.values[static_cast<size_t>(l) * 3];
            n[0] = n[1] = n[2] = 0.0f;
        }
    }
    DropIfUnset(mesh);
}

void TurnAuthoredNormals(MeshData& mesh, const double matrix[16]) {
    if (!mesh.Corners(CornerKind::Normal)) return;
    // a(r, c) of the column-major matrix; the cofactors are det x the inverse
    // transpose, so with det's sign they point the normal the right way.
    const auto a = [&](int r, int c) { return matrix[c * 4 + r]; };
    double cof[3][3];
    for (int r = 0; r < 3; ++r) {
        for (int c = 0; c < 3; ++c) {
            const int r1 = (r + 1) % 3, r2 = (r + 2) % 3, c1 = (c + 1) % 3, c2 = (c + 2) % 3;
            cof[r][c] = a(r1, c1) * a(r2, c2) - a(r1, c2) * a(r2, c1);
        }
    }
    const double det = a(0, 0) * cof[0][0] + a(0, 1) * cof[0][1] + a(0, 2) * cof[0][2];
    const double sign = det < 0 ? -1.0 : 1.0;
    CornerLayer& layer = mesh.EnsureCorners(CornerKind::Normal);
    for (size_t i = 0; i + 2 < layer.values.size(); i += 3) {
        float* n = &layer.values[i];
        if (n[0] == 0.0f && n[1] == 0.0f && n[2] == 0.0f) continue;
        double t[3];
        for (int r = 0; r < 3; ++r) t[r] = sign * (cof[r][0] * n[0] + cof[r][1] * n[1] + cof[r][2] * n[2]);
        Normalize(t);
        for (int k = 0; k < 3; ++k) n[k] = static_cast<float>(t[k]);
    }
}

void RotateNormal(const double r[9], float n[3]) {
    const double x = n[0], y = n[1], z = n[2];
    n[0] = static_cast<float>(r[0] * x + r[1] * y + r[2] * z);
    n[1] = static_cast<float>(r[3] * x + r[4] * y + r[5] * z);
    n[2] = static_cast<float>(r[6] * x + r[7] * y + r[8] * z);
}

bool RunNormals(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string mode = op.StringOr("mode", "");
    if (mode != "radiate" && mode != "lean" && mode != "angle" && mode != "clear") {
        error = "normals: mode is radiate, lean, angle or clear";
        return false;
    }
    double from[3] = {0, 0, 0}, direction[3] = {0, 0, 0}, offset[3] = {0, 0, 0};
    bool hasFrom = false, hasDirection = false, hasOffset = false;
    if (!Vec3(op, "from", from, hasFrom) || !Vec3(op, "direction", direction, hasDirection) || !Vec3(op, "offset", offset, hasOffset)) {
        error = "normals: from, direction and offset are [x, y, z] in the mesh's own axes";
        return false;
    }
    if (mode == "lean" && (!hasDirection || std::sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]) < 1e-12)) {
        error = "normals: lean needs a direction, [x, y, z] not all zero";
        return false;
    }
    const double blend = op.NumberOr("blend", 1.0), lift = op.NumberOr("lift", 0.0), angle = op.NumberOr("angle", 30.0);
    if (!std::isfinite(blend) || blend < 0 || blend > 1) {
        error = "normals: blend is 0 to 1";
        return false;
    }
    if (!std::isfinite(lift) || std::fabs(lift) > 10) {
        error = "normals: lift is -10 to 10";
        return false;
    }
    if (!std::isfinite(angle) || angle < 0 || angle > 180) {
        error = "normals: angle is in degrees, 0 to 180";
        return false;
    }
    std::vector<int32_t> faces;
    if (!FacesOf(op, mesh, "normals", faces, error)) return false;

    auto m = std::make_shared<MeshData>(mesh);
    if (mode == "clear") {
        ClearAuthoredNormals(*m, faces);
    } else {
        const std::vector<double> drawn = DrawnNormals(mesh);
        if (mode == "radiate" && !hasFrom) {
            // The faces' middle: the centre of their vertices' bounds.
            double mn[3] = {1e300, 1e300, 1e300}, mx[3] = {-1e300, -1e300, -1e300};
            for (int32_t f : faces) {
                for (int32_t v : mesh.FaceVertices(f)) {
                    const float* co = mesh.Vertices()[static_cast<size_t>(v)].co;
                    for (int i = 0; i < 3; ++i) {
                        mn[i] = std::min(mn[i], static_cast<double>(co[i]));
                        mx[i] = std::max(mx[i], static_cast<double>(co[i]));
                    }
                }
            }
            // offset moves it (the Normals node's From: above or below the middle).
            for (int i = 0; i < 3; ++i) from[i] = (mn[i] + mx[i]) * 0.5 + offset[i];
        }
        Normalize(direction);
        // By angle: each face's normal (length twice its area, so a mean is
        // area-weighted) and the faces round each vertex.
        std::vector<std::array<double, 3>> faceNormal;
        std::vector<std::vector<int32_t>> facesAt;
        const double within = std::cos(angle * kPi / 180.0) - 1e-9;
        if (mode == "angle") {
            faceNormal.resize(mesh.Faces().size());
            facesAt.resize(mesh.Vertices().size());
            for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) {
                mesh.FaceNormal(f, faceNormal[static_cast<size_t>(f)].data());
                for (int32_t v : mesh.FaceVertices(f)) facesAt[static_cast<size_t>(v)].push_back(f);
            }
        }
        CornerLayer& layer = m->EnsureCorners(CornerKind::Normal);
        for (int32_t f : faces) {
            const std::vector<int32_t> loops = mesh.FaceLoops(f);
            for (int32_t l : loops) {
                const int32_t v = mesh.Loops()[static_cast<size_t>(l)].v;
                const float* co = mesh.Vertices()[static_cast<size_t>(v)].co;
                const double* d = &drawn[static_cast<size_t>(l) * 3];
                double n[3] = {d[0], d[1], d[2]};
                if (mode == "radiate") {
                    double o[3] = {co[0] - from[0], co[1] - from[1], co[2] - from[2]};
                    // A corner at the point itself has no way out: it keeps its own.
                    if (std::sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]) > 1e-9) {
                        Normalize(o);
                        for (int i = 0; i < 3; ++i) n[i] = n[i] * (1.0 - blend) + o[i] * blend;
                    }
                    // The lift joins the blend before the one normalise (game-study's
                    // formula: face x (1 - bend) + outward x bend + lift x up).
                    n[1] += lift;
                } else if (mode == "lean") {
                    for (int i = 0; i < 3; ++i) n[i] = n[i] * (1.0 - blend) + direction[i] * blend;
                } else {
                    double own[3] = {faceNormal[static_cast<size_t>(f)][0], faceNormal[static_cast<size_t>(f)][1], faceNormal[static_cast<size_t>(f)][2]};
                    Normalize(own);
                    double sum[3] = {0, 0, 0};
                    for (int32_t g : facesAt[static_cast<size_t>(v)]) {
                        const std::array<double, 3>& gn = faceNormal[static_cast<size_t>(g)];
                        double u[3] = {gn[0], gn[1], gn[2]};
                        Normalize(u);
                        if (u[0] * own[0] + u[1] * own[1] + u[2] * own[2] < within) continue;
                        for (int i = 0; i < 3; ++i) sum[i] += gn[i];
                    }
                    for (int i = 0; i < 3; ++i) n[i] = sum[i];
                }
                Normalize(n);
                float* stored = &layer.values[static_cast<size_t>(l) * 3];
                if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 0.5) continue;   // nothing to point along
                stored[0] = static_cast<float>(n[0]);
                stored[1] = static_cast<float>(n[1]);
                stored[2] = static_cast<float>(n[2]);
            }
        }
        DropIfUnset(*m);
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Normals " + std::string(mode == "angle" ? "by angle" : mode);
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
