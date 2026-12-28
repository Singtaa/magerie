#pragma once

#include "elements/Element.h"
#include "Types.h"
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace magerie {

// The shared timeline's key band (docs/design/shared-timeline.md): the keys
// of a column of rows, drawn as marks from typed arrays a row, with click,
// Shift-click, box select, drag (Alt: scale about the playhead) and a
// right-click's menu (the keys it is for, at the pointer) handled here and
// sent out as plain words. It holds no keys of its own: an adapter
// hands it each row's arrays and takes back actions.
//
// Rows come parents first, each with a depth. A row under a folded group
// is hidden. A group row shows the union of its descendants' keys, and a
// click on a union mark resolves to its children's keys at that frame.
//
// The view's first and last frame and the playhead are SharedValue ids read
// in Render, so a scrub or a pan moves the band with no React render.
class KeyBandElement : public Element {
public:
    enum class RowKind : uint8_t { Group = 0, Track = 1, Blocks = 2 };
    // flags bits
    static constexpr uint8_t kSelected = 1, kLocked = 2, kDerived = 4;

    struct RowSpec {
        std::string id;
        int depth = 0;
        RowKind kind = RowKind::Track;
        bool folded = false;
    };

    KeyBandElement();
    ~KeyBandElement() override = default;
    ElementKind GetKind() const override { return ElementKind::KeyBand; }

    // Rows in display order. A row that keeps its id keeps its keys.
    void SetRows(std::vector<RowSpec> rows);
    // A track row's keys: three arrays of one length, sorted by frame.
    // False for an unknown row or mismatched lengths (nothing changes).
    bool SetKeys(const std::string& rowId, const float* frames, const uint8_t* eases, const uint8_t* flags, size_t count);

    // The view: frames at the left and right edges, and the playhead. A
    // SharedValue id >= 0 overrides its static value.
    void SetView(float first, float last) { SetPainted(_first, first); SetPainted(_last, last); }
    void SetPlayhead(float frame) { SetPainted(_playhead, frame); }
    void SetViewIds(int64_t firstId, int64_t lastId, int64_t playheadId) {
        SetPainted(_firstId, firstId);
        SetPainted(_lastId, lastId);
        SetPainted(_playheadId, playheadId);
    }
    void SetRowHeight(float h) { if (SetPainted(_rowHeight, h > 4.0f ? h : 4.0f)) _layoutDirty = true; }
    void SetScrollY(float y) { SetPainted(_scrollY, y); }
    // Frames map inside this inset on both sides, so a key at the first or
    // last frame draws whole.
    void SetPadX(float px) { SetPainted(_padX, px > 0.0f ? px : 0.0f); }

    struct Colors {
        Color key = Color(0.78f, 0.78f, 0.8f, 1.0f);
        Color selected = Color(1.0f, 0.68f, 0.2f, 1.0f);
        Color group = Color(0.55f, 0.55f, 0.6f, 1.0f);
        Color background = Color(0.12f, 0.12f, 0.13f, 1.0f);  // a derived mark's hole
        Color playhead = Color(0.3f, 0.55f, 1.0f, 1.0f);
        Color rowLine = Color(1.0f, 1.0f, 1.0f, 0.06f);
        Color box = Color(0.3f, 0.55f, 1.0f, 0.18f);
    };
    void SetColors(const Colors& c) { _colors = c; MarkRenderDirty(); }

    void SetOnAction(std::function<void(const std::string& json)> fn) { _onAction = std::move(fn); }

    // App's pointer capture and redraw (AppHostedElements.cpp).
    static void SetAppCallbacks(std::function<void(Element*, bool)> capture, std::function<void()> repaint) {
        s_captureHook = std::move(capture);
        s_repaintHook = std::move(repaint);
    }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

    // Element-local x of a frame, and the frame at an x (for tests and the component).
    float FrameX(float frame) const;
    float XFrame(float x) const;
    // Element-local y of a visible row's centre, or -1 for a hidden or unknown row.
    float RowCenterY(const std::string& rowId) const;
    bool IsDragging() const { return _drag != Drag::None; }

private:
    struct Row {
        RowSpec spec;
        std::vector<float> frames;
        std::vector<uint8_t> eases, flags;
        std::vector<uint8_t> moving;  // 1: in the live drag
    };
    struct Ref { int row; int index; };
    struct Mark {
        float frame;
        uint8_t ease, flags;          // a union mark: selected if any is, derived if all are
        std::vector<Ref> refs;        // a union mark's child keys (not derived)
    };
    enum class Drag { None, Pending, Move, Scale, Box };

    void Layout() const;
    void UnionMarks(int row, std::vector<Mark>& out) const;
    float Displayed(int row, int index) const;
    bool Hit(float lx, float ly, int& row, Mark& mark) const;
    void Emit(const std::string& json);
    void Repaint();
    std::string RefsJson(const std::vector<Ref>& refs) const;
    void BeginDrag(std::vector<Ref> refs);
    void EndDrag();
    void HandleDown(PointerEvent& e);
    // A right-click on a key: its menu asked for, with the keys it is for.
    void HandleMenu(PointerEvent& e);
    void HandleMove(PointerEvent& e);
    void HandleUp(PointerEvent& e);
    void Local(float x, float y, float& lx, float& ly) const;
    float First() const;
    float Last() const;
    float Playhead() const;

    std::vector<Row> _rows;
    mutable std::vector<int> _visible;   // row indices, top to bottom
    mutable bool _layoutDirty = true;
    float _first = 0.0f, _last = 60.0f, _playhead = 0.0f;
    int64_t _firstId = -1, _lastId = -1, _playheadId = -1;
    float _rowHeight = 22.0f;
    float _scrollY = 0.0f;
    float _padX = 0.0f;
    Colors _colors;
    std::function<void(const std::string&)> _onAction;

    Drag _drag = Drag::None;
    float _downX = 0, _downY = 0, _curX = 0, _curY = 0;
    bool _downShift = false, _downAlt = false;
    std::vector<Ref> _dragRefs;
    std::vector<Ref> _clickRefs;   // a plain click on a selected key collapses to these on up
    int _by = 0;                   // the live move, whole frames
    float _factor = 1.0f, _about = 0.0f;

    static std::function<void(Element*, bool)> s_captureHook;
    static std::function<void()> s_repaintHook;
};

} // namespace magerie
