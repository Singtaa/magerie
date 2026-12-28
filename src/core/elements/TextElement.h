#pragma once

#include "elements/Element.h"
#include "renderer/ITextEngine.h"  // TextAlign, TextStyle
#include <string>
#include <vector>

namespace magerie {

class ITextEngine;

// Where the bg rect's vertical edges land for a Text segment's
// backgroundColor. Default Extent paints around the layout box (matches the
// pre-2026-05 behavior of "fill the line slot"). CapAlphabetic paints from
// cap line to baseline so the bg reads as visually centred on the letter
// mass instead of leaving an empty descent zone below the baseline. Mirrors
// CSS text-box-edge.
enum class BackgroundEdge {
    Extent,
    CapAlphabetic,
};

struct TextSegment {
    std::string text;
    Color color = Color::White();
    // Per-segment font overrides (negative/zero = use parent style)
    FontWeight fontWeight = FontWeight::Regular;
    bool hasFontWeight = false;
    float fontSize = 0.0f;
    bool hasFontSize = false;
    FontStyle fontStyle = FontStyle::Normal;
    bool hasFontStyle = false;
    // Per-segment underline / line-through (TextStyle::textDecoration's
    // bitmask: 1 underline, 2 line-through), drawn in the segment's colour;
    // without it the segment takes the style's.
    uint8_t textDecoration = 0;
    bool hasTextDecoration = false;
    // Per-segment background fill, painted as a rect behind the glyphs.
    // Used for inline highlights (hover pills, search matches, mention chips,
    // syntax-error squiggles). When the segment wraps across multiple lines
    // the background is emitted as one rect per line, line-aligned.
    //
    // bgRadius: corner radius in points; 0 = flat rect.
    // bgPaddingX/Y: horizontal/vertical inflation of the bg rect around the
    // edge model. Treats the bg rect as a "core" and extends outward.
    // Vertical padding can overlap adjacent lines if line-height is tight —
    // typically only horizontal padding is set (a few points for pill feel).
    // bgEdge: which vertical edges anchor the rect — Extent (default, layout
    // box) or CapAlphabetic (cap line to baseline, optical mass).
    Color backgroundColor = Color::Transparent();
    bool hasBackgroundColor = false;
    float bgRadius = 0.0f;
    float bgPaddingX = 0.0f;
    float bgPaddingY = 0.0f;
    BackgroundEdge bgEdge = BackgroundEdge::Extent;
};

enum class TextOverflow {
    Clip,
    Ellipsis
};

class TextElement : public Element {
    std::string _text;
    std::string _fontFamily = "SF Pro";
    float _fontSize = 0.0f;  // 0 = use system default
    FontWeight _fontWeight = FontWeight::Regular;
    FontStyle _fontStyle = FontStyle::Normal;
    Color _textColor = Color::White();
    int _numberOfLines = 0;  // 0 = unlimited
    TextOverflow _textOverflow = TextOverflow::Clip;
    float _letterSpacing = 0.0f;
    float _lineHeight = 0.0f;
    uint8_t _textDecoration = 0;
    bool _textBoxTrim = true;
    TextAlign _textAlign = TextAlign::Left;

    // Text shadow
    bool _textShadowEnabled = false;
    float _textShadowOffsetX = 0.0f;
    float _textShadowOffsetY = 0.0f;
    float _textShadowBlurRadius = 0.0f;
    Color _textShadowColor = Color(0.0f, 0.0f, 0.0f, 1.0f);

    // Selection state (active only when _selectable = true)
    bool _selectable = false;
    size_t _selectionStart = 0;
    size_t _selectionEnd = 0;
    bool _isDragging = false;
    size_t _dragAnchor = 0;
    double _lastClickTime = 0;
    int _clickCount = 0;
    Color _selectionColor = Color(0.3f, 0.5f, 0.8f, 0.5f);

    // Selection mode + anchor range for double/triple-click drag-extend.
    // Char: drag extends by characters from _dragAnchor.
    // Word/Line: drag snaps outward — selection covers union of anchor range and current word/line.
    enum class SelectionMode { Char, Word, Line };
    SelectionMode _selectionMode = SelectionMode::Char;
    size_t _selectionAnchorStart = 0;
    size_t _selectionAnchorEnd = 0;

