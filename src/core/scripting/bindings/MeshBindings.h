#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.mesh.*` (docs/design/3d-mesh.md): editable meshes and
// their snapshots in the native MeshRegistry (src/core/mesh/), by id. Every
// change is one op record (`apply`), never a per-vertex JS loop. A failed
// call returns null / false and leaves its reason for `lastError()`.
// Declarations: js/src/magerie-mesh.d.ts.
class MeshBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
