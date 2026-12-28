#include "mesh/MeshEditorDraw.h"

#include "mesh/MeshDraw.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

void Line(std::vector<float>& to, const float* a, const float* b, MeshInk ink, float opacity = 1.0f) {
    to.insert(to.end(), {a[0], a[1], a[2], b[0], b[1], b[2], static_cast<float>(ink), opacity});
}

void Line(MeshDrawList& out, const float* a, const float* b, MeshInk ink, float opacity = 1.0f) {
    Line(out.lines, a, b, ink, opacity);
}

void Join(MeshDrawList& out, const float* p, MeshInk ink) {
    out.joins.insert(out.joins.end(), {p[0], p[1], p[2], static_cast<float>(ink)});
}

// Grid lines on the ground (y = 0), each cut into pieces whose opacity falls
// off with distance, so the grid fades out instead of ending at a hard edge.
// They go in `ground`: under the mesh, never over it.
void AppendGrid(const EditorOverlay& o, MeshDrawList& out) {
    const int n = std::max(1, o.gridLines);
    const double step = o.gridStep > 0 ? o.gridStep : 1.0;
    const double reach = n * step;
    constexpr int kPieces = 16;
    for (int axis = 0; axis < 2; ++axis) {
        for (int i = -n; i <= n; ++i) {
            const double c = i * step;
            MeshInk ink = (i % 5 == 0) ? kInkGridMajor : kInkGrid;
            // The line through the origin is the other axis: z = 0 runs along X.
            if (i == 0) ink = axis == 0 ? kInkAxisX : kInkAxisZ;
            for (int k = 0; k < kPieces; ++k) {
                const double t0 = -reach + 2 * reach * k / kPieces, t1 = -reach + 2 * reach * (k + 1) / kPieces;
                const double mid = 0.5 * (t0 + t1);
                const double d = std::sqrt(mid * mid + c * c) / reach;
                const float opacity = static_cast<float>(std::clamp(1.0 - d * d, 0.0, 1.0));
                if (opacity <= 0.0f) continue;
                float a[3], b[3];
                if (axis == 0) {  // along X at z = c
                    a[0] = static_cast<float>(t0); a[1] = 0; a[2] = static_cast<float>(c);
                    b[0] = static_cast<float>(t1); b[1] = 0; b[2] = static_cast<float>(c);
                } else {          // along Z at x = c
                    a[0] = static_cast<float>(c); a[1] = 0; a[2] = static_cast<float>(t0);
                    b[0] = static_cast<float>(c); b[1] = 0; b[2] = static_cast<float>(t1);
                }
                Line(out.ground, a, b, ink, opacity);
            }
        }
    }
}

bool FrontFacing(const MeshData& m, int32_t f, const EditorOverlay& o) {
    double n[3];
    m.FaceNormal(f, n);
    if (o.ortho) return n[0] * o.forward[0] + n[1] * o.forward[1] + n[2] * o.forward[2] < 0;
    const float* p = m.Vertices()[static_cast<size_t>(m.FaceVertices(f)[0])].co;
    return n[0] * (o.eye[0] - p[0]) + n[1] * (o.eye[1] - p[1]) + n[2] * (o.eye[2] - p[2]) > 0;
}

// The outline: edges between a face turned to the eye and one turned away,
// and open edges. Exact for a closed mesh's silhouette from any view.
void AppendSilhouette(const MeshData& m, const EditorOverlay& o, MeshInk ink, MeshDrawList& out) {
    const auto& verts = m.Vertices();
    std::vector<int8_t> front(m.Faces().size(), -1);
    auto isFront = [&](int32_t f) {
        int8_t& s = front[static_cast<size_t>(f)];
        if (s < 0) s = FrontFacing(m, f, o) ? 1 : 0;
        return s == 1;
    };
    std::vector<uint8_t> ends(verts.size(), 0);
    for (size_t ei = 0; ei < m.Edges().size(); ++ei) {
        const Edge& e = m.Edges()[ei];
        if (e.flags & kHidden) continue;
        const std::vector<int32_t> fs = m.EdgeFaces(static_cast<int32_t>(ei));
        bool outline = fs.size() == 1;
        if (fs.size() >= 2) {
            bool anyFront = false, anyBack = false;
            for (int32_t f : fs) (isFront(f) ? anyFront : anyBack) = true;
            outline = anyFront && anyBack;
        }
        if (!outline) continue;
        Line(out, verts[static_cast<size_t>(e.v[0])].co, verts[static_cast<size_t>(e.v[1])].co, ink);
        ends[static_cast<size_t>(e.v[0])] = ends[static_cast<size_t>(e.v[1])] = 1;
    }
    for (size_t vi = 0; vi < verts.size(); ++vi)
        if (ends[vi]) Join(out, verts[vi].co, ink);
}

} // namespace

