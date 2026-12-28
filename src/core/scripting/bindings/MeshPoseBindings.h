#pragma once

#include "scripting/JSRuntime.h"

#include <string>

namespace magerie { struct MeshSceneLight; }
namespace magerie::json { class Value; }
namespace magerie::mesh { class MeshEngine; }

// The pose readers of `magerie.mesh` (MeshBindings.h), on the same object:
// livePose, keptPose, controlPose, a keyed clip's keys, pose and control
// values (mesh/anim/Keys.h), poseLayers (clips blended, mesh/anim/Animate.h)
// and fitRig (a Skeleton's joints fitted to a body). Declarations: js/src/magerie-mesh.d.ts.
namespace magerie::meshbind {

void RegisterPose(JSRuntime& runtime, JSValue& ns);

// MeshBindings.cpp's argument readers: the mesh argv[0] names (null, its
// reason left for lastError(), when there is none), and a string argument.
mesh::MeshEngine* EngineArg(JSContext* c, int argc, ::JSValue* argv);
std::string StringArg(JSContext* c, ::JSValueConst v);
// A JS value as core JSON (undefined and null read as null); false when
// it does not stringify or parse.
bool ToCoreJson(JSContext* c, ::JSValueConst v, json::Value& out);

// A chosen light (magerie-mesh.d.ts MeshLight: sunDirection, sunColor,
// ambient, lightFirst) as the view's light, on; false with `error` set when
// it is not one. render's `light` and a MeshView's setLight share it.
bool LightArg(JSContext* c, ::JSValueConst v, MeshSceneLight& out, std::string& error);

} // namespace magerie::meshbind
