#pragma once

// The scene's ops (docs/design/3d-scene-model.md, 6): one plain op with
// plain arguments a change, the same for the editor, MCP, the CLI and a
// script (magerie.scene.apply), and a text dump that reads the scene back
// without the screen. Times are frames at the scene's fps; an `at` also
// takes an event's name. An object is its id or its name.
//
// Here: set, parent, key, play, mark, time, dump. `add` and `remove` make
// and wire Mesh nodes, so they belong to the Scene node's editor (not yet).

#include <cstdint>
#include <string>

namespace magerie::json { class Value; }

namespace magerie::scene {

class Scene;

struct Effect;
struct LightObject;

// An effect as JSON ({ kind, size, core, edge, trail, seed }), and back over
// `base` (fields left out stay): false with `why` for a bad field.
std::string EffectJson(const Effect& e);
bool ParseEffect(const json::Value& v, Effect& inout, std::string& why);
// A light object as JSON ({ kind, colour, strength, reach, cone, softness,
// flicker, seed }), and back over `base` the same way.
std::string LightJson(const LightObject& l);
bool ParseLight(const json::Value& v, LightObject& inout, std::string& why);

// Applies one op. True with `result` (a JSON object: what the op made or
// read) or false with `why`. A failed op changes nothing.
bool ApplyOp(Scene& scene, const json::Value& op, std::string& result, std::string& why);

// The scene as text: a line an object (indented under its parent), its
// blocks and keys under it, then the events. objectId 0: the whole scene.
std::string Dump(const Scene& scene, uint32_t objectId = 0);

} // namespace magerie::scene