double GridStepFor(const MeshData& m) {
    double mn[3], mx[3];
    return m.Bounds(mn, mx) ? GridStepForBox(mn, mx) : GridStepForBox(nullptr, nullptr);
}

void AppendGroundGrid(const EditorOverlay& o, MeshDrawList& out) { AppendGrid(o, out); }

double GridStepForBox(const double* mn, const double* mx) {
    double size = 1.0;
    if (mn && mx) size = std::max({mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 1e-3});
    // 1, 2.5 or 5 times a power of ten, nearest a quarter of the size.
    const double want = size / 4.0;
    const double decade = std::pow(10.0, std::floor(std::log10(want)));
    double best = decade;
    for (double k : {1.0, 2.5, 5.0, 10.0})
        if (std::fabs(std::log(k * decade / want)) < std::fabs(std::log(best / want))) best = k * decade;
    return best;
}

void BuildEditorDrawList(const MeshData& m, const EditorOverlay& o, MeshDrawList& out) {
    out = MeshDrawList{};
    BuildEditorSurface(m, o, out);
    AppendEditorOverlay(m, o, out);
}

void BuildEditorSurface(const MeshData& m, const EditorOverlay& o, MeshDrawList& out) {
    const auto& faces = m.Faces();
    // Faces: tinted when selected in Face Mode, the hovered one lit faintly;
    // under symmetry the selection's mirror lights in the hover ink.
    std::vector<uint8_t> faceInks(faces.size(), 0);
    if (o.mode == EditMode::Face) {
        const std::vector<uint8_t> mirrored = o.symmetry >= 0 ? MirroredSelection(m, o.symmetry, 2) : std::vector<uint8_t>{};
        for (size_t fi = 0; fi < faces.size(); ++fi)
            if (faces[fi].flags & kSelected) faceInks[fi] = kInkSelected;
            else if (fi < mirrored.size() && mirrored[fi] != 0) faceInks[fi] = kInkHover;
        if (o.hover != kNone && static_cast<size_t>(o.hover) < faces.size() && faceInks[static_cast<size_t>(o.hover)] == 0)
            faceInks[static_cast<size_t>(o.hover)] = kInkHover;
    }
    // The part the Parts panel hovers, lit faintly in every mode.
    if (o.hoverPart >= 0)
        for (size_t fi = 0; fi < faces.size(); ++fi)
            if (faces[fi].material == o.hoverPart && faceInks[fi] == 0) faceInks[fi] = kInkHover;
    BuildSurface(m, &faceInks, out, false, o.uvs, SurfaceOrder::BySlot, nullptr, o.weights.empty() ? nullptr : &o.weights, &o.glowLayers);
}

std::vector<float> JointWeights(const MeshData& m, const std::vector<uint32_t>& jointIds) {
    std::vector<float> out;
    if (!m.HasWeights()) return out;
    out.assign(m.Vertices().size(), 0.0f);
    // A weight names its joint by index in the rig; the selection by id.
    std::vector<uint32_t> joints;
    if (const Rig* rig = m.GetRig())
        for (size_t i = 0; i < rig->joints.size(); ++i)
            if (std::find(jointIds.begin(), jointIds.end(), rig->joints[i].id) != jointIds.end()) joints.push_back(static_cast<uint32_t>(i));
    const auto& weights = m.Weights();
    for (size_t v = 0; v < out.size() && v < weights.size(); ++v) {
        float sum = 0;
        for (int k = 0; k < 4; ++k)
            if (weights[v].weight[k] > 0 && std::find(joints.begin(), joints.end(), weights[v].joint[k]) != joints.end()) sum += weights[v].weight[k];
        out[v] = std::min(sum, 1.0f);
    }
    return out;
}

