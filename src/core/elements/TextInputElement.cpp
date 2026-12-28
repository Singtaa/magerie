#include "elements/TextInputElement.h"
#include "renderer/RenderProfile.h"
#include "elements/TextSelectionHelpers.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include "input/KeyboardEvent.h"
#include <yoga/Yoga.h>
#include <chrono>
#include <limits>

namespace magerie {

ITextEngine* TextInputElement::s_textEngine = nullptr;

/**
 * Single source of truth for the "line box" height used by single-line text
 * input rendering. The line box is the vertical extent the SELECTION
 * highlight covers — deliberately taller than the tight glyph bounds so the
 * blue selection reads as a proper line. The caret does NOT use this box:
 * it is intentionally shorter (fontSize * 1.2, centered on the element; see
 * the caret draw in Render) to match native macOS text field appearance.
 *
 * Formula: glyph bounds + 4px top & bottom, floored at fontSize * 1.6 for
 * fonts whose reported metrics are unusually tight. Floor scales with font
 * size so the helper is safe for very small and very large fonts alike.
 *
 * COUPLING: the single-line render path pushes a clip rect whose vertical
 * slack is derived from this same value, so if you change the formula the
 * clip still fits.
 *
 * Element natural height (from the Yoga measure function below) tracks the
 * cap-mass-centered box height (`capHeight + 2 * max(ascent - capHeight,
 * descent)` for natural mode, `lineHeight` when explicit), NOT this line
 * box. That sizing is symmetric around the cap visual centre, so
 * `alignItems: center` in parent flex rows aligns the cap centres of every
 * Text / TextInput at the row midline regardless of font. See
 * `js/tests/text-cap-mass-centering.test.tsx` for the JS-side assertion.
 */
static inline float SingleLineBoxHeight(float glyphHeight, float fontSize) {
    return std::max(glyphHeight + 8.0f, fontSize * 1.6f);
}

/**
 * Row advance for the VIRTUAL empty line after a trailing '\n' (the row the
 * caret occupies before any character lands there). Rows step by the
 * engine's line ADVANCE — lineHeight when explicit, ascent+descent+leading
 * in natural mode — NOT by the previous line's reported height, which
 * excludes the leading (~3.2px at fs13 on Mac; 0 on Windows). Using height
 * parked the virtual caret one leading above where the row's glyphs actually
 * land, so the newly typed line (and its caret) visibly dropped the moment
 * the first character materialized it.
 */
static float VirtualRowStride(ITextEngine* engine, const TextStyle& style, float fallbackHeight) {
    if (style.lineHeight > 0.0f) return style.lineHeight;
    if (!engine) return fallbackHeight;
    FontMetrics fm = engine->GetFontMetrics(style);
    float stride = fm.ascent + fm.descent + fm.leading;
    return stride > 0.0f ? stride : fallbackHeight;
}

// Yoga measure function callback
static YGSize MeasureTextInput(YGNodeConstRef node, float width, YGMeasureMode widthMode,
                               float height, YGMeasureMode heightMode) {
    YGSize size = {0, 0};

    TextInputElement* elem = static_cast<TextInputElement*>(YGNodeGetContext(node));
    if (!elem || !TextInputElement::s_textEngine) {
        return size;
    }

    TextStyle style;
    style.fontFamily = elem->GetFontFamily();
    float fontSize = elem->GetFontSize();
    style.fontSize = (fontSize == 0.0f && TextInputElement::s_textEngine)
        ? TextInputElement::s_textEngine->DefaultFontSizeFor(elem->FollowsOsTextScale())
        : TextInputElement::s_textEngine->ScaleFor(elem->FollowsOsTextScale(), fontSize);
    style.weight = elem->GetFontWeight();
    style.fontStyle = elem->GetFontStyle();
    style.letterSpacing = TextInputElement::s_textEngine->ScaleFor(elem->FollowsOsTextScale(), elem->GetLetterSpacing());
    // Must match the render path's style so Yoga allocates the same vertical
    // footprint the framesetter will actually use. Missing this shows up as
    // content-clipping at the bottom of an intrinsic-sized multi-line input
    // whenever lineHeight is set to anything larger than the font's natural
    // metric — each line renders at lineHeight but Yoga budgeted for the
    // natural ascent+descent.
    style.lineHeight = TextInputElement::s_textEngine->ScaleFor(elem->FollowsOsTextScale(), elem->GetLineHeight());

    std::string displayText = elem->GetDisplayText();
    const std::string& placeholder = elem->GetPlaceholder();

    float hPad = elem->GetPaddingH() * 2;
    float vPad = elem->GetPaddingV() * 2;

    if (elem->IsMultiline() && widthMode != YGMeasureModeUndefined && width > 0) {
        // Multiline: wrap text to available width, measure height
        std::string text = displayText.empty() ? placeholder : displayText;
        // Trailing '\n': the caret occupies an empty visual line the text
        // engines don't count (the newline folds into the preceding line),
        // so an intrinsically-sized input wouldn't grow on Enter and the
        // caret would sit below the box until the next character is typed.
        // Append a probe glyph so Measure() reserves that line using its own
        // box geometry (keeps single/multi-line height rules consistent).
        if (!displayText.empty() && displayText.back() == '\n') {
            text += "x";
        }
        float textWidth = width - hPad - elem->GetGutterWidth();
        if (textWidth < 10.0f) textWidth = 10.0f;
        TextMetrics metrics = TextInputElement::s_textEngine->Measure(text, style, textWidth);

        size.width = width;
        float textHeight = metrics.height > 0 ? metrics.height : style.fontSize * 1.3f;
        size.height = textHeight + vPad;
    } else {
        // Single-line intrinsic width comes from the placeholder (or a
        // fallback minimum), NOT the current text content. Otherwise typing
        // a long message grows the element and overflows its flex row —
        // horizontal scrolling is handled natively via _scrollOffset in the
        // render path, so the layout footprint stays stable while typing.
        float placeholderWidth = 0.0f;
        if (!placeholder.empty()) {
            TextMetrics pm = TextInputElement::s_textEngine->Measure(placeholder, style, 0);
            placeholderWidth = pm.width;
        }

        float minWidth = 100.0f;
        float intrinsicWidth = std::max(placeholderWidth, minWidth) + hPad;

        // Respect Yoga's width constraints so flex:1 can shrink the input
        // below its placeholder width when space is tight.
        if (widthMode == YGMeasureModeExactly) {
            size.width = width;
        } else if (widthMode == YGMeasureModeAtMost) {
            size.width = std::min(intrinsicWidth, width);
        } else {
            size.width = intrinsicWidth;
        }

        // Height uses font metrics via a representative glyph pair so
        // ascenders/descenders are counted consistently regardless of text.
        TextMetrics metrics = TextInputElement::s_textEngine->Measure("Ag", style, 0);
        float textHeight = metrics.height > 0 ? metrics.height : style.fontSize * 1.3f;
        size.height = textHeight + vPad;
    }

    return size;
}

TextInputElement::TextInputElement() {
    SetupMeasureFunc();
    SetFocusable(true);
}

void TextInputElement::SetupMeasureFunc() {
    if (_yogaNode) {
        YGNodeSetContext(_yogaNode, this);
        YGNodeSetMeasureFunc(_yogaNode, MeasureTextInput);
    }
}

void TextInputElement::MarkDirty() {
    if (_yogaNode) {
        YGNodeMarkDirty(_yogaNode);
    }
    // The measure may land on the same rect, so the draw is marked here too:
    // a kept picture above this text redraws (#1116).
    MarkRenderDirty();
}

void TextInputElement::NotifyChange() {
    InvokeHandler(_onChange, [&](const auto& h) { h(_text); });
}

std::string TextInputElement::GetDisplayText() const {
    if (!_secureTextEntry || _text.empty()) return _text;

    // Count UTF-8 characters and generate bullet mask
    size_t count = 0;
    size_t pos = 0;
    while (pos < _text.size()) {
        pos = NextCharBoundary(pos);
        count++;
    }
    // U+2022 BULLET = E2 80 A2 in UTF-8
    std::string masked;
    masked.reserve(count * 3);
    for (size_t i = 0; i < count; i++) {
        masked += "\xE2\x80\xA2";
    }
    return masked;
}

void TextInputElement::SetSecureTextEntry(bool secure) {
    if (_secureTextEntry != secure) {
        _secureTextEntry = secure;
        MarkDirty();
    }
}

void TextInputElement::SetMultiline(bool multiline) {
    if (_multiline != multiline) {
        _multiline = multiline;
        _scrollOffset = 0;
        _scrollOffsetY = 0;

        // Scroll handler is only active when focused (to avoid stealing
        // scroll events from canvas panning when the cursor passes over
        // an unfocused multiline text input).
        if (!multiline || !_focused) {
            SetOnScroll(nullptr);
        } else {
            InstallScrollHandler();
        }

        MarkDirty();
    }
}

void TextInputElement::SetShowLineNumbers(bool show) {
    if (_showLineNumbers != show) {
        _showLineNumbers = show;
        MarkDirty();
    }
}

void TextInputElement::SetStyleRanges(const std::vector<TextStyleRange>& ranges) {
    _styleRanges = ranges;
    MarkDirty();
}

void TextInputElement::InstallScrollHandler() {
    SetOnScroll([this](float /*deltaX*/, float deltaY) -> bool {
        if (!_multiline || !_focused || !s_textEngine) return false;

        const auto& rect = GetLayoutRect();
        float textWidth = rect.width - _paddingHorizontal * 2 - _gutterWidth;
        float visibleHeight = rect.height - _paddingVertical * 2;
        if (visibleHeight <= 0) return false;

        TextStyle scrollStyle;
        scrollStyle.fontFamily = _fontFamily;
        scrollStyle.fontSize = (_fontSize == 0.0f)
            ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale())
            : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
        scrollStyle.weight = _fontWeight;
        scrollStyle.fontStyle = _fontStyle;
        scrollStyle.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
        scrollStyle.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

        std::string displayText = GetDisplayText();
        float totalHeight = ComputeMultilineContentHeight(displayText, scrollStyle, textWidth);

        float maxScroll = std::max(0.0f, totalHeight - visibleHeight);
        _scrollOffsetY = std::clamp(_scrollOffsetY - deltaY, 0.0f, maxScroll);
        return true;
    });
}

void TextInputElement::InsertTextAtCursor(const std::string& text) {
    // Defensively clear any IME marked text — the platform layer should have
    // called UnmarkText already, but handling it here means a raw commit path
    // (e.g. paste, test harness, programmatic insert) can't leave orphaned
    // composition state behind.
    if (!_markedText.empty()) UnmarkText();

    // A control character is no text: it is what the Mac's input method
    // commits for a Control chord it binds to nothing (Ctrl+R). Tab and the
    // line breaks stay.
    std::string printable;
    for (char ch : text) {
        const unsigned char u = static_cast<unsigned char>(ch);
        if ((u < 0x20 && ch != '\t' && ch != '\n' && ch != '\r') || u == 0x7F) continue;
        printable += ch;
    }
    std::string original = _text;
    InsertText(printable);
    if (_text != original) {
        NotifyChange();
    }
    if (_multiline) {
        const auto& rect = GetLayoutRect();
        EnsureCursorVisibleMultiline(rect.height - _paddingVertical * 2);
    } else {
        EnsureCursorVisible();
    }
}

