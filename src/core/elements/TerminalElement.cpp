#include "elements/TerminalElement.h"
#include "renderer/RenderProfile.h"

#include "clipboard/Clipboard.h"
#include "elements/TextElement.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>

namespace magerie {

TerminalEngine* TerminalElement::s_terminalEngine = nullptr;
std::function<void(Element*, bool)> TerminalElement::s_captureHook;
std::function<void()> TerminalElement::s_repaintHook;

namespace {
// The terminal's default background. Matches the session default bg set in
// TerminalEngine.cpp so the element's frame and cell backgrounds are seamless.
const Color kTerminalBg(16.0f / 255.0f, 16.0f / 255.0f, 20.0f / 255.0f, 1.0f);
const Color kCursorOverlay(1.0f, 1.0f, 1.0f, 0.35f);
constexpr float kPadding = 6.0f;
} // namespace

TerminalElement::TerminalElement() {
    SetFocusable(true);
    // Native interaction handlers. These occupy the element's pointer/scroll
    // handler slots — JSX must never set pointer props on <magerie-terminal>
    // (they would overwrite these); wrap the element in a View instead.
    SetOnPointerDown([this](PointerEvent& e) { HandlePointerDown(e); });
    SetOnPointerMove([this](PointerEvent& e) { HandlePointerMove(e); });
    SetOnPointerUp([this](PointerEvent& e) { HandlePointerUp(e); });
    SetOnScroll([this](float dx, float dy) { return HandleScroll(dx, dy); });
}

void TerminalElement::SetFontSize(float size) {
    if (size > 0.0f) SetPainted(_fontSize, size);
}

// Map a screen-space point to a grid cell through the element's world
// transform (board zoom/pan makes screen != layout space).
bool TerminalElement::CellFromScreen(float screenX, float screenY, int& outRow, int& outCol) {
    if (_cellW <= 0.0f || _cellH <= 0.0f) return false;
    Mat3 inv = GetWorldTransform().Inverse();
    Point local = inv.Transform(Point(screenX, screenY));
    const Rect& rect = GetLayoutRect();
    float x = local.x - rect.x - 6.0f;  // kPadding
    float y = local.y - rect.y - 6.0f;
    outCol = (int)std::floor(x / _cellW);
    outRow = (int)std::floor(y / _cellH);
    TerminalStatus status;
    if (s_terminalEngine && s_terminalEngine->GetStatus(_sessionId, status)) {
        outCol = std::min(std::max(outCol, 0), status.cols - 1);
        outRow = std::min(std::max(outRow, 0), status.rows - 1);
    } else {
        outCol = std::max(outCol, 0);
        outRow = std::max(outRow, 0);
    }
    return true;
}

void TerminalElement::HandlePointerDown(PointerEvent& e) {
    if (!s_terminalEngine || _sessionId.empty() || e.button > 2) return;
    int row = 0, col = 0;
    if (!CellFromScreen(e.x, e.y, row, col)) return;

    // Mouse reporting (#561 P4): while the app requested a mouse mode, the
    // pointer belongs to the app (button 0/1/2 -> vterm 1/2/3). Shift held
    // = local selection escape hatch (iTerm2 convention).
    if (s_terminalEngine->GetMouseMode(_sessionId) > 0 && !e.ShiftKey()) {
        _mouseReporting = true;
        s_terminalEngine->MouseButton(_sessionId, row, col, e.button + 1, true, e.modifiers);
        if (s_captureHook) s_captureHook(this, true);
        return;
    }
    if (e.button != 0) return;

    _selecting = true;
    _hasSelection = false;
    _selAnchorRow = _selHeadRow = row;
    _selAnchorCol = _selHeadCol = col;
    if (s_captureHook) s_captureHook(this, true);
    RequestRepaint();
    // Deliberately no StopPropagation: the JSX wrapper still selects the node.
}

void TerminalElement::HandlePointerMove(PointerEvent& e) {
    int row = 0, col = 0;
    if (_mouseReporting) {
        if (CellFromScreen(e.x, e.y, row, col)) {
            s_terminalEngine->MouseMove(_sessionId, row, col, e.modifiers);
        }
        return;
    }
    // All-motion mode (3) wants unpressed moves too.
    if (!_selecting && s_terminalEngine && !_sessionId.empty() &&
        s_terminalEngine->GetMouseMode(_sessionId) == 3) {
        if (CellFromScreen(e.x, e.y, row, col)) {
            s_terminalEngine->MouseMove(_sessionId, row, col, e.modifiers);
        }
        return;
    }
    if (!_selecting) return;
    if (!CellFromScreen(e.x, e.y, row, col)) return;
    if (row != _selHeadRow || col != _selHeadCol) {
        _selHeadRow = row;
        _selHeadCol = col;
        _hasSelection = true;
        RequestRepaint();
    }
}

void TerminalElement::HandlePointerUp(PointerEvent& e) {
    if (_mouseReporting) {
        _mouseReporting = false;
        int row = 0, col = 0;
        if (CellFromScreen(e.x, e.y, row, col)) {
            s_terminalEngine->MouseButton(_sessionId, row, col, e.button + 1, false, e.modifiers);
        }
        if (s_captureHook) s_captureHook(this, false);
        return;
    }
    if (!_selecting) return;
    _selecting = false;
    _hasSelection = _selAnchorRow != _selHeadRow || _selAnchorCol != _selHeadCol;
    if (s_captureHook) s_captureHook(this, false);
    RequestRepaint();
}

bool TerminalElement::HandleScroll(float deltaX, float deltaY) {
    (void)deltaX;
    if (!s_terminalEngine || _sessionId.empty()) return false;
    float cellH = _cellH > 0.0f ? _cellH : 16.0f;

    // Mouse-reporting apps get real wheel events (vterm buttons 4/5).
    if (s_terminalEngine->GetMouseMode(_sessionId) > 0) {
        _scrollAccum += deltaY;
        int lines = (int)(_scrollAccum / cellH);
        if (lines != 0) {
            _scrollAccum -= lines * cellH;
            // Wheel target cell: use the last known selection head as an
            // approximation is wrong - report at the CURRENT pointer cell.
            // Scroll events don't carry x/y here, so report at the cursor
            // cell (apps treat wheel as positionless in practice).
            int row = 0, col = 0;
            bool vis = false;
            s_terminalEngine->GetCursor(_sessionId, row, col, vis);
            int button = lines > 0 ? 4 : 5;
            for (int i = 0; i < std::abs(lines); i++) {
                s_terminalEngine->MouseButton(_sessionId, row, col, button, true, 0);
            }
        }
        return true;
    }

    // Alt screen (htop/vim): no scrollback exists — translate the wheel into
    // arrow keys, the standard terminal fallback without mouse reporting.
    if (s_terminalEngine->IsAltScreen(_sessionId)) {
        _scrollAccum += deltaY;
        int lines = (int)(_scrollAccum / cellH);
        if (lines != 0) {
            _scrollAccum -= lines * cellH;
            KeyboardEvent ev;
            ev.type = KeyEventType::Down;
            ev.key = lines > 0 ? "ArrowUp" : "ArrowDown";
            ev.code = ev.key;
            for (int i = 0; i < std::abs(lines); i++) {
                s_terminalEngine->KeyInput(_sessionId, ev);
            }
        }
        return true;  // fullscreen apps own the wheel over the terminal
    }

    // Scrollback: deltaY > 0 = toward history (matches ScrollView's
    // "swipe toward the top of the document" direction).
    _scrollAccum += deltaY;
    int rows = (int)(_scrollAccum / cellH);
    bool consumed = s_terminalEngine->GetScrollOffset(_sessionId) > 0;
    if (rows != 0) {
        _scrollAccum -= rows * cellH;
        if (s_terminalEngine->ScrollBy(_sessionId, rows)) {
            consumed = true;
            RequestRepaint();
        }
    }
    return consumed;
}

void TerminalElement::CopySelection() {
    if (!_hasSelection || !s_terminalEngine || _sessionId.empty()) return;
    int r0 = _selAnchorRow, c0 = _selAnchorCol, r1 = _selHeadRow, c1 = _selHeadCol;
    if (r1 < r0 || (r1 == r0 && c1 < c0)) {
        std::swap(r0, r1);
        std::swap(c0, c1);
    }
    std::string text = s_terminalEngine->GetTextRange(_sessionId, r0, c0, r1, c1);
    if (!text.empty()) GetClipboard().SetText(text);
}

TextStyle TerminalElement::RunStyle(const TerminalRun& run) const {
    TextStyle style;
    style.fontFamily = "monospace";  // engine alias: Menlo (mac) / Consolas (win)
    style.fontSize = _fontSize;
    style.weight = run.bold ? FontWeight::Bold : FontWeight::Regular;
    style.fontStyle = run.italic ? FontStyle::Italic : FontStyle::Normal;
    style.color = run.fg;
    // Explicit lineHeight = cell height: the engine cap-centres the run in the
    // lineHeight slot in both trim modes,
    // so every row shares identical vertical placement.
    style.lineHeight = _cellH;
    // Pin the horizontal pitch to the cell the run is positioned with. Runs
    // are placed at startCol * _cellW, so glyphs INSIDE a run must advance at
    // exactly _cellW or the error compounds across the run (#561: DirectWrite
    // ceils Consolas' 7.2px advance to the 8px cell, so column 24 painted
    // ~2.4 cells left of its grid position). No-op on CoreText, whose
    // measured advance already IS the draw pitch.
    style.monospaceCellWidth = _cellW;
    style.numberOfLines = 1;
    style.textDecoration = (uint8_t)((run.underline ? 1 : 0) | (run.strikethrough ? 2 : 0));
    return style;
}

void TerminalElement::EnsureMetrics(ITextEngine& textEngine) {
    float scale = textEngine.GetContentScale();
    if (_fontSize == _metricsForFontSize && scale == _metricsForScale && _cellW > 0.0f) return;

    TextStyle style;
    style.fontFamily = "monospace";
    style.fontSize = _fontSize;

    FontMetrics fm = textEngine.GetFontMetrics(style);
    // Line stride per the FontMetrics contract: ascent + descent + leading.
    _cellH = std::ceil(fm.ascent + fm.descent + fm.leading);
    _ascent = fm.ascent;
    // Cell width = advance of "0" (the CSS `ch` convention, and what Windows
    // Terminal derives its grid from). Monospace makes it every cell's width.
    _cellW = textEngine.Measure("0", style, 0.0f).width;
    if (_cellW <= 0.0f) _cellW = _fontSize * 0.6f;
    if (_cellH <= 0.0f) _cellH = _fontSize * 1.3f;

    _metricsForFontSize = _fontSize;
    _metricsForScale = scale;
}

bool TerminalElement::GetCellSize(float& outW, float& outH) {
    ITextEngine* engine = TextElement::GetTextEngine();
    if (!engine) return false;
    EnsureMetrics(*engine);
    outW = _cellW;
    outH = _cellH;
    return true;
}

void TerminalElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Terminal);
    if (_hidden) return;
    const Rect& rect = GetLayoutRect();
    if (rect.width <= 0.0f || rect.height <= 0.0f) return;

    // The element's own frame background (also covers the not-running state).
    renderer.FillRect(rect, kTerminalBg);

    if (!s_terminalEngine || _sessionId.empty()) return;
    TerminalStatus status;
    if (!s_terminalEngine->GetStatus(_sessionId, status)) return;

    EnsureMetrics(textEngine);
    if (_cellW <= 0.0f || _cellH <= 0.0f) return;

    // Rows that actually fit; a session mid-resize may briefly disagree with
    // the element size, so clamp instead of trusting either side alone.
    int fitRows = (int)std::floor((rect.height - 2.0f * kPadding) / _cellH);
    int rows = std::min(status.rows, std::max(0, fitRows));
    float originX = rect.x + kPadding;
    float originY = rect.y + kPadding;

    if ((int)_rowScratch.size() < rows) _rowScratch.resize(rows);

    // Fetch all rows once, then paint in two passes: interleaving background
    // quads with glyph quads would flush the textured batch per run.
    for (int row = 0; row < rows; row++) {
        s_terminalEngine->GetRowRuns(_sessionId, row, _rowScratch[row]);
    }

    // Pass 1: cell background runs (skip the ones matching the frame bg).
    for (int row = 0; row < rows; row++) {
        float y = originY + row * _cellH;
        for (const auto& run : _rowScratch[row]) {
            if (run.bg.r == kTerminalBg.r && run.bg.g == kTerminalBg.g &&
                run.bg.b == kTerminalBg.b) {
                continue;
            }
            Rect bgRect(originX + run.startCol * _cellW, y,
                        run.widthCols * _cellW, _cellH);
            renderer.FillRect(bgRect, run.bg);
        }
    }

    // Pass 2: glyph runs (atlas-batched on macOS). DrawMonospaceCells pins
    // every cluster to its grid column - a plain Draw advances at the font's
    // natural pitch and drifts wherever that differs from the cell (mixed
    // CJK/fallback content on both platforms, the Measure ceil on Windows).
    for (int row = 0; row < rows; row++) {
        float y = originY + row * _cellH;
        for (const auto& run : _rowScratch[row]) {
            if (run.text.empty()) continue;
            // Skip all-blank runs cheaply (common: line tails).
            if (run.text.find_first_not_of(' ') == std::string::npos) continue;
            textEngine.DrawMonospaceCells(renderer, run.text,
                                          run.clusterBytes.data(), run.clusterCells.data(),
                                          run.clusterBytes.size(), RunStyle(run),
                                          Point(originX + run.startCol * _cellW, y), _cellW);
        }
    }

    // Selection overlay: translucent band per selected row (viewport rows).
    if (_hasSelection || _selecting) {
        int r0 = _selAnchorRow, c0 = _selAnchorCol, r1 = _selHeadRow, c1 = _selHeadCol;
        if (r1 < r0 || (r1 == r0 && c1 < c0)) {
            std::swap(r0, r1);
            std::swap(c0, c1);
        }
        const Color selColor(0.42f, 0.6f, 1.0f, 0.28f);
        for (int row = std::max(0, r0); row <= std::min(r1, rows - 1); row++) {
            int colStart = (row == r0) ? c0 : 0;
            int colEnd = (row == r1) ? c1 : status.cols - 1;
            if (colEnd < colStart) continue;
            Rect band(originX + colStart * _cellW, originY + row * _cellH,
                      (colEnd - colStart + 1) * _cellW, _cellH);
            renderer.FillRect(band, selColor);
        }
    }

    // Cursor block overlay (after glyphs; one quad, batch flush acceptable).
    int curRow = 0, curCol = 0;
    bool cursorVisible = false;
    if (s_terminalEngine->GetCursor(_sessionId, curRow, curCol, cursorVisible) &&
        cursorVisible && curRow >= 0 && curRow < rows && curCol >= 0 && curCol < status.cols) {
        Rect cursorRect(originX + curCol * _cellW, originY + curRow * _cellH,
                        _cellW, _cellH);
        renderer.FillRect(cursorRect, kCursorOverlay);
    }
}