void AppendEditorOverlay(const MeshData& m, const EditorOverlay& o, MeshDrawList& out) {
    const auto& verts = m.Vertices();
    const auto& faces = m.Faces();
    const auto& edges = m.Edges();

    // Under symmetry the selection's mirror lights faintly, in the hover
    // inks: the ops reach it too.
    const int kind = o.mode == EditMode::Vertex ? 0 : o.mode == EditMode::Edge ? 1 : o.mode == EditMode::Face ? 2 : -1;
    const std::vector<uint8_t> mirrored = o.symmetry >= 0 && kind >= 0 ? MirroredSelection(m, o.symmetry, kind) : std::vector<uint8_t>{};
    auto isMirrored = [&](size_t i) { return i < mirrored.size() && mirrored[i] != 0; };

    if (o.grid) AppendGrid(o, out);

    if (o.mode == EditMode::Object) {
        // UV seams show in every mode, red as in Blender (the X axis's ink),
        // but on the Skeleton editor's glass: there a seam between two
        // submeshes (each unwrapped alone) reads as a fault in the join.
        for (const Edge& e : edges)
            if (o.seams && (e.flags & kSeam) && !(e.flags & kHidden))
                Line(out, verts[static_cast<size_t>(e.v[0])].co, verts[static_cast<size_t>(e.v[1])].co, kInkAxisX);
        if (o.objectSelected) AppendSilhouette(m, o, kInkSilhouette, out);
        else if (o.objectHovered) AppendSilhouette(m, o, kInkHover, out);
        // The hovered part's rim: where its faces meet another part's, or end.
        if (o.hoverPart >= 0)
            for (size_t ei = 0; ei < edges.size(); ++ei) {
                if (edges[ei].flags & kHidden) continue;
                size_t in = 0, all = 0;
                for (int32_t f : m.EdgeFaces(static_cast<int32_t>(ei))) {
                    ++all;
                    in += faces[static_cast<size_t>(f)].material == o.hoverPart && !(faces[static_cast<size_t>(f)].flags & kHidden);
                }
                if (in > 0 && (in < all || all == 1))
                    Line(out, verts[static_cast<size_t>(edges[ei].v[0])].co, verts[static_cast<size_t>(edges[ei].v[1])].co, kInkHover);
            }
        return;
    }

    // The wire: plain edges, seams (red), then selected, then the hovered
    // one on top.
    std::vector<uint8_t> edgeInk(edges.size(), kInkEdge);
    for (size_t ei = 0; ei < edges.size(); ++ei) {
        if (edges[ei].flags & kSeam) edgeInk[ei] = kInkAxisX;
        bool sel = false, twin = false;
        if (o.mode == EditMode::Edge) {
            sel = (edges[ei].flags & kSelected) != 0;
            twin = isMirrored(ei);
        }
        if (o.mode == EditMode::Face)
            for (int32_t f : m.EdgeFaces(static_cast<int32_t>(ei))) {
                if (faces[static_cast<size_t>(f)].flags & kSelected) sel = true;
                if (isMirrored(static_cast<size_t>(f))) twin = true;
            }
        if (sel) edgeInk[ei] = kInkSelected;
        else if (twin) edgeInk[ei] = kInkHover;
    }
    if (o.mode == EditMode::Edge && o.hover != kNone && static_cast<size_t>(o.hover) < edges.size()) edgeInk[static_cast<size_t>(o.hover)] = kInkHover;
    std::vector<uint8_t> vertInk(verts.size(), 255);
    for (uint8_t ink : {kInkEdge, kInkAxisX, kInkSelected, kInkHover}) {
        for (size_t ei = 0; ei < edges.size(); ++ei) {
            const Edge& e = edges[ei];
            if ((e.flags & kHidden) || edgeInk[ei] != ink) continue;
            Line(out, verts[static_cast<size_t>(e.v[0])].co, verts[static_cast<size_t>(e.v[1])].co, static_cast<MeshInk>(ink));
            for (int32_t v : e.v) vertInk[static_cast<size_t>(v)] = ink;
        }
    }
    // A join per line end, in the ink of the last line drawn there.
    for (uint8_t ink : {kInkEdge, kInkAxisX, kInkSelected, kInkHover})
        for (size_t vi = 0; vi < verts.size(); ++vi)
            if (vertInk[vi] == ink) Join(out, verts[vi].co, static_cast<MeshInk>(ink));

    if (o.mode == EditMode::Vertex) {
        // The rings first, so no ring covers a neighbour's fill.
        for (size_t vi = 0; vi < verts.size(); ++vi)
            if (!(verts[vi].flags & kHidden)) Join(out, verts[vi].co, kInkVertexRing);
        for (uint8_t ink : {kInkVertex, kInkVertexSelected, kInkVertexHover}) {
            for (size_t vi = 0; vi < verts.size(); ++vi) {
                if (verts[vi].flags & kHidden) continue;
                uint8_t mine = (verts[vi].flags & kSelected) ? kInkVertexSelected : isMirrored(vi) ? kInkVertexHover : kInkVertex;
                if (static_cast<int32_t>(vi) == o.hover) mine = kInkVertexHover;
                if (mine == ink) Join(out, verts[vi].co, static_cast<MeshInk>(ink));
            }
        }
    }
    for (size_t i = 0; i + 2 < o.marks.size(); i += 3) Join(out, &o.marks[i], kInkVertexRing);
    for (size_t i = 0; i + 2 < o.marks.size(); i += 3) Join(out, &o.marks[i], kInkVertexHover);
}

} // namespace magerie::mesh

