#pragma once

// Symmetry (docs/design/3d-character-workflow.md, Set A 2), as Maya's
// Symmetry: Object X: an op that carries "symmetry": "x" | "y" | "z" runs
// on the selection and on its mirror across that axis's plane through the
// origin. A vertex's twin is the vertex at its mirrored position (within
// kTwinTolerance); one on the plane is its own twin and stays on it.
//
//   transform: the selection moves; each twin not in it follows, mirrored;
//     of a pair both selected, the side at or above the plane leads.
//   the modeling ops: the op runs on the selection, then again on the
//     mirror of what it named that it did not name itself, in one undo step.
//
// And two reads and an op that need no editor:
//
//   { "op": "mirror", "axis": "x", "side": "+" | "-", "weld": 0.0001 }
//     keeps the faces on `side` (default +) of the plane, drops the rest,
//     and adds their mirror, sharing the vertices on the plane (welded:
//     within `weld` of it, they are put on it). One undo step. Refused
//     while a face crosses the plane (a loop cut along it comes first).
//
//     Its mirror takes the source's UVs, hard edges and seams, parts by
//     name (Glove_L, Glove_R) and joints by MeshSides.h's rule; "joints"
//     answers how they paired, and the label counts the unpaired.

//   { "op": "symmetrize", "axis": "x", "side": "+" | "-", "snap": 0.001,
//     "faces"?: [...] }
//     Symmetrize: mirror's whole job in one step on a mesh whose two
//     halves were made apart. Vertices within `snap` of the plane are put on
//     it; a face across the plane is cut along it (a point where each edge
//     crosses) instead of refused; the far side is dropped and the kept side
//     mirrored, welded on the plane. With faces (a shoulder): only those are
//     made whole. The faces on the far side that their mirror replaces are
//     the ones the mirror of their border closes in, so the border must run
//     along vertices with twins (a loop both sides share); the mirror meets
//     them there. A border point with no twin grows the selection ring by
//     ring (at most 8) until it fits, said in the label; past that it is
//     refused, and SymmetrizeMisses names the points for the editor to mark.
//     Answers "symmetrize": { kept, mirrored, cut, snapped }.

//   Twins(mesh, axis): each vertex's twin index, kNone for none.
//   Twins(mesh, axis) and FindUnpaired by one rule (PairTolerance, or the
//     op's "tolerance"), and snapSymmetry, near twins put exact.

#include "mesh/MeshOps.h"

#include <functional>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

constexpr double kTwinTolerance = 1e-4;
/** The pairing tolerance a metre of the shown mesh's size: about 1 mm on a
 *  1.3 m body, past the float noise and rounding an exporter leaves on a
 *  mirrored point and short of a real difference (a body's measured: noise
 *  under 0.7 mm, its real ones from 5 mm). */
constexpr double kPairPerMetre = 8e-4;
/** Twins closer than this are exact (float noise on a model metres across). */
constexpr double kExactTwin = 1e-6;
/** Symmetrize's default snap: a centre vertex an exporter left a millimetre off. */
constexpr double kSymmetrizeSnap = 1e-3;

/** "x", "y", "z" as 0, 1, 2; -1 for anything else. */
int SymmetryAxisOf(const std::string& word);

/** The op's "symmetry": its axis, -1 when absent. False, with `error`, when
 *  it is there and is not x, y or z. */
bool OpSymmetry(const json::Value& op, int& axis, std::string& error);

/** The one pairing rule every symmetry reader uses (Select Unpaired, check,
 *  Symmetrize, Tris to Quads, the symmetric edits): two places are one within
 *  kPairPerMetre of the shown vertices' largest extent, never under
 *  kTwinTolerance. */
double PairTolerance(const MeshData& mesh);

/** The op's "tolerance" (metres, over 0 and up to 0.1), else PairTolerance.
 *  False, with `error`, for a bad one. */
bool OpTolerance(const json::Value& op, const char* name, const MeshData& mesh, double& tolerance, std::string& error);

