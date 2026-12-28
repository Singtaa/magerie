#include "mesh/MeshStack.h"

#include "json/Json.h"
#include "mesh/MeshPack.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <map>

namespace magerie::mesh {

namespace {

// Whether island `b` is island `a`'s mirror corner for corner: each of
// b's corners has the UV of its twin corner in a (at a millionth of the
// picture: a stack the file brought in may carry float noise). Mirror and
// Symmetrize leave a pair so; a box projection's opposite faces are not.
bool TwinCornersAgree(const MeshData& mesh, const std::vector<int32_t>& a, const std::vector<int32_t>& twin,
                      const std::vector<int32_t>& twinFace) {
    const auto& loops = mesh.Loops();
    for (int32_t f : a) {
        const std::vector<int32_t> from = mesh.FaceLoops(f);
        for (int32_t l : mesh.FaceLoops(twinFace[static_cast<size_t>(f)])) {
            const int32_t want = twin[static_cast<size_t>(loops[static_cast<size_t>(l)].v)];
            bool found = false;
            for (int32_t k : from) {
                if (loops[static_cast<size_t>(k)].v != want) continue;
                const float* p = loops[static_cast<size_t>(k)].uv;
                const float* q = loops[static_cast<size_t>(l)].uv;
                if (std::fabs(static_cast<double>(p[0]) - q[0]) > 1e-6 || std::fabs(static_cast<double>(p[1]) - q[1]) > 1e-6) return false;
                found = true;
                break;
            }
            if (!found) return false;
        }
    }
    return true;
}

// Each face's mirror twin across `axis` among the faces with an island
// (`islandOf` >= 0): the face on its vertices' twins, kNone for none.
std::vector<int32_t> TwinFaces(const MeshData& mesh, const std::vector<int32_t>& twin, const std::vector<int32_t>& islandOf) {
    const size_t faceCount = mesh.Faces().size();
    std::map<std::vector<int32_t>, int32_t> byVerts;
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        if (islandOf[static_cast<size_t>(f)] < 0) continue;
        std::vector<int32_t> vs = mesh.FaceVertices(f);
        std::sort(vs.begin(), vs.end());
        byVerts.emplace(std::move(vs), f);
    }
    std::vector<int32_t> twinFace(faceCount, kNone);
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        if (islandOf[static_cast<size_t>(f)] < 0) continue;
        std::vector<int32_t> vs = mesh.FaceVertices(f);
        bool all = true;
        for (int32_t& v : vs) {
            v = twin[static_cast<size_t>(v)];
            all = all && v != kNone;
        }
        if (!all) continue;
        std::sort(vs.begin(), vs.end());
        if (auto it = byVerts.find(vs); it != byVerts.end()) twinFace[static_cast<size_t>(f)] = it->second;
    }
    return twinFace;
}

// The island every face of island `a`'s twin lies in, when that is one
// other island of as many faces; -1 otherwise.
int32_t MirrorIsland(int32_t a, const std::vector<std::vector<int32_t>>& faces, const std::vector<int32_t>& twinFace,
                     const std::vector<int32_t>& islandOf) {
    int32_t b = -1;
    for (int32_t f : faces[static_cast<size_t>(a)]) {
        const int32_t g = twinFace[static_cast<size_t>(f)];
        const int32_t ig = g == kNone ? -1 : islandOf[static_cast<size_t>(g)];
        if (ig < 0 || ig == a || (b >= 0 && ig != b)) return -1;
        b = ig;
    }
    return b >= 0 && faces[static_cast<size_t>(b)].size() == faces[static_cast<size_t>(a)].size() ? b : -1;
}

} // namespace

