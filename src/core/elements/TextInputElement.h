#pragma once

#include "elements/Element.h"
#include "elements/TextElement.h" // for TextSegment
#include <string>
#include <functional>
#include <vector>

namespace magerie {

class ITextEngine;

/// Style range for syntax highlighting in TextInputElement.
/// Maps byte ranges of the text to colors/styles. Ranges are sorted and do
/// not overlap; a caller that marks part of a token splits the token.
struct TextStyleRange {
    size_t start = 0;
    size_t end = 0;
    Color color = Color::White();
    FontWeight weight = FontWeight::Regular;
    FontStyle fontStyle = FontStyle::Normal;
    /// A line under the range's glyphs (a code editor's error mark), drawn
    /// the way the IME marked-text underline is.
    bool hasUnderline = false;
    Color underlineColor = Color::White();
};

class TextInputElement : public Element {
    // Text content
    std::string _text;
    std::string _placeholder;

    // Cursor and selection
    size_t _cursorPosition = 0;
    size_t _selectionStart = 0;
    size_t _selectionEnd = 0;
    bool _cursorVisible = true;

    // Cursor blink timing (in milliseconds)
    double _lastBlinkTime = 0;
    static constexpr double BLINK_INTERVAL_MS = 530.0;

    // Horizontal scroll offset for text that exceeds visible width
    float _scrollOffset = 0.0f;

    // Click tracking for double/triple click
    double _lastClickTime = 0;
    int _clickCount = 0;
    static constexpr double DOUBLE_CLICK_THRESHOLD_MS = 500.0;

    // Drag selection state
    bool _isDragging = false;

    // Selection mode + anchor range for double/triple-click drag-extend.
    // Char: drag extends by characters from anchor.start.
    // Word: drag snaps outward to whole-word boundaries; selection covers union of anchor word and word at pointer.
    // Line: same idea for whole-line ranges.
    enum class SelectionMode { Char, Word, Line };
    SelectionMode _selectionMode = SelectionMode::Char;
    size_t _selectionAnchorStart = 0;
    size_t _selectionAnchorEnd = 0;

    // IME composition state (marked text — the pre-commit preview from an
    // input method like Pinyin or Kotoeri). Driven by the platform layer:
    // NSTextInputClient on macOS, WM_IME_* on Windows. The marked text is
    // displayed virtually inserted at _cursorPosition; _text is only mutated
    // when the IME commits via InsertTextAtCursor. Composition cannot survive
    // blur — OnBlur() discards it, and InsertTextAtCursor() clears it
    // defensively so platform code never has to remember to UnmarkText first.
    std::string _markedText;
    size_t _markedSelStart = 0;   // IME caret, byte offset within _markedText
    size_t _markedSelEnd = 0;     // == _markedSelStart for a collapsed IME caret

    // Visual styling
    std::string _fontFamily = "SF Pro";
    float _fontSize = 0.0f;  // 0 = use system default
    FontWeight _fontWeight = FontWeight::Regular;
    FontStyle _fontStyle = FontStyle::Normal;
    float _letterSpacing = 0.0f;
    float _lineHeight = 0.0f;  // 0 = auto (use font metrics)
    Color _textColor = Color::White();
    Color _placeholderColor = Color(0.5f, 0.5f, 0.5f, 1.0f);
    Color _cursorColor = Color::White();
    Color _selectionColor = Color(0.3f, 0.5f, 0.8f, 0.5f);
    Color _backgroundColor = Color(0.15f, 0.15f, 0.15f, 1.0f);
    Color _focusedBorderColor = Color(0.3f, 0.5f, 0.8f, 1.0f);
    float _borderRadius = 4.0f;
    float _borderWidth = 1.0f;
    float _paddingHorizontal = 8.0f;
    float _paddingVertical = 6.0f;

public:
    ElementKind GetKind() const override { return ElementKind::TextInput; }
    /// This is a text-editing element — see Element::IsTextInput.
    bool IsTextInput() const override { return true; }
    bool HasTextSelection() const override { return HasSelection(); }

    /// Horizontal alignment of the displayed text. Currently honored only for
    /// single-line inputs — multiline always renders left-aligned per line.
    /// When the text is wider than the visible content area the implementation
    /// transparently falls back to left-aligned scrolling so the caret can
    /// always be brought into view.
    enum class TextAlign { Left, Center, Right };

private:
    TextAlign _textAlign = TextAlign::Left;

