#include "mesh/MeshTerrain.h"

#include <vector>

namespace magerie::mesh {

std::shared_ptr<MeshData> BuildTerrain(const uint8_t* packed, size_t bytes, const TerrainSettings& s) {
    const int n = s.samples;
    if (!packed || n < 2 || !(s.size > 0.0) || !(s.height == s.height)) return nullptr;
    const size_t count = static_cast<size_t>(n) * static_cast<size_t>(n);
    if (bytes < count * 4) return nullptr;

    auto mesh = std::make_shared<MeshData>();
    const double step = 1.0 / static_cast<double>(n - 1);
    const auto index = [n](int i, int k) { return static_cast<size_t>(k) * static_cast<size_t>(n) + static_cast<size_t>(i); };
    // A cell stays unless its corners' hole cover averages past half; a
    // vertex stays when a cell it bounds does.
    const size_t cells = static_cast<size_t>(n - 1);
    std::vector<uint8_t> kept(cells * cells, 1);
    std::vector<uint8_t> used(count, 0);
    for (int k = 0; k + 1 < n; ++k) {
        for (int i = 0; i + 1 < n; ++i) {
            const double cover = TerrainHole(packed + index(i, k) * 4) + TerrainHole(packed + index(i + 1, k) * 4)
                + TerrainHole(packed + index(i, k + 1) * 4) + TerrainHole(packed + index(i + 1, k + 1) * 4);
            if (cover > 2.0) {
                kept[static_cast<size_t>(k) * cells + static_cast<size_t>(i)] = 0;
                continue;
            }
            used[index(i, k)] = used[index(i + 1, k)] = used[index(i, k + 1)] = used[index(i + 1, k + 1)] = 1;
        }
    }
    // Row k is the picture's row k: the top row lies at -Z. Vertices go in
    // row order, so a terrain without holes numbers them k * n + i.
    std::vector<int32_t> grid(count, kNone);
    for (int k = 0; k < n; ++k) {
        for (int i = 0; i < n; ++i) {
            const size_t at = index(i, k);
            if (!used[at]) continue;
            const double y = TerrainHeight(packed + at * 4) * s.height;
            grid[at] = mesh->AddVertex((i * step - 0.5) * s.size, y, (k * step - 0.5) * s.size);
        }
    }
    // Wound counter-clockwise seen from above, so each face looks up.
    std::vector<int32_t> quad(4);
    float uvs[8];
    for (int k = 0; k + 1 < n; ++k) {
        for (int i = 0; i + 1 < n; ++i) {
            if (!kept[static_cast<size_t>(k) * cells + static_cast<size_t>(i)]) continue;
            const int corners[4][2] = {{i, k}, {i, k + 1}, {i + 1, k + 1}, {i + 1, k}};
            for (int c = 0; c < 4; ++c) {
                const int ci = corners[c][0], ck = corners[c][1];
                quad[static_cast<size_t>(c)] = grid[index(ci, ck)];
                uvs[c * 2] = static_cast<float>(ci * step);
                uvs[c * 2 + 1] = static_cast<float>(1.0 - ck * step);
            }
            if (mesh->AddFace(quad, kSmooth, uvs) == kNone) return nullptr;
        }
    }
    MeshOrigin origin;
    origin.kind = MeshOrigin::Kind::Edited;
    mesh->SetOrigin(std::move(origin));
    return mesh;
}

} // namespace magerie::mesh
