#pragma once

// The .mmesh bytes (docs/design/3d-mesh.md, section 5) and the mesh's
// content hash (4.4).
//
//   "MGMESH" u16 version u32 bodyBytes, then the body deflated (raw DEFLATE):
//   u32 counts: vertices, edges, faces, loops; u32 next ids: vertex, edge, face
//   vertices: id u32, position 3 x f32, flags u8
//   edges:    id u32, v0 u32, v1 u32 (indices), flags u8, crease u8
//   faces:    id u32, first loop u32, corners u32, material u16, flags u8
//   loops:    vertex u32, edge u32 (indices; face order implied)
//   layers:   u32 count (0 in version 1; 0 or 1 in version 2), then a layer:
//             kind u8 (1: the corners' UVs), 2 x f32 a loop, in loop order
//             A mesh with no UVs is written as version 1, bytes unchanged.
//   origin:   kind u8 (0 empty, 1 primitive, 2 edited), shape u16 length +
//             bytes, settings JSON u32 length + bytes
//
// Little endian, byte-identical for the same mesh on both platforms. Read
// refuses anything malformed (a bad count, an index out of range, a broken
// cycle) and leaves its reason.

#include "mesh/MeshData.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

// 1: no layers. 2: the corners' UVs. 3: joint weights and named floats a
// vertex. 4: a rig. 5: the rig's joint ids, orients and rotate orders and
// its controls, and from 5 on every layer carries its byte length, so a
// build reads past a layer kind it does not know. A mesh is written at the
// lowest version that holds it, so one with no weights still opens in a
// build that knew only 2. 6: twist joints. 7: material slots, a part's
// slot and extras, the armature, joint names past the layer-name rule. 8:
// more than kSlotsV7 slots, which a v7 reader takes for damage, and painted
// colours and a slot given white, which it would read past and lose at its
// next save. 9: the second UVs and a slot whose glow lies by them, the same. Two
// builds wrote v6 differently (rig: the twist pair only; material slots:
// the twist pair and the armature, and the part's slot and extras), and
// the reader opens both (MeshFormat.cpp, IsRigV6).
constexpr uint16_t kFormatVersion = 9;
// The most slots a version 7 reader takes.
constexpr size_t kSlotsV7 = 8;

// What a wired Mesh node took from its input (#1449), saved beside its
// mesh: the content hash of the mesh it last took ("" when it never took
// one) and whether it was edited since. Not the mesh's content: MeshEngine
// keeps it (FedHash, FedEdited), and a file that holds one is version 5 at
// least, so a build that does not know the layer reads past it.
struct FedRecord {
    std::string hash;
    bool edited = false;
};

std::vector<uint8_t> Serialize(const MeshData& mesh, const FedRecord& fed = {});
// False with `why` when the mesh cannot be read. True with `why` empty, or
// naming what a damaged layer cost (from version 5: a layer set aside, or
// values mended; docs/design/mmesh-bad-layer.md). `fed`, when given, gets
// the file's fed record (empty when it has none).
bool Deserialize(const uint8_t* bytes, size_t size, MeshData& out, std::string* why = nullptr, FedRecord* fed = nullptr);

// 16 hex digits: FNV-1a 64 over the topology, the content flags and the
// positions quantised to 1e-5 m, so a last-bit float difference between
// platforms never reads as drift, and the corners' UVs, the joint weights and
// the named floats (each to 1e-5) when the mesh has any. Selection and hidden are not content.
std::string ContentHash(const MeshData& mesh);

/** A part's byte in the file (and in the hash): 1 shown, 2 locked, 4 the
 *  file's say differs from 1. */
uint8_t PartBits(const MeshPart& part);

} // namespace magerie::mesh
