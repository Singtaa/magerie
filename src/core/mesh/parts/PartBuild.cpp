#include "mesh/parts/PartBuild.h"

#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"

#include <cmath>

namespace magerie::mesh {

void MarkUvSeams(MeshData& m) {
    const std::vector<Loop>& loops = m.Loops();
    std::vector<int32_t> cut;
    const std::vector<Edge>& edges = m.Edges();
    for (size_t ei = 0; ei < edges.size(); ++ei) {
        const int32_t first = edges[ei].loop;
        if (first == kNone) continue;
        // The UV each face gives vertex `v` along this edge.
        auto uvAt = [&](int32_t l, int32_t v) -> const float* {
            const Loop& a = loops[static_cast<size_t>(l)];
            return a.v == v ? a.uv : loops[static_cast<size_t>(a.next)].uv;
        };
        const int32_t ends[2] = {edges[ei].v[0], edges[ei].v[1]};
        bool split = false;
        for (int32_t l = loops[static_cast<size_t>(first)].radialNext; l != first && !split; l = loops[static_cast<size_t>(l)].radialNext) {
            for (int32_t v : ends) {
                const float* a = uvAt(first, v);
                const float* b = uvAt(l, v);
                if (std::fabs(a[0] - b[0]) > 1e-6f || std::fabs(a[1] - b[1]) > 1e-6f) split = true;
            }
        }
        if (split) cut.push_back(static_cast<int32_t>(ei));
    }
    if (cut.empty()) return;
    std::vector<Edge>& out = m.MutableEdges();
    for (int32_t ei : cut) out[static_cast<size_t>(ei)].flags |= kSeam;
}

std::shared_ptr<MeshData> BuildPart(const MeshData& mesh, OpOutcome& out, const std::function<bool(MeshData&)>& build) {
    auto built = std::make_shared<MeshData>();
    built->SetNextIds(mesh.NextVertexId(), mesh.NextEdgeId(), mesh.NextFaceId());
    if (!build(*built)) return nullptr;
    MarkUvSeams(*built);
    built->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    for (const auto& e : built->Vertices()) out.made.verts.push_back(e.id);
    for (const auto& e : built->Edges()) out.made.edges.push_back(e.id);
    for (const auto& e : built->Faces()) out.made.faces.push_back(e.id);
    std::sort(out.made.verts.begin(), out.made.verts.end());
    std::sort(out.made.edges.begin(), out.made.edges.end());
    std::sort(out.made.faces.begin(), out.made.faces.end());
    out.edit = true;
    out.geometry = true;
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return built;
}

} // namespace magerie::mesh
