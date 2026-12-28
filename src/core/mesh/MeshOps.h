#pragma once

// The op vocabulary (docs/design/3d-mesh.md, 4.1): every change to a mesh is
// one typed record, run here, the same for the editor, undo, Record Mode,
// agents and (later) the geometry nodes. Phase 1's ops:
//
//   { "op": "primitive", "shape": "cube", "settings": { "size": 1 } }
//   { "op": "transform", "verts": [1, 2], "translate": [x, y, z] }
//   { "op": "transform", "matrix": [16 numbers, column-major], "pivot": [x, y, z] }
//     (either form takes "tool": "move" | "rotate" | "scale", the undo label's verb)
//   { "op": "clear" }
//   { "op": "select", "verts": [..], "edges": [..], "faces": [..], "mode": "set" | "add" | "remove" }
//     (each kind also takes "all"; edges take { "loop": id or [ids] } and
//     { "ring": .. }, MeshSelect.h)
//   { "op": "select", "grow" | "shrink" | "linked" | "invert": "verts" | "edges" | "faces" }
//     (that kind's selection now, changed; it becomes the whole selection)

//   { "op": "uv", "projection": "box" | "cylinder", "faces": [..], "size": 1 }
//     (the faces' UVs, each from the side of a box it faces, or wrapped
//     round "axis"; faces absent means every face; size is the metres one
//     picture spans, or "rect": [u0, v0, u1, v1] fits the faces into that
//     part of the picture)
//   { "op": "pack", .. }: the UV islands laid out again (MeshPack.h)
//   { "op": "shade", "smooth": true, "faces": [..] }
//     (smooth or flat faces; faces absent means every face)
//   { "op": "primitive", .., "add": true } puts the shape in beside what is
//     there, not in its place
//
//   { "op": "build", .. } and { "op": "loft", .. }: geometry from points
//     (MeshBuild.h)
//
//   { "op": "import", "data": "<a .glb's bytes, base64>" }
//     (replaces the mesh with the file's, as triangles; MeshGltf.h)
//
// `verts` absent on transform means every vertex. `select` is view state: it
// changes flags but is never an edit and never an undo step.
//
// RunOp builds the op's effect and its inverse record without touching
// history; MeshEngine owns history and copy-on-write.

#include "mesh/MeshData.h"

#include <memory>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

// The ids an op made, by kind, ascending.
struct OpMade {
    std::vector<uint32_t> verts, edges, faces;
};

// How to put a mesh back the way it was before an op, and forward again.
struct InverseRecord {
    enum class Kind { None, WholeMesh, Moved };
    Kind kind = Kind::None;
    // WholeMesh: the mesh before and after, shared (no copy). Shared
    // meshes are never written: MeshEngine copies one before an edit
    // whenever anything else holds it.
    std::shared_ptr<MeshData> before, after;
    // Moved: vertex indices and their positions before and after, and the
    // origin before and after (moving some vertices makes a primitive edited).
    std::vector<int32_t> indices;
    std::vector<float> oldCo, newCo;
    MeshOrigin oldOrigin, newOrigin;
};

struct OpOutcome {
    std::string op;              // the op's name
    bool edit = false;           // an undo step (false for select)
    bool geometry = false;       // changes the mesh's content (origin becomes "edited" for most)
    std::string label;           // the undo label in words: "Move 8 vertices"
    OpMade made;
    InverseRecord inverse;
    // For whole-mesh ops: the new mesh to install.
    std::shared_ptr<MeshData> replacement;
    // primitive: what the node's origin param records.
    std::string shape, settingsJson;
    // More members of the op's answer, as JSON members without the braces
    // (pack: "packed": {..}); empty for most.
    std::string factsJson;
};

// Runs `op` against `mesh`. In-place ops (transform, select) change `mesh`;
// whole-mesh ops (primitive, clear) leave it and put the new mesh in
// `out.replacement`, built with `mesh`'s id counters so no id is reused.
// false with `error` in words for an unknown op or bad arguments; `mesh` is
// then untouched.
bool RunOp(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error);

// The op result as JSON: { "op", "made": { "verts", "edges", "faces" } } plus
// "shape" / "settings" for a primitive.
std::string OutcomeJson(const OpOutcome& outcome);

/** An op's id array, ascending and unique. False when `key` is present and
 *  not an array of positive integers; `present` says whether it was there. */
bool OpIds(const json::Value& op, const char* key, std::vector<uint32_t>& out, bool& present);

/** The op's "faces" as indices (`name` for the errors); with none named,
 *  every face an edit may change (no hidden or locked part's). False, with
 *  `error`, for an unknown id or no face at all. */
bool FacesOf(const json::Value& op, const MeshData& mesh, const char* name, std::vector<int32_t>& faces, std::string& error);

} // namespace magerie::mesh
