#pragma once

// A terrain from a height map: a square grid of quads, one vertex a sample,
// raised by the sample's height. The Terrain node's mesh
// (js/src/nodes/3d/terrain): the GPU first box-filters the height picture down
// to the grid and packs each height in 16 bits, so only the small grid crosses
// to the CPU.
//
// The grid lies on the ground (XZ), centred, Y up: the picture's left edge is
// -X, its top edge -Z (far from a camera looking down -Z from the front), so
// the map reads the right way round from above and from the front. Every face
// is smooth, so the hills shade as one surface; the UVs drape the whole
// picture once (u along X, v = 1 at the top row), so a colour picture the
// height's size lies exactly over it.

#include "mesh/MeshData.h"

#include <cstdint>
#include <memory>

namespace magerie::mesh {

struct TerrainSettings {
    /** Vertices a side: the grid's cells a side plus one. 2 or more. */
    int samples = 2;
    /** The grid's width and depth, metres. */
    double size = 10.0;
    /** How high a white sample stands, metres; black stays at 0. */
    double height = 1.0;
};

/** The heights packed two bytes a sample (R the high byte, G the low), B the
 *  Holes picture's cover there (0 none), A unread, as the Terrain node's
 *  kernel writes them: samples x samples RGBA8, rows tightly packed, row 0 the
 *  picture's top. A cell whose four corners' cover averages past half is left
 *  out (a cave mouth), and so is a vertex no face keeps. Null when the
 *  settings or the size do not fit. Any thread: it touches nothing shared. */
std::shared_ptr<MeshData> BuildTerrain(const uint8_t* packed, size_t bytes, const TerrainSettings& settings);

/** One packed sample's hole cover, 0 to 1. */
inline double TerrainHole(const uint8_t* texel) {
    return static_cast<double>(texel[2]) / 255.0;
}

/** One packed sample's height, 0 to 1. */
inline double TerrainHeight(const uint8_t* texel) {
    return (static_cast<double>(texel[0]) * 256.0 + static_cast<double>(texel[1])) / 65535.0;
}

} // namespace magerie::mesh