    // Secure text entry (password masking)
    bool _secureTextEntry = false;

    // Multiline support
    bool _multiline = false;
    bool _newlineOnAltEnter = false;
    float _scrollOffsetY = 0.0f;

    // Line numbers
    bool _showLineNumbers = false;
    Color _lineNumberColor = Color(0.4f, 0.4f, 0.45f, 1.0f);
    float _gutterWidth = 0.0f; // computed from line count

    // Syntax highlighting
    std::vector<TextStyleRange> _styleRanges;

    // Renderer mode: when true, JS owns the editing model.
    // When true, DispatchKeyboardEvent skips HandleKeyDown so JS handles
    // all keyboard input. Pointer handlers (HandleClick, HandleDrag*) are
    // unaffected — in renderer mode, JS uses HitTestPosition instead of
    // calling them directly.
    bool _rendererMode = false;

    // State
    bool _focused = false;

    // Callbacks
    std::function<void(const std::string&)> _onChange;
    std::function<void()> _onFocus;
    std::function<void()> _onBlur;

    void SetupMeasureFunc();
    void NotifyChange();

    // Scroll management - ensure cursor is visible
    void EnsureCursorVisible();
    float GetCursorXPosition() const;
    void InstallScrollHandler();

    enum class CaretModifier { None, Word, Line, Unhandled };
    static CaretModifier CaretModifierFor(uint32_t modifiers);
    void HandleCaretKey(const std::string& key, CaretModifier caret, bool shift);

    // Text editing helpers
    void InsertText(const std::string& text);
    void DeleteSelection();
    void DeleteBackward();
    void DeleteForward();
    void DeleteWordBackward();
    void DeleteWordForward();
    void DeleteToLineStart();
    void DeleteToLineEnd();
    void MoveCursorLeft(bool extendSelection);
    void MoveCursorRight(bool extendSelection);
    void MoveCursorWordLeft(bool extendSelection);
    void MoveCursorWordRight(bool extendSelection);
    void MoveCursorToStart(bool extendSelection);
    void MoveCursorToEnd(bool extendSelection);
    void MoveCursorToLineStart(bool extendSelection);
    void MoveCursorToLineEnd(bool extendSelection);
    void SelectAll();
    bool HasSelection() const { return _selectionStart != _selectionEnd; }
    void ClearSelection();

    // UTF-8 helpers
    size_t PrevCharBoundary(size_t pos) const;
    size_t NextCharBoundary(size_t pos) const;
    size_t CharCount() const;

    // Word boundary helpers
    size_t PrevWordBoundary(size_t pos) const;
    size_t NextWordBoundary(size_t pos) const;

    // Click position helper
    size_t PositionFromX(float x) const;

    // Single-line text origin X, in screen-space layout coords (the value
    // that positions text/cursor/selection in the renderer). Resolves
    // _textAlign for fitting text and falls back to the scroll-based
    // left-aligned position when the text overflows the visible content area.
    float ComputeSingleLineTextOriginX(float textWidth, const Rect& rect) const;

    // 2D cursor position (for multiline)
    struct CursorPos2D { float x; float y; float lineHeight; };
    // Uses _cursorPosition; for IME the caret isn't at _cursorPosition (it's
    // inside the virtually-inserted marked text), so Render() reaches for the
    // parameterized overload below instead.
    CursorPos2D GetCursorPosition2D(const std::string& displayText, float maxWidth) const;
    CursorPos2D ComputeCursorPosition2D(const std::string& displayText,
                                        size_t cursorByteInDisplay,
                                        float maxWidth) const;
    void EnsureCursorVisibleMultiline(float visibleHeight);

    // Total laid-out content height for the multiline editor, INCLUDING the
    // virtual empty line the caret occupies when the text ends with '\n'.
    // GetLineInfo emits no entry for that line (CoreText/DirectWrite fold a
    // trailing newline into the preceding CTLine), so every consumer that
    // compares content height against the viewport (wheel scroll clamp,
    // render clamp, ensure-cursor-visible) must go through this helper or
    // they disagree about whether the caret's row exists — the historical
    // cause of the caret vanishing after Enter on the last line. The Yoga
    // measure function reserves the same row via a probe glyph (it needs
    // Measure()'s box geometry, not line-info sums; see MeasureTextInput).
    float ComputeMultilineContentHeight(const std::string& displayText,
                                        const TextStyle& style,
                                        float textWidth) const;

public:
    // Display text (masked for secure entry)
    std::string GetDisplayText() const;