void TextInputElement::SetMarkedText(const std::string& text, size_t selStart, size_t selEnd) {
    if (text.empty()) {
        UnmarkText();
        return;
    }
    _markedText = text;
    _markedSelStart = std::min(selStart, _markedText.size());
    _markedSelEnd = std::min(selEnd, _markedText.size());
    // IME flows assume a collapsed cursor at the composition anchor. Any
    // pre-existing selection is cleared (it was replaced by the first keystroke
    // that started composition, same as committed typing).
    _selectionStart = _selectionEnd = _cursorPosition;
    _cursorVisible = true;
    _lastBlinkTime = 0;
    MarkDirty();
    if (!_multiline) EnsureCursorVisible();
}

void TextInputElement::UnmarkText() {
    if (_markedText.empty() && _markedSelStart == 0 && _markedSelEnd == 0) return;
    _markedText.clear();
    _markedSelStart = _markedSelEnd = 0;
    MarkDirty();
}

// UTF-8 helpers - delegate to shared TextSelection utilities
size_t TextInputElement::PrevCharBoundary(size_t pos) const {
    return TextSelection::PrevCharBoundary(_text, pos);
}

size_t TextInputElement::NextCharBoundary(size_t pos) const {
    return TextSelection::NextCharBoundary(_text, pos);
}

size_t TextInputElement::CharCount() const {
    size_t count = 0;
    size_t pos = 0;
    while (pos < _text.size()) {
        pos = NextCharBoundary(pos);
        count++;
    }
    return count;
}

void TextInputElement::SetText(const std::string& text) {
    if (_text != text) {
        _text = text;
        // Clamp cursor position (onto a character boundary)
        _cursorPosition = TextSelection::SnapToCharBoundary(_text, _cursorPosition);
        _selectionStart = _selectionEnd = _cursorPosition;
        // Reset cursor blink so it's immediately visible after text changes
        _cursorVisible = true;
        _lastBlinkTime = 0;
        MarkDirty();
        // Update horizontal scroll so the cursor is visible on the first
        // frame after the change, not only after the next render pass.
        if (!_multiline) EnsureCursorVisible();
        NotifyChange();
    }
}

void TextInputElement::SetTextSilent(const std::string& text) {
    if (_text != text) {
        _text = text;
        _cursorPosition = TextSelection::SnapToCharBoundary(_text, _cursorPosition);
        _selectionStart = _selectionEnd = _cursorPosition;
        _cursorVisible = true;
        _lastBlinkTime = 0;
        MarkDirty();
        if (!_multiline) EnsureCursorVisible();
        // Deliberately no NotifyChange — see header comment.
    }
}

void TextInputElement::SetPlaceholder(const std::string& placeholder) {
    if (_placeholder == placeholder) return;
    _placeholder = placeholder;
    MarkDirty();
}

void TextInputElement::SetCursorPosition(size_t position) {
    _cursorPosition = TextSelection::SnapToCharBoundary(_text, position);
    ClearSelection();
    // Reset cursor blink so it's immediately visible after cursor moves
    _cursorVisible = true;
    _lastBlinkTime = 0;
    // Keep the horizontal scroll in sync with the cursor so imperative
    // setCursorPosition from JS behaves like the render-time update.
    if (!_multiline) EnsureCursorVisible();
    MarkRenderDirty();
}

void TextInputElement::SetSelection(size_t start, size_t end) {
    _selectionStart = TextSelection::SnapToCharBoundary(_text, start);
    _selectionEnd = TextSelection::SnapToCharBoundary(_text, end);
    _cursorPosition = _selectionEnd;
    _cursorVisible = true;
    _lastBlinkTime = 0;
    // Mirror SetText: programmatically positioning the cursor in a
    // single-line input must scroll the view so the cursor stays visible —
    // otherwise `selection={{start: len, end: len}}` from JS sets the cursor
    // at the end but the view stays anchored to the start of the text, and
    // long values look like they're showing the head when callers asked for
    // the tail.
    if (!_multiline) EnsureCursorVisible();
    MarkRenderDirty();
}

std::string TextInputElement::GetSelectedText() const {
    if (_selectionStart == _selectionEnd) return "";
    size_t start = std::min(_selectionStart, _selectionEnd);
    size_t end = std::max(_selectionStart, _selectionEnd);
    return _text.substr(start, end - start);
}

// The style setters below re-measure only on a real change: the reconciler
// re-applies a whole style object whenever any key in it changed, and an
// unchanged font must not cost a layout pass (#760).
void TextInputElement::SetFontFamily(const std::string& family) {
    if (_fontFamily == family) return;
    _fontFamily = family;
    MarkDirty();
}

void TextInputElement::SetFontSize(float size) {
    if (_fontSize == size) return;
    _fontSize = size;
    MarkDirty();
}

void TextInputElement::SetFontWeight(FontWeight weight) {
    if (_fontWeight == weight) return;
    _fontWeight = weight;
    MarkDirty();
}

void TextInputElement::SetFontStyle(FontStyle style) {
    if (_fontStyle == style) return;
    _fontStyle = style;
    MarkDirty();
}

void TextInputElement::SetLetterSpacing(float spacing) {
    if (_letterSpacing == spacing) return;
    _letterSpacing = spacing;
    MarkDirty();
}

void TextInputElement::SetLineHeight(float lineHeight) {
    if (_lineHeight == lineHeight) return;
    _lineHeight = lineHeight;
    MarkDirty();
}

void TextInputElement::SetFocused(bool focused) {
    SetPainted(_focused, focused);
    SetPainted(_cursorVisible, focused);

    // Keep scroll handler in sync with focus state for multiline inputs
    if (_multiline) {
        if (focused) {
            InstallScrollHandler();
        } else {
            SetOnScroll(nullptr);
        }
    }
}

void TextInputElement::OnFocus() {
    _focused = true;
    _cursorVisible = true;
    MarkRenderDirty();   // the caret and focus ring
    _lastBlinkTime = 0;  // Reset blink timer

    // Enable scroll handler now that we're focused
    if (_multiline) {
        InstallScrollHandler();
    }

    InvokeHandler(_onFocus, [](const auto& h) { h(); });
}

void TextInputElement::OnBlur() {
    _focused = false;
    _cursorVisible = false;
    MarkRenderDirty();

    // An in-flight IME composition can't outlive focus — macOS abandons the
    // marked text when we resign first responder, and persisting the preview
    // would leave a phantom underlined region on the next focus.
    UnmarkText();

    // Disable scroll handler so unfocused text inputs don't steal
    // scroll events from the canvas pan.
    if (_multiline) {
        SetOnScroll(nullptr);
    }

    InvokeHandler(_onBlur, [](const auto& h) { h(); });
}

double TextInputElement::NextBlinkInMs(double nowMs) const {
    if (!_focused) return -1;
    if (_lastBlinkTime == 0) return 0;   // the first update arms the phase
    const double left = BLINK_INTERVAL_MS - (nowMs - _lastBlinkTime);
    return left > 0 ? left : 0;
}

bool TextInputElement::UpdateCursorBlink(double nowMs) {
    if (!_focused) return false;

    // The clock comes from the caller (#675), never a clock read here: a
    // recorded frame costs far more wall time than the shot time it stands
    // for, so a wall-clock caret phase inside a take would depend on how fast
    // the machine drew. App::Update passes the wall clock normally and the
    // take's clock while one is installed.
    if (_lastBlinkTime == 0) {
        _lastBlinkTime = nowMs;
        return false;
    }

    // A caret has a PHASE, not a velocity. Under a take clock the same value
    // can be pushed for several renders of one frame (the #669 settle pump),
    // and `elapsed` is then 0 - which correctly leaves the caret alone. A
    // clock that went BACKWARDS (a new take starting) re-bases rather than
    // waiting out a negative interval.
    double elapsed = nowMs - _lastBlinkTime;
    if (elapsed < 0) {
        _lastBlinkTime = nowMs;
        return false;
    }
    if (elapsed >= BLINK_INTERVAL_MS) {
        _cursorVisible = !_cursorVisible;
        _lastBlinkTime = nowMs;
        return true;  // State changed, need repaint
    }

    return false;  // No change
}

void TextInputElement::InsertText(const std::string& text) {
    DeleteSelection();
    _text.insert(_cursorPosition, text);
    _cursorPosition += text.size();
    _selectionStart = _selectionEnd = _cursorPosition;
    MarkDirty();
}

void TextInputElement::DeleteSelection() {
    if (!HasSelection()) return;

    size_t start = std::min(_selectionStart, _selectionEnd);
    size_t end = std::max(_selectionStart, _selectionEnd);
    _text.erase(start, end - start);
    _cursorPosition = start;
    _selectionStart = _selectionEnd = _cursorPosition;
    MarkDirty();
}

void TextInputElement::DeleteBackward() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }

    if (_cursorPosition > 0) {
        size_t prevPos = PrevCharBoundary(_cursorPosition);
        _text.erase(prevPos, _cursorPosition - prevPos);
        _cursorPosition = prevPos;
        _selectionStart = _selectionEnd = _cursorPosition;
        MarkDirty();
    }
}

void TextInputElement::DeleteForward() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }

    if (_cursorPosition < _text.size()) {
        size_t nextPos = NextCharBoundary(_cursorPosition);
        _text.erase(_cursorPosition, nextPos - _cursorPosition);
        MarkDirty();
    }
}

void TextInputElement::MoveCursorLeft(bool extendSelection) {
    size_t newPos = PrevCharBoundary(_cursorPosition);

    if (extendSelection) {
        _cursorPosition = newPos;
        _selectionEnd = newPos;
    } else {
        if (HasSelection()) {
            // Move to start of selection
            _cursorPosition = std::min(_selectionStart, _selectionEnd);
        } else {
            _cursorPosition = newPos;
        }
        ClearSelection();
    }
}

void TextInputElement::MoveCursorRight(bool extendSelection) {
    size_t newPos = NextCharBoundary(_cursorPosition);

    if (extendSelection) {
        _cursorPosition = newPos;
        _selectionEnd = newPos;
    } else {
        if (HasSelection()) {
            // Move to end of selection
            _cursorPosition = std::max(_selectionStart, _selectionEnd);
        } else {
            _cursorPosition = newPos;
        }
        ClearSelection();
    }
}

void TextInputElement::MoveCursorToStart(bool extendSelection) {
    if (extendSelection) {
        _cursorPosition = 0;
        _selectionEnd = 0;
    } else {
        _cursorPosition = 0;
        ClearSelection();
    }
}

void TextInputElement::MoveCursorToEnd(bool extendSelection) {
    if (extendSelection) {
        _cursorPosition = _text.size();
        _selectionEnd = _text.size();
    } else {
        _cursorPosition = _text.size();
        ClearSelection();
    }
}

void TextInputElement::MoveCursorToLineStart(bool extendSelection) {
    // Find start of current visual line using GetLineInfo
    if (_multiline && s_textEngine) {
        const Rect& layoutRect = GetLayoutRect();
        float textWidth = layoutRect.width - _paddingHorizontal * 2 - _gutterWidth;
        std::string displayText = GetDisplayText();

        TextStyle style;
        style.fontFamily = _fontFamily;
        style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
        style.weight = _fontWeight;
        style.fontStyle = _fontStyle;
        style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
        style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

        auto lines = s_textEngine->GetLineInfo(displayText, style, textWidth);
        size_t newPos = 0;
        for (size_t i = 0; i < lines.size(); i++) {
            if (_cursorPosition >= lines[i].startIndex &&
                (i == lines.size() - 1 || _cursorPosition < lines[i + 1].startIndex)) {
                newPos = lines[i].startIndex;
                break;
            }
        }

        if (extendSelection) {
            _cursorPosition = newPos;
            _selectionEnd = newPos;
        } else {
            _cursorPosition = newPos;
            ClearSelection();
        }
    } else {
        // Single line: go to start
        MoveCursorToStart(extendSelection);
    }
}

