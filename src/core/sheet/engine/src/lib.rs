//! The spreadsheet engine's C ABI (#1088): IronCalc's `UserModel` behind an
//! opaque handle, for `src/core/sheet/SheetEngine.cpp`. The header is
//! `include/magerie_sheet.h`; keep the two in step.
//!
//! - Every function catches a panic and reports it as an error, so no unwind
//!   crosses into C++.
//! - Strings in are UTF-8 and NUL-terminated. Strings and bytes out belong to
//!   the caller: free them with `msheet_free_string` / `msheet_free_bytes`.
//! - Sheets are 0-based; rows and columns are 1-based (A1 is row 1, column 1),
//!   as in IronCalc and Excel.
//! - A failed call returns its fallback (null, -1, false) and leaves its
//!   reason for `msheet_last_error` on the calling thread.

mod html_import;
mod markdown;
mod runs;
mod xlsx_blanks;
mod xlsx_runs;

use ironcalc_base::UserModel;
use runs::{CellRuns, RunsMap};
use std::cell::RefCell;
use std::ffi::{c_char, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::rc::Rc;
use std::sync::OnceLock;

/// One workbook. Main thread only (the binding's thread).
pub struct MSheet {
    model: UserModel<'static>,
    /// The rich text of its cells (runs.rs), and its undo history: one entry
    /// per IronCalc undo step, so undo and redo move the two together.
    runs: Rc<RunsMap>,
    runs_undo: Vec<RunsStep>,
    runs_redo: Vec<RunsStep>,
    /// The grid's line metrics (msheet_set_line_pitch): the first line's
    /// box, the step to each line after it, and the margin above and below
    /// the text. A row the user never sized grows to fit its cells' lines.
    pitch: Pitch,
    /// The ranges of a selection of more than one (Cmd/Ctrl+click or drag,
    /// as Excel and Sheets add them) before the active one, which is
    /// IronCalc's own (it holds one range): (sheet, [row, column, last row,
    /// last column]). Any other selection, edit of the sheet's shape, paste,
    /// undo or redo empties it.
    extra: Vec<(u32, [i32; 4])>,
}

/// The runs before and after one IronCalc undo step (the same map when the
/// step left them alone).
struct RunsStep {
    before: Rc<RunsMap>,
    after: Rc<RunsMap>,
}

/// IronCalc's send queue with nothing in it. Every undo step IronCalc makes
/// is also queued there (for syncing a remote copy), so a queue that is not
/// empty after a call says the call made a step.
fn empty_queue() -> &'static [u8] {
    static EMPTY: OnceLock<Vec<u8>> = OnceLock::new();
    EMPTY.get_or_init(|| {
        UserModel::new_empty("Empty", LOCALE, TIMEZONE, LANGUAGE).map(|mut m| m.flush_send_queue()).unwrap_or_default()
    })
}

impl MSheet {
    fn new(model: UserModel<'static>, runs: RunsMap) -> MSheet {
        let mut sheet = MSheet { model, runs: Rc::new(runs), runs_undo: Vec::new(), runs_redo: Vec::new(), pitch: Pitch { first: 16.0, stride: 16.0, margin: 4.5 }, extra: Vec::new() };
        sheet.model.flush_send_queue();
        sheet
    }

    /// One IronCalc call that may make an undo step. The send queue is
    /// emptied after it: nothing reads it, and it kept a copy of every step.
    fn step<T>(&mut self, call: impl FnOnce(&mut UserModel<'static>) -> Result<T, String>) -> Result<T, String> {
        self.step_with(call, |_, _| None)
    }

    /// As `step`, and when the call made a step, the runs it leaves:
    /// `runs` gets the runs before it and the model after it, and returns the
    /// new runs, or None to leave them.
    fn step_with<T>(
        &mut self,
        call: impl FnOnce(&mut UserModel<'static>) -> Result<T, String>,
        runs: impl FnOnce(&RunsMap, &UserModel<'static>) -> Option<RunsMap>,
    ) -> Result<T, String> {
        let out = call(&mut self.model);
        if self.model.flush_send_queue() != empty_queue() {
            let after = match out.is_ok().then(|| runs(&self.runs, &self.model)).flatten() {
                Some(next) => Rc::new(next),
                None => self.runs.clone(),
            };
            self.runs_undo.push(RunsStep { before: self.runs.clone(), after: after.clone() });
            self.runs_redo.clear();
            self.runs = after;
        }
        out
    }

    /// The cell's runs when it shows the text they were made for.
    fn shown_runs(&self, sheet: u32, row: i32, column: i32, shown: &str) -> Option<&CellRuns> {
        self.runs.get(&(sheet, row, column)).filter(|c| c.text == shown)
    }
}

// The locale, timezone and formula language every workbook uses for now.
const LOCALE: &str = "en";
const TIMEZONE: &str = "UTC";
const LANGUAGE: &str = "en";

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::default());
}

fn set_error(msg: &str) {
    let text = CString::new(msg.replace('\0', " ")).unwrap_or_default();
    LAST_ERROR.with(|e| *e.borrow_mut() = text);
}

/// Runs `f`, turning an error or a panic into `fallback` plus a last error.
fn guard<T>(fallback: T, f: impl FnOnce() -> Result<T, String>) -> T {
    set_error("");
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(v)) => v,
        Ok(Err(msg)) => {
            set_error(&msg);
            fallback
        }
        Err(_) => {
            set_error("the spreadsheet engine panicked");
            fallback
        }
    }
}

fn sheet_mut<'a>(h: *mut MSheet) -> Result<&'a mut MSheet, String> {
    // SAFETY: a non-null handle came from msheet_new / msheet_from_bytes and
    // has not been freed (SheetEngine owns it).
    unsafe { h.as_mut() }.ok_or_else(|| "no workbook".to_string())
}

fn sheet_ref<'a>(h: *const MSheet) -> Result<&'a MSheet, String> {
    // SAFETY: as sheet_mut.
    unsafe { h.as_ref() }.ok_or_else(|| "no workbook".to_string())
}

fn str_arg<'a>(p: *const c_char) -> Result<&'a str, String> {
    if p.is_null() {
        return Err("no text".to_string());
    }
    // SAFETY: the caller passes a NUL-terminated string that outlives the call.
    unsafe { CStr::from_ptr(p) }.to_str().map_err(|_| "the text is not UTF-8".to_string())
}

fn out_string(s: String) -> *mut c_char {
    CString::new(s.replace('\0', " ")).map(CString::into_raw).unwrap_or(ptr::null_mut())
}

/// A new workbook with one empty sheet, or null.
#[no_mangle]
pub extern "C" fn msheet_new() -> *mut MSheet {
    guard(ptr::null_mut(), || {
        let model = UserModel::new_empty("Workbook", LOCALE, TIMEZONE, LANGUAGE)?;
        Ok(Box::into_raw(Box::new(MSheet::new(model, RunsMap::new()))))
    })
}

/// A workbook from `msheet_to_bytes` output, evaluated, or null. Its undo
/// history starts empty.
#[no_mangle]
pub extern "C" fn msheet_from_bytes(data: *const u8, len: usize) -> *mut MSheet {
    guard(ptr::null_mut(), || {
        if data.is_null() {
            return Err("no bytes".to_string());
        }
        // SAFETY: the caller passes `len` readable bytes.
        let bytes = unsafe { std::slice::from_raw_parts(data, len) };
        let (model, runs) = envelope::read(bytes)?;
        let mut model = UserModel::from_bytes(model, LANGUAGE)?;
        model.evaluate();
        Ok(Box::into_raw(Box::new(MSheet::new(model, runs))))
    })
}

/// Frees a workbook. Null is a no-op.
#[no_mangle]
pub extern "C" fn msheet_free(h: *mut MSheet) {
    if h.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: `h` came from Box::into_raw above and is freed once.
        drop(unsafe { Box::from_raw(h) });
    }));
}

/// IronCalc's set_user_input, except that a text with line breaks leaves its
/// row's height alone. IronCalc grows the row for one (at its own line
/// height) and marks it sized by the user, after which the row never fits its
/// lines again; msheet_row_height fits them itself. A one-cell paste writes the
/// same input without that, as one undo step, keeping a merged cell merged;
/// the selection and scroll it moves are put back.
fn user_input(m: &mut UserModel<'static>, sheet: u32, row: i32, column: i32, input: &str) -> Result<(), String> {
    if !input.contains('\n') {
        return m.set_user_input(sheet, row, column, input);
    }
    let view = m.get_selected_view();
    let area = ironcalc_base::expressions::types::Area { sheet, row, column, width: 1, height: 1 };
    let quoted = format!("\"{}\"", input.replace('"', "\"\""));
    // The paste selects what it wrote, from a selection that starts there.
    m.set_selected_sheet(sheet)?;
    m.set_selected_cell(row, column)?;
    m.paste_csv_string(&area, &quoted)?;
    if view.sheet == sheet {
        m.set_selected_cell(view.row, view.column)?;
        let [r0, c0, r1, c1] = view.range;
        m.set_selected_range(r0, c0, r1, c1)?;
        m.set_top_left_visible_cell(view.top_row, view.left_column)?;
    }
    Ok(())
}

/// Sets a cell as a user typed it (a number, text, or a formula starting with
/// "="), then recalculates. One undo step. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_set_input(h: *mut MSheet, sheet: u32, row: i32, column: i32, text: *const c_char) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        let text = str_arg(text)?;
        let key = (sheet, row, column);
        s.step_with(
            |m| user_input(m, sheet, row, column, text),
            |runs, _| {
                let old = runs.get(&key)?;
                let mut next = runs.clone();
                // A formula's text is not what the cell shows: no runs.
                match (!text.starts_with('=')).then(|| runs::through_edit(old, text)).flatten() {
                    Some(cell) => next.insert(key, cell),
                    None => next.remove(&key),
                };
                Some(next)
            },
        )?;
        Ok(0)
    })
}

/// The text the cell editor shows: a text cell's rich text as
/// markdown (markdown.rs), a formula and any other value as typed. Null on
/// error.
#[no_mangle]
pub extern "C" fn msheet_edit_text(h: *const MSheet, sheet: u32, row: i32, column: i32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let s = sheet_ref(h)?;
        Ok(out_string(edit_text(s, sheet, row, column)?))
    })
}

fn edit_text(s: &MSheet, sheet: u32, row: i32, column: i32) -> Result<String, String> {
    let content = s.model.get_cell_content(sheet, row, column)?;
    if !is_text(s, sheet, row, column)? {
        return Ok(content);
    }
    // A text cell shows its text; one typed after a quote ("'=A1", "'5")
    // keeps the quote in front of the markdown.
    let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
    let runs = s.shown_runs(sheet, row, column, &shown).map_or(&[][..], |c| &c.runs[..]);
    let (md, _) = markdown::write(&shown, runs);
    Ok(if content.starts_with('\'') { format!("'{md}") } else { md })
}

fn is_text(s: &MSheet, sheet: u32, row: i32, column: i32) -> Result<bool, String> {
    use ironcalc_base::types::CellType;
    Ok(matches!(s.model.get_cell_type(sheet, row, column)?, CellType::Text) && s.model.get_model().get_cell_formula(sheet, row, column)?.is_none())
}

/// The editor's text as the input IronCalc takes and the runs its marks
/// make (on the text the cell then shows). A formula stays as typed; a
/// leading quote stays (the rest is text), and text that would read as a
/// formula or a quote once its marks are gone gets one.
fn edit_input(text: &str) -> (String, Vec<runs::Run>) {
    if text.starts_with('=') {
        return (text.to_string(), Vec::new());
    }
    let (quoted, body) = match text.strip_prefix('\'') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (plain, said) = markdown::parse(body);
    if quoted || plain.starts_with('=') || plain.starts_with('\'') {
        return (format!("'{plain}"), said);
    }
    (plain, said)
}

/// Sets a cell from the cell editor's text (msheet_edit_text): markdown
/// marks become the cell's runs, the runs the editor could not show carry
/// through the edit, and a value that is not text (a number, a date, a
/// formula) keeps none. One undo step. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_set_edit_text(h: *mut MSheet, sheet: u32, row: i32, column: i32, text: *const c_char) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        let text = str_arg(text)?;
        let key = (sheet, row, column);
        let (input, said) = edit_input(text);
        // What the editor left out (a colour, italic inside a word), on the
        // text it was made for.
        let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
        let left = s
            .shown_runs(sheet, row, column, &shown)
            .map(|c| CellRuns { text: c.text.clone(), runs: markdown::write(&c.text, &c.runs).1 });
        s.step_with(
            |m| user_input(m, sheet, row, column, &input),
            |runs, m| {
                use ironcalc_base::types::CellType;
                let shown = m.get_formatted_cell_value(sheet, row, column).ok()?;
                let text_cell = matches!(m.get_cell_type(sheet, row, column), Ok(CellType::Text)) && !input.starts_with('=');
                let cell = text_cell
                    .then(|| {
                        let carried = left.as_ref().and_then(|l| runs::through_edit(l, &shown)).map(|c| c.runs).unwrap_or_default();
                        markdown::overlay(&shown, &carried, &said)
                    })
                    .flatten();
                if cell.is_none() && !runs.contains_key(&key) {
                    return None;
                }
                let mut next = runs.clone();
                match cell {
                    Some(c) => next.insert(key, c),
                    None => next.remove(&key),
                };
                Some(next)
            },
        )?;
        Ok(0)
    })
}

/// The address the link at byte `at` of the cell's shown text opens
/// (runs::openable), or null for none.
#[no_mangle]
pub extern "C" fn msheet_cell_link(h: *const MSheet, sheet: u32, row: i32, column: i32, at: u32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let s = sheet_ref(h)?;
        let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
        let at = at as usize;
        let url = s
            .shown_runs(sheet, row, column, &shown)
            .and_then(|c| c.runs.iter().find(|r| r.start <= at && at < r.end))
            .and_then(|r| r.look.link.as_deref())
            .and_then(runs::openable);
        Ok(url.map_or(ptr::null_mut(), out_string))
    })
}

/// The cell's value as displayed (its number format applied), or null.
#[no_mangle]
pub extern "C" fn msheet_formatted_value(h: *const MSheet, sheet: u32, row: i32, column: i32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let s = sheet_ref(h)?;
        Ok(out_string(s.model.get_formatted_cell_value(sheet, row, column)?))
    })
}

/// What the user typed in the cell (a formula keeps its "="), or null.
#[no_mangle]
pub extern "C" fn msheet_content(h: *const MSheet, sheet: u32, row: i32, column: i32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let s = sheet_ref(h)?;
        Ok(out_string(s.model.get_cell_content(sheet, row, column)?))
    })
}

/// Undoes the last change. 1 if one was undone, 0 if there was none, -1 on error.
#[no_mangle]
pub extern "C" fn msheet_undo(h: *mut MSheet) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        if !s.model.can_undo() {
            return Ok(0);
        }
        s.model.undo()?;
        s.model.flush_send_queue();
        if let Some(step) = s.runs_undo.pop() {
            s.runs = step.before.clone();
            s.runs_redo.push(step);
        }
        Ok(1)
    })
}

/// Redoes the last undone change. 1, 0 or -1 as msheet_undo.
#[no_mangle]
pub extern "C" fn msheet_redo(h: *mut MSheet) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        if !s.model.can_redo() {
            return Ok(0);
        }
        s.model.redo()?;
        s.model.flush_send_queue();
        if let Some(step) = s.runs_redo.pop() {
            s.runs = step.after.clone();
            s.runs_undo.push(step);
        }
        Ok(1)
    })
}

/// Adds a sheet at the end. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_new_sheet(h: *mut MSheet) -> i32 {
    guard(-1, || {
        sheet_mut(h)?.step(|m| m.new_sheet())?;
        Ok(0)
    })
}

/// How many sheets the workbook has, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_sheet_count(h: *const MSheet) -> i32 {
    guard(-1, || Ok(sheet_ref(h)?.model.get_worksheets_properties().len() as i32))
}

