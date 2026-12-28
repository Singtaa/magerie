//! Rich text in .xlsx files (#1088). IronCalc reads a shared string's runs
//! (`<si><r><rPr>...</rPr><t>...</t></r>...</si>`) as one plain string and
//! writes every shared string plain, so this reads the runs from the file
//! after its import and writes them into the file its export made.
//!
//! The text is built as IronCalc builds it (every `<t>` under `<si>`, entities
//! and `_xHHHH_` escapes decoded), and runs only land on a cell whose string
//! is that text, so a difference between the two leaves a cell plain, never
//! misplaced.

use crate::runs::{self, CellRuns, Run, RunLook, RunsMap};
use ironcalc_base::types::{Cell, Color, Font};
use ironcalc_base::Model;
use quick_xml::events::{BytesStart, Event};
use quick_xml::XmlVersion;
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};

const SHARED_STRINGS: &str = "xl/sharedStrings.xml";

/// One shared string: its text and the runs its markup gives (byte spans,
/// each with what its <rPr> says; a run without <rPr> says nothing).
#[derive(Debug, Default, PartialEq)]
struct RichString {
    text: String,
    spans: Vec<(usize, usize, RunLook)>,
}

/// The runs of the cells of `model` (just imported from `bytes`) whose shared
/// string the file styles in part.
pub fn read(bytes: &[u8], model: &Model) -> RunsMap {
    let Some(xml) = entry(bytes, SHARED_STRINGS) else { return RunsMap::new() };
    let strings = parse_shared_strings(&xml);
    if strings.iter().all(|s| s.spans.iter().all(|(_, _, l)| l.is_plain())) {
        return RunsMap::new();
    }
    let shared = &model.workbook.shared_strings;
    let mut out = RunsMap::new();
    for (index, ws) in model.workbook.worksheets.iter().enumerate() {
        for (row, column, cell) in ws.sheet_data.cells() {
            let Cell::SharedString { si, .. } = *cell else { continue };
            let Some(rich) = strings.get(si as usize) else { continue };
            if rich.spans.is_empty() || shared.get(si as usize) != Some(&rich.text) {
                continue;
            }
            let sheet = index as u32;
            let Ok(style) = model.get_style_for_cell(sheet, row, column) else { continue };
            let cell_look = font_look(&style.font);
            let runs = rich
                .spans
                .iter()
                .map(|(start, end, look)| Run { start: *start, end: *end, look: runs::differs(look, &cell_look) })
                .collect();
            if let Some(cell) = runs::normalize(&rich.text, runs) {
                out.insert((sheet, row, column), cell);
            }
        }
    }
    out
}

/// The .xlsx `bytes` IronCalc wrote for `model`, with its rich cells' runs
/// written into their shared strings. A shared string that cells use with
/// different runs (or one of them plain) stays plain: the file has one entry
/// per string. The bytes as they were when no cell has runs.
pub fn write(bytes: Vec<u8>, model: &Model, rich: &RunsMap) -> Result<Vec<u8>, String> {
    if rich.is_empty() {
        return Ok(bytes);
    }
    // Every cell's shared string, and the runs (and font) each would get.
    let mut uses: HashMap<usize, Vec<Option<(&CellRuns, Font)>>> = HashMap::new();
    for (index, ws) in model.workbook.worksheets.iter().enumerate() {
        let sheet = index as u32;
        for (row, column, cell) in ws.sheet_data.cells() {
            let Cell::SharedString { si, .. } = *cell else { continue };
            let runs = rich.get(&(sheet, row, column)).filter(|c| model.workbook.shared_strings.get(si as usize) == Some(&c.text));
            let font = model.get_style_for_cell(sheet, row, column).map(|s| s.font).unwrap_or_default();
            uses.entry(si as usize).or_default().push(runs.map(|r| (r, font)));
        }
    }
    let mut rich_strings: HashMap<usize, String> = HashMap::new();
    for (si, list) in &uses {
        let Some(Some((first, font))) = list.first() else { continue };
        if list.iter().all(|u| matches!(u, Some((r, _)) if r == first)) {
            rich_strings.insert(*si, rich_si(first, font));
        }
    }
    if rich_strings.is_empty() {
        return Ok(bytes);
    }
    let mut sst = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    let n = model.workbook.shared_strings.len();
    sst.push_str(&format!("<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"{n}\" uniqueCount=\"{n}\">"));
    for (i, s) in model.workbook.shared_strings.iter().enumerate() {
        match rich_strings.get(&i) {
            Some(si) => sst.push_str(si),
            None => sst.push_str(&format!("<si><t xml:space=\"preserve\">{}</t></si>", escape(s))),
        }
    }
    sst.push_str("</sst>");
    replace_entry(bytes, SHARED_STRINGS, sst.as_bytes())
}

/// What a cell's font says, as a run's look.
fn font_look(font: &Font) -> RunLook {
    RunLook {
        bold: Some(font.b),
        italic: Some(font.i),
        underline: Some(font.u),
        strike: Some(font.strike),
        color: match &font.color {
            Color::Rgb(hex) => Some(hex_colour(hex)),
            _ => None,
        },
        ..RunLook::default()
    }
}

