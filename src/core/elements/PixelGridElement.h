#pragma once

#include "elements/Element.h"
#include "Types.h"
#include <cstdint>
#include <vector>

namespace magerie {

// A hairline at each whole unit across this element's own rect, shown from a
// minimum zoom: the pixel grid over a Frame. Like GridElement it reads its
// accumulated world transform in Render() each frame, so a pan or a pinch
// needs no React render. Unlike it, the lines stop at the element's rect, and
// only the part of the rect on screen is filled, so a dense grid stays cheap.
class PixelGridElement : public Element {
public:
    PixelGridElement() = default;
    ~PixelGridElement() override = default;
    ElementKind GetKind() const override { return ElementKind::PixelGrid; }

    void SetColor(const Color& c) { SetPainted(_color, c); }
    // On-screen px per unit at and above which the grid shows (4: 400%).
    void SetMinScale(float v) { SetPainted(_minScale, v > 0.0f ? v : 4.0f); }
    // Device pixels at any zoom. Default 1: a hairline.
    void SetStrokeWidthPx(float v) { SetPainted(_strokeWidthPx, v); }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

private:
    Color _color         = Color(0.5f, 0.5f, 0.5f, 0.25f);
    float _minScale      = 4.0f;
    float _strokeWidthPx = 1.0f;

    // Reused across frames, as GridElement's.
    mutable std::vector<float>    _verts;
    mutable std::vector<float>    _alphas;
    mutable std::vector<uint32_t> _indices;
};

} // namespace magerie