    void MarkDirty();

    // For Yoga measurement.
    // Intentionally static: text engines are identical across windows on same platform.
    static ITextEngine* s_textEngine;

    TextInputElement();
    ~TextInputElement() override = default;

    static void SetTextEngine(ITextEngine* engine) { s_textEngine = engine; }
    static ITextEngine* GetTextEngine() { return s_textEngine; }

    // Text content
    void SetText(const std::string& text);
    /** Like SetText but skips the change notification. Used by the
     *  reconciler when a controlled TextInput's value prop is updated
     *  from React state — the round-trip onChangeText would otherwise
     *  look like a user edit, breaking the React-controlled-component
     *  invariant (onChange should fire only for user-driven mutations).
     *  User input through the native key handler still fires
     *  NotifyChange normally. */
    void SetTextSilent(const std::string& text);
    const std::string& GetText() const { return _text; }

    void SetPlaceholder(const std::string& placeholder);
    const std::string& GetPlaceholder() const { return _placeholder; }

    // Cursor management
    void SetCursorPosition(size_t position);
    size_t GetCursorPosition() const { return _cursorPosition; }

    // Selection
    void SetSelection(size_t start, size_t end);
    size_t GetSelectionStart() const { return _selectionStart; }
    size_t GetSelectionEnd() const { return _selectionEnd; }
    std::string GetSelectedText() const;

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

    // Line height in points. 0 = auto (let CoreText pick from font metrics).
    // Honored by the framesetter paths in CoreTextEngine, so it drives both
    // single-line cursor height and multi-line layout.
    void SetLineHeight(float lineHeight);
    float GetLineHeight() const { return _lineHeight; }

    // Colors
    void SetTextColor(const Color& color) { SetPainted(_textColor, color); }
    const Color& GetTextColor() const { return _textColor; }

    void SetPlaceholderColor(const Color& color) { SetPainted(_placeholderColor, color); }
    const Color& GetPlaceholderColor() const { return _placeholderColor; }

    void SetCursorColor(const Color& color) { SetPainted(_cursorColor, color); }
    const Color& GetCursorColor() const { return _cursorColor; }

    void SetSelectionColor(const Color& color) { SetPainted(_selectionColor, color); }
    const Color& GetSelectionColor() const { return _selectionColor; }

    void SetInputBackgroundColor(const Color& color) { SetPainted(_backgroundColor, color); }
    const Color& GetInputBackgroundColor() const { return _backgroundColor; }

    void SetFocusedBorderColor(const Color& color) { SetPainted(_focusedBorderColor, color); }
    const Color& GetFocusedBorderColor() const { return _focusedBorderColor; }

    // Visual properties
    void SetInputBorderRadius(float radius) { SetPainted(_borderRadius, radius); }
    float GetInputBorderRadius() const { return _borderRadius; }

    void SetInputBorderWidth(float width) { SetPainted(_borderWidth, width); }
    float GetInputBorderWidth() const { return _borderWidth; }

    void SetInputPadding(float horizontal, float vertical) {
        _paddingHorizontal = horizontal;
        _paddingVertical = vertical;
        MarkDirty();
    }
    float GetPaddingH() const { return _paddingHorizontal; }
    float GetPaddingV() const { return _paddingVertical; }

    void SetTextAlign(TextAlign align);
    TextAlign GetTextAlign() const { return _textAlign; }

    // Secure text entry (password masking)
    void SetSecureTextEntry(bool secure);
    bool IsSecureTextEntry() const { return _secureTextEntry; }

    // Multiline
    void SetMultiline(bool multiline);
    bool IsMultiline() const { return _multiline; }
    // Multiline, where Enter means "done" (a spreadsheet cell): only
    // Option+Enter (Alt+Enter on Windows) breaks the line, as in Excel and
    // Sheets; a plain Enter inserts nothing and is left to onKeyDown. No
    // active-line highlight either: it is a cell, not a code editor.
    void SetNewlineOnAltEnter(bool on) { SetPainted(_newlineOnAltEnter, on); }
    bool IsNewlineOnAltEnter() const { return _newlineOnAltEnter; }