/// "#RRGGBB" from "RRGGBB", "#rrggbb" or Excel's "AARRGGBB".
fn hex_colour(hex: &str) -> String {
    let h = hex.trim_start_matches('#');
    let h = if h.len() == 8 { &h[2..] } else { h };
    format!("#{}", h.to_ascii_uppercase())
}

/// One rich `<si>`: the text between runs plain (the cell's font), each run
/// with a full <rPr> (a run's font replaces the cell's, so it names what it
/// keeps of the cell's too), in the schema's element order.
fn rich_si(cell: &CellRuns, font: &Font) -> String {
    let text = cell.text.as_str();
    let plain = |s: &str| if s.is_empty() { String::new() } else { format!("<r><t xml:space=\"preserve\">{}</t></r>", escape(s)) };
    let mut out = String::from("<si>");
    let mut at = 0;
    for run in &cell.runs {
        out.push_str(&plain(&text[at..run.start]));
        let l = &run.look;
        let mut rpr = String::from("<rPr>");
        if !font.name.is_empty() {
            rpr.push_str(&format!("<rFont val=\"{}\"/>", escape(&font.name)));
        }
        if l.bold.unwrap_or(font.b) {
            rpr.push_str("<b/>");
        }
        if l.italic.unwrap_or(font.i) {
            rpr.push_str("<i/>");
        }
        if l.strike.unwrap_or(font.strike) {
            rpr.push_str("<strike/>");
        }
        let colour = l.color.clone().or(match &font.color {
            Color::Rgb(hex) => Some(hex_colour(hex)),
            _ => None,
        });
        if let Some(c) = colour {
            rpr.push_str(&format!("<color rgb=\"FF{}\"/>", c.trim_start_matches('#')));
        }
        if font.sz > 0 {
            rpr.push_str(&format!("<sz val=\"{}\"/>", font.sz));
        }
        if l.underline.unwrap_or(font.u) {
            rpr.push_str("<u/>");
        }
        rpr.push_str("</rPr>");
        out.push_str(&format!("<r>{rpr}<t xml:space=\"preserve\">{}</t></r>", escape(&text[run.start..run.end])));
        at = run.end;
    }
    out.push_str(&plain(&text[at..]));
    out.push_str("</si>");
    out
}

