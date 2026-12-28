#include "elements/GridElement.h"
#include "renderer/RenderProfile.h"
#include "renderer/IRenderer.h"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace magerie {

// Each LOD step coarsens the grid 5x when the previous step would draw lines
// closer than _minScreenSpacing on screen. Fixed at 5 (not user-tunable
// alongside majorEvery) to avoid degenerate cascades when majorEvery is small.
static constexpr float kLODStep   = 5.0f;
// Hard cap on lines per axis. Guards against misconfigured baseSpacing (e.g. 1)
// or pathological transforms blowing the vertex buffer.
static constexpr int   kMaxLines  = 1000;
// Visible-region margin so a pan beyond the immediate viewport still has lines
// drawn, even on a frame where we haven't been re-rendered. 2x of the visible
// world span on each side matches the original BoardGrid.
static constexpr float kMargin    = 2.0f;

void GridElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Grid);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    if (_baseSpacing <= 0.0f || _majorEvery < 1) return;

    Mat3 world = GetWorldTransform();
    float sx = std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]);
    float sy = std::sqrt(world.m[3] * world.m[3] + world.m[4] * world.m[4]);
    float scale = std::max(sx, sy);
    // NaN-safe: `!(x > 0)` catches both NaN and ≤0 in one check.
    if (!(scale > 0.0f)) return;

    // Inverse-transform the screen viewport corners into our local coordinate
    // space. That AABB is the visible region we need to fill with grid lines.
    Mat3 inv = world.Inverse();
    Point c0 = inv.Transform(Point(0.0f, 0.0f));
    Point c1 = inv.Transform(Point(s_viewportWidth, 0.0f));
    Point c2 = inv.Transform(Point(s_viewportWidth, s_viewportHeight));
    Point c3 = inv.Transform(Point(0.0f, s_viewportHeight));
    float left   = std::min(std::min(c0.x, c1.x), std::min(c2.x, c3.x));
    float right  = std::max(std::max(c0.x, c1.x), std::max(c2.x, c3.x));
    float top    = std::min(std::min(c0.y, c1.y), std::min(c2.y, c3.y));
    float bottom = std::max(std::max(c0.y, c1.y), std::max(c2.y, c3.y));

    // Subtract the element's layout-rect offset — our vertex buffer is built
    // in element-local coords (DrawTrianglesWithAlpha applies rect.x/rect.y as
    // offsetX/offsetY), so we want bounds relative to layoutRect.x/y.
    const Rect& rect = GetLayoutRect();
    left   -= rect.x; right  -= rect.x;
    top    -= rect.y; bottom -= rect.y;

    float viewW = right - left;
    float viewH = bottom - top;
    left   -= viewW * kMargin;
    right  += viewW * kMargin;
    top    -= viewH * kMargin;
    bottom += viewH * kMargin;

    // Adaptive spacing. Coarsen until lines are at least _minScreenSpacing
    // apart on screen, then fade-in the minor lines as they expand past the
    // threshold (same model as the previous JS BoardGrid, but evaluated every
    // frame from the live world transform).
    float spacing = _baseSpacing;
    while (spacing * scale < _minScreenSpacing) {
        spacing *= kLODStep;
        if (spacing > 1e9f) break;  // pathological guard
    }
    float screenSpacing = spacing * scale;
    float minorAlphaMul = std::clamp((screenSpacing - _minScreenSpacing) / _minScreenSpacing, 0.0f, 1.0f);

    // Line half-thickness in element-local units. After the parent's
    // sharedTransform scale-up the on-screen thickness is strokeWidthPx
    // device pixels (independent of zoom). Floor at 1 device pixel because
    // sub-pixel strokes alias into nothing.
    float dpr = renderer.GetDevicePixelRatio();
    float strokeDevicePx = std::max(1.0f, _strokeWidthPx);
    float halfThickness = (strokeDevicePx / dpr) / scale * 0.5f;

    // Reuse capacity from prior frames; clear() preserves the buffer.
    _minorVerts.clear();   _minorAlphas.clear();   _minorIndices.clear();
    _majorVerts.clear();   _majorAlphas.clear();   _majorIndices.clear();

    auto emitQuad = [](std::vector<float>& v, std::vector<float>& a, std::vector<uint32_t>& idx,
                       float x0, float y0, float x1, float y1) {
        uint32_t base = static_cast<uint32_t>(v.size() / 2);
        v.push_back(x0); v.push_back(y0); a.push_back(1.0f);
        v.push_back(x1); v.push_back(y0); a.push_back(1.0f);
        v.push_back(x1); v.push_back(y1); a.push_back(1.0f);
        v.push_back(x0); v.push_back(y1); a.push_back(1.0f);
        idx.push_back(base);     idx.push_back(base + 1); idx.push_back(base + 2);
        idx.push_back(base);     idx.push_back(base + 2); idx.push_back(base + 3);
    };

    // Integer-index iteration — float `idx*spacing` is exact at any reasonable
    // pan distance, and `idx % _majorEvery` is the precise "is major line"
    // test (no float-modulo tolerance fudge). The earlier float-modulo /
    // additive-accumulator approach drifted past ~16M world units (float32
    // mantissa limit) and could misclassify major lines as minor on extreme
    // pans.
    int firstIdxX = static_cast<int>(std::floor(left  / spacing));
    int lastIdxX  = static_cast<int>(std::floor(right / spacing));
    int countX    = 0;
    for (int idx = firstIdxX; idx <= lastIdxX && countX < kMaxLines; ++idx, ++countX) {
        float wx = idx * spacing;
        bool isMajor = (idx % _majorEvery) == 0;
        if (isMajor) {
            emitQuad(_majorVerts, _majorAlphas, _majorIndices,
                     wx - halfThickness, top, wx + halfThickness, bottom);
        } else if (minorAlphaMul > 0.0f) {
            emitQuad(_minorVerts, _minorAlphas, _minorIndices,
                     wx - halfThickness, top, wx + halfThickness, bottom);
        }
    }

    int firstIdxY = static_cast<int>(std::floor(top    / spacing));
    int lastIdxY  = static_cast<int>(std::floor(bottom / spacing));
    int countY    = 0;
    for (int idx = firstIdxY; idx <= lastIdxY && countY < kMaxLines; ++idx, ++countY) {
        float wy = idx * spacing;
        bool isMajor = (idx % _majorEvery) == 0;
        if (isMajor) {
            emitQuad(_majorVerts, _majorAlphas, _majorIndices,
                     left, wy - halfThickness, right, wy + halfThickness);
        } else if (minorAlphaMul > 0.0f) {
            emitQuad(_minorVerts, _minorAlphas, _minorIndices,
                     left, wy - halfThickness, right, wy + halfThickness);
        }
    }

    renderer.PushOpacity(_opacity);
    renderer.PushTransform(_transform, rect);

    if (!_minorIndices.empty()) {
        Color c = _minorColor;
        c.a *= minorAlphaMul;
        renderer.DrawTrianglesWithAlpha(
            _minorVerts.data(), _minorAlphas.data(), _minorVerts.size() / 2,
            _minorIndices.data(), _minorIndices.size(),
            c, rect.x, rect.y);
    }
    if (!_majorIndices.empty()) {
        renderer.DrawTrianglesWithAlpha(
            _majorVerts.data(), _majorAlphas.data(), _majorVerts.size() / 2,
            _majorIndices.data(), _majorIndices.size(),
            _majorColor, rect.x, rect.y);
    }

    renderer.PopTransform();
    renderer.PopOpacity();

    // Upgrade path: a fragment-shader analytic-AA infinite-grid (à la Blender
    // viewport) would give sub-pixel line darkening and free continuous LOD,
    // but requires a custom D2D effect on Windows (or a compute-kernel +
    // intermediate texture per the #162 plan). The geometry approach above
    // is byte-for-byte identical across Metal and D2D and ships zero
    // platform-specific code, so it's the right answer until art quality
    // demands the upgrade.
}

} // namespace magerie