/// The workbook as bytes (IronCalc's own format), length in `*len`, or null.
#[no_mangle]
pub extern "C" fn msheet_to_bytes(h: *const MSheet, len: *mut usize) -> *mut u8 {
    guard(ptr::null_mut(), || {
        if len.is_null() {
            return Err("no length out".to_string());
        }
        let s = sheet_ref(h)?;
        let bytes = envelope::write(s.model.to_bytes(), &s.runs)?.into_boxed_slice();
        // SAFETY: `len` is non-null and writable.
        unsafe { *len = bytes.len() };
        Ok(Box::into_raw(bytes) as *mut u8)
    })
}

/// The saved workbook: IronCalc's own bytes, as before, when no cell has
/// runs (an older build still reads it); with runs, an envelope that holds
/// IronCalc's bytes and the runs beside them.
mod envelope {
    use super::runs::{CellRuns, RunsMap};
    use serde::{Deserialize, Serialize};

    const MAGIC: &[u8; 8] = b"MSHEETRT";
    /// 1: runs of bold, italic, underline, strike and colour (#1088). 2: a
    /// run may be a code span or a link (markdown in cells). A workbook
    /// without either still writes 1, so builds before 2 keep opening it;
    /// one with either is refused there, cleanly, rather than opened with
    /// its links dropped and then saved over.
    const VERSION: u8 = 2;

    #[derive(Serialize, Deserialize)]
    struct Saved {
        sheet: u32,
        row: i32,
        column: i32,
        #[serde(flatten)]
        cell: CellRuns,
    }

    pub fn write(model: Vec<u8>, runs: &RunsMap) -> Result<Vec<u8>, String> {
        if runs.is_empty() {
            return Ok(model);
        }
        let saved: Vec<Saved> = runs.iter().map(|(&(sheet, row, column), cell)| Saved { sheet, row, column, cell: cell.clone() }).collect();
        let json = serde_json::to_vec(&saved).map_err(|e| format!("the rich text could not be saved: {e}"))?;
        let mut out = Vec::with_capacity(MAGIC.len() + 9 + model.len() + json.len());
        out.extend_from_slice(MAGIC);
        let marks = runs.values().flat_map(|c| &c.runs).any(|r| r.look.code.is_some() || r.look.link.is_some());
        out.push(if marks { VERSION } else { 1 });
        out.extend_from_slice(&(model.len() as u64).to_le_bytes());
        out.extend_from_slice(&model);
        out.extend_from_slice(&json);
        Ok(out)
    }

    /// IronCalc's bytes and the runs; bytes without the envelope are
    /// IronCalc's own, with no runs.
    pub fn read(bytes: &[u8]) -> Result<(&[u8], RunsMap), String> {
        let Some(rest) = bytes.strip_prefix(MAGIC.as_slice()) else { return Ok((bytes, RunsMap::new())) };
        let (&version, rest) = rest.split_first().ok_or("the workbook is cut short")?;
        if version > VERSION {
            return Err("the workbook was saved by a newer Magerie".to_string());
        }
        let (len, rest) = rest.split_at_checked(8).ok_or("the workbook is cut short")?;
        let len = u64::from_le_bytes(len.try_into().map_err(|_| "the workbook is cut short")?) as usize;
        let (model, json) = rest.split_at_checked(len).ok_or("the workbook is cut short")?;
        let saved: Vec<Saved> = serde_json::from_slice(json).map_err(|e| format!("the rich text could not be read: {e}"))?;
        let runs = saved
            .into_iter()
            .filter_map(|s| super::runs::normalize(&s.cell.text, s.cell.runs).map(|cell| ((s.sheet, s.row, s.column), cell)))
            .collect();
        Ok((model, runs))
    }
}

/// The largest .xlsx file an import reads (a zip; its sheets unpack larger).
const MAX_XLSX_FILE_BYTES: u64 = 50 * 1024 * 1024;

/// A workbook from an .xlsx file (Excel, Sheets and Numbers export it),
/// evaluated, or null. Its undo history starts empty. What IronCalc does not
/// model (charts, pivot tables, images, macros) is left out.
#[no_mangle]
pub extern "C" fn msheet_from_xlsx_file(path: *const c_char) -> *mut MSheet {
    guard(ptr::null_mut(), || {
        let path = str_arg(path)?;
        let size = std::fs::metadata(path).map_err(|e| format!("the file could not be read: {e}"))?.len();
        if size > MAX_XLSX_FILE_BYTES {
            return Err("the file is too large for a sheet (over 50 MB)".to_string());
        }
        let bytes = std::fs::read(path).map_err(|e| format!("the file could not be read: {e}"))?;
        let mut workbook = ironcalc::import::load_from_xlsx_bytes(&bytes, "Workbook", LOCALE, TIMEZONE)
            .map_err(|e| format!("not a workbook IronCalc reads: {e}"))?;
        // A styled cell with no value is blank, not 0 (IronCalc reads it as 0).
        xlsx_blanks::clear(&bytes, &mut workbook);
        let model = ironcalc_base::Model::from_workbook(workbook, LANGUAGE)?;
        // The cells the file styles in part (IronCalc reads them plain).
        let runs = xlsx_runs::read(&bytes, &model);
        let mut model = UserModel::from_model(model);
        model.evaluate();
        Ok(Box::into_raw(Box::new(MSheet::new(model, runs))))
    })
}

/// Writes the workbook to an .xlsx file, replacing one there. 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_to_xlsx_file(h: *const MSheet, path: *const c_char) -> i32 {
    guard(-1, || {
        let sheet = sheet_ref(h)?;
        let path = str_arg(path)?;
        // A cell holding one link goes out as the cell's hyperlink, on a
        // copy of the model so the workbook itself is not touched.
        let linked = linked_model(sheet)?;
        let model = linked.as_ref().unwrap_or_else(|| sheet.model.get_model());
        let cursor = ironcalc::export::save_xlsx_to_writer(model, std::io::Cursor::new(Vec::new()))
            .map_err(|e| format!("the workbook could not be written as .xlsx: {e}"))?;
        let bytes = xlsx_runs::write(cursor.into_inner(), sheet.model.get_model(), &sheet.runs)?;
        std::fs::write(path, bytes).map_err(|e| format!("the file could not be written: {e}"))?;
        Ok(0)
    })
}

/// A copy of the model with each cell whose runs hold one link (one
/// address) given it as the cell's hyperlink, which Excel, Sheets and
/// Numbers open; None when no cell has a link. A cell with two addresses
/// keeps its text and look only (a cell has one hyperlink).
fn linked_model(s: &MSheet) -> Result<Option<ironcalc_base::Model<'static>>, String> {
    let mut links = Vec::new();
    for (&(sheet, row, column), cell) in s.runs.iter() {
        let mut urls: Vec<&str> = cell.runs.iter().filter_map(|r| r.look.link.as_deref()).collect();
        urls.dedup();
        if let ([url], Ok(shown)) = (&urls[..], s.model.get_formatted_cell_value(sheet, row, column)) {
            if shown == cell.text {
                if let Some(target) = runs::openable(url) {
                    links.push((sheet, row, column, target));
                }
            }
        }
    }
    if links.is_empty() {
        return Ok(None);
    }
    let mut model = ironcalc_base::Model::from_bytes(&s.model.get_model().to_bytes(), LANGUAGE)?;
    for (sheet, row, column, target) in links {
        model.set_cell_link(sheet, row, column, ironcalc_base::types::Link::External { target, tooltip: None })?;
    }
    Ok(Some(model))
}

/// Frees bytes from msheet_to_bytes. Null is a no-op.
#[no_mangle]
pub extern "C" fn msheet_free_bytes(data: *mut u8, len: usize) {
    if data.is_null() {
        return;
    }
    // SAFETY: `data`/`len` are a boxed slice from msheet_to_bytes, freed once.
    drop(unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(data, len)) });
}

/// Frees a string from this library. Null is a no-op.
#[no_mangle]
pub extern "C" fn msheet_free_string(s: *mut c_char) {
    if s.is_null() {
        return;
    }
    // SAFETY: `s` came from CString::into_raw in out_string, freed once.
    drop(unsafe { CString::from_raw(s) });
}

/// Why the last call on this thread failed ("" when it did not). Valid until
/// the next call on this thread; do not free.
#[no_mangle]
pub extern "C" fn msheet_last_error() -> *const c_char {
    LAST_ERROR.with(|e| e.borrow().as_ptr())
}

/// The selected sheet's view: the selection, the scroll position and the
/// frozen panes. IronCalc keeps it (one view per workbook), so navigation,
/// scrolling to keep the selection visible, and saving it all happen here.
#[repr(C)]
pub struct MSheetView {
    pub sheet: u32,
    /// The active cell (the selection's anchor).
    pub row: i32,
    pub column: i32,
    /// The selected range: first row, first column, last row, last column.
    pub range: [i32; 4],
    /// The first row and column below and right of the frozen panes on screen.
    pub top_row: i32,
    pub left_column: i32,
    pub frozen_rows: i32,
    pub frozen_columns: i32,
}

/// Fills `out` with the selected sheet's view. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_view(h: *const MSheet, out: *mut MSheetView) -> i32 {
    guard(-1, || {
        if out.is_null() {
            return Err("no view out".to_string());
        }
        let m = &sheet_ref(h)?.model;
        let v = m.get_selected_view();
        let view = MSheetView {
            sheet: v.sheet,
            row: v.row,
            column: v.column,
            range: v.range,
            top_row: v.top_row,
            left_column: v.left_column,
            frozen_rows: m.get_frozen_rows_count(v.sheet)?,
            frozen_columns: m.get_frozen_columns_count(v.sheet)?,
        };
        // SAFETY: `out` is non-null and writable.
        unsafe { *out = view };
        Ok(0)
    })
}

/// A row's height in whole points as the grid draws it (0 when hidden), or -1.
#[no_mangle]
pub extern "C" fn msheet_row_height(h: *const MSheet, sheet: u32, row: i32) -> f64 {
    guard(-1.0, || {
        let m = sheet_ref(h)?.model.get_model();
        if m.is_row_hidden(sheet, row)? {
            return Ok(0.0);
        }
        let set = m.get_row_height(sheet, row)?;
        Ok(set.max(fit_height(sheet_ref(h)?, sheet, row)?).round())
    })
}

/// The grid's line metrics: the first line's box, the step from one line to
/// the next, and the margin above and below a cell's text (one line in the
/// default row: first + 2 * margin).
#[derive(Clone, Copy)]
struct Pitch {
    first: f64,
    stride: f64,
    margin: f64,
}

impl Pitch {
    /// The height n lines of text take, margins included.
    fn block(&self, lines: usize) -> f64 {
        self.first + (lines.max(1) - 1) as f64 * self.stride + 2.0 * self.margin
    }
}

/// How many lines a cell's text has (its line breaks; 1 for no text).
fn cell_lines(model: &ironcalc_base::Model, cell: &ironcalc_base::types::Cell) -> usize {
    use ironcalc_base::types::{Cell, FormulaValue};
    let text = match cell {
        Cell::SharedString { si, .. } => model.workbook.shared_strings.get(*si as usize).map(String::as_str),
        Cell::CellFormula { v: FormulaValue::Text(t), .. } => Some(t.as_str()),
        _ => None,
    };
    text.map_or(1, |t| t.matches('\n').count() + 1)
}

/// The height a row needs for its cells' lines (a line break in a text, as
/// Alt+Enter types), or 0 when one line will do. A row the user sized keeps
/// its height, as in Excel and Sheets. A cell merged down several rows needs
/// its lines from the rows together: the last of them grows by what the
/// ones above it lack.
fn fit_height(s: &MSheet, sheet: u32, row: i32) -> Result<f64, String> {
    let model = s.model.get_model();
    let ws = model.workbook.worksheet(sheet)?;
    if ws.rows.iter().any(|x| x.r == row && x.custom_height) {
        return Ok(0.0);
    }
    let spans_down = |r: i32, column: i32| ws.merged_cells.iter().any(|m| m.row == r && m.column == column && m.last_row() > r);
    let mut lines = 1usize;
    for (column, cell) in ws.sheet_data.cells_in_row(row) {
        let n = cell_lines(model, cell.as_ref());
        if n > lines && !spans_down(row, column) {
            lines = n;
        }
    }
    let mut need = if lines > 1 { s.pitch.block(lines) } else { 0.0 };
    // Merged cells that end on this row and start above it.
    for m in ws.merged_cells.iter().filter(|m| m.last_row() == row && m.row < row) {
        let n = ws.sheet_data.cell(m.row, m.column).map_or(1, |c| cell_lines(model, c.as_ref()));
        if n < 2 {
            continue;
        }
        let mut above = 0.0;
        for r in m.row..row {
            if !model.is_row_hidden(sheet, r)? {
                above += model.get_row_height(sheet, r)?.max(fit_height(s, sheet, r)?).round();
            }
        }
        need = need.max(s.pitch.block(n) - above);
    }
    Ok(need)
}

/// The grid's line metrics, as it draws a cell's text: the first line's box,
/// the step to each line after it, and the margin above and below the text.
/// What a row fits its lines with: first + (lines - 1) * stride + 2 * margin.
/// The workbook keeps no copy (it is the grid's font, not the file's). 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_set_line_pitch(h: *mut MSheet, first: f64, stride: f64, margin: f64) -> i32 {
    guard(-1, || {
        let ok = |v: f64| v.is_finite() && v > 0.0;
        if !(ok(first) && ok(stride) && margin.is_finite() && margin >= 0.0) {
            return Err(format!("a line pitch must be above zero (got {first}, {stride}, {margin})"));
        }
        sheet_mut(h)?.pitch = Pitch { first, stride, margin };
        Ok(0)
    })
}

/// A column's width in whole points as the grid draws it (0 when hidden), or -1.
#[no_mangle]
pub extern "C" fn msheet_column_width(h: *const MSheet, sheet: u32, column: i32) -> f64 {
    guard(-1.0, || {
        let m = sheet_ref(h)?.model.get_model();
        if m.is_column_hidden(sheet, column)? {
            return Ok(0.0);
        }
        Ok(m.get_column_width(sheet, column)?.round())
    })
}

/// The grid's size in points, less its headers: navigation scrolls by it.
#[no_mangle]
pub extern "C" fn msheet_set_window(h: *mut MSheet, width: f64, height: f64) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.model.set_window_width(width);
        s.model.set_window_height(height);
        Ok(0)
    })
}

/// Selects one cell. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_select_cell(h: *mut MSheet, row: i32, column: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        s.model.set_selected_cell(row, column)?;
        Ok(0)
    })
}

/// Extends the selection from the active cell to this one (a drag or a
/// Shift-click). 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_select_to(h: *mut MSheet, row: i32, column: i32) -> i32 {
    guard(-1, || {
        sheet_mut(h)?.model.on_area_selecting(row, column)?;
        Ok(0)
    })
}

/// Selects a range with (row, column) as the active cell. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_select_range(h: *mut MSheet, row: i32, column: i32, last_row: i32, last_column: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        s.model.set_selected_cell(row, column)?;
        s.model.set_selected_range(row, column, last_row, last_column)?;
        Ok(0)
    })
}

/// Adds a range to the selection (Cmd/Ctrl+click or drag): the selection so
/// far is kept, and this range becomes the active one, (row, column) its
/// active cell; a later msheet_select_to grows it. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_add_range(h: *mut MSheet, row: i32, column: i32, last_row: i32, last_column: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        let v = s.model.get_selected_view();
        let kept = (v.sheet, v.range);
        s.extra.retain(|&(sheet, _)| sheet == v.sheet);
        if !s.extra.contains(&kept) {
            s.extra.push(kept);
        }
        s.model.set_selected_cell(row, column)?;
        s.model.set_selected_range(row, column, last_row, last_column)?;
        Ok(0)
    })
}

/// One selected range: first row, first column, last row, last column.
#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct MSheetRange {
    pub row: i32,
    pub column: i32,
    pub last_row: i32,
    pub last_column: i32,
}

