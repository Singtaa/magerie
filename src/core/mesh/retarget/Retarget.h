#pragma once

// From a body's own skeleton to a template's (mesh/retarget/README.md): fit
// the template's joints to the body by a name map, orient them by the
// template's axis rules, move the skin weights across through the same map,
// and check the result in a few poses by number. Plain data in and out, no
// MeshData: MeshConform.cpp is the mesh op over it.
//
// Nothing here reads a joint name. The template, the map and the poses are
// data; names reach this file only as the indices the caller resolved.

#include <array>
#include <cstdint>
#include <limits>
#include <string>
#include <vector>

namespace magerie::mesh::retarget {

using V3 = std::array<double, 3>;
using Q4 = std::array<double, 4>;  // x, y, z, w

/** A joint of the body's own skeleton: its rest place, parents first. */
struct SourceJoint {
    int32_t parent = -1;
    V3 at{};
};

/** How a template joint's frame is set: the primary axis aims at `aimJoint`
 *  (a later joint) or along `aimDir`; the secondary axis leans toward `up`.
 *  Axes: 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z. With neither aim, the joint
 *  takes its parent's frame. */
struct OrientRule {
    int primary = 2, secondary = 4;
    int32_t aimJoint = -1;
    bool hasAimDir = false;
    V3 aimDir{};
    V3 up{0, 0, 1};
};

/** A template joint, every side listed: `at` in fractions of the height
 *  (feet at y 0, facing +Z, the left at +X). `twin` is its mirror's index
 *  (-1 for a centre joint), `side` +1 left, -1 right, 0 centre. */
struct TemplateJoint {
    int32_t parent = -1;
    V3 at{};
    int32_t twin = -1;
    int side = 0;
    OrientRule orient;
    // A twist joint, a leaf on its parent's bone: in Transfer its bone is the
    // half of the parent's nearer it, and the parent keeps the other half.
    bool twist = false;
};

/** Where a template joint comes from on the body: at source joint `a`, or
 *  `t` of the way from `a` to `b`. `weightsFrom` is the source joint whose
 *  skin weight it takes (-1: none). A joint with `a` -1 is unmapped: placed
 *  by the template's proportions between its mapped neighbours. */
struct MapEntry {
    int32_t a = -1, b = -1;
    double t = 0;
    int32_t weightsFrom = -1;
    // More body joints whose weight this joint takes too (a map entry's
    // weights given as a list: an eye and its eyeball bone).
    std::vector<int32_t> alsoWeights;
};

struct FitOptions {
    // Pairs made mirror images across the body's middle, centre joints
    // put on it.
    bool symmetric = true;
    // The middle's x when the caller knows it (the mesh's own mirror
    // plane); NaN: the joints say.
    double middle = std::numeric_limits<double>::quiet_NaN();
};

struct FitReport {
    uint32_t mapped = 0;          // joints placed from the map
    uint32_t proportional = 0;    // placed between mapped neighbours by the template's proportions
    uint32_t extrapolated = 0;    // placed off their nearest placed joint (no mapped joint beyond them)
    uint32_t pairs = 0;           // left and right pairs made symmetric
    double middle = 0;            // the body's middle, x
    double worstAsymmetry = 0;    // the farthest a pair was from mirroring before, in the body's units
    int32_t worstPair = -1;       // the left joint of that pair
    double scale = 0;             // the template's height on this body
};

/** Each template joint's place on the body. False with `error` when fewer
 *  than two joints are mapped or the mapped ones have no height. */
bool Fit(const std::vector<TemplateJoint>& joints, const std::vector<SourceJoint>& source,
         const std::vector<MapEntry>& map, const FitOptions& options, std::vector<V3>& places,
         FitReport& report, std::string& error);

/** Each joint's frame from its rule at its place: parents first, a joint
 *  with no aim (or a degenerate one) takes its parent's frame, a root
 *  with none the identity. */
std::vector<Q4> Orients(const std::vector<TemplateJoint>& joints, const std::vector<V3>& places);

/** Four joints and weights a vertex, heaviest first, summing to 1 (unused:
 *  joint 0, weight 0). */
struct Weights4 {
    uint16_t joint[4] = {0, 0, 0, 0};
    float weight[4] = {0, 0, 0, 0};
};

struct TransferReport {
    uint32_t vertices = 0;
    uint32_t underWeightedBefore = 0;  // their own weights summed under 0.99
    uint32_t lost = 0;                 // vertices that lost over 1% of their weight to a source joint with no heir
    uint32_t unweighted = 0;           // vertices left with no weight at all
    uint32_t split = 0;                // source joints whose weight was split across several new joints
    uint32_t merged = 0;               // new joints taking weight from several source joints
    std::vector<int32_t> viaAncestor;  // source joints with no entry, whose weight went to their nearest mapped ancestor's joints
    std::vector<int32_t> orphaned;     // source joints whose weight found no new joint
    std::vector<int32_t> empty;        // new joints no vertex took (sockets, eyes, a joint the body never had)
    std::vector<int32_t> lostVertices; // the first 16 vertices that lost weight or are unweighted
};

/** The vertices' weights on the template's joints. A source joint's weight
 *  goes to every new joint whose `weightsFrom` names it; across several, by
 *  the vertex's nearness to each one's bone (from its place to its aim
 *  child's). A source joint no entry names hands its weight to its nearest
 *  ancestor that one does. Rows keep the heaviest four, normalised. */
std::vector<Weights4> Transfer(const std::vector<float>& positions, const std::vector<Weights4>& weights,
                               const std::vector<SourceJoint>& source, const std::vector<TemplateJoint>& joints,
                               const std::vector<V3>& places, const std::vector<MapEntry>& map, TransferReport& report);

/** One posed body, measured against its rest. */
struct PoseFaults {
    uint32_t flipped = 0;    // triangles turned over against the turn of their heaviest joint
    uint32_t stretched = 0;  // edges grown past 1.6 times their rest length
    uint32_t crushed = 0;    // edges shrunk under 0.4 times
    uint32_t spikes = 0;     // vertices pulled out of their neighbourhood, a stray weight's mark
    double worstStretch = 1, worstCrush = 1;
    std::vector<int32_t> sample;    // the first 16 vertices at fault
    std::vector<int32_t> vertices;  // every vertex at fault
    std::vector<uint8_t> kinds;     // each vertex's faults (kFault* bits), 0 for none
};

constexpr uint8_t kFaultFlipped = 1, kFaultStretched = 2, kFaultCrushed = 4, kFaultSpike = 8;

/** The rest body's weight faults, pose by pose's baseline. */
struct RestFaults {
    uint32_t unweighted = 0;
    uint32_t underWeighted = 0;  // summing under 0.99
    uint32_t crossSide = 0;      // off the middle, with over 5% weight on a joint of the other side
    uint32_t pastBone = 0;       // over 5% weight on a joint whose bone is far past the nearest weighted one, and over two steps from it in the tree
    std::vector<int32_t> sample;
};

struct Body {
    const std::vector<float>* rest = nullptr;      // 3 a vertex
    const std::vector<uint32_t>* triangles = nullptr;
    const std::vector<uint32_t>* edges = nullptr;  // 2 a vertex pair
    const std::vector<Weights4>* weights = nullptr;
    std::vector<V3> joints;                         // rest places
    std::vector<int32_t> parents;
    std::vector<bool> twist;                        // twist joints: their bone is half their parent's
    std::vector<int> sides;                         // +1 left, -1 right, 0 centre (from the names)
    double middle = 0;
    double height = 1;
};

/** `shown` as CheckPose's: the vertices that count (null: every one). */
RestFaults CheckRest(const Body& body, const std::vector<bool>* shown = nullptr);

/** `posed` is 3 a vertex, `turns` each joint's world rotation in the pose.
 *  `shown`: the vertices that count (a triangle or edge counts when all its
 *  vertices do; null: every one). `floor`: how far past its line a fault
 *  must be to count: 0 at the line, 0.25 a quarter past (a stretch past
 *  1.6 x 1.25, a crush under 0.4 / 1.25, a spike past 1.25 times its
 *  reach, a triangle turned more than a quarter of the way over). */
PoseFaults CheckPose(const Body& body, const std::vector<float>& posed, const std::vector<Q4>& turns,
                     const std::vector<bool>* shown = nullptr, double floor = 0);

// Quaternion helpers the op shares.
Q4 Mul(const Q4& a, const Q4& b);
Q4 Conj(const Q4& q);
Q4 FromEulerDegrees(const V3& degrees, uint8_t order);  // order as RotateOrder (MeshRig.h)
/** The rotation mirrored across the X plane (a left joint's turn to its right twin). */
Q4 MirrorX(const Q4& q);
/** A vector turned by a unit quaternion. */
V3 Turn(const Q4& q, const V3& v);
/** The rotation of a column-major 4x4 world matrix with no scale. */
Q4 TurnOf(const double* m);

} // namespace magerie::mesh::retarget