namespace magerie::mesh {

namespace {

// A plane's own right and up, and the axis it faces, in world space.
void PlaneAxes(const ImagePlane& plane, double right[3], double up[3]) {
    for (int k = 0; k < 3; ++k) right[k] = up[k] = 0;
    switch (plane.view) {
        case PlaneView::Front: right[0] = 1; up[1] = 1; break;      // seen from +Z
        case PlaneView::Side: right[2] = -1; up[1] = 1; break;      // seen from +X
        case PlaneView::Top: right[0] = 1; up[2] = -1; break;       // seen from +Y
    }
    if (plane.flip) for (int k = 0; k < 3; ++k) right[k] = -right[k];
}

} // namespace

void PlaneCorners(const ImagePlane& plane, double aspect, double bottomLeft[3], double bottomRight[3], double topLeft[3]) {
    double r[3], u[3];
    PlaneAxes(plane, r, u);
    const double h = plane.height > 0 ? plane.height : 0;
    const double w = h * (aspect > 0 ? aspect : 1);
    // Front and Side stand on the ground; Top lies on it, centred.
    const double base = plane.view == PlaneView::Top ? plane.up - 0.5 * h : plane.up;
    for (int k = 0; k < 3; ++k) {
        const double c = r[k] * plane.across + u[k] * base;
        bottomLeft[k] = c - r[k] * 0.5 * w;
        bottomRight[k] = c + r[k] * 0.5 * w;
        topLeft[k] = bottomLeft[k] + u[k] * h;
    }
}

bool PlaneFacesCamera(const ImagePlane& plane, const OrbitCamera& camera) {
    if (!camera.ortho || plane.height <= 0 || plane.opacity <= 0) return false;
    const CameraBasis b = BasisOf(camera);
    const int axis = plane.view == PlaneView::Front ? 2 : plane.view == PlaneView::Side ? 0 : 1;
    return std::fabs(b.forward[axis]) > 0.99996;   // within about half a degree
}

} // namespace magerie::mesh
