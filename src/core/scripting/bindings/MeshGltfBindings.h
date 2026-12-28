#pragma once

#include "scripting/JSRuntime.h"

// The glTF half of `magerie.mesh` (MeshBindings.h), on the same object:
// toGlb (the mesh as a binary glTF 2.0 file, mesh/MeshGltf.h), and what a
// .glb file carries beside its meshes: glbPicture, glbPictures (a material
// slot's base colour picture each) and glbFoldedMaterials.
// Declarations: js/src/magerie-mesh.d.ts.
namespace magerie::meshbind {

void RegisterGltf(JSRuntime& runtime, JSValue& ns);

} // namespace magerie::meshbind
