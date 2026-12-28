#pragma once

// From a mesh to what the renderer draws (core/MeshView.h): triangulated
// surfaces with flat or smooth normals, overlay lines with their joins, and
// the orbit camera's matrices.

#include "mesh/MeshData.h"
#include "MeshView.h"

namespace magerie::json { class Value; }

namespace magerie::mesh {

// Every visible face, triangulated (a fan for a convex face, ear clipping in
// the face's plane otherwise), each corner its own surface vertex so a flat
// face keeps its normal; a smooth face's corners take the vertex normal of
// the smooth faces around it, or, at a vertex with a hard edge (kSharp), of
// the smooth faces reached without crossing one: a normal a corner. With `lines`, every visible edge as a line
// (unselected first, so selected ones draw on top) and a join at each line
// end. An edge is selected when it or a face beside it is.
void BuildDrawList(const MeshData& mesh, bool lines, MeshDrawList& out);
// BuildDrawList's two halves, for the 3D editor's own list (MeshEditorDraw):
// the surfaces appended with an ink per face (null: ink 1 for a selected
// face, else 0), and every visible edge as a line with its joins.
// `hidden` true takes the hidden faces too: a file out holds the whole mesh.
// `uvs` true fills the list's UVs beside the corners (a textured draw). A mesh
// with painted colours fills the list's colours.
// `order` BySlot (a draw, not a file) groups the triangles by their part's
// material slot into the list's `ranges`, when the mesh has more than one. A
// scoped enum, so a pointer never lands here as a bool.
// With `runs`, one run a face drawn, in face order: where its corners and
// triangles start in `out` and how many (a face's corners are its own, so a
// run can be copied out whole: SceneView splits a mesh by material so).
// Under BySlot a run's triangles are where the grouping put them.
enum class SurfaceOrder : uint8_t { Faces, BySlot };
struct SurfaceFaceRun {
    int32_t face = 0;
    uint32_t corner = 0, corners = 0;       // into surface / 8 (and uvs / 2, colors / 4)
    uint32_t triangle = 0, triangles = 0;   // into triangles / 3
};
// `vertexWeights` (one a vertex): each corner's eighth float, the Weights
// view's (MeshView.h); null, 0.
void BuildSurface(const MeshData& mesh, const std::vector<uint8_t>* faceInks, MeshDrawList& out, bool hidden = false, bool uvs = false,
                  SurfaceOrder order = SurfaceOrder::Faces, std::vector<SurfaceFaceRun>* runs = nullptr,
                  const std::vector<float>* vertexWeights = nullptr, const std::vector<uint8_t>* glowLayers = nullptr);
// The slots whose glow lies by the second UVs (MaterialSlot::glowSecondUVs)
// and has a picture in `glows`: each is drawn once more, over its own faces,
// as a layer that is only light (docs/design/3d-second-uvs.md). BuildSurface
// (BySlot, with `uvs`) lays them, layer i in the draw's slot
// Slots().size() + i, which FillSlotSpecs fills. No more than the draw has
// slots left for. Only for the Lit look: the others show no glow.
std::vector<uint8_t> GlowLayers(const MeshData& mesh, void* const* glows, size_t glowCount);
// Whether slot `slot`'s glow picture has UVs to lie by: the second set when
// the slot is on it, else the first.
bool GlowHasUVs(const MeshData& mesh, size_t slot);
// The mesh's material slots into `spec` (slotCount and each slot's colour,
// mode, cutoff, sides, unlit); pictures[i] is slot i's picture texture, or
// null (slot 0's null keeps spec.albedo). A mesh on the single default slot
// with no colour set leaves slotCount 0, drawing as before. glows[i] is the
// picture of the light slot i gives off (its material's Emissive), or null;
// GlowLayers' slots follow the mesh's own.
void FillSlotSpecs(const MeshData& mesh, void* const* pictures, size_t pictureCount, MeshViewSpec& spec,
                   void* const* glows = nullptr, size_t glowCount = 0);
// The Slots view (kMeshShadingSlots), after FillSlotSpecs: every slot the
// mesh has drawn opaque in its swatch (MeshSlots.h, SlotSwatch), no picture,
// in the editor's light; the spec becomes a Lit one.
void ApplySlotsLook(const MeshData& mesh, MeshViewSpec& spec);
// A face cut into triangles as the surface draws it (a fan when convex, ear
// clipping in its plane else): corner numbers (0..n-1) in triples.
void FaceTriangles(const MeshData& mesh, int32_t face, std::vector<uint32_t>& out);
// `marks` false draws every edge as unselected (a picture's wireframe).
void AppendEdgeLines(const MeshData& mesh, MeshDrawList& out, bool marks = true);

// The camera that orbits a target, Maya's and Unity's: yaw about +Y, pitch
// up from the ground plane, both in degrees; distance in metres.
struct OrbitCamera {
    double target[3] = {0, 0, 0};
    double yaw = 45.0;
    double pitch = 30.0;
    double distance = 3.0;
    double fovY = 35.0;
    // Orthographic (the view cube's centre, and the snapped views): parallel
    // rays, showing at the target what the perspective view shows there, a
    // view distance * tan(fovY / 2) high. Dolly still zooms by the distance.
    bool ortho = false;
};

// The preview's default view of `mesh`: the yaw and pitch above, target and
// distance framing its bounds whole at `aspect` (width / height).
OrbitCamera FrameMesh(const MeshData& mesh, double aspect, double yaw = 45.0, double pitch = 30.0);
// The same for a box (null: nothing to frame), as a scene frames its placements.
OrbitCamera FrameBounds(const double* lo, const double* hi, double aspect, double yaw = 45.0, double pitch = 30.0);
// The camera in `v` (yaw, pitch, distance, target[3], fovY; absent members
// keep the framed defaults).
OrbitCamera ReadCamera(const json::Value* v, const OrbitCamera& framed);

// View and projection, column-major, depth 0..1; near and far bracket a
// sphere of `radius` around the target.
void CameraMatrices(const OrbitCamera& camera, double aspect, double radius, float view[16], float projection[16]);

// The bounding sphere's radius around the bounds' centre (0.5 for an empty mesh).
double BoundsRadius(const MeshData& mesh);
double BoundsRadius(const double* lo, const double* hi);

} // namespace magerie::mesh