/// Text for an XML element: the five entities, and a character XML 1.0
/// cannot hold as Excel writes it (`_xHHHH_`).
fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => out.push_str(&format!("_x{:04X}_", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// IronCalc's decoding of Excel's `_xHHHH_` escapes.
fn decode_escapes(s: &str) -> String {
    if !s.contains("_x") {
        return s.to_string();
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 6 < bytes.len() && bytes[i] == b'_' && bytes[i + 1] == b'x' && bytes[i + 6] == b'_' {
            let hex = &s[i + 2..i + 6];
            if hex.chars().all(|c| c.is_ascii_hexdigit()) {
                if let Some(c) = u32::from_str_radix(hex, 16).ok().and_then(char::from_u32) {
                    out.push(c);
                    i += 7;
                    continue;
                }
            }
        }
        let Some(c) = s[i..].chars().next() else { break };
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// The shared strings, in order, each with its runs.
fn parse_shared_strings(xml: &str) -> Vec<RichString> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut out = Vec::new();
    let mut si: Option<RichString> = None;
    // Inside <r>: its look once <rPr> is read (None: no <rPr>).
    let mut run: Option<Option<RunLook>> = None;
    let mut in_rpr = false;
    let mut in_t = false;
    // The text of the open <t>, decoded at its end as IronCalc does.
    let mut t = String::new();
    loop {
        let Ok(event) = reader.read_event() else { break };
        match event {
            Event::Eof => break,
            Event::Start(e) => match e.local_name().as_ref() {
                "si" => si = Some(RichString::default()),
                "r" => run = Some(None),
                "rPr" if run.is_some() => {
                    in_rpr = true;
                    run = Some(Some(RunLook::default()));
                }
                "t" => {
                    in_t = true;
                    t.clear();
                }
                _ => {}
            },
            Event::Empty(e) => {
                if in_rpr {
                    if let Some(Some(look)) = run.as_mut() {
                        rpr_setting(&e, look);
                    }
                } else if e.local_name().as_ref() == "rPr" && run.is_some() {
                    run = Some(Some(RunLook::default()));
                }
            }
            Event::Text(text) if in_t => t.push_str(&text.xml_content(XmlVersion::Implicit1_0)),
            Event::CData(data) if in_t => t.push_str(&data.xml_content(XmlVersion::Implicit1_0)),
            Event::GeneralRef(r) if in_t => {
                if let Ok(Some(c)) = r.resolve_char_ref() {
                    t.push(c);
                } else if let Some(s) = quick_xml::escape::resolve_predefined_entity(&r) {
                    t.push_str(s);
                }
            }
            Event::End(e) => match e.local_name().as_ref() {
                "t" => {
                    in_t = false;
                    if let Some(s) = si.as_mut() {
                        let piece = decode_escapes(&t);
                        let start = s.text.len();
                        s.text.push_str(&piece);
                        if let Some(Some(look)) = &run {
                            s.spans.push((start, s.text.len(), look.clone()));
                        }
                    }
                }
                "rPr" => in_rpr = false,
                "r" => run = None,
                "si" => {
                    if let Some(s) = si.take() {
                        out.push(s);
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    out
}

/// One element of an <rPr>: <b/>, <i/>, <u/>, <strike/> (each "off" with
/// val="0", "false" or, for <u>, "none") and <color rgb>.
fn rpr_setting(e: &BytesStart, look: &mut RunLook) {
    let val = e
        .try_get_attribute("val")
        .ok()
        .flatten()
        .and_then(|a| a.normalized_value(XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()));
    let on = !matches!(val.as_deref(), Some("0") | Some("false") | Some("none"));
    match e.local_name().as_ref() {
        "b" => look.bold = Some(on),
        "i" => look.italic = Some(on),
        "u" => look.underline = Some(on),
        "strike" => look.strike = Some(on),
        "color" => {
            if let Some(rgb) = e.try_get_attribute("rgb").ok().flatten().and_then(|a| a.normalized_value(XmlVersion::Implicit1_0).ok().map(|v| v.into_owned())) {
                look.color = Some(hex_colour(&rgb));
            }
        }
        _ => {}
    }
}

/// One file of the zip, as text.
fn entry(bytes: &[u8], name: &str) -> Option<String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut file = archive.by_name(name).ok()?;
    let mut text = String::new();
    file.read_to_string(&mut text).ok()?;
    Some(text)
}

/// The zip with one file's contents replaced, every other file copied as is.
fn replace_entry(bytes: Vec<u8>, name: &str, contents: &[u8]) -> Result<Vec<u8>, String> {
    let err = |e: zip::result::ZipError| format!("the .xlsx could not be rewritten: {e}");
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(err)?;
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut written = false;
    for i in 0..archive.len() {
        let file = archive.by_index_raw(i).map_err(err)?;
        if file.name() == name {
            drop(file);
            let options = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            writer.start_file(name, options).map_err(err)?;
            writer.write_all(contents).map_err(|e| e.to_string())?;
            written = true;
        } else {
            writer.raw_copy_file(file).map_err(err)?;
        }
    }
    if !written {
        return Err(format!("the .xlsx has no {name}"));
    }
    Ok(writer.finish().map_err(err)?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excels_rich_shared_strings_read_as_runs() {
        let xml = r#"<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <si><t>plain</t></si>
            <si><r><t xml:space="preserve">The </t></r><r><rPr><b/><sz val="11"/><color rgb="FFFF0000"/><rFont val="Calibri"/></rPr><t>bold</t></r><r><rPr><sz val="11"/></rPr><t xml:space="preserve"> &amp; part</t></r></si>
            <si><r><rPr><b val="0"/><u val="none"/></rPr><t>off</t></r></si>
        </sst>"#;
        let s = parse_shared_strings(xml);
        assert_eq!(s.len(), 3);
        assert_eq!((s[0].text.as_str(), s[0].spans.len()), ("plain", 0));
        assert_eq!(s[1].text, "The bold & part");
        assert_eq!(s[1].spans[0].0..s[1].spans[0].1, 4..8);
        assert_eq!(s[1].spans[0].2, RunLook { bold: Some(true), color: Some("#FF0000".into()), ..RunLook::default() });
        // A run's <rPr> without <b/> says "not bold".
        assert_eq!(s[1].spans[1].2, RunLook::default());
        assert_eq!(s[2].spans[0].2, RunLook { bold: Some(false), underline: Some(false), ..RunLook::default() });
    }

    #[test]
    fn a_rich_si_names_the_cells_font_and_escapes() {
        let cell = CellRuns { text: "a <b> c".into(), runs: vec![Run { start: 2, end: 5, look: RunLook { bold: Some(true), ..RunLook::default() } }] };
        let font = Font { b: false, i: false, u: false, strike: false, sz: 11, name: "Calibri".into(), ..Font::default() };
        let si = rich_si(&cell, &font);
        assert_eq!(si, "<si><r><t xml:space=\"preserve\">a </t></r><r><rPr><rFont val=\"Calibri\"/><b/><sz val=\"11\"/></rPr><t xml:space=\"preserve\">&lt;b&gt;</t></r><r><t xml:space=\"preserve\"> c</t></r></si>");
        // And it reads back as the same run.
        let back = parse_shared_strings(&format!("<sst>{si}</sst>"));
        assert_eq!(back[0].text, "a <b> c");
        assert_eq!(back[0].spans.iter().find(|s| s.2.bold == Some(true)).map(|s| (s.0, s.1)), Some((2, 5)));
    }
}
