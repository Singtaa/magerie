#pragma once

// Loops of vertices round a line, each with its turn, and the band of faces
// between two of them. The body parts build their skins with it, and
// attachPart (MeshAttach.h) bridges two rims of different counts with it.

#include <cstdint>
#include <vector>

namespace magerie::mesh {

/** A loop of vertices round a part's line, each with its turn (degrees). */
struct PartLoop {
    std::vector<int32_t> vert;
    std::vector<double> phi;
};

/** The faces between two loops sorted by turn: quads where their turns
 *  match, triangles where one has more. Wound as they come (body's
 *  OrientFaces winds them): every face runs `a` forward and `b` back. */
std::vector<std::vector<int32_t>> ZipLoops(const PartLoop& a, const PartLoop& b);

} // namespace magerie::mesh
