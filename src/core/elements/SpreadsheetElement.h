#pragma once

#include "elements/Element.h"
#include "renderer/ITextEngine.h"
#include "sheet/SheetEngine.h"
#include "Types.h"
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace magerie {

class SheetRegistry;

// The Spreadsheet node's grid (#1088): a workbook in the SheetRegistry, by
// id, painted from the live model. It asks the engine for the rows and
// columns on screen only, so a 100k-row sheet costs what is visible, and JS
// never loops over cells. The selection, the scroll position and the frozen
// panes are the engine's view (SheetEngine::View); a change through
// magerie.sheet marks the frame dirty and the next Render reads it, so no
// React render carries it.
//
// Scrolling is smooth: the view's offsetX / offsetY start the first scrolled
// row and column part way above the frozen panes' edge, and each of the four
// panes (frozen rows or not, by frozen columns or not) draws under its own
// clip, so a part row never paints over the frozen ones or the headers.
//
// A merged cell draws as one: its top-left cell's fill and text over its
// whole span, no gridlines inside, wherever on screen any part of it is (its
// top-left may be scrolled off). It is placed per pane, so one that crosses
// the frozen panes' edge draws in both.
//
// Paints like PixelGridElement: its own opacity, transform and clip, and
// hairlines one device pixel wide at any board zoom (the world transform is
// read in Render). Cell text and styles are cached per engine revision and
// visible range, so a board pan or zoom does not ask the engine again.
class SpreadsheetElement : public Element {
public:
    SpreadsheetElement() = default;
    ~SpreadsheetElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Spreadsheet; }

    void SetSheetId(const std::string& id) { SetPainted(_sheetId, id); }
    // Cell text size in points (headers draw a step smaller).
    void SetFontSize(float size) { SetPainted(_fontSize, size > 0.0f ? size : 13.0f); }
    void SetBackgroundColor(const Color& c) { SetPainted(_background, c); }
    void SetTextColor(const Color& c) { SetPainted(_text, c); }
    void SetGridColor(const Color& c) { SetPainted(_grid, c); }
    void SetHeaderColor(const Color& c) { SetPainted(_header, c); }
    void SetHeaderTextColor(const Color& c) { SetPainted(_headerText, c); }
    // The selection's border and tint, and the selected headers.
    void SetAccentColor(const Color& c) { SetPainted(_accent, c); }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

    // Focus notifications, so the node can hold the board's keys while the
    // grid has focus (it takes keys through the ordinary onKeyDown).
    void OnFocus() override { InvokeHandler(_onFocus, [](const auto& h) { h(); }); }
    void OnBlur() override { InvokeHandler(_onBlur, [](const auto& h) { h(); }); }
    void SetOnFocus(std::function<void()> handler) { _onFocus = std::move(handler); }
    void SetOnBlur(std::function<void()> handler) { _onBlur = std::move(handler); }

    // What lies under a point in the element's own space (layout points from
    // its top-left, before the board transform), as the last Render laid it
    // out. Rows and columns 1-based; 0 on the axis a header covers. Past the
    // last laid-out row or column it reports the last one, so a drag past
    // the edge holds the edge.
    enum class Area : uint8_t { None, Cell, RowHeader, ColumnHeader, Corner };
    struct Hit {
        Area area = Area::None;
        int32_t row = 0;
        int32_t column = 0;
    };
    Hit HitAt(float x, float y) const;
    // A cell's rect in the element's own space, if it is laid out on screen;
    // a merged cell's top-left gives the whole merged cell's.
    bool CellRect(int32_t row, int32_t column, Rect& out) const;
    // The header strip sizes the last Render used.
    float HeaderWidth() const { return _headerWidth; }
    // The cell text's line metrics as the grid lays a cell's lines out (0
    // before the first Render): the first line's box, the step to each line
    // after it, and the margin above and below the text. The cell editor
    // reads them, so its lines land where the cell draws them on either
    // text engine.
    float LineFirst() const { return _pitchLine; }
    float LineStride() const { return _pitchStride; }
    float LineMargin() const;
    // Where the cell's text starts, from the cell's top, for text of that
    // many lines: the rule the grid draws with, so the cell editor reading it
    // types its lines where the cell shows them. False when the cell is not
    // laid out or the grid has not drawn.
    bool TextTop(int32_t row, int32_t column, int32_t lines, float& out) const;

    float HeaderHeight() const { return _headerHeight; }

    // App installs the registry at init and clears it at shutdown (the
    // TerminalElement::SetTerminalEngine pattern).
    static void SetSheetRegistry(SheetRegistry* registry) { s_registry = registry; }
    static SheetRegistry* GetSheetRegistry() { return s_registry; }

private:
    // One row or column on screen: its index, offset from the grid's origin
    // (past the header) and size, all in layout points. The first scrolled
    // track may start above the frozen panes' edge (scrolled part way).
    struct Track {
        int32_t index;
        float offset;
        float size;
    };
    struct Cell {
        std::string text;
        SheetEngine::CellStyle style;
        // Its rich text (#1088), when part of it draws its own way.
        std::vector<SheetEngine::Run> runs;
    };

    // A merged cell on screen: its range, its top-left cell, and where it
    // lies in each pane's coordinates (index 0 frozen, 1 scrolled), when
    // it reaches that pane: offsets from the grid's origin, as Track's.
    struct MergeDraw {
        int32_t row = 0, column = 0, lastRow = 0, lastColumn = 0;
        Cell cell;
        bool hasY[2] = { false, false }, hasX[2] = { false, false };
        float top[2] = { 0, 0 }, bottom[2] = { 0, 0 }, left[2] = { 0, 0 }, right[2] = { 0, 0 };
    };

    void LayOut(const SheetEngine& engine, const SheetEngine::View& view, float width, float height, ITextEngine& textEngine);
    void FillCells(const SheetEngine& engine, uint32_t sheet);
    // Where each merged cell lies this frame (the scroll moves them).
    void PlaceMerges(const SheetEngine& engine, uint32_t sheet);
    // The merged cell whose top-left this is, or null.
    const MergeDraw* MergeAt(int32_t row, int32_t column) const;
    // A merged cell's rect in its top-left's pane, element space.
    bool MergeRect(const MergeDraw& m, Rect& out) const;
    // A track's span in the element's space, if laid out.
    bool RowSpan(int32_t row, float& top, float& bottom) const;
    bool ColumnSpan(int32_t column, float& left, float& right) const;

    std::string _sheetId;
    std::function<void()> _onFocus;
    std::function<void()> _onBlur;
    float _fontSize = 13.0f;
    Color _background = Color(0.11f, 0.11f, 0.12f, 1.0f);
    Color _text = Color(0.92f, 0.92f, 0.92f, 1.0f);
    Color _grid = Color(1.0f, 1.0f, 1.0f, 0.12f);
    Color _header = Color(0.16f, 0.16f, 0.17f, 1.0f);
    Color _headerText = Color(0.7f, 0.7f, 0.72f, 1.0f);
    Color _accent = Color(0.3f, 0.55f, 1.0f, 1.0f);

    // The last layout, for hit tests between frames.
    std::vector<Track> _rows;
    std::vector<Track> _columns;
    int32_t _frozenRows = 0;
    int32_t _frozenColumns = 0;
    // The first row and column past the frozen panes, and where they start.
    int32_t _firstScrolledRow = 1;
    int32_t _firstScrolledColumn = 1;
    float _scrolledRowStart = 0.0f;
    float _scrolledColumnStart = 0.0f;
    // The frozen panes' size; the scrolled tracks start this far in, less
    // the view's part-track offset, and draw clipped past it.
    float _frozenHeight = 0.0f;
    float _frozenWidth = 0.0f;
    float _headerWidth = 0.0f;
    // The first line's box and the step to the next at _pitchFontSize (the
    // engine's row fit and the drawn block).
    float _pitchLine = 0.0f;
    float _pitchStride = 0.0f;
    float _pitchFontSize = 0.0f;
    float _headerHeight = 0.0f;
    float _windowWidth = -1.0f;
    float _windowHeight = -1.0f;

    // Cell text and style for _rows x _columns, row-major, and what it was
    // read for.
    std::vector<Cell> _cells;
    const SheetEngine* _cellsEngine = nullptr;
    uint64_t _cellsRevision = 0;
    uint32_t _cellsSheet = 0;
    std::vector<int32_t> _cellsRows;
    std::vector<int32_t> _cellsColumns;
    // The merged cells reaching the laid-out tracks, and per laid-out cell
    // (as _cells) whether a merged cell covers it (it draws as part of that).
    std::vector<MergeDraw> _merges;
    std::vector<uint8_t> _inMerge;

    // Reused across frames, as PixelGridElement's.
    std::vector<float> _verts;
    std::vector<float> _alphas;
    std::vector<uint32_t> _indices;

    static SheetRegistry* s_registry;
};

} // namespace magerie
