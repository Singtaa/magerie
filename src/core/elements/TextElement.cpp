#include "elements/TextElement.h"
#include "renderer/RenderProfile.h"
#include "elements/TextSelectionHelpers.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include "input/PointerEvent.h"  // Modifier::IsCommandKey
#include <yoga/Yoga.h>
#include <chrono>

namespace magerie {

// Static member initialization
ITextEngine* TextElement::s_textEngine = nullptr;

// Box-local x where a single-line render begins. Draw routes non-left-aligned
// text through the engine's frame path, which positions the line inside the
// layout width; Measure-based x math (selection, segment pills, segment
// rects) must start from the same origin or highlights assume left alignment
// while the glyphs sit centered/right.
static float SingleLineAlignOffsetX(TextAlign align, float boxWidth, float textWidth) {
    if (align == TextAlign::Left || boxWidth <= 0.0f) return 0.0f;
    float free = boxWidth - textWidth;
    if (free <= 0.0f) return 0.0f;
    return (align == TextAlign::Center) ? free * 0.5f : free;
}

// Yoga measure function callback
static YGSize MeasureText(YGNodeConstRef node, float width, YGMeasureMode widthMode,
                          float height, YGMeasureMode heightMode) {
    YGSize size = {0, 0};

    TextElement* textElement = static_cast<TextElement*>(YGNodeGetContext(node));
    if (!textElement || !TextElement::s_textEngine) {
        return size;
    }

    TextStyle style;
    style.fontFamily = textElement->GetFontFamily();
    float fontSize = textElement->GetFontSize();
    style.fontSize = (fontSize == 0.0f && TextElement::s_textEngine)
        ? TextElement::s_textEngine->DefaultFontSizeFor(textElement->FollowsOsTextScale())
        : TextElement::s_textEngine->ScaleFor(textElement->FollowsOsTextScale(), fontSize);
    style.weight = textElement->GetFontWeight();
    style.fontStyle = textElement->GetFontStyle();
    style.letterSpacing = TextElement::s_textEngine->ScaleFor(textElement->FollowsOsTextScale(), textElement->GetLetterSpacing());
    style.lineHeight = TextElement::s_textEngine->ScaleFor(textElement->FollowsOsTextScale(), textElement->GetLineHeight());
    style.capTrim = textElement->GetTextBoxTrim();
    style.textAlign = textElement->GetTextAlign();

    int numberOfLines = textElement->GetNumberOfLines();

    // For single-line text (numberOfLines == 1), measure without wrapping
    // For multi-line text, pass maxWidth to enable wrapping
    float measureMaxWidth = (numberOfLines == 1) ? 0 : width;
    if (widthMode == YGMeasureModeUndefined) {
        measureMaxWidth = 0;  // No constraint
    }

    TextMetrics metrics = TextElement::s_textEngine->Measure(textElement->GetText(), style, measureMaxWidth);

    static bool s_debugMeasure = [] {
        const char* v = std::getenv("MAGERIE_MEASURE_DEBUG");
        return v && v[0] && v[0] != '0';
    }();
    if (s_debugMeasure) {
        fprintf(stderr, "[TextMeasure] \"%.20s\" capTrim=%d fs=%.2f -> h=%.4f w=%.4f\n",
            textElement->GetText().c_str(), (int)style.capTrim, style.fontSize, metrics.height, metrics.width);
    }

    // For single-line text with a width constraint, cap the returned width
    // This allows Yoga to shrink the element while render handles truncation
    if (numberOfLines == 1 && widthMode != YGMeasureModeUndefined && metrics.width > width) {
        size.width = width;
    } else {
        size.width = metrics.width;
    }
    size.height = metrics.height > 0 ? metrics.height : style.fontSize * 1.3f;

    // Quantize the height handed to YOGA up to the device-pixel grid (the
    // engine's Measure stays natural for every other caller - the Render
    // re-centering NEEDS the natural height to place the cap mass at the
    // rect centre). Yoga's text rounding (PixelGrid.cpp forceCeil) ceils
    // fractional text rects with a position-dependent phase, inflating a
    // 9.32pt capTrim box and a 15.30pt trim-none box by DIFFERENT amounts -
    // two texts flex-centered on one row could land with their rects (and
    // therefore their re-centered cap masses) up to 1px apart (ui-audit
    // TB5, user-reported: pill baselines sat 1px below their row labels).
    // Grid-aligned heights make Yoga's ceil a no-op, keep centering offsets
    // on-grid, and the re-centering absorbs the sub-pixel remainder.
    //
    // The grid is YOGA's (its point scale factor, set at startup), not the
    // text engine's content scale: that is the zoom-aware RASTER scale a
    // zoomed board raises, process-wide (#737). Quantizing to it put the
    // height on one grid and Yoga's rounding on another, so a 15 px label
    // measured 11 px at raster scale 1, 12 at 1.05, 11 at 1.3, and screen UI
    // made after a zoom shifted. Raster scale changes how glyphs draw, never
    // how big the box is.
    float gridScale = YGConfigGetPointScaleFactor(YGNodeGetConfig(const_cast<YGNodeRef>(node)));
    if (size.height > 0 && gridScale > 0.0f) {
        size.height = std::ceil(size.height * gridScale - 0.01f) / gridScale;
    }

    return size;
}

TextElement::TextElement() {
    SetupMeasureFunc();
}

void TextElement::SetupMeasureFunc() {
    if (_yogaNode) {
        YGNodeSetContext(_yogaNode, this);
        YGNodeSetMeasureFunc(_yogaNode, MeasureText);
    }
}

void TextElement::MarkDirty() {
    if (_yogaNode) {
        YGNodeMarkDirty(_yogaNode);
    }
    // The measure may land on the same rect, so the draw is marked here too:
    // a kept picture above this text redraws (#1116).
    MarkRenderDirty();
}

void TextElement::SetText(const std::string& text) {
    // Skip if text unchanged AND no segments/selection state to clear
    if (_text == text && _segments.empty()) return;
    _text = text;
    _segments.clear();  // Clear segments when text is set directly
    // Clear selection when text changes
    _selectionStart = _selectionEnd = 0;
    MarkDirty();
}

void TextElement::SetSegments(const std::vector<TextSegment>& segments) {
    _segments = segments;
    // Concatenate segment texts into _text for selection/hit testing/measurement
    _text.clear();
    for (const auto& seg : _segments) {
        _text += seg.text;
    }
    _selectionStart = _selectionEnd = 0;
    MarkDirty();
}

std::vector<Rect> TextElement::GetSegmentRects(size_t segIdx) const {
    std::vector<Rect> result;
    if (!s_textEngine || _segments.empty() || segIdx >= _segments.size()) return result;

    // Resolve segment byte range
    size_t segStart = 0;
    for (size_t i = 0; i < segIdx; i++) segStart += _segments[i].text.size();
    size_t segEnd = segStart + _segments[segIdx].text.size();
    if (segStart == segEnd) return result;

    const Rect& layoutRect = GetLayoutRect();
    TextStyle style = BuildTextStyle();
    const TextSegment& seg = _segments[segIdx];

    // Pill anchors on the layout box (capHeight when capTrim is on) — see
    // Render for the full rationale. Hit-target rects must match the painted
    // pill, so this mirrors Render's geometry exactly. Y origin is the
    // layout box top (= 0 in element-local coords).
    TextStyle capStyle = style;
    capStyle.capTrim = true;
    float capHeight = s_textEngine->Measure(_text, capStyle, 0).height;
    if (capHeight <= 0.0f) capHeight = style.fontSize * 0.7f;

    TextMetrics fullMetrics = s_textEngine->Measure(_text, style, 0);
    bool isMultiLine = (layoutRect.width > 0 && fullMetrics.width > layoutRect.width)
                       || _text.find('\n') != std::string::npos;

    // Helper: inflate the glyph rect by the segment's bg padding so the
    // returned rect matches the visible pill — callers placing a hit target
    // over the segment expect the same extent the user sees painted.
    auto pad = [&](float x, float y, float w, float h) {
        return Rect(x - seg.bgPaddingX, y - seg.bgPaddingY,
                    w + seg.bgPaddingX * 2.0f, h + seg.bgPaddingY * 2.0f);
    };

    if (!isMultiLine) {
        float alignX = SingleLineAlignOffsetX(_textAlign, layoutRect.width, fullMetrics.width);
        float startX = alignX;
        float endX = alignX;
        if (segStart > 0) {
            startX += s_textEngine->Measure(_text.substr(0, segStart), style, 0).width;
        }
        endX += s_textEngine->Measure(_text.substr(0, segEnd), style, 0).width;
        result.push_back(pad(startX, 0.0f, endX - startX, capHeight));
        return result;
    }

    std::vector<LineInfo> lines = s_textEngine->GetLineInfo(_text, style, layoutRect.width);
    for (const auto& line : lines) {
        if (line.endIndex <= segStart || line.startIndex >= segEnd) continue;
        bool startsHere = (segStart > line.startIndex && segStart < line.endIndex);
        bool endsHere = (segEnd > line.startIndex && segEnd < line.endIndex);
        float startX = line.originX;
        float endX = s_textEngine->GetOffsetForIndex(_text, style, layoutRect.width, line.endIndex);
        if (startsHere && endsHere) {
            startX = s_textEngine->GetOffsetForIndex(_text, style, layoutRect.width, segStart);
            endX = s_textEngine->GetOffsetForIndex(_text, style, layoutRect.width, segEnd);
        } else if (startsHere) {
            startX = s_textEngine->GetOffsetForIndex(_text, style, layoutRect.width, segStart);
        } else if (endsHere) {
            endX = s_textEngine->GetOffsetForIndex(_text, style, layoutRect.width, segEnd);
        }
        result.push_back(pad(startX, line.originY, endX - startX, line.height));
    }
    return result;
}

// The style setters below re-measure only on a real change: the reconciler
// re-applies a whole style object whenever any key in it changed, and an
// unchanged font must not cost a layout pass (#760).
void TextElement::SetFontFamily(const std::string& family) {
    if (_fontFamily == family) return;
    _fontFamily = family;
    MarkDirty();
}

void TextElement::SetFontSize(float size) {
    if (_fontSize == size) return;
    _fontSize = size;
    MarkDirty();
}

void TextElement::SetFontWeight(FontWeight weight) {
    if (_fontWeight == weight) return;
    _fontWeight = weight;
    MarkDirty();
}

void TextElement::SetFontStyle(FontStyle style) {
    if (_fontStyle == style) return;
    _fontStyle = style;
    MarkDirty();
}

void TextElement::SetLetterSpacing(float spacing) {
    if (_letterSpacing == spacing) return;
    _letterSpacing = spacing;
    MarkDirty();
}

void TextElement::SetLineHeight(float height) {
    if (_lineHeight == height) return;
    _lineHeight = height;
    MarkDirty();
}

void TextElement::SetTextDecoration(uint8_t decoration) {
    if (_textDecoration == decoration) return;
    _textDecoration = decoration;
    MarkDirty();
}

void TextElement::SetTextBoxTrim(bool trim) {
    if (_textBoxTrim == trim) return;
    _textBoxTrim = trim;
    MarkDirty();
}

void TextElement::SetTextAlign(TextAlign align) {
    if (_textAlign == align) return;
    _textAlign = align;
    MarkDirty();
}

void TextElement::SetNumberOfLines(int lines) {
    if (_numberOfLines == lines) return;
    _numberOfLines = lines;
    MarkDirty();
}

void TextElement::SetTextOverflow(TextOverflow overflow) {
    if (_textOverflow == overflow) return;
    _textOverflow = overflow;
    MarkDirty();
}

void TextElement::SetTextShadow(float offsetX, float offsetY, float blurRadius, const Color& color) {
    SetPainted(_textShadowEnabled, true);
    SetPainted(_textShadowOffsetX, offsetX);
    SetPainted(_textShadowOffsetY, offsetY);
    SetPainted(_textShadowBlurRadius, std::max(0.0f, blurRadius));
    SetPainted(_textShadowColor, color);
}

void TextElement::ClearTextShadow() {
    SetPainted(_textShadowEnabled, false);
    SetPainted(_textShadowOffsetX, 0.0f);
    SetPainted(_textShadowOffsetY, 0.0f);
    SetPainted(_textShadowBlurRadius, 0.0f);
    SetPainted(_textShadowColor, Color(0.0f, 0.0f, 0.0f, 1.0f));
}

TextStyle TextElement::BuildTextStyle() const {
    TextStyle style;
    style.fontFamily = _fontFamily;
    style.fontSize = (_fontSize == 0.0f && s_textEngine)
        ? s_textEngine->DefaultFontSizeFor(FollowsOsTextScale())
        : (s_textEngine ? s_textEngine->ScaleFor(FollowsOsTextScale(), _fontSize) : _fontSize);
    style.weight = _fontWeight;
    style.fontStyle = _fontStyle;
    style.color = _textColor;
    style.numberOfLines = _numberOfLines;
    style.overflow = (_textOverflow == TextOverflow::Ellipsis)
        ? TextOverflowMode::Ellipsis
        : TextOverflowMode::Clip;
    style.letterSpacing = s_textEngine ? s_textEngine->ScaleFor(FollowsOsTextScale(), _letterSpacing) : _letterSpacing;
    style.lineHeight = s_textEngine ? s_textEngine->ScaleFor(FollowsOsTextScale(), _lineHeight) : _lineHeight;
    style.textDecoration = _textDecoration;
    style.capTrim = _textBoxTrim;
    style.textAlign = _textAlign;
    return style;
}

size_t TextElement::PositionFromPoint(float x, float y) const {
    if (!s_textEngine || _text.empty()) return 0;

    const Rect& rect = GetLayoutRect();
    float relX = x - rect.x;
    float relY = y - rect.y;

    TextStyle style = BuildTextStyle();
    TextHitResult hit = s_textEngine->HitTest(_text, style, rect.width, relX, relY);
    return hit.charIndex;
}

void TextElement::HandleSelectClick(float x, float y) {
    if (!_selectable) return;
    MarkRenderDirty();  // the selection is drawn (#1116)

    auto now = std::chrono::high_resolution_clock::now();
    double currentTimeMs = std::chrono::duration<double, std::milli>(now.time_since_epoch()).count();

    if (currentTimeMs - _lastClickTime < TextSelection::DOUBLE_CLICK_THRESHOLD_MS) {
        _clickCount++;
        if (_clickCount > 3) _clickCount = 1;
    } else {
        _clickCount = 1;
    }
    _lastClickTime = currentTimeMs;

    size_t clickPos = PositionFromPoint(x, y);

    if (_clickCount >= 3) {
        // Triple click: select line, drag will extend by lines.
        // For single-line Text the line range == whole text, matching prior select-all.
        size_t lineStart, lineEnd;
        TextSelection::LineRangeAt(_text, clickPos, lineStart, lineEnd);
        _selectionStart = lineStart;
        _selectionEnd = lineEnd;
        _selectionMode = SelectionMode::Line;
        _selectionAnchorStart = lineStart;
        _selectionAnchorEnd = lineEnd;
    } else if (_clickCount == 2) {
        // Double click: select word, drag will extend by words
        TextSelection::SelectWordAt(_text, clickPos, _selectionStart, _selectionEnd);
        _selectionMode = SelectionMode::Word;
        _selectionAnchorStart = _selectionStart;
        _selectionAnchorEnd = _selectionEnd;
    } else {
        // Single click: position cursor
        _selectionStart = _selectionEnd = clickPos;
        _selectionMode = SelectionMode::Char;
        _selectionAnchorStart = clickPos;
        _selectionAnchorEnd = clickPos;
    }
}

void TextElement::HandleSelectDragStart(float x, float y) {
    if (!_selectable) return;
    _isDragging = true;
    _dragAnchor = PositionFromPoint(x, y);
    // _selectionMode and _selectionAnchorStart/End were established by HandleSelectClick,
    // which the JS layer always calls just before HandleSelectDragStart.
}

void TextElement::HandleSelectDragMove(float x, float y) {
    if (!_selectable || !_isDragging) return;
    MarkRenderDirty();  // the selection is drawn (#1116)
    size_t currentPos = PositionFromPoint(x, y);

    if (_selectionMode == SelectionMode::Char) {
        if (currentPos < _dragAnchor) {
            _selectionStart = currentPos;
            _selectionEnd = _dragAnchor;
        } else {
            _selectionStart = _dragAnchor;
            _selectionEnd = currentPos;
        }
    } else {
        size_t curStart, curEnd;
        if (_selectionMode == SelectionMode::Word) {
            TextSelection::SelectWordAt(_text, currentPos, curStart, curEnd);
        } else {
            TextSelection::LineRangeAt(_text, currentPos, curStart, curEnd);
        }
        if (curStart >= _selectionAnchorEnd) {
            // Forward
            _selectionStart = _selectionAnchorStart;
            _selectionEnd = curEnd;
        } else if (curEnd <= _selectionAnchorStart) {
            // Backward
            _selectionStart = curStart;
            _selectionEnd = _selectionAnchorEnd;
        } else {
            // Inside anchor — keep anchor selected
            _selectionStart = _selectionAnchorStart;
            _selectionEnd = _selectionAnchorEnd;
        }
    }
}

void TextElement::HandleSelectDragEnd() {
    _isDragging = false;
}

std::string TextElement::GetSelectedText() const {
    if (_selectionStart == _selectionEnd) return "";
    size_t start = std::min(_selectionStart, _selectionEnd);
    size_t end = std::max(_selectionStart, _selectionEnd);
    if (end > _text.size()) end = _text.size();
    return _text.substr(start, end - start);
}

void TextElement::SelectAll() {
    MarkRenderDirty();  // the selection is drawn (#1116)
    _selectionStart = 0;
    _selectionEnd = _text.size();
}

void TextElement::HandleSelectKeyDown(const std::string& key, uint32_t modifiers) {
    if (!_selectable) return;

    // Platform command modifier: Cmd on macOS, Ctrl on Windows.
    bool cmd = Modifier::IsCommandKey(modifiers);

    if (key == "a" && cmd) {
        SelectAll();
    }
    // Cmd+C is handled at the JS/clipboard level since we don't have clipboard access here
}

void TextElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Text);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    // Push this element's opacity (affects this element and all children)
    renderer.PushOpacity(_opacity);

    const Rect& rect = GetLayoutRect();

    // Push transform for this element (pass full rect for transform origin)
    renderer.PushTransform(_transform, rect);

    if (!_text.empty()) {
        TextStyle style = BuildTextStyle();

        // Draw origin = layout rect top-left, plus a re-centering shift so
        // the cap-mass stays at the rect's vertical centre even when Yoga
        // rounds the rect taller than our measured box. Yoga's pixel-grid
        // text rounding (PixelGrid.cpp `forceCeil` branch) deliberately
        // ceils the bottom of text rects to avoid truncation, so a measured
        // 10.5px box can end up as a 12px rect — the extra 1.5px lands below
        // the baseline because the engine anchors the cap-mass to its
        // measured box, not Yoga's rounded one. Re-centering here keeps the
        // visible glyph centred regardless of Yoga rounding. Equals zero
        // when rect.height == measure.height.
        Point drawOrigin(rect.x, rect.y);
        TextMetrics layoutMetrics = textEngine.Measure(_text, style, rect.width);
        if (layoutMetrics.height > 0.0f && rect.height > layoutMetrics.height + 0.01f) {
            drawOrigin.y += (rect.height - layoutMetrics.height) * 0.5f;
        }

        // Skip the GLYPH draws when they cannot reach the target (#679).
        // Beyond the draw work: on CoreText every glyph drawn is packed into
        // one shared atlas in first-request order, and a glyph does not sample
        // bit-identically in every atlas cell - so hidden debug-state Text
        // parked at left:-9999 was an invisible input to VISIBLE text (#673).
        // The extent is deliberately generous: the layout rect unioned with
        // the measured box (text can overflow a fixed-height box), one font
        // size of padding for glyph overhang, italics and AA, and the shadow's
        // offset plus twice its blur (its compositing layer's own expansion).
        // Decided per render from live transform/clip state, so text moved
        // back into view draws on its first visible frame.
        bool glyphsCulled = false;
        {
            float minX = std::min(rect.x, drawOrigin.x);
            float minY = std::min(rect.y, drawOrigin.y);
            float maxX = std::max(rect.x + rect.width, drawOrigin.x + layoutMetrics.width);
            float maxY = std::max(rect.y + rect.height, drawOrigin.y + layoutMetrics.height);
            if (_textShadowEnabled) {
                float expand = _textShadowBlurRadius * 2.0f;
                minX = std::min(minX, minX + _textShadowOffsetX) - expand;
                minY = std::min(minY, minY + _textShadowOffsetY) - expand;
                maxX = std::max(maxX, maxX + _textShadowOffsetX) + expand;
                maxY = std::max(maxY, maxY + _textShadowOffsetY) + expand;
            }
            const float pad = std::max(style.fontSize, 1.0f);
            Rect extent(minX - pad, minY - pad, (maxX - minX) + pad * 2.0f, (maxY - minY) + pad * 2.0f);
            glyphsCulled = renderer.IsRectOutsideDrawArea(extent);
        }

        // Per-segment background fills — painted before glyphs (and before
        // selection highlight, so a selection still reads on top of any
        // segment hover pill). Uses the same line-aware rect math that the
        // selection highlight branch below uses.
        if (!_segments.empty()) {
            bool anyBg = false;
            for (const auto& seg : _segments) {
                if (seg.hasBackgroundColor) { anyBg = true; break; }
            }
            if (anyBg) {
                TextMetrics fullMetrics = textEngine.Measure(_text, style, 0);
                // Two bg edge models, picked per-segment via seg.bgEdge:
                //
                // Extent (default): bg height = layout box height. Pill
                // brackets the layout box (cap-centered) with bgPaddingY.
                //
                // CapAlphabetic: bg spans cap line to baseline (true
                // capHeight from font metrics), positioned at the actual
                // cap-line Y in the layout box. Reads optically centred on
                // the visible letter mass. Mirrors CSS text-box-edge: cap
                // alphabetic. Use for chip-like inline highlights (LinkPill,
                // username pill, mention chips) where you want the bg to
                // hug the letter mass instead of the box.
                FontMetrics fm = textEngine.GetFontMetrics(style);
                // Cap-line offset from layout-box top under the cap-centered
                // model: symPad (natural), (lineHeight-capHeight)/2 (explicit),
                // or 0 (textBoxTrim:"cap"). Engine returns this directly.
                float capLineOffsetInBox = textEngine.GetSingleLineHalfLeadingOffset(style);
                float trueCapHeight = fm.capHeight > 0.0f ? fm.capHeight : style.fontSize * 0.7f;
                float layoutBoxHeight = fullMetrics.height > 0.0f
                    ? fullMetrics.height
                    : trueCapHeight + std::max(fm.ascent - trueCapHeight, fm.descent) * 2.0f;
                bool isMultiLine = (rect.width > 0 && fullMetrics.width > rect.width)
                                   || _text.find('\n') != std::string::npos;
                std::vector<LineInfo> lines;
                if (isMultiLine) {
                    lines = textEngine.GetLineInfo(_text, style, rect.width);
                }
                size_t segStart = 0;
                for (const auto& seg : _segments) {
                    size_t segEnd = segStart + seg.text.size();
                    if (!seg.hasBackgroundColor || seg.text.empty()) {
                        segStart = segEnd;
                        continue;
                    }
                    // Pick edge-model-specific Y offset and height for one
                    // line of bg. Caller passes the line's TOP Y (lineTopY).
                    auto edgeRectForLine = [&](float lineTopY, float lineHeightSlot) -> std::pair<float, float> {
                        if (seg.bgEdge == BackgroundEdge::CapAlphabetic) {
                            return { lineTopY + capLineOffsetInBox, trueCapHeight };
                        }
                        // Extent on a NATURAL trim-none box: paint the
                        // ascent..descent band (the font's line box), not the
                        // symPad-inflated layout box. The cap-centered box
                        // pools its slack ABOVE the ascenders, so a
                        // box-height pill read visually top-padded around
                        // lowercase strings (~5.4px above the x-height body
                        // vs ~3px below the baseline at fs 13; ui-audit TB5,
                        // user-reported). The ascent band reads balanced
                        // (~3.9 vs ~3.0) and still contains the descender.
                        // Explicit-lineHeight and capTrim keep the slot
                        // semantics (row-rhythm pills, cap chips).
                        if (!style.capTrim && style.lineHeight <= 0.0f && fm.ascent > 0.0f) {
                            float baselineFromTop = capLineOffsetInBox + trueCapHeight;
                            float bandTop = baselineFromTop - fm.ascent;
                            if (bandTop < 0.0f) bandTop = 0.0f;
                            return { lineTopY + bandTop, fm.ascent + fm.descent };
                        }
                        return { lineTopY, lineHeightSlot };
                    };
                    auto emitBg = [&](float x, float y, float w, float h) {
                        // Inflate by per-segment padding so the bg reads as a
                        // pill around the chosen edge model rather than
                        // hugging it.
                        Rect bgRect(x - seg.bgPaddingX, y - seg.bgPaddingY,
                                    w + seg.bgPaddingX * 2.0f, h + seg.bgPaddingY * 2.0f);
                        if (seg.bgRadius > 0.0f) {
                            renderer.FillRoundedRect(bgRect, seg.bgRadius, seg.backgroundColor);
                        } else {
                            renderer.FillRect(bgRect, seg.backgroundColor);
                        }
                    };
                    if (!isMultiLine) {
                        float alignX = SingleLineAlignOffsetX(_textAlign, rect.width, fullMetrics.width);
                        float startX = drawOrigin.x + alignX;
                        float endX = drawOrigin.x + alignX;
                        if (segStart > 0) {
                            TextMetrics m = textEngine.Measure(_text.substr(0, segStart), style, 0);
                            startX += m.width;
                        }
                        TextMetrics m = textEngine.Measure(_text.substr(0, segEnd), style, 0);
                        endX += m.width;
                        auto [bgY, bgH] = edgeRectForLine(rect.y, layoutBoxHeight);
                        emitBg(startX, bgY, endX - startX, bgH);
                    } else {
                        for (const auto& line : lines) {
                            if (line.endIndex <= segStart || line.startIndex >= segEnd) continue;
                            bool startsHere = (segStart > line.startIndex && segStart < line.endIndex);
                            bool endsHere = (segEnd > line.startIndex && segEnd < line.endIndex);
                            float startX = line.originX;
                            float endX = textEngine.GetOffsetForIndex(_text, style, rect.width, line.endIndex);
                            if (startsHere && endsHere) {
                                startX = textEngine.GetOffsetForIndex(_text, style, rect.width, segStart);
                                endX = textEngine.GetOffsetForIndex(_text, style, rect.width, segEnd);
                            } else if (startsHere) {
                                startX = textEngine.GetOffsetForIndex(_text, style, rect.width, segStart);
                            } else if (endsHere) {
                                endX = textEngine.GetOffsetForIndex(_text, style, rect.width, segEnd);
                            }
                            auto [bgY, bgH] = edgeRectForLine(drawOrigin.y + line.originY, line.height);
                            emitBg(drawOrigin.x + startX, bgY, endX - startX, bgH);
                        }
                    }
                    segStart = segEnd;
                }
            }
        }

        // Draw selection highlight behind text (using drawOrigin so highlights align with glyphs)
        if (_selectable && HasSelection()) {
            size_t selStart = std::min(_selectionStart, _selectionEnd);
            size_t selEnd = std::max(_selectionStart, _selectionEnd);

            // Check if text wraps to multiple lines (width overflow OR hard
            // newlines — matching the segment-bg branch and GetSegmentRects)
            TextMetrics fullMetrics = textEngine.Measure(_text, style, 0);
            bool isMultiLine = (rect.width > 0 && fullMetrics.width > rect.width)
                               || _text.find('\n') != std::string::npos;

            if (!isMultiLine) {
                // Single-line: use Measure() on substrings for consistency with Draw()
                float alignX = SingleLineAlignOffsetX(_textAlign, rect.width, fullMetrics.width);
                float selStartX = drawOrigin.x + alignX;
                float selEndX = drawOrigin.x + alignX;

                if (selStart > 0) {
                    TextMetrics m = textEngine.Measure(_text.substr(0, selStart), style, 0);
                    selStartX += m.width;
                }
                TextMetrics m = textEngine.Measure(_text.substr(0, selEnd), style, 0);
                selEndX += m.width;

                float lineHeight = fullMetrics.height > 0 ? fullMetrics.height : style.fontSize * 1.3f;
                Rect selRect(selStartX, drawOrigin.y, selEndX - selStartX, lineHeight);
                renderer.FillRect(selRect, _selectionColor);
            } else {
                // Multi-line: compute per-line selection rects
                // Avoid calling GetOffsetForIndex at line boundaries (ambiguous between
                // end-of-previous-line and start-of-next-line). Instead handle first/middle/last
                // selected lines separately.
                std::vector<LineInfo> lines = textEngine.GetLineInfo(_text, style, rect.width);

                for (const auto& line : lines) {
                    if (line.endIndex <= selStart || line.startIndex >= selEnd) continue;

                    bool selStartsOnThisLine = (selStart > line.startIndex && selStart < line.endIndex);
                    bool selEndsOnThisLine = (selEnd > line.startIndex && selEnd < line.endIndex);

                    // Fully-selected lines highlight from the line's own left
                    // edge (originX handles center/right alignment) to its end.
                    float startX = line.originX;
                    // Default endX = end of the line's glyphs (box-absolute)
                    float endX = textEngine.GetOffsetForIndex(_text, style, rect.width, line.endIndex);

                    if (selStartsOnThisLine && selEndsOnThisLine) {
                        // Selection starts and ends on this line
                        startX = textEngine.GetOffsetForIndex(_text, style, rect.width, selStart);
                        endX = textEngine.GetOffsetForIndex(_text, style, rect.width, selEnd);
                    } else if (selStartsOnThisLine) {
                        // First selected line: highlight from selStart to end of line
                        startX = textEngine.GetOffsetForIndex(_text, style, rect.width, selStart);
                    } else if (selEndsOnThisLine) {
                        // Last selected line: highlight from start of line to selEnd
                        endX = textEngine.GetOffsetForIndex(_text, style, rect.width, selEnd);
                    }
                    // else: fully selected middle line, endX = line text width (set above)

                    Rect selRect(drawOrigin.x + startX, drawOrigin.y + line.originY, endX - startX, line.height);
                    renderer.FillRect(selRect, _selectionColor);
                }
            }
        }

        // Draw text shadow (before main text so it renders behind)
        if (_textShadowEnabled && !glyphsCulled) {
            Point shadowOrigin(drawOrigin.x + _textShadowOffsetX, drawOrigin.y + _textShadowOffsetY);
            TextStyle shadowStyle = style;
            shadowStyle.color = _textShadowColor;

            // For segments: override all segment colors with the shadow color
            std::vector<TextSegment> shadowSegments;
            if (!_segments.empty()) {
                shadowSegments = _segments;
                for (auto& seg : shadowSegments) {
                    seg.color = _textShadowColor;
                }
            }

            if (_textShadowBlurRadius > 0.0f) {
                // Use compositing layer for Gaussian blur on the shadow
                float expand = _textShadowBlurRadius * 2.0f;
                float minX = std::min(rect.x, rect.x + _textShadowOffsetX) - expand;
                float minY = std::min(rect.y, rect.y + _textShadowOffsetY) - expand;
                float maxX = std::max(rect.x + rect.width, rect.x + rect.width + _textShadowOffsetX) + expand;
                float maxY = std::max(rect.y + rect.height, rect.y + rect.height + _textShadowOffsetY) + expand;
                Rect shadowBounds(minX, minY, maxX - minX, maxY - minY);

                IRenderer::CompositingLayerSpec shadowLayer;
                shadowLayer.bounds = shadowBounds;
                shadowLayer.blurRadius = _textShadowBlurRadius;
                renderer.PushCompositingLayer(shadowLayer);
                if (!shadowSegments.empty()) {
                    textEngine.Draw(renderer, _text, shadowStyle, shadowSegments, shadowOrigin, rect.width);
                } else {
                    textEngine.Draw(renderer, _text, shadowStyle, shadowOrigin, rect.width);
                }
                renderer.PopCompositingLayer();
            } else {
                // Hard shadow — no blur, just draw at offset
                if (!shadowSegments.empty()) {
                    textEngine.Draw(renderer, _text, shadowStyle, shadowSegments, shadowOrigin, rect.width);
                } else {
                    textEngine.Draw(renderer, _text, shadowStyle, shadowOrigin, rect.width);
                }
            }
        }

        // Draw main text
        if (glyphsCulled) {
            // nothing on the target: no raster, no atlas insert
        } else if (!_segments.empty()) {
            textEngine.Draw(renderer, _text, style, _segments, drawOrigin, rect.width);
        } else {
            textEngine.Draw(renderer, _text, style, drawOrigin, rect.width);
        }
    }

    // Render children (text elements typically don't have children, but for consistency)
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }

    // Pop transform after rendering this element and children
    renderer.PopTransform();

    // Pop opacity after rendering this element and children
    renderer.PopOpacity();
}

} // namespace magerie