/// The selected sheet's selected ranges, in the order they were added, the
/// active one last (one range for a plain selection), as many as `cap` into
/// `out`. The count there is, or -1.
#[no_mangle]
pub extern "C" fn msheet_ranges(h: *const MSheet, out: *mut MSheetRange, cap: usize) -> i32 {
    guard(-1, || {
        let ranges = selected_ranges(sheet_ref(h)?);
        for (i, r) in ranges.iter().take(cap).enumerate() {
            // SAFETY: `out` has room for `cap` ranges.
            unsafe { *out.add(i) = MSheetRange { row: r[0], column: r[1], last_row: r[2], last_column: r[3] } };
        }
        Ok(ranges.len() as i32)
    })
}

/// The selected sheet's ranges, the active one last.
fn selected_ranges(s: &MSheet) -> Vec<[i32; 4]> {
    let v = s.model.get_selected_view();
    let mut out: Vec<[i32; 4]> = s.extra.iter().filter(|&&(sheet, r)| sheet == v.sheet && r != v.range).map(|&(_, r)| r).collect();
    out.push(v.range);
    out
}

/// Scrolls so this row and column are the first past the frozen panes.
#[no_mangle]
pub extern "C" fn msheet_scroll_to(h: *mut MSheet, top_row: i32, left_column: i32) -> i32 {
    guard(-1, || {
        sheet_mut(h)?.model.set_top_left_visible_cell(top_row, left_column)?;
        Ok(0)
    })
}

/// A navigation key, as Sheets and Excel move: "ArrowLeft", "ArrowRight",
/// "ArrowUp", "ArrowDown", "PageUp", "PageDown". `extend` grows the selection
/// (Shift); `to_edge` jumps to the edge of the data (Cmd or Ctrl). 1 if the
/// key is one of these, 0 if not, -1 on error.
#[no_mangle]
pub extern "C" fn msheet_navigate(h: *mut MSheet, key: *const c_char, extend: bool, to_edge: bool) -> i32 {
    use ironcalc_base::worksheet::NavigationDirection as D;
    guard(-1, || {
        let s = sheet_mut(h)?;
        // Shift grows the active range and keeps the others (Excel); any
        // other move leaves one.
        if !extend {
            s.extra.clear();
        }
        let m = &mut s.model;
        let key = str_arg(key)?;
        let dir = match key {
            "ArrowLeft" => Some(D::Left),
            "ArrowRight" => Some(D::Right),
            "ArrowUp" => Some(D::Up),
            "ArrowDown" => Some(D::Down),
            _ => None,
        };
        match (key, dir) {
            ("PageDown", _) => m.on_page_down()?,
            ("PageUp", _) => m.on_page_up()?,
            (_, Some(_)) if extend => m.on_expand_selected_range(key)?,
            (_, Some(d)) if to_edge => m.on_navigate_to_edge_in_direction(d)?,
            ("ArrowLeft", _) => m.on_arrow_left()?,
            ("ArrowRight", _) => m.on_arrow_right()?,
            ("ArrowUp", _) => m.on_arrow_up()?,
            ("ArrowDown", _) => m.on_arrow_down()?,
            _ => return Ok(0),
        }
        Ok(1)
    })
}

/// How a cell draws, beside its text from msheet_display.
#[repr(C)]
pub struct MSheetCellStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    /// The text wraps at the column's width.
    pub wrap: bool,
    /// 1 left, 2 centre, 3 right: "general" resolved by the value's type
    /// (numbers right, logicals and errors centre, text left).
    pub align: i32,
    /// 1 top, 2 centre, 3 bottom (justify and distributed draw as top).
    pub valign: i32,
    /// 0xRRGGBBAA, or 0 for the grid's own colour (and its own background).
    pub text_rgba: u32,
    pub fill_rgba: u32,
    /// How many runs draw over the cell's style (msheet_cell_runs).
    pub runs: i32,
}

fn rgba(c: &ironcalc_base::types::Color) -> u32 {
    match c {
        ironcalc_base::types::Color::Rgb(hex) => {
            let h = hex.trim_start_matches('#');
            match (h.len(), u32::from_str_radix(h, 16)) {
                (6, Ok(v)) => (v << 8) | 0xff,
                _ => 0,
            }
        }
        // Theme colours arrive with XLSX import (phase 2) and need the
        // workbook theme to resolve; until then they draw in the grid's colour.
        _ => 0,
    }
}

/// The cell's displayed text (its number format applied) and, in `out`, how
/// it draws. Null on error.
#[no_mangle]
pub extern "C" fn msheet_display(h: *const MSheet, sheet: u32, row: i32, column: i32, out: *mut MSheetCellStyle) -> *mut c_char {
    use ironcalc_base::types::{CellType, HorizontalAlignment as H, VerticalAlignment as V};
    guard(ptr::null_mut(), || {
        if out.is_null() {
            return Err("no style out".to_string());
        }
        let s = sheet_ref(h)?;
        let m = &s.model;
        let text = m.get_formatted_cell_value(sheet, row, column)?;
        let style = m.get_model().get_style_for_cell(sheet, row, column)?;
        let runs = s.shown_runs(sheet, row, column, &text).map_or(0, |c| c.runs.len() as i32);
        let align = match style.alignment.as_ref().map(|a| &a.horizontal) {
            Some(H::Left) | Some(H::Fill) | Some(H::Justify) | Some(H::Distributed) => 1,
            Some(H::Center) | Some(H::CenterContinuous) => 2,
            Some(H::Right) => 3,
            _ if text.is_empty() => 1,
            _ => match m.get_cell_type(sheet, row, column)? {
                CellType::Number => 3,
                CellType::LogicalValue | CellType::ErrorValue => 2,
                _ => 1,
            },
        };
        let cell = MSheetCellStyle {
            bold: style.font.b,
            italic: style.font.i,
            underline: style.font.u,
            strike: style.font.strike,
            wrap: style.alignment.as_ref().is_some_and(|a| a.wrap_text),
            align,
            valign: match style.alignment.as_ref().map(|a| &a.vertical) {
                Some(V::Center) => 2,
                Some(V::Top) | Some(V::Justify) | Some(V::Distributed) => 1,
                _ => 3,
            },
            text_rgba: rgba(&style.font.color),
            fill_rgba: rgba(&style.fill.color),
            runs,
        };
        // SAFETY: `out` is non-null and writable.
        unsafe { *out = cell };
        Ok(out_string(text))
    })
}

/// One run of a cell's text: bytes `start..end` of its displayed text
/// (UTF-8) and its look, each flag -1 (the cell's), 0 or 1; `color_rgba` 0
/// is the cell's colour.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct MSheetRun {
    pub start: u32,
    pub end: u32,
    pub bold: i8,
    pub italic: i8,
    pub underline: i8,
    pub strike: i8,
    /// 1 for a code span, 1 for a link (msheet_cell_link has its address).
    pub code: i8,
    pub link: i8,
    pub color_rgba: u32,
}

/// The cell's runs (as many as `cap` into `out`) while it shows the text
/// they were made for. The count it has (more than `cap`: call again with
/// room), 0 for none, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_cell_runs(h: *const MSheet, sheet: u32, row: i32, column: i32, out: *mut MSheetRun, cap: usize) -> i32 {
    guard(-1, || {
        let s = sheet_ref(h)?;
        let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
        let Some(cell) = s.shown_runs(sheet, row, column, &shown) else { return Ok(0) };
        let flag = |v: Option<bool>| v.map_or(-1, |b| b as i8);
        for (i, run) in cell.runs.iter().take(cap).enumerate() {
            let l = &run.look;
            let color = l.color.as_ref().map_or(0, |c| rgba(&ironcalc_base::types::Color::Rgb(c.clone())));
            // SAFETY: `out` has room for `cap` runs.
            unsafe {
                *out.add(i) = MSheetRun {
                    start: run.start as u32,
                    end: run.end as u32,
                    bold: flag(l.bold),
                    italic: flag(l.italic),
                    underline: flag(l.underline),
                    strike: flag(l.strike),
                    code: l.code.unwrap_or(false) as i8,
                    link: l.link.is_some() as i8,
                    color_rgba: color,
                };
            }
        }
        Ok(cell.runs.len() as i32)
    })
}

/// Sets the bold flag on the selected range (one undo step). 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_set_range_bold(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32, bold: bool) -> i32 {
    guard(-1, || {
        let area = ironcalc_base::expressions::types::Area {
            sheet,
            row,
            column,
            width: last_column - column + 1,
            height: last_row - row + 1,
        };
        sheet_mut(h)?.step_with(
            |m| m.update_range_style(&area, "font.b", if bold { "true" } else { "false" }),
            |runs, _| runs::any_in_area(runs, sheet, row, column, last_row, last_column).then(|| runs::clear_setting(runs, sheet, row, column, last_row, last_column, "font.b")),
        )?;
        Ok(0)
    })
}

/// Freezes the first `rows` rows and `columns` columns. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_set_frozen(h: *mut MSheet, sheet: u32, rows: i32, columns: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.step(|m| m.set_frozen_rows_count(sheet, rows))?;
        s.step(|m| m.set_frozen_columns_count(sheet, columns))?;
        Ok(0)
    })
}

/// Clears the values in a range, keeping its formatting (Delete in Sheets and
/// Excel). One undo step. 0, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_clear_range(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> i32 {
    guard(-1, || clear_area(sheet_mut(h)?, sheet, row, column, last_row, last_column))
}

/// Clears the values in an area as one undo step: 1, or 0 when nothing there
/// holds data (no step).
fn clear_area(s: &mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> Result<i32, String> {
    {
        // IronCalc visits (and records for undo) every cell of the area, so a
        // whole column is a million cells and the whole sheet billions: clamp
        // to the cells the sheet uses, and make no step when none hold data.
        let (row, column, last_row, last_column) = {
            let ws = s.model.get_model().workbook.worksheet(sheet)?;
            let d = ws.dimension();
            let (r0, c0) = (row.max(d.min_row), column.max(d.min_column));
            let (r1, c1) = (last_row.min(d.max_row), last_column.min(d.max_column));
            if r0 > r1 || c0 > c1 {
                return Ok(0);
            }
            // A cleared cell stays as an empty one holding its style.
            let any = (r0..=r1).any(|r| {
                (c0..=c1).any(|c| matches!(ws.cell(r, c).as_deref(), Some(cell) if !matches!(cell, ironcalc_base::types::Cell::EmptyCell { .. })))
            });
            if !any {
                return Ok(0);
            }
            (r0, c0, r1, c1)
        };
        let area = ironcalc_base::expressions::types::Area {
            sheet,
            row,
            column,
            width: last_column - column + 1,
            height: last_row - row + 1,
        };
        s.step_with(
            |m| m.range_clear_contents(&area),
            |runs, _| runs::any_in_area(runs, sheet, row, column, last_row, last_column).then(|| runs::drop_area(runs, sheet, row, column, last_row, last_column)),
        )?;
        Ok(1)
    }
}

fn area(sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> ironcalc_base::expressions::types::Area {
    ironcalc_base::expressions::types::Area { sheet, row, column, width: last_column - column + 1, height: last_row - row + 1 }
}

/// The cells of an area that hold something, in reading order (left to
/// right, then down), within the cells the sheet uses.
fn cells_with_content(s: &MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> Result<Vec<(i32, i32)>, String> {
    use ironcalc_base::types::Cell;
    let ws = s.model.get_model().workbook.worksheet(sheet)?;
    let d = ws.dimension();
    let mut out = Vec::new();
    for r in row.max(d.min_row)..=last_row.min(d.max_row) {
        for c in column.max(d.min_column)..=last_column.min(d.max_column) {
            if !matches!(ws.cell(r, c).as_deref(), None | Some(Cell::EmptyCell { .. }) | Some(Cell::SpillCell { .. })) {
                out.push((r, c));
            }
        }
    }
    Ok(out)
}

/// Merges an area into one cell at its top-left, as Excel's Merge Cells: the
/// first cell in reading order that holds something keeps it, and its look,
/// moved to the top-left; the other cells are cleared first. The undo steps
/// made (the clears, then the merge), to undo together; -1 on error (one
/// cell, a merged cell or an array formula in the way).
#[no_mangle]
pub extern "C" fn msheet_merge(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> i32 {
    guard(-1, || {
        if last_row < row || last_column < column || (row == last_row && column == last_column) {
            return Err("a merge needs more than one cell".to_string());
        }
        let s = sheet_mut(h)?;
        let target = area(sheet, row, column, last_row, last_column);
        if let Some(m) = s.model.get_merged_cells(sheet)?.iter().find(|m| m.intersects(row, column, target.width, target.height)) {
            return Err(format!("the cells hold a merged cell at row {}, column {}", m.row, m.column));
        }
        let mut steps = 0;
        let content = cells_with_content(s, sheet, row, column, last_row, last_column)?;
        if let Some(&(kr, kc)) = content.first().filter(|_| content.len() > 1) {
            // Everything but the kept cell: the rows above it, its row to
            // either side, the rows below.
            let parts = [
                (row, column, kr - 1, last_column),
                (kr, column, kr, kc - 1),
                (kr, kc + 1, kr, last_column),
                (kr + 1, column, last_row, last_column),
            ];
            for (r0, c0, r1, c1) in parts {
                if r0 <= r1 && c0 <= c1 {
                    steps += clear_area(s, sheet, r0, c0, r1, c1)?;
                }
            }
        }
        let source = content.first().copied();
        s.step_with(
            |m| m.merge_cells(&target),
            |runs, m| {
                // The kept cell's runs move with its text to the top-left.
                let moved = source.and_then(|(r, c)| runs.get(&(sheet, r, c)).cloned());
                let mut next = runs::drop_area(runs, sheet, row, column, last_row, last_column);
                if let Some(cell) = moved {
                    if m.get_formatted_cell_value(sheet, row, column).unwrap_or_default() == cell.text {
                        next.insert((sheet, row, column), cell);
                    }
                }
                (next != *runs).then_some(next)
            },
        )?;
        Ok(steps + 1)
    })
}

/// Unmerges every merged cell an area touches; their values stay at their
/// top-left. 1 (one undo step), 0 none there (no step), -1 on error.
#[no_mangle]
pub extern "C" fn msheet_unmerge(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        let target = area(sheet, row, column, last_row, last_column);
        if !s.model.get_merged_cells(sheet)?.iter().any(|m| m.intersects(row, column, target.width, target.height)) {
            return Ok(0);
        }
        s.step(|m| m.unmerge_cells(&target))?;
        Ok(1)
    })
}

/// A merged cell: its top-left and bottom-right cells.
#[repr(C)]
#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct MSheetMerge {
    pub row: i32,
    pub column: i32,
    pub last_row: i32,
    pub last_column: i32,
}

/// The sheet's merged cells, up to `cap` into `out`. The count it has (over
/// cap: call again with room), or -1.
#[no_mangle]
pub extern "C" fn msheet_merges(h: *const MSheet, sheet: u32, out: *mut MSheetMerge, cap: usize) -> i32 {
    guard(-1, || {
        let merged = sheet_ref(h)?.model.get_model().get_merged_cells(sheet)?;
        if !out.is_null() {
            for (i, m) in merged.iter().take(cap).enumerate() {
                // SAFETY: `out` has room for `cap` entries.
                unsafe { *out.add(i) = MSheetMerge { row: m.row, column: m.column, last_row: m.last_row(), last_column: m.last_column() } };
            }
        }
        Ok(merged.len() as i32)
    })
}

/// Makes the merged cells over a pasted area the ones the paste brought
/// (`want`: top-left row and column, height, width): any other merged cell
/// touching it is unmerged (a paste replaces what it lands on), and each one
/// missing merged. One undo step each; the count. A merge the cells cannot
/// take is skipped.
fn settle_merges(s: &mut MSheet, sheet: u32, pasted: (i32, i32, i32, i32), want: &[(i32, i32, i32, i32)]) -> Result<i32, String> {
    let (r0, c0, r1, c1) = pasted;
    let have: Vec<(i32, i32, i32, i32)> = s
        .model
        .get_merged_cells(sheet)?
        .iter()
        .filter(|m| m.intersects(r0, c0, c1 - c0 + 1, r1 - r0 + 1))
        .map(|m| (m.row, m.column, m.height, m.width))
        .collect();
    let mut steps = 0;
    for &(r, c, hgt, w) in have.iter().filter(|m| !want.contains(m)) {
        s.step(|m| m.unmerge_cells(&area(sheet, r, c, r + hgt - 1, c + w - 1)))?;
        steps += 1;
    }
    for &(r, c, hgt, w) in want.iter().filter(|m| !have.contains(m)) {
        if hgt * w > 1 && s.step(|m| m.merge_cells(&area(sheet, r, c, r + hgt - 1, c + w - 1))).is_ok() {
            steps += 1;
        }
    }
    Ok(steps)
}

/// Each tab-separated field read as markdown (markdown.rs): the TSV of the
/// plain texts, and the marked fields' (row, column, text, runs). Formulas
/// stay as written, and a field whose plain text would read as a formula
/// or a quote does too. The TSV is unchanged when no field has a mark.
fn markdown_fields(tsv: &str) -> Result<(String, Vec<(i32, i32, String, Vec<runs::Run>)>), String> {
    let mut reader = csv::ReaderBuilder::new().delimiter(b'\t').has_headers(false).flexible(true).from_reader(tsv.as_bytes());
    let mut records = Vec::new();
    let mut marked = Vec::new();
    for (r, record) in reader.records().enumerate() {
        let record = record.map_err(|e| format!("the text is not valid delimited text: {e}"))?;
        let mut fields = Vec::with_capacity(record.len());
        for (c, field) in record.iter().enumerate() {
            let (plain, said) = if field.starts_with('=') { (field.to_string(), Vec::new()) } else { markdown::parse(field) };
            if plain != field && !plain.starts_with('=') && !plain.starts_with('\'') {
                if !said.is_empty() {
                    marked.push((r as i32, c as i32, plain.clone(), said));
                }
                fields.push(plain);
            } else {
                fields.push(field.to_string());
            }
        }
        records.push(fields);
    }
    if records.iter().zip(reader_fields(tsv)?).all(|(a, b)| *a == b) {
        return Ok((tsv.to_string(), marked));
    }
    let mut writer = csv::WriterBuilder::new().delimiter(b'\t').flexible(true).from_writer(Vec::new());
    for fields in &records {
        writer.write_record(fields).map_err(|e| e.to_string())?;
    }
    let out = String::from_utf8(writer.into_inner().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok((out, marked))
}

fn reader_fields(tsv: &str) -> Result<Vec<Vec<String>>, String> {
    csv::ReaderBuilder::new()
        .delimiter(b'\t')
        .has_headers(false)
        .flexible(true)
        .from_reader(tsv.as_bytes())
        .records()
        .map(|r| r.map(|r| r.iter().map(str::to_string).collect()).map_err(|e| e.to_string()))
        .collect()
}

/// Imports delimited text (a paste, a CSV file) into a sheet with its first
/// field at (row, column), as typed values: numbers, dates and formulas are
/// read as a user typing them would be. `delimiter` is the field separator
/// (b'\t', b',', b';', b'|'); RFC 4180 quoting is honoured. One undo step.
/// The number of rows imported, or -1 on error.
#[no_mangle]
pub extern "C" fn msheet_import_delimited(
    h: *mut MSheet,
    sheet: u32,
    row: i32,
    column: i32,
    text: *const c_char,
    delimiter: u8,
    markdown: bool,
) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        let text = str_arg(text)?;
        // IronCalc's paste reads tab-separated text: hand it TSV.
        let tsv = if delimiter == b'\t' {
            text.to_string()
        } else {
            let mut reader = csv::ReaderBuilder::new()
                .delimiter(delimiter)
                .has_headers(false)
                .flexible(true)
                .from_reader(text.as_bytes());
            let mut writer = csv::WriterBuilder::new().delimiter(b'\t').flexible(true).from_writer(Vec::new());
            for record in reader.records() {
                let record = record.map_err(|e| format!("the text is not valid delimited text: {e}"))?;
                writer.write_record(&record).map_err(|e| e.to_string())?;
            }
            String::from_utf8(writer.into_inner().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?
        };
        // A paste reads its text cells' markdown (a file's text stays as
        // written): the cells take the plain text, the marks become runs.
        let (tsv, marked) = if markdown { markdown_fields(&tsv)? } else { (tsv, Vec::new()) };
        // Rows as records, not lines: a quoted cell may hold a line break.
        let records: Vec<usize> = csv::ReaderBuilder::new()
            .delimiter(b'\t')
            .has_headers(false)
            .flexible(true)
            .from_reader(tsv.as_bytes())
            .records()
            .filter_map(Result::ok)
            .map(|r| r.len())
            .collect();
        let rows = records.len() as i32;
        let width = records.iter().copied().max().unwrap_or(1) as i32;
        let area = ironcalc_base::expressions::types::Area { sheet, row, column, width: 1, height: 1 };
        // The paste lands at the selection and selects what it pasted, so it
        // starts from the target cell, as a paste at the cursor does.
        s.model.set_selected_sheet(sheet)?;
        s.model.set_selected_cell(row, column)?;
        let (last_row, last_column) = (row + rows.max(1) - 1, column + width.max(1) - 1);
        s.step_with(
            |m| m.paste_csv_string(&area, &tsv),
            |runs, m| {
                let mut next = runs::any_in_area(runs, sheet, row, column, last_row, last_column).then(|| runs::drop_area(runs, sheet, row, column, last_row, last_column));
                for (r, c, plain, said) in &marked {
                    let (r, c) = (row + r, column + c);
                    // Only where the cell is the text it was read as.
                    let text_cell = matches!(m.get_cell_type(sheet, r, c), Ok(ironcalc_base::types::CellType::Text));
                    if !text_cell || m.get_formatted_cell_value(sheet, r, c).ok().as_deref() != Some(plain.as_str()) {
                        continue;
                    }
                    if let Some(cell) = runs::normalize(plain, said.clone()) {
                        next.get_or_insert_with(|| runs.clone()).insert((sheet, r, c), cell);
                    }
                }
                next
            },
        )?;
        Ok(rows)
    })
}

