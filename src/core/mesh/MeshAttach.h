#pragma once

// attachPart (docs/design/3d-body-parts.md, DESIGN section 3, steps 1 to 7):
//
//   { "op": "attachPart", "from", "socket", "mirror"? }
//
// `from` is the part's mesh (a snapshot, an editable mesh or a Mesh node's,
// found by the thread's PartSource, which MeshRegistry installs). The plug
// is the part's one named as the socket, else as its twin, else its only.

// 1. A left part on a right socket (or the other way) is mirrored: x
//    negated, faces rewound, joint and socket names twinned. `mirror` forces.
// 2. Equal rims: the least-squares turn of plug points onto socket points,
//    else rim frame onto frame; a part standing over its rim (a head) keeps
//    its up on a rim within 75 degrees of level (his neck at Neck 0.5 leans 59).
// 3. Equal rims weld index for index; else ZipLoops bridges (MeshLoops.h).
//    A seam quad starts at a corner of its shorter diagonal (a face draws
//    as a fan from its first corner): two rims' seam inherits neither cut.
// 4. A weld fits the part only: a vertex moves by the rim's gap at its turn
//    times 1 - smoothstep(0, band, s), s along the plug normal. Band: the
//    plug's blend, else 1.5 x the larger rim radius, at most half the way to
//    the nearest joint past the rim by over its radius. Normals recomputed.
// 5. The stub joint is the socket's joint; the rest are added, fresh ids, a
//    clashing name suffixed (the outcome's "renamed"); BuiltRig likewise.
// 6. A rim vertex weighs both sides: the part's half (less on a rim short of
//    its joint) or the socket's painted skin ("skin.<name>", 0s count), which
//    stands for the parent's band too, as the plug's for the part's. Bands
//    ease by distance; the part's side is its next ring's joint, not the stub.
// 7. The used socket and plug go; the part's other sockets come, twinned on
//    a mirror. UVs never move; a weld edge cutting the UVs is a seam.
//    The part's named submeshes come with it, each on its material slot
//    (one alike here is shared, else added, up to 8).
// One undo step: "Attach arm at shoulder.L" (the socket's takes, else part).

#include <functional>
#include <memory>
#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

/** Where `from` finds the part's mesh; null when it names none. */
using PartSource = std::function<std::shared_ptr<const MeshData>(const std::string& from)>;

/** Sets the PartSource for ops run on this thread while it lives (the
 *  MeshRegistry holds one), the one before after it. */
class ScopedPartSource {
public:
    explicit ScopedPartSource(PartSource source);
    ~ScopedPartSource();
    ScopedPartSource(const ScopedPartSource&) = delete;
    ScopedPartSource& operator=(const ScopedPartSource&) = delete;

private:
    PartSource _source;
    const PartSource* _before;
};

/** The mesh `from` names through this thread's PartSource (a Mesh node, an
 *  editable mesh or a snapshot handle), or null: attachPart's part, and a
 *  join's piece given by `from` rather than `data`. */
std::shared_ptr<const MeshData> FindPartSource(const std::string& from);

bool RunAttachPart(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The attach with the part as a mesh. `mirror` -1 decides by the sides,
 *  0 never, 1 always. */
bool AttachPart(const MeshData& parent, const MeshData& part, const std::string& socket, int mirror, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
