#pragma once

// What the 3D editor's viewport draws of a mesh (docs/design/3d-mesh.md, 9.3
// and 11): the ground grid with its X and Z axis lines, the surfaces, and the
// overlay of the mode: Object Mode outlines the selected mesh, Vertex Mode
// adds a point per vertex, Edge and Face Mode the wire with the selection and
// the hovered element in their inks (core/MeshView.h, MeshInk).

#include "mesh/MeshData.h"
#include "mesh/MeshDraw.h"
#include "MeshView.h"

namespace magerie::mesh {

enum class EditMode : uint8_t { Object, Vertex, Edge, Face };

struct EditorOverlay {
    EditMode mode = EditMode::Object;
    bool objectSelected = false;   // Object Mode: the mesh is selected
    bool objectHovered = false;    // Object Mode: the pointer is over it
    int32_t hover = kNone;         // Component Mode: the hovered element's index, of the mode's kind
    double eye[3] = {0, 0, 0};     // for the silhouette's front and back faces
    bool ortho = false;            // then they face `forward`'s way or not
    double forward[3] = {0, 0, -1};
    bool grid = true;
    double gridStep = 0.5;         // metres between grid lines
    int gridLines = 40;            // lines each side of an axis
    std::vector<float> marks;      // xyz triples drawn as points over all (the knife's)
    // The list carries the corners' UVs (a textured draw): (0, 0) for a mesh
    // with none, where only a one-colour picture may be drawn.
    bool uvs = false;
    int symmetry = -1;             // 0, 1, 2: the selection's mirror lights in the hover inks
    int hoverPart = -1;            // the Parts panel's hovered part: its faces lit faintly, any mode
    bool seams = true;             // Object Mode: UV seams in red (off on the Skeleton editor's glass)
    // The Weights view: each vertex's weight on the selected joints, written
    // into its corners (MeshView.h); empty, every corner 0.
    std::vector<float> weights;
    std::vector<uint8_t> glowLayers;   // MeshDraw.h's, laid with the UVs
};
// Each vertex's weight on the joints `jointIds` names (their weights summed,
// at most 1): what the Weights view draws. Empty when the mesh has no skin.
std::vector<float> JointWeights(const MeshData& mesh, const std::vector<uint32_t>& jointIds);

// The grid's spacing for a mesh: a round number near a quarter of its size,
// so a unit cube stands on a few squares (0.25 m), whatever its scale.
double GridStepFor(const MeshData& mesh);
// The same for a box (null: a 1 m box).
double GridStepForBox(const double* mn, const double* mx);
// The fading ground grid alone (a scene's view: no mesh under it).
void AppendGroundGrid(const EditorOverlay& overlay, MeshDrawList& out);

void BuildEditorDrawList(const MeshData& mesh, const EditorOverlay& overlay, MeshDrawList& out);
// Its two halves. The surface (with its face inks) depends on the mesh, the
// mode, the hover, the symmetry and the UVs, never the camera, so a view
// keeps it on the GPU across camera moves; the overlay (grid, wire,
// silhouette, marks) is appended to `out` and follows the eye.
void BuildEditorSurface(const MeshData& mesh, const EditorOverlay& overlay, MeshDrawList& out);
void AppendEditorOverlay(const MeshData& mesh, const EditorOverlay& overlay, MeshDrawList& out);

} // namespace magerie::mesh

namespace magerie::mesh {

// Image planes (docs/design/3d-character-workflow.md, Set A 1): a picture
// standing behind the model as Maya's image planes do, one on each of three
// axes. Front stands in X and Y facing +Z (the way a character faces), Side
// in Z and Y seen from +X, Top in X and Z seen from above. The picture's
// bottom edge sits `up` metres above the ground (Top: its centre `up` along
// its own up), its middle `across` metres along its own right, `height`
// metres tall at the picture's own aspect. `flip` flips it left to right.
// A plane shows only in an orthographic view looking along its axis (the
// view cube's Front, Back, Right, Left, Top, Bottom), where it lands on
// screen as an upright rectangle; from the far side it reads mirrored, as a
// real plane would.
enum class PlaneView : uint8_t { Front, Side, Top };

struct ImagePlane {
    PlaneView view = PlaneView::Front;
    double height = 2.0;
    double across = 0.0;
    double up = 0.0;
    double opacity = 0.5;
    bool flip = false;
};

// The plane's corners in metres: bottom left, bottom right and top left of
// the picture as it is stored (row 0 the top). `aspect` is width / height.
void PlaneCorners(const ImagePlane& plane, double aspect, double bottomLeft[3], double bottomRight[3], double topLeft[3]);

// Whether a camera shows the plane: orthographic and looking along its axis
// (to within about half a degree).
bool PlaneFacesCamera(const ImagePlane& plane, const OrbitCamera& camera);

} // namespace magerie::mesh
