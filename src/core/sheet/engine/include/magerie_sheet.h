#pragma once

// The spreadsheet engine's C ABI (#1088), implemented in Rust by
// ../src/lib.rs over IronCalc. Keep the two in step. Contract:
//   - Sheets are 0-based; rows and columns are 1-based (A1 is row 1, col 1).
//   - Strings in are UTF-8 and NUL-terminated. Strings and bytes out belong to
//     the caller: msheet_free_string / msheet_free_bytes.
//   - A failed call returns null, -1 or 0 as documented and leaves its reason
//     for msheet_last_error on the calling thread. No panic crosses the ABI.
//   - Main thread only.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct MSheet MSheet;

// A new workbook with one empty sheet, or null.
MSheet* msheet_new(void);
// A workbook from msheet_to_bytes output, evaluated, or null. Undo starts empty.
MSheet* msheet_from_bytes(const uint8_t* data, size_t len);
void msheet_free(MSheet* sheet);

// A cell as a user typed it (number, text, or "=formula"), then recalculated.
// One undo step. 0, or -1.
int32_t msheet_set_input(MSheet* sheet, uint32_t index, int32_t row, int32_t column, const char* text);
// The value as displayed, or null.
char* msheet_formatted_value(const MSheet* sheet, uint32_t index, int32_t row, int32_t column);
// What the user typed (a formula keeps its "="), or null.
char* msheet_content(const MSheet* sheet, uint32_t index, int32_t row, int32_t column);
// The text the cell editor shows: a text cell's rich text as markdown
// (**bold**, *italic*, ~~strike~~, <u>underline</u>, `code`, [text](url)),
// anything else as typed. Null on error.
char* msheet_edit_text(const MSheet* sheet, uint32_t index, int32_t row, int32_t column);
// Sets a cell from the editor's text: the markdown's marks become the
// cell's runs, what markdown cannot say (a colour) carries through, and a
// number, date or formula takes none. One undo step. 0, or -1.
int32_t msheet_set_edit_text(MSheet* sheet, uint32_t index, int32_t row, int32_t column, const char* text);
// The address the link at byte `at` of the cell's shown text opens (a web
// or mail address only), or null.
char* msheet_cell_link(const MSheet* sheet, uint32_t index, int32_t row, int32_t column, uint32_t at);

// 1 if a change was undone / redone, 0 if there was none, -1 on error.
int32_t msheet_undo(MSheet* sheet);
int32_t msheet_redo(MSheet* sheet);

// Adds a sheet at the end. 0, or -1.
int32_t msheet_new_sheet(MSheet* sheet);
// The sheet count, or -1.
int32_t msheet_sheet_count(const MSheet* sheet);

// The workbook as bytes, length in *len, or null.
uint8_t* msheet_to_bytes(const MSheet* sheet, size_t* len);
void msheet_free_bytes(uint8_t* data, size_t len);
// A workbook from an .xlsx file (UTF-8 path, at most 50 MB), evaluated, or
// null. Undo starts empty.
MSheet* msheet_from_xlsx_file(const char* path);
// Writes the workbook as .xlsx, replacing a file there. 0, or -1.
int32_t msheet_to_xlsx_file(const MSheet* sheet, const char* path);
void msheet_free_string(char* text);

// Why the last call on this thread failed ("" if it did not). Do not free.
const char* msheet_last_error(void);

// The selected sheet's view (IronCalc keeps it: navigation, scrolling to keep
// the selection visible, and saving it happen in the engine). Rows and
// columns 1-based; range is first row, first column, last row, last column.
typedef struct MSheetView {
    uint32_t sheet;
    int32_t row;
    int32_t column;
    int32_t range[4];
    int32_t top_row;       // the first row past the frozen rows on screen
    int32_t left_column;   // the first column past the frozen columns
    int32_t frozen_rows;
    int32_t frozen_columns;
} MSheetView;
int32_t msheet_view(const MSheet* sheet, MSheetView* out);

// Size in whole points as the grid draws it (0 when hidden), or -1.
double msheet_row_height(const MSheet* sheet, uint32_t index, int32_t row);
// The grid's line metrics: the first line's box, the step to each line after
// it, and the margin above and below a cell's text. A row the user never
// sized grows to first + (lines - 1) * stride + 2 * margin for its cells'
// line breaks (msheet_row_height); a cell merged down several rows grows the
// last of them by what the span lacks. Not saved. 0, or -1.
int32_t msheet_set_line_pitch(MSheet* sheet, double first, double stride, double margin);
double msheet_column_width(const MSheet* sheet, uint32_t index, int32_t column);

