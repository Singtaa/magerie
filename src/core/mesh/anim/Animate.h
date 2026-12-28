#pragma once

// Playing a rig's clips: several clips at once with weights (a cross-fade),
// the skin at that pose, a joint's world place for whatever rides on it,
// the named marks a play crosses, and a clock for a transport. Pure
// functions of time: nothing here reads a wall clock, so a scrub, a loop and
// a step show the same frame every time. The 3D editor's transport and the
// Scene's timeline (src/core/scene) both call it; it knows no
// timeline, only clips and times.

#include "mesh/MeshData.h"
#include "mesh/MeshRig.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh::anim {

struct EditOverrides;

/** One clip playing at `time` seconds of its own, weighted. A null clip is
 *  the rest pose. */
struct ClipLayer {
    const Clip* clip = nullptr;
    double time = 0;
    double weight = 1;
    bool endOfBlock = false;
    // Per-play changes to the clip's edit (anim/ClipEdit.h): its layers'
    // weights or mute, other retime pins. Null plays the clip as stored.
    const EditOverrides* edits = nullptr;
};

/** Each joint's world matrix (16 doubles a joint, column-major, in the
 *  rig's joint order) with the layers blended: each joint's place a
 *  weighted line between the layers' and its turn slerped the short way, the
 *  weights taken over their sum, then twist joints added as one clip adds
 *  them. No layer (or all weights 0) is the rest pose. A clip samples as
 *  PoseMatrices does: a loop wraps, any other clip holds its ends. At
 *  endOfBlock a completed loop holds its last key. Writes into `world`,
 *  reusing its storage. */
void PoseLayers(const Rig& rig, const ClipLayer* layers, size_t count, std::vector<double>& world);

/** Every vertex's skinned place for `world` (from PoseLayers), 3 floats a
 *  vertex in MeshData's vertex order (mesh.Vertices()), into `positions`,
 *  reusing its storage. A vertex with no weight stays at rest. The same
 *  blend as PosedPositions. */
void SkinInto(const MeshData& mesh, const std::vector<double>& world, std::vector<float>& positions);

/** A joint's world matrix in `world`, by name (a socket or any joint), into
 *  `out` (16 doubles, column-major). False, `out` untouched, when the rig
 *  has no joint by that name. */
bool JointWorld(const Rig& rig, const std::vector<double>& world, const std::string& joint, double out[16]);

/** A clip's marks (its named events, Clip::markers) at times in [t0, t1),
 *  in time order, for firing what a play crossed since the last frame. A
 *  looping clip's marks repeat each lap, so t0 and t1 are times of the play
 *  (not wrapped): a range over a lap's end gives the end's marks and then
 *  the start's. t1 <= t0 gives none. */
struct Mark {
    std::string name;
    double time = 0;  // in the play's time, as t0 and t1
};
void MarkersBetween(const Clip& clip, double t0, double t1, std::vector<Mark>& out);

/** A transport's time: play, pause, scrub, a loop range, speed, a step by
 *  frame. `time` is a plain number in seconds the caller reads; Advance
 *  takes the seconds that passed, so the caller owns the clock. */
struct PlaybackClock {
    double time = 0;
    double length = 0;      // 0 for none (a still)
    double fps = 30;
    double speed = 1;       // 1, 0.5, 0.25, 0.1 ...; negative plays backwards
    bool playing = false;
    bool loop = true;       // wrap at the range's end; false: stop there
    double rangeStart = 0;  // the loop range, within [0, length]
    double rangeEnd = -1;   // -1: the whole length

    double RangeEnd() const;
    /** `seconds` of real time passed: time moves by seconds * speed, wrapped
     *  into the range (loop) or held at its end, and playing stops there. */
    void Advance(double seconds);
    /** To the frame `frames` from the nearest one (a step back is -1),
     *  wrapped or held as Advance; pauses. */
    void Step(int frames);
    /** To `seconds`, clamped to [0, length]. */
    void Scrub(double seconds);
    /** The frame the time is on, rounded. */
    uint32_t Frame() const;
};

} // namespace magerie::mesh::anim