void TerminalElement::DispatchKeyboardEvent(KeyboardEvent& event) {
    // NATIVE input path (#561 security posture): feed the session directly,
    // consume, and never bubble into JS.
    if (!s_terminalEngine || _sessionId.empty()) {
        Element::DispatchKeyboardEvent(event);
        return;
    }

    // Windows terminal convention: Ctrl+Shift+V / Ctrl+Shift+C. Plain Ctrl+V
    // and Ctrl+C MUST stay literal here — they are ^V (vim visual block, the
    // quoted-insert lead-in) and ^C (interrupt), which is exactly why every
    // Windows terminal moved clipboard onto the Shift variant. Meta is the
    // Windows logo key on this platform, so the Meta branch below never fires
    // for a real Windows user; this is the branch that does.
#if defined(_WIN32)
    if (event.CtrlKey() && event.ShiftKey() && event.type == KeyEventType::Down) {
        if (event.key == "v" || event.key == "V") {
            std::string text = GetClipboard().GetText();
            if (!text.empty()) s_terminalEngine->PasteText(_sessionId, text);
            event.StopPropagation();
            event.PreventDefault();
            return;
        }
        if (event.key == "c" || event.key == "C") {
            CopySelection();
            event.StopPropagation();
            event.PreventDefault();
            return;
        }
    }
    // Exception: Ctrl+= / + / - go to TerminalNode's font size, as in Windows
    // Terminal; costs ^_ (readline undo). Not AltGr (Ctrl+Alt): layout typing.
    if (event.CtrlKey() && !event.AltKey() &&
        (event.key == "=" || event.key == "+" || event.key == "-")) {
        Element::DispatchKeyboardEvent(event);
        return;
    }
#endif

    // Meta (Cmd) chords: only the terminal-conventional clipboard pair is
    // handled here — arriving either as real key events or synthesized by
    // the macOS Edit menu (sendTextEditKey routes them here because
    // IsTextInput() is true). Everything else Meta stays app-owned (Cmd+N,
    // Cmd+W, ... — same convention as iTerm2/Terminal.app).
    if (event.MetaKey()) {
        if (event.type == KeyEventType::Down && (event.key == "v" || event.key == "V")) {
            std::string text = GetClipboard().GetText();
            if (!text.empty()) s_terminalEngine->PasteText(_sessionId, text);
            event.StopPropagation();
            event.PreventDefault();
            return;
        }
        if (event.type == KeyEventType::Down && (event.key == "c" || event.key == "C")) {
            // Copy the drag selection; with none, consume without side
            // effects — matches Terminal.app.
            CopySelection();
            event.StopPropagation();
            event.PreventDefault();
            return;
        }
        Element::DispatchKeyboardEvent(event);
        return;
    }

    if (_hasSelection && event.type == KeyEventType::Down) {
        _hasSelection = false;  // typing dismisses the selection highlight
        RequestRepaint();
    }
    s_terminalEngine->KeyInput(_sessionId, event);
    event.StopPropagation();
    event.PreventDefault();
}

} // namespace magerie
