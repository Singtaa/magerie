#include "elements/PathElement.h"
#include "renderer/RenderProfile.h"
#include "renderer/IRenderer.h"
#include "path/PathHitTest.h"
#include <cmath>

namespace magerie {

// Static tessellator instance
PathTessellator PathElement::s_tessellator;

PathElement::PathElement() {
    // PathElement participates in Yoga layout like other elements
    // The element size is updated when the path data is set
}

void PathElement::SetPath(const PathData& path) {
    _pathData = path;
    InvalidateTessellation();
    // Path elements intentionally maintain 0x0 Yoga layout dimensions.
    // Paths use absolute coordinates that can be anywhere (including negative space),
    // so layout rects cannot represent their actual draw area. Viewport culling in
    // BoxElement::Render() culls a path by its geometry (GetContentAABB, #1116).
    // Hit testing uses PathHitTest on actual path data, not the layout rect.
}

void PathElement::SetPath(const std::string& svgPath) {
    _pathData = PathData::FromString(svgPath);
    InvalidateTessellation();
}

void PathElement::SetStroke(const Color& color) {
    _style.stroke.color = color;
    InvalidateTessellation();
}

void PathElement::SetStrokeWidth(float width) {
    _style.stroke.width = width;
    InvalidateTessellation();
}

void PathElement::SetStrokeCap(StrokeCap cap) {
    _style.stroke.cap = cap;
    InvalidateTessellation();
}

void PathElement::SetStrokeJoin(StrokeJoin join) {
    _style.stroke.join = join;
    InvalidateTessellation();
}

void PathElement::SetStrokeMiterLimit(float limit) {
    _style.stroke.miterLimit = limit;
    InvalidateTessellation();
}

void PathElement::SetStrokeDash(const std::vector<float>& pattern, float offset) {
    _style.stroke.dashPattern = pattern;
    _style.stroke.dashOffset = offset;
    InvalidateTessellation();
}

void PathElement::ClearStrokeDash() {
    _style.stroke.dashPattern.clear();
    _style.stroke.dashOffset = 0.0f;
    InvalidateTessellation();
}

void PathElement::SetStrokeScreenSpace(bool on) {
    if (_strokeScreenSpace == on) return;
    _strokeScreenSpace = on;
    InvalidateTessellation();
}

PathStyle PathElement::LocalStyle() const {
    if (!_strokeScreenSpace) return _style;
    PathStyle s = _style;
    Mat3 world = GetWorldTransform();
    float scale = std::sqrt(std::abs(world.m[0] * world.m[4] - world.m[1] * world.m[3]));
    if (scale > 1e-6f) s.stroke.width = _style.stroke.width / scale;
    return s;
}

void PathElement::SetFill(const Color& color) {
    _style.fill.color = color;
    InvalidateTessellation();
}

void PathElement::SetFillRule(FillRule rule) {
    _style.fill.rule = rule;
    InvalidateTessellation();
}

bool PathElement::ContainsPoint(float x, float y) const {
    // Transform screen-space point to local coordinates using inverse world transform
    Mat3 worldMatrix = GetWorldTransform();
    Point localPt = worldMatrix.Inverse().Transform(Point(x, y));
    float localX = localPt.x - _layoutRect.x;
    float localY = localPt.y - _layoutRect.y;

    // Get path bounds expanded by hit slop and stroke width
    const PathStyle style = LocalStyle();
    Rect pathBounds = _pathData.GetBounds();
    float expansion = _hitSlop;
    if (style.stroke.IsVisible()) {
        expansion += style.stroke.width / 2.0f;
    }

    // Quick bounds check
    Rect expandedBounds(
        pathBounds.x - expansion,
        pathBounds.y - expansion,
        pathBounds.width + expansion * 2,
        pathBounds.height + expansion * 2
    );

    if (!expandedBounds.Contains(localX, localY)) {
        return false;
    }

    // Use PathHitTest for accurate hit testing
    return PathHitTest::HitTest(_pathData, localX, localY, style, _hitSlop);
}

void PathElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Path);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    if (_pathData.IsEmpty()) {
        return;
    }

    // Ensure path is tessellated (cached)
    EnsureTessellated(renderer.GetDevicePixelRatio());

    renderer.PushOpacity(_opacity);

    const Rect& rect = GetLayoutRect();
    renderer.PushTransform(_transform, rect);

    // Get offset from layout rect (path coordinates are relative to element position)
    float offsetX = rect.x;
    float offsetY = rect.y;

    // Draw fill triangles first (behind stroke) — split arrays cached alongside
    // the tessellation, so the per-frame cost is just the native draw call.
    if (_style.fill.IsVisible() && !_fillPositions.empty()) {
        renderer.DrawTrianglesWithAlpha(_fillPositions.data(), _fillAlphas.data(),
                                        _tessellated.fillVertices.size(),
                                        _tessellated.fillIndices.data(),
                                        _tessellated.fillIndices.size(),
                                        _style.fill.color, offsetX, offsetY);
    }

    // Draw stroke triangles on top
    if (_style.stroke.IsVisible() && !_strokePositions.empty()) {
        renderer.DrawTrianglesWithAlpha(_strokePositions.data(), _strokeAlphas.data(),
                                        _tessellated.strokeVertices.size(),
                                        _tessellated.strokeIndices.data(),
                                        _tessellated.strokeIndices.size(),
                                        _style.stroke.color, offsetX, offsetY);
    }

    // Render children (paths typically don't have children, but for consistency)
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }

    renderer.PopTransform();
    renderer.PopOpacity();
}