// The grid's size less its headers: navigation scrolls by it.
int32_t msheet_set_window(MSheet* sheet, double width, double height);
int32_t msheet_select_cell(MSheet* sheet, int32_t row, int32_t column);
// Extends the selection from the active cell (a drag or a Shift-click).
int32_t msheet_select_to(MSheet* sheet, int32_t row, int32_t column);
int32_t msheet_select_range(MSheet* sheet, int32_t row, int32_t column, int32_t last_row, int32_t last_column);
// Adds a range to the selection (Cmd/Ctrl+click or drag): the selection so
// far stays, this range becomes the active one. Any other selection, an
// insert or delete, a paste, undo or redo leaves one range. 0, or -1.
int32_t msheet_add_range(MSheet* sheet, int32_t row, int32_t column, int32_t last_row, int32_t last_column);
typedef struct MSheetRange {
    int32_t row;
    int32_t column;
    int32_t last_row;
    int32_t last_column;
} MSheetRange;
// The selected sheet's ranges in the order added, the active one last, up
// to cap into out. The count there is, or -1.
int32_t msheet_ranges(const MSheet* sheet, MSheetRange* out, size_t cap);
// Scrolls so this row and column are the first past the frozen panes.
int32_t msheet_scroll_to(MSheet* sheet, int32_t top_row, int32_t left_column);
// "ArrowLeft/Right/Up/Down", "PageUp/Down"; extend = Shift, to_edge = Cmd
// or Ctrl. 1 if handled, 0 if not a navigation key, -1 on error.
int32_t msheet_navigate(MSheet* sheet, const char* key, bool extend, bool to_edge);

// How a cell draws. align: 1 left, 2 centre, 3 right (general resolved by
// the value's type); valign: 1 top, 2 centre, 3 bottom. Colours 0xRRGGBBAA,
// 0 for the grid's own.
typedef struct MSheetCellStyle {
    bool bold;
    bool italic;
    bool underline;
    bool strike;
    bool wrap;
    int32_t align;
    int32_t valign;
    uint32_t text_rgba;
    uint32_t fill_rgba;
    // How many runs draw over this style (msheet_cell_runs).
    int32_t runs;
} MSheetCellStyle;
// The displayed text (free with msheet_free_string) and its style, or null.
char* msheet_display(const MSheet* sheet, uint32_t index, int32_t row, int32_t column, MSheetCellStyle* out);

// One run of a cell's rich text (#1088): bytes start..end of its displayed
// text (UTF-8) and its look; each flag -1 (the cell's), 0 or 1; color_rgba
// 0 is the cell's colour.
typedef struct MSheetRun {
    uint32_t start;
    uint32_t end;
    int8_t bold;
    int8_t italic;
    int8_t underline;
    int8_t strike;
    // 1 for a code span; 1 for a link (msheet_cell_link has its address).
    int8_t code;
    int8_t link;
    uint32_t color_rgba;
} MSheetRun;
// The cell's runs, up to cap into out, while it shows the text they were
// made for. The count it has (over cap: call again with room), or -1.
int32_t msheet_cell_runs(const MSheet* sheet, uint32_t index, int32_t row, int32_t column, MSheetRun* out, size_t cap);

