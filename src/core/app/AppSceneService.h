#pragma once

// The Scene registry as the scene-mode viewport reads it
// (elements/MeshViewScenes.h): App wires one beside the registry.

#include "elements/MeshViewScenes.h"

#include <memory>

namespace magerie {

namespace scene { class SceneRegistry; }

std::unique_ptr<MeshViewScenes> MakeSceneService(scene::SceneRegistry& registry);

} // namespace magerie
