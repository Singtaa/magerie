#pragma once

// The six primitives (docs/design/3d-mesh.md, 8.2): Cube, Sphere, Cylinder,
// Cone, Torus, Plane, resting on the ground (lowest point at y = 0) and
// centred across x and z, Y up, metres. Each builds into a
// MeshData with ids minted in a fixed order, so the same shape and settings
// give the same ids and the same bytes on every run and both platforms. All
// trigonometry goes through DetSinCos, never the platform's sin.

#include "mesh/MeshData.h"

#include <string>
#include <string_view>

namespace magerie::json { class Value; }

namespace magerie::mesh {

enum class Shape { Cube, Sphere, Cylinder, Cone, Torus, Plane };

// "cube", "sphere", ... (the op record's `shape`); false for anything else.
bool ShapeFromName(std::string_view name, Shape& out);
const char* ShapeName(Shape shape);

// Every setting of every shape; a shape reads only its own. Defaults are the
// new-node values, clamped on read so a bad agent call cannot build a
// million-face sphere.
struct PrimitiveSettings {
    double size = 1.0;            // cube edge, plane edge
    double radius = 0.5;          // sphere, cylinder, cone; torus ring
    double height = 1.0;          // cylinder, cone
    double tube = 0.2;            // torus tube radius
    int segments = 24;            // around the Y axis (sphere, cylinder, cone, torus ring)
    int rings = 12;               // sphere latitude bands, torus tube sides
    int subdivisions = 1;         // cube and plane cuts per edge
};

// The defaults overlaid with the members of `settings` (an object; null keeps
// the defaults), each clamped to its range.
PrimitiveSettings ReadSettings(const json::Value* settings);
// The settings a shape reads, as a JSON object (for the node's origin param).
std::string SettingsJson(Shape shape, const PrimitiveSettings& s);

// Builds the shape into `out`, which is cleared first (its id counters stay,
// so a replace never reuses an id).
void BuildPrimitive(Shape shape, const PrimitiveSettings& settings, MeshData& out);

// sin and cos of `turns` x 2 pi from + - * / only: bit-identical on clang and
// MSVC, which the platforms' libm is not.
void DetSinCos(double turns, double& s, double& c);

} // namespace magerie::mesh