    // Line numbers
    void SetShowLineNumbers(bool show);
    bool GetShowLineNumbers() const { return _showLineNumbers; }
    void SetLineNumberColor(const Color& color) { _lineNumberColor = color; MarkDirty(); }

    // Syntax highlighting (style ranges applied over _text)
    void SetStyleRanges(const std::vector<TextStyleRange>& ranges);
    const std::vector<TextStyleRange>& GetStyleRanges() const { return _styleRanges; }

    // Computed gutter width (for external layout coordination)
    float GetGutterWidth() const { return _gutterWidth; }

    // Insert text at cursor position (replaces selection if any), notifies onChange.
    // Clears any active IME marked text first, so committing composed IME text
    // is just InsertTextAtCursor — platform code doesn't need to UnmarkText first.
    void InsertTextAtCursor(const std::string& text);

    // IME composition (pre-commit preview from the input method).
    // `selStart`/`selEnd` are byte offsets within `text` and position the IME
    // caret inside the composing region (for most Latin IMEs both are
    // text.size(); for CJK they can identify the currently-highlighted
    // candidate). Passing an empty string is equivalent to UnmarkText().
    void SetMarkedText(const std::string& text, size_t selStart, size_t selEnd);
    void UnmarkText();
    bool HasMarkedText() const { return !_markedText.empty(); }
    const std::string& GetMarkedText() const { return _markedText; }
    size_t GetMarkedSelStart() const { return _markedSelStart; }
    size_t GetMarkedSelEnd() const { return _markedSelEnd; }
    // Byte offset in _text where marked text is virtually inserted (== cursor).
    size_t GetMarkedAnchor() const { return _cursorPosition; }

    // Renderer mode: JS owns the editing model, native is just a view.
    void SetRendererMode(bool mode) { SetPainted(_rendererMode, mode); }
    bool IsRendererMode() const { return _rendererMode; }

    // Hit-test a screen-relative coordinate to a byte offset (no side effects).
    // Used by JS editor model to resolve pointer clicks to cursor positions.
    size_t HitTestPosition(float x, float y) const;

    // Get cursor position in screen coordinates (for autocomplete popup positioning).
    // Returns {x, y, lineHeight} in the element's screen coordinate space.
    struct CursorScreenRect { float x; float y; float height; };
    CursorScreenRect GetCursorScreenRect() const;

    // Focus state
    bool IsFocused() const { return _focused; }
    void SetFocused(bool focused);

    // Cursor visibility (for blinking)
    void SetCursorVisible(bool visible) { SetPainted(_cursorVisible, visible); }
    bool IsCursorVisible() const { return _cursorVisible; }

    // Update cursor blink state, returns true if state changed (needs repaint)
    /** Advance the caret blink. `nowMs` is the clock to age it on: the app
     *  passes the wall clock normally and the take's own clock while one is
     *  installed (#675), so the element itself reads no machine state. */
    bool UpdateCursorBlink(double nowMs);
    // Milliseconds until UpdateCursorBlink next toggles the caret at clock
    // `nowMs` (0 = due now), or -1 when not focused (App::NextDeadline).
    double NextBlinkInMs(double nowMs) const;

    // Handle keyboard input
    void HandleKeyDown(const std::string& key, const std::string& code, uint32_t modifiers);

    // Handle click to position cursor (with double/triple click support)
    void HandleClick(float x, float y);

    // Handle drag for text selection
    void HandleDragStart(float x, float y);
    void HandleDragMove(float x, float y);
    void HandleDragEnd();

    // Override keyboard event dispatch to process text input
    void DispatchKeyboardEvent(KeyboardEvent& event) override;

    // Focus notifications
    void OnFocus() override;
    void OnBlur() override;

    // Callbacks
    void SetOnChange(std::function<void(const std::string&)> handler) { _onChange = std::move(handler); }
    void SetOnFocus(std::function<void()> handler) { _onFocus = std::move(handler); }
    void SetOnBlur(std::function<void()> handler) { _onBlur = std::move(handler); }

    // Rendering
    void Render(IRenderer& renderer, ITextEngine& textEngine) override;
};

} // namespace magerie