/// Another app's HTML table (Excel, Google Sheets, Numbers, a browser) at
/// (row, column) of `sheet`: each cell typed as the user's input would be
/// (numbers, dates, "$4.50" with its currency format), then the look its
/// markup gives (bold, italic, underline, strikethrough, text and fill
/// colours, a number format, alignment and wrap), as one clipboard paste.
/// Then the source's column widths go on the columns still at the default
/// width, and its row heights on default rows they make taller: a column or
/// row the user sized keeps its size. `*steps` is the undo steps made (the
/// paste, then one per run of sizes), which one undo of the paste reverts
/// together. The rows pasted, or -1 (no table).
#[no_mangle]
pub extern "C" fn msheet_import_html(h: *mut MSheet, sheet: u32, row: i32, column: i32, html: *const c_char, steps: *mut i32) -> i32 {
    use ironcalc_base::types::{CellType, HorizontalAlignment};
    guard(-1, || {
        if steps.is_null() {
            return Err("no steps out".to_string());
        }
        let s = sheet_mut(h)?;
        s.extra.clear();
        let table = html_import::parse_table(str_arg(html)?);
        let cells = &table.rows;
        if cells.is_empty() {
            return Err("the HTML holds no table".to_string());
        }
        let height = cells.len() as i32;
        let width = cells.iter().map(|r| r.len()).max().unwrap_or(0) as i32;
        // A scratch workbook types each value and infers its format, as a
        // TSV paste does; the look goes on top of the style it inferred.
        let tsv = cells
            .iter()
            .map(|r| {
                r.iter()
                    .map(|c| if c.text.contains(['\t', '\n', '"']) { format!("\"{}\"", c.text.replace('"', "\"\"")) } else { c.text.clone() })
                    .collect::<Vec<_>>()
                    .join("\t")
            })
            .collect::<Vec<_>>()
            .join("\n");
        let mut scratch = UserModel::new_empty("Scratch", LOCALE, TIMEZONE, LANGUAGE)?;
        scratch.set_selected_cell(1, 1)?;
        let origin = ironcalc_base::expressions::types::Area { sheet: 0, row: 1, column: 1, width: 1, height: 1 };
        scratch.paste_csv_string(&origin, &tsv)?;
        // IronCalc's clipboard cells, keyed by where they "came from": the
        // target itself, so nothing shifts. One paste is one undo step.
        let mut data = serde_json::Map::new();
        for (r, cells_row) in cells.iter().enumerate() {
            let mut out_row = serde_json::Map::new();
            for c in 0..width as usize {
                let (sr, sc) = (r as i32 + 1, c as i32 + 1);
                let mut style = scratch.get_model().get_style_for_cell(0, sr, sc)?;
                if let Some(cell) = cells_row.get(c) {
                    let mut look = cell.look.clone();
                    // Sheets and Excel mark a number right-aligned because it
                    // shows that way: keep the alignment general, so the cell
                    // aligns by what it holds.
                    if look.horizontal == Some(HorizontalAlignment::Right) && scratch.get_cell_type(0, sr, sc)? == CellType::Number {
                        look.horizontal = Some(HorizontalAlignment::General);
                    }
                    look.apply(&mut style);
                }
                let text = scratch.get_cell_content(0, sr, sc)?;
                out_row.insert(
                    (column + c as i32).to_string(),
                    serde_json::json!({ "text": text, "is_spill": false, "style": style, "link": null }),
                );
            }
            data.insert((row + r as i32).to_string(), serde_json::Value::Object(out_row));
        }
        let data: ironcalc_base::ClipboardData =
            serde_json::from_value(serde_json::Value::Object(data)).map_err(|e| format!("the table could not be staged: {e}"))?;
        s.model.set_selected_sheet(sheet)?;
        s.model.set_selected_cell(row, column)?;
        let (last_row, last_column) = (row + height - 1, column + width - 1);
        s.step_with(
            |m| m.paste_from_clipboard(sheet, (row, column, last_row, last_column), &data, false),
            |runs, m| {
                let mut next = runs::drop_area(runs, sheet, row, column, last_row, last_column);
                for (r, cells_row) in cells.iter().enumerate() {
                    for (c, cell) in cells_row.iter().enumerate() {
                        let (tr, tc) = (row + r as i32, column + c as i32);
                        let shown = m.get_formatted_cell_value(sheet, tr, tc).unwrap_or_default();
                        if let Some(cr) = cell.runs.as_ref().filter(|cr| cr.text == shown) {
                            next.insert((sheet, tr, tc), cr.clone());
                        }
                    }
                }
                (next != *runs).then_some(next)
            },
        )?;
        // The table's merged cells (colspan, rowspan), one step each.
        let want: Vec<_> = table.merges.iter().map(|&(r, c, hgt, w)| (row + r as i32, column + c as i32, hgt as i32, w as i32)).collect();
        let mut made = 1 + settle_merges(s, sheet, (row, column, last_row, last_column), &want)?;
        // The sizes, one step per run of equal sizes on adjacent tracks.
        let ws = s.model.get_model().workbook.worksheet(sheet)?;
        let custom_column = |c: i32| ws.cols.iter().any(|col| c >= col.min && c <= col.max && (col.custom_width || col.hidden));
        let custom_row = |r: i32| ws.rows.iter().any(|x| x.r == r && (x.custom_height || x.hidden));
        let mut column_sizes: Vec<(i32, f64)> = Vec::new();
        for (j, w) in table.widths.iter().enumerate() {
            let c = column + j as i32;
            if let Some(w) = w.filter(|_| !custom_column(c)) {
                // A width the column already has is no change (our own copy's
                // <col> at the default width).
                let w = w.clamp(MIN_TRACK, MAX_COLUMN_WIDTH).round();
                if (w - s.model.get_column_width(sheet, c)?).abs() >= 0.5 {
                    column_sizes.push((c, w));
                }
            }
        }
        let mut row_sizes: Vec<(i32, f64)> = Vec::new();
        for (i, hgt) in table.heights.iter().enumerate() {
            let r = row + i as i32;
            if let Some(hgt) = hgt.filter(|_| !custom_row(r)) {
                let hgt = hgt.clamp(MIN_TRACK, MAX_ROW_HEIGHT).round();
                if hgt > s.model.get_row_height(sheet, r)? {
                    row_sizes.push((r, hgt));
                }
            }
        }
        for (is_column, sizes) in [(true, column_sizes), (false, row_sizes)] {
            let mut k = 0;
            while k < sizes.len() {
                let (start, size) = sizes[k];
                let mut end = start;
                while k + 1 < sizes.len() && sizes[k + 1] == (end + 1, size) {
                    k += 1;
                    end += 1;
                }
                if is_column {
                    s.step(|m| m.set_columns_width(sheet, start, end, size))?;
                } else {
                    s.step(|m| m.set_rows_height(sheet, start, end, size))?;
                }
                made += 1;
                k += 1;
            }
        }
        // SAFETY: `steps` is non-null and writable.
        unsafe { *steps = made };
        Ok(height)
    })
}

/// The sizes a pasted table may give a track, in points.
const MIN_TRACK: f64 = 8.0;
const MAX_COLUMN_WIDTH: f64 = 2000.0;
const MAX_ROW_HEIGHT: f64 = 1000.0;

// The sheet clipboard: the last copy or cut from any workbook, kept here so a
// paste into a sheet keeps formulas (references shift as in Excel), styles
// and links. The OS clipboard gets the copy's values as TSV and an HTML table
// (other apps read those); a paste uses this copy only while the OS clipboard
// still holds the TSV it produced, so a later copy in another app wins.
struct SheetClip {
    tsv: String,
    /// The copied cells' runs, by offset from the copy's first cell, and the
    /// workbook copied from (a cut empties its source only there).
    runs: Vec<((i32, i32), CellRuns)>,
    /// The merged cells inside the copy: offset of the top-left from the
    /// copy's first cell, height, width.
    merges: Vec<(i32, i32, i32, i32)>,
    source: usize,
    /// IronCalc's `Clipboard` as JSON (its fields are crate-private;
    /// `ClipMirror` reads them back).
    payload: Vec<u8>,
    cut: bool,
}

#[derive(serde::Deserialize)]
struct ClipMirror {
    #[allow(dead_code)]
    csv: String,
    data: ironcalc_base::ClipboardData,
    sheet: u32,
    range: (i32, i32, i32, i32),
}

thread_local! {
    static CLIP: RefCell<Option<SheetClip>> = const { RefCell::new(None) };
}

fn same_text(a: &str, b: &str) -> bool {
    a.replace("\r\n", "\n").trim() == b.replace("\r\n", "\n").trim()
}

/// A rich cell's text as HTML: each run a <span> with its look (what Excel,
/// Sheets and Numbers read back as partly styled text), the rest as is.
/// `underline` and `strike` are the cell's, which a run's decoration
/// replaces as a whole (CSS text-decoration is one setting). A code span is
/// a <code>, a link an <a href> around its span.
fn runs_html(cell: &CellRuns, underline: bool, strike: bool) -> String {
    let text = cell.text.as_str();
    let mut out = String::new();
    let mut at = 0;
    for run in &cell.runs {
        out.push_str(&html_escape(&text[at..run.start]));
        let l = &run.look;
        let mut css = Vec::new();
        if let Some(b) = l.bold {
            css.push(if b { "font-weight:bold" } else { "font-weight:normal" }.to_string());
        }
        if let Some(i) = l.italic {
            css.push(if i { "font-style:italic" } else { "font-style:normal" }.to_string());
        }
        if l.underline.is_some() || l.strike.is_some() {
            let (u, st) = (l.underline.unwrap_or(underline), l.strike.unwrap_or(strike));
            css.push(match (u, st) {
                (true, true) => "text-decoration:underline line-through",
                (true, false) => "text-decoration:underline",
                (false, true) => "text-decoration:line-through",
                (false, false) => "text-decoration:none",
            }.to_string());
        }
        if let Some(c) = &l.color {
            css.push(format!("color:{c}"));
        }
        let mut piece = html_escape(&text[run.start..run.end]);
        if l.code == Some(true) {
            piece = format!("<code>{piece}</code>");
        }
        if !css.is_empty() {
            piece = format!("<span style=\"{}\">{piece}</span>", css.join(";"));
        }
        if let Some(url) = &l.link {
            piece = format!("<a href=\"{}\">{piece}</a>", html_escape(url));
        }
        out.push_str(&piece);
        at = run.end;
    }
    out.push_str(&html_escape(&text[at..]));
    out
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\n' => out.push_str("<br>"),
            _ => out.push(ch),
        }
    }
    out
}

