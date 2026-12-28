#pragma once

// One spreadsheet workbook (#1088): IronCalc behind the C ABI in
// engine/include/magerie_sheet.h. Owns its handle; main thread only.
// Sheets are 0-based, rows and columns 1-based (A1 is row 1, column 1).

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

struct MSheet;

namespace magerie {

class SheetEngine {
public:
    // The selected sheet's view: IronCalc keeps the selection, the scroll
    // position and the frozen panes, so navigation and saving them happen
    // in the engine. Range: first row, first column, last row, last column.
    struct View {
        uint32_t sheet = 0;
        int32_t row = 1, column = 1;
        int32_t range[4] = { 1, 1, 1, 1 };
        int32_t topRow = 1, leftColumn = 1;   // first past the frozen panes
        int32_t frozenRows = 0, frozenColumns = 0;
        // How far into topRow and leftColumn the grid is scrolled, in
        // points: 0 <= offset < the track's size (smooth scrolling).
        float offsetY = 0.0f, offsetX = 0.0f;
    };

    enum class Align : uint8_t { Left = 1, Center = 2, Right = 3 };
    enum class VAlign : uint8_t { Top = 1, Center = 2, Bottom = 3 };

    // How a cell draws. Colours 0xRRGGBBAA; 0 is the grid's own.
    struct CellStyle {
        bool bold = false;
        bool italic = false;
        bool underline = false;
        bool strike = false;
        bool wrap = false;
        Align align = Align::Left;
        VAlign valign = VAlign::Bottom;
        uint32_t textRgba = 0;
        uint32_t fillRgba = 0;
        // How many runs draw over it (CellRuns).
        int runs = 0;
    };

    // One run of a cell's rich text (#1088): bytes [start, end) of its
    // displayed text and its look; each flag -1 (the cell's), 0 or 1;
    // colorRgba 0 is the cell's colour.
    struct Run {
        uint32_t start = 0;
        uint32_t end = 0;
        int8_t bold = -1;
        int8_t italic = -1;
        int8_t underline = -1;
        int8_t strike = -1;
        uint32_t colorRgba = 0;
        bool code = false;
        bool link = false;
    };

    // A new workbook with one empty sheet; null if the engine failed.
    static std::unique_ptr<SheetEngine> Create();
    // A workbook from ToBytes output; null if the bytes are not one.
    static std::unique_ptr<SheetEngine> FromBytes(const uint8_t* data, size_t len);
    // A workbook from an .xlsx file (UTF-8 path); null if it is not one.
    static std::unique_ptr<SheetEngine> FromXlsxFile(const std::string& path);

    ~SheetEngine();
    SheetEngine(const SheetEngine&) = delete;
    SheetEngine& operator=(const SheetEngine&) = delete;

    // A cell as typed (number, text or "=formula"), recalculated; one undo step.
    bool SetInput(uint32_t sheet, int32_t row, int32_t column, const std::string& text);
    // The value as displayed, or nullopt on a bad address.
    std::optional<std::string> FormattedValue(uint32_t sheet, int32_t row, int32_t column) const;
    // What was typed (a formula keeps its "="), or nullopt.
    std::optional<std::string> Content(uint32_t sheet, int32_t row, int32_t column) const;
    // The cell editor's text: a text cell's rich text as markdown, anything
    // else as typed; nullopt on a bad address.
    std::optional<std::string> EditText(uint32_t sheet, int32_t row, int32_t column) const;
    // A cell from the editor's text (its marks become runs); one undo step.
    bool SetEditText(uint32_t sheet, int32_t row, int32_t column, const std::string& text);
    // The address the link at byte `at` of the shown text opens, or nullopt.
    std::optional<std::string> CellLink(uint32_t sheet, int32_t row, int32_t column, uint32_t at) const;
    // The displayed text and how it draws, or nullopt on a bad address.
    std::optional<std::string> Display(uint32_t sheet, int32_t row, int32_t column, CellStyle& style) const;
    // The cell's runs while it shows the text they were made for; empty
    // when it has none.
    std::vector<Run> CellRuns(uint32_t sheet, int32_t row, int32_t column) const;

    // True if a change was undone / redone.
    bool Undo();
    bool Redo();

