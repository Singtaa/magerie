//! Rich text in cells (#1088): a cell's text in runs, each with its own look
//! over the cell's ("partly bold"). IronCalc 0.9 keeps no runs (its shared
//! strings are plain), so they live here, keyed by cell, beside the model.
//!
//! - Offsets are UTF-8 byte offsets into the cell's text, on char
//!   boundaries, so the grid cuts its segments straight from the string.
//! - Each cell's runs carry the text they were made for. They draw only while
//!   the cell shows that text: a change made some other way (a formula, a
//!   number format) shows the cell plain instead of misplaced runs.
//! - A run's look overrides the cell's style where it says something
//!   (`Some`) and leaves it where it says nothing (`None`).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// What one run says about its text; `None` keeps the cell's style.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunLook {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    /// "#RRGGBB".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// A code span (markdown's `code`), drawn on a fill.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<bool>,
    /// A link's address (markdown's [text](url)). A workbook with a code
    /// span or a link saves as envelope 2, which older builds refuse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

impl RunLook {
    pub fn is_plain(&self) -> bool {
        *self == RunLook::default()
    }
}

/// `look` over the bytes `start..end` of the cell's text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Run {
    pub start: usize,
    pub end: usize,
    #[serde(flatten)]
    pub look: RunLook,
}

/// A cell's runs and the text they were made for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CellRuns {
    pub text: String,
    pub runs: Vec<Run>,
}

/// (sheet, row, column).
pub type CellKey = (u32, i32, i32);

/// Every rich cell of a workbook. Ordered, so a sheet's cells and a row's
/// cells sit together for the shifts below.
pub type RunsMap = BTreeMap<CellKey, CellRuns>;

