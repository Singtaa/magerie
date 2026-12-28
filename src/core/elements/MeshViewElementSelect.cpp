// The selection carried from one mode to another (Maya's convert): a
// vertex, edge or face selection down to its vertices, then up to the
// target's elements those vertices make whole (from faces, their own edges).
// Apart from MeshViewElement.cpp to keep that file under the size cap.

#include "elements/MeshViewElement.h"

namespace magerie {

using mesh::EditMode;

void MeshViewElement::ConvertSelection(EditMode from, EditMode to) {
    const mesh::MeshData* mp = Mesh();
    if (!mp) return;
    const mesh::MeshData& m = *mp;
    // What `from` has selected, as a vertex mark and an edge mark.
    std::vector<uint8_t> vSel(m.Vertices().size(), 0), eSel(m.Edges().size(), 0), fSel(m.Faces().size(), 0);
    bool any = false;
    for (size_t i = 0; i < m.Vertices().size(); ++i) if (from == EditMode::Vertex && (m.Vertices()[i].flags & mesh::kSelected)) vSel[i] = 1, any = true;
    for (size_t i = 0; i < m.Edges().size(); ++i) if (from == EditMode::Edge && (m.Edges()[i].flags & mesh::kSelected)) eSel[i] = 1, any = true;
    for (size_t i = 0; i < m.Faces().size(); ++i) if (from == EditMode::Face && (m.Faces()[i].flags & mesh::kSelected)) fSel[i] = 1, any = true;
    if (!any) return;
    // Down to vertices first, then up to the target where whole.
    if (from == EditMode::Edge)
        for (size_t i = 0; i < eSel.size(); ++i) if (eSel[i]) for (int32_t v : m.Edges()[i].v) vSel[static_cast<size_t>(v)] = 1;
    if (from == EditMode::Face)
        for (size_t i = 0; i < fSel.size(); ++i) if (fSel[i]) for (int32_t v : m.FaceVertices(static_cast<int32_t>(i))) vSel[static_cast<size_t>(v)] = 1;
    std::vector<uint32_t> ids;
    if (to == EditMode::Vertex) {
        for (size_t i = 0; i < vSel.size(); ++i) if (vSel[i]) ids.push_back(m.Vertices()[i].id);
    } else if (to == EditMode::Edge) {
        for (size_t i = 0; i < m.Edges().size(); ++i) {
            const mesh::Edge& e = m.Edges()[i];
            const bool whole = vSel[static_cast<size_t>(e.v[0])] && vSel[static_cast<size_t>(e.v[1])];
            // From faces: the faces' own edges (a vertex test would add the
            // edges between two selected faces' corners too).
            bool fromFace = false;
            if (from == EditMode::Face) for (int32_t f : m.EdgeFaces(static_cast<int32_t>(i))) if (fSel[static_cast<size_t>(f)]) fromFace = true;
            if (from == EditMode::Face ? fromFace : whole) ids.push_back(e.id);
        }
    } else {
        for (size_t i = 0; i < m.Faces().size(); ++i) {
            bool whole = true;
            for (int32_t v : m.FaceVertices(static_cast<int32_t>(i))) if (!vSel[static_cast<size_t>(v)]) whole = false;
            if (whole) ids.push_back(m.Faces()[i].id);
        }
    }
    std::string op = std::string("{\"op\":\"select\",\"mode\":\"set\",\"") +
                     (to == EditMode::Vertex ? "verts" : to == EditMode::Edge ? "edges" : "faces") + "\":[";
    for (size_t i = 0; i < ids.size(); ++i) op += (i ? "," : "") + std::to_string(ids[i]);
    RunOp(op + "]}");
}

}  // namespace magerie
