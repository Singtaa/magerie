#pragma once

// The 3D editor's view cube (docs/design/3d-mesh.md, 9.3 and 10): top
// right under the title bar, where Maya and Unity put theirs. A small cube
// that turns with the camera, and an axis disc out from each of its six
// faces (+X red, +Y green, +Z blue; the negative ones paler). Click a disc
// for the view from that side (Front, Back, Left, Right, Top, Bottom), the
// cube for perspective or orthographic; drag anywhere on it to orbit.
//
// Shapes and hits in the viewport's own pixels, from the camera's basis
// alone (the cube turns, it never moves or grows). No drawing: the element
// draws the shapes in list order.

#include "mesh/MeshNav.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {

enum class CubePart : uint8_t { None, Ring, Body, PosX, NegX, PosY, NegY, PosZ, NegZ };

// Where the widget sits: its centre, kCubeRadius from the right edge and
// below the title bar's pills.
constexpr double kCubeRadius = 46.0;      // the round area a drag orbits in
constexpr double kCubeAxis = 32.0;        // centre to a disc's centre
constexpr double kCubeHalf = 12.0;        // the cube's half edge
constexpr double kCubeDisc = 8.5;         // a positive axis disc's radius
constexpr double kCubeDiscNeg = 6.5;
constexpr double kCubeMarginRight = 14.0;
constexpr double kCubeTop = 58.0;         // the widget's top edge

void CubeCentre(double viewportWidth, double& cx, double& cy);

struct CubeShape {
    enum class Kind : uint8_t { Polygon, Disc, Line } kind = Kind::Polygon;
    float rgba[4] = {1, 1, 1, 1};    // straight alpha
    std::vector<float> points;       // x y pairs: a polygon's corners, a line's two ends
    float x = 0, y = 0, radius = 0;  // a disc
    float width = 0;                 // a line
};

// What to draw, back to front: the hover ring, the far axes, the cube's
// faces turned to the viewer, the near axes. `hover` lights its part.
std::vector<CubeShape> ViewCubeShapes(const CameraBasis& basis, double cx, double cy, CubePart hover);

// The part under a point: a disc (the nearest wins), else the cube, else the
// ring around them, else None.
CubePart HitViewCube(const CameraBasis& basis, double cx, double cy, double x, double y);

// A disc's view: the side it names, and its yaw and pitch (OrbitCamera's).
// False for the other parts.
bool CubeView(CubePart part, const char*& name, double& yaw, double& pitch);

// Where a part is on screen (a disc's centre, the cube's centre), for tests
// and the agent.
void CubePartAt(const CameraBasis& basis, double cx, double cy, CubePart part, double& x, double& y);

const char* CubePartWord(CubePart part);

} // namespace magerie::mesh