fn css_colour(c: &ironcalc_base::types::Color) -> Option<String> {
    match c {
        ironcalc_base::types::Color::Rgb(hex) if hex.trim_start_matches('#').len() == 6 => {
            Some(format!("#{}", hex.trim_start_matches('#')))
        }
        _ => None,
    }
}

// The copied range as an HTML table: the values as shown, with bold, italic,
// underline, strikethrough, text and fill colours, alignment and wrap (what
// Excel, Sheets and Numbers read), the number format as Excel reads it
// (mso-number-format), the column widths and the heights of sized rows.
/// The merged cells whose top-left is in a range: top-left row and column,
/// height, width. Whole, though IronCalc's copy ends a range at the last
/// cell holding something, which can cut a merged cell's empty end off.
fn merges_from(s: &MSheet, sheet: u32, range: (i32, i32, i32, i32)) -> Result<Vec<(i32, i32, i32, i32)>, String> {
    let (r0, c0, r1, c1) = range;
    Ok(s.model
        .get_merged_cells(sheet)?
        .iter()
        .filter(|m| (r0..=r1).contains(&m.row) && (c0..=c1).contains(&m.column))
        .map(|m| (m.row, m.column, m.height, m.width))
        .collect())
}

fn html_table(s: &MSheet, sheet: u32, range: (i32, i32, i32, i32)) -> Result<String, String> {
    let (r0, c0, r1, c1) = range;
    // A merged cell is one <td> spanning its columns and rows (Excel and
    // Sheets merge it back); the cells it covers write none. Spans end with
    // the table.
    let merges: Vec<_> = merges_from(s, sheet, range)?.into_iter().map(|(r, c, hgt, w)| (r, c, hgt.min(r1 - r + 1), w.min(c1 - c + 1))).collect();
    html_grid(s, sheet, &(r0..=r1).collect::<Vec<_>>(), &(c0..=c1).collect::<Vec<_>>(), &merges)
}

/// The cells of `rows` x `columns` as an HTML table, in that order (a joined
/// copy of ranges skips the rows or columns between them), with the merged
/// cells `merges` (row, column, height, width) as spans.
fn html_grid(s: &MSheet, sheet: u32, rows: &[i32], columns: &[i32], merges: &[(i32, i32, i32, i32)]) -> Result<String, String> {
    use ironcalc_base::types::{HorizontalAlignment as H, VerticalAlignment as V};
    let m = &s.model;
    let mut out = String::from("<meta charset=\"utf-8\"><table>");
    // The column widths (Excel and Sheets read <col width>), and a row's
    // height where the user sized it.
    let ws = m.get_model().workbook.worksheet(sheet)?;
    let covered = |row: i32, column: i32| merges.iter().any(|&(r, c, hgt, w)| (r..r + hgt).contains(&row) && (c..c + w).contains(&column) && (row, column) != (r, c));
    for &column in columns {
        let w = m.get_model().get_column_width(sheet, column)?.round();
        out.push_str(&format!("<col width=\"{w}\" style=\"width:{w}px\">"));
    }
    for &row in rows {
        if ws.rows.iter().any(|x| x.r == row && x.custom_height && !x.hidden) {
            let h = m.get_model().get_row_height(sheet, row)?.round();
            out.push_str(&format!("<tr height=\"{h}\" style=\"height:{h}px\">"));
        } else {
            out.push_str("<tr>");
        }
        for &column in columns {
            if covered(row, column) {
                continue;
            }
            let span = match merges.iter().find(|&&(r, c, _, _)| (r, c) == (row, column)) {
                Some(&(_, _, hgt, w)) => format!("{}{}", if w > 1 { format!(" colspan=\"{w}\"") } else { String::new() }, if hgt > 1 { format!(" rowspan=\"{hgt}\"") } else { String::new() }),
                None => String::new(),
            };
            let text = m.get_formatted_cell_value(sheet, row, column)?;
            let style = m.get_model().get_style_for_cell(sheet, row, column)?;
            let mut css = Vec::new();
            if style.font.b {
                css.push("font-weight:bold".to_string());
            }
            if style.font.i {
                css.push("font-style:italic".to_string());
            }
            match (style.font.u, style.font.strike) {
                (true, true) => css.push("text-decoration:underline line-through".to_string()),
                (true, false) => css.push("text-decoration:underline".to_string()),
                (false, true) => css.push("text-decoration:line-through".to_string()),
                (false, false) => {}
            }
            if let Some(c) = css_colour(&style.font.color) {
                css.push(format!("color:{c}"));
            }
            if let Some(c) = css_colour(&style.fill.color) {
                css.push(format!("background-color:{c}"));
            }
            // Excel reads a cell's number format from mso-number-format
            // (Sheets and Numbers read the value as shown).
            if style.num_fmt != "general" {
                css.push(format!("mso-number-format:'{}'", style.num_fmt.replace('\\', "\\\\").replace('\'', "\\0027").replace('"', "\\0022")));
            }
            if let Some(a) = &style.alignment {
                let horizontal = match a.horizontal {
                    H::Left | H::Fill => Some("left"),
                    H::Center | H::CenterContinuous => Some("center"),
                    H::Right => Some("right"),
                    H::Justify | H::Distributed => Some("justify"),
                    H::General => None,
                };
                if let Some(h) = horizontal {
                    css.push(format!("text-align:{h}"));
                }
                match a.vertical {
                    V::Top | V::Justify | V::Distributed => css.push("vertical-align:top".to_string()),
                    V::Center => css.push("vertical-align:middle".to_string()),
                    V::Bottom => {}
                }
                if a.wrap_text {
                    css.push("white-space:normal".to_string());
                    css.push("word-wrap:break-word".to_string());
                }
            }
            if css.is_empty() {
                out.push_str(&format!("<td{span}>"));
            } else {
                out.push_str(&format!("<td{span} style=\"{}\">", css.join(";")));
            }
            match s.shown_runs(sheet, row, column, &text) {
                Some(cell) => out.push_str(&runs_html(cell, style.font.u, style.font.strike)),
                None => out.push_str(&html_escape(&text)),
            }
            out.push_str("</td>");
        }
        out.push_str("</tr>");
    }
    out.push_str("</table>");
    Ok(out)
}

/// The copy's text with each rich text cell as its markdown (what the cell
/// editor shows), so a paste into a text editor or a chat keeps the marks;
/// None when no cell in the range has rich text (IronCalc's own text then).
/// The rest is as IronCalc writes it: the values as shown, tab separated.
fn markdown_tsv(s: &MSheet, sheet: u32, range: (i32, i32, i32, i32)) -> Result<Option<String>, String> {
    let (r0, c0, r1, c1) = range;
    let rich = |row: i32, column: i32| -> Result<Option<String>, String> {
        let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
        Ok(match s.shown_runs(sheet, row, column, &shown) {
            Some(cell) if is_text(s, sheet, row, column)? => Some(markdown::write(&cell.text, &cell.runs).0),
            _ => None,
        })
    };
    let any = s
        .runs
        .range((sheet, r0, i32::MIN)..=(sheet, r1, i32::MAX))
        .filter(|(&(_, _, c), _)| (c0..=c1).contains(&c))
        .any(|(&(_, r, c), _)| matches!(rich(r, c), Ok(Some(_))));
    if !any {
        return Ok(None);
    }
    text_grid(s, sheet, &(r0..=r1).collect::<Vec<_>>(), &(c0..=c1).collect::<Vec<_>>()).map(Some)
}

/// The cells of `rows` x `columns` as tab-separated text, in that order:
/// each as shown, a rich text cell as its markdown.
fn text_grid(s: &MSheet, sheet: u32, rows: &[i32], columns: &[i32]) -> Result<String, String> {
    let mut writer = csv::WriterBuilder::new().delimiter(b'\t').from_writer(Vec::new());
    for &row in rows {
        let mut fields = Vec::new();
        for &column in columns {
            let shown = s.model.get_formatted_cell_value(sheet, row, column)?;
            fields.push(match s.shown_runs(sheet, row, column, &shown) {
                Some(cell) if is_text(s, sheet, row, column)? => markdown::write(&cell.text, &cell.runs).0,
                _ => shown,
            });
        }
        writer.write_record(&fields).map_err(|e| e.to_string())?;
    }
    let out = String::from_utf8(writer.into_inner().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(out.trim().to_string())
}

/// A selection of ranges that all span the same rows (or the same columns)
/// as one table, as Excel copies it: those rows, and the columns of every
/// range in order, the ones between left out. None for one range, or for
/// ranges that share neither. Whole rows and columns end with the data.
fn joined_cells(s: &MSheet) -> Result<Option<(Vec<i32>, Vec<i32>)>, String> {
    let ranges = selected_ranges(s);
    if ranges.len() < 2 {
        return Ok(None);
    }
    let sheet = s.model.get_selected_view().sheet;
    let d = s.model.get_model().workbook.worksheet(sheet)?.dimension();
    let rows_of = |r: &[i32; 4]| (r[0]..=r[2].min(d.max_row).max(r[0])).collect::<Vec<_>>();
    let columns_of = |r: &[i32; 4]| (r[1]..=r[3].min(d.max_column).max(r[1])).collect::<Vec<_>>();
    let union = |parts: Vec<Vec<i32>>| {
        let mut all: Vec<i32> = parts.into_iter().flatten().collect();
        all.sort_unstable();
        all.dedup();
        all
    };
    let first = ranges[0];
    if ranges.iter().all(|r| (r[0], r[2]) == (first[0], first[2])) {
        return Ok(Some((rows_of(&first), union(ranges.iter().map(columns_of).collect()))));
    }
    if ranges.iter().all(|r| (r[1], r[3]) == (first[1], first[3])) {
        return Ok(Some((union(ranges.iter().map(rows_of).collect()), columns_of(&first))));
    }
    Ok(None)
}

/// Copies (or cuts) the selection: keeps it as the sheet clipboard and hands
/// back its values as TSV (the return) and as an HTML table (`out_html`), for
/// the OS clipboard. A cut empties its source only when it is pasted, as in
/// Excel. Null on error.
#[no_mangle]
pub extern "C" fn msheet_copy(h: *const MSheet, cut: bool, out_html: *mut *mut c_char) -> *mut c_char {
    guard(ptr::null_mut(), || {
        if out_html.is_null() {
            return Err("no html out".to_string());
        }
        let s = sheet_ref(h)?;
        // Ranges that share their rows or columns copy joined (values and
        // looks, as the OS flavours): no sheet clipboard, so a paste reads
        // the HTML. Ranges that share neither copy the active one (the
        // caller says so). A cut always takes the active range.
        if !cut {
            if let Some((rows, columns)) = joined_cells(s)? {
                let sheet = s.model.get_selected_view().sheet;
                let html = html_grid(s, sheet, &rows, &columns, &[])?;
                let tsv = text_grid(s, sheet, &rows, &columns)?;
                CLIP.with(|c| *c.borrow_mut() = None);
                // SAFETY: `out_html` is non-null and writable.
                unsafe { *out_html = out_string(html) };
                return Ok(out_string(tsv));
            }
        }
        let m = &s.model;
        let clip = m.copy_to_clipboard()?;
        let payload = serde_json::to_vec(&clip).map_err(|e| format!("the copy could not be kept: {e}"))?;
        let mirror: ClipMirror = serde_json::from_slice(&payload).map_err(|e| format!("the copy could not be read back: {e}"))?;
        let html = html_table(s, mirror.sheet, mirror.range)?;
        let tsv = markdown_tsv(s, mirror.sheet, mirror.range)?.unwrap_or_else(|| mirror.csv.clone());
        let (r0, c0, r1, c1) = mirror.range;
        let runs = s
            .runs
            .range((mirror.sheet, r0, i32::MIN)..=(mirror.sheet, r1, i32::MAX))
            .filter(|(&(_, _, c), _)| (c0..=c1).contains(&c))
            .map(|(&(_, r, c), cell)| ((r - r0, c - c0), cell.clone()))
            .collect();
        let merges = merges_from(s, mirror.sheet, mirror.range)?.into_iter().map(|(r, c, hgt, w)| (r - r0, c - c0, hgt, w)).collect();
        CLIP.with(|c| *c.borrow_mut() = Some(SheetClip { tsv: tsv.clone(), runs, merges, source: h as usize, payload, cut }));
        // SAFETY: `out_html` is non-null and writable.
        unsafe { *out_html = out_string(html) };
        Ok(out_string(tsv))
    })
}

/// Pastes the sheet clipboard at the selection when the OS clipboard still
/// holds the text it produced (`clipboard_text`): formulas, styles and links
/// come along, and a cut empties its source (within the same workbook). One
/// undo step, and one more per merged cell it settles (IronCalc recreates a
/// copy's merges from the workbook it pastes into, so a copy from another
/// workbook has its own put back). The undo steps made (1 or more), 0 the OS
/// clipboard holds something else (paste its flavours instead), -1 an error.
#[no_mangle]
pub extern "C" fn msheet_paste_copy(h: *mut MSheet, clipboard_text: *const c_char) -> i32 {
    guard(-1, || {
        let text = str_arg(clipboard_text)?;
        let held = CLIP.with(|c| {
            c.borrow()
                .as_ref()
                .filter(|clip| same_text(&clip.tsv, text))
                .map(|clip| (clip.payload.clone(), clip.cut, clip.runs.clone(), clip.merges.clone(), clip.source))
        });
        let Some((payload, cut, clip_runs, clip_merges, source)) = held else {
            return Ok(0);
        };
        let mirror: ClipMirror = serde_json::from_slice(&payload).map_err(|e| format!("the copy could not be read back: {e}"))?;
        let s = sheet_mut(h)?;
        s.extra.clear();
        // IronCalc pastes at the selected cell, the copy's size.
        let view = s.model.get_selected_view();
        let (r0, c0, r1, c1) = mirror.range;
        let (to_sheet, to_row, to_column) = (view.sheet, view.row, view.column);
        let same_book = source == h as usize;
        s.step_with(
            |m| m.paste_from_clipboard(mirror.sheet, mirror.range, &mirror.data, cut),
            |runs, m| {
                let mut next = runs.clone();
                if cut && same_book {
                    next = runs::drop_area(&next, mirror.sheet, r0, c0, r1, c1);
                }
                next = runs::drop_area(&next, to_sheet, to_row, to_column, to_row + r1 - r0, to_column + c1 - c0);
                for ((dr, dc), cell) in clip_runs {
                    let (r, c) = (to_row + dr, to_column + dc);
                    if m.get_formatted_cell_value(to_sheet, r, c).unwrap_or_default() == cell.text {
                        next.insert((to_sheet, r, c), cell);
                    }
                }
                (next != *runs).then_some(next)
            },
        )?;
        let want: Vec<_> = clip_merges.iter().map(|&(dr, dc, hgt, w)| (to_row + dr, to_column + dc, hgt, w)).collect();
        let settled = settle_merges(s, to_sheet, (to_row, to_column, to_row + r1 - r0, to_column + c1 - c0), &want)?;
        // A cut pastes once; a copy pastes again and again.
        if cut {
            CLIP.with(|c| *c.borrow_mut() = None);
        }
        Ok(1 + settled)
    })
}

/// Sets the width of columns `start..=end` (is_column) or the height of rows
/// `start..=end`, in points. One undo step. 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_resize(h: *mut MSheet, sheet: u32, is_column: bool, start: i32, end: i32, size: f64) -> i32 {
    guard(-1, || {
        if !(size.is_finite() && size > 0.0) {
            return Err(format!("a size must be above zero (got {size})"));
        }
        let s = sheet_mut(h)?;
        if is_column {
            s.step(|m| m.set_columns_width(sheet, start, end, size))?;
        } else {
            s.step(|m| m.set_rows_height(sheet, start, end, size))?;
        }
        Ok(0)
    })
}

