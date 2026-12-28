# sheet/engine/

The spreadsheet engine crate (#1088): IronCalc (`ironcalc_base`, and `ironcalc` for .xlsx import and export; MIT OR Apache-2.0) behind a C ABI, built as the static library `magerie_sheet`.

| File | What |
|------|------|
| `src/lib.rs` | The `extern "C"` functions. Each catches a panic and reports it as an error, so no unwind crosses into C++. |
| `src/html_import.rs` | Another app's HTML table: each cell's text, its look, the runs of text styled in part, and its merged cells (colspan, rowspan). |
| `src/markdown.rs` | Rich text as Markdown for the cell editor: a cell's text and runs written as the Markdown the editor shows, and the editor's text read back into text and runs (CommonMark emphasis, except that a single `*` never opens inside a word, so `2*3*4` stays plain; `<u>` for underline; code, links, `- ` bullets). The runs stay the storage: formulas and other apps see plain text. What Markdown cannot say (a colour) carries through an edit by the text diff. |
| `src/runs.rs` | Rich text in cells (partly bold, italic or coloured): runs of a cell's text, kept beside the model (IronCalc 0.9 has none), with how an edit, a row insert or a whole-cell style changes them. |
| `src/xlsx_runs.rs` | Rich text in .xlsx files: the runs of `xl/sharedStrings.xml` read after IronCalc's import (it reads them plain) and written into the file its export made. |
| `src/xlsx_blanks.rs` | Cells an .xlsx file styles and gives no value (`<c s="1" t="n"/>`): IronCalc's import reads them as 0 (or FALSE), Excel shows them blank, so they are emptied after the import, keeping their style. |
| `include/magerie_sheet.h` | Their C declarations. Keep it in step with `lib.rs`. |
| `Cargo.toml`, `Cargo.lock` | The crate and its exact dependency versions. Every build uses `--locked`. |
| `rust-toolchain.toml` | The Rust version (1.88.0) and the targets every build machine installs. |

**Building.** CMake runs `cargo build --release --locked` from this folder into `build/cargo/` (the `sheet_engine_build` target) and links the archive into Magerie. A machine needs rustup (https://rustup.rs); its first build here installs the pinned toolchain and targets. No other step.

**Upgrading IronCalc** (or the toolchain): bump `Cargo.toml` and `rust-toolchain.toml`, run `cargo update -p ironcalc_base` here, then regenerate the notices (`node scripts/rust-notices.mjs --write`) so `third-party/licenses/ironcalc/rust-crates.txt` lists the new crate set; the third-party gate fails until it matches `Cargo.lock`.

**Rich text and undo.** A cell's runs live in `MSheet` beside the model, and their history moves with IronCalc's: every IronCalc call that can make an undo step goes through `MSheet::step` / `step_with`, which flushes IronCalc's send queue after it (every step IronCalc makes is queued there too, and nothing else reads it) and records one runs entry when the queue was not empty. `msheet_undo` / `msheet_redo` pop one each. A new mutation must go through `step`, or undo and the runs fall out of step.

**Line breaks and row heights.** A row the user never sized grows to fit its cells' line breaks: `msheet_row_height` returns the larger of the stored height and the lines' block, first line + (lines - 1) × stride + 2 × margin from the grid's measured metrics (`msheet_set_line_pitch`, set by the grid from its font, never saved, the same block the grid draws, so a fitted row holds its lines exactly), so every reader of a row height (the grid's layout, its merges, its scroll) agrees, and a row shrinks back when its lines go. A cell merged down several rows needs its lines from the rows together: the last of them grows by what the ones above it lack. IronCalc's own `set_user_input` grows a row for a typed line break at its own line height and marks it user-sized, after which it never fits again, so `user_input` writes such an input as a one-cell paste (one undo step, a merged cell stays merged) and puts the selection back.

**Several ranges.** IronCalc holds one selected range, so a selection of more (Cmd/Ctrl+click) keeps the ones before the active range in `MSheet.extra` (`msheet_add_range`, `msheet_ranges`). Any other selection, an insert or delete, a paste, a fill, undo or redo empties it. `msheet_copy` joins ranges that share the same rows or the same columns into one table (text and HTML, no sheet clipboard), as Excel does; otherwise it copies the active range.

**Saving.** `msheet_to_bytes` writes IronCalc's own bytes when no cell has runs (as before, so an older build reads it), and otherwise an envelope: `MSHEETRT`, a version byte, IronCalc's bytes and the runs as JSON. `msheet_from_bytes` reads both.
