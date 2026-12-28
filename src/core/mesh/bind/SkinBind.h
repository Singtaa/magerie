#pragma once

// Automatic skin weights: plain data in, plain data out, no MeshData, no UI, no JS. The Skeleton node's
// bind op and a script (`magerie.skin`) both call it.
//
//   Bind       geodesic voxel binding (the default) or heat diffusion, for
//              every vertex or only a selection, other weights kept
//   BindRigid  a piece wholly to one joint
//   Smooth     a smoothing pass over the mesh's edges
//   Prune      at most N joints a vertex, small weights dropped
//   MirrorX    one side's weights onto the other, by position across X
//   Transfer   weights from one mesh onto another by nearest surface point
//
// Every call says what it did in a Report; nothing fails silently. Same
// input, same bytes, on both platforms: no hash-map order, no library maths
// past sqrt, no fused multiply-add (CMakeLists sets -ffp-contract=off).
//
// Joints own bones: joint j owns the segments from j to each of its
// children that deforms, and a joint with none owns the point it sits on.
// A vertex's weight for j moves it with j's frame, as in MeshRig.

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace magerie::mesh::bind {

/** Triangles over shared vertices: 3 floats a vertex, 3 indices a triangle. */
struct Mesh {
    std::vector<float> positions;
    std::vector<uint32_t> triangles;
    uint32_t VertexCount() const { return static_cast<uint32_t>(positions.size() / 3); }
    uint32_t TriangleCount() const { return static_cast<uint32_t>(triangles.size() / 3); }
};

/** Joints in parent-first order: 3 floats a joint (its rest place), and a
 *  parent each (an earlier joint's index, -1 for a root). */
struct Skeleton {
    std::vector<float> at;
    std::vector<int32_t> parent;
    uint32_t JointCount() const { return static_cast<uint32_t>(parent.size()); }
};

/** Four slots a vertex, heaviest first, weights summing to 1; an unused slot
 *  is joint 0 with weight 0. All four 0: the vertex has no joint. */
struct Weights {
    std::vector<uint16_t> joint;
    std::vector<float> weight;
    uint32_t VertexCount() const { return static_cast<uint32_t>(weight.size() / 4); }
};

enum class Method { Geodesic, Heat };

struct BindOptions {
    Method method = Method::Geodesic;
    // Voxels along the longest side, 16 to 512; 0 picks it from the mesh
    // (PickResolution) within `budgetMs`.
    uint32_t resolution = 128;
    double budgetMs = 1000;
    float falloff = 0.2f;        // 0 smooth to 1 stiff (Maya's Falloff, default 0.2)
    uint32_t maxInfluences = 4;  // 1 to 4
    float minWeight = 0.01f;     // smaller weights dropped, the rest scaled to sum 1
    // Empty: every vertex. Else a byte a vertex, nonzero to rebind; the rest
    // keep `previous` (which then must hold one row a vertex).
    std::vector<uint8_t> vertices;
    // Empty: every joint. Else a byte a joint, nonzero for a joint that may
    // take weight (an end joint, a socket or a floor root left out).
    std::vector<uint8_t> joints;
    Weights previous;
    // Called as the bind goes, with how far it is (0 to 1) and the phase's
    // name, at most about 64 times a phase; return false to cancel. Never
    // changes the result.
    std::function<bool(float fraction, const char* phase)> progress;
};

/** One connected piece of the mesh (vertices joined by triangles) and how
 *  it was bound. */
struct ShellNote {
    uint32_t shell = 0;
    uint32_t vertices = 0;
    uint32_t firstVertex = 0;
    std::string method;   // "geodesic", "heat", "nearest" (straight-line distance), "rigid", "kept"
    std::string reason;   // why it fell back; empty when it did not
};

struct Report {
    uint32_t vertices = 0, triangles = 0, joints = 0;
    std::vector<uint32_t> unweighted;           // vertices left with no joint
    std::vector<ShellNote> shells;              // every shell, in order of its first vertex
    std::vector<uint32_t> fellBack;             // shells bound by a fallback
    std::vector<uint32_t> jointsWithNoVertices; // deforming joints no vertex took
    std::vector<uint32_t> jointsOutside;        // joints whose bone no solid voxel touches (geodesic)
    std::vector<uint32_t> noVisibleBone;        // heat: vertices that see no bone (Baran and Popovic's failure)
    uint32_t degenerateTriangles = 0;           // zero area or a repeated vertex
    uint32_t inwardShells = 0;                  // closed shells facing in, read the other way
    uint32_t grid[3] = {0, 0, 0};
    uint32_t resolution = 0;                    // the voxel resolution used (geodesic)
    uint32_t wantedResolution = 0;              // with resolution 0: what the thinnest gap asked for
    float thinnestGap = 0;                      // with resolution 0: the gap it resolved (0: none that matters)
    uint32_t closeVertices = 0;                 // vertices nearer another limb than 3 voxels: they may run together
    double predictedMs = 0;                     // the voxel pass's predicted time at that resolution
    bool cancelled = false;
    float voxelSize = 0;
    uint32_t solidVoxels = 0;
    double milliseconds = 0;                    // the whole call
    double voxelMs = 0, distanceMs = 0, weightMs = 0, solveMs = 0, pickMs = 0;
    std::vector<std::string> notices;           // a sentence each, for a person
};

struct BindResult {
    bool ok = false;
    std::string error;   // why nothing was bound (bad input), when !ok
    Weights weights;
    Report report;
};

/** Weights for every vertex (or `options.vertices`) from the skeleton. A
 *  cancelled bind answers ok false, error "cancelled", report.cancelled. */
BindResult Bind(const Mesh& mesh, const Skeleton& skeleton, const BindOptions& options);

/** The voxel resolution a geodesic bind uses, and why, before binding (for
 *  a UI to show the cost). With `options.resolution` 0: the thinnest gap
 *  between surfaces of limbs that are not neighbours in the skeleton (finger
 *  to finger, forearm to hip; not the armpit, not a sleeve on its arm) must
 *  be 3 voxels across, never below the default 128 or above 512, and the
 *  prediction within `options.budgetMs`. Otherwise the resolution asked for,
 *  with its prediction. */
struct ResolutionPick {
    bool ok = false;
    std::string error;
    uint32_t resolution = 0, wanted = 0;
    float voxelSize = 0;
    float thinnestGap = 0;        // 0: no gap that matters
    uint32_t closeVertices = 0;   // vertices nearer another limb than 3 voxels at `resolution`
    double predictedMs = 0;
    bool budgetLimited = false;   // the budget held it below `wanted`
};
ResolutionPick PickResolution(const Mesh& mesh, const Skeleton& skeleton, const BindOptions& options);

/** A shell id a vertex: shells numbered in order of their first vertex. */
std::vector<uint32_t> Shells(const Mesh& mesh, uint32_t* count = nullptr);

/** The selected vertices wholly to `joint`, or with -1 to the joint whose
 *  bone is nearest the selection's centre. `weights` gains rows as needed. */
struct RigidResult {
    bool ok = false;
    std::string error;
    int32_t joint = -1;
    uint32_t vertices = 0;
};
RigidResult BindRigid(const Mesh& mesh, const Skeleton& skeleton, const std::vector<uint8_t>& vertices,
                      int32_t joint, Weights& weights);

/** Each selected vertex (empty: all) moved toward its edge neighbours'
 *  average `strength` (0 to 1) a pass, `iterations` passes, then the heaviest
 *  `maxInfluences` kept. Unselected vertices are read, never written. */
bool Smooth(const Mesh& mesh, Weights& weights, const std::vector<uint8_t>& vertices, uint32_t iterations,
            float strength, uint32_t maxInfluences, std::string& error);

/** At most `maxInfluences` joints a vertex, weights under `minWeight`
 *  dropped (the heaviest always kept), each row scaled to sum 1. Answers the
 *  number of vertices it changed. */
uint32_t Prune(Weights& weights, uint32_t maxInfluences, float minWeight);

/** Which joint mirrors which, for MirrorX. Empty: by place (each joint's
 *  nearest across X). `pairs`: a joint a slot, its mirror (itself on the
 *  centre, -1 to decide by place). Else `names` (a name a joint): a joint
 *  pairs with the one joint named its MeshSides MirrorName (hand.L and
 *  hand.R, ThighL and ThighR), the rest go by place; or, with `side`, which
 *  splits a name into its side (-1 right, 0 centre, +1 left) and the rest
 *  ("hand.L" to {+1, "hand"}), joints whose rests match and sides are
 *  opposite pair and a centre joint maps to itself. */
struct MirrorPairing {
    std::vector<int32_t> pairs;
    std::vector<std::string> names;
    std::function<std::pair<int, std::string>(const std::string& name)> side;
};

struct MirrorResult {
    bool ok = false;
    std::string error;
    uint32_t written = 0;           // vertices on the far side given weights
    uint32_t twins = 0;             // of those, how many copied a twin vertex exactly
    uint32_t offSurface = 0;        // of those, how many found no source point within the tolerance
    std::vector<int32_t> jointMap;  // each joint's mirror (itself on the centre)
    std::vector<uint32_t> unpairedJoints;  // off-centre joints with no mirror
    uint32_t pairedByName = 0;      // joints the pairs list or the names decided (the rest by place)
    std::vector<uint32_t> farPairs; // joints paired by name whose mirror is not near their mirrored place
    std::vector<std::string> notices;
};
/** The weights of the side `fromPositive` names (x > 0, or x < 0) onto the
 *  other: each far vertex copies its twin (a source vertex within
 *  `tolerance` of its mirror) or, with none, takes the weights at the
 *  closest point of the source side's surface to its mirror (Maya's closest
 *  point on surface); joints swapped for their mirrors by place. Vertices
 *  within `tolerance` of the plane keep theirs. A bad pairing (a pair that
 *  is not mutual, a name count off) is refused. */
MirrorResult MirrorX(const Mesh& mesh, const Skeleton& skeleton, Weights& weights, bool fromPositive,
                     float tolerance, const MirrorPairing& pairing = {});

struct TransferOptions {
    float distance = 0.05f;   // a match lies within this share of the target's diagonal
    float angle = 35;         // and its normals differ by at most this many degrees
    uint32_t maxInfluences = 4;
};
struct TransferResult {
    bool ok = false;
    std::string error;
    Weights weights;               // a row a target vertex
    uint32_t matched = 0, inpainted = 0;
    std::vector<uint32_t> fellBack;  // target shells with no match, given the raw closest point
    double milliseconds = 0;
    std::vector<std::string> notices;
};
/** Weights from `source` onto `target` (Abdrashitov et al. 2023's closest
 *  point match): a target vertex whose closest source point is near and faces
 *  its way takes that point's blended weights; the rest are filled in from
 *  matched neighbours across the target's edges. */
TransferResult Transfer(const Mesh& source, const Weights& sourceWeights, const Mesh& target,
                        const TransferOptions& options);

} // namespace magerie::mesh::bind