void TextInputElement::MoveCursorToLineEnd(bool extendSelection) {
    // Find end of current visual line using GetLineInfo
    if (_multiline && s_textEngine) {
        const Rect& layoutRect = GetLayoutRect();
        float textWidth = layoutRect.width - _paddingHorizontal * 2 - _gutterWidth;
        std::string displayText = GetDisplayText();

        TextStyle style;
        style.fontFamily = _fontFamily;
        style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
        style.weight = _fontWeight;
        style.fontStyle = _fontStyle;
        style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
        style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

        auto lines = s_textEngine->GetLineInfo(displayText, style, textWidth);
        size_t newPos = _text.size();
        for (size_t i = 0; i < lines.size(); i++) {
            if (_cursorPosition >= lines[i].startIndex &&
                (i == lines.size() - 1 || _cursorPosition < lines[i + 1].startIndex)) {
                if (i + 1 < lines.size()) {
                    // End of this line = start of next line - 1 (snap to char boundary for UTF-8)
                    newPos = PrevCharBoundary(lines[i + 1].startIndex);
                } else {
                    newPos = displayText.size();
                }
                break;
            }
        }

        if (extendSelection) {
            _cursorPosition = newPos;
            _selectionEnd = newPos;
        } else {
            _cursorPosition = newPos;
            ClearSelection();
        }
    } else {
        // Single line: go to end
        MoveCursorToEnd(extendSelection);
    }
}

void TextInputElement::SelectAll() {
    MarkRenderDirty();  // the selection is drawn (#1116)
    _selectionStart = 0;
    _selectionEnd = _text.size();
    _cursorPosition = _text.size();
}

void TextInputElement::ClearSelection() {
    SetPainted(_selectionStart, _cursorPosition);
    SetPainted(_selectionEnd, _cursorPosition);
}

size_t TextInputElement::PrevWordBoundary(size_t pos) const {
    return TextSelection::WordLeft(_text, pos);
}

size_t TextInputElement::NextWordBoundary(size_t pos) const {
    return TextSelection::WordRight(_text, pos, TextSelection::PlatformWordStop());
}

void TextInputElement::DeleteWordBackward() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }

    if (_cursorPosition > 0) {
        size_t wordStart = PrevWordBoundary(_cursorPosition);
        _text.erase(wordStart, _cursorPosition - wordStart);
        _cursorPosition = wordStart;
        _selectionStart = _selectionEnd = _cursorPosition;
        MarkDirty();
    }
}

void TextInputElement::DeleteWordForward() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }

    if (_cursorPosition < _text.size()) {
        size_t wordEnd = NextWordBoundary(_cursorPosition);
        _text.erase(_cursorPosition, wordEnd - _cursorPosition);
        MarkDirty();
    }
}

void TextInputElement::DeleteToLineStart() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }

    if (_cursorPosition > 0) {
        if (_multiline) {
            // Find the start of the current line (after the previous \n)
            size_t lineStart = 0;
            for (size_t i = _cursorPosition; i > 0; ) {
                i = PrevCharBoundary(i);
                if (_text[i] == '\n') {
                    lineStart = NextCharBoundary(i);
                    break;
                }
            }
            if (lineStart < _cursorPosition) {
                _text.erase(lineStart, _cursorPosition - lineStart);
                _cursorPosition = lineStart;
                _selectionStart = _selectionEnd = _cursorPosition;
                MarkDirty();
            }
        } else {
            _text.erase(0, _cursorPosition);
            _cursorPosition = 0;
            _selectionStart = _selectionEnd = 0;
            MarkDirty();
        }
    }
}

void TextInputElement::DeleteToLineEnd() {
    if (HasSelection()) {
        DeleteSelection();
        return;
    }
    size_t lineEnd = _cursorPosition;
    if (_multiline) {
        while (lineEnd < _text.size() && _text[lineEnd] != '\n') lineEnd++;
    } else {
        lineEnd = _text.size();
    }
    if (lineEnd > _cursorPosition) {
        _text.erase(_cursorPosition, lineEnd - _cursorPosition);
        MarkDirty();
    }
}

void TextInputElement::MoveCursorWordLeft(bool extendSelection) {
    size_t newPos = PrevWordBoundary(_cursorPosition);

    if (extendSelection) {
        _cursorPosition = newPos;
        _selectionEnd = newPos;
    } else {
        _cursorPosition = newPos;
        ClearSelection();
    }
}

void TextInputElement::MoveCursorWordRight(bool extendSelection) {
    size_t newPos = NextWordBoundary(_cursorPosition);

    if (extendSelection) {
        _cursorPosition = newPos;
        _selectionEnd = newPos;
    } else {
        _cursorPosition = newPos;
        ClearSelection();
    }
}

void TextInputElement::DispatchKeyboardEvent(KeyboardEvent& event) {
    // In renderer mode, skip native key handling — JS owns the editing model.
    // Just dispatch to Element (which fires the JS onKeyDown callback).
    if (_rendererMode) {
        Element::DispatchKeyboardEvent(event);
        return;
    }

    // Normal mode: process the keyboard event natively first, then dispatch
    if (event.type == KeyEventType::Down) {
        // Build modifiers bitmask
        uint32_t modifiers = 0;
        if (event.ShiftKey()) modifiers |= 1;
        if (event.CtrlKey()) modifiers |= 2;
        if (event.AltKey()) modifiers |= 4;
        if (event.MetaKey()) modifiers |= 8;

        // Process the key for text editing
        HandleKeyDown(event.key, event.code, modifiers);
    }

    // Call the parent implementation to invoke any JS callbacks and bubble
    Element::DispatchKeyboardEvent(event);
}

// Same keymap as js/src/utils/caretKeys.ts. macOS: Option = word, Cmd = line.
// Windows: Ctrl = word, Win key = line (only tests deliver it), Alt edits nothing.
TextInputElement::CaretModifier TextInputElement::CaretModifierFor(uint32_t modifiers) {
    const bool alt = (modifiers & Modifier::Alt) != 0;
    const bool meta = (modifiers & Modifier::Meta) != 0;
#if defined(_WIN32)
    if ((modifiers & Modifier::Ctrl) != 0) return CaretModifier::Word;
    if (alt) return CaretModifier::Unhandled;
    return meta ? CaretModifier::Line : CaretModifier::None;
#else
    if (meta) return CaretModifier::Line;
    return alt ? CaretModifier::Word : CaretModifier::None;
#endif
}

void TextInputElement::HandleCaretKey(const std::string& key, CaretModifier caret, bool shift) {
    if (caret == CaretModifier::Unhandled) return;
    const bool word = caret == CaretModifier::Word;
    const bool line = caret == CaretModifier::Line;
    if (key == "Backspace") {
        if (line) DeleteToLineStart();
        else if (word) DeleteWordBackward();
        else DeleteBackward();
    } else if (key == "Delete") {
        if (line) DeleteToLineEnd();
        else if (word) DeleteWordForward();
        else DeleteForward();
    } else if (key == "ArrowLeft") {
        if (line) MoveCursorToLineStart(shift);
        else if (word) MoveCursorWordLeft(shift);
        else MoveCursorLeft(shift);
    } else if (key == "ArrowRight") {
        if (line) MoveCursorToLineEnd(shift);
        else if (word) MoveCursorWordRight(shift);
        else MoveCursorRight(shift);
    }
}