/// The most rows or columns one insert adds (a whole-sheet selection must not
/// insert a million).
const MAX_INSERT: i32 = 1000;

/// Inserts `count` empty columns (is_column) or rows before `at`, at most
/// MAX_INSERT. One undo step. The count inserted, or -1.
#[no_mangle]
pub extern "C" fn msheet_insert(h: *mut MSheet, sheet: u32, is_column: bool, at: i32, count: i32) -> i32 {
    guard(-1, || {
        let count = count.clamp(1, MAX_INSERT);
        let shifted = |runs: &RunsMap, _: &UserModel<'static>| Some(runs::shift(runs, sheet, is_column, at, count));
        let s = sheet_mut(h)?;
        s.extra.clear();
        if is_column {
            s.step_with(|m| m.insert_columns(sheet, at, count), shifted)?;
        } else {
            s.step_with(|m| m.insert_rows(sheet, at, count), shifted)?;
        }
        Ok(count)
    })
}

/// Deletes `count` columns (is_column) or rows from `at`; those past the
/// sheet's data are already empty, so the count is clamped to it. One undo
/// step. The count deleted (0: nothing there, no step), or -1.
#[no_mangle]
pub extern "C" fn msheet_delete(h: *mut MSheet, sheet: u32, is_column: bool, at: i32, count: i32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        let d = s.model.get_model().workbook.worksheet(sheet)?.dimension();
        let last = if is_column { d.max_column } else { d.max_row };
        let count = count.min(last - at + 1);
        if count < 1 {
            return Ok(0);
        }
        let shifted = |runs: &RunsMap, _: &UserModel<'static>| Some(runs::shift(runs, sheet, is_column, at, -count));
        if is_column {
            s.step_with(|m| m.delete_columns(sheet, at, count), shifted)?;
        } else {
            s.step_with(|m| m.delete_rows(sheet, at, count), shifted)?;
        }
        Ok(count)
    })
}

/// The sheets' names in order, separated by U+001F (a name cannot hold it).
/// Null on error.
#[no_mangle]
pub extern "C" fn msheet_sheet_names(h: *const MSheet) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let names: Vec<String> = sheet_ref(h)?.model.get_worksheets_properties().into_iter().map(|p| p.name).collect();
        Ok(out_string(names.join("\u{1f}")))
    })
}

/// Shows sheet `sheet` (the grid draws the selected one). Not an undo step.
/// 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_select_sheet(h: *mut MSheet, sheet: u32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        s.extra.clear();
        s.model.set_selected_sheet(sheet)?;
        Ok(0)
    })
}

/// Renames a sheet (formulas that name it follow). One undo step. 0, or -1
/// (an empty, duplicate or invalid name: the error says which).
#[no_mangle]
pub extern "C" fn msheet_rename_sheet(h: *mut MSheet, sheet: u32, name: *const c_char) -> i32 {
    guard(-1, || {
        let name = str_arg(name)?;
        sheet_mut(h)?.step(|m| m.rename_sheet(sheet, name))?;
        Ok(0)
    })
}

/// Deletes a sheet; the last one cannot go. One undo step. 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_delete_sheet(h: *mut MSheet, sheet: u32) -> i32 {
    guard(-1, || {
        let s = sheet_mut(h)?;
        if s.model.get_worksheets_properties().len() <= 1 {
            return Err("a workbook keeps at least one sheet".to_string());
        }
        s.step_with(|m| m.delete_sheet(sheet), |runs, _| Some(runs::drop_sheet(runs, sheet)))?;
        Ok(0)
    })
}

/// Fills from the range (row..=last_row, column..=last_column) down to row
/// `to` (down) or right to column `to`, continuing a series where the range
/// holds one (1, 2 -> 3, 4) and copying otherwise, formulas shifted. One undo
/// step. 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_fill(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32, down: bool, to: i32) -> i32 {
    guard(-1, || {
        let area = ironcalc_base::expressions::types::Area {
            sheet,
            row,
            column,
            width: last_column - column + 1,
            height: last_row - row + 1,
        };
        let s = sheet_mut(h)?;
        s.extra.clear();
        let (height, width) = (last_row - row + 1, last_column - column + 1);
        // The cells filled: past the range's end toward `to`, or before its
        // start when `to` is above or left of it.
        let (lo, hi) = match (down, to) {
            (true, t) if t > last_row => (last_row + 1, t),
            (true, t) => (t, row - 1),
            (false, t) if t > last_column => (last_column + 1, t),
            (false, t) => (t, column - 1),
        };
        let fill = |runs: &RunsMap, m: &UserModel<'static>| {
            let (r0, c0, r1, c1) = if down { (lo, column, hi, last_column) } else { (row, lo, last_row, hi) };
            if r0 > r1 || c0 > c1 {
                return None;
            }
            let mut next = runs::drop_area(runs, sheet, r0, c0, r1, c1);
            for r in r0..=r1 {
                for c in c0..=c1 {
                    let from = if down { (row + (r - row).rem_euclid(height), c) } else { (r, column + (c - column).rem_euclid(width)) };
                    if let Some(cell) = runs.get(&(sheet, from.0, from.1)) {
                        if m.get_formatted_cell_value(sheet, r, c).unwrap_or_default() == cell.text {
                            next.insert((sheet, r, c), cell.clone());
                        }
                    }
                }
            }
            (next != *runs).then_some(next)
        };
        if down {
            s.step_with(|m| m.auto_fill_rows(&area, to), fill)?;
        } else {
            s.step_with(|m| m.auto_fill_columns(&area, to), fill)?;
        }
        Ok(0)
    })
}

/// Sets one style property on a range, as IronCalc names it: "font.b",
/// "font.i", "font.u", "font.color", "fill.color", "num_fmt",
/// "alignment.horizontal", ... with its value as text ("true", "#ff0000",
/// "0.00%"). Whole rows and columns style the row or column. One undo step.
/// 0, or -1.
#[no_mangle]
pub extern "C" fn msheet_set_range_style(h: *mut MSheet, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32, path: *const c_char, value: *const c_char) -> i32 {
    guard(-1, || {
        let (path, value) = (str_arg(path)?, str_arg(value)?);
        let area = ironcalc_base::expressions::types::Area {
            sheet,
            row,
            column,
            width: last_column - column + 1,
            height: last_row - row + 1,
        };
        sheet_mut(h)?.step_with(
            |m| m.update_range_style(&area, path, value),
            |runs, _| runs::any_in_area(runs, sheet, row, column, last_row, last_column).then(|| runs::clear_setting(runs, sheet, row, column, last_row, last_column, path)),
        )?;
        Ok(0)
    })
}

/// The cell's number format code ("general", "0.00%", ...), or null.
#[no_mangle]
pub extern "C" fn msheet_number_format(h: *const MSheet, sheet: u32, row: i32, column: i32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let style = sheet_ref(h)?.model.get_model().get_style_for_cell(sheet, row, column)?;
        Ok(out_string(style.num_fmt))
    })
}

/// A sheet's used range as CSV (comma, RFC 4180 quoting), each cell as shown
/// (formulas give their values). Empty for an empty sheet; null on error.
#[no_mangle]
pub extern "C" fn msheet_sheet_csv(h: *const MSheet, sheet: u32) -> *mut c_char {
    guard(ptr::null_mut(), || {
        let m = &sheet_ref(h)?.model;
        let ws = m.get_model().workbook.worksheet(sheet)?;
        let d = ws.dimension();
        let empty = d.min_row == d.max_row && d.min_column == d.max_column && ws.cell(d.min_row, d.min_column).is_none();
        if empty {
            return Ok(out_string(String::new()));
        }
        let mut writer = csv::WriterBuilder::new().flexible(true).from_writer(Vec::new());
        // From A1, so the file's rows and columns are the sheet's.
        for row in 1..=d.max_row {
            let mut record = Vec::with_capacity(d.max_column as usize);
            for column in 1..=d.max_column {
                record.push(m.get_formatted_cell_value(sheet, row, column)?);
            }
            writer.write_record(&record).map_err(|e| e.to_string())?;
        }
        let bytes = writer.into_inner().map_err(|e| e.to_string())?;
        Ok(out_string(String::from_utf8(bytes).map_err(|e| e.to_string())?))
    })
}

/// Every sheet's cells from A1 as JSON, for a table wire:
/// `[{"name": "Sheet1", "rows": [[cell, ...], ...]}, ...]`. A cell is its
/// value (a number, text or a boolean), null when it is empty, or
/// `{"value": 0.12, "text": "12%"}` for a number with a number format of its
/// own. Rows and columns past the last cell with a value are left out, and so
/// is anything past `max_rows` and `max_columns`. Null on error.
#[no_mangle]
pub extern "C" fn msheet_tables(h: *const MSheet, max_rows: i32, max_columns: i32) -> *mut c_char {
    use ironcalc_base::cell::CellValue;
    use serde_json::{json, Value};
    guard(ptr::null_mut(), || {
        let user = &sheet_ref(h)?.model;
        let model = user.get_model();
        let mut sheets = Vec::new();
        for (index, properties) in user.get_worksheets_properties().into_iter().enumerate() {
            let index = index as u32;
            let d = model.workbook.worksheet(index)?.dimension();
            let mut rows: Vec<Vec<Value>> = Vec::new();
            for row in 1..=d.max_row.min(max_rows) {
                let mut cells = Vec::new();
                for column in 1..=d.max_column.min(max_columns) {
                    cells.push(match model.get_cell_value_by_index(index, row, column)? {
                        CellValue::None => Value::Null,
                        CellValue::String(s) if s.is_empty() => Value::Null,
                        CellValue::String(s) => Value::String(s),
                        CellValue::Boolean(b) => Value::Bool(b),
                        CellValue::Number(n) => {
                            let format = model.get_style_for_cell(index, row, column)?.num_fmt;
                            if format.eq_ignore_ascii_case("general") {
                                json!(n)
                            } else {
                                json!({ "value": n, "text": user.get_formatted_cell_value(index, row, column)? })
                            }
                        }
                    });
                }
                while cells.last().is_some_and(Value::is_null) {
                    cells.pop();
                }
                rows.push(cells);
            }
            while rows.last().is_some_and(Vec::is_empty) {
                rows.pop();
            }
            sheets.push(json!({ "name": properties.name, "rows": rows }));
        }
        Ok(out_string(Value::Array(sheets).to_string()))
    })
}

#[cfg(test)]
mod table_tests {
    //! What a table wire carries: real values, the shown text beside a number
    //! that has a format, and no empty edges.
    use super::*;

    fn tables(h: *const MSheet, max_rows: i32, max_columns: i32) -> serde_json::Value {
        let text = msheet_tables(h, max_rows, max_columns);
        assert!(!text.is_null());
        let json = serde_json::from_str(unsafe { CStr::from_ptr(text) }.to_str().unwrap()).unwrap();
        msheet_free_string(text);
        json
    }

    fn put(h: *mut MSheet, row: i32, column: i32, text: &str) {
        assert_eq!(msheet_set_input(h, 0, row, column, CString::new(text).unwrap().as_ptr()), 0);
    }

    #[test]
    fn values_are_typed_and_a_formatted_number_keeps_its_text() {
        let h = msheet_new();
        put(h, 1, 2, "Share");
        put(h, 2, 1, "North");
        put(h, 2, 2, "=1/4");
        put(h, 3, 1, "South");
        put(h, 3, 2, "12%");
        put(h, 4, 2, "TRUE");
        assert_eq!(
            tables(h, 100, 100),
            serde_json::json!([{ "name": "Sheet1", "rows": [
                [null, "Share"], ["North", 0.25], ["South", { "value": 0.12, "text": "12%" }], [null, true],
            ] }])
        );
        msheet_free(h);
    }

    #[test]
    fn empty_edges_and_cells_past_the_limits_are_left_out() {
        let h = msheet_new();
        assert_eq!(tables(h, 100, 100)[0]["rows"], serde_json::json!([]));
        put(h, 1, 1, "a");
        put(h, 9, 9, "far");
        assert_eq!(tables(h, 2, 2)[0]["rows"], serde_json::json!([["a"]]));
        assert_eq!(msheet_undo(h), 1);
        assert_eq!(tables(h, 100, 100)[0]["rows"], serde_json::json!([["a"]]));
        msheet_free(h);
    }
}

#[cfg(test)]
mod rich_text_tests {
    //! The runs layer through the C ABI (#1088): they land with a paste,
    //! follow edits, undo and redo in step with IronCalc, move with rows and
    //! survive a save.
    use super::*;

    fn c(s: &str) -> CString {
        CString::new(s).unwrap()
    }

    /// The cell's runs as (text, bold) pairs.
    fn runs_of(h: *const MSheet, row: i32, column: i32) -> Vec<(String, i8)> {
        let mut style = MSheetCellStyle { bold: false, italic: false, underline: false, strike: false, wrap: false, align: 0, valign: 0, text_rgba: 0, fill_rgba: 0, runs: 0 };
        let text = msheet_display(h, 0, row, column, &mut style);
        let shown = unsafe { CStr::from_ptr(text) }.to_str().unwrap().to_string();
        msheet_free_string(text);
        let mut out = vec![MSheetRun::default(); 8];
        let n = msheet_cell_runs(h, 0, row, column, out.as_mut_ptr(), out.len());
        assert_eq!(n, style.runs, "the style's count and the runs agree");
        out.iter().take(n as usize).map(|r| (shown[r.start as usize..r.end as usize].to_string(), r.bold)).collect()
    }

    fn import(h: *mut MSheet, html: &str) {
        let mut steps = 0;
        assert!(msheet_import_html(h, 0, 1, 1, c(html).as_ptr(), &mut steps) > 0);
    }

    const PARTLY_BOLD: &str = "<table><tr><td>The <b>bold</b> part</td></tr></table>";

