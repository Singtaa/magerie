#pragma once

#include "elements/Element.h"
#include "Types.h"
#include <cstdint>
#include <string>

namespace magerie {

// A board ruler: ticks at 1-2-5 steps and their labels along one edge of the
// board, in screen space. It reads the board viewport's SharedValues
// (translate x/y and scale) in Render() each frame, so a pan or a pinch moves
// the ticks with no React render, as GridElement does for the grid.
//
// A label is the world position less the origin: the ruled Frame's top-left
// on this axis, or 0 for board units. A band marks the selection's extent.
class RulerElement : public Element {
public:
    RulerElement() = default;
    ~RulerElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Ruler; }

    // false: along the top, ticks across x; true: down the left, across y.
    void SetVertical(bool v) { SetPainted(_vertical, v); }
    // The board viewport: screen = world * scale + translate, in the board
    // container's logical px. -1 leaves a value at 0 (scale at 1).
    void SetViewportIds(int64_t translateXId, int64_t translateYId, int64_t scaleId) {
        SetPainted(_translateXId, translateXId);
        SetPainted(_translateYId, translateYId);
        SetPainted(_scaleId, scaleId);
    }
    // This element's top-left in the board container, in logical px.
    void SetBoardOffset(float x, float y) { SetPainted(_boardOffsetX, x); SetPainted(_boardOffsetY, y); }
    void SetOrigin(float v) { SetPainted(_origin, v); }
    // World units on this axis; from > to shows no band.
    void SetHighlight(float from, float to) { SetPainted(_highlightFrom, from); SetPainted(_highlightTo, to); }
    void SetTickColor(const Color& c) { SetPainted(_tickColor, c); }
    void SetLabelColor(const Color& c) { SetPainted(_labelColor, c); }
    void SetHighlightColor(const Color& c) { SetPainted(_highlightColor, c); }
    void SetFontSize(float v) { SetPainted(_fontSize, v > 0.0f ? v : 9.0f); }
    void SetFontFamily(const std::string& v) { SetPainted(_fontFamily, v); }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

    // World units between labelled ticks: 1, 2 or 5 times a power of ten, the
    // smallest that puts them at least `minPx` apart at `scale`.
    static double MajorStep(double scale, double minPx);

private:
    bool    _vertical      = false;
    int64_t _translateXId  = -1;
    int64_t _translateYId  = -1;
    int64_t _scaleId       = -1;
    float   _boardOffsetX  = 0.0f;
    float   _boardOffsetY  = 0.0f;
    float   _origin        = 0.0f;
    float   _highlightFrom = 1.0f;
    float   _highlightTo   = 0.0f;
    Color   _tickColor      = Color(1.0f, 1.0f, 1.0f, 0.35f);
    Color   _labelColor     = Color(1.0f, 1.0f, 1.0f, 0.6f);
    Color   _highlightColor = Color(0.2f, 0.5f, 1.0f, 0.25f);
    float   _fontSize      = 9.0f;
    std::string _fontFamily;
};

} // namespace magerie