void PathElement::EnsureTessellated(float devicePixelRatio) const {
    // Display scale = accumulated world transform * device pixel ratio (the
    // full logical->physical scale). The tessellator sizes its AA fringe as a
    // fraction of this; the world transform is logical-only on all platforms
    // (the renderer applies DPR separately at draw), so folding DPR in here
    // keeps the fringe a constant screen-pixel width on 1x and 2x displays.
    Mat3 world = GetWorldTransform();
    float sx = std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]);
    float sy = std::sqrt(world.m[3] * world.m[3] + world.m[4] * world.m[4]);
    float displayScale = std::max(sx, sy) * std::max(devicePixelRatio, 1.0f);

    // Re-tessellate if scale changed significantly (handles parent transform
    // changes), or a screen-space stroke's width in local units did.
    const PathStyle style = LocalStyle();
    if (_tessellationValid && std::abs(displayScale - _cachedDisplayScale) < 0.01f
        && std::abs(style.stroke.width - _cachedStrokeWidth) <= 1e-4f * std::max(1.0f, _cachedStrokeWidth)) {
        return;
    }

    _tessellated = s_tessellator.Tessellate(_pathData, style, displayScale);
    _cachedDisplayScale = displayScale;
    _cachedStrokeWidth = style.stroke.width;
    _tessellationValid = true;

    // Split the tessellated PathVertex SoA into the position/alpha arrays
    // DrawTrianglesWithAlpha wants. Cached here so Render doesn't pay this
    // per-frame — ~200 vector allocs/frame saved on a 100-connection graph.
    _fillPositions.clear();
    _fillAlphas.clear();
    if (!_tessellated.fillVertices.empty()) {
        _fillPositions.reserve(_tessellated.fillVertices.size() * 2);
        _fillAlphas.reserve(_tessellated.fillVertices.size());
        for (const auto& v : _tessellated.fillVertices) {
            _fillPositions.push_back(v.x);
            _fillPositions.push_back(v.y);
            _fillAlphas.push_back(v.alpha);
        }
    }
    _strokePositions.clear();
    _strokeAlphas.clear();
    if (!_tessellated.strokeVertices.empty()) {
        _strokePositions.reserve(_tessellated.strokeVertices.size() * 2);
        _strokeAlphas.reserve(_tessellated.strokeVertices.size());
        for (const auto& v : _tessellated.strokeVertices) {
            _strokePositions.push_back(v.x);
            _strokePositions.push_back(v.y);
            _strokeAlphas.push_back(v.alpha);
        }
    }
}

Rect PathElement::GetPathBounds() const {
    Rect bounds = _pathData.GetBounds();

    // Expand by stroke width if stroked, plus fringe for anti-aliasing
    const PathStyle style = LocalStyle();
    float expansion = 1.0f;  // Minimum expansion for AA fringe
    if (style.stroke.IsVisible()) {
        expansion = style.stroke.width / 2.0f + 1.0f;  // Stroke + fringe
    }

    bounds.x -= expansion;
    bounds.y -= expansion;
    bounds.width += expansion * 2;
    bounds.height += expansion * 2;

    return bounds;
}

Rect PathElement::GetContentAABB() const {
    // No geometry, no box. A straight horizontal or vertical path has bounds
    // with no area but still draws and takes presses, so it is grown below
    // like any other (#812).
    if (_pathData.IsEmpty()) return Rect();
    Rect bounds = _pathData.GetBounds();
    // A screen-space stroke's local width is read at the last rects pass; a
    // zoom alone does not restale the rects, so a pinch can leave it a step
    // behind (a reach of a hairline, never a press target's size).
    const PathStyle style = LocalStyle();
    float expansion = _hitSlop + 1.0f;  // + the AA fringe GetPathBounds keeps
    if (style.stroke.IsVisible()) expansion += style.stroke.width / 2.0f;
    return Rect(_layoutRect.x + bounds.x - expansion, _layoutRect.y + bounds.y - expansion,
                bounds.width + expansion * 2, bounds.height + expansion * 2);
}

// Every setter that changes the path or its paint lands here (#760). The
// geometry is in the ancestors' subtree AABB (GetContentAABB), so the
// rects go stale too.
void PathElement::InvalidateTessellation() {
    _tessellationValid = false;
    MarkRenderDirty();
    MarkLayoutRectsStale();
}

} // namespace magerie