void TextInputElement::HandleKeyDown(const std::string& key, const std::string& code, uint32_t modifiers) {
    // Reset cursor blink on any key press
    _cursorVisible = true;
    _lastBlinkTime = 0;

    // Track original text to detect changes
    std::string originalText = _text;

    bool shift = (modifiers & Modifier::Shift) != 0;
    bool alt = (modifiers & Modifier::Alt) != 0;
    // Platform command modifier: Cmd on macOS, Ctrl on Windows.
    bool cmd = Modifier::IsCommandKey(modifiers);
    // A Control chord types nothing. On Windows it is already cmd; on the Mac
    // its key is the base letter (Ctrl+M names "m"), not text. Nor does a
    // Meta chord: the Mac's Cmd, and on Windows the Windows key, which is the
    // OS's and no Cmd (#1030), so Win+A neither selects all nor types "a".
    const bool chord = (modifiers & Modifier::Ctrl) != 0 || (modifiers & Modifier::Meta) != 0;

    if (key == "Backspace" || key == "Delete" || key == "ArrowLeft" || key == "ArrowRight") {
        HandleCaretKey(key, CaretModifierFor(modifiers), shift);
    } else if (key == "ArrowUp" && _multiline) {
        if (cmd) {
            MoveCursorToStart(shift);
        } else if (s_textEngine) {
            std::string displayText = GetDisplayText();
            const Rect& layoutRect = GetLayoutRect();
            float textWidth = layoutRect.width - _paddingHorizontal * 2 - _gutterWidth;

            TextStyle navStyle;
            navStyle.fontFamily = _fontFamily;
            navStyle.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
            navStyle.weight = _fontWeight;
            navStyle.fontStyle = _fontStyle;
            navStyle.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
            navStyle.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

            auto lines = s_textEngine->GetLineInfo(displayText, navStyle, textWidth);
            if (!lines.empty()) {
                // Find current line
                size_t displayPos = _cursorPosition;
                if (_secureTextEntry) {
                    size_t cc = 0;
                    size_t p = 0;
                    while (p < _cursorPosition && p < _text.size()) { p = NextCharBoundary(p); cc++; }
                    displayPos = cc * 3;
                }

                // Handle empty lines: cursor between consecutive \n characters, or
                // at trailing newline (virtual empty line after text).
                // CoreText may not create separate lines for these, so handle directly.
                bool atTrailingNewline = (displayPos == displayText.size() &&
                                          !displayText.empty() && displayText.back() == '\n');
                bool onEmptyLine = (!atTrailingNewline && displayPos < displayText.size() &&
                                    displayText[displayPos] == '\n' &&
                                    displayPos > 0 && displayText[displayPos - 1] == '\n');

                if (atTrailingNewline || onEmptyLine) {
                    // Move to the START of the previous visual line.
                    // Find which line contains the position before the preceding \n.
                    size_t prevPos = (displayPos > 0) ? displayPos - 1 : 0;
                    size_t newPos = 0; // default to start of text
                    for (size_t i = 0; i < lines.size(); i++) {
                        if (prevPos >= lines[i].startIndex &&
                            (i == lines.size() - 1 || prevPos < lines[i + 1].startIndex)) {
                            newPos = lines[i].startIndex;
                            break;
                        }
                    }
                    if (shift) {
                        _cursorPosition = newPos;
                        _selectionEnd = newPos;
                    } else {
                        _cursorPosition = newPos;
                        ClearSelection();
                    }
                } else {
                size_t currentLine = 0;
                for (size_t i = 0; i < lines.size(); i++) {
                    if (displayPos >= lines[i].startIndex &&
                        (i == lines.size() - 1 || displayPos < lines[i + 1].startIndex)) {
                        currentLine = i;
                        break;
                    }
                }

                if (currentLine > 0) {
                    size_t targetLine = currentLine - 1;

                    // Check if target is an empty line (between \n\n) — HitTest can't
                    // resolve these since CoreText may merge them. Move directly.
                    bool targetIsEmpty = (lines[targetLine].startIndex > 0 &&
                                          lines[targetLine].startIndex < displayText.size() &&
                                          displayText[lines[targetLine].startIndex] == '\n' &&
                                          displayText[lines[targetLine].startIndex - 1] == '\n');
                    // Also check: target line content is just a single \n
                    if (!targetIsEmpty && targetLine + 1 < lines.size()) {
                        size_t tLen = lines[targetLine + 1].startIndex - lines[targetLine].startIndex;
                        if (tLen == 1 && displayText[lines[targetLine].startIndex] == '\n')
                            targetIsEmpty = true;
                    }

                    size_t newPos;
                    if (targetIsEmpty) {
                        newPos = lines[targetLine].startIndex;
                    } else {
                        float cursorX = (displayPos == lines[currentLine].startIndex)
                            ? 0.0f
                            : s_textEngine->GetOffsetForIndex(displayText, navStyle, textWidth, displayPos);

                        float targetY = lines[targetLine].originY + lines[targetLine].height / 2.0f;
                        auto hit = s_textEngine->HitTest(displayText, navStyle, textWidth, cursorX, targetY);
                        newPos = hit.charIndex;
                    }
                    if (_secureTextEntry) {
                        size_t charIdx = newPos / 3;
                        size_t p = 0;
                        for (size_t i = 0; i < charIdx && p < _text.size(); i++) { p = NextCharBoundary(p); }
                        newPos = p;
                    }

                    if (shift) {
                        _cursorPosition = newPos;
                        _selectionEnd = newPos;
                    } else {
                        _cursorPosition = newPos;
                        ClearSelection();
                    }
                }
                } // end else (not on empty/trailing line)
            }
        }
    } else if (key == "ArrowDown" && _multiline) {
        if (cmd) {
            MoveCursorToEnd(shift);
        } else if (s_textEngine) {
            std::string displayText = GetDisplayText();
            const Rect& layoutRect = GetLayoutRect();
            float textWidth = layoutRect.width - _paddingHorizontal * 2 - _gutterWidth;

            TextStyle navStyle;
            navStyle.fontFamily = _fontFamily;
            navStyle.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
            navStyle.weight = _fontWeight;
            navStyle.fontStyle = _fontStyle;
            navStyle.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
            navStyle.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

            auto lines = s_textEngine->GetLineInfo(displayText, navStyle, textWidth);
            if (!lines.empty()) {
                size_t displayPos = _cursorPosition;
                if (_secureTextEntry) {
                    size_t cc = 0;
                    size_t p = 0;
                    while (p < _cursorPosition && p < _text.size()) { p = NextCharBoundary(p); cc++; }
                    displayPos = cc * 3;
                }

                // Handle empty line (between consecutive \n): move to next line
                bool onEmptyLine = (displayPos < displayText.size() &&
                                    displayText[displayPos] == '\n' &&
                                    displayPos > 0 && displayText[displayPos - 1] == '\n');
                if (onEmptyLine) {
                    size_t newPos = displayPos + 1;
                    if (newPos > displayText.size()) newPos = displayText.size();
                    if (shift) {
                        _cursorPosition = newPos;
                        _selectionEnd = newPos;
                    } else {
                        _cursorPosition = newPos;
                        ClearSelection();
                    }
                } else {

                size_t currentLine = 0;
                for (size_t i = 0; i < lines.size(); i++) {
                    if (displayPos >= lines[i].startIndex &&
                        (i == lines.size() - 1 || displayPos < lines[i + 1].startIndex)) {
                        currentLine = i;
                        break;
                    }
                }

                bool canGoDown = currentLine < lines.size() - 1;
                bool hasTrailingNewline = (!displayText.empty() && displayText.back() == '\n');
                if (!canGoDown && currentLine == lines.size() - 1 && hasTrailingNewline &&
                    displayPos < displayText.size()) {
                    size_t newPos = displayText.size();
                    if (shift) {
                        _cursorPosition = newPos;
                        _selectionEnd = newPos;
                    } else {
                        _cursorPosition = newPos;
                        ClearSelection();
                    }
                } else if (canGoDown) {
                    // Fix: when cursor is at the start of a line, use X=0
                    float cursorX = (displayPos == lines[currentLine].startIndex)
                        ? 0.0f
                        : s_textEngine->GetOffsetForIndex(displayText, navStyle, textWidth, displayPos);
                    float targetY = lines[currentLine + 1].originY + lines[currentLine + 1].height / 2.0f;
                    auto hit = s_textEngine->HitTest(displayText, navStyle, textWidth, cursorX, targetY);

                    size_t newPos = hit.charIndex;
                    if (_secureTextEntry) {
                        size_t charIdx = newPos / 3;
                        size_t p = 0;
                        for (size_t i = 0; i < charIdx && p < _text.size(); i++) { p = NextCharBoundary(p); }
                        newPos = p;
                    }

                    if (shift) {
                        _cursorPosition = newPos;
                        _selectionEnd = newPos;
                    } else {
                        _cursorPosition = newPos;
                        ClearSelection();
                    }
                }
                } // end else (not on empty line)
            }
        }
    } else if (key == "Home") {
        if (cmd) MoveCursorToStart(shift);
        else MoveCursorToLineStart(shift);
    } else if (key == "End") {
        if (cmd) MoveCursorToEnd(shift);
        else MoveCursorToLineEnd(shift);
    } else if (key == "a" && cmd) {
        SelectAll();
    } else if (key == "Enter") {
        if (_multiline && (!_newlineOnAltEnter || alt)) {
            InsertText("\n");
        }
        // Single-line: don't insert (control key)
    } else if (key == "Escape" || key == "Tab") {
        // Don't insert these as text - they're control keys
        // Could dispatch events for these in the future
    } else if (key.size() == 1 && !cmd && !alt && !chord) {
        // Regular character input (only if no cmd/alt/ctrl/meta modifier)
        InsertText(key);
    } else if (key.size() > 1 && !cmd && !alt && !chord) {
        // Check if it's a special key name we should ignore
        if (key.substr(0, 5) == "Arrow" || key.substr(0, 1) == "F" ||
            key == "Shift" || key == "Control" || key == "Alt" || key == "Meta" ||
            key == "CapsLock" || key == "NumLock" || key == "ScrollLock" ||
            key == "Insert" || key == "PrintScreen" || key == "Pause" ||
            key == "PageUp" || key == "PageDown" ||
            key == "Unidentified") {   // W3C value for a key with no name (#709)
            // Ignore these special keys
        } else {
            // Multi-byte UTF-8 character
            InsertText(key);
        }
    }

    // Notify if text changed
    if (_text != originalText) {
        NotifyChange();
    }

    // Scroll to keep cursor visible after any cursor movement
    if (_multiline) {
        const auto& r = GetLayoutRect();
        EnsureCursorVisibleMultiline(r.height - _paddingVertical * 2);
    }
}

// Helper to find cursor position from element-relative X coordinate
size_t TextInputElement::PositionFromX(float x) const {
    if (!s_textEngine || _text.empty()) {
        return 0;
    }

    // Convert element-relative screen X to local text-space X.
    // x is containerX (element-relative in screen pixels, already offset from
    // the element's screen position). Text metrics are in layout space, so we
    // scale by the ratio of layout width to screen width to account for
    // transforms (zoom/pan/scale) applied to ancestor containers.
    const Rect& layoutRect = GetLayoutRect();
    Rect screenRect = GetScreenRect();
    float scaleX = (layoutRect.width > 0 && screenRect.width > 0)
        ? layoutRect.width / screenRect.width
        : 1.0f;

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    std::string displayText = GetDisplayText();

    // Mirror ComputeSingleLineTextOriginX in layout space (rect-relative) so
    // hit-test math sees the same text origin the renderer used.
    float dispWidth = displayText.empty() ? 0.0f : s_textEngine->Measure(displayText, style, 0).width;
    float textOriginX;  // text origin in layout space, relative to layoutRect.x
    if (_textAlign != TextAlign::Left
            && dispWidth <= layoutRect.width - 2.0f * _paddingHorizontal) {
        textOriginX = (_textAlign == TextAlign::Center)
            ? (layoutRect.width - dispWidth) / 2.0f
            : (layoutRect.width - _paddingHorizontal - dispWidth);
    } else {
        textOriginX = _paddingHorizontal - _scrollOffset;
    }
    float textX = x * scaleX - textOriginX;

    // Linear scan — Measure is LRU-cached in CoreTextEngine, so after the
    // first drag move the same substrings are cache hits. This was the
    // original implementation; HitTest was a tempting swap but builds a
    // fresh CTLine on every call (uncached) and ended up slower in the
    // steady-state drag path. See issue #56.
    size_t bestPos = 0;
    float bestDistance = textX;

    size_t pos = 0;
    while (pos < displayText.size()) {
        size_t nextPos = TextSelection::NextCharBoundary(displayText, pos);
        std::string substr = displayText.substr(0, nextPos);
        TextMetrics metrics = s_textEngine->Measure(substr, style, 0);

        float charCenterX = metrics.width;
        if (pos > 0) {
            std::string prevSubstr = displayText.substr(0, pos);
            TextMetrics prevMetrics = s_textEngine->Measure(prevSubstr, style, 0);
            charCenterX = (prevMetrics.width + metrics.width) / 2.0f;
        }

        float distance = std::abs(textX - metrics.width);
        if (textX > charCenterX && distance < bestDistance) {
            bestPos = nextPos;
            bestDistance = std::abs(textX - metrics.width);
        } else if (textX <= charCenterX) {
            break;
        }

        pos = nextPos;
    }

    // Convert display position back to real text position for secure entry
    if (_secureTextEntry) {
        size_t charIdx = bestPos / 3; // 3 bytes per bullet
        size_t realPos = 0;
        for (size_t i = 0; i < charIdx && realPos < _text.size(); i++) {
            realPos = NextCharBoundary(realPos);
        }
        return realPos;
    }

    return bestPos;
}