    bool NewSheet();
    int SheetCount() const;
    bool SetRangeBold(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, bool bold);
    bool SetFrozen(uint32_t sheet, int32_t rows, int32_t columns);
    // Fills from a range down to row `to` (down) or right to column `to`.
    bool Fill(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, bool down, int32_t to);
    // One style property on a range (IronCalc's path and text value).
    bool SetRangeStyle(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn, const std::string& path, const std::string& value);
    // The cell's number format code ("general", "0.00%", ...).
    std::optional<std::string> NumberFormat(uint32_t sheet, int32_t row, int32_t column) const;
    // A sheet as CSV from A1, cells as shown.
    std::optional<std::string> SheetCsv(uint32_t sheet) const;
    // Every sheet's typed cells from A1 as JSON (msheet_tables), for the
    // Spreadsheet node's table output.
    std::optional<std::string> Tables(int32_t maxRows, int32_t maxColumns) const;
    // The sheets' names in order; empty on error.
    std::vector<std::string> SheetNames() const;
    // Shows a sheet (not an undo step).
    bool SelectSheet(uint32_t sheet);
    // Renames a sheet / deletes one (never the last). One undo step each.
    bool RenameSheet(uint32_t sheet, const std::string& name);
    bool DeleteSheet(uint32_t sheet);
    // Column widths (isColumn) or row heights for start..end, in points.
    bool Resize(uint32_t sheet, bool isColumn, int32_t start, int32_t end, double size);
    // Inserts count (1..1000) columns or rows before at: the count, or -1.
    int Insert(uint32_t sheet, bool isColumn, int32_t at, int32_t count);
    // Deletes count columns or rows from at, clamped to the data: the count
    // (0: nothing there, no step), or -1.
    int Delete(uint32_t sheet, bool isColumn, int32_t at, int32_t count);
    // Copies (or cuts) the selection into the sheet clipboard (process-wide):
    // its values as TSV and as an HTML table, for the OS clipboard.
    struct Copied {
        std::string tsv;
        std::string html;
    };
    std::optional<Copied> Copy(bool cut) const;
    // Pastes the sheet clipboard at the selection while the OS clipboard still
    // holds its TSV: the undo steps made (1, or more when it settles merged
    // cells; undo them together), 0 the OS clipboard holds something else,
    // -1 an error.
    int PasteCopy(const std::string& clipboardText);
    // Delimited text from (row, column) as typed values; delimiter '\t', ',',
    // ';' or '|'. One undo step. The rows imported, or -1.
    int ImportDelimited(uint32_t sheet, int32_t row, int32_t column, const std::string& text, char delimiter, bool markdown);
    // Another app's HTML table from (row, column): typed values with the
    // look its markup gives (bold, italic, underline, strikethrough,
    // colours, number formats, alignment, wrap), then its column widths and
    // row heights where the sheet's are still the default. `steps` is the
    // undo steps made, to undo together. The rows imported, or -1.
    int ImportHtml(uint32_t sheet, int32_t row, int32_t column, const std::string& html, int& steps);
    // Clears the values in a range, keeping its formatting (Delete); one undo
    // step. False with nothing there to clear (no step) or on an error.
    bool ClearRange(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn);

    // A merged cell: its top-left and bottom-right cells.
    struct MergedCell {
        int32_t row = 0, column = 0, lastRow = 0, lastColumn = 0;
        bool operator==(const MergedCell&) const = default;
    };
    // Merges a range into one cell at its top-left; the first value in
    // reading order is kept there, the others cleared. The undo steps made
    // (undo them together), or -1 (one cell, a merged cell in the way).
    int Merge(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn);
    // Unmerges the merged cells a range touches: true when there were any
    // (one undo step).
    bool Unmerge(uint32_t sheet, int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn);
    // The sheet's merged cells.
    std::vector<MergedCell> Merges(uint32_t sheet) const;

    // The view, or nullopt if the engine failed.
    std::optional<View> GetView() const;
    // Whole points as the grid draws them; 0 when hidden, -1 on a bad index.
    float RowHeight(uint32_t sheet, int32_t row) const;
    // The grid's line metrics (first line's box, the step to each line
    // after it, the margin above and below the text): a row the user never
    // sized grows to fit its cells' line breaks. Not saved.
    void SetLinePitch(float first, float stride, float margin);
    float ColumnWidth(uint32_t sheet, int32_t column) const;
    // The grid's size less its headers: navigation scrolls by it.
    bool SetWindow(float width, float height);
    bool SelectCell(int32_t row, int32_t column);
    // Extends the selection from the active cell (a drag, a Shift-click),
    // leaving the view where it is.
    bool SelectTo(int32_t row, int32_t column);
    bool SelectRange(int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn);
    // Adds a range to the selection, as its active one (Cmd/Ctrl+click).
    bool AddRange(int32_t row, int32_t column, int32_t lastRow, int32_t lastColumn);
    // The selected ranges, the active one (the view's range) last.
    struct Range {
        int32_t row = 0, column = 0, lastRow = 0, lastColumn = 0;
    };
    std::vector<Range> Ranges() const;
    // Scrolls so this row and column are the first past the frozen panes.
    bool ScrollTo(int32_t topRow, int32_t leftColumn);
    // Scrolls by points (positive: down, right), part rows and columns
    // included, never past the first row or column or the sheet's last.
    // False when it did not move.
    bool ScrollBy(float dx, float dy);
    // "ArrowLeft/Right/Up/Down", "PageUp/Down"; extend = Shift, toEdge =
    // Cmd (Ctrl on Windows). False for any other key or on failure.
    bool Navigate(const std::string& key, bool extend, bool toEdge);

    // Bumped by every call that may change a cell's text or style, or the
    // sheets (not the selection or the scroll): the element's cell cache key.
    uint64_t Revision() const { return _revision; }

    // The workbook as bytes (IronCalc's format); empty on failure.
    std::vector<uint8_t> ToBytes() const;
    // Writes the workbook as .xlsx, replacing a file there.
    bool ToXlsxFile(const std::string& path) const;

    // Why the last call on this thread failed ("" if it did not).
    static std::string LastError();

private:
    explicit SheetEngine(MSheet* handle) : _handle(handle) {}
    // Counts a call that may have changed the grid, and passes its result on.
    bool Changed(bool ok) { ++_revision; return ok; }
    // After navigation: a partly scrolled-off active cell at the top or left
    // edge comes fully into view.
    void RevealActive();
    MSheet* _handle;
    uint64_t _revision = 1;
    // The part-track scroll, per sheet. IronCalc keeps the whole rows and
    // columns (its navigation scrolls them); the offset holds only while
    // its top row and left column are the ones it was scrolled into, so any
    // scroll IronCalc makes itself lands on whole tracks.
    struct PartScroll {
        int32_t topRow = 0, leftColumn = 0;
        float y = 0.0f, x = 0.0f;
    };
    std::unordered_map<uint32_t, PartScroll> _partScroll;
};

} // namespace magerie