/** Each vertex's twin across `axis`: its own index on the plane, kNone
 *  when no vertex sits at its mirror (a tolerance under 0: PairTolerance).
 *  shownOnly: a hidden or locked part's vertices neither have nor are twins. */
std::vector<int32_t> Twins(const MeshData& mesh, int axis, double tolerance = -1, bool shownOnly = false);

/** Under symmetry, what the selection reaches on the other side: per element
 *  of `kind` (0 vertex, 1 edge, 2 face), 1 where it is the mirror of a
 *  selected one and is not selected itself (the editor lights it, and counts
 *  it beside the selection). Hidden elements are left out. */
std::vector<uint8_t> MirroredSelection(const MeshData& mesh, int axis, int kind);

/** A symmetric move: who leads, and who follows each (kNone none; the
 *  leader itself when it is on the plane). */
struct SymmetricMove {
    std::vector<int32_t> leaders;
    std::vector<int32_t> follower;   // per leader
};
SymmetricMove PlanSymmetricMove(const MeshData& mesh, int axis, const std::vector<int32_t>& selected);

/** After the leaders moved: each follower takes its leader's mirror, and a
 *  leader on the plane is put back on it. */
void FollowMirrored(std::vector<Vertex>& verts, int axis, const SymmetricMove& move);

/** A modeling op with "symmetry": `run` once on the op, once on its mirror. */
using ModelingRunner = std::function<bool(const json::Value&, const MeshData&, OpOutcome&, std::string&)>;
bool RunSymmetricModeling(const json::Value& op, const MeshData& mesh, int axis, const ModelingRunner& run, OpOutcome& out,
                          std::string& error);

bool RunMirror(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
bool RunSymmetrize(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** A symmetrize op on faces that its selection, grown as far as it may,
 *  still cannot fit: the border points with no twin (for the editor to mark). */
std::vector<int32_t> SymmetrizeMisses(const json::Value& op, const MeshData& mesh);


/** Where the sides differ, over the shown parts only, by `tolerance` (under
 *  0: PairTolerance). Vertices at one place (a point a part copies, a seam
 *  split) count once, as one place, and a face is matched by its corners'
 *  places. Two tiers: no twin (a topology fix: Symmetrize), and a twin off
 *  by a hair, within the tolerance but not exact (Snap to Symmetry). */
struct Unpaired {
    double tolerance = 0;
    std::vector<int32_t> verts;   // shown vertices with no twin
    size_t places = 0;            // the distinct places among them
    std::vector<int32_t> offTwin; // shown vertices whose twin is not exact
    size_t nearPlaces = 0;
    std::vector<int32_t> faces;   // shown faces with no twin: a corner without
                                  // one, or no face over the twins' places
};
Unpaired FindUnpaired(const MeshData& mesh, int axis, double tolerance = -1);

/** { "op": "snapSymmetry", "axis": "x", "tolerance"? }:
 *  every place and its twin within the tolerance put exactly on each other's
 *  mirror (both moved halfway), a place on the plane onto it. A place is the
 *  copies within 0.01 mm of each other (float noise, never the tolerance, so
 *  two points a hair apart stay two). Twins are matched one to one: a pair
 *  whose parts mirror by name first, then the nearest. The shown, unlocked
 *  parts only (MeshParts.h's one rule): a hidden or locked vertex never moves. Moves
 *  vertices only. One undo step; "snapped": vertices moved over kExactTwin,
 *  "largest": the largest move in metres. */
bool RunSnapSymmetry(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error);

/** Select Unpaired's notice: "5 vertices with no mirror twin across X within
 *  1.0 mm. 58 more are off by a hair: Snap to Symmetry", or "Both sides
 *  match exactly across X" when every twin is exact. */
std::string UnpairedWords(const Unpaired& found, bool faces, int axis);

/** Each vertex's place: the first vertex at one point with it (float
 *  noise apart), so copies a part or a seam split made count once. kNone
 *  for a hidden vertex when shownOnly. */
std::vector<int32_t> VertexPlaces(const MeshData& mesh, bool shownOnly);

} // namespace magerie::mesh
