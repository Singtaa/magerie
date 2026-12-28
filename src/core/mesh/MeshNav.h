#pragma once

// The 3D editor's camera moves (docs/design/3d-mesh.md, section 10), Maya's
// and Unity's where they agree: orbit about the centre of interest, pan in
// the view plane, dolly towards the centre of interest, Unity's right-button
// fly, and framing the selection or the whole mesh. Plus what picking and
// the gizmo need of a camera: the eye, its basis, a point's place on screen,
// and the ray under a screen point.
//
// Screen space is the viewport's own pixels, origin top left, y down. Every
// angle goes through DetSinCos, so both platforms move the camera alike.

#include "mesh/MeshDraw.h"

namespace magerie::mesh {

// Degrees per pixel of an orbit or a fly look.
constexpr double kOrbitDegreesPerPixel = 0.4;
// How far a dolly may come in (metres from the centre of interest).
constexpr double kMinDistance = 0.01;

struct CameraBasis {
    double eye[3];
    double forward[3];  // unit, towards the target
    double right[3];    // unit, screen right
    double up[3];       // unit, screen up
};

CameraBasis BasisOf(const OrbitCamera& camera);
// tan(fovY / 2), the deterministic way the projection takes it.
double TanHalfFov(double fovYDegrees);

// Alt + left drag, by a pointer move in pixels: dragging right turns the
// object right, dragging down tips its top towards the viewer.
void Orbit(OrbitCamera& camera, double dx, double dy);
// Middle drag (or Alt + middle): the mesh follows the pointer, by a move in
// pixels in a viewport `viewportHeight` pixels tall.
void Pan(OrbitCamera& camera, double dx, double dy, double viewportHeight);
// Dolly towards the centre of interest: positive comes closer. `amount` is
// in "e-folds": the distance scales by exp(-amount).
void Dolly(OrbitCamera& camera, double amount);
// Unity's fly: right button held, the pointer turns the view about the eye
// (the eye stays put, the centre of interest moves with the view).
void FlyLook(OrbitCamera& camera, double dx, double dy);
// Moves the eye and the centre of interest together: along the view, to the
// right, and up the world's Y, in metres.
void FlyMove(OrbitCamera& camera, double forward, double right, double up);
// Keeps the view's direction and sets the centre of interest to the bounds'
// centre, at a distance that shows them whole at `aspect` (F and A). `top`
// and `bottom` are the shares of the height chrome covers there (a title
// bar, a dock): the bounds fit in the band between, centred in it.
void FrameBounds(OrbitCamera& camera, const double mn[3], const double mx[3], double aspect, double top = 0.0, double bottom = 0.0);

// Where a world point lands on screen. false when it is behind the eye's
// plane (orthographic) or the eye.
// `depth` is the distance along the view direction.
bool Project(const OrbitCamera& camera, double aspect, double width, double height, const double p[3], double& sx, double& sy, double& depth);
// The ray under a screen point: from the eye, unit direction (orthographic:
// from the eye's plane, along the view).
void RayAt(const OrbitCamera& camera, double aspect, double width, double height, double sx, double sy, double origin[3], double dir[3]);

} // namespace magerie::mesh
