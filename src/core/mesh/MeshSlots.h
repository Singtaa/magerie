#pragma once

// Material slots (docs/design/3d-material-slots.md): a mesh's few named
// materials, 1 to kMaxSlots, slot 0 always; each part draws with one (the
// parts op's `slot`). A slot holds its name, mode (opaque, alphaTest,
// alphaBlend, additive), cutoff, twoSided, unlit and colour; its picture
// is the Mesh node's Material input for it, never the mesh's.
//
//   { op: "slots", set?: [{ slot, name?, mode?, cutoff?, twoSided?, unlit?,
//     color? }], remove?: [slots] }: sets slots, a slot one past the last
//     adding it (up to kMaxSlots); removes slots, their parts moving to slot 0
//     and the slots after each moving down one. One undo step.

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

/** "opaque", "alphaTest", "alphaBlend", "additive". */
const char* SlotModeName(SlotMode mode);
bool SlotModeFromName(const std::string& name, SlotMode& out);

/** A slot's swatch, by its number (the Slots view and the panels' marks):
 *  straight RGB 0..1 and alpha 1, stable per number, readable on the light
 *  and dark themes, and never the orange or gold the selection and hover
 *  draw in. */
void SlotSwatch(int slot, float rgba[4]);

/** info()'s "slots": each its name, mode, cutoff, twoSided, unlit, color,
 *  and swatch ("#rrggbb"). */
std::string SlotsInfoJson(const MeshData& mesh);

bool RunSlots(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
