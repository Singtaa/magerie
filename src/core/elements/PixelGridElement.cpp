#include "elements/PixelGridElement.h"
#include "renderer/RenderProfile.h"
#include "renderer/IRenderer.h"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace magerie {

// Lines per axis, past which a pathological transform draws no more.
static constexpr int kMaxLines = 4096;

void PixelGridElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::PixelGrid);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing

    const Mat3 world = GetWorldTransform();
    const float sx = std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]);
    const float sy = std::sqrt(world.m[3] * world.m[3] + world.m[4] * world.m[4]);
    const float scale = std::max(sx, sy);
    // NaN-safe, and below the minimum zoom nothing shows.
    if (!(scale >= _minScale)) return;

    // The screen's corners in local space, less the rect's offset: the part
    // of the rect on screen, in units from its top-left.
    const Rect& rect = GetLayoutRect();
    const Mat3 inv = world.Inverse();
    const Point c0 = inv.Transform(Point(0.0f, 0.0f));
    const Point c1 = inv.Transform(Point(s_viewportWidth, 0.0f));
    const Point c2 = inv.Transform(Point(s_viewportWidth, s_viewportHeight));
    const Point c3 = inv.Transform(Point(0.0f, s_viewportHeight));
    const float left   = std::max(0.0f, std::min({ c0.x, c1.x, c2.x, c3.x }) - rect.x);
    const float right  = std::min(rect.width, std::max({ c0.x, c1.x, c2.x, c3.x }) - rect.x);
    const float top    = std::max(0.0f, std::min({ c0.y, c1.y, c2.y, c3.y }) - rect.y);
    const float bottom = std::min(rect.height, std::max({ c0.y, c1.y, c2.y, c3.y }) - rect.y);
    if (!(right > left) || !(bottom > top)) return;

    // A line starts at its unit and runs one stroke to the right (or down), so
    // at a whole-pixel pan it fills whole device pixels instead of blurring
    // across two. The rect's far edges get no line: the Frame ends there.
    const float dpr = renderer.GetDevicePixelRatio();
    const float thickness = (std::max(1.0f, _strokeWidthPx) / dpr) / scale;

    _verts.clear(); _alphas.clear(); _indices.clear();
    auto quad = [this](float x0, float y0, float x1, float y1) {
        const uint32_t base = static_cast<uint32_t>(_verts.size() / 2);
        _verts.insert(_verts.end(), { x0, y0, x1, y0, x1, y1, x0, y1 });
        _alphas.insert(_alphas.end(), { 1.0f, 1.0f, 1.0f, 1.0f });
        _indices.insert(_indices.end(), { base, base + 1, base + 2, base, base + 2, base + 3 });
    };
    const int lastX = static_cast<int>(std::ceil(rect.width)) - 1;
    const int lastY = static_cast<int>(std::ceil(rect.height)) - 1;
    const int fromX = static_cast<int>(std::ceil(left)), toX = std::min(lastX, static_cast<int>(std::floor(right)));
    const int fromY = static_cast<int>(std::ceil(top)), toY = std::min(lastY, static_cast<int>(std::floor(bottom)));
    for (int k = fromX, n = 0; k <= toX && n < kMaxLines; ++k, ++n) {
        quad(static_cast<float>(k), top, static_cast<float>(k) + thickness, bottom);
    }
    for (int k = fromY, n = 0; k <= toY && n < kMaxLines; ++k, ++n) {
        quad(left, static_cast<float>(k), right, static_cast<float>(k) + thickness);
    }
    if (_indices.empty()) return;

    renderer.PushOpacity(_opacity);
    renderer.PushTransform(_transform, rect);
    renderer.DrawTrianglesWithAlpha(
        _verts.data(), _alphas.data(), _verts.size() / 2,
        _indices.data(), _indices.size(),
        _color, rect.x, rect.y);
    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