/// Sorted, inside the text, on char boundaries, without empty or plain runs,
/// and with touching runs of the same look joined. None when nothing is left.
pub fn normalize(text: &str, runs: Vec<Run>) -> Option<CellRuns> {
    let mut runs: Vec<Run> = runs
        .into_iter()
        .map(|mut r| {
            r.end = floor_char(text, r.end.min(text.len()));
            r.start = floor_char(text, r.start.min(r.end));
            r
        })
        .filter(|r| r.start < r.end && !r.look.is_plain())
        .collect();
    runs.sort_by_key(|r| (r.start, r.end));
    let mut out: Vec<Run> = Vec::with_capacity(runs.len());
    for r in runs {
        if let Some(last) = out.last_mut() {
            // Runs never overlap: a later one starts where the last ends.
            let start = r.start.max(last.end);
            if start >= r.end {
                continue;
            }
            if last.end == start && last.look == r.look {
                last.end = r.end;
                continue;
            }
            out.push(Run { start, ..r });
        } else {
            out.push(r);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(CellRuns { text: text.to_string(), runs: out })
    }
}

/// The address a link opens, or None: a web address (one without a
/// scheme, "magerie.com/docs", is a web one) or a mail link. Other schemes
/// (a script, a file, an app's own) never open from a cell.
pub fn openable(url: &str) -> Option<String> {
    let url = url.trim();
    if url.is_empty() || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        return Some(url.to_string());
    }
    // A scheme of its own ("javascript:", "file:"): not a web address.
    let before_path = url.split(['/', '?', '#']).next().unwrap_or("");
    if before_path.contains(':') && !before_path.split(':').nth(1).is_some_and(|port| port.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    // A host with a dot: a web address without its scheme.
    let host = before_path.split(':').next().unwrap_or("");
    (host.contains('.') && !host.starts_with('.') && !host.ends_with('.')).then(|| format!("https://{url}"))
}

fn floor_char(text: &str, mut i: usize) -> usize {
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// The runs carried through an edit from `old.text` to `new` (#1088):
/// the text before and after the change keeps its runs, text typed
/// into a run takes that run's look, and text that was replaced loses its
/// runs. The change is the span between the longest common prefix and
/// suffix; new text there is typed into a run that holds the whole span (an
/// insertion inside it or at its end, a replacement inside it). None when no
/// run is left.
pub fn through_edit(old: &CellRuns, new: &str) -> Option<CellRuns> {
    let a = old.text.as_str();
    // Common prefix and suffix, in whole chars.
    let mut p = 0;
    for ((i, ca), cb) in a.char_indices().zip(new.chars()) {
        if ca != cb {
            break;
        }
        p = i + ca.len_utf8();
    }
    let room = a.len().min(new.len()) - p;
    let mut s = 0;
    for (ca, cb) in a[p..].chars().rev().zip(new[p..].chars().rev()) {
        if ca != cb || s + ca.len_utf8() > room {
            break;
        }
        s += ca.len_utf8();
    }
    let old_end = a.len() - s;
    let new_end = new.len() - s;
    let delta = new_end as isize - old_end as isize;
    let moved = |i: usize| (i as isize + delta) as usize;
    let insertion = old_end == p;
    let runs = old
        .runs
        .iter()
        .filter_map(|r| {
            // Typed at the very start of a run that follows other text: the
            // text takes the look of what precedes it, not this run's.
            let start = if r.start < p || (r.start == p && (p == 0 || !insertion)) {
                r.start
            } else if r.start >= old_end {
                moved(r.start)
            } else {
                new_end
            };
            // Typed at a run's end: the run grows over it, as typing on in
            // an editor carries the look on.
            let end = if r.end < p || (r.end == p && !insertion) {
                r.end
            } else if r.end >= old_end && !(r.end == p && insertion && r.start == p && p > 0) {
                moved(r.end)
            } else {
                p
            };
            (start < end).then(|| Run { start, end, look: r.look.clone() })
        })
        .collect();
    normalize(new, runs)
}

/// The runs after `count` rows (or columns) are inserted at `at` of `sheet`
/// (a negative `count` deletes them; cells deleted lose their runs).
pub fn shift(map: &RunsMap, sheet: u32, is_column: bool, at: i32, count: i32) -> RunsMap {
    map.iter()
        .filter_map(|(&(s, row, column), cell)| {
            if s != sheet {
                return Some(((s, row, column), cell.clone()));
            }
            let index = if is_column { column } else { row };
            let index = if index < at {
                index
            } else if count < 0 && index < at - count {
                return None;
            } else {
                index + count
            };
            let key = if is_column { (s, row, index) } else { (s, index, column) };
            Some((key, cell.clone()))
        })
        .collect()
}

/// The runs after sheet `sheet` is deleted: its cells go, later sheets move
/// down one.
pub fn drop_sheet(map: &RunsMap, sheet: u32) -> RunsMap {
    map.iter()
        .filter(|(&(s, _, _), _)| s != sheet)
        .map(|(&(s, r, c), cell)| ((if s > sheet { s - 1 } else { s }, r, c), cell.clone()))
        .collect()
}

/// The runs without the cells of an area (inclusive bounds).
pub fn drop_area(map: &RunsMap, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> RunsMap {
    map.iter()
        .filter(|(&(s, r, c), _)| !(s == sheet && (row..=last_row).contains(&r) && (column..=last_column).contains(&c)))
        .map(|(k, v)| (*k, v.clone()))
        .collect()
}

/// Whether any cell of the area has runs.
pub fn any_in_area(map: &RunsMap, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32) -> bool {
    map.range((sheet, row, i32::MIN)..=(sheet, last_row, i32::MAX))
        .any(|(&(_, _, c), _)| (column..=last_column).contains(&c))
}

/// The runs with one look setting cleared across an area: a whole-cell
/// style set over it (Cmd+B on the cells) wins over what the runs said.
pub fn clear_setting(map: &RunsMap, sheet: u32, row: i32, column: i32, last_row: i32, last_column: i32, setting: &str) -> RunsMap {
    map.iter()
        .filter_map(|(&(s, r, c), cell)| {
            if !(s == sheet && (row..=last_row).contains(&r) && (column..=last_column).contains(&c)) {
                return Some(((s, r, c), cell.clone()));
            }
            let runs = cell
                .runs
                .iter()
                .cloned()
                .map(|mut run| {
                    match setting {
                        "font.b" => run.look.bold = None,
                        "font.i" => run.look.italic = None,
                        "font.u" => run.look.underline = None,
                        "font.strike" => run.look.strike = None,
                        "font.color" => run.look.color = None,
                        _ => {}
                    }
                    run
                })
                .collect();
            normalize(&cell.text, runs).map(|cr| ((s, r, c), cr))
        })
        .collect()
}

/// Runs from pieces of text in order, each its count of visible
/// (non-whitespace) characters and its look, laid over `text` (the pieces
/// joined, whitespace tidied): the HTML import's account of a cell. A space
/// takes the look of the character before it, but is underlined or struck
/// only between two characters that are (a line under a space shows, and a
/// space at a run's edge belongs to neither side). `cell` is the look the
/// whole cell takes; runs keep only what differs from it.
pub fn from_pieces(text: &str, pieces: &[(usize, RunLook)], cell: &RunLook) -> Option<CellRuns> {
    let mut runs: Vec<Run> = Vec::new();
    let mut piece = 0;
    let mut used = 0; // visible characters of `piece` placed
    let mut look_at = |advance: bool| -> Option<RunLook> {
        while piece < pieces.len() && used >= pieces[piece].0 {
            piece += 1;
            used = 0;
        }
        let look = pieces.get(piece).map(|(_, l)| l.clone());
        if advance {
            used += 1;
        }
        look
    };
    let mut chars: Vec<(usize, char, Option<RunLook>)> = Vec::new();
    for (i, ch) in text.char_indices() {
        let look = if ch.is_whitespace() { None } else { look_at(true).map(|l| differs(&l, cell)) };
        chars.push((i, ch, look));
    }
    let mut before: Option<RunLook> = None;
    for k in 0..chars.len() {
        if !chars[k].1.is_whitespace() {
            before = chars[k].2.clone();
            continue;
        }
        let after = chars[k + 1..].iter().find(|c| !c.1.is_whitespace()).and_then(|c| c.2.clone()).unwrap_or_default();
        chars[k].2 = before.clone().map(|mut look| {
            if look.underline != after.underline {
                look.underline = None;
            }
            if look.strike != after.strike {
                look.strike = None;
            }
            look
        });
    }
    for (i, ch, look) in chars {
        let Some(look) = look else { continue };
        let end = i + ch.len_utf8();
        match runs.last_mut() {
            Some(last) if last.end == i && last.look == look => last.end = end,
            _ => runs.push(Run { start: i, end, look }),
        }
    }
    normalize(text, runs)
}

/// The settings of `look` the cell does not already have.
pub(crate) fn differs(look: &RunLook, cell: &RunLook) -> RunLook {
    macro_rules! keep {
        ($($f:ident),*) => { RunLook { $($f: if look.$f.is_some() && look.$f != cell.$f { look.$f.clone() } else { None },)* } };
    }
    keep!(bold, italic, underline, strike, color, code, link)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bold() -> RunLook {
        RunLook { bold: Some(true), ..RunLook::default() }
    }

    fn cell(text: &str, runs: &[(usize, usize)]) -> CellRuns {
        CellRuns { text: text.to_string(), runs: runs.iter().map(|&(start, end)| Run { start, end, look: bold() }).collect() }
    }

    fn spans(c: Option<CellRuns>) -> Vec<(usize, usize)> {
        c.map(|c| c.runs.iter().map(|r| (r.start, r.end)).collect()).unwrap_or_default()
    }

    #[test]
    fn an_edit_outside_a_run_keeps_it_where_its_text_went() {
        // "Hello world", "Hello" bold; text added at the end.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "Hello world!")), vec![(0, 5)]);
        // Text added before it moves it on.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(6, 11)]), "Oh Hello world")), vec![(9, 14)]);
        // A change after it, inside the plain text.
        assert_eq!(spans(through_edit(&cell("ab cd", &[(0, 2)]), "ab xd")), vec![(0, 2)]);
    }

    #[test]
    fn text_typed_into_a_run_takes_its_look() {
        // Inside: "Hel|lo" bold, "XX" typed at 3.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "HelXXlo world")), vec![(0, 7)]);
        // At its end: typing on carries the look on.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "HelloXX world")), vec![(0, 7)]);
        // At its start, after plain text: the text before decides (plain).
        assert_eq!(spans(through_edit(&cell("Hello world", &[(6, 11)]), "Hello XXworld")), vec![(8, 13)]);
        // At the very start of the text, the first run is the one typed into.
        assert_eq!(spans(through_edit(&cell("Hello", &[(0, 5)]), "XXHello")), vec![(0, 7)]);
    }

    #[test]
    fn replaced_text_loses_its_runs() {
        // "Hello" bold, "llo wo" replaced by "Z": the bold "He" stays.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "HeZrld")), vec![(0, 2)]);
        // The whole bold word typed over: the new word is typed into the
        // run, as over a selection in an editor.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "Bye world")), vec![(0, 3)]);
        // A replacement across a run's edge ("o w" by "X"): the run keeps
        // what is left of it, and the new text is plain.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "HellXorld")), vec![(0, 4)]);
        // A replacement inside one run is typed into it.
        assert_eq!(spans(through_edit(&cell("Hello world", &[(0, 5)]), "HeLLo world")), vec![(0, 5)]);
    }

    #[test]
    fn edits_count_whole_characters() {
        // "café" (é is two bytes) bold, "s" added: no cut inside the é.
        let out = through_edit(&cell("café au lait", &[(0, 5)]), "cafés au lait");
        assert_eq!(spans(out.clone()), vec![(0, 6)]);
        assert!(out.unwrap().runs.iter().all(|r| "cafés au lait".is_char_boundary(r.start) && "cafés au lait".is_char_boundary(r.end)));
        // An é changed to è (same first byte): the change is the whole char.
        assert_eq!(spans(through_edit(&cell("é x", &[(0, 2)]), "è x")), vec![(0, 2)]);
    }

    #[test]
    fn repeated_text_finds_the_shortest_change() {
        // "aaa" with the middle a bold; one a deleted: some bold may go, the
        // runs never cross the text's end.
        let out = through_edit(&cell("aaa", &[(1, 2)]), "aa");
        assert!(spans(out).iter().all(|&(s, e)| s < e && e <= 2));
    }

    #[test]
    fn normalize_joins_sorts_and_drops() {
        let r = |s, e, l: RunLook| Run { start: s, end: e, look: l };
        let out = normalize("abcdef", vec![r(3, 4, bold()), r(0, 2, bold()), r(2, 3, bold()), r(4, 4, bold()), r(5, 9, RunLook::default())]);
        assert_eq!(spans(out), vec![(0, 4)]);
    }

    #[test]
    fn rows_inserted_and_deleted_move_and_drop_runs() {
        let mut map = RunsMap::new();
        map.insert((0, 2, 1), cell("a", &[(0, 1)]));
        map.insert((0, 5, 1), cell("b", &[(0, 1)]));
        map.insert((1, 5, 1), cell("c", &[(0, 1)]));
        let ins = shift(&map, 0, false, 3, 2);
        assert!(ins.contains_key(&(0, 2, 1)) && ins.contains_key(&(0, 7, 1)) && ins.contains_key(&(1, 5, 1)));
        let del = shift(&map, 0, false, 5, -1);
        assert!(del.contains_key(&(0, 2, 1)) && !del.contains_key(&(0, 5, 1)) && del.len() == 2);
        let cols = shift(&map, 0, true, 1, 1);
        assert!(cols.contains_key(&(0, 2, 2)) && cols.contains_key(&(0, 5, 2)));
        let gone = drop_sheet(&map, 0);
        assert_eq!(gone.keys().copied().collect::<Vec<_>>(), vec![(0, 5, 1)]);
    }

    #[test]
    fn a_whole_cell_setting_clears_that_setting_from_the_runs() {
        let mut map = RunsMap::new();
        map.insert((0, 1, 1), cell("ab", &[(0, 1)]));
        let out = clear_setting(&map, 0, 1, 1, 1, 1, "font.b");
        assert!(out.is_empty());
        let kept = clear_setting(&map, 0, 1, 1, 1, 1, "font.i");
        assert_eq!(kept.len(), 1);
    }

    #[test]
    fn a_space_is_underlined_or_struck_only_inside_a_run() {
        let u = RunLook { underline: Some(true), ..RunLook::default() };
        let plain = RunLook::default();
        // <u>aaaa</u> aaaa: the space after the run is not underlined.
        let c = from_pieces("aaaa aaaa", &[(4, u.clone()), (4, plain.clone())], &RunLook::default()).unwrap();
        assert_eq!(c.runs.iter().map(|r| (r.start, r.end)).collect::<Vec<_>>(), vec![(0, 4)]);
        // <u>a b</u> c: the space inside it is.
        let c = from_pieces("a b c", &[(2, u.clone()), (1, plain.clone())], &RunLook::default()).unwrap();
        assert_eq!(c.runs.iter().map(|r| (r.start, r.end)).collect::<Vec<_>>(), vec![(0, 3)]);
        // Bold carries over a space: it does not show there.
        let b = RunLook { bold: Some(true), ..RunLook::default() };
        let c = from_pieces("bold part", &[(4, b), (4, plain)], &RunLook::default()).unwrap();
        assert_eq!(c.runs.iter().map(|r| (r.start, r.end)).collect::<Vec<_>>(), vec![(0, 5)]);
    }

    #[test]
    fn html_pieces_become_runs_less_the_cells_own_look() {
        // "<b>Hello</b> world": the space goes with "Hello".
        let pieces = vec![(5, bold()), (5, RunLook::default())];
        assert_eq!(spans(from_pieces("Hello world", &pieces, &RunLook::default())), vec![(0, 6)]);
        // All bold, and the cell is bold: nothing left to say in runs.
        let all = vec![(10, bold())];
        assert_eq!(spans(from_pieces("Hello world", &all, &bold())), vec![]);
        // Plain pieces only: no runs.
        assert_eq!(spans(from_pieces("ab", &[(2, RunLook::default())], &RunLook::default())), vec![]);
    }
}