// One undo step each. 0, or -1.
int32_t msheet_set_range_bold(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column, bool bold);
int32_t msheet_set_frozen(MSheet* sheet, uint32_t index, int32_t rows, int32_t columns);
// Delimited text (a paste, a CSV file) into a sheet from (row, column), as
// typed values; delimiter '\t', ',', ';' or '|', RFC 4180 quoting. One undo
// step. markdown: text fields' marks become runs (a paste; a file's text
// stays as written). The rows imported, or -1.
int32_t msheet_import_delimited(MSheet* sheet, uint32_t index, int32_t row, int32_t column, const char* text, uint8_t delimiter, bool markdown);
// Another app's HTML table at (row, column): values typed as input, with
// bold, italic, underline, strikethrough, colours, number formats, alignment
// and wrap from its markup, then its column widths on columns still at the
// default and its row heights on default rows they make taller. *steps is
// the undo steps made (the paste, then one per run of sizes): undo them
// together. The rows pasted, or -1 (no table).
int32_t msheet_import_html(MSheet* sheet, uint32_t index, int32_t row, int32_t column, const char* html, int32_t* steps);
// Fills from a range down to row `to` (down) or right to column `to`: a
// series continues, anything else copies (formulas shifted). One undo step.
// 0, or -1.
int32_t msheet_fill(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column, bool down, int32_t to);
// One style property on a range ("font.b", "font.u", "font.color",
// "fill.color", "num_fmt", "alignment.horizontal", ...), its value as text.
// One undo step. 0, or -1.
int32_t msheet_set_range_style(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column, const char* path, const char* value);
// The cell's number format code, or null.
char* msheet_number_format(const MSheet* sheet, uint32_t index, int32_t row, int32_t column);
// A sheet's used range from A1 as CSV, cells as shown. "" for an empty
// sheet; null on error.
char* msheet_sheet_csv(const MSheet* sheet, uint32_t index);
// Every sheet's cells from A1 as JSON: [{"name", "rows": [[cell, ...], ...]}].
// A cell is a number, text, a boolean, null (empty), or {"value", "text"} for
// a number with a number format. No empty edges, nothing past the limits.
// NULL on error.
char* msheet_tables(const MSheet* sheet, int32_t max_rows, int32_t max_columns);
// The sheets' names in order, separated by U+001F. Null on error.
char* msheet_sheet_names(const MSheet* sheet);
// Shows a sheet (not an undo step). 0, or -1.
int32_t msheet_select_sheet(MSheet* sheet, uint32_t index);
// Renames a sheet; one undo step. 0, or -1 (empty, duplicate, invalid).
int32_t msheet_rename_sheet(MSheet* sheet, uint32_t index, const char* name);
// Deletes a sheet (never the last); one undo step. 0, or -1.
int32_t msheet_delete_sheet(MSheet* sheet, uint32_t index);
// Column widths (is_column) or row heights for start..=end, in points. One
// undo step. 0, or -1.
int32_t msheet_resize(MSheet* sheet, uint32_t index, bool is_column, int32_t start, int32_t end, double size);
// Inserts count (1..1000) empty columns or rows before at. One undo step. The
// count inserted, or -1.
int32_t msheet_insert(MSheet* sheet, uint32_t index, bool is_column, int32_t at, int32_t count);
// Deletes count columns or rows from at, clamped to the sheet's data. One undo
// step. The count deleted (0: nothing there, no step), or -1.
int32_t msheet_delete(MSheet* sheet, uint32_t index, bool is_column, int32_t at, int32_t count);
// Copies (cut: cuts) the selection into the sheet clipboard; returns its
// values as TSV and sets *out_html to them as an HTML table (both freed with
// msheet_free_string). Null on error.
char* msheet_copy(const MSheet* sheet, bool cut, char** out_html);
// Pastes the sheet clipboard at the selection while the OS clipboard still
// holds its TSV (clipboard_text): formulas, styles, links, merged cells. The
// undo steps made (1, or more when it settles merged cells), to undo
// together; 0 the OS clipboard holds something else, -1 an error.
int32_t msheet_paste_copy(MSheet* sheet, const char* clipboard_text);
// Clears the values in a range, keeping its formatting (Delete), clamped to
// the cells the sheet uses (a whole column or sheet is cheap). 1 cleared (one
// undo step), 0 nothing there (no step), -1 an error.
int32_t msheet_clear_range(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column);

// Merges a range into one cell at its top-left (Excel's Merge Cells): the
// first cell in reading order holding something keeps it, moved to the
// top-left; the others are cleared first. The undo steps made (the clears,
// then the merge), to undo together; -1 (one cell, a merged cell or an array
// formula in the way).
int32_t msheet_merge(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column);
// Unmerges every merged cell the range touches. 1 (one undo step), 0 none
// there, -1 an error.
int32_t msheet_unmerge(MSheet* sheet, uint32_t index, int32_t row, int32_t column, int32_t last_row, int32_t last_column);
// A merged cell: its top-left and bottom-right cells.
typedef struct MSheetMerge {
    int32_t row;
    int32_t column;
    int32_t last_row;
    int32_t last_column;
} MSheetMerge;
// The sheet's merged cells, up to cap into out. The count it has (over cap:
// call again with room), or -1.
int32_t msheet_merges(const MSheet* sheet, uint32_t index, MSheetMerge* out, size_t cap);

#ifdef __cplusplus
}
#endif
