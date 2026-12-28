#pragma once

#include "elements/Element.h"
#include "Types.h"
#include <cstdint>
#include <vector>

namespace magerie {

// Infinite-grid background element for node graphs / canvas tools. The element
// reads its accumulated world transform (which includes any parent
// SharedTransform scale) inside Render() each frame, so the on-screen line
// thickness, LOD, and minor-line opacity all stay correct during pinch zoom
// without a React re-render.
//
// Conceptually similar to a fragment-shader "infinite grid" (Blender, Houdini)
// but implemented as a CPU vertex rebuild + DrawTrianglesWithAlpha to avoid
// the D2D-vs-Metal shader divergence on Windows (#162). The vertex count is
// trivial in practice (typically <500 quads at default density on a 1080p
// viewport) so per-frame rebuild costs are negligible compared to the path
// tessellator's cubic-curve work. See #238.
class GridElement : public Element {
public:
    GridElement() = default;
    ~GridElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Grid; }

    void SetBaseSpacing(float v) { SetPainted(_baseSpacing, v); }
    void SetMajorEvery(int v)    { SetPainted(_majorEvery, v < 1 ? 1 : v); }
    void SetMinorColor(const Color& c) { SetPainted(_minorColor, c); }
    void SetMajorColor(const Color& c) { SetPainted(_majorColor, c); }
    void SetStrokeWidthPx(float v) { SetPainted(_strokeWidthPx, v); }
    void SetMinScreenSpacing(float v) { SetPainted(_minScreenSpacing, v); }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

private:
    float _baseSpacing      = 20.0f;
    int   _majorEvery       = 5;
    Color _minorColor       = Color(1.0f, 1.0f, 1.0f, 0.07f);
    Color _majorColor       = Color(1.0f, 1.0f, 1.0f, 0.13f);
    float _strokeWidthPx    = 1.5f;   // Device pixels
    float _minScreenSpacing = 8.0f;   // Logical pixels

    // Scratch vertex buffers, hoisted out of Render() so capacity is reused
    // across frames. Render() drives every pan/zoom tick on graphs that may
    // have hundreds of nodes — same allocator-churn concern PathElement called
    // out at PathElement.cpp:170-179. clear() preserves capacity; reserve()
    // hits once we know the upper bound per frame.
    mutable std::vector<float>    _minorVerts;
    mutable std::vector<float>    _minorAlphas;
    mutable std::vector<uint32_t> _minorIndices;
    mutable std::vector<float>    _majorVerts;
    mutable std::vector<float>    _majorAlphas;
    mutable std::vector<uint32_t> _majorIndices;
};

} // namespace magerie
