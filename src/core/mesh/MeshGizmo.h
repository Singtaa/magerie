#pragma once

// The Move, Rotate and Scale gizmos of the 3D editor (docs/design/3d-mesh.md,
// 12 row 1, and 14's W E R): what they look like on screen, which handle is
// under the pointer, and the transform a drag on a handle makes, with Maya's
// held snapping keys (X the grid, V vertices, C edges). Screen space is the
// viewport's own pixels, as MeshNav's. No drawing here: the viewport element
// turns the shapes into triangles.
//
//   Move:   an arrow per axis, a square per plane between two axes, the
//           centre for the view plane.
//   Rotate: a ring per axis, the outer ring about the view direction.
//   Scale:  a line with a box per axis, the centre box for all three
//           (a drag right or up grows, left or down shrinks, by direction
//           and never through zero, like Unity's).

#include "mesh/MeshPick.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {


enum class GizmoTool : uint8_t { Select, Move, Rotate, Scale };
// X, Y, Z: an axis. XY, YZ, ZX: a plane (Move). View: the centre (Move in
// the view plane, Scale all three) or the outer ring (Rotate about the view).
enum class GizmoHandle : uint8_t { None, X, Y, Z, XY, YZ, ZX, View };
enum class GizmoSnap : uint8_t { None, Grid, Vertex, Edge };

// The gizmo's colours, by number: the element maps them to Colors.
enum GizmoColor : uint8_t { kGizmoX, kGizmoY, kGizmoZ, kGizmoView, kGizmoActive, kGizmoPlaneX, kGizmoPlaneY, kGizmoPlaneZ, kGizmoShadow,
                            // Soft selection (MeshShaping.h): its circle, and its vertices by share, low to high.
                            kGizmoSoftRing, kGizmoSoft1, kGizmoSoft2, kGizmoSoft3, kGizmoSoft4 };

// Pixels from the pivot to an axis's tip.
constexpr double kGizmoScreenLength = 110.0;

struct GizmoShapes {
    struct Segment { float x0, y0, x1, y1, width; uint8_t color; };
    struct Triangle { float x0, y0, x1, y1, x2, y2; uint8_t color; };
    struct Disc { float x, y, radius; uint8_t color; };
    struct Dot { float x, y; uint8_t color; };
    std::vector<Dot> dots;            // drawn first: soft selection's vertices
    std::vector<Segment> segments;
    std::vector<Triangle> triangles;  // drawn after the segments
    std::vector<Disc> discs;          // drawn last
};

// The gizmo's axes (Blender's Transform Orientation, Maya's Axis
// Orientation): the world's (Global), or a frame turned to the selection
// (Normal: Z out of the surface) or one kept from it (Custom). Rows X, Y, Z,
// unit and right-handed. Move, Rotate, Scale, their typed numbers and grid
// snapping (in whole steps along a turned frame's axes) all follow it.
// `only` 0 to 2: Rotate shows and takes that axis's ring alone (a hinged
// joint in the Skeleton editor's Animate view turns about its axis only).
struct GizmoFrame {
    double axes[3][3];
    bool world = true;
    int8_t only = -1;
    GizmoFrame();
    static GizmoFrame Of(const double rows[3][3]);
};

// The gizmo of `tool` around `pivot`, with `hot` (hovered or dragged) lit.
void DrawGizmo(GizmoTool tool, const PickView& view, const double pivot[3], GizmoHandle hot, GizmoShapes& out,
               const GizmoFrame& frame = GizmoFrame());

// The handle under (sx, sy), or None.
GizmoHandle HitGizmo(GizmoTool tool, const PickView& view, const double pivot[3], double sx, double sy,
                     const GizmoFrame& frame = GizmoFrame());

// One drag on a handle, from the press to the release.
struct GizmoDrag {
    GizmoTool tool = GizmoTool::Select;
    GizmoHandle handle = GizmoHandle::None;
    double pivot[3] = {0, 0, 0};
    double startX = 0, startY = 0;
    double startHit[3] = {0, 0, 0};  // Move: where the press met the handle's line or plane
    double startT = 0;               // Move along an axis: the press's place on it
    double lastAngle = 0, angle = 0; // Rotate: screen angle, and the turn so far (radians)
    GizmoFrame frame;                // the axes it began on
};

// Starts a drag; false when the handle cannot be dragged from this view (an
// axis seen end on).
bool BeginGizmoDrag(GizmoDrag& drag, GizmoTool tool, GizmoHandle handle, const PickView& view, const double pivot[3], double sx, double sy,
                    const GizmoFrame& frame = GizmoFrame());

// What snapping needs: the mesh, which vertices move (they never snap to
// themselves), and the grid's step.
struct GizmoSnapContext {
    GizmoSnap snap = GizmoSnap::None;
    const MeshData* mesh = nullptr;
    const std::vector<uint8_t>* moving = nullptr;  // by vertex index, 1 moves
    double gridStep = 0.5;
};

// The drag's transform at (sx, sy): a column-major 4x4 about drag.pivot
// (the transform op's matrix and pivot).
void GizmoDragMatrix(GizmoDrag& drag, const PickView& view, double sx, double sy, const GizmoSnapContext& snap, double matrix[16]);

// A typed number drives the drag (12 row 1): an axis of Move, Rotate or
// Scale, Rotate's view ring and Scale's centre. Move's planes and its centre
// take none (one number cannot say two directions).
bool GizmoTakesNumber(const GizmoDrag& drag);

// The transform for a typed number: metres along the axis (Move), degrees
// about it by the right hand (Rotate; the view ring turns counter-clockwise
// on screen), a factor (Scale). Identity when the drag takes no number.
void GizmoTypedMatrix(const GizmoDrag& drag, const PickView& view, double value, double matrix[16]);

// "X", "Y" or "Z" for an axis handle, "" for the others (the readout's word).
const char* GizmoAxisWord(const GizmoDrag& drag);

// The op's tool word for a drag: "move", "rotate" or "scale".
const char* GizmoToolWord(GizmoTool tool);

} // namespace magerie::mesh
