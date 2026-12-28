#pragma once

// The mesh's health in numbers (`magerie mesh <node> check`, the mesh
// resource's ?check, mesh.check() in a build script, magerie.mesh.check).
//
// By default it reads the shown parts only: a hidden part (a spare glove,
// hair style 7) is kept and saved but is not what a game draws, so its open
// edges are not the body's. And it reads the shown faces twice: as the mesh
// holds them (a part's own border is open), and welded, the points at one
// place joined across parts, the way a renderer sees one surface; a seam
// fault between two parts (an ankle edge three faces share) shows there.
// A seam's twins (two parts' vertices at one place) that carry different
// weights are seam gaps: posed, the seam opens there.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

class MeshData;

struct CheckOptions {
    int axis = -1;        // 0 1 2: the pairing across that plane too
    bool hidden = false;  // the hidden parts' faces counted as well
};

/** The health as indices into the mesh's lists, every one listed (Check
 *  Body selects them). Edges by index; a welded edge is one of the edges
 *  at that pair of places, -1 when the two points share no edge. */
struct MeshHealth {
    size_t verts = 0, faces = 0, triangles = 0, hiddenFaces = 0;
    std::vector<int32_t> open, nonManifold, flipped;  // edges
    std::vector<int32_t> zeroArea;                    // faces
    std::vector<int32_t> weldedOpen, weldedNonManifold, weldedFlipped;  // edges
    size_t seamGapPlaces = 0;
    std::vector<int32_t> seamGaps;  // verts: twins across parts whose weights differ
    // With an axis:
    int axis = -1;
    double tolerance = 0;
    size_t unpairedPlaces = 0;
    std::vector<int32_t> unpaired, unpairedFaces, offPlane;  // verts, faces, verts
    double offPlaneLargest = 0;
    bool ok = false;
};

MeshHealth CheckMesh(const MeshData& mesh, const CheckOptions& options);

/** { verts, faces, triangles, hiddenFaces, open, nonManifold, flipped,
 *  zeroArea (each with its first ids), welded: { open, nonManifold,
 *  flipped, ...Ids }, seamGaps (places where a seam's twins carry different
 *  weights), seamGapVerts and seamGapsIds, and with an axis: symmetry, tolerance, unpaired,
 *  unpairedVerts, unpairedIds, unpairedFaces, offPlane (centre points with
 *  no twin but themselves, off the plane by more than float noise), their
 *  ids and offPlaneLargest (metres); ok }. */
std::string CheckJson(const MeshData& mesh, const CheckOptions& options);

} // namespace magerie::mesh
