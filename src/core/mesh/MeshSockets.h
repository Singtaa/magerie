#pragma once

// Sockets and plugs (docs/design/3d-body-parts.md, DESIGN section 1): the
// open rims where one part attaches to another, on any mesh. A row in the
// mesh's socket table (MeshData.h MeshSocket) says its name, kind, joint,
// side, twin, what it takes and its blend length; the rim is the vertices
// carrying the named number "socket.<name>", their place in the loop from 1.
//
//   { op: "markSocket", name, verts: [vertex ids in loop order],
//     kind?: "socket" | "plug", joint?: name, side?: "L" | "R" | "",
//     twin?, takes?, blend? }
//   { op: "markSocket", name, remove: true }
//
// The verts walk an open rim: each to the next (and the last to the first)
// by an edge with one face, at least 3, each once. kind defaults to
// "socket"; side to the name's own (shoulder.L is left); joint names a joint
// of the mesh's skeleton (none when absent). Marking a name again replaces
// it. One undo step.

#include "mesh/MeshOps.h"

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

/** The named number that marks a socket's rim: "socket.<name>". */
std::string SocketRimLayer(const std::string& name);

/** A socket's painted skin, "skin.<name>": at each of the mesh's vertices,
 *  the share the part attached there takes (0 to 1). attachPart gives it
 *  the rim and, in place of its band, the mesh's side (MeshAttach.h). */
std::string SocketSkinLayer(const std::string& name);

/** A socket's or plug's rim in its loop order, from its named number. False
 *  when the mesh has no such row, or its rim is missing or broken (a place
 *  missing or twice). */
bool SocketRim(const MeshData& m, const std::string& name, std::vector<int32_t>& rim);

bool RunMarkSocket(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The info() member: ,"sockets":[{ name, kind, joint, side, twin, takes,
 *  blend, rim: [vertex ids] }], or "" when the mesh has none. */
std::string SocketsInfoJson(const MeshData& m);

/** The rows as the .mmesh's sockets layer holds them (MeshLayers.h
 *  Sockets, 20): u32 entries, each its name (u16 length and bytes), u8 kind
 *  (0 socket, 1 plug), u32 joint id (0 none), u8 side (0 middle, 1 left, 2
 *  right), its twin and what it takes (u16 length and bytes each) and f32
 *  blend (m), little-endian. The rims are named numbers, saved with the
 *  others. The content hash mixes these bytes too. */
std::vector<uint8_t> SocketsLayerBytes(const MeshData& m);

/** The rows back from the layer's bytes. False, `out` empty, when they are
 *  damaged (short, a bad kind, side, blend or name). */
bool SocketsFromLayer(const uint8_t* bytes, size_t size, std::vector<MeshSocket>& out);

} // namespace magerie::mesh