    #[test]
    fn a_pasted_partly_bold_cell_keeps_its_run() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        assert_eq!(runs_of(h, 1, 1), vec![("bold ".to_string(), 1)]);
        msheet_free(h);
    }

    #[test]
    fn an_edit_carries_the_runs_and_undo_brings_back_the_old_ones() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        // Typed inside the bold word: it grows; the edit is one step.
        assert_eq!(msheet_set_input(h, 0, 1, 1, c("The boXXld part").as_ptr()), 0);
        assert_eq!(runs_of(h, 1, 1), vec![("boXXld ".to_string(), 1)]);
        assert_eq!(msheet_undo(h), 1);
        assert_eq!(runs_of(h, 1, 1), vec![("bold ".to_string(), 1)]);
        assert_eq!(msheet_redo(h), 1);
        assert_eq!(runs_of(h, 1, 1), vec![("boXXld ".to_string(), 1)]);
        // A formula has no runs; undo restores them.
        assert_eq!(msheet_set_input(h, 0, 1, 1, c("=1+1").as_ptr()), 0);
        assert_eq!(runs_of(h, 1, 1), vec![]);
        msheet_undo(h);
        assert_eq!(runs_of(h, 1, 1), vec![("boXXld ".to_string(), 1)]);
        // Undo past the paste: no runs.
        msheet_undo(h);
        msheet_undo(h);
        assert_eq!(runs_of(h, 1, 1), vec![]);
        msheet_free(h);
    }

    #[test]
    fn steps_that_leave_the_runs_alone_keep_undo_in_step() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        // Freezing is two IronCalc steps; a resize one; a plain cell one.
        assert_eq!(msheet_set_frozen(h, 0, 1, 1), 0);
        assert_eq!(msheet_resize(h, 0, true, 3, 3, 90.0), 0);
        assert_eq!(msheet_set_input(h, 0, 2, 1, c("plain").as_ptr()), 0);
        assert_eq!(msheet_set_input(h, 0, 1, 1, c("The bold part!").as_ptr()), 0);
        for _ in 0..5 {
            assert_eq!(msheet_undo(h), 1);
            assert_eq!(runs_of(h, 1, 1), vec![("bold ".to_string(), 1)]);
        }
        // The paste itself is the next step back.
        assert_eq!(msheet_undo(h), 1);
        assert_eq!(runs_of(h, 1, 1), vec![]);
        msheet_free(h);
    }

    #[test]
    fn runs_move_with_inserted_rows_and_back_on_undo() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        assert_eq!(msheet_insert(h, 0, false, 1, 2), 2);
        assert_eq!(runs_of(h, 1, 1), vec![]);
        assert_eq!(runs_of(h, 3, 1), vec![("bold ".to_string(), 1)]);
        msheet_undo(h);
        assert_eq!(runs_of(h, 1, 1), vec![("bold ".to_string(), 1)]);
        msheet_free(h);
    }

    #[test]
    fn a_whole_cell_bold_wins_over_the_runs() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        assert_eq!(msheet_set_range_bold(h, 0, 1, 1, 1, 1, false), 0);
        assert_eq!(runs_of(h, 1, 1), vec![]);
        msheet_undo(h);
        assert_eq!(runs_of(h, 1, 1), vec![("bold ".to_string(), 1)]);
        msheet_free(h);
    }

    #[test]
    fn the_runs_survive_a_save_and_a_runless_save_is_unchanged() {
        let h = msheet_new();
        let mut len = 0usize;
        // No runs: IronCalc's own bytes, as before.
        let plain = msheet_to_bytes(h, &mut len);
        let plain_bytes = unsafe { std::slice::from_raw_parts(plain, len) }.to_vec();
        assert!(!plain_bytes.starts_with(b"MSHEETRT"));
        msheet_free_bytes(plain, len);
        import(h, PARTLY_BOLD);
        let rich = msheet_to_bytes(h, &mut len);
        let rich_bytes = unsafe { std::slice::from_raw_parts(rich, len) }.to_vec();
        msheet_free_bytes(rich, len);
        assert!(rich_bytes.starts_with(b"MSHEETRT"));
        let back = msheet_from_bytes(rich_bytes.as_ptr(), rich_bytes.len());
        assert!(!back.is_null());
        assert_eq!(runs_of(back, 1, 1), vec![("bold ".to_string(), 1)]);
        // An older save (IronCalc's bytes) still opens.
        let old = msheet_from_bytes(plain_bytes.as_ptr(), plain_bytes.len());
        assert!(!old.is_null());
        // A newer envelope is refused, not misread.
        let mut newer = rich_bytes.clone();
        newer[8] = 99;
        assert!(msheet_from_bytes(newer.as_ptr(), newer.len()).is_null());
        for p in [h, back, old] {
            msheet_free(p);
        }
    }

    #[test]
    fn a_copy_writes_its_runs_as_html() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        msheet_select_cell(h, 1, 1);
        let mut html = ptr::null_mut();
        let tsv = msheet_copy(h, false, &mut html);
        let out = unsafe { CStr::from_ptr(html) }.to_str().unwrap().to_string();
        msheet_free_string(tsv);
        msheet_free_string(html);
        assert!(out.contains("The <span style=\"font-weight:bold\">bold </span>part"), "{out}");
        // And our own HTML pastes back with the run.
        let h2 = msheet_new();
        import(h2, &out);
        assert_eq!(runs_of(h2, 1, 1), vec![("bold ".to_string(), 1)]);
        msheet_free(h);
        msheet_free(h2);
    }

    #[test]
    fn the_runs_go_out_to_xlsx_and_come_back() {
        let h = msheet_new();
        import(h, PARTLY_BOLD);
        // A second cell with the same text, plain: that string stays plain.
        msheet_set_input(h, 0, 4, 1, c("plain text").as_ptr());
        let path = std::env::temp_dir().join(format!("magerie-rich-{}.xlsx", std::process::id()));
        let p = c(path.to_str().unwrap());
        assert_eq!(msheet_to_xlsx_file(h, p.as_ptr()), 0);
        let back = msheet_from_xlsx_file(p.as_ptr());
        let _ = std::fs::remove_file(&path);
        assert!(!back.is_null());
        assert_eq!(runs_of(back, 1, 1), vec![("bold ".to_string(), 1)]);
        assert_eq!(runs_of(back, 4, 1), vec![]);
        msheet_free(h);
        msheet_free(back);
    }

    #[test]
    fn the_send_queue_does_not_grow() {
        let h = msheet_new();
        for i in 0..50 {
            msheet_set_input(h, 0, 1, 1, c(&format!("v{i}")).as_ptr());
        }
        let s = sheet_mut(h).unwrap();
        assert_eq!(s.model.flush_send_queue(), empty_queue());
        assert_eq!(s.runs_undo.len(), 50);
        msheet_free(h);
    }
}

#[cfg(test)]
mod merge_tests {
    //! Merged cells through the C ABI: the kept value, undo in one go, the
    //! runs moving with it, and merges through HTML and the sheet clipboard.
    use super::*;

    fn c(s: &str) -> CString {
        CString::new(s).unwrap()
    }

    fn shown(h: *const MSheet, row: i32, column: i32) -> String {
        let p = msheet_formatted_value(h, 0, row, column);
        let out = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        msheet_free_string(p);
        out
    }

    fn merges(h: *const MSheet) -> Vec<MSheetMerge> {
        let mut out = vec![MSheetMerge::default(); 16];
        let n = msheet_merges(h, 0, out.as_mut_ptr(), out.len());
        out.truncate(n as usize);
        out
    }

    fn m(row: i32, column: i32, last_row: i32, last_column: i32) -> MSheetMerge {
        MSheetMerge { row, column, last_row, last_column }
    }

    fn copy_html(h: *mut MSheet, row: i32, column: i32, last_row: i32, last_column: i32) -> (String, String) {
        msheet_select_range(h, row, column, last_row, last_column);
        let mut html = ptr::null_mut();
        let tsv = msheet_copy(h, false, &mut html);
        let out = (unsafe { CStr::from_ptr(tsv) }.to_str().unwrap().to_string(), unsafe { CStr::from_ptr(html) }.to_str().unwrap().to_string());
        msheet_free_string(tsv);
        msheet_free_string(html);
        out
    }

    #[test]
    fn a_merge_keeps_the_first_value_in_reading_order_and_undoes_in_one_go() {
        let h = msheet_new();
        // B1 is the first value reading across, then down; A2 and B2 go.
        for (r, col, text) in [(1, 2, "keep"), (2, 1, "gone"), (2, 2, "=1+1")] {
            assert_eq!(msheet_set_input(h, 0, r, col, c(text).as_ptr()), 0);
        }
        let steps = msheet_merge(h, 0, 1, 1, 2, 2);
        assert!(steps >= 2, "the clears, then the merge: {steps}");
        assert_eq!(merges(h), vec![m(1, 1, 2, 2)]);
        assert_eq!((shown(h, 1, 1), shown(h, 1, 2), shown(h, 2, 1), shown(h, 2, 2)), ("keep".into(), "".into(), "".into(), "".into()));
        for _ in 0..steps {
            assert_eq!(msheet_undo(h), 1);
        }
        assert_eq!(merges(h), vec![]);
        assert_eq!((shown(h, 1, 2), shown(h, 2, 1), shown(h, 2, 2)), ("keep".into(), "gone".into(), "2".into()));
        // One cell, or a range over a merged cell, is no merge.
        assert_eq!(msheet_merge(h, 0, 3, 3, 3, 3), -1);
        assert_eq!(msheet_merge(h, 0, 1, 1, 1, 3), 1);
        assert_eq!(msheet_merge(h, 0, 1, 2, 2, 2), -1);
        // Unmerge: one step, the value stays at the top-left.
        assert_eq!(msheet_unmerge(h, 0, 1, 2, 1, 2), 1);
        assert_eq!(merges(h), vec![]);
        assert_eq!(shown(h, 1, 1), "keep");
        assert_eq!(msheet_unmerge(h, 0, 1, 1, 5, 5), 0);
        msheet_free(h);
    }

    #[test]
    fn a_partly_bold_value_takes_its_runs_to_the_top_left() {
        let h = msheet_new();
        let mut steps = 0;
        assert!(msheet_import_html(h, 0, 1, 2, c("<table><tr><td>The <b>bold</b> part</td></tr></table>").as_ptr(), &mut steps) > 0);
        assert_eq!(msheet_merge(h, 0, 1, 1, 1, 2), 1);
        let mut out = vec![MSheetRun::default(); 4];
        assert_eq!(msheet_cell_runs(h, 0, 1, 1, out.as_mut_ptr(), out.len()), 1);
        assert_eq!(msheet_cell_runs(h, 0, 1, 2, out.as_mut_ptr(), out.len()), 0);
        msheet_undo(h);
        assert_eq!(msheet_cell_runs(h, 0, 1, 2, out.as_mut_ptr(), out.len()), 1);
        msheet_free(h);
    }

    #[test]
    fn a_copy_writes_merged_cells_as_spans_and_they_paste_back() {
        let h = msheet_new();
        assert_eq!(msheet_set_input(h, 0, 1, 1, c("title").as_ptr()), 0);
        assert_eq!(msheet_set_input(h, 0, 1, 3, c("c").as_ptr()), 0);
        assert_eq!(msheet_set_input(h, 0, 2, 3, c("d").as_ptr()), 0);
        assert_eq!(msheet_merge(h, 0, 1, 1, 2, 2), 1);
        let (_, html) = copy_html(h, 1, 1, 2, 3);
        assert!(html.contains("<td colspan=\"2\" rowspan=\"2\">title</td><td>c</td></tr><tr><td>d</td>"), "{html}");
        // Excel's and Sheets' reading of that table: the same merge.
        let h2 = msheet_new();
        let mut steps = 0;
        assert_eq!(msheet_import_html(h2, 0, 3, 2, c(&html).as_ptr(), &mut steps), 2);
        assert_eq!(merges(h2), vec![m(3, 2, 4, 3)]);
        assert_eq!((shown(h2, 3, 2), shown(h2, 3, 4), shown(h2, 4, 4)), ("title".into(), "c".into(), "d".into()));
        // The paste and its merge undo together.
        for _ in 0..steps {
            msheet_undo(h2);
        }
        assert_eq!((merges(h2), shown(h2, 3, 2)), (vec![], "".into()));
        msheet_free(h);
        msheet_free(h2);
    }

    #[test]
    fn the_sheet_clipboard_carries_merges_to_another_workbook() {
        let h = msheet_new();
        assert_eq!(msheet_set_input(h, 0, 1, 1, c("a").as_ptr()), 0);
        assert_eq!(msheet_merge(h, 0, 1, 1, 1, 2), 1);
        let (tsv, _) = copy_html(h, 1, 1, 2, 2);
        // The other workbook has its own merge where the copy came from,
        // which IronCalc would take for the copy's: it must not come along.
        let h2 = msheet_new();
        assert_eq!(msheet_merge(h2, 0, 2, 1, 2, 2), 1);
        msheet_select_cell(h2, 5, 5);
        let steps = msheet_paste_copy(h2, c(&tsv).as_ptr());
        assert!(steps >= 1, "{steps}");
        assert_eq!(merges(h2), vec![m(2, 1, 2, 2), m(5, 5, 5, 6)]);
        for _ in 0..steps {
            msheet_undo(h2);
        }
        assert_eq!(merges(h2), vec![m(2, 1, 2, 2)]);
        // Within one workbook IronCalc moves it itself: one step.
        msheet_select_cell(h, 7, 1);
        assert_eq!(msheet_paste_copy(h, c(&tsv).as_ptr()), 1);
        assert_eq!(merges(h), vec![m(1, 1, 1, 2), m(7, 1, 7, 2)]);
        msheet_free(h);
        msheet_free(h2);
    }
}

#[cfg(test)]
mod markdown_cell_tests {
    //! Markdown in cells through the C ABI: the editor's text, its commit
    //! (marks to runs, what stays plain, what carries), a paste of text, the
    //! copy's text and HTML, the save envelope and the .xlsx hyperlink.
    use super::*;

    fn c(s: &str) -> CString {
        CString::new(s).unwrap()
    }

    fn take(p: *mut c_char) -> Option<String> {
        if p.is_null() {
            return None;
        }
        let out = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        msheet_free_string(p);
        Some(out)
    }

    fn shown(h: *const MSheet, row: i32, column: i32) -> String {
        take(msheet_formatted_value(h, 0, row, column)).unwrap()
    }

    fn edit_text(h: *const MSheet, row: i32, column: i32) -> String {
        take(msheet_edit_text(h, 0, row, column)).unwrap()
    }

    fn set(h: *mut MSheet, row: i32, column: i32, text: &str) {
        assert_eq!(msheet_set_edit_text(h, 0, row, column, c(text).as_ptr()), 0);
    }

    /// The cell's runs as (text, "b" / "i" / "c" / "l" / "#" flags).
    fn runs(h: *const MSheet, row: i32, column: i32) -> Vec<(String, String)> {
        let text = shown(h, row, column);
        let mut out = vec![MSheetRun::default(); 8];
        let n = msheet_cell_runs(h, 0, row, column, out.as_mut_ptr(), out.len());
        out.iter()
            .take(n.max(0) as usize)
            .map(|r| {
                let mut k = String::new();
                for (on, f) in [(r.bold == 1, 'b'), (r.italic == 1, 'i'), (r.code == 1, 'c'), (r.link == 1, 'l'), (r.color_rgba != 0, '#')] {
                    if on {
                        k.push(f);
                    }
                }
                (text[r.start as usize..r.end as usize].to_string(), k)
            })
            .collect()
    }

    fn r(t: &str, k: &str) -> (String, String) {
        (t.to_string(), k.to_string())
    }

    #[test]
    fn the_editor_shows_markdown_and_its_commit_reads_it() {
        let h = msheet_new();
        set(h, 1, 1, "The **bold** part");
        assert_eq!(shown(h, 1, 1), "The bold part");
        assert_eq!(runs(h, 1, 1), vec![r("bold", "b")]);
        assert_eq!(edit_text(h, 1, 1), "The **bold** part");
        // One undo step.
        assert_eq!(msheet_undo(h), 1);
        assert_eq!(shown(h, 1, 1), "");
        assert_eq!(runs(h, 1, 1), vec![]);
        assert_eq!(msheet_redo(h), 1);
        assert_eq!(runs(h, 1, 1), vec![r("bold", "b")]);

        // Numbers and formulas never take marks.
        set(h, 2, 1, "**5**");
        assert_eq!((shown(h, 2, 1), runs(h, 2, 1), edit_text(h, 2, 1)), ("5".into(), vec![], "5".into()));
        set(h, 3, 1, "=1+2");
        assert_eq!((shown(h, 3, 1), edit_text(h, 3, 1)), ("3".into(), "=1+2".into()));
        // What CommonMark reads as no mark stays as typed.
        set(h, 4, 1, "2*3*4");
        assert_eq!((shown(h, 4, 1), runs(h, 4, 1), edit_text(h, 4, 1)), ("2*3*4".into(), vec![], "2*3*4".into()));
        // An escaped mark is itself, and shows escaped again.
        set(h, 5, 1, "\\*\\*lit\\*\\*");
        assert_eq!((shown(h, 5, 1), edit_text(h, 5, 1)), ("**lit**".into(), "\\*\\*lit\\*\\*".into()));
        // Text that would read as a formula once its escape is gone stays text.
        set(h, 6, 1, "\\=A1");
        assert_eq!((shown(h, 6, 1), edit_text(h, 6, 1)), ("=A1".into(), "'=A1".into()));
        set(h, 6, 1, &edit_text(h, 6, 1));
        assert_eq!(shown(h, 6, 1), "=A1");
        // Links and code.
        set(h, 7, 1, "see [docs](magerie.com/docs) and `ls`");
        assert_eq!(shown(h, 7, 1), "see docs and ls");
        assert_eq!(runs(h, 7, 1), vec![r("docs", "l"), r("ls", "c")]);
        assert_eq!(take(msheet_cell_link(h, 0, 7, 1, 5)).as_deref(), Some("https://magerie.com/docs"));
        assert_eq!(take(msheet_cell_link(h, 0, 7, 1, 0)), None);
        assert_eq!(edit_text(h, 7, 1), "see [docs](magerie.com/docs) and `ls`");
        // A script link never opens.
        set(h, 8, 1, "[x](javascript:alert(1))");
        assert_eq!(take(msheet_cell_link(h, 0, 8, 1, 0)), None);
        msheet_free(h);
    }

