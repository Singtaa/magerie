#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.sceneView.*` (docs/design/3d-scene-node.md, 7.2): a
// view of mesh sources at many placements, kept on the GPU and drawn one
// instanced draw a source over the cells the camera sees (src/core/scene/).
// No Scene node yet: tests and the bench drive it. A failed call returns
// null / false / -1 and leaves its reason for `lastError()`.
// Declarations: js/src/magerie-scene.d.ts.
class SceneBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
