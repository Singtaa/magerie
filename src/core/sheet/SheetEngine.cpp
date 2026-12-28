#include "sheet/SheetEngine.h"

#include "sheet/engine/include/magerie_sheet.h"
#include <algorithm>

namespace magerie {

namespace {

// Takes a string the engine handed out, freeing it.
std::optional<std::string> Take(char* s) {
    if (!s) return std::nullopt;
    std::string out(s);
    msheet_free_string(s);
    return out;
}

} // namespace

std::unique_ptr<SheetEngine> SheetEngine::Create() {
    MSheet* h = msheet_new();
    return h ? std::unique_ptr<SheetEngine>(new SheetEngine(h)) : nullptr;
}

std::unique_ptr<SheetEngine> SheetEngine::FromBytes(const uint8_t* data, size_t len) {
    if (!data || len == 0) return nullptr;
    MSheet* h = msheet_from_bytes(data, len);
    return h ? std::unique_ptr<SheetEngine>(new SheetEngine(h)) : nullptr;
}

std::unique_ptr<SheetEngine> SheetEngine::FromXlsxFile(const std::string& path) {
    MSheet* h = msheet_from_xlsx_file(path.c_str());
    return h ? std::unique_ptr<SheetEngine>(new SheetEngine(h)) : nullptr;
}

SheetEngine::~SheetEngine() {
    msheet_free(_handle);
}

bool SheetEngine::SetInput(uint32_t sheet, int32_t row, int32_t column, const std::string& text) {
    return Changed(msheet_set_input(_handle, sheet, row, column, text.c_str()) == 0);
}

std::optional<std::string> SheetEngine::FormattedValue(uint32_t sheet, int32_t row, int32_t column) const {
    return Take(msheet_formatted_value(_handle, sheet, row, column));
}

std::optional<std::string> SheetEngine::Content(uint32_t sheet, int32_t row, int32_t column) const {
    return Take(msheet_content(_handle, sheet, row, column));
}

std::optional<std::string> SheetEngine::EditText(uint32_t sheet, int32_t row, int32_t column) const {
    return Take(msheet_edit_text(_handle, sheet, row, column));
}

bool SheetEngine::SetEditText(uint32_t sheet, int32_t row, int32_t column, const std::string& text) {
    return Changed(msheet_set_edit_text(_handle, sheet, row, column, text.c_str()) == 0);
}

std::optional<std::string> SheetEngine::CellLink(uint32_t sheet, int32_t row, int32_t column, uint32_t at) const {
    return Take(msheet_cell_link(_handle, sheet, row, column, at));
}

bool SheetEngine::Undo() {
    return Changed(msheet_undo(_handle) == 1);
}

bool SheetEngine::Redo() {
    return Changed(msheet_redo(_handle) == 1);
}

bool SheetEngine::NewSheet() {
    return Changed(msheet_new_sheet(_handle) == 0);
}

int SheetEngine::SheetCount() const {
    return msheet_sheet_count(_handle);
}

std::optional<std::string> SheetEngine::Display(uint32_t sheet, int32_t row, int32_t column, CellStyle& style) const {
    MSheetCellStyle s{};
    auto text = Take(msheet_display(_handle, sheet, row, column, &s));
    if (!text) return std::nullopt;
    style.bold = s.bold;
    style.italic = s.italic;
    style.underline = s.underline;
    style.strike = s.strike;
    style.wrap = s.wrap;
    style.valign = s.valign == 1 ? VAlign::Top : s.valign == 2 ? VAlign::Center : VAlign::Bottom;
    style.align = s.align == 3 ? Align::Right : s.align == 2 ? Align::Center : Align::Left;
    style.textRgba = s.text_rgba;
    style.fillRgba = s.fill_rgba;
    style.runs = s.runs;
    return text;
}

std::vector<SheetEngine::Run> SheetEngine::CellRuns(uint32_t sheet, int32_t row, int32_t column) const {
    std::vector<MSheetRun> raw(4);
    int32_t n = msheet_cell_runs(_handle, sheet, row, column, raw.data(), raw.size());
    if (n > static_cast<int32_t>(raw.size())) {
        raw.resize(static_cast<size_t>(n));
        n = msheet_cell_runs(_handle, sheet, row, column, raw.data(), raw.size());
    }
    std::vector<Run> runs;
    for (int32_t i = 0; i < n && i < static_cast<int32_t>(raw.size()); ++i) {
        const MSheetRun& r = raw[static_cast<size_t>(i)];
        runs.push_back({r.start, r.end, r.bold, r.italic, r.underline, r.strike, r.color_rgba, r.code == 1, r.link == 1});
    }
    return runs;
}

bool SheetEngine::SetRangeBold(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, bool bold) {
    return Changed(msheet_set_range_bold(_handle, sheet, row, column, lastRow, lastColumn, bold) == 0);
}

bool SheetEngine::SetFrozen(uint32_t sheet, int32_t rows, int32_t columns) {
    return Changed(msheet_set_frozen(_handle, sheet, rows, columns) == 0);
}

bool SheetEngine::Fill(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, bool down, int32_t to) {
    return Changed(msheet_fill(_handle, sheet, row, column, lastRow, lastColumn, down, to) == 0);
}

bool SheetEngine::SetRangeStyle(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, const std::string& path, const std::string& value) {
    return Changed(msheet_set_range_style(_handle, sheet, row, column, lastRow, lastColumn, path.c_str(), value.c_str()) == 0);
}

std::optional<std::string> SheetEngine::NumberFormat(uint32_t sheet, int32_t row, int32_t column) const {
    return Take(msheet_number_format(_handle, sheet, row, column));
}

std::optional<std::string> SheetEngine::SheetCsv(uint32_t sheet) const {
    return Take(msheet_sheet_csv(_handle, sheet));
}

std::optional<std::string> SheetEngine::Tables(int32_t maxRows, int32_t maxColumns) const {
    return Take(msheet_tables(_handle, maxRows, maxColumns));
}

std::vector<std::string> SheetEngine::SheetNames() const {
    std::vector<std::string> names;
    std::optional<std::string> joined = Take(msheet_sheet_names(_handle));
    if (!joined) return names;
    size_t from = 0;
    for (;;) {
        const size_t at = joined->find('\x1f', from);
        names.push_back(joined->substr(from, at == std::string::npos ? std::string::npos : at - from));
        if (at == std::string::npos) break;
        from = at + 1;
    }
    return names;
}

bool SheetEngine::SelectSheet(uint32_t sheet) {
    return msheet_select_sheet(_handle, sheet) == 0;
}

bool SheetEngine::RenameSheet(uint32_t sheet, const std::string& name) {
    return Changed(msheet_rename_sheet(_handle, sheet, name.c_str()) == 0);
}

bool SheetEngine::DeleteSheet(uint32_t sheet) {
    return Changed(msheet_delete_sheet(_handle, sheet) == 0);
}

bool SheetEngine::Resize(uint32_t sheet, bool isColumn, int32_t start, int32_t end, double size) {
    return Changed(msheet_resize(_handle, sheet, isColumn, start, end, size) == 0);
}

int SheetEngine::Insert(uint32_t sheet, bool isColumn, int32_t at, int32_t count) {
    const int n = msheet_insert(_handle, sheet, isColumn, at, count);
    Changed(n > 0);
    return n;
}

int SheetEngine::Delete(uint32_t sheet, bool isColumn, int32_t at, int32_t count) {
    const int n = msheet_delete(_handle, sheet, isColumn, at, count);
    Changed(n > 0);
    return n;
}

std::optional<SheetEngine::Copied> SheetEngine::Copy(bool cut) const {
    char* html = nullptr;
    std::optional<std::string> tsv = Take(msheet_copy(_handle, cut, &html));
    std::optional<std::string> table = Take(html);
    if (!tsv || !table) return std::nullopt;
    return Copied{std::move(*tsv), std::move(*table)};
}

int SheetEngine::PasteCopy(const std::string& clipboardText) {
    const int rc = msheet_paste_copy(_handle, clipboardText.c_str());
    Changed(rc >= 1);
    return rc;
}

int SheetEngine::ImportHtml(uint32_t sheet, int32_t row, int32_t column, const std::string& html, int& steps) {
    int32_t made = 0;
    const int rows = msheet_import_html(_handle, sheet, row, column, html.c_str(), &made);
    steps = rows >= 0 ? made : 0;
    Changed(rows >= 0);
    return rows;
}

int SheetEngine::ImportDelimited(uint32_t sheet, int32_t row, int32_t column, const std::string& text, char delimiter, bool markdown) {
    const int rows = msheet_import_delimited(_handle, sheet, row, column, text.c_str(), static_cast<uint8_t>(delimiter), markdown);
    Changed(rows >= 0);
    return rows;
}

bool SheetEngine::ClearRange(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn) {
    // 1 cleared, 0 nothing there to clear (no step made), -1 an error.
    return Changed(msheet_clear_range(_handle, sheet, row, column, lastRow, lastColumn) == 1);
}

int SheetEngine::Merge(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn) {
    const int steps = msheet_merge(_handle, sheet, row, column, lastRow, lastColumn);
    Changed(steps > 0);
    return steps;
}

bool SheetEngine::Unmerge(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn) {
    return Changed(msheet_unmerge(_handle, sheet, row, column, lastRow, lastColumn) == 1);
}

std::vector<SheetEngine::MergedCell> SheetEngine::Merges(uint32_t sheet) const {
    std::vector<MSheetMerge> raw(8);
    int32_t n = msheet_merges(_handle, sheet, raw.data(), raw.size());
    if (n > static_cast<int32_t>(raw.size())) {
        raw.resize(static_cast<size_t>(n));
        n = msheet_merges(_handle, sheet, raw.data(), raw.size());
    }
    std::vector<MergedCell> out;
    for (int32_t i = 0; i < n && i < static_cast<int32_t>(raw.size()); ++i) {
        const MSheetMerge& m = raw[static_cast<size_t>(i)];
        out.push_back({m.row, m.column, m.last_row, m.last_column});
    }
    return out;
}

std::optional<SheetEngine::View> SheetEngine::GetView() const {
    MSheetView v{};
    if (msheet_view(_handle, &v) != 0) return std::nullopt;
    View out;
    out.sheet = v.sheet;
    out.row = v.row;
    out.column = v.column;
    for (int i = 0; i < 4; ++i) out.range[i] = v.range[i];
    out.topRow = v.top_row;
    out.leftColumn = v.left_column;
    out.frozenRows = v.frozen_rows;
    out.frozenColumns = v.frozen_columns;
    const auto part = _partScroll.find(out.sheet);
    if (part != _partScroll.end()) {
        if (part->second.topRow == out.topRow) out.offsetY = part->second.y;
        if (part->second.leftColumn == out.leftColumn) out.offsetX = part->second.x;
    }
    return out;
}

float SheetEngine::RowHeight(uint32_t sheet, int32_t row) const {
    return static_cast<float>(msheet_row_height(_handle, sheet, row));
}

void SheetEngine::SetLinePitch(float first, float stride, float margin) {
    msheet_set_line_pitch(_handle, first, stride, margin);
}

float SheetEngine::ColumnWidth(uint32_t sheet, int32_t column) const {
    return static_cast<float>(msheet_column_width(_handle, sheet, column));
}

bool SheetEngine::SetWindow(float width, float height) {
    return msheet_set_window(_handle, width, height) == 0;
}

bool SheetEngine::SelectCell(int32_t row, int32_t column) {
    return msheet_select_cell(_handle, row, column) == 0;
}

bool SheetEngine::SelectTo(int32_t row, int32_t column) {
    // IronCalc scrolls to keep the far corner in view, in whole tracks: to
    // column XFD for a row-header drag. A pointer extends what is on screen,
    // and the grid's edge auto-scroll moves the view itself, so the view
    // stays where it was (the part-track offset with it).
    const auto before = GetView();
    if (msheet_select_to(_handle, row, column) != 0) return false;
    const auto after = GetView();
    if (before && after && (after->topRow != before->topRow || after->leftColumn != before->leftColumn)) {
        msheet_scroll_to(_handle, before->topRow, before->leftColumn);
    }
    return true;
}

bool SheetEngine::SelectRange(int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn) {
    return msheet_select_range(_handle, row, column, lastRow, lastColumn) == 0;
}

bool SheetEngine::AddRange(int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn) {
    return msheet_add_range(_handle, row, column, lastRow, lastColumn) == 0;
}

std::vector<SheetEngine::Range> SheetEngine::Ranges() const {
    std::vector<MSheetRange> raw(4);
    int32_t n = msheet_ranges(_handle, raw.data(), raw.size());
    if (n > static_cast<int32_t>(raw.size())) {
        raw.resize(static_cast<size_t>(n));
        n = msheet_ranges(_handle, raw.data(), raw.size());
    }
    std::vector<Range> out;
    for (int32_t i = 0; i < n && i < static_cast<int32_t>(raw.size()); ++i) {
        const MSheetRange& r = raw[static_cast<size_t>(i)];
        out.push_back({r.row, r.column, r.last_row, r.last_column});
    }
    return out;
}

bool SheetEngine::ScrollTo(int32_t topRow, int32_t leftColumn) {
    return msheet_scroll_to(_handle, topRow, leftColumn) == 0;
}

bool SheetEngine::ScrollBy(float dx, float dy) {
    const auto v = GetView();
    if (!v) return false;
    constexpr int32_t kLastRow = 1048576;
    constexpr int32_t kLastColumn = 16384;
    // Walks the first track and the offset into it by delta points, over
    // hidden tracks (size 0), clamped to [minFirst, last].
    auto walk = [](int32_t& first, float& offset, float delta, int32_t minFirst, int32_t last, auto size) {
        offset += delta;
        for (int guard = 0; guard < 1000000; ++guard) {
            if (offset < 0.0f) {
                if (first <= minFirst) { offset = 0.0f; return; }
                const float s = size(first - 1);
                if (s < 0.0f) { offset = 0.0f; return; }
                --first;
                offset += s;
                continue;
            }
            const float s = size(first);
            if (s < 0.0f) { offset = 0.0f; return; }
            if (offset < s) return;
            if (first >= last) { offset = 0.0f; return; }
            offset -= s;
            ++first;
        }
    };
    int32_t top = std::max(v->topRow, v->frozenRows + 1);
    int32_t left = std::max(v->leftColumn, v->frozenColumns + 1);
    float y = v->offsetY, x = v->offsetX;
    const uint32_t sheet = v->sheet;
    walk(top, y, dy, v->frozenRows + 1, kLastRow, [&](int32_t r) { return RowHeight(sheet, r); });
    walk(left, x, dx, v->frozenColumns + 1, kLastColumn, [&](int32_t c) { return ColumnWidth(sheet, c); });
    if (top == v->topRow && left == v->leftColumn && y == v->offsetY && x == v->offsetX) return false;
    if ((top != v->topRow || left != v->leftColumn) && msheet_scroll_to(_handle, top, left) != 0) return false;
    _partScroll[sheet] = { top, left, y, x };
    return true;
}

void SheetEngine::RevealActive() {
    const auto v = GetView();
    if (!v) return;
    auto part = _partScroll.find(v->sheet);
    if (part == _partScroll.end()) return;
    if (v->row == v->topRow) part->second.y = 0.0f;
    if (v->column == v->leftColumn) part->second.x = 0.0f;
}

bool SheetEngine::Navigate(const std::string& key, bool extend, bool toEdge) {
    const bool moved = msheet_navigate(_handle, key.c_str(), extend, toEdge) == 1;
    if (moved) RevealActive();
    return moved;
}

std::vector<uint8_t> SheetEngine::ToBytes() const {
    size_t len = 0;
    uint8_t* data = msheet_to_bytes(_handle, &len);
    if (!data) return {};
    std::vector<uint8_t> out(data, data + len);
    msheet_free_bytes(data, len);
    return out;
}

bool SheetEngine::ToXlsxFile(const std::string& path) const {
    return msheet_to_xlsx_file(_handle, path.c_str()) == 0;
}

std::string SheetEngine::LastError() {
    const char* e = msheet_last_error();
    return e ? std::string(e) : std::string();
}

} // namespace magerie