size_t TextInputElement::HitTestPosition(float x, float y) const {
    // Pure hit-test: resolve screen-relative (x, y) to a byte offset.
    // No side effects — doesn't modify cursor, selection, or click state.
    if (!_multiline || !s_textEngine) {
        return PositionFromX(x);
    }

    const Rect& layoutRect = GetLayoutRect();
    Rect screenRect = GetScreenRect();
    float scaleX = (layoutRect.width > 0 && screenRect.width > 0)
        ? layoutRect.width / screenRect.width : 1.0f;
    float scaleY = (layoutRect.height > 0 && screenRect.height > 0)
        ? layoutRect.height / screenRect.height : 1.0f;

    float textWidth = layoutRect.width - _paddingHorizontal * 2 - _gutterWidth;
    float hitX = x * scaleX - _paddingHorizontal - _gutterWidth;
    float hitY = y * scaleY - _paddingVertical + _scrollOffsetY;

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    std::string displayText = GetDisplayText();
    auto hit = s_textEngine->HitTest(displayText, style, textWidth, hitX, hitY);

    size_t pos = hit.charIndex;

    // Clamp to the visual line the user actually clicked on
    auto lines = s_textEngine->GetLineInfo(displayText, style, textWidth);
    int clickedLine = (int)lines.size() - 1;
    for (size_t i = 0; i < lines.size(); i++) {
        float lineTop = lines[i].originY;
        float lineBottom = lineTop + lines[i].height;
        if (hitY < lineTop) { clickedLine = (i > 0) ? (int)(i - 1) : 0; break; }
        if (hitY < lineBottom) { clickedLine = (int)i; break; }
    }
    if (clickedLine >= 0) {
        if ((size_t)clickedLine + 1 < lines.size()) {
            size_t nextLineStart = lines[clickedLine + 1].startIndex;
            if (pos >= nextLineStart && nextLineStart > lines[clickedLine].startIndex) {
                pos = PrevCharBoundary(nextLineStart);
            }
        } else if (!displayText.empty() && displayText.back() == '\n') {
            float lastLineBottom = lines[clickedLine].originY + lines[clickedLine].height;
            if (hitY < lastLineBottom) {
                if (pos >= displayText.size()) pos = displayText.size() - 1;
            } else {
                pos = displayText.size();
            }
        }
    }

    if (_secureTextEntry) {
        size_t charIdx = pos / 3;
        size_t p = 0;
        for (size_t i = 0; i < charIdx && p < _text.size(); i++) { p = NextCharBoundary(p); }
        pos = p;
    }

    return pos;
}

TextInputElement::CursorScreenRect TextInputElement::GetCursorScreenRect() const {
    CursorScreenRect result = { 0.0f, 0.0f, 0.0f };
    if (!s_textEngine) return result;

    const Rect& rect = GetLayoutRect();

    // Use the stored gutter width from the last Render pass (always up-to-date)
    float gutterW = _gutterWidth;

    float textWidth = rect.width - _paddingHorizontal * 2 - gutterW;

    std::string displayText = GetDisplayText();

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    // Single-line: mirror the render path's textX (handles _textAlign + scroll).
    // Multiline: alignment is left-aligned per line, gutter pushes textX right.
    float textX;
    float textY;
    if (_multiline) {
        textX = rect.x + _paddingHorizontal + gutterW;
        textY = rect.y + _paddingVertical - _scrollOffsetY;
    } else {
        float dispWidth = displayText.empty() ? 0.0f : s_textEngine->Measure(displayText, style, 0).width;
        textX = ComputeSingleLineTextOriginX(dispWidth, rect);
        // Mirror the single-line render path's cap-mass-centered textY. The
        // engine treats Draw(origin.y) as the box top under cap-mass-centered
        // geometry, so the IME candidate window has to anchor on the same
        // position the glyphs render at — otherwise the floating palette
        // sits N pixels off the caret, where N grows with rect.height
        // (~3.4px on the 40px-tall OmniMenu search at fs=18).
        std::string measText = displayText.empty() ? _placeholder : displayText;
        if (measText.empty()) measText = "Ag";
        float textHeight = s_textEngine->Measure(measText, style, 0).height;
        if (textHeight <= 0.0f) textHeight = style.fontSize * 1.3f;
        textY = rect.y + (rect.height - textHeight) / 2.0f;
    }

    auto cursorPos = GetCursorPosition2D(displayText, _multiline ? textWidth : 0.0f);
    float layoutX = textX + cursorPos.x;
    float layoutY = textY + cursorPos.y;
    float lineH = cursorPos.lineHeight > 0 ? cursorPos.lineHeight : style.fontSize * 1.2f;

    // Convert layout-space coordinates to screen-space using the world
    // transform — the same transform pipeline the renderer uses.
    Mat3 worldMatrix = GetWorldTransform();
    Point screenPoint = worldMatrix.Transform(Point(layoutX, layoutY));
    Point screenPointBelow = worldMatrix.Transform(Point(layoutX, layoutY + lineH));

    result.x = screenPoint.x;
    result.y = screenPoint.y;
    result.height = screenPointBelow.y - screenPoint.y;
    return result;
}

void TextInputElement::HandleClick(float x, float y) {
    MarkRenderDirty();  // the selection is drawn (#1116)
    // Track double/triple click
    auto now = std::chrono::high_resolution_clock::now();
    double currentTimeMs = std::chrono::duration<double, std::milli>(now.time_since_epoch()).count();

    if (currentTimeMs - _lastClickTime < DOUBLE_CLICK_THRESHOLD_MS) {
        _clickCount++;
        if (_clickCount > 3) _clickCount = 1;
    } else {
        _clickCount = 1;
    }
    _lastClickTime = currentTimeMs;

    size_t clickPos = HitTestPosition(x, y);

    if (_clickCount >= 3) {
        // Triple click: select line, drag will extend by lines.
        // For single-line input the line range == whole text, matching prior select-all behavior.
        size_t lineStart, lineEnd;
        TextSelection::LineRangeAt(_text, clickPos, lineStart, lineEnd);
        _selectionStart = lineStart;
        _selectionEnd = lineEnd;
        _cursorPosition = lineEnd;
        _selectionMode = SelectionMode::Line;
        _selectionAnchorStart = lineStart;
        _selectionAnchorEnd = lineEnd;
    } else if (_clickCount == 2) {
        // Double click: select word, drag will extend by words
        size_t wordStart, wordEnd;
        TextSelection::SelectWordAt(_text, clickPos, wordStart, wordEnd);
        _selectionStart = wordStart;
        _selectionEnd = wordEnd;
        _cursorPosition = wordEnd;
        _selectionMode = SelectionMode::Word;
        _selectionAnchorStart = wordStart;
        _selectionAnchorEnd = wordEnd;
    } else {
        // Single click: position cursor, drag will extend by characters
        _cursorPosition = clickPos;
        ClearSelection();
        _selectionMode = SelectionMode::Char;
        _selectionAnchorStart = clickPos;
        _selectionAnchorEnd = clickPos;
    }

    if (_multiline) {
        const auto& r = GetLayoutRect();
        EnsureCursorVisibleMultiline(r.height - _paddingVertical * 2);
    }
}

void TextInputElement::HandleDragStart(float /*x*/, float /*y*/) {
    _isDragging = true;
    // _selectionMode and _selectionAnchorStart/End were established by HandleClick,
    // which the JS layer always calls just before HandleDragStart.
}

void TextInputElement::HandleDragMove(float x, float y) {
    if (!_isDragging) return;
    MarkRenderDirty();  // the selection is drawn (#1116)

    size_t currentPos = HitTestPosition(x, y);

    if (_selectionMode == SelectionMode::Char) {
        _selectionEnd = currentPos;
        _cursorPosition = currentPos;
    } else {
        size_t curStart, curEnd;
        if (_selectionMode == SelectionMode::Word) {
            TextSelection::SelectWordAt(_text, currentPos, curStart, curEnd);
        } else {
            TextSelection::LineRangeAt(_text, currentPos, curStart, curEnd);
        }
        if (curStart >= _selectionAnchorEnd) {
            // Pointer at or past the right edge of anchor — extend forward
            _selectionStart = _selectionAnchorStart;
            _selectionEnd = curEnd;
            _cursorPosition = curEnd;
        } else if (curEnd <= _selectionAnchorStart) {
            // Pointer at or past the left edge of anchor — extend backward
            _selectionStart = _selectionAnchorEnd;
            _selectionEnd = curStart;
            _cursorPosition = curStart;
        } else {
            // Pointer is inside the anchor range — keep anchor selected
            _selectionStart = _selectionAnchorStart;
            _selectionEnd = _selectionAnchorEnd;
            _cursorPosition = _selectionAnchorEnd;
        }
    }

    if (_multiline) {
        const auto& r = GetLayoutRect();
        EnsureCursorVisibleMultiline(r.height - _paddingVertical * 2);
    }
}

void TextInputElement::HandleDragEnd() {
    _isDragging = false;
}

float TextInputElement::GetCursorXPosition() const {
    if (!s_textEngine || _cursorPosition == 0) {
        return 0.0f;
    }

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    std::string displayText = GetDisplayText();
    std::string textBeforeCursor;

    if (_secureTextEntry) {
        // Count chars before cursor
        size_t charCount = 0;
        size_t pos = 0;
        while (pos < _cursorPosition && pos < _text.size()) {
            pos = NextCharBoundary(pos);
            charCount++;
        }
        textBeforeCursor = displayText.substr(0, charCount * 3);
    } else {
        textBeforeCursor = _text.substr(0, _cursorPosition);
    }

    TextMetrics metrics = s_textEngine->Measure(textBeforeCursor, style, 0);
    return metrics.width;
}

void TextInputElement::SetTextAlign(TextAlign align) {
    if (_textAlign == align) return;
    _textAlign = align;
    // Reset scroll — alignment changes invalidate the previous scroll position.
    _scrollOffset = 0.0f;
    MarkDirty();
}

float TextInputElement::ComputeSingleLineTextOriginX(float textWidth, const Rect& rect) const {
    if (_textAlign != TextAlign::Left) {
        float availableWidth = rect.width - 2.0f * _paddingHorizontal;
        if (textWidth <= availableWidth) {
            if (_textAlign == TextAlign::Center) {
                return rect.x + (rect.width - textWidth) / 2.0f;
            }
            // Right
            return rect.x + rect.width - _paddingHorizontal - textWidth;
        }
        // Text overflows the visible content area — fall through to the
        // scroll-based left-aligned position so EnsureCursorVisible can keep
        // the caret in view.
    }
    return rect.x + _paddingHorizontal - _scrollOffset;
}

void TextInputElement::EnsureCursorVisible() {
    const Rect& rect = GetLayoutRect();
    float textWidth = rect.width - _paddingHorizontal * 2 - _gutterWidth;

    // Pre-layout call: the rect is not valid yet (imperative setSelection /
    // SetText can fire before the first layout pass). Computing a scroll
    // against width 0 poisons _scrollOffset to ~the full text width, and the
    // cursor-relative branches below then hold that state stable forever
    // (cursor sits exactly at the left edge => no branch fires again), which
    // renders long values as a permanently blank field. Skip; Render calls
    // this again every frame once the rect is real.
    if (textWidth <= 0.0f) {
        return;
    }

    // When the text fits the visible width, anchor scroll at zero for ANY
    // alignment (#418), left included: a leftover _scrollOffset from a longer
    // earlier value (a readonly path field whose value shrank, or an imperative
    // setSelection to the end) would push a now-fitting value partly off the
    // left edge. Overflowing text still falls through to the cursor-based scroll
    // (tail visible), so this is a no-op for genuinely-long values.
    float maxScroll = -1.0f;  // <0 = unknown (no engine); skip ceiling
    if (s_textEngine) {
        std::string displayText = GetDisplayText();
        // Mirror Render's marked-text injection so IME composition (the
        // pre-commit preview from Pinyin/Kotoeri/etc) is included in the
        // overflow check. Without this, a long composition could push the
        // displayed text past the visible width while the overflow check
        // still sees committed text only — caret would drift off the edge.
        if (!_markedText.empty() && !_secureTextEntry && !_rendererMode) {
            size_t insertPos = std::min(_cursorPosition, displayText.size());
            displayText.insert(insertPos, _markedText);
        }
        TextStyle style;
        style.fontFamily = _fontFamily;
        style.fontSize = (_fontSize == 0.0f)
            ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale())
            : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
        style.weight = _fontWeight;
        style.fontStyle = _fontStyle;
        style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
        style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);
        float dispWidth = displayText.empty()
            ? 0.0f
            : s_textEngine->Measure(displayText, style, 0).width;
        if (dispWidth <= textWidth) {
            _scrollOffset = 0.0f;
            return;
        }
        // Overflows — fall through to the scroll-based path below, but never
        // allow scrolling past the point where the text's tail (plus cursor
        // slack) is flush with the right edge. Anything beyond that shows
        // blank space where glyphs should be; it also self-heals any stale
        // offset from a pre-layout call that slipped through historically.
        maxScroll = dispWidth - textWidth + 2.0f;
    }

    float cursorX = GetCursorXPosition();

    // Cursor position relative to visible area (accounting for scroll)
    float visibleCursorX = cursorX - _scrollOffset;

    // If cursor is to the right of visible area, scroll right
    if (visibleCursorX > textWidth - 2) {
        _scrollOffset = cursorX - textWidth + 2;
    }
    // If cursor is to the left of visible area, scroll left
    else if (visibleCursorX < 0) {
        _scrollOffset = cursorX;
    }

    // Ceiling: tail flush with the right edge is the maximum useful scroll.
    if (maxScroll >= 0.0f && _scrollOffset > maxScroll) {
        _scrollOffset = maxScroll;
    }

    // Don't scroll past the beginning
    if (_scrollOffset < 0) {
        _scrollOffset = 0;
    }
}