int32_t StackMirroredIslands(const MeshData& mesh, int axis, const std::vector<int32_t>& islandOf, int32_t islandCount,
                             std::vector<double>& uv) {
    if (axis < 0 || axis > 2 || islandCount < 2) return 0;
    const std::vector<int32_t> twin = Twins(mesh, axis);
    const size_t faceCount = mesh.Faces().size();
    const std::vector<int32_t> twinFace = TwinFaces(mesh, twin, islandOf);
    std::vector<std::vector<int32_t>> faces(static_cast<size_t>(islandCount));
    std::vector<double> side(static_cast<size_t>(islandCount), 0);
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        const int32_t i = islandOf[static_cast<size_t>(f)];
        if (i < 0) continue;
        faces[static_cast<size_t>(i)].push_back(f);
        for (int32_t v : mesh.FaceVertices(f)) side[static_cast<size_t>(i)] += mesh.Vertices()[static_cast<size_t>(v)].co[axis];
    }
    std::vector<uint8_t> done(static_cast<size_t>(islandCount), 0);
    int32_t stacked = 0;
    for (int32_t a = 0; a < islandCount; ++a) {
        if (done[static_cast<size_t>(a)]) continue;
        if (faces[static_cast<size_t>(a)].empty()) continue;
        const int32_t b = MirrorIsland(a, faces, twinFace, islandOf);
        if (b < 0 || done[static_cast<size_t>(b)]) continue;
        // Only a pair stacked before the unwrap (Mirror and Symmetrize leave
        // one so): two halves the artist laid apart stay apart.
        if (!TwinCornersAgree(mesh, faces[static_cast<size_t>(a)], twin, twinFace)) continue;
        done[static_cast<size_t>(a)] = done[static_cast<size_t>(b)] = 1;
        // The + side leads; its twin takes its UVs corner for corner.
        const int32_t lead = side[static_cast<size_t>(a)] >= side[static_cast<size_t>(b)] ? a : b;
        for (int32_t f : faces[static_cast<size_t>(lead)]) {
            const int32_t g = twinFace[static_cast<size_t>(f)];
            const std::vector<int32_t> from = mesh.FaceLoops(f);
            for (int32_t l : mesh.FaceLoops(g)) {
                const int32_t want = twin[static_cast<size_t>(mesh.Loops()[static_cast<size_t>(l)].v)];
                for (int32_t k : from) {
                    if (mesh.Loops()[static_cast<size_t>(k)].v != want) continue;
                    uv[static_cast<size_t>(l) * 2] = uv[static_cast<size_t>(k) * 2];
                    uv[static_cast<size_t>(l) * 2 + 1] = uv[static_cast<size_t>(k) * 2 + 1];
                    break;
                }
            }
        }
        ++stacked;
    }
    return stacked;
}

std::vector<size_t> StackOf(const MeshData& mesh, int axis, const std::vector<std::vector<int32_t>>& islands, const std::vector<uint8_t>& apart) {
    std::vector<size_t> of(islands.size());
    for (size_t i = 0; i < islands.size(); ++i) of[i] = i;
    if (axis < 0 || axis > 2 || islands.size() < 2) return of;
    std::vector<int32_t> islandOf(mesh.Faces().size(), -1);
    for (size_t i = 0; i < islands.size(); ++i)
        for (int32_t f : islands[i]) islandOf[static_cast<size_t>(f)] = static_cast<int32_t>(i);
    const std::vector<int32_t> twin = Twins(mesh, axis);
    const std::vector<int32_t> twinFace = TwinFaces(mesh, twin, islandOf);
    auto alone = [&](size_t i) {
        if (apart.empty()) return false;
        for (int32_t f : islands[i]) if (apart[static_cast<size_t>(f)]) return true;
        return false;
    };
    for (size_t a = 0; a < islands.size(); ++a) {
        if (of[a] != a || alone(a)) continue;
        const int32_t b = MirrorIsland(static_cast<int32_t>(a), islands, twinFace, islandOf);
        if (b < 0 || static_cast<size_t>(b) < a || alone(static_cast<size_t>(b))) continue;
        // Twins in 3D that also lie on each other in the picture.
        if (TwinCornersAgree(mesh, islands[a], twin, twinFace)) of[static_cast<size_t>(b)] = a;
    }
    return of;
}

