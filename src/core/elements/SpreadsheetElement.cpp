#include "elements/SpreadsheetElement.h"
#include "renderer/RenderProfile.h"
#include "elements/TextElement.h"
#include "renderer/IRenderer.h"
#include "sheet/SheetRegistry.h"
#include <algorithm>
#include <cmath>

namespace magerie {

namespace {
// A whole-column (whole-row) selection runs to Excel's last row (column):
// it has no corner on screen, so no fill handle.
constexpr int32_t kLastRowAll = 1048576;
constexpr int32_t kLastColumnAll = 16384;
} // namespace

SheetRegistry* SpreadsheetElement::s_registry = nullptr;

namespace {

// Tracks per axis, past which a pathological size lays out no more.
constexpr int kMaxTracks = 2000;
// Excel's limits.
constexpr int32_t kLastRow = 1048576;
constexpr int32_t kLastColumn = 16384;
// Cell text inset from the gridlines, in layout points.
constexpr float kPad = 4.0f;
// On-screen points below which cell text draws as a block of its colour.
constexpr float kLegibleScreenSize = 4.0f;
// IronCalc's default row height: in a row this tall every vertical alignment
// draws the text where centring would (its margin is the centring margin), so
// alignment shows only in taller rows.
constexpr float kDefaultRowHeight = 25.0f;

// "A", "Z", "AA", ... for a 1-based column.
std::string ColumnLabel(int32_t column) {
    std::string out;
    while (column > 0) {
        const int32_t rem = (column - 1) % 26;
        out.insert(out.begin(), static_cast<char>('A' + rem));
        column = (column - 1) / 26;
    }
    return out;
}

Color FromRgba(uint32_t v) {
    return Color::FromRGBA(static_cast<uint8_t>(v >> 24), static_cast<uint8_t>(v >> 16),
                           static_cast<uint8_t>(v >> 8), static_cast<uint8_t>(v));
}

Color WithAlpha(Color c, float a) {
    c.a *= a;
    return c;
}

} // namespace

float SpreadsheetElement::LineMargin() const {
    // One line centred in a row of the default height.
    return _pitchLine > 0.0f ? std::max(1.0f, (kDefaultRowHeight - _pitchLine) * 0.5f) : 0.0f;
}

namespace {
// The one rule for where a cell's text block starts, from the cell's top. A
// block that wraps (a line break, or Wrap on) sits at the top, where the cell
// editor types it, unless the cell is centred; one line keeps the
// cell's alignment, Excel's bottom by default. IronCalc cannot tell a set
// bottom from the default, so a wrapped block reads either as top.
float BlockTop(SheetEngine::VAlign valign, bool wraps, float cellH, float blockH, float margin) {
    if (valign == SheetEngine::VAlign::Center) return (cellH - blockH) * 0.5f;
    if (wraps || valign == SheetEngine::VAlign::Top) return margin;
    return cellH - margin - blockH;
}
}

bool SpreadsheetElement::TextTop(int32_t row, int32_t column, int32_t lines, float& out) const {
    Rect r;
    if (_pitchLine <= 0.0f || !CellRect(row, column, r)) return false;
    const Cell* cell = nullptr;
    if (const MergeDraw* m = MergeAt(row, column)) {
        cell = &m->cell;
    } else {
        for (size_t i = 0; i < _rows.size() && !cell; ++i) {
            if (_rows[i].index != row) continue;
            for (size_t j = 0; j < _columns.size(); ++j) {
                if (_columns[j].index == column) { cell = &_cells[i * _columns.size() + j]; break; }
            }
        }
    }
    if (!cell) return false;
    const float margin = LineMargin();
    const int32_t n = std::max(1, lines);
    const float blockH = _pitchLine + static_cast<float>(n - 1) * _pitchStride;
    // A row too short to show an alignment draws its one line centred.
    if (n == 1 && r.height <= blockH + 2.0f * margin + 0.5f) {
        out = (r.height - blockH) * 0.5f;
        return true;
    }
    out = BlockTop(cell->style.valign, n > 1 || cell->style.wrap, r.height, blockH, margin);
    return true;
}

void SpreadsheetElement::LayOut(const SheetEngine& engine, const SheetEngine::View& view, float width, float height,
                                ITextEngine& textEngine) {
    _frozenRows = std::max(0, view.frozenRows);
    _frozenColumns = std::max(0, view.frozenColumns);
    _headerHeight = std::round(_fontSize * 1.85f);

    // Rows: the frozen ones, then from the top row until the grid is full.
    _rows.clear();
    const float rowSpace = height - _headerHeight;
    float y = 0.0f;
    auto addRow = [&](int32_t r) {
        const float h = engine.RowHeight(view.sheet, r);
        if (h < 0.0f) return false;
        if (h > 0.0f) _rows.push_back({ r, y, h });
        y += h;
        return true;
    };
    for (int32_t r = 1; r <= _frozenRows && r <= kLastRow; ++r) {
        if (!addRow(r)) break;
    }
    _frozenHeight = y;
    // Scrolled part way into the top row: it starts above the panes' edge.
    y -= std::max(0.0f, view.offsetY);
    _firstScrolledRow = std::max(view.topRow, _frozenRows + 1);
    _scrolledRowStart = y;
    for (int32_t r = std::max(view.topRow, _frozenRows + 1);
         r <= kLastRow && y < rowSpace && static_cast<int>(_rows.size()) < kMaxTracks; ++r) {
        if (!addRow(r)) break;
    }

    // The row header fits the widest row number laid out.
    TextStyle hs;
    hs.fontSize = _fontSize * 0.85f;
    const int32_t lastRow = _rows.empty() ? 1 : _rows.back().index;
    const std::string widest(std::to_string(lastRow).size(), '9');
    _headerWidth = std::ceil(std::max(_fontSize * 2.5f, textEngine.Measure(widest, hs, 0.0f).width + 2.0f * kPad + 4.0f));

    _columns.clear();
    const float columnSpace = width - _headerWidth;
    float x = 0.0f;
    auto addColumn = [&](int32_t c) {
        const float w = engine.ColumnWidth(view.sheet, c);
        if (w < 0.0f) return false;
        if (w > 0.0f) _columns.push_back({ c, x, w });
        x += w;
        return true;
    };
    for (int32_t c = 1; c <= _frozenColumns && c <= kLastColumn; ++c) {
        if (!addColumn(c)) break;
    }
    _frozenWidth = x;
    x -= std::max(0.0f, view.offsetX);
    _firstScrolledColumn = std::max(view.leftColumn, _frozenColumns + 1);
    _scrolledColumnStart = x;
    for (int32_t c = std::max(view.leftColumn, _frozenColumns + 1);
         c <= kLastColumn && x < columnSpace && static_cast<int>(_columns.size()) < kMaxTracks; ++c) {
        if (!addColumn(c)) break;
    }
}

void SpreadsheetElement::FillCells(const SheetEngine& engine, uint32_t sheet) {
    const bool same = _cellsEngine == &engine && _cellsRevision == engine.Revision() && _cellsSheet == sheet
        && _cellsRows.size() == _rows.size() && _cellsColumns.size() == _columns.size()
        && std::equal(_rows.begin(), _rows.end(), _cellsRows.begin(), [](const Track& t, int32_t i) { return t.index == i; })
        && std::equal(_columns.begin(), _columns.end(), _cellsColumns.begin(), [](const Track& t, int32_t i) { return t.index == i; });
    if (same) return;
    _cellsEngine = &engine;
    _cellsRevision = engine.Revision();
    _cellsSheet = sheet;
    _cellsRows.clear();
    _cellsColumns.clear();
    for (const Track& t : _rows) _cellsRows.push_back(t.index);
    for (const Track& t : _columns) _cellsColumns.push_back(t.index);
    _cells.assign(_rows.size() * _columns.size(), Cell{});
    for (size_t i = 0; i < _rows.size(); ++i) {
        for (size_t j = 0; j < _columns.size(); ++j) {
            Cell& cell = _cells[i * _columns.size() + j];
            if (auto text = engine.Display(sheet, _rows[i].index, _columns[j].index, cell.style)) {
                cell.text = std::move(*text);
                if (cell.style.runs > 0) cell.runs = engine.CellRuns(sheet, _rows[i].index, _columns[j].index);
            }
        }
    }

    // The merged cells reaching a laid-out row and column, and the cells
    // they cover.
    _merges.clear();
    _inMerge.assign(_cells.size(), 0);
    if (_rows.empty() || _columns.empty()) return;
    // (One whose tracks are all hidden has no size to draw.)
    auto reaches = [](const std::vector<Track>& tracks, int32_t first, int32_t last) {
        return std::any_of(tracks.begin(), tracks.end(), [&](const Track& t) { return t.index >= first && t.index <= last; });
    };
    for (const SheetEngine::MergedCell& m : engine.Merges(sheet)) {
        if (!reaches(_rows, m.row, m.lastRow) || !reaches(_columns, m.column, m.lastColumn)) continue;
        MergeDraw draw;
        draw.row = m.row;
        draw.column = m.column;
        draw.lastRow = m.lastRow;
        draw.lastColumn = m.lastColumn;
        if (auto text = engine.Display(sheet, m.row, m.column, draw.cell.style)) {
            draw.cell.text = std::move(*text);
            if (draw.cell.style.runs > 0) draw.cell.runs = engine.CellRuns(sheet, m.row, m.column);
        }
        _merges.push_back(std::move(draw));
        for (size_t i = 0; i < _rows.size(); ++i) {
            if (_rows[i].index < m.row || _rows[i].index > m.lastRow) continue;
            for (size_t j = 0; j < _columns.size(); ++j) {
                if (_columns[j].index >= m.column && _columns[j].index <= m.lastColumn) _inMerge[i * _columns.size() + j] = 1;
            }
        }
    }
}

void SpreadsheetElement::PlaceMerges(const SheetEngine& engine, uint32_t sheet) {
    // A track's start in a pane's coordinates: the frozen panes count from
    // the first track at 0, the scrolled ones from the first past them.
    auto start = [&](bool isRow, bool scrolled, int32_t index) {
        const int32_t origin = scrolled ? (isRow ? _firstScrolledRow : _firstScrolledColumn) : 1;
        float at = scrolled ? (isRow ? _scrolledRowStart : _scrolledColumnStart) : 0.0f;
        auto size = [&](int32_t i) {
            const float v = isRow ? engine.RowHeight(sheet, i) : engine.ColumnWidth(sheet, i);
            return v > 0.0f ? v : 0.0f;
        };
        if (index >= origin) {
            for (int32_t i = origin; i < index; ++i) at += size(i);
        } else {
            for (int32_t i = index; i < origin; ++i) at -= size(i);
        }
        return at;
    };
    for (MergeDraw& m : _merges) {
        // The frozen system only for a span reaching the frozen tracks; the
        // scrolled one only for a span reaching past them (so no walk runs
        // from row 1 to a merged cell far down).
        m.hasY[0] = m.row <= _frozenRows;
        m.hasY[1] = m.lastRow >= _firstScrolledRow;
        m.hasX[0] = m.column <= _frozenColumns;
        m.hasX[1] = m.lastColumn >= _firstScrolledColumn;
        for (int k = 0; k < 2; ++k) {
            if (m.hasY[k]) {
                m.top[k] = start(true, k == 1, m.row);
                m.bottom[k] = m.top[k] + (start(true, k == 1, m.lastRow + 1) - start(true, k == 1, m.row));
            }
            if (m.hasX[k]) {
                m.left[k] = start(false, k == 1, m.column);
                m.right[k] = m.left[k] + (start(false, k == 1, m.lastColumn + 1) - start(false, k == 1, m.column));
            }
        }
    }
}

const SpreadsheetElement::MergeDraw* SpreadsheetElement::MergeAt(int32_t row, int32_t column) const {
    for (const MergeDraw& m : _merges) {
        if (m.row == row && m.column == column) return &m;
    }
    return nullptr;
}

bool SpreadsheetElement::MergeRect(const MergeDraw& m, Rect& out) const {
    const int ky = m.row > _frozenRows ? 1 : 0, kx = m.column > _frozenColumns ? 1 : 0;
    if (!m.hasY[ky] || !m.hasX[kx]) return false;
    out = Rect(_headerWidth + m.left[kx], _headerHeight + m.top[ky], m.right[kx] - m.left[kx], m.bottom[ky] - m.top[ky]);
    return true;
}

bool SpreadsheetElement::RowSpan(int32_t row, float& top, float& bottom) const {
    for (const Track& t : _rows) {
        if (t.index == row) {
            top = _headerHeight + t.offset;
            bottom = top + t.size;
            return true;
        }
    }
    return false;
}

bool SpreadsheetElement::ColumnSpan(int32_t column, float& left, float& right) const {
    for (const Track& t : _columns) {
        if (t.index == column) {
            left = _headerWidth + t.offset;
            right = left + t.size;
            return true;
        }
    }
    return false;
}

bool SpreadsheetElement::CellRect(int32_t row, int32_t column, Rect& out) const {
    if (const MergeDraw* m = MergeAt(row, column)) return MergeRect(*m, out);
    float top = 0, bottom = 0, left = 0, right = 0;
    if (!RowSpan(row, top, bottom) || !ColumnSpan(column, left, right)) return false;
    out = Rect(left, top, right - left, bottom - top);
    return true;
}

SpreadsheetElement::Hit SpreadsheetElement::HitAt(float x, float y) const {
    Hit hit;
    if (_rows.empty() || _columns.empty() || x < 0.0f || y < 0.0f) return hit;
    // Frozen tracks come first and cover [0, frozen size); a scrolled track
    // part hidden under them is not hit there.
    auto pick = [](const std::vector<Track>& tracks, float at, int32_t frozen, float frozenSize) {
        const bool inFrozen = at < frozenSize;
        for (const Track& t : tracks) {
            if ((t.index <= frozen) != inFrozen) continue;
            if (at < t.offset + t.size) return t.index;
        }
        return tracks.back().index;
    };
    const bool inRowHeader = x < _headerWidth;
    const bool inColumnHeader = y < _headerHeight;
    if (inRowHeader && inColumnHeader) {
        hit.area = Area::Corner;
        return hit;
    }
    if (!inColumnHeader) hit.row = pick(_rows, y - _headerHeight, _frozenRows, _frozenHeight);
    if (!inRowHeader) hit.column = pick(_columns, x - _headerWidth, _frozenColumns, _frozenWidth);
    hit.area = inRowHeader ? Area::RowHeader : inColumnHeader ? Area::ColumnHeader : Area::Cell;
    return hit;
}

void SpreadsheetElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Spreadsheet);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing

    const Rect& rect = GetLayoutRect();
    renderer.PushOpacity(_opacity);
    renderer.PushTransform(_transform, rect);
    renderer.PushClip(rect);
    renderer.FillRect(rect, _background);

    SheetEngine* engine = s_registry ? s_registry->Get(_sheetId) : nullptr;
    const auto view = engine ? engine->GetView() : std::nullopt;
    if (!engine || !view) {
        _rows.clear();
        _columns.clear();
        renderer.PopClip();
        renderer.PopTransform();
        renderer.PopOpacity();
        return;
    }

    // The rows' fit to their line breaks uses the grid's own lines, at its
    // font size whatever the zoom: the first line's box and the step to the
    // next, as the text engine lays out a cell's lines (the text below draws
    // on the same metrics, so a fitted row holds them exactly).
    if (_pitchFontSize != _fontSize) {
        TextStyle ps;
        ps.fontSize = _fontSize;
        ps.numberOfLines = 0;
        _pitchLine = textEngine.Measure("Ag", ps, 0.0f).height;
        _pitchStride = std::max(1.0f, textEngine.Measure("Ag\nAg", ps, 0.0f).height - _pitchLine);
        _pitchFontSize = _fontSize;
    }
    engine->SetLinePitch(_pitchLine, _pitchStride, LineMargin());
    LayOut(*engine, *view, rect.width, rect.height, textEngine);
    // Navigation scrolls by the grid's size; tell the engine when it changes.
    const float gridWidth = std::max(0.0f, rect.width - _headerWidth);
    const float gridHeight = std::max(0.0f, rect.height - _headerHeight);
    if (gridWidth != _windowWidth || gridHeight != _windowHeight) {
        _windowWidth = gridWidth;
        _windowHeight = gridHeight;
        engine->SetWindow(gridWidth, gridHeight);
    }
    FillCells(*engine, view->sheet);
    PlaceMerges(*engine, view->sheet);

    // One device pixel at the current board zoom.
    const Mat3 world = GetWorldTransform();
    const float sx = std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]);
    const float sy = std::sqrt(world.m[3] * world.m[3] + world.m[4] * world.m[4]);
    const float scale = std::max(1e-4f, std::max(sx, sy));
    const float dpr = std::max(1.0f, renderer.GetDevicePixelRatio());
    const float hair = (1.0f / dpr) / scale;
    const float point = 1.0f / scale;  // one screen point

    const float ox = rect.x + _headerWidth;
    const float oy = rect.y + _headerHeight;
    const size_t nc = _columns.size();

    // The four panes: frozen rows or not, by frozen columns or not. Each
    // draws its own cells under its own clip, so a scrolled row part way
    // under the frozen rows (or the header) never paints over them.
    const float bodyRight = rect.x + rect.width, bodyBottom = rect.y + rect.height;
    // Where content past the frozen panes (a scrolled row or column) may draw.
    const float scrolledTop = oy + _frozenHeight, scrolledLeft = ox + _frozenWidth;
    auto paneClip = [&](bool frozenRow, bool frozenColumn) {
        const float x0 = frozenColumn ? ox : scrolledLeft, x1 = frozenColumn ? scrolledLeft : bodyRight;
        const float y0 = frozenRow ? oy : scrolledTop, y1 = frozenRow ? scrolledTop : bodyBottom;
        return Rect(x0, y0, std::max(0.0f, x1 - x0), std::max(0.0f, y1 - y0));
    };
    auto forEachPane = [&](const auto& cellFn) {
        for (int pane = 0; pane < 4; ++pane) {
            const bool frozenRow = pane < 2, frozenColumn = pane % 2 == 0;
            if ((frozenRow && _frozenRows == 0) || (frozenColumn && _frozenColumns == 0)) continue;
            const Rect clip = paneClip(frozenRow, frozenColumn);
            if (clip.width <= 0.0f || clip.height <= 0.0f) continue;
            renderer.PushClip(clip);
            for (size_t i = 0; i < _rows.size(); ++i) {
                if ((_rows[i].index <= _frozenRows) != frozenRow) continue;
                for (size_t j = 0; j < nc; ++j) {
                    if ((_columns[j].index <= _frozenColumns) != frozenColumn) continue;
                    cellFn(i, j);
                }
            }
            renderer.PopClip();
        }
    };
    // What a selection, or a cell, starting at this row and column may cover:
    // past the frozen panes for a scrolled one, so a part-hidden one stays
    // under them.
    auto spanClip = [&](int32_t row, int32_t column) {
        const float x0 = column > _frozenColumns ? scrolledLeft : ox;
        const float y0 = row > _frozenRows ? scrolledTop : oy;
        return Rect(x0, y0, std::max(0.0f, bodyRight - x0), std::max(0.0f, bodyBottom - y0));
    };
    // Each merged cell in each pane it reaches, under that pane's clip, with
    // its rect there.
    auto forEachMerge = [&](const auto& mergeFn) {
        for (const MergeDraw& m : _merges) {
            for (int pane = 0; pane < 4; ++pane) {
                const bool frozenRow = pane < 2, frozenColumn = pane % 2 == 0;
                if ((frozenRow && _frozenRows == 0) || (frozenColumn && _frozenColumns == 0)) continue;
                const int ky = frozenRow ? 0 : 1, kx = frozenColumn ? 0 : 1;
                if (!m.hasY[ky] || !m.hasX[kx]) continue;
                const Rect clip = paneClip(frozenRow, frozenColumn);
                if (clip.width <= 0.0f || clip.height <= 0.0f) continue;
                renderer.PushClip(clip);
                mergeFn(m, Rect(ox + m.left[kx], oy + m.top[ky], m.right[kx] - m.left[kx], m.bottom[ky] - m.top[ky]));
                renderer.PopClip();
            }
        }
    };

    // Cell fills.
    forEachPane([&](size_t i, size_t j) {
        const Cell& cell = _cells[i * nc + j];
        if (cell.style.fillRgba == 0 || _inMerge[i * nc + j]) return;
        renderer.FillRect(Rect(ox + _columns[j].offset, oy + _rows[i].offset, _columns[j].size, _rows[i].size),
                          FromRgba(cell.style.fillRgba));
    });

    // The selected range's span on screen, clamped to the laid-out tracks.
    const int32_t r0 = view->range[0], c0 = view->range[1], r1 = view->range[2], c1 = view->range[3];
    float selTop = 0, selBottom = 0, selLeft = 0, selRight = 0;
    bool selVisible = false;
    {
        bool any = false;
        for (const Track& t : _rows) {
            if (t.index < r0 || t.index > r1) continue;
            if (!any) selTop = t.offset;
            selBottom = t.offset + t.size;
            any = true;
        }
        bool anyC = false;
        for (const Track& t : _columns) {
            if (t.index < c0 || t.index > c1) continue;
            if (!anyC) selLeft = t.offset;
            selRight = t.offset + t.size;
            anyC = true;
        }
        selVisible = any && anyC;
    }
    // The ranges added before the active one (Cmd/Ctrl+click): each shaded,
    // its headers tinted and its edge drawn, as the active range is.
    struct Span {
        int32_t r0, c0, r1, c1;
        float top, bottom, left, right;
    };
    std::vector<Span> others;
    bool multiRange = false;
    {
        const auto ranges = engine->Ranges();
        multiRange = ranges.size() > 1;
        for (size_t k = 0; k + 1 < ranges.size(); ++k) {
            const auto& g = ranges[k];
            Span sp{g.row, g.column, g.lastRow, g.lastColumn, 0, 0, 0, 0};
            bool anyR = false, anyC = false;
            for (const Track& t : _rows) {
                if (t.index < sp.r0 || t.index > sp.r1) continue;
                if (!anyR) sp.top = t.offset;
                sp.bottom = t.offset + t.size;
                anyR = true;
            }
            for (const Track& t : _columns) {
                if (t.index < sp.c0 || t.index > sp.c1) continue;
                if (!anyC) sp.left = t.offset;
                sp.right = t.offset + t.size;
                anyC = true;
            }
            if (anyR && anyC) others.push_back(sp);
        }
    }
    for (const Span& sp : others) {
        renderer.PushClip(spanClip(sp.r0, sp.c0));
        renderer.FillRect(Rect(ox + sp.left, oy + sp.top, sp.right - sp.left, sp.bottom - sp.top), WithAlpha(_accent, 0.14f));
        renderer.PopClip();
    }
    Rect active;
    const bool activeVisible = CellRect(view->row, view->column, active);
    if (selVisible && (r0 != r1 || c0 != c1)) {
        renderer.PushClip(spanClip(r0, c0));
        renderer.FillRect(Rect(ox + selLeft, oy + selTop, selRight - selLeft, selBottom - selTop), WithAlpha(_accent, 0.14f));
        renderer.PopClip();
        if (activeVisible && !MergeAt(view->row, view->column)) {
            renderer.PushClip(spanClip(view->row, view->column));
            // The active cell stays unshaded, as in Sheets and Excel.
            const size_t i = static_cast<size_t>(std::find_if(_rows.begin(), _rows.end(), [&](const Track& t) { return t.index == view->row; }) - _rows.begin());
            const size_t j = static_cast<size_t>(std::find_if(_columns.begin(), _columns.end(), [&](const Track& t) { return t.index == view->column; }) - _columns.begin());
            const uint32_t fill = _cells[i * nc + j].style.fillRgba;
            renderer.FillRect(Rect(rect.x + active.x, rect.y + active.y, active.width, active.height),
                              fill ? FromRgba(fill) : _background);
            renderer.PopClip();
        }
    }

    // Headers, the selected ones tinted.
    renderer.FillRect(Rect(rect.x, rect.y, rect.width, _headerHeight), _header);
    renderer.FillRect(Rect(rect.x, oy, _headerWidth, rect.height - _headerHeight), _header);
    if (selVisible) {
        const Rect span = spanClip(r0, c0);
        renderer.PushClip(Rect(span.x, rect.y, std::max(0.0f, bodyRight - span.x), _headerHeight));
        renderer.FillRect(Rect(ox + selLeft, rect.y, selRight - selLeft, _headerHeight), WithAlpha(_accent, 0.22f));
        renderer.PopClip();
        renderer.PushClip(Rect(rect.x, span.y, _headerWidth, std::max(0.0f, bodyBottom - span.y)));
        renderer.FillRect(Rect(rect.x, oy + selTop, _headerWidth, selBottom - selTop), WithAlpha(_accent, 0.22f));
        renderer.PopClip();
    }
    for (const Span& sp : others) {
        const Rect span = spanClip(sp.r0, sp.c0);
        renderer.PushClip(Rect(span.x, rect.y, std::max(0.0f, bodyRight - span.x), _headerHeight));
        renderer.FillRect(Rect(ox + sp.left, rect.y, sp.right - sp.left, _headerHeight), WithAlpha(_accent, 0.22f));
        renderer.PopClip();
        renderer.PushClip(Rect(rect.x, span.y, _headerWidth, std::max(0.0f, bodyBottom - span.y)));
        renderer.FillRect(Rect(rect.x, oy + sp.top, _headerWidth, sp.bottom - sp.top), WithAlpha(_accent, 0.22f));
        renderer.PopClip();
    }

    // Gridlines, one batch: each track's far edge, through its header, and
    // the headers' own edges. The frozen panes end on a heavier line.
    _verts.clear();
    _alphas.clear();
    _indices.clear();
    auto quad = [this](float x0, float y0, float x1, float y1) {
        const uint32_t base = static_cast<uint32_t>(_verts.size() / 2);
        _verts.insert(_verts.end(), { x0, y0, x1, y0, x1, y1, x0, y1 });
        _alphas.insert(_alphas.end(), { 1.0f, 1.0f, 1.0f, 1.0f });
        _indices.insert(_indices.end(), { base, base + 1, base + 2, base, base + 2, base + 3 });
    };
    const float right = rect.width, bottom = rect.height;
    for (const Track& t : _columns) {
        const float x = _headerWidth + t.offset + t.size;
        if (t.index > _frozenColumns && x <= _headerWidth + _frozenWidth) continue;
        const float w = t.index == _frozenColumns ? 2.0f * point : hair;
        quad(x - w, 0.0f, x, bottom);
    }
    for (const Track& t : _rows) {
        const float y = _headerHeight + t.offset + t.size;
        if (t.index > _frozenRows && y <= _headerHeight + _frozenHeight) continue;
        const float w = t.index == _frozenRows ? 2.0f * point : hair;
        quad(0.0f, y - w, right, y);
    }
    quad(_headerWidth - hair, 0.0f, _headerWidth, bottom);
    quad(0.0f, _headerHeight - hair, right, _headerHeight);
    renderer.DrawTrianglesWithAlpha(_verts.data(), _alphas.data(), _verts.size() / 2, _indices.data(), _indices.size(),
                                    _grid, rect.x, rect.y);

    // Merged cells: their top-left's fill (or the grid's ground) over the
    // gridlines inside them, up to their own far edges' lines, shaded when
    // the selection holds them (the active one stays clear).
    forEachMerge([&](const MergeDraw& m, const Rect& r) {
        const float rightLine = m.lastColumn == _frozenColumns ? 2.0f * point : hair;
        const float bottomLine = m.lastRow == _frozenRows ? 2.0f * point : hair;
        const Rect inner(r.x, r.y, std::max(0.0f, r.width - rightLine), std::max(0.0f, r.height - bottomLine));
        renderer.FillRect(inner, m.cell.style.fillRgba ? FromRgba(m.cell.style.fillRgba) : _background);
        const bool selected = ((r0 != r1 || c0 != c1) && m.row >= r0 && m.lastRow <= r1 && m.column >= c0 && m.lastColumn <= c1)
            || std::any_of(others.begin(), others.end(), [&](const Span& sp) { return m.row >= sp.r0 && m.lastRow <= sp.r1 && m.column >= sp.c0 && m.lastColumn <= sp.c1; });
        if (selected && !(m.row == view->row && m.column == view->column)) renderer.FillRect(inner, WithAlpha(_accent, 0.14f));
    });

    // Cell text, or below a legible size a block of its colour.
    TextStyle ts;
    ts.fontSize = _fontSize;
    ts.numberOfLines = 1;
    ts.overflow = TextOverflowMode::Clip;
    const bool legible = _fontSize * scale >= kLegibleScreenSize;
    // One line's natural height, and the margin a top or bottom line keeps.
    const float lineH = legible ? textEngine.Measure("Ag", ts, 0.0f).height : _fontSize;
    const float margin = std::max(1.0f, (kDefaultRowHeight - lineH) * 0.5f);
    auto drawCellText = [&](const Cell& cell, float cx, float cy, float cw, float ch) {
            if (cell.text.empty()) return;
            const Color ink = cell.style.textRgba ? FromRgba(cell.style.textRgba) : _text;
            if (!legible) {
                const float w = std::min(cw - 2.0f * kPad, 0.55f * _fontSize * static_cast<float>(cell.text.size()));
                const float bx = cell.style.align == SheetEngine::Align::Right ? cx + cw - kPad - w
                    : cell.style.align == SheetEngine::Align::Center ? cx + (cw - w) * 0.5f : cx + kPad;
                if (w > 0.0f) renderer.FillRect(Rect(bx, cy + ch * 0.35f, w, ch * 0.3f), WithAlpha(ink, 0.6f));
                return;
            }
            ts.color = ink;
            ts.weight = cell.style.bold ? FontWeight::Bold : FontWeight::Regular;
            ts.fontStyle = cell.style.italic ? FontStyle::Italic : FontStyle::Normal;
            // ITextEngine's bitmask: 1 underline, 2 line-through.
            ts.textDecoration = static_cast<uint8_t>((cell.style.underline ? 1 : 0) | (cell.style.strike ? 2 : 0));
            ts.textAlign = cell.style.align == SheetEngine::Align::Right ? TextAlign::Right
                : cell.style.align == SheetEngine::Align::Center ? TextAlign::Center : TextAlign::Left;
            const float textW = std::max(0.0f, cw - 2.0f * kPad);
            // Rich text: a segment per run, and the text between in the
            // cell's look (a segment always gives its colour). A link draws
            // in the accent, underlined; a code span on a faint fill.
            std::vector<TextSegment> segments;
            if (!cell.runs.empty()) {
                size_t at = 0;
                auto plain = [&](size_t end) {
                    if (end <= at) return;
                    TextSegment seg;
                    seg.text = cell.text.substr(at, end - at);
                    seg.color = ink;
                    segments.push_back(std::move(seg));
                };
                for (const SheetEngine::Run& run : cell.runs) {
                    if (run.start < at || run.end > cell.text.size() || run.start >= run.end) continue;
                    plain(run.start);
                    TextSegment seg;
                    seg.text = cell.text.substr(run.start, run.end - run.start);
                    seg.color = run.colorRgba ? FromRgba(run.colorRgba) : ink;
                    if (run.bold >= 0) {
                        seg.fontWeight = run.bold ? FontWeight::Bold : FontWeight::Regular;
                        seg.hasFontWeight = true;
                    }
                    if (run.italic >= 0) {
                        seg.fontStyle = run.italic ? FontStyle::Italic : FontStyle::Normal;
                        seg.hasFontStyle = true;
                    }
                    if (run.underline >= 0 || run.strike >= 0) {
                        const bool u = run.underline >= 0 ? run.underline != 0 : (ts.textDecoration & 1) != 0;
                        const bool s = run.strike >= 0 ? run.strike != 0 : (ts.textDecoration & 2) != 0;
                        seg.textDecoration = static_cast<uint8_t>((u ? 1 : 0) | (s ? 2 : 0));
                        seg.hasTextDecoration = true;
                    }
                    if (run.link) {
                        if (!run.colorRgba) seg.color = _accent;
                        seg.textDecoration = static_cast<uint8_t>((seg.hasTextDecoration ? seg.textDecoration : ts.textDecoration) | 1);
                        seg.hasTextDecoration = true;
                    }
                    // A code span's fill is painted here (the text engine
                    // draws glyphs only), on one line; wrapped, it reads
                    // as the cell's text.
                    if (run.code) {
                        seg.backgroundColor = WithAlpha(ink, 0.16f);
                        seg.hasBackgroundColor = true;
                    }
                    segments.push_back(std::move(seg));
                    at = run.end;
                }
                plain(cell.text.size());
            }
            auto draw = [&](float top) {
                if (segments.empty()) {
                    textEngine.Draw(renderer, cell.text, ts, Point(cx + kPad, top), textW);
                } else if (ts.numberOfLines != 1) {
                    textEngine.Draw(renderer, cell.text, ts, segments, Point(cx + kPad, top), textW);
                } else {
                    // One line: the segments draw wraps whatever is wider
                    // than its width, so they draw at their own width, placed
                    // by the cell's alignment and clipped to the cell, as a
                    // plain cell's one line is.
                    TextStyle one = ts;
                    one.textAlign = TextAlign::Left;
                    float w = 0.0f;
                    std::vector<float> widths;
                    widths.reserve(segments.size());
                    for (const TextSegment& seg : segments) {
                        TextStyle part = one;
                        if (seg.hasFontWeight) part.weight = seg.fontWeight;
                        if (seg.hasFontStyle) part.fontStyle = seg.fontStyle;
                        widths.push_back(textEngine.Measure(seg.text, part, 0.0f).width);
                        w += widths.back();
                    }
                    const float x = cell.style.align == SheetEngine::Align::Right ? cx + cw - kPad - w
                        : cell.style.align == SheetEngine::Align::Center ? cx + (cw - w) * 0.5f : cx + kPad;
                    // Each code span's fill under its letters.
                    const float boxH = one.lineHeight > 0.0f ? one.lineHeight : lineH;
                    const float fillY = top + (boxH - lineH) * 0.5f;
                    float segX = x;
                    renderer.PushClip(Rect(cx, cy, cw, ch));
                    for (size_t k = 0; k < segments.size(); ++k) {
                        if (segments[k].hasBackgroundColor) {
                            renderer.FillRoundedRect(Rect(segX - 2.0f, fillY, widths[k] + 4.0f, lineH), 3.0f, segments[k].backgroundColor);
                        }
                        segX += widths[k];
                    }
                    textEngine.Draw(renderer, cell.text, one, segments, Point(x, top), 0.0f);
                    renderer.PopClip();
                }
            };
            // The text block: one line, or the wrapped lines at the column's
            // width. A line break in the text wraps the cell, as Excel turns
            // on Wrap for it.
            const bool wraps = cell.style.wrap || cell.text.find('\n') != std::string::npos;
            float blockH = lineH;
            if (wraps) {
                ts.numberOfLines = 0;
                ts.lineHeight = 0.0f;
                // At least a line per line break: the engines fold a trailing
                // empty line into the one before, so "a" + break draws "a" on
                // the first of the row's two lines, as the editor shows it.
                const float breaks = static_cast<float>(std::count(cell.text.begin(), cell.text.end(), '\n'));
                blockH = std::max({ lineH, textEngine.Measure(cell.text, ts, textW).height, lineH + breaks * _pitchStride });
            }
            const bool multiLine = wraps && blockH > lineH * 1.05f;
            if (!multiLine && ch <= lineH + 2.0f * margin + 0.5f) {
                // A row too short to show an alignment: cap-centred, as always.
                ts.numberOfLines = 1;
                ts.lineHeight = ch;
                draw(cy);
                return;
            }
            const float top = cy + BlockTop(cell.style.valign, wraps, ch, blockH, margin);
            if (multiLine) {
                renderer.PushClip(Rect(cx, cy, cw, ch));
                draw(top);
                renderer.PopClip();
            } else {
                ts.numberOfLines = 1;
                ts.lineHeight = lineH;
                draw(top);
            }
    };
    forEachPane([&](size_t i, size_t j) {
        if (_inMerge[i * nc + j]) return;
        drawCellText(_cells[i * nc + j], ox + _columns[j].offset, oy + _rows[i].offset, _columns[j].size, _rows[i].size);
    });
    forEachMerge([&](const MergeDraw& m, const Rect& r) { drawCellText(m.cell, r.x, r.y, r.width, r.height); });

    // Header labels.
    if (legible) {
        TextStyle hs;
        hs.fontSize = _fontSize * 0.85f;
        hs.color = _headerText;
        hs.numberOfLines = 1;
        hs.textAlign = TextAlign::Center;
        hs.lineHeight = _headerHeight;
        for (int scrolled = 0; scrolled < 2; ++scrolled) {
            const float x0 = scrolled ? scrolledLeft : ox;
            renderer.PushClip(Rect(x0, rect.y, std::max(0.0f, (scrolled ? bodyRight : scrolledLeft) - x0), _headerHeight));
            for (const Track& t : _columns) {
                if ((t.index > _frozenColumns) != (scrolled == 1)) continue;
                textEngine.Draw(renderer, ColumnLabel(t.index), hs, Point(ox + t.offset, rect.y), t.size);
            }
            renderer.PopClip();
            const float y0 = scrolled ? scrolledTop : oy;
            renderer.PushClip(Rect(rect.x, y0, _headerWidth, std::max(0.0f, (scrolled ? bodyBottom : scrolledTop) - y0)));
            for (const Track& t : _rows) {
                if ((t.index > _frozenRows) != (scrolled == 1)) continue;
                hs.lineHeight = t.size;
                textEngine.Draw(renderer, std::to_string(t.index), hs, Point(rect.x, oy + t.offset), _headerWidth);
            }
            renderer.PopClip();
        }
    }

    // The selection's border, and the active cell's heavier one.
    if (selVisible && (r0 != r1 || c0 != c1)) {
        renderer.PushClip(spanClip(r0, c0));
        renderer.StrokeRect(Rect(ox + selLeft, oy + selTop, selRight - selLeft, selBottom - selTop), point, _accent);
        renderer.PopClip();
    }
    for (const Span& sp : others) {
        renderer.PushClip(spanClip(sp.r0, sp.c0));
        renderer.StrokeRect(Rect(ox + sp.left, oy + sp.top, sp.right - sp.left, sp.bottom - sp.top), point, _accent);
        renderer.PopClip();
    }
    if (activeVisible) {
        renderer.PushClip(spanClip(view->row, view->column));
        renderer.StrokeRect(Rect(rect.x + active.x, rect.y + active.y, active.width, active.height), 2.0f * point, _accent);
        renderer.PopClip();
    }
    // The fill handle: a square on the selection's bottom-right corner, when
    // that corner is on screen (its last row and column are laid out). None
    // on a selection of more than one range: a fill takes one.
    if (!multiRange) {
        Rect end;
        if (r1 != kLastRowAll && c1 != kLastColumnAll && CellRect(r1, c1, end)) {
            constexpr float kHandle = 6.0f;
            const float cx = rect.x + end.x + end.width, cy = rect.y + end.y + end.height;
            renderer.PushClip(spanClip(r1, c1));
            renderer.FillRect(Rect(cx - kHandle / 2 - point, cy - kHandle / 2 - point, kHandle + 2 * point, kHandle + 2 * point), _background);
            renderer.FillRect(Rect(cx - kHandle / 2, cy - kHandle / 2, kHandle, kHandle), _accent);
            renderer.PopClip();
        }
    }

    renderer.PopClip();
    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
