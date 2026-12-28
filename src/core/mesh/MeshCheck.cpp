#include "mesh/MeshCheck.h"

#include "mesh/MeshData.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <unordered_map>
#include <vector>

namespace magerie::mesh {

namespace {

constexpr size_t kListed = 20;

std::string IdList(const std::vector<uint32_t>& ids) {
    std::string s = "[";
    for (size_t i = 0; i < ids.size() && i < kListed; ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

std::string Count(const char* key, const std::vector<uint32_t>& ids) {
    return std::string("\"") + key + "\":" + std::to_string(ids.size()) + ",\"" + key + "Ids\":" + IdList(ids);
}

std::string Num(double v) {
    char b[32];
    std::snprintf(b, sizeof b, "%.6g", v);
    return b;
}

// Whether face f runs from a to b (b right after a, round the face).
bool RunsFrom(const std::vector<int32_t>& vs, int32_t a, int32_t b) {
    for (size_t i = 0; i < vs.size(); ++i)
        if (vs[i] == a && vs[(i + 1) % vs.size()] == b) return true;
    return false;
}

} // namespace

MeshHealth CheckMesh(const MeshData& mesh, const CheckOptions& options) {
    const auto& faces = mesh.Faces();
    const auto& edges = mesh.Edges();
    const auto& verts = mesh.Vertices();
    auto counted = [&](int32_t f) { return options.hidden || !(faces[static_cast<size_t>(f)].flags & kHidden); };
    MeshHealth h;

    size_t hiddenFaces = 0;
    std::vector<char> usedVert(verts.size(), 0);
    for (int32_t f = 0; f < static_cast<int32_t>(faces.size()); ++f) {
        if (!counted(f)) {
            ++hiddenFaces;
            continue;
        }
        ++h.faces;
        const Face& face = faces[static_cast<size_t>(f)];
        h.triangles += face.corners >= 3 ? face.corners - 2 : 0;
        // Newell's normal: its length is twice the area.
        const std::vector<int32_t> vs = mesh.FaceVertices(f);
        double n[3] = {0, 0, 0};
        for (size_t i = 0; i < vs.size(); ++i) {
            usedVert[static_cast<size_t>(vs[i])] = 1;
            const float* a = verts[static_cast<size_t>(vs[i])].co;
            const float* b = verts[static_cast<size_t>(vs[(i + 1) % vs.size()])].co;
            n[0] += (a[1] - b[1]) * (a[2] + b[2]);
            n[1] += (a[2] - b[2]) * (a[0] + b[0]);
            n[2] += (a[0] - b[0]) * (a[1] + b[1]);
        }
        if (std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) * 0.5 < 1e-10) h.zeroArea.push_back(f);
    }
    h.hiddenFaces = options.hidden ? 0 : hiddenFaces;

    // As the mesh holds them: an edge's counted faces.
    for (int32_t e = 0; e < static_cast<int32_t>(edges.size()); ++e) {
        std::vector<int32_t> fs = mesh.EdgeFaces(e);
        fs.erase(std::remove_if(fs.begin(), fs.end(), [&](int32_t f) { return !counted(f); }), fs.end());
        const Edge& edge = edges[static_cast<size_t>(e)];
        if (fs.size() == 1) h.open.push_back(e);
        else if (fs.size() > 2) h.nonManifold.push_back(e);
        else if (fs.size() == 2) {
            // Two faces wound the same way run their shared edge from different ends.
            const bool a = RunsFrom(mesh.FaceVertices(fs[0]), edge.v[0], edge.v[1]);
            const bool b = RunsFrom(mesh.FaceVertices(fs[1]), edge.v[0], edge.v[1]);
            if (a == b) h.flipped.push_back(e);
        }
    }

    // Welded: the points at one place joined, across parts.
    const std::vector<int32_t> place = VertexPlaces(mesh, !options.hidden);
    struct Side { int count = 0, forward = 0; int32_t edge = -1; };
    std::unordered_map<uint64_t, Side> sides;
    for (int32_t f = 0; f < static_cast<int32_t>(faces.size()); ++f) {
        if (!counted(f)) continue;
        const std::vector<int32_t> vs = mesh.FaceVertices(f);
        for (size_t i = 0; i < vs.size(); ++i) {
            const int32_t a = vs[i], b = vs[(i + 1) % vs.size()];
            const int32_t pa = place[static_cast<size_t>(a)], pb = place[static_cast<size_t>(b)];
            if (pa == pb || pa == kNone || pb == kNone) continue;
            const uint64_t key = (static_cast<uint64_t>(std::min(pa, pb)) << 32) | static_cast<uint32_t>(std::max(pa, pb));
            Side& s = sides[key];
            if (s.count++ == 0) s.edge = mesh.FindEdge(a, b);
            if (pa < pb) ++s.forward;
        }
    }
    for (const auto& [key, s] : sides) {
        if (s.count == 1) h.weldedOpen.push_back(s.edge);
        else if (s.count > 2) h.weldedNonManifold.push_back(s.edge);
        else if (s.forward != 1) h.weldedFlipped.push_back(s.edge);
    }

    // Seam gaps: at one place, vertices of different parts whose weights
    // differ (by joint, past 1e-4).
    if (mesh.HasWeights()) {
        std::vector<int32_t> partOf(verts.size(), -1);
        for (int32_t f = 0; f < static_cast<int32_t>(faces.size()); ++f) {
            if (!counted(f)) continue;
            for (int32_t v : mesh.FaceVertices(f))
                if (partOf[static_cast<size_t>(v)] < 0) partOf[static_cast<size_t>(v)] = faces[static_cast<size_t>(f)].material;
        }
        const auto& weights = mesh.Weights();
        const auto weightOf = [&](int32_t v, uint16_t joint) {
            if (static_cast<size_t>(v) >= weights.size()) return 0.0f;
            const VertexWeights& w = weights[static_cast<size_t>(v)];
            float sum = 0;
            for (int k = 0; k < 4; ++k)
                if (w.weight[k] > 0 && w.joint[k] == joint) sum += w.weight[k];
            return sum;
        };
        const auto differ = [&](int32_t a, int32_t b) {
            for (int32_t from : {a, b}) {
                if (static_cast<size_t>(from) >= weights.size()) continue;
                const VertexWeights& w = weights[static_cast<size_t>(from)];
                for (int k = 0; k < 4; ++k)
                    if (w.weight[k] > 0 && std::fabs(weightOf(a, w.joint[k]) - weightOf(b, w.joint[k])) > 1e-4f) return true;
            }
            return false;
        };
        std::unordered_map<int32_t, std::vector<int32_t>> atPlace;
        for (int32_t v = 0; v < static_cast<int32_t>(verts.size()); ++v)
            if (partOf[static_cast<size_t>(v)] >= 0 && place[static_cast<size_t>(v)] != kNone) atPlace[place[static_cast<size_t>(v)]].push_back(v);
        for (const auto& [p, vs] : atPlace) {
            if (vs.size() < 2) continue;
            std::vector<char> gap(vs.size(), 0);
            for (size_t i = 0; i < vs.size(); ++i)
                for (size_t j = i + 1; j < vs.size(); ++j)
                    if (partOf[static_cast<size_t>(vs[i])] != partOf[static_cast<size_t>(vs[j])] && differ(vs[i], vs[j])) gap[i] = gap[j] = 1;
            bool any = false;
            for (size_t i = 0; i < vs.size(); ++i)
                if (gap[i]) {
                    h.seamGaps.push_back(vs[i]);
                    any = true;
                }
            h.seamGapPlaces += any ? 1 : 0;
        }
        std::sort(h.seamGaps.begin(), h.seamGaps.end());
    }

    for (char u : usedVert) h.verts += u;
    h.ok = h.nonManifold.empty() && h.flipped.empty() && h.zeroArea.empty() && h.weldedNonManifold.empty() && h.weldedFlipped.empty();
    if (options.axis >= 0 && options.axis <= 2) {
        const int axis = options.axis;
        h.axis = axis;
        const Unpaired found = FindUnpaired(mesh, axis);
        h.unpaired = found.verts;
        h.unpairedFaces = found.faces;
        h.tolerance = found.tolerance;
        h.unpairedPlaces = found.places;
        // A centre point: its own twin, so it should lie on the plane.
        const std::vector<int32_t> twin = Twins(mesh, axis, found.tolerance, true);
        for (size_t v = 0; v < verts.size(); ++v) {
            if (twin[v] != static_cast<int32_t>(v) || !usedVert[v]) continue;
            const double off = std::fabs(verts[v].co[axis]);
            if (off <= kExactTwin) continue;
            h.offPlane.push_back(static_cast<int32_t>(v));
            h.offPlaneLargest = std::max(h.offPlaneLargest, off);
        }
        h.ok = h.ok && h.unpaired.empty() && h.unpairedFaces.empty() && h.offPlane.empty();
    }
    return h;
}

std::string CheckJson(const MeshData& mesh, const CheckOptions& options) {
    const MeshHealth h = CheckMesh(mesh, options);
    const auto& faces = mesh.Faces();
    const auto& edges = mesh.Edges();
    const auto& verts = mesh.Vertices();
    // Indices to the ids the answer names (a welded edge with no edge: 0).
    const auto edgeIds = [&](const std::vector<int32_t>& es, bool sorted) {
        std::vector<uint32_t> ids;
        for (int32_t e : es) ids.push_back(e >= 0 ? edges[static_cast<size_t>(e)].id : 0);
        if (sorted) std::sort(ids.begin(), ids.end());
        return ids;
    };
    const auto faceIds = [&](const std::vector<int32_t>& fs) {
        std::vector<uint32_t> ids;
        for (int32_t f : fs) ids.push_back(faces[static_cast<size_t>(f)].id);
        return ids;
    };
    const auto vertIds = [&](const std::vector<int32_t>& vs) {
        std::vector<uint32_t> ids;
        for (int32_t v : vs) ids.push_back(verts[static_cast<size_t>(v)].id);
        return ids;
    };
    std::string s = "{\"verts\":" + std::to_string(h.verts) + ",\"faces\":" + std::to_string(h.faces) +
                    ",\"triangles\":" + std::to_string(h.triangles) + ",\"hiddenFaces\":" + std::to_string(h.hiddenFaces);
    s += "," + Count("open", edgeIds(h.open, false)) + "," + Count("nonManifold", edgeIds(h.nonManifold, false)) + "," +
         Count("flipped", edgeIds(h.flipped, false)) + "," + Count("zeroArea", faceIds(h.zeroArea));
    s += ",\"welded\":{" + Count("open", edgeIds(h.weldedOpen, true)) + "," + Count("nonManifold", edgeIds(h.weldedNonManifold, true)) + "," +
         Count("flipped", edgeIds(h.weldedFlipped, true)) + "}";
    s += ",\"seamGaps\":" + std::to_string(h.seamGapPlaces) + ",\"seamGapVerts\":" + std::to_string(h.seamGaps.size()) +
         ",\"seamGapsIds\":" + IdList(vertIds(h.seamGaps));
    if (h.axis >= 0) {
        const std::vector<uint32_t> unpaired = vertIds(h.unpaired);
        // unpaired counts places (copies at one place once), unpairedVerts every vertex.
        s += std::string(",\"symmetry\":\"") + "xyz"[h.axis] + "\",\"tolerance\":" + Num(h.tolerance) + ",\"unpaired\":" + std::to_string(h.unpairedPlaces) +
             ",\"unpairedVerts\":" + std::to_string(unpaired.size()) + ",\"unpairedIds\":" + IdList(unpaired) + "," + Count("unpairedFaces", faceIds(h.unpairedFaces)) +
             "," + Count("offPlane", vertIds(h.offPlane)) + ",\"offPlaneLargest\":" + Num(h.offPlaneLargest);
    }
    s += std::string(",\"ok\":") + (h.ok ? "true" : "false") + "}";
    return s;
}

} // namespace magerie::mesh
