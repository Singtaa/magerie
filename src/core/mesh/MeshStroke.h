#pragma once

// The faces a stroke drawn over a view is on (Voice Notes' laser in the 3D
// and UV editors, docs/design/voice-notes.md 10.2i): a loop holds the faces
// inside it, a line the faces along it, one point the face under it. The
// faces are drawn into a small grid over the stroke, so the cost is the
// faces once and a big mesh costs no more a face than a small one.

#include "mesh/MeshPick.h"

namespace magerie::mesh {

struct StrokeFace {
    int32_t face = kNone;
    int32_t cells = 0;  // grid cells of the stroke it shows in: its share of the stroke
};

// A face is inside a loop when its centre shows in it, when half of it or
// more is inside, or when it alone is a third of what the loop holds (a loop
// drawn within one big face). Hidden parts are never on the list.
//
// `points` are x, y pairs, screen pixels of `view`. Only what the view
// shows: a face behind another is not inside. Ascending by face.
std::vector<StrokeFace> StrokeFaces(const MeshData& mesh, const PickView& view, const std::vector<double>& points, bool loop);

// The same over the UV layout, `points` u, v pairs. Nothing hides anything
// there: faces lying over one another are all inside. `pixel` is one screen
// pixel in UV.
std::vector<StrokeFace> StrokeUVFaces(const MeshData& mesh, const std::vector<double>& points, bool loop, double pixel, SlotMask slots = kAllSlots);

} // namespace magerie::mesh