TextInputElement::CursorPos2D TextInputElement::GetCursorPosition2D(const std::string& displayText, float maxWidth) const {
    // Map _cursorPosition (byte offset in _text) to the display text. For
    // secure entry the display is bullets so every real char becomes 3 bytes;
    // otherwise display and text are identical.
    size_t displayCursorPos = _cursorPosition;
    if (_secureTextEntry) {
        size_t charCount = 0;
        size_t pos = 0;
        while (pos < _cursorPosition && pos < _text.size()) {
            pos = NextCharBoundary(pos);
            charCount++;
        }
        displayCursorPos = charCount * 3;
    }
    return ComputeCursorPosition2D(displayText, displayCursorPos, maxWidth);
}

TextInputElement::CursorPos2D TextInputElement::ComputeCursorPosition2D(const std::string& displayText,
                                                                       size_t displayCursorPos,
                                                                       float maxWidth) const {
    if (!s_textEngine || displayText.empty()) {
        return { 0.0f, 0.0f, 0.0f };
    }

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    if (displayCursorPos == 0) {
        auto lines = s_textEngine->GetLineInfo(displayText, style, maxWidth);
        float lh = lines.empty() ? style.fontSize * 1.3f : lines[0].height;
        return { 0.0f, 0.0f, lh };
    }

    auto lines = s_textEngine->GetLineInfo(displayText, style, maxWidth);
    float cursorY = 0.0f;
    float lineHeight = style.fontSize * 1.3f;

    // Defensive guard: the Windows DirectWriteEngine still stubs GetLineInfo
    // and returns an empty vector for non-empty text. Before this guard, the
    // `lines[cursorLine]` access below was UB and brought the GUI process
    // down silently when running on Win32, with no JS-side error to catch.
    // Falling back to (0, 0, default lineHeight) is wrong visually but lets
    // the caller produce a sane cursor rect and keeps the test runner alive.
    if (lines.empty()) {
        return { 0.0f, 0.0f, lineHeight };
    }

    // Special case: cursor is at end of text that ends with newline.
    // GetLineInfo doesn't create an entry for the empty line after a trailing
    // newline, so the cursor must be placed on the next visual line.
    bool atTrailingNewline = (displayCursorPos == displayText.size() &&
                              !displayText.empty() &&
                              displayText.back() == '\n');

    if (atTrailingNewline) {
        const auto& lastLine = lines.back();
        cursorY = lastLine.originY + VirtualRowStride(s_textEngine, style, lastLine.height);
        lineHeight = lastLine.height;
        return { 0.0f, cursorY, lineHeight };
    }

    // Find which line the cursor is on (using < for next line boundary)
    size_t cursorLine = 0;
    for (size_t i = 0; i < lines.size(); i++) {
        if (displayCursorPos >= lines[i].startIndex &&
            (i == lines.size() - 1 || displayCursorPos < lines[i + 1].startIndex)) {
            cursorLine = i;
            break;
        }
    }

    cursorY = lines[cursorLine].originY;
    lineHeight = lines[cursorLine].height;

    // GetOffsetForIndex uses <= boundary which matches the FIRST line.
    // When cursor is at start of a line (a wrap/newline boundary), it would
    // return end-of-previous-line width instead of 0. Fix: use 0 directly.
    float cursorX;
    if (displayCursorPos == lines[cursorLine].startIndex && cursorLine > 0) {
        cursorX = 0.0f;
    } else {
        cursorX = s_textEngine->GetOffsetForIndex(displayText, style, maxWidth, displayCursorPos);
    }

    return { cursorX, cursorY, lineHeight };
}

float TextInputElement::ComputeMultilineContentHeight(const std::string& displayText,
                                                      const TextStyle& style,
                                                      float textWidth) const {
    if (!s_textEngine || displayText.empty()) return 0.0f;
    auto lines = s_textEngine->GetLineInfo(displayText, style, textWidth);
    float total = 0.0f;
    for (const auto& line : lines) {
        total = std::max(total, line.originY + line.height);
    }
    // Trailing '\n': the caret sits on an empty visual line GetLineInfo has
    // no entry for. Reserve one more row, matching ComputeCursorPosition2D's
    // atTrailingNewline branch (rows advance by VirtualRowStride, not by the
    // previous line's leading-less height).
    if (!lines.empty() && displayText.back() == '\n') {
        total = lines.back().originY
              + VirtualRowStride(s_textEngine, style, lines.back().height)
              + lines.back().height;
    }
    return total;
}

void TextInputElement::EnsureCursorVisibleMultiline(float visibleHeight) {
    std::string displayText = GetDisplayText();
    const Rect& rect = GetLayoutRect();
    float textWidth = rect.width - _paddingHorizontal * 2 - _gutterWidth;

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    float totalTextHeight = ComputeMultilineContentHeight(displayText, style, textWidth);

    // If all content fits in the visible area, no scrolling needed
    if (totalTextHeight <= visibleHeight) {
        _scrollOffsetY = 0;
        return;
    }

    auto pos = GetCursorPosition2D(displayText, textWidth);
    float cursorBottom = pos.y + pos.lineHeight;

    // If cursor is below visible area, scroll down
    if (cursorBottom > _scrollOffsetY + visibleHeight) {
        _scrollOffsetY = cursorBottom - visibleHeight;
    }
    // If cursor is above visible area, scroll up
    if (pos.y < _scrollOffsetY) {
        _scrollOffsetY = pos.y;
    }

    float maxScroll = std::max(0.0f, totalTextHeight - visibleHeight);
    _scrollOffsetY = std::clamp(_scrollOffsetY, 0.0f, maxScroll);
}

void TextInputElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::TextInput);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    renderer.PushOpacity(_opacity);

    const Rect& rect = GetLayoutRect();
    renderer.PushTransform(_transform, rect);

    // Draw background
    renderer.FillRoundedRect(rect, _borderRadius, _backgroundColor);

    // Draw border (focused state)
    if (_focused) {
        renderer.StrokeRoundedRect(rect, _borderRadius, _borderWidth, _focusedBorderColor);
    }

    // Calculate gutter width for line numbers
    float gutterW = 0.0f;
    if (_showLineNumbers && _multiline && s_textEngine) {
        // Count lines to determine gutter width (digits × char width + padding)
        size_t lineCount = 1;
        for (size_t i = 0; i < _text.size(); i++) {
            if (_text[i] == '\n') lineCount++;
        }
        int digits = 1;
        size_t n = lineCount;
        while (n >= 10) { digits++; n /= 10; }
        digits = std::max(digits, 2); // minimum 2 digits
        TextStyle gutterMeasureStyle;
        gutterMeasureStyle.fontFamily = _fontFamily;
        gutterMeasureStyle.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
        TextMetrics digitMetrics = s_textEngine->Measure("0", gutterMeasureStyle, 0);
        gutterW = digitMetrics.width * digits + 16.0f; // digit width + left/right padding
    }
    _gutterWidth = gutterW;

    // Calculate text area
    float textWidth = rect.width - _paddingHorizontal * 2 - gutterW;

    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine) ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale()) : s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.letterSpacing = s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing);
    style.lineHeight = s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight);

    std::string displayText = GetDisplayText();

    // IME composition: virtually insert marked text at the cursor anchor and
    // advance the drawn caret into it. _text and _cursorPosition are left
    // alone — they only update when the IME commits via InsertTextAtCursor.
    // Secure entry and renderer mode opt out: secure because bullet-masking
    // composition bytes would leak length, renderer mode because JS owns the
    // display model and will render its own composition UI.
    size_t effectiveCursor = _cursorPosition;
    size_t markedDrawStart = 0;
    size_t markedDrawEnd = 0;
    const bool drawMarked = !_markedText.empty() && !_secureTextEntry && !_rendererMode;
    if (drawMarked) {
        markedDrawStart = _cursorPosition;
        markedDrawEnd = _cursorPosition + _markedText.size();
        displayText.insert(_cursorPosition, _markedText);
        effectiveCursor = _cursorPosition + _markedSelStart;
    }

    if (_multiline) {
        // Multiline rendering
        float textAreaHeight = rect.height - _paddingVertical * 2;

        // NOTE: EnsureCursorVisibleMultiline is NOT called here (per-frame).
        // It's called from HandleKeyDown, HandleClick, HandleDragMove, InsertTextAtCursor
        // so it only scrolls when the cursor actually moves — not fighting user scroll.

        // Clamp scroll offset to prevent over-scroll (e.g., after paste when
        // layout changes). Must use the virtual-line-aware content height:
        // the raw line-info height undoes the scroll
        // EnsureCursorVisibleMultiline just applied for a trailing '\n',
        // leaving the caret exactly at the clip edge (invisible) after Enter
        // on the last line of a full editor.
        if (s_textEngine && !displayText.empty()) {
            float totalTextHeight = ComputeMultilineContentHeight(displayText, style, textWidth);
            float maxScroll = std::max(0.0f, totalTextHeight - textAreaHeight);
            _scrollOffsetY = std::clamp(_scrollOffsetY, 0.0f, maxScroll);
        } else {
            _scrollOffsetY = 0;
        }

        float textX = rect.x + _paddingHorizontal + gutterW;
        float textY = rect.y + _paddingVertical - _scrollOffsetY;

        // Single-line vs wrap-path vertical consistency lives in the ENGINE:
        // the wrap texture's blit shift is derived from the frame's actual
        // first baseline (CoreTextEngine NaturalBaselineTarget), so "abc",
        // "abc\n" (stripped, single-line render), and "abc\nx" (framesetter)
        // all land the first line at the same y. No caller-side textY
        // compensation is needed here; a stale comment describing one was
        // removed (the code it described never existed).
        // Compute the visual line containing the caret (in display-text byte
        // coords — matches what GetLineInfo reports). Used for both the
        // in-body active-line highlight and to brighten the gutter number on
        // that row. Only meaningful while focused + nothing is selected;
        // otherwise left as SIZE_MAX so downstream checks skip.
        //
        // Trailing-newline edge case: when the cursor sits past a final '\n'
        // (e.g. user pressed Enter on the last line), GetLineInfo returns no
        // entry for the empty line that follows — CoreText folds the newline
        // into the preceding CTLine. Cursor rendering handles this via
        // ComputeCursorPosition2D's `atTrailingNewline` branch; the active-
        // line highlight + gutter row must mirror it or they'd freeze on the
        // line above. We signal the virtual row by setting activeLineIdx
        // beyond the line array and flipping `activeLineIsVirtual`.
        size_t activeLineIdx = std::numeric_limits<size_t>::max();
        bool activeLineIsVirtual = false;
        if (_focused && !HasSelection() && !displayText.empty()) {
            size_t cursorDispPos = _cursorPosition;
            if (_secureTextEntry) {
                size_t cc = 0, p = 0;
                while (p < _cursorPosition && p < _text.size()) {
                    p = NextCharBoundary(p);
                    cc++;
                }
                cursorDispPos = cc * 3;
            }
            auto activeLines = textEngine.GetLineInfo(displayText, style, textWidth);
            const bool atTrailingNewline = (cursorDispPos == displayText.size() &&
                                            displayText.back() == '\n');
            if (atTrailingNewline && !activeLines.empty()) {
                activeLineIdx = activeLines.size();
                activeLineIsVirtual = true;
            } else {
                for (size_t i = 0; i < activeLines.size(); i++) {
                    size_t lineEnd = (i + 1 < activeLines.size())
                        ? activeLines[i + 1].startIndex
                        : displayText.size() + 1;
                    if (cursorDispPos >= activeLines[i].startIndex && cursorDispPos < lineEnd) {
                        activeLineIdx = i;
                        break;
                    }
                }
            }
        }

        // Draw gutter background and line numbers
        if (_showLineNumbers && gutterW > 0) {
            // Background (and separator below) fill the full element height —
            // the _paddingVertical inset would leave a seam of the editor's
            // background visible above and below the gutter, producing a
            // faint strip between the gutter and the node's header/footer.
            // Text is still positioned within the padded area via textY; the
            // visibility checks further down already clip numbers to that
            // inner band.
            Rect gutterRect(rect.x, rect.y, _paddingHorizontal + gutterW, rect.height);
            renderer.PushClip(gutterRect);
            renderer.FillRect(gutterRect, Color(_backgroundColor.r * 0.85f, _backgroundColor.g * 0.85f, _backgroundColor.b * 0.85f, _backgroundColor.a));

            // Render visible line numbers
            auto gutterLines = textEngine.GetLineInfo(displayText, style, textWidth);
            TextStyle lineNumStyle = style;
            lineNumStyle.color = _lineNumberColor;
            float lineNumX = rect.x + _paddingHorizontal;

            // Track logical line numbers (newline-based, not visual wrap lines)
            int logicalLine = 1;
            size_t lastNewlineCheck = 0;
            for (size_t li = 0; li < gutterLines.size(); li++) {
                float lineY = textY + gutterLines[li].originY;
                // Only draw if visible
                if (lineY + gutterLines[li].height < rect.y + _paddingVertical) {
                    // Track logical line for skipped lines
                    if (li > 0) {
                        for (size_t p = lastNewlineCheck; p < gutterLines[li].startIndex && p < displayText.size(); p++) {
                            if (displayText[p] == '\n') logicalLine++;
                        }
                        lastNewlineCheck = gutterLines[li].startIndex;
                    }
                    continue;
                }
                if (lineY > rect.y + rect.height) break;

                // Count newlines up to this line's start to get logical line number
                for (size_t p = lastNewlineCheck; p < gutterLines[li].startIndex && p < displayText.size(); p++) {
                    if (displayText[p] == '\n') logicalLine++;
                }
                lastNewlineCheck = gutterLines[li].startIndex;

                // Only show line number for the FIRST visual line of each logical line
                bool isFirstVisualLine = (li == 0) ||
                    (gutterLines[li].startIndex > 0 && displayText[gutterLines[li].startIndex - 1] == '\n');
                if (isFirstVisualLine) {
                    std::string numStr = std::to_string(logicalLine);
                    // The active row's number uses the main text color so it
                    // reads as "you are here" against the muted siblings.
                    TextStyle numDrawStyle = lineNumStyle;
                    if (li == activeLineIdx) numDrawStyle.color = _textColor;
                    TextMetrics numMetrics = textEngine.Measure(numStr, numDrawStyle, 0);
                    float numX = lineNumX + gutterW - 8.0f - numMetrics.width; // right-aligned
                    // Center the number against the line box height. The
                    // engine's single-line draw path applies the same
                    // half-leading offset the framesetter does, and
                    // GetLineInfo reports lineHeight-inflated heights for
                    // both paths whenever paragraph minLineHeight is set,
                    // so the number's `lineY + verticalOffset` lands on
                    // the same row as the main text glyphs in every state.
                    float lineBoxH = gutterLines[li].height;
                    float verticalOffset = (lineBoxH - numMetrics.height) * 0.5f;
                    if (verticalOffset < 0.0f) verticalOffset = 0.0f;
                    textEngine.Draw(renderer, numStr, numDrawStyle, Point(numX, lineY + verticalOffset), 0);
                }
            }

            // Trailing-newline virtual line: when the caret sits past a final
            // '\n', GetLineInfo doesn't emit an entry for the empty row, so
            // the loop above never paints its number. Mirror the
            // active-line-highlight branch here so the gutter shows a bright
            // number on the row the caret is actually on.
            if (activeLineIsVirtual && !gutterLines.empty()) {
                const auto& last = gutterLines.back();
                float lineY = textY + last.originY + VirtualRowStride(s_textEngine, style, last.height);
                if (lineY <= rect.y + rect.height && lineY + last.height >= rect.y + _paddingVertical) {
                    int virtualLineNumber = 1;
                    for (size_t p = 0; p < displayText.size(); p++) {
                        if (displayText[p] == '\n') virtualLineNumber++;
                    }
                    std::string numStr = std::to_string(virtualLineNumber);
                    TextStyle numDrawStyle = lineNumStyle;
                    numDrawStyle.color = _textColor;
                    TextMetrics numMetrics = textEngine.Measure(numStr, numDrawStyle, 0);
                    float numX = lineNumX + gutterW - 8.0f - numMetrics.width;
                    float lineBoxH = last.height;
                    float verticalOffset = (lineBoxH - numMetrics.height) * 0.5f;
                    if (verticalOffset < 0.0f) verticalOffset = 0.0f;
                    textEngine.Draw(renderer, numStr, numDrawStyle, Point(numX, lineY + verticalOffset), 0);
                }
            }
            renderer.PopClip();

            // Gutter separator line — full height to match the background.
            float sepX = rect.x + _paddingHorizontal + gutterW - 1.0f;
            renderer.FillRect(Rect(sepX, rect.y, 1.0f, rect.height),
                             Color(1.0f, 1.0f, 1.0f, 0.08f));
        }

        // Push clip rect for text area (excludes gutter)
        Rect clipRect(textX, rect.y + _paddingVertical, textWidth, textAreaHeight);
        renderer.PushClip(clipRect);

        // Active-line highlight — drawn before selection/text so both can
        // render atop it without blending issues. Only the visible visual
        // line containing the caret is painted. Suppressed during selection
        // (the selection highlight communicates the same "cursor is here"
        // signal more loudly), when the element isn't focused, and in a
        // cell-style field (newlineOnAltEnter), which is no code editor.
        if (activeLineIdx != std::numeric_limits<size_t>::max() && !_newlineOnAltEnter) {
            auto activeLines = textEngine.GetLineInfo(displayText, style, textWidth);
            if (activeLineIsVirtual && !activeLines.empty()) {
                const auto& last = activeLines.back();
                Rect highlightRect(textX, textY + last.originY + VirtualRowStride(s_textEngine, style, last.height),
                                   textWidth, last.height);
                renderer.FillRect(highlightRect, Color(1.0f, 1.0f, 1.0f, 0.04f));
            } else if (activeLineIdx < activeLines.size()) {
                const auto& al = activeLines[activeLineIdx];
                Rect highlightRect(textX, textY + al.originY, textWidth, al.height);
                renderer.FillRect(highlightRect, Color(1.0f, 1.0f, 1.0f, 0.04f));
            }
        }

        // Draw selection highlight (composition suppresses it — the marked
        // text's underline is the visual instead).
        if (HasSelection() && !displayText.empty() && !drawMarked) {
            size_t selStart = std::min(_selectionStart, _selectionEnd);
            size_t selEnd = std::max(_selectionStart, _selectionEnd);

            // Map to display positions
            size_t dispSelStart = selStart;
            size_t dispSelEnd = selEnd;
            if (_secureTextEntry) {
                size_t cc1 = 0, p1 = 0;
                while (p1 < selStart && p1 < _text.size()) { p1 = NextCharBoundary(p1); cc1++; }
                dispSelStart = cc1 * 3;
                size_t cc2 = 0, p2 = 0;
                while (p2 < selEnd && p2 < _text.size()) { p2 = NextCharBoundary(p2); cc2++; }
                dispSelEnd = cc2 * 3;
            }

            auto lines = textEngine.GetLineInfo(displayText, style, textWidth);

            for (size_t li = 0; li < lines.size(); li++) {
                const auto& line = lines[li];
                size_t lineEnd = (li + 1 < lines.size()) ? lines[li + 1].startIndex : displayText.size();

                // Skip lines outside selection
                if (lineEnd <= dispSelStart || line.startIndex >= dispSelEnd) continue;

                float selXStart = 0.0f;
                float selXEnd = textWidth;

                if (dispSelStart > line.startIndex) {
                    selXStart = textEngine.GetOffsetForIndex(displayText, style, textWidth, dispSelStart);
                }
                if (dispSelEnd < lineEnd) {
                    selXEnd = textEngine.GetOffsetForIndex(displayText, style, textWidth, dispSelEnd);
                }

                Rect selRect(textX + selXStart, textY + line.originY, selXEnd - selXStart, line.height);
                renderer.FillRect(selRect, _selectionColor);
            }
        }

        // Strip trailing newline for rendering — it doesn't produce visible content
        // but causes CoreText to switch from single-line to frame-based rendering,
        // which can produce a 1px vertical shift in text positioning.
        std::string renderText = displayText;
        while (!renderText.empty() && renderText.back() == '\n') {
            renderText.pop_back();
        }

        // Draw text or placeholder
        if (renderText.empty()) {
            if (!_placeholder.empty()) {
                style.color = _placeholderColor;
                textEngine.Draw(renderer, _placeholder, style, Point(textX, textY), textWidth);
            }
        } else if (!_styleRanges.empty()) {
            // Syntax highlighted: convert style ranges to TextSegments
            std::vector<TextSegment> segments;
            size_t pos = 0;
            for (const auto& range : _styleRanges) {
                if (range.start >= renderText.size()) break;
                // Gap before this range: use default color
                if (range.start > pos) {
                    TextSegment seg;
                    seg.text = renderText.substr(pos, range.start - pos);
                    seg.color = _textColor;
                    segments.push_back(seg);
                }
                // The styled range
                size_t segEnd = std::min(range.end, renderText.size());
                if (range.start < segEnd) {
                    TextSegment seg;
                    seg.text = renderText.substr(range.start, segEnd - range.start);
                    seg.color = range.color;
                    seg.fontWeight = range.weight;
                    seg.hasFontWeight = (range.weight != FontWeight::Regular);
                    seg.fontStyle = range.fontStyle;
                    seg.hasFontStyle = (range.fontStyle != FontStyle::Normal);
                    segments.push_back(seg);
                }
                pos = segEnd;
            }
            // Remaining text after last range
            if (pos < renderText.size()) {
                TextSegment seg;
                seg.text = renderText.substr(pos);
                seg.color = _textColor;
                segments.push_back(seg);
            }
            style.color = _textColor;
            textEngine.Draw(renderer, renderText, style, segments, Point(textX, textY), textWidth);
        } else {
            style.color = _textColor;
            textEngine.Draw(renderer, renderText, style, Point(textX, textY), textWidth);
        }

        // Style-range underlines (a code editor's error mark): every visual
        // line each marked range intersects, ending at the range's last glyph
        // rather than the line's right edge.
        if (!renderText.empty() && !_styleRanges.empty()) {
            std::vector<LineInfo> underlineLines;
            for (const auto& range : _styleRanges) {
                if (!range.hasUnderline) continue;
                size_t uStart = std::min(range.start, renderText.size());
                size_t uEnd = std::min(range.end, renderText.size());
                if (uStart >= uEnd) continue;
                if (underlineLines.empty()) underlineLines = textEngine.GetLineInfo(renderText, style, textWidth);
                for (size_t li = 0; li < underlineLines.size(); li++) {
                    const auto& line = underlineLines[li];
                    size_t lineEnd = (li + 1 < underlineLines.size()) ? underlineLines[li + 1].startIndex : renderText.size();
                    if (lineEnd <= uStart || line.startIndex >= uEnd) continue;
                    size_t a = std::max(uStart, line.startIndex);
                    size_t b = std::min(uEnd, lineEnd);
                    std::string lead = renderText.substr(line.startIndex, a - line.startIndex);
                    std::string upto = renderText.substr(line.startIndex, b - line.startIndex);
                    while (!upto.empty() && upto.back() == '\n') upto.pop_back();
                    float xStart = textEngine.Measure(lead, style, 0).width;
                    float xEnd = textEngine.Measure(upto, style, 0).width;
                    if (xEnd <= xStart) continue;
                    float underlineY = textY + line.originY + line.height - 1.5f;
                    renderer.FillRect(Rect(textX + xStart, underlineY, xEnd - xStart, 1.5f), range.underlineColor);
                }
            }
        }

        // Draw IME marked-text underline — spans every visual line the
        // composing range intersects. Mirrors the selection-highlight loop
        // so line-wrapped compositions still underline correctly.
        if (drawMarked) {
            auto markedLines = textEngine.GetLineInfo(displayText, style, textWidth);
            for (size_t li = 0; li < markedLines.size(); li++) {
                const auto& line = markedLines[li];
                size_t lineEnd = (li + 1 < markedLines.size())
                    ? markedLines[li + 1].startIndex
                    : displayText.size();
                if (lineEnd <= markedDrawStart || line.startIndex >= markedDrawEnd) continue;

                float xStart = (markedDrawStart > line.startIndex)
                    ? textEngine.GetOffsetForIndex(displayText, style, textWidth, markedDrawStart)
                    : 0.0f;
                float xEnd = (markedDrawEnd < lineEnd)
                    ? textEngine.GetOffsetForIndex(displayText, style, textWidth, markedDrawEnd)
                    : textWidth;

                float underlineY = textY + line.originY + line.height - 1.5f;
                Rect uRect(textX + xStart, underlineY, xEnd - xStart, 1.5f);
                renderer.FillRect(uRect, _textColor);
            }
        }

        renderer.PopClip();

        // Draw cursor. During composition the caret is inside virtually-
        // inserted marked text, so ComputeCursorPosition2D takes the
        // already-injected displayText byte offset. Otherwise fall back to
        // GetCursorPosition2D, which handles the secure-entry bullet mapping.
        if (_focused && _cursorVisible) {
            auto cursorPos = drawMarked
                ? ComputeCursorPosition2D(displayText, effectiveCursor, textWidth)
                : GetCursorPosition2D(displayText, textWidth);
            float cursorDrawX = textX + cursorPos.x;
            float cursorDrawY = textY + cursorPos.y;
            float cursorHeight = cursorPos.lineHeight > 0 ? cursorPos.lineHeight : style.fontSize * 1.2f;

            // Only draw if cursor is within visible area
            if (cursorDrawY + cursorHeight > rect.y + _paddingVertical &&
                cursorDrawY < rect.y + rect.height - _paddingVertical) {
                Rect cursorRect(cursorDrawX, cursorDrawY, 1.5f, cursorHeight);
                Rect clipRect2(rect.x + _paddingHorizontal, rect.y + _paddingVertical, textWidth, textAreaHeight);
                renderer.PushClip(clipRect2);
                renderer.FillRect(cursorRect, _cursorColor);
                renderer.PopClip();
            }
        }
    } else {
        // Single-line rendering
        EnsureCursorVisible();

        // Vertically center text using the cap-mass-centered layout box.
        // Under the cap-mass-centered model (commit 1fb4f732), the engine
        // sizes the layout box so the cap visual centre coincides with the
        // box centre, and Draw() treats origin.y as the box top — it
        // internally shifts glyphs so the baseline lands at
        // (boxHeight + capHeight) / 2 from box top. Placing the measured
        // box at the rect's vertical centre therefore lands the cap-mass
        // centre at rect.y + rect.height / 2, regardless of font.
        //
        // The pre-refactor formula assumed Draw treats origin.y as the
        // ascent top and used `(rect.height - capHeight) / 2 - (ascent -
        // capHeight)` for textY. That worked only when `ascent - capHeight
        // >= descent` (symPad anchored on aboveCap); for fonts where
        // descent > ascent - capHeight (SF Pro at small sizes), the engine
        // shifts the texture down by `descent - (ascent - capHeight)`
        // relative to the old behaviour, dropping the rendered text below
        // the visual centre. Pinned by
        // `js/tests/text-input-cap-centering.test.tsx`.
        std::string measText = displayText.empty() ? _placeholder : displayText;
        bool measFallback = measText.empty();
        if (measText.empty()) measText = "Ag";
        TextMetrics tm = textEngine.Measure(measText, style, 0);
        float textHeight = tm.height > 0 ? tm.height : style.fontSize * 1.3f;

        // Horizontal text origin: honors _textAlign for fitting text, falls
        // back to the scroll-based left position when text overflows.
        float drawnWidth = measFallback ? 0.0f : tm.width;
        float textX = ComputeSingleLineTextOriginX(drawnWidth, rect);

        float textY = rect.y + (rect.height - textHeight) / 2.0f;

        // Caret X: during composition the caret lives inside the virtually-
        // inserted marked text, so we measure the prefix of the injected
        // displayText. Otherwise GetCursorXPosition reads the committed
        // _text/_cursorPosition (which also handles secure-entry masking).
        // textX already accounts for _textAlign and scroll, so prefix width
        // off textX gives the correct caret position in any alignment.
        float cursorX;
        if (drawMarked) {
            std::string prefix = displayText.substr(0, effectiveCursor);
            TextMetrics pm = textEngine.Measure(prefix, style, 0);
            cursorX = textX + pm.width;
        } else {
            cursorX = textX + GetCursorXPosition();
        }

        // Line box shared by selection highlight and caret — both draw at the
        // same height centered on the element so the caret visually matches
        // the selection rect when the cursor sits at one end of a selection.
        // Never taller than the field when the field holds the glyphs: a
        // fixed-height field (the inline layer rename, 24 px at 15 px) drew
        // its selection above and below itself.
        float lineBoxHeight = std::max(textHeight, std::min(SingleLineBoxHeight(textHeight, style.fontSize), rect.height));
        float lineBoxTop = rect.y + (rect.height - lineBoxHeight) / 2.0f;

        // Push clip rect. Vertical slack is derived from the line box so the
        // selection and caret are never clipped regardless of font size. Any
        // containing View with its own clip (overflow: hidden, rounded
        // corners, etc.) still enforces a hard outer ceiling so bleed stays
        // bounded when the parent is too short.
        float clipVSlack = std::max(0.0f, (lineBoxHeight - rect.height) / 2.0f);
        Rect clipRect(
            rect.x + _paddingHorizontal,
            rect.y - clipVSlack,
            textWidth,
            rect.height + clipVSlack * 2.0f
        );
        renderer.PushClip(clipRect);

        // Draw selection highlight. Suppressed while an IME composition is
        // active: the composing underline is the cue in that state, and
        // the selection offsets point into _text, which does not match
        // the marked-injected displayText anyway.
        if (HasSelection() && !drawMarked) {
            size_t selStart = std::min(_selectionStart, _selectionEnd);
            size_t selEnd = std::max(_selectionStart, _selectionEnd);

            float selStartX = textX;
            float selEndX = textX;

            if (selStart > 0) {
                std::string beforeSel = displayText.substr(0, selStart);
                if (_secureTextEntry) {
                    // Map byte position to display position
                    size_t cc = 0, p = 0;
                    while (p < selStart && p < _text.size()) { p = NextCharBoundary(p); cc++; }
                    beforeSel = displayText.substr(0, cc * 3);
                }
                TextMetrics m = textEngine.Measure(beforeSel, style, 0);
                selStartX += m.width;
            }

            std::string toEnd = displayText.substr(0, selEnd);
            if (_secureTextEntry) {
                size_t cc = 0, p = 0;
                while (p < selEnd && p < _text.size()) { p = NextCharBoundary(p); cc++; }
                toEnd = displayText.substr(0, cc * 3);
            }
            TextMetrics m = textEngine.Measure(toEnd, style, 0);
            selEndX += m.width;

            Rect selRect(selStartX, lineBoxTop, selEndX - selStartX, lineBoxHeight);
            renderer.FillRect(selRect, _selectionColor);
        }

        // Draw text or placeholder
        if (displayText.empty()) {
            if (!_placeholder.empty()) {
                style.color = _placeholderColor;
                textEngine.Draw(renderer, _placeholder, style, Point(textX, textY), 0);
            }
        } else {
            style.color = _textColor;
            textEngine.Draw(renderer, displayText, style, Point(textX, textY), 0);
        }

        // IME marked-text underline. Measured the same way as cursorX —
        // prefix width up to the marked range boundaries.
        if (drawMarked) {
            float underlineXStart = textEngine.Measure(displayText.substr(0, markedDrawStart), style, 0).width;
            float underlineXEnd = textEngine.Measure(displayText.substr(0, markedDrawEnd), style, 0).width;
            float underlineY = textY + textHeight - 1.5f;
            Rect uRect(textX + underlineXStart, underlineY, underlineXEnd - underlineXStart, 1.5f);
            renderer.FillRect(uRect, _textColor);
        }

        renderer.PopClip();

        // Draw cursor — height proportional to font size, centered on the
        // element independently of the text's optical centering. This matches
        // native macOS text field behavior and avoids the caret drifting when
        // the optical centering shifts the text draw origin.
        if (_focused && _cursorVisible) {
            float visibleLeft = rect.x + _paddingHorizontal;
            float visibleRight = rect.x + rect.width - _paddingHorizontal;
            if (cursorX >= visibleLeft && cursorX <= visibleRight) {
                float caretHeight = style.fontSize * 1.2f;
                float caretTop = rect.y + (rect.height - caretHeight) / 2.0f;
                Rect cursorRect(cursorX, caretTop, 1.5f, caretHeight);
                renderer.FillRect(cursorRect, _cursorColor);
            }
        }
    }

    // Render children
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }

    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