    // Styled segments (empty = use _text + _textColor for backward compat)
    std::vector<TextSegment> _segments;

    void SetupMeasureFunc();

    // Internal: get text style for current properties
    struct TextStyle BuildTextStyle() const;

    // Internal: convert point to character index
    size_t PositionFromPoint(float x, float y) const;

public:
    ElementKind GetKind() const override { return ElementKind::Text; }
    void MarkDirty();
    // For Yoga measurement (needs to be public for measure callback).
    // Intentionally static: text engines are identical across windows on same platform.
    static ITextEngine* s_textEngine;
    TextElement();
    ~TextElement() override = default;

    // Set/get the text engine for text measurement
    static void SetTextEngine(ITextEngine* engine) { s_textEngine = engine; }
    static ITextEngine* GetTextEngine() { return s_textEngine; }

    // Text content
    void SetText(const std::string& text);
    const std::string& GetText() const { return _text; }

    // Styled segments: per-range color support
    void SetSegments(const std::vector<TextSegment>& segments);
    const std::vector<TextSegment>& GetSegments() const { return _segments; }

    // Visual bounds of segment[segIdx] in this element's local coordinates
    // (relative to the element's layout origin, accounting for capTrim).
    // Returns one rect per visual line the segment occupies — empty if the
    // index is out of range or text/text-engine are unset.
    std::vector<Rect> GetSegmentRects(size_t segIdx) const;

    // Font properties
    void SetFontFamily(const std::string& family);
    const std::string& GetFontFamily() const { return _fontFamily; }

    void SetFontSize(float size);
    float GetFontSize() const { return _fontSize; }

    void SetFontWeight(FontWeight weight);
    FontWeight GetFontWeight() const { return _fontWeight; }

    void SetFontStyle(FontStyle style);
    FontStyle GetFontStyle() const { return _fontStyle; }

    void SetLetterSpacing(float spacing);
    float GetLetterSpacing() const { return _letterSpacing; }

    void SetLineHeight(float height);
    float GetLineHeight() const { return _lineHeight; }

    void SetTextDecoration(uint8_t decoration);
    uint8_t GetTextDecoration() const { return _textDecoration; }

    void SetTextBoxTrim(bool trim);
    bool GetTextBoxTrim() const { return _textBoxTrim; }

    void SetTextAlign(TextAlign align);
    TextAlign GetTextAlign() const { return _textAlign; }

    // Paint only: the text texture cache is keyed by color, so no relayout.
    void SetTextColor(const Color& color) { SetPainted(_textColor, color); }
    const Color& GetTextColor() const { return _textColor; }

    // Text truncation
    void SetNumberOfLines(int lines);
    int GetNumberOfLines() const { return _numberOfLines; }

    void SetTextOverflow(TextOverflow overflow);
    TextOverflow GetTextOverflow() const { return _textOverflow; }

    // Text shadow
    void SetTextShadow(float offsetX, float offsetY, float blurRadius, const Color& color);
    void ClearTextShadow();
    bool HasTextShadow() const { return _textShadowEnabled; }

    // Text selection
    void SetSelectable(bool selectable) { SetPainted(_selectable, selectable); }
    bool IsSelectable() const { return _selectable; }

    void HandleSelectClick(float x, float y);
    void HandleSelectDragStart(float x, float y);
    void HandleSelectDragMove(float x, float y);
    void HandleSelectDragEnd();

    bool HasSelection() const { return _selectionStart != _selectionEnd; }
    void ClearSelection() {
        SetPainted(_selectionStart, decltype(_selectionStart){0});
        SetPainted(_selectionEnd, decltype(_selectionEnd){0});
    }
    std::string GetSelectedText() const;
    void SelectAll();

    // Keyboard handling for Cmd+C / Cmd+A
    void HandleSelectKeyDown(const std::string& key, uint32_t modifiers);

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;
};

} // namespace magerie
