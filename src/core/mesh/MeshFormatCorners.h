#pragma once
// The .mmesh file's corner layers (MeshData CornerLayer): f32 values a
// corner, in the corners' order the faces give, each layer written only when
// the mesh has it. A layer's kind byte is its CornerKind's number.
//
// Normal (docs/design/3d-vertex-normals.md): three a corner, (0, 0, 0) for a
// corner that draws the computed normal. From version 7: a build that does not
// know it reads past it by its length and draws the computed normals.
//
// Colour (glTF's COLOR_0): four a corner, linear RGBA 0..1. From version 8: an
// older build refuses the file rather than read past the layer and drop the
// colours at its next save.
//
// GlowUV (docs/design/3d-second-uvs.md): two a corner, u and v up. From
// version 9, for the reason the colours are an 8.
//
// Internal to MeshFormat.cpp.

#include "mesh/MeshData.h"
#include "mesh/MeshFormatBytes.h"

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh::format {

// Whether a layer's kind byte is one of the corner layers.
bool IsCornerLayer(uint8_t kind);

// A layer's values, without its kind and length.
void PutCorners(std::vector<uint8_t>& o, const MeshData& m, const CornerLayer& layer);

// The corner layers of a file being read, kept until its mesh is whole.
class CornerReads {
public:
    // Whether `kind` is a corner layer that a file of `version` holds, not
    // read yet.
    bool Takes(uint8_t kind, uint16_t version) const;
    // Reads one that Takes said yes to. A short layer, or a value that is not
    // a number, and the layer goes: then why the mesh would fail, with what
    // the load's notice says in `notice`. Null when it was read.
    const char* Read(uint8_t kind, size_t corners, Reader& r, std::string& notice);
    // Forgets the values of a layer that turned out damaged.
    void Drop(uint8_t kind);
    // Gives the layers read to the mesh, linked by now.
    void MoveInto(MeshData& m);

private:
    std::vector<CornerLayer> _read;   // a dropped one stays, empty
};

}  // namespace magerie::mesh::format