    #[test]
    fn what_markdown_cannot_say_carries_through_an_edit() {
        let h = msheet_new();
        let mut steps = 0;
        let html = "<table><tr><td><font color=\"#FF0000\">red</font> and <b>bold</b></td></tr></table>";
        assert!(msheet_import_html(h, 0, 1, 1, c(html).as_ptr(), &mut steps) > 0);
        assert_eq!(edit_text(h, 1, 1), "red and **bold**");
        set(h, 1, 1, "red and **bold** more");
        // The paste gave each run the space after it (#1088's importer).
        assert_eq!(runs(h, 1, 1), vec![r("red ", "#"), r("bold", "b")]);
        // Unbolding in the editor drops the bold and keeps the colour.
        set(h, 1, 1, "red and bold more");
        assert_eq!(runs(h, 1, 1), vec![r("red ", "#")]);
        msheet_free(h);
    }

    #[test]
    fn a_paste_of_text_reads_markdown_and_a_file_does_not() {
        let h = msheet_new();
        let text = c("**a**\tb\n=1+1\t*c*");
        assert_eq!(msheet_import_delimited(h, 0, 1, 1, text.as_ptr(), b'\t', true), 2);
        assert_eq!((shown(h, 1, 1), runs(h, 1, 1)), ("a".into(), vec![r("a", "b")]));
        assert_eq!((shown(h, 2, 1), shown(h, 2, 2), runs(h, 2, 2)), ("2".into(), "c".into(), vec![r("c", "i")]));
        // One undo step takes the cells and their runs.
        assert_eq!(msheet_undo(h), 1);
        assert_eq!((shown(h, 1, 1), runs(h, 1, 1)), ("".into(), vec![]));
        assert_eq!(msheet_import_delimited(h, 0, 1, 1, text.as_ptr(), b'\t', false), 2);
        assert_eq!((shown(h, 1, 1), runs(h, 1, 1)), ("**a**".into(), vec![]));
        msheet_free(h);
    }

    #[test]
    fn a_copy_is_markdown_as_text_and_links_as_html() {
        let h = msheet_new();
        set(h, 1, 1, "**b** [l](https://x.com) `k`");
        set(h, 1, 2, "plain");
        msheet_select_range(h, 1, 1, 1, 2);
        let mut html = ptr::null_mut();
        let tsv = take(msheet_copy(h, false, &mut html)).unwrap();
        let html = take(html).unwrap();
        assert_eq!(tsv, "**b** [l](https://x.com) `k`\tplain");
        assert!(html.contains("<a href=\"https://x.com\">l</a>") && html.contains("<code>k</code>"), "{html}");
        // The HTML pastes back with its link and code.
        let h2 = msheet_new();
        let mut steps = 0;
        assert!(msheet_import_html(h2, 0, 1, 1, c(&html).as_ptr(), &mut steps) > 0);
        assert_eq!(runs(h2, 1, 1), vec![r("b ", "b"), r("l ", "l"), r("k", "c")]);
        // It shows in the editor as the source did, but for the spaces.
        assert_eq!(edit_text(h2, 1, 1), "**b** [l ](https://x.com)`k`");
        assert_eq!(take(msheet_cell_link(h2, 0, 1, 1, 2)).as_deref(), Some("https://x.com"));
        // And the text pastes back as the same cell.
        let h3 = msheet_new();
        assert_eq!(msheet_import_delimited(h3, 0, 1, 1, c(&tsv).as_ptr(), b'\t', true), 1);
        assert_eq!(runs(h3, 1, 1), runs(h, 1, 1));
        for p in [h, h2, h3] {
            msheet_free(p);
        }
    }

    fn save(h: *const MSheet) -> Vec<u8> {
        let mut len = 0usize;
        let p = msheet_to_bytes(h, &mut len);
        let out = unsafe { std::slice::from_raw_parts(p, len) }.to_vec();
        msheet_free_bytes(p, len);
        out
    }

    #[test]
    fn links_and_code_save_as_envelope_2_and_bold_alone_stays_1() {
        let h = msheet_new();
        set(h, 1, 1, "**bold**");
        let bytes = save(h);
        assert_eq!((&bytes[..8], bytes[8]), (&b"MSHEETRT"[..], 1));
        set(h, 2, 1, "[l](https://x.com)");
        let bytes = save(h);
        assert_eq!(bytes[8], 2);
        let back = msheet_from_bytes(bytes.as_ptr(), bytes.len());
        assert!(!back.is_null());
        assert_eq!(runs(back, 2, 1), vec![r("l", "l")]);
        assert_eq!(take(msheet_cell_link(back, 0, 2, 1, 0)).as_deref(), Some("https://x.com"));
        msheet_free(h);
        msheet_free(back);
    }

    #[test]
    fn a_cell_with_one_link_goes_to_xlsx_as_its_hyperlink() {
        let h = msheet_new();
        set(h, 1, 1, "see [docs](https://magerie.com/docs)");
        set(h, 2, 1, "[a](https://a.com) [b](https://b.com)");
        let path = std::env::temp_dir().join(format!("magerie-md-{}.xlsx", std::process::id()));
        let p = c(path.to_str().unwrap());
        assert_eq!(msheet_to_xlsx_file(h, p.as_ptr()), 0);
        let back = msheet_from_xlsx_file(p.as_ptr());
        let _ = std::fs::remove_file(&path);
        assert!(!back.is_null());
        let link = |h: *const MSheet, row: i32| sheet_ref(h).unwrap().model.get_cell_link(0, row, 1).unwrap();
        assert_eq!(link(back, 1), Some(ironcalc_base::types::Link::External { target: "https://magerie.com/docs".into(), tooltip: None }));
        assert_eq!(link(back, 2), None);
        // The workbook itself was not touched.
        assert_eq!(link(h, 1), None);
        msheet_free(h);
        msheet_free(back);
    }
}

#[cfg(test)]
mod line_break_tests {
    //! A cell's line breaks (Option/Alt+Enter, a paste): kept through the
    //! edit, and a row the user never sized grows to fit them.
    use super::*;

    fn c(s: &str) -> CString {
        CString::new(s).unwrap()
    }

    fn set(h: *mut MSheet, row: i32, column: i32, text: &str) {
        let r = msheet_set_edit_text(h, 0, row, column, c(text).as_ptr());
        assert_eq!(r, 0, "{text}: {:?}", LAST_ERROR.with(|e| e.borrow().clone()));
    }

    fn shown(h: *const MSheet, row: i32, column: i32) -> String {
        let p = msheet_formatted_value(h, 0, row, column);
        let out = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_string();
        msheet_free_string(p);
        out
    }

    #[test]
    fn a_row_grows_to_its_lines_unless_the_user_sized_it() {
        let h = msheet_new();
        assert_eq!(msheet_set_line_pitch(h, 16.0, 16.0, 4.5), 0);
        assert_eq!(msheet_row_height(h, 0, 1), 25.0);
        set(h, 1, 1, "one\ntwo\nthree");
        assert_eq!(shown(h, 1, 1), "one\ntwo\nthree");
        assert_eq!(msheet_row_height(h, 0, 1), 57.0);
        // The tallest cell in the row decides; a one-line row stays.
        set(h, 1, 2, "a\nb");
        assert_eq!(msheet_row_height(h, 0, 1), 57.0);
        assert_eq!(msheet_row_height(h, 0, 2), 25.0);
        // Markdown bullets on their own lines are lines too.
        set(h, 2, 1, "- red\n- green");
        assert_eq!(shown(h, 2, 1), "• red\n• green");
        assert_eq!(msheet_row_height(h, 0, 2), 41.0);
        // Back to one line, back to the default.
        set(h, 2, 1, "plain");
        assert_eq!(msheet_row_height(h, 0, 2), 25.0);
        // A row the user sized keeps that size.
        assert_eq!(msheet_resize(h, 0, false, 1, 1, 30.0), 0);
        assert_eq!(msheet_row_height(h, 0, 1), 30.0);
        // A cell merged down two rows spreads its lines over them.
        set(h, 4, 1, "x\ny\nz");
        assert_eq!(msheet_row_height(h, 0, 4), 57.0);
        assert!(msheet_merge(h, 0, 4, 1, 5, 1) > 0);
        assert_eq!(msheet_row_height(h, 0, 4), 25.0);
        // ...and the last row of the span grows by what it lacks (57 - 25).
        assert_eq!(msheet_row_height(h, 0, 5), 32.0);
        // The grid's own metrics: the first line's box, then a stride each.
        assert_eq!(msheet_set_line_pitch(h, 15.3, 16.0, 4.85), 0);
        assert_eq!(msheet_row_height(h, 0, 2), 25.0);
        set(h, 2, 1, "a\nb\nc");
        assert_eq!(msheet_row_height(h, 0, 2), 57.0);
        assert_eq!(msheet_set_line_pitch(h, 16.0, 16.0, 4.5), 0);
        // A merge across one row still fits its lines.
        set(h, 7, 1, "p\nq");
        assert!(msheet_merge(h, 0, 7, 1, 7, 3) > 0);
        assert_eq!(msheet_row_height(h, 0, 7), 41.0);
        msheet_free(h);
    }

    #[test]
    fn one_undo_takes_back_a_line_broken_edit_and_the_selection_stays() {
        let h = msheet_new();
        set(h, 3, 2, "before");
        msheet_select_range(h, 1, 1, 2, 2);
        set(h, 3, 2, "one\ntwo");
        let mut view = MSheetView { sheet: 0, row: 0, column: 0, range: [0; 4], top_row: 0, left_column: 0, frozen_rows: 0, frozen_columns: 0 };
        assert_eq!(msheet_view(h, &mut view), 0);
        assert_eq!((view.row, view.column, view.range), (1, 1, [1, 1, 2, 2]));
        assert_eq!(msheet_row_height(h, 0, 3), 41.0);
        assert_eq!(msheet_undo(h), 1);
        assert_eq!(shown(h, 3, 2), "before");
        assert_eq!(msheet_row_height(h, 0, 3), 25.0);
        assert_eq!(msheet_redo(h), 1);
        assert_eq!(shown(h, 3, 2), "one\ntwo");
        msheet_free(h);
    }

    #[test]
    fn a_pasted_cell_keeps_its_line_break() {
        let h = msheet_new();
        let size = msheet_import_delimited(h, 0, 1, 1, c("\"two\nlines\"\tb").as_ptr(), b'\t', false);
        assert_eq!(size, 1);
        assert_eq!(shown(h, 1, 1), "two\nlines");
        assert_eq!(shown(h, 1, 2), "b");
        assert_eq!(msheet_row_height(h, 0, 1), 41.0);
        msheet_free(h);
    }
}

#[cfg(test)]
mod multi_range_tests {
    //! A selection of more than one range (Cmd/Ctrl+click or drag): the
    //! ranges kept and cleared, and a copy of them joined as Excel does.
    use super::*;

    fn c(s: &str) -> CString {
        CString::new(s).unwrap()
    }

    fn ranges(h: *const MSheet) -> Vec<[i32; 4]> {
        let mut out = vec![MSheetRange::default(); 8];
        let n = msheet_ranges(h, out.as_mut_ptr(), out.len());
        out.iter().take(n as usize).map(|r| [r.row, r.column, r.last_row, r.last_column]).collect()
    }

    fn copy(h: *mut MSheet) -> (String, String) {
        let mut html = ptr::null_mut();
        let tsv = msheet_copy(h, false, &mut html);
        let out = (unsafe { CStr::from_ptr(tsv) }.to_str().unwrap().to_string(), unsafe { CStr::from_ptr(html) }.to_str().unwrap().to_string());
        msheet_free_string(tsv);
        msheet_free_string(html);
        out
    }

    fn grid(h: *mut MSheet) {
        for r in 1..=4 {
            for col in 1..=4 {
                msheet_set_input(h, 0, r, col, c(&format!("{}{r}", (b'A' + col as u8 - 1) as char)).as_ptr());
            }
        }
    }

    #[test]
    fn ranges_are_kept_in_order_and_a_plain_selection_leaves_one() {
        let h = msheet_new();
        msheet_select_cell(h, 1, 1);
        assert_eq!(ranges(h), vec![[1, 1, 1, 1]]);
        assert_eq!(msheet_add_range(h, 3, 2, 3, 2), 0);
        // A drag after it grows the new one.
        msheet_select_to(h, 4, 3);
        assert_eq!(ranges(h), vec![[1, 1, 1, 1], [3, 2, 4, 3]]);
        // Shift+arrow grows the active one and keeps the rest.
        assert_eq!(msheet_navigate(h, c("ArrowRight").as_ptr(), true, false), 1);
        assert_eq!(ranges(h), vec![[1, 1, 1, 1], [3, 2, 4, 4]]);
        // A plain arrow, click, sheet change or edit of the shape leaves one.
        assert_eq!(msheet_navigate(h, c("ArrowDown").as_ptr(), false, false), 1);
        assert_eq!(ranges(h).len(), 1);
        msheet_add_range(h, 6, 6, 6, 6);
        msheet_select_cell(h, 2, 2);
        assert_eq!(ranges(h), vec![[2, 2, 2, 2]]);
        msheet_add_range(h, 6, 6, 6, 6);
        assert_eq!(msheet_insert(h, 0, false, 1, 1), 1);
        assert_eq!(ranges(h).len(), 1);
        msheet_add_range(h, 8, 8, 8, 8);
        msheet_undo(h);
        assert_eq!(ranges(h).len(), 1);
        msheet_free(h);
    }

    #[test]
    fn ranges_in_the_same_rows_or_columns_copy_joined_and_others_copy_the_last() {
        let h = msheet_new();
        grid(h);
        // A1:A2 and C1:C2: the same rows, B left out.
        msheet_select_range(h, 1, 1, 2, 1);
        msheet_add_range(h, 1, 3, 2, 3);
        let (tsv, html) = copy(h);
        assert_eq!(tsv, "A1\tC1\nA2\tC2");
        assert!(html.contains("<td>A1</td><td>C1</td>") && !html.contains("B1"), "{html}");
        // In any order the copy reads left to right.
        msheet_select_range(h, 1, 3, 2, 3);
        msheet_add_range(h, 1, 1, 2, 1);
        assert_eq!(copy(h).0, "A1\tC1\nA2\tC2");
        // B1:C1 and B4:C4: the same columns.
        msheet_select_range(h, 1, 2, 1, 3);
        msheet_add_range(h, 4, 2, 4, 3);
        assert_eq!(copy(h).0, "B1\tC1\nB4\tC4");
        // Sharing neither: the last range alone.
        msheet_select_cell(h, 1, 1);
        msheet_add_range(h, 3, 3, 4, 4);
        assert_eq!(copy(h).0, "C3\tD3\nC4\tD4");
        // A joined copy pastes as its values (no sheet clipboard).
        msheet_select_range(h, 1, 1, 2, 1);
        msheet_add_range(h, 1, 3, 2, 3);
        let (tsv, _) = copy(h);
        assert_eq!(msheet_paste_copy(h, c(&tsv).as_ptr()), 0);
        msheet_free(h);
    }
}
