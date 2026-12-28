#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <vector>

namespace magerie::mesh {
class MeshData;

namespace retarget {

// Keep the hand surfaces, including their blends at the wrist, once for all
// frames of a hand-pose solve.
class HandContact {
public:
    void Bind(const MeshData& mesh, int32_t left, int32_t right);
    bool Available() const { return !_triangles[0].empty() && !_triangles[1].empty(); }

    // Relative clearance along the right-to-left wrist direction, metres.
    // Negative means the surfaces overlap in depth along that direction.
    // No value means the surfaces have no common area in that projection.
    std::optional<double> Gap(const std::vector<double>& world, const std::array<double, 3>& span) const;

private:
    const MeshData* _mesh = nullptr;
    std::vector<uint32_t> _vertices;
    std::array<std::vector<std::array<uint32_t, 3>>, 2> _triangles;
};

} // namespace retarget
} // namespace magerie::mesh
