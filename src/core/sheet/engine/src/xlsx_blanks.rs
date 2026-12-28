//! Cells an .xlsx file styles and gives no value (#1139). Excel shows
//! `<c r="A2" s="1" t="n"/>` blank, but IronCalc 0.9's reader takes a missing
//! `<v>` as "0" once the cell names a type (`t="b"` reads as FALSE the same
//! way; with no `t` it already reads the cell as empty). So this reads the
//! sheets after the import and empties each such cell, keeping its style,
//! before the model is built.
//!
//! A cell counts as having no value when it has no `<v>` with text, no `<f>`
//! and no `<is>`, and only a number or a boolean cell is emptied: what
//! IronCalc made of any other cell stands.

use ironcalc_base::types::{Cell, Workbook};
use quick_xml::events::{BytesStart, Event};
use quick_xml::XmlVersion;
use std::collections::HashMap;
use std::io::{BufReader, Cursor, Read};

const WORKBOOK: &str = "xl/workbook.xml";
const WORKBOOK_RELS: &str = "xl/_rels/workbook.xml.rels";

/// Empties the cells of `workbook` (just read from `bytes`) that the file
/// gives no value.
pub fn clear(bytes: &[u8], workbook: &mut Workbook) {
    let Ok(mut archive) = zip::ZipArchive::new(Cursor::new(bytes)) else { return };
    let (Some(sheets), Some(rels)) = (read_text(&mut archive, WORKBOOK), read_text(&mut archive, WORKBOOK_RELS)) else { return };
    let targets = worksheet_targets(&rels);
    for (name, rel_id) in sheet_list(&sheets) {
        let Some(target) = targets.get(&rel_id) else { continue };
        // IronCalc's own resolution: absolute from the package root, else
        // relative to xl/.
        let path = match target.strip_prefix('/') {
            Some(p) => p.to_string(),
            None => format!("xl/{target}"),
        };
        let Some(ws) = workbook.worksheets.iter_mut().find(|w| w.name == name) else { continue };
        let Ok(file) = archive.by_name(&path) else { continue };
        for (row, column) in valueless_cells(BufReader::new(file)) {
            if let Some(cell) = ws.sheet_data.cell_mut(row, column) {
                if let Cell::NumberCell { s, .. } | Cell::BooleanCell { s, .. } = *cell {
                    *cell = Cell::EmptyCell { s };
                }
            }
        }
    }
}

fn read_text<R: Read + std::io::Seek>(archive: &mut zip::ZipArchive<R>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut text = String::new();
    file.read_to_string(&mut text).ok()?;
    Some(text)
}

fn attr(e: &BytesStart, local: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == local)
        .and_then(|a| a.normalized_value(XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()))
}

/// workbook.xml's sheets, in order: each name and its relationship id.
fn sheet_list(xml: &str) -> Vec<(String, String)> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut out = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == "sheet" => {
                if let (Some(name), Some(id)) = (attr(&e, "name"), attr(&e, "id")) {
                    out.push((name, id));
                }
            }
            _ => {}
        }
    }
    out
}

/// The workbook's worksheet relationships: id to target.
fn worksheet_targets(xml: &str) -> HashMap<String, String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut out = HashMap::new();
    loop {
        match reader.read_event() {
            Ok(Event::Eof) | Err(_) => break,
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == "Relationship" => {
                let is_sheet = attr(&e, "Type").is_some_and(|t| t.ends_with("worksheet"));
                if let (true, Some(id), Some(target)) = (is_sheet, attr(&e, "Id"), attr(&e, "Target")) {
                    out.insert(id, target);
                }
            }
            _ => {}
        }
    }
    out
}

/// (row, column) of each `<c>` in a sheet that has no value, 1-based.
/// Streamed: a sheet can unpack far larger than its zip.
fn valueless_cells<R: std::io::BufRead>(source: R) -> Vec<(i32, i32)> {
    let mut reader = quick_xml::Reader::from_reader(source);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    // The open <c>: its reference, and whether it holds a value so far.
    let mut open: Option<((i32, i32), bool)> = None;
    let mut in_v = false;
    loop {
        let event = match reader.read_event_into(&mut buf) {
            Ok(event) => event,
            Err(_) => break,
        };
        match event {
            Event::Eof => break,
            Event::Empty(e) if e.local_name().as_ref() == "c" => {
                if let Some(at) = attr(&e, "r").as_deref().and_then(parse_ref) {
                    out.push(at);
                }
            }
            Event::Start(e) => match e.local_name().as_ref() {
                "c" => open = attr(&e, "r").as_deref().and_then(parse_ref).map(|at| (at, false)),
                "v" => in_v = true,
                "f" | "is" => {
                    if let Some((_, held)) = open.as_mut() {
                        *held = true;
                    }
                }
                _ => {}
            },
            // <f/> is a shared formula's follower: a formula all the same.
            Event::Empty(e) if e.local_name().as_ref() == "f" => {
                if let Some((_, held)) = open.as_mut() {
                    *held = true;
                }
            }
            Event::Text(t) if in_v => {
                if !t.as_ref().trim().is_empty() {
                    if let Some((_, held)) = open.as_mut() {
                        *held = true;
                    }
                }
            }
            Event::CData(_) | Event::GeneralRef(_) if in_v => {
                if let Some((_, held)) = open.as_mut() {
                    *held = true;
                }
            }
            Event::End(e) => match e.local_name().as_ref() {
                "v" => in_v = false,
                "c" => {
                    if let Some((at, false)) = open.take() {
                        out.push(at);
                    }
                }
                _ => {}
            },
            _ => {}
        }
        buf.clear();
    }
    out
}

/// "B12" as (12, 2); None for anything else.
fn parse_ref(r: &str) -> Option<(i32, i32)> {
    let split = r.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = r.split_at(split);
    if letters.is_empty() || !letters.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let column = letters.chars().try_fold(0i32, |n, c| n.checked_mul(26)?.checked_add(c.to_ascii_uppercase() as i32 - 'A' as i32 + 1))?;
    let row = digits.parse::<i32>().ok()?;
    Some((row, column))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cell_with_no_value_is_found_and_one_with_any_is_not() {
        let xml = r#"<worksheet><sheetData><row r="1"><c r="A1" s="1" t="n"/><c r="B1" t="n"></c><c r="C1" t="n"><v>0</v></c><c r="D1" t="n"><v /></c><c r="E1"><f>1+1</f><v /></c><c r="F1" t="inlineStr"><is><t>x</t></is></c><c r="AA12" t="b"/></row></sheetData></worksheet>"#;
        assert_eq!(valueless_cells(xml.as_bytes()), vec![(1, 1), (1, 2), (1, 4), (12, 27)]);
    }

    #[test]
    fn references_parse() {
        assert_eq!(parse_ref("A1"), Some((1, 1)));
        assert_eq!(parse_ref("z9"), Some((9, 26)));
        assert_eq!(parse_ref("AB100"), Some((100, 28)));
        assert_eq!(parse_ref("12"), None);
        assert_eq!(parse_ref("A"), None);
    }
}
