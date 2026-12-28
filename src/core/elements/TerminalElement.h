#pragma once

#include "elements/Element.h"
#include "renderer/ITextEngine.h"
#include "terminal/TerminalEngine.h"
#include <functional>
#include <string>
#include <vector>

namespace magerie {

// Terminal grid surface (#561 P1). Binds to a TerminalEngine session by id
// and paints its cell grid damage-cheap in two passes (all background runs,
// then all glyph runs — interleaving would flush the Metal textured batch per
// cell, see the research doc §3.3). Text goes through ITextEngine::Draw per
// same-attribute run, which takes the glyph-atlas fast path on macOS.
//
// SECURITY: keyboard input routes NATIVELY — DispatchKeyboardEvent feeds the
// engine directly and never invokes JS handlers or bubbles. This is the
// enforcement point of the "no JS write API" posture (core/terminal/README).
//
// Engine access follows the TextElement::SetTextEngine static pattern: App
// installs the engine at init and clears it at shutdown.
class TerminalElement : public Element {
public:
    TerminalElement();
    ~TerminalElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Terminal; }

    void SetSessionId(const std::string& id) { SetPainted(_sessionId, id); }
    const std::string& GetSessionId() const { return _sessionId; }
    void SetFontSize(float size);

    // Cell metrics derived from live font metrics (never hard-coded — the
    // DirectWrite/CoreText skew rule). JS uses this to map element size to
    // session cols/rows. Returns false until a text engine is installed.
    bool GetCellSize(float& outW, float& outH);

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;
    void DispatchKeyboardEvent(KeyboardEvent& event) override;

    // Reports as a text input while a session is bound (#561 P2): the macOS
    // Edit menu then routes Cut/Copy/Paste/Select All to the focused element
    // as synthesized Cmd+keys (MetalView sendTextEditKey), and the JS
    // keybinding layer suppresses printable shortcuts. Paste = bracketed
    // paste of the native clipboard; there is still no JS write path.
    bool IsTextInput() const override { return !_sessionId.empty(); }

    void OnFocus() override { InvokeHandler(_onFocusHandler, [](const auto& h) { h(); }); }
    void OnBlur() override { InvokeHandler(_onBlurHandler, [](const auto& h) { h(); }); }
    void SetOnFocus(std::function<void()> handler) { _onFocusHandler = std::move(handler); }
    void SetOnBlur(std::function<void()> handler) { _onBlurHandler = std::move(handler); }

    // Non-empty while a pointer-drag selection exists; enables Edit > Copy.
    bool HasTextSelection() const override { return _hasSelection; }

    static void SetTerminalEngine(TerminalEngine* engine) { s_terminalEngine = engine; }
    static TerminalEngine* GetTerminalEngine() { return s_terminalEngine; }

    // App-provided hooks (static-injection pattern, installed next to the
    // engine in App::Initialize): pointer capture for drag selection and a
    // repaint request for native-only mutations (selection/scroll state
    // changes on pointer moves are invisible to the reconciler's dirty
    // tracking).
    static void SetAppCallbacks(std::function<void(Element*, bool)> capture,
                                std::function<void()> requestRepaint) {
        s_captureHook = std::move(capture);
        s_repaintHook = std::move(requestRepaint);
    }

private:
    void EnsureMetrics(ITextEngine& textEngine);
    TextStyle RunStyle(const TerminalRun& run) const;

    // Pointer/scroll handlers (installed natively in the ctor — JSX must not
    // set pointer props on <magerie-terminal>; interaction is native).
    void HandlePointerDown(PointerEvent& e);
    void HandlePointerMove(PointerEvent& e);
    void HandlePointerUp(PointerEvent& e);
    bool HandleScroll(float deltaX, float deltaY);
    bool CellFromScreen(float screenX, float screenY, int& outRow, int& outCol);
    void CopySelection();
    void RequestRepaint() { if (s_repaintHook) s_repaintHook(); }

    static TerminalEngine* s_terminalEngine;
    static std::function<void(Element*, bool)> s_captureHook;
    static std::function<void()> s_repaintHook;

    std::string _sessionId;
    float _fontSize = 13.0f;
    std::function<void()> _onFocusHandler;
    std::function<void()> _onBlurHandler;

    // Drag selection (grid cells, viewport rows; anchor = mouse-down point)
    bool _mouseReporting = false;  // pointer currently forwarded to the app
    bool _selecting = false;
    bool _hasSelection = false;
    int _selAnchorRow = 0, _selAnchorCol = 0;
    int _selHeadRow = 0, _selHeadCol = 0;

    float _scrollAccum = 0.0f;  // wheel pixels toward the next whole row

    // Cached cell metrics (recomputed when fontSize or content scale changes)
    float _cellW = 0.0f;
    float _cellH = 0.0f;
    float _ascent = 0.0f;
    float _metricsForFontSize = -1.0f;
    float _metricsForScale = -1.0f;

    // Per-frame scratch, hoisted for capacity reuse (GridElement pattern)
    std::vector<std::vector<TerminalRun>> _rowScratch;
};

} // namespace magerie