bool AnyStacked(const MeshData& mesh, int axis, const std::vector<uint8_t>& named) {
    if (!mesh.HasUVs()) return false;
    int32_t count = 0;
    const std::vector<int32_t> islandOf = UVIslands(mesh, nullptr, count);
    std::vector<std::vector<int32_t>> islands(static_cast<size_t>(count));
    for (size_t f = 0; f < islandOf.size(); ++f)
        if (islandOf[f] >= 0) islands[static_cast<size_t>(islandOf[f])].push_back(static_cast<int32_t>(f));
    const std::vector<size_t> of = StackOf(mesh, axis, islands, {});
    std::vector<uint8_t> inStack(islands.size(), 0);
    for (size_t i = 0; i < of.size(); ++i)
        if (of[i] != i) inStack[i] = inStack[of[i]] = 1;
    for (size_t f = 0; f < named.size() && f < islandOf.size(); ++f)
        if (named[f] && islandOf[f] >= 0 && inStack[static_cast<size_t>(islandOf[f])]) return true;
    return false;
}

bool RunUVFlip(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "faces", ids, present) || !present || ids.empty()) {
        error = "uvFlip: faces is an array of face ids, the islands to flip";
        return false;
    }
    const std::string axisWord = op.StringOr("axis", "u");
    if (axisWord != "u" && axisWord != "v") {
        error = "uvFlip: axis is \"u\" (left for right) or \"v\" (up for down)";
        return false;
    }
    const int k = axisWord == "u" ? 0 : 1;
    if (!mesh.HasUVs()) {
        error = "uvFlip: the mesh has no UVs: unwrap it first";
        return false;
    }
    int32_t count = 0;
    const std::vector<int32_t> islandOf = UVIslands(mesh, nullptr, count);
    std::vector<uint8_t> flip(static_cast<size_t>(count), 0);
    for (uint32_t id : ids) {
        const int32_t f = mesh.IndexOfFace(id);
        if (f == kNone) {
            error = "uvFlip: no face " + std::to_string(id);
            return false;
        }
        if (islandOf[static_cast<size_t>(f)] >= 0) flip[static_cast<size_t>(islandOf[static_cast<size_t>(f)])] = 1;
    }
    // Each island across the middle of its own box.
    std::vector<double> lo(static_cast<size_t>(count), 1e300), hi(static_cast<size_t>(count), -1e300);
    for (size_t f = 0; f < islandOf.size(); ++f) {
        const int32_t i = islandOf[f];
        if (i < 0 || !flip[static_cast<size_t>(i)]) continue;
        for (int32_t l : mesh.FaceLoops(static_cast<int32_t>(f))) {
            const double x = mesh.Loops()[static_cast<size_t>(l)].uv[k];
            lo[static_cast<size_t>(i)] = std::min(lo[static_cast<size_t>(i)], x);
            hi[static_cast<size_t>(i)] = std::max(hi[static_cast<size_t>(i)], x);
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    size_t islands = 0, faces = 0;
    for (int32_t i = 0; i < count; ++i) islands += flip[static_cast<size_t>(i)];
    for (size_t f = 0; f < islandOf.size(); ++f) {
        const int32_t i = islandOf[f];
        if (i < 0 || !flip[static_cast<size_t>(i)]) continue;
        ++faces;
        const double sum = lo[static_cast<size_t>(i)] + hi[static_cast<size_t>(i)];
        for (int32_t l : mesh.FaceLoops(static_cast<int32_t>(f))) {
            const float* p = mesh.Loops()[static_cast<size_t>(l)].uv;
            const double u = k == 0 ? sum - p[0] : p[0], v = k == 1 ? sum - p[1] : p[1];
            m->SetLoopUV(l, static_cast<float>(u), static_cast<float>(v));
        }
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = std::string("Flip ") + std::to_string(islands) + (islands == 1 ? " UV island" : " UV islands") + (k == 0 ? " left to right" : " top to bottom");
    out.factsJson = "\"flipped\":{\"islands\":" + std::to_string(islands) + ",\"faces\":" + std::to_string(faces) + "}";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
