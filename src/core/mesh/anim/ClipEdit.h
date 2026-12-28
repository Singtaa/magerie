#pragma once

// Clip edits: Retime and Layers over any clip of a rig, an imported one, a
// retarget's or a keyed clip, without changing the clip's own keys
// (MeshRig.h ClipEdit, Clip::source). What an animator does to an animation
// they did not key: slow a wind-up, hold a pose, fix a sliding foot, deepen a
// crouch, and take it all back by removing the edit.
//
// The ops, one undo step each, on the rig that owns the clip (a body that
// wears a Skeleton node edits the Skeleton node's):
//   { "op": "retime", "clip", "pins": [{ "from", "to" }, ..] }
//       the clip's pins, in seconds: `from` a moment of the source clip
//       (0 to its length), `to` its time in the played clip, above 0. The
//       `to`s rise; the `from`s never fall (two equal `from`s hold that pose
//       between their `to`s). An empty list takes the retime away.
//   { "op": "retime", "clip", "add": seconds }
//       a pin at that time of the played clip on the moment playing there
//       now, so nothing moves until the pin does (a timeline's key mark).
//   { "op": "clipLayer", "clip", "layer", "add": true }
//       a new layer on top, weight 1, no keys. A layer's name: 1 to 64 of
//       A-Z a-z 0-9 space _ - ., no space at either end ("Layer 1").
//   { "op": "clipLayer", "clip", "layer", "weight"?, "muted"?, "rename"? }
//       its weight (0 to 1), muted or not, a new name.
//   { "op": "clipLayer", "clip", "layer", "remove": true }

// The layer key ops:
//   { "op": "layerKey", "clip", "layer", "at", "set": [{ joint, turn?, move? }, ..], "ease"? }
//       a key at frame `at` of the PLAYED clip (what its timeline shows; a
//       retime's pins map it to the source's moment, where the key stays
//       when the pins move) on each entry's joint (an id or a name): the
//       change itself, `turn` x y z w after the clip's turn and `move` added
//       to its place. An entry with neither keys the layer's change there as
//       it is. A key at that moment is replaced, its ease kept unless given.
//       "addLayer": true with set or pose makes a layer the clip has not on
//       top first, in the same step (a first drag over an imported clip).
//   { "op": "layerKey", "clip", "layer", "at", "pose": [{ joint, turn?, move? }, ..], "ease"? }
//       the same from the pose wanted: `turn` and `move` are the joint's
//       turn and place from its parent once this layer is applied (what a
//       drag in the 3D editor shows), the layer's change worked out from the
//       clip and the layers under it at its weight.
//   { "op": "layerKey", "clip", "layer", "at"?, "remove": [joint | { joint, at }, ..] }
//   { "op": "layerKey", "clip", "layer", "move": [{ joint, from, to }, ..] }
//       keys from one frame of the played clip to another; each leaves
//       first, then lands, replacing a key there.

// A clip with an edit plays its bake (Clip's tracks): a key a frame of the
// played clip, the source sampled at the retimed moment and each unmuted
// layer applied at its weight. A save keeps the source and the edit; the
// clip op replacing a clip drops its edit, a retarget run again over a clip
// keeps it, a rename (keyed clips' clipSettings) keeps it. A joint removed
// from the rig takes its layer keys with it.

#include "mesh/MeshRig.h"

#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {
class MeshData;
struct OpOutcome;
}

namespace magerie::mesh::anim {

bool IsClipEditOp(const std::string& name);
bool RunClipEditOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The played clip's length in seconds for a source of `sourceLength`
 *  seconds under `pins` (the source's length when there are none). */
double PlayedLength(const std::vector<RetimePin>& pins, double sourceLength);

/** The source's moment (seconds) at `played` seconds of the played clip,
 *  held at both ends. */
double SourceTime(const std::vector<RetimePin>& pins, double sourceLength, double played);

/** The first played time (seconds) that shows the source's moment `source`:
 *  SourceTime's inverse, a hold's start for a held moment. */
double PlayedTime(const std::vector<RetimePin>& pins, double sourceLength, double source);

/** `base` with `edit` applied: a new clip under base's name whose tracks are
 *  the bake (a key a frame of the played clip), `source` base and `edit`
 *  edit, a played bake of its own while base has one (Clip::played). `base`
 *  itself when the edit is null or empty. Layer channels on joints the rig
 *  lacks are left out. */
std::shared_ptr<const Clip> WithEdit(const Rig& rig, const std::shared_ptr<const Clip>& base, const std::shared_ptr<const ClipEdit>& edit);

/** Whether `edit` is one the ops could have made on `base`: the pins
 *  rising from 0 within the clip, up to 16 layers with distinct names,
 *  weights 0 to 1, keys finite, unit turns and rising frames, layer fps
 *  above 0. A file's edit is checked by it before it is applied. */
bool ValidEdit(const Clip& base, const ClipEdit& edit);

/** Every edited clip of the rig made again from its source and edit: after
 *  the rig's joints change (each source's tracks must already be on the
 *  rig's joints). */
void ReapplyEdits(Rig& rig);

/** Per-play changes to a clip's edit, never stored: a Scene's component
 *  turning a layer up or down, or trying other pins, as it plays. */
struct LayerOverride {
    std::string layer;
    double weight = -1;  // below 0: the layer's own
    int muted = -1;      // -1: the layer's own; 0 or 1
};
struct EditOverrides {
    std::vector<LayerOverride> layers;
    bool retimed = false;  // true: `pins` in place of the edit's own
    std::vector<RetimePin> pins;
};

/** A play's overrides as JSON, { layers?: { <name>: { weight?: 0 to 1,
 *  muted? } }, pins?: [{ from, to }] } (pins [] plays the source
 *  unretimed), read for `clip`. False with `error` set for a layer the
 *  clip has not, a weight outside 0 to 1, or pins the retime op would
 *  refuse. */
bool ParseEditOverrides(const json::Value& edits, const Clip& clip, EditOverrides& out, std::string& error);

/** Each joint's place and turn from its parent at `time` seconds of the
 *  played clip (SampleLocal's shape and sampling), with `overrides` over
 *  the clip's edit, worked out from its source as the bake is. A clip with
 *  no edit samples as SampleLocal. */
void SampleEdited(const Rig& rig, const Clip& clip, double time, const EditOverrides& overrides, std::vector<double>& places, std::vector<double>& turns,
                  bool endOfBlock = false);

/** The clip's edit as JSON members for info()'s clips: `,"edit":{..}`, or
 *  nothing for a clip with none. Keys' frames are the played clip's. */
std::string ClipEditJson(const Rig& rig, const Clip& clip);

} // namespace magerie::mesh::anim
