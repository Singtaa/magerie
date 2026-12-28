#pragma once

// The modeling ops in the 3D editor (docs/design/3d-mesh.md 12.2 and 13):
// which of them apply to the mode's selection (the right-click menu asks),
// the op record each makes from it, and the four the mouse sizes. A live op
// shows its result on a preview mesh as the pointer moves; the viewport
// applies the last record once, as one undo step, on a click or Enter, and
// drops it on Escape or a right click.
//
// - extrude: along the faces' mean normal, as far as the pointer moves along
//   it on screen (straight up when the normal faces the camera).
// - inset, bevel: wider as the pointer moves right of where it began.
// - loopCut: Maya's Insert Edge Loop: the ring through the edge under the
//   pointer, at the pointer's place along that edge.
// - knife: Maya's Multi-Cut: each click adds the point under the pointer (on
//   an edge, or a vertex near its end); the preview cuts through to the
//   pointer. Enter, or a click off the mesh, applies the cut.
// - edgeSlide: the selected edges slide along their rails, toward the side
//   the pointer moves to, as far as it moves along the rail.
// - shrinkFatten (MeshShaping.h): the selection's vertices out along their
//   normals as the pointer moves right of where it began, in as it moves
//   left; with soft selection on, the falloff's vertices by their shares.
// - vertexSlide: each selected vertex along its edge that runs most the way
//   the pointer moves on screen, as far as the first vertex's edge is moved
//   along (0 to 1 of it).

#include "mesh/MeshData.h"
#include "mesh/MeshPick.h"

#include <memory>
#include <string>
#include <vector>

namespace magerie::mesh {

/** The ops the menu offers, as JSON {"extrude":true,...}: each tried on the
 *  mode's selection. */
/** The vertex ids the mode's selection covers (a selected edge's or face's
 *  corners), ascending, as a JSON array ("" when none). */
std::string SelectedVertexIds(const MeshData& mesh, PickKind mode);
// symmetryAxis: the editor's Symmetry (-1 off: X), for Unstack's pairs.
std::string AvailableOpsJson(const MeshData& mesh, PickKind mode, int symmetryAxis = -1);

/** The op record `name` makes from the mode's selection ("" when it does not
 *  apply). `at` is merge's ("centre" or "distance"). */
std::string SelectionOp(const MeshData& mesh, PickKind mode, const std::string& name, const std::string& at);

bool IsLiveOpName(const std::string& name);

/** The live ops a number drives (extrude, inset, bevel, shrinkFatten,
 *  loopCut): a replay of one runs at once at that number. */
bool IsAmountOpName(const std::string& name);

/** `name` at `amount` (metres; loopCut: the factor along the edge) on the
 *  mode's selection, at once, no pointer: the record a live op would commit
 *  there ("" when the selection has nothing for it). */
std::string AmountOp(const MeshData& mesh, PickKind mode, const std::string& name, double amount);

/** What the Action Bar replays (docs/design/action-bar-2.md section 2): the
 *  op `name` as run, without the ids it ran on, as
 *  {"name","at","params"}. An amount op's params are {"amount"}, read from
 *  the committed record `op`; any other op keeps the `at` and `params` it
 *  was run with. "" for an op the pointer placed (knife, edge and vertex
 *  slide). */
std::string CommandRecord(const std::string& name, const std::string& at, const std::string& params, const std::string& op);

struct LiveOp {
    std::string name;                 // extrude, inset, bevel, loopCut
    std::string ids;                  // the selection, a JSON id array
    double startX = 0, startY = 0;    // the pointer when it began
    double pivot[3] = {0, 0, 0};
    double normal[3] = {0, 0, 0};     // extrude: the faces' mean normal
    double amount = 0;                // extrude, inset, bevel: metres now
    std::string op;                   // the record the preview shows; "" none
    std::shared_ptr<MeshData> preview;
    std::string symmetry;             // "x", "y", "z" or "" (MeshSymmetry.h)
    std::vector<std::string> points;  // knife: the points clicked, JSON objects
    std::string hover;                // knife: the point under the pointer
    double from[3] = {0, 0, 0};       // edgeSlide: the first edge's first end,
    double rail[2][3] = {};           //   the far end of its rail on each side,
    uint32_t side[2] = {0, 0};        //   and that side's face (0: none)
    std::string soft;                 // shrinkFatten: the "soft" member's value, "" off
    std::vector<uint32_t> slideVerts; // vertexSlide: the vertices, by id,
    std::vector<std::vector<uint32_t>> slideNext;  // each one's neighbours
    std::string toward;               //   and the neighbours chosen, a JSON id array
};

/** The live op's word for the readout ("Extrude", "Shrink/Fatten"), "" for one with no amount. */
const char* LiveOpWord(const LiveOp& live);

/** `op` (a JSON object) with "symmetry": `axis` added; unchanged for "". */
std::string WithSymmetry(const std::string& op, const std::string& axis);

/** `params` ("{...}", from the editor's panels) spliced into the op record. */
std::string WithParams(const std::string& op, const std::string& params);

/** Select Unpaired's notice for the mesh across `axis` ("x"), by the
 *  tolerance in `params` (the mesh's own when none): the two tiers in words. */
/** Where a refused op went wrong, as xyz triples to mark (Symmetrize
 *  Selection: its border points with no twin); none for most. */
std::vector<float> RefusalMarks(const MeshData& mesh, const std::string& opJson);

std::string UnpairedNotice(const MeshData& mesh, const std::string& axis, bool faces, const std::string& params);

/** Starts `name` with the pointer at (sx, sy): false when the selection has
 *  nothing for it. */
bool BeginLiveOp(const std::string& name, const MeshData& mesh, PickKind mode, const PickView& view, double sx, double sy,
                 LiveOp& live, const std::string& symmetry = std::string(), const std::string& soft = std::string());

/** The pointer moved: the record and the preview follow. True when they
 *  changed. */
bool UpdateLiveOp(LiveOp& live, const MeshData& mesh, const PickView& view, double sx, double sy);

/** A left click while the op is live: true when the op took it (the knife
 *  adds a point), false when the click applies the op. */
bool LiveOpClick(LiveOp& live, const MeshData& mesh, const PickView& view, double sx, double sy);

/** The knife's points (those clicked, then the one under the pointer) as
 *  xyz triples on `mesh`; empty for another op. */
std::vector<float> LiveOpMarks(const LiveOp& live, const MeshData& mesh);

/** Extrude, inset, bevel and shrinkFatten take a typed number (metres),
 *  vertexSlide one from 0 to 1; loop cut does not. */
bool LiveOpTakesNumber(const LiveOp& live);

/** A typed amount: the record and the preview take it (the pointer no
 *  longer moves them). False when the op takes no number. */
bool SetLiveOpAmount(LiveOp& live, const MeshData& mesh, double amount);

} // namespace magerie::mesh
