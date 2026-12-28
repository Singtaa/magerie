// Marks over the mesh: a dot at each place given, drawn over the surface in
// the viewport's pixels, never picked. Pose Check (js/src/mesh-editor) marks
// the vertices at fault in a stock pose with them: red for the ones a
// conform added (or every one, when nothing is compared), and the second
// set, the faults the body had before, smaller and amber.

#include "elements/MeshViewElement.h"
#include "mesh/MeshNav.h"
#include "renderer/IRenderer.h"
#include <cmath>

namespace magerie {

void MeshViewElement::SetMarks(std::vector<float> xyz) {
    xyz.resize(xyz.size() - xyz.size() % 3);
    _poseMarks = std::move(xyz);
    MarkRenderDirty();
}

void MeshViewElement::SetKeptMarks(std::vector<float> xyz) {
    xyz.resize(xyz.size() - xyz.size() % 3);
    _keptMarks = std::move(xyz);
    MarkRenderDirty();
}

void MeshViewElement::DrawMarks(IRenderer& renderer, const Rect& r) {
    if (_bare) return;
    // The body's own first, under the conform's.
    DrawMarkSet(renderer, r, _keptMarks, 3.5f, 2.2f, Color(1.0f, 0.72f, 0.2f, 1));
    DrawMarkSet(renderer, r, _poseMarks, 4.5f, 3.0f, Color(1.0f, 0.27f, 0.32f, 1));
}

// One batch a colour: a dark rim, then the dot, a disc of 10 sides each.
void MeshViewElement::DrawMarkSet(IRenderer& renderer, const Rect& r, const std::vector<float>& marks, float rimRadius, float dotRadius, Color colour) {
    if (marks.empty()) return;
    const mesh::PickView v = View();
    constexpr int kSides = 10;
    std::vector<float> rim, dot;
    std::vector<uint32_t> idx;
    const auto disc = [](std::vector<float>& out, float x, float y, float radius) {
        out.push_back(x);
        out.push_back(y);
        for (int i = 0; i < kSides; ++i) {
            const float a = 6.2831853f * static_cast<float>(i) / kSides;
            out.push_back(x + radius * std::cos(a));
            out.push_back(y + radius * std::sin(a));
        }
    };
    for (size_t i = 0; i + 2 < marks.size(); i += 3) {
        const double p[3] = {marks[i], marks[i + 1], marks[i + 2]};
        double sx, sy, depth;
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, p, sx, sy, depth)) continue;
        disc(rim, static_cast<float>(sx), static_cast<float>(sy), rimRadius);
        disc(dot, static_cast<float>(sx), static_cast<float>(sy), dotRadius);
    }
    const size_t n = rim.size() / ((kSides + 1) * 2);
    if (n == 0) return;
    idx.reserve(n * kSides * 3);
    for (size_t d = 0; d < n; ++d) {
        const uint32_t base = static_cast<uint32_t>(d * (kSides + 1));
        for (int i = 0; i < kSides; ++i) {
            idx.push_back(base);
            idx.push_back(base + 1 + static_cast<uint32_t>(i));
            idx.push_back(base + 1 + static_cast<uint32_t>((i + 1) % kSides));
        }
    }
    const uint32_t verts = static_cast<uint32_t>(rim.size() / 2);
    renderer.DrawTriangles(rim.data(), verts, idx.data(), static_cast<uint32_t>(idx.size()), Color(0, 0, 0, 0.6f), r.x, r.y);
    renderer.DrawTriangles(dot.data(), verts, idx.data(), static_cast<uint32_t>(idx.size()), colour, r.x, r.y);
}

} // namespace magerie
