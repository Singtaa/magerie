#pragma once

#include "elements/Element.h"
#include "path/PathData.h"
#include "path/PathTypes.h"
#include "path/PathTessellator.h"

namespace magerie {

class PathElement : public Element {
public:
    PathElement();
    ~PathElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Path; }

    // Path data - can set via PathData object or SVG string
    void SetPath(const PathData& path);
    void SetPath(const std::string& svgPath);
    const PathData& GetPath() const { return _pathData; }

    // Stroke styling
    void SetStroke(const Color& color);
    void SetStrokeWidth(float width);
    void SetStrokeCap(StrokeCap cap);
    void SetStrokeJoin(StrokeJoin join);
    void SetStrokeMiterLimit(float limit);
    void SetStrokeDash(const std::vector<float>& pattern, float offset = 0.0f);
    void ClearStrokeDash();
    // The stroke width in screen px at any zoom, from the world transform at
    // draw: a world-space hairline (a Frame member's hover outline).
    void SetStrokeScreenSpace(bool on);
    bool GetStrokeScreenSpace() const { return _strokeScreenSpace; }

    const Color& GetStrokeColor() const { return _style.stroke.color; }
    float GetStrokeWidth() const { return _style.stroke.width; }
    StrokeCap GetStrokeCap() const { return _style.stroke.cap; }
    StrokeJoin GetStrokeJoin() const { return _style.stroke.join; }
    float GetStrokeMiterLimit() const { return _style.stroke.miterLimit; }
    const std::vector<float>& GetStrokeDash() const { return _style.stroke.dashPattern; }
    float GetStrokeDashOffset() const { return _style.stroke.dashOffset; }

    // Fill styling
    void SetFill(const Color& color);
    void SetFillRule(FillRule rule);

    const Color& GetFillColor() const { return _style.fill.color; }
    FillRule GetFillRule() const { return _style.fill.rule; }

    // Hit slop for thin strokes. It hides Element's on purpose: Element's
    // grows the LAYOUT rect, which is the element's own hit and cull box,
    // while a path's grows its geometry (ContainsPoint, GetContentAABB). A 0x0
    // path keeps an empty own box, so it is never culled by a slop-sized
    // square at its origin while its curve is on screen: BoxElement culls it
    // by its geometry (GetContentAABB, #1116). The geometry is in the
    // ancestors' subtree AABB, so a change marks the rects stale (#812).
    void SetHitSlop(float slop) { if (_hitSlop != slop) { _hitSlop = slop; MarkLayoutRectsStale(); } }
    float GetHitSlop() const { return _hitSlop; }

    // Get full style
    const PathStyle& GetStyle() const { return _style; }

    // Override: Check if point is inside path stroke or fill
    bool ContainsPoint(float x, float y) const override;

    // Override: Render the path
    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

    // Get bounding box of the path
    Rect GetPathBounds() const;
    // The geometry, grown as ContainsPoint grows it (hit slop, half the
    // stroke), in absolute layout coordinates: a press on a 0x0 path's
    // shape reaches it through every ancestor's prune (#1001, #1002).
    Rect GetContentAABB() const override;

private:
    void InvalidateTessellation();
    void EnsureTessellated(float devicePixelRatio) const;
    // The style as drawn: under strokeScreenSpace the stroke width is divided
    // by the world scale (the mean of the two axes, as BoxElement's border).
    PathStyle LocalStyle() const;

    PathData _pathData;
    PathStyle _style;
    float _hitSlop = 0.0f;
    bool _strokeScreenSpace = false;

    // Tessellation cache
    mutable bool _tessellationValid = false;
    mutable TessellatedPath _tessellated;
    mutable float _cachedDisplayScale = 0.0f;
    mutable float _cachedStrokeWidth = 0.0f;
    // Split position/alpha arrays cached alongside the tessellation so Render
    // can hand them directly to DrawTrianglesWithAlpha without re-splitting
    // the PathVertex struct-of-arrays every frame (re-splitting costs 100
    // connections ~200 vector allocations a frame).
    mutable std::vector<float> _fillPositions;
    mutable std::vector<float> _fillAlphas;
    mutable std::vector<float> _strokePositions;
    mutable std::vector<float> _strokeAlphas;

    // Shared tessellator (stateless, can be shared)
    static PathTessellator s_tessellator;
};

} // namespace magerie
