#pragma once

// Parts (docs/design/3d-character-workflow.md, "Parts"): a model that came
// in pieces (a .glb's mesh nodes: a body, hair styles, gloves) keeps each
// piece as a part, the faces' `material` number, with an entry in the
// mesh's parts table for its name, group, variant, whether it shows,
// whether it is locked, and whether the file showed it.
//
// The one rule: an edit changes only shown, unlocked parts. A hidden part
// is kept, saved and exported (marked hidden), never drawn, picked or
// edited; a locked one is drawn but never picked or edited. Whole-mesh ops
// (Symmetrize, Mirror, Snap to Symmetry, Tris to Quads, Select All, an op
// with no faces named) work on the shown, unlocked parts and leave the
// rest as they were. Moving the whole object (a transform naming no
// vertices) moves every part: the model is one thing on the board.
//
//   { op: "part", part: n | "new", faces?: [ids], name? }: the faces into
//     the part (every editable face when none are named); "new" the lowest
//     unused number, named "Part n" unless named.
//   { op: "parts", set?: [{ part, name?, group?, variant?, visible?,
//     locked? }], order?: [parts], merge?: { into, parts }, remove?: [parts],
//     reset?: true, setDefault?: true }: names, shows, hides and locks
//     parts, puts them in an order (the Parts panel's, export's), merges
//     parts into one, deletes parts with their faces, shows each as its
//     default (reset), or makes what shows now the default (setDefault).
//     One undo step. The default (shownByDefault) is what an export writes.

#include "mesh/MeshOps.h"

#include <cstdint>
#include <string>
#include <unordered_map>

namespace magerie::json { class Value; }

namespace magerie::mesh {

/** info()'s "parts": in the table's order, then the parts with no entry by
 *  number; each its name, group, variant, visible, locked, shownByDefault,
 *  faces, triangles and selected faces, and its frame (MeshPartFrame.h).
 *  "" for a mesh of one plain part. */
std::string PartsInfoJson(const MeshData& mesh);

bool RunPart(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** Puts faces firstFace onward of `m` in a submesh of their own named
 *  `name` ("name 2", "name 3" when a submesh has it): part 0 when they are
 *  all of m's faces, else the lowest number unused. Add Shape's, so each
 *  shape a Skeleton is modelled from binds to a joint of its own. */
void PutInNewPart(MeshData& m, size_t firstFace, const std::string& name);

/** Puts faces firstFace onward of `m`, copies of `source`'s faces that
 *  still carry their part numbers, in new submeshes: one for each part they
 *  came from, named after it (its own name where no part has it, else
 *  "Cube" and "Cube 2" give "Cube 3", the first number free), in its folder and slot, each the lowest number unused.
 *  Duplicate's and Paste's (Cmd+D, Cmd+V): a copy is a thing of its own.
 *  `sameSpace`: the copies sit where their sources do (Duplicate), so each
 *  keeps its source's frame (MeshPartFrame.h); Paste's piece is placed
 *  anew, so its copies take theirs from their faces. */
/** The piece's named submeshes into `m` (attachPart's parent copy, or a
 *  join's with slots): each one in its part table gets the next free part
 *  number here, on its slot mapped (one alike already here is shared, else
 *  added). A part number the piece never named keeps its number: it draws
 *  with this mesh's part. So a piece with no table (every body part's
 *  build) adds nothing. `partOf`: the piece's number -> its number here for
 *  the named ones. False with `error` (said as `op`'s) past kMaxSlots. */
bool CarryParts(const MeshData& piece, MeshData& m, std::unordered_map<uint16_t, uint16_t>& partOf, const char* op, std::string& error);

void PutCopiesInNewParts(MeshData& m, size_t firstFace, const MeshData& source, bool sameSpace = false);

/** The shape added last, from these indices on, is the selection: Add
 *  Shape's, so Move and Scale take it alone, in the step that made it. */
void SelectAddedOnly(MeshData& m, size_t firstVert, size_t firstEdge, size_t firstFace);
bool RunParts(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
/** { op: "splitAtLoops", edges?: [ids], name? }: Split at Selected Loops.
 *  The faces flood without crossing the edges (the selected ones when none
 *  are named) or a part's edge; each piece of a part the loops cut apart
 *  becomes a submesh, "<name> 1", "<name> 2" (the part's name unless
 *  named), the most faces first. The first keeps the part's number, entry
 *  and any island left whole; the rest are new entries like it, after it.
 *  When nothing parts: an error in words, no change. Geometry unchanged;
 *  one undo step. Answers the new parts. */
bool RunSplitAtLoops(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
