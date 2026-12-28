#pragma once

// Picking in the 3D editor (docs/design/3d-mesh.md, 7.4), on the CPU and the
// same on both platforms: a ray picks the nearest face; vertices and edges
// pick by screen distance to their projection, and only where nothing hides
// them (unless X-ray). Box select projects every candidate.
//
// Phase 2a tests every triangle (a fan per face); the BVH of 7.4 comes when
// a mesh outgrows it (the 1 ms click budget holds to about 20k triangles).

#include "mesh/MeshNav.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {

// What a pick looks for: Object Mode picks the mesh as a whole.
enum class PickKind : uint8_t { Object, Vertex, Edge, Face };

// Screen pixels within which a vertex or an edge is under the pointer.
constexpr double kPickRadius = 8.0;

struct PickView {
    OrbitCamera camera;
    double width = 1, height = 1;  // viewport pixels
    bool xray = false;             // hidden elements pick too
    double Aspect() const { return height > 0 ? width / height : 1.0; }
};

struct PickHit {
    PickKind kind = PickKind::Object;
    int32_t index = kNone;  // vertex, edge or face index; for Object, the face hit
    uint32_t id = 0;        // its stable id (0 for none)
    double depth = 0;       // along the view, metres
    bool Hit() const { return index != kNone; }
};

// The element of `kind` under screen point (sx, sy); none when nothing is.
PickHit Pick(const MeshData& mesh, const PickView& view, PickKind kind, double sx, double sy);

// A flat view: orthographic, straight along an axis (Front, Side, Top and
// their backs, the view cube's faces).
bool FlatView(const OrbitCamera& camera);

// Every element of `kind` inside the screen rectangle (any corner order):
// vertices by their point, edges with both ends inside, faces by their
// centre; visible ones only unless X-ray or a flat view, where the box
// takes the back as well as the front (a click still takes what it sees).
// Indices, ascending.
std::vector<int32_t> BoxSelect(const MeshData& mesh, const PickView& view, PickKind kind, double x0, double y0, double x1, double y1);

// The face under screen point (sx, sy), and the picture's place there: the
// corners' UVs blended across the hit triangle of the face's fan. kNone,
// and uv untouched, over nothing.
int32_t PickSurface(const MeshData& mesh, const PickView& view, double sx, double sy, double uv[2]);
// How many screen pixels one unit of UV spans on `face` as `view` shows it:
// the square root of its area on screen over its area in the UVs (0 for a
// face with no UV area, or one behind the eye). A brush sized in picture
// pixels converts to screen pixels with it.
double SurfaceScale(const MeshData& mesh, const PickView& view, int32_t face);

// The nearest face hit along a ray (t in metres), or kNone; with `part`,
// only that submesh's faces.
int32_t RayFace(const MeshData& mesh, const double origin[3], const double dir[3], double& t, int32_t part = -1);

// True when the point is not hidden by any face from the eye.
bool VisibleFromEye(const MeshData& mesh, const OrbitCamera& camera, const double p[3]);

} // namespace magerie::mesh
