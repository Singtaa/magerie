#pragma once

// A part's own frame, for the Hierarchy's inspector: its
// origin, turn and size since it was made or last applied (MeshPart's
// placed, origin, turn, size; .mmesh layer 18). The points stay in the
// mesh's space, so the view, export and bake read them as before. Never
// placed, a part's frame comes from its faces: their box's centre, no
// turn, size 1.
//
//   { "op": "partFrame", "part": n, "origin"?, "turn"? (degrees), "size"? }
//     Each [x, y, z]. The points go with the frame: p becomes F' F^-1 p, F
//     the origin, then the turn (X, then Y, then Z: Blender's XYZ), then
//     the size. A size of 0 is refused. One undo step ("Move Cube").
//   { "op": "applyFrame", "parts": [n], "location"?, "rotation"?, "scale"? }
//     Apply Transforms (Blender's Ctrl+A): the points stay; the origin
//     goes to 0, the turn to 0, the size to 1 (none named: all three).
//
// The transform op carries the frame of a part it moves whole: a placed
// part's always, an unplaced one's when the move turns or sizes it. A
// shear keeps the origin and resets the turn and size. A symmetry twin
// is not carried.

#include <cstdint>
#include <map>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

struct PartFrame {
    double origin[3] = {0, 0, 0};
    double turn[3] = {0, 0, 0};   // degrees about X, Y, Z (applied X first)
    double size[3] = {1, 1, 1};
    bool placed = false;
};

/** The part's frame: its entry's when placed, else from its faces. */
PartFrame FrameOf(const MeshData& mesh, uint16_t part);

/** Every faced part's frame, in one pass over the faces (info()'s). */
std::map<uint16_t, PartFrame> FramesOf(const MeshData& mesh);

bool RunPartFrameOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
bool RunApplyFrameOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** Whether moving the vertices `moving` (indices; all when empty) by `m`
 *  (4x4, column-major) would change a part's frame: a part it moves whole
 *  that is placed, or any it moves whole when `m` turns or sizes. */
bool FramesMove(const MeshData& mesh, const std::vector<int32_t>& moving, const double m[16]);

/** Before the vertices `moving` (indices; all when empty) move by `m` about
 *  `pivot`: each part they hold whole takes its frame along. Reads where
 *  the parts are now, so it runs first. */
void CarryFrames(MeshData& mesh, const std::vector<int32_t>& moving, const double m[16], const double pivot[3]);

/** info()'s frame of a part: { "origin", "turn", "size", "placed" }. */
std::string FrameJson(const PartFrame& frame);

} // namespace magerie::mesh
