#pragma once

#include "scripting/JSRuntime.h"

#include <string>

// The Modifiers' half of `magerie.mesh` (MeshBindings.h), on the same object
// (docs/design/painted-textures.md): modify (a snapshot's mesh through ops into a
// new snapshot), terrain and terrainAsync (a grid raised by a height picture,
// mesh/MeshTerrain.h, the Terrain node's; in place, or read back and built
// on a worker), merge, pieceBytes (the selected faces as a mesh of their
// own: the 3D editor's Copy) and rayData (what Bake reads of a High mesh,
// mesh/MeshBake.h).
// Declarations: js/src/magerie-mesh.d.ts.
namespace magerie::meshbind {

void RegisterModify(JSRuntime& runtime, JSValue& ns);

// MeshBindings.cpp's lastError(), for the bindings beside it.
void SetLastError(const std::string& why);

} // namespace magerie::meshbind
