//! Another app's HTML table as cells with their look (#1088): what Excel,
//! Google Sheets and Numbers put on the clipboard. Each cell keeps its text
//! and what its CSS, attributes and inline tags say about bold, italic,
//! underline, strikethrough, text and fill colour, number format, horizontal
//! and vertical alignment and wrap; the table keeps its column widths and row
//! heights. Excel writes classes in a <style> block (`.xl65
//! {mso-number-format:...}`) and <col width>, Sheets inline `style`
//! attributes, `data-sheets-numberformat` and <colgroup>, Numbers a <td
//! valign> with its size inline and a <p> per line, a browser tags (<b>, <i>,
//! <font color>). A tolerant scanner, not an HTML parser: the first <table>
//! only, nested tables skipped. A cell spanning columns or rows (colspan,
//! rowspan: Excel's and Sheets' merged cells) is one cell with empty ones
//! padding its span, and the table lists it as a merge.

use ironcalc_base::types::{Alignment, Color, HorizontalAlignment, Style, VerticalAlignment};
use crate::runs::{CellRuns, RunLook};
use std::collections::HashMap;

/// What one cell's markup says about its look; `None` leaves the engine's.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct CellLook {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    /// "#RRGGBB".
    pub color: Option<String>,
    pub fill: Option<String>,
    pub num_fmt: Option<String>,
    pub horizontal: Option<HorizontalAlignment>,
    pub vertical: Option<VerticalAlignment>,
    pub wrap: Option<bool>,
    /// A code span (<code>) and a link's address (<a href>): run settings
    /// only, never the whole cell's, so they stay in the cell's runs.
    pub code: Option<bool>,
    pub link: Option<String>,
}

#[derive(Debug, PartialEq)]
pub struct HtmlCell {
    pub text: String,
    pub look: CellLook,
    /// What the markup styles in part of the text (#1088): "The <b>bold</b>
    /// part" is plain, with a bold run.
    pub runs: Option<CellRuns>,
}

/// The table: its rows of cells, and the size the source gave each column
/// and row in points (CSS px), `None` where it gave none.
#[derive(Debug, PartialEq, Default)]
pub struct HtmlTable {
    pub rows: Vec<Vec<HtmlCell>>,
    pub widths: Vec<Option<f64>>,
    pub heights: Vec<Option<f64>>,
    /// The cells spanning more than one: (row, column, height, width),
    /// 0-based, in the rows' own positions.
    pub merges: Vec<(usize, usize, usize, usize)>,
}

/// A CSS length in points as the sheet draws them (CSS px): "68", "68px",
/// "51pt", "1in". None for anything else (%, em, auto).
fn length(text: &str) -> Option<f64> {
    let t = text.trim().trim_end_matches(';').trim().to_ascii_lowercase();
    let (number, factor) = if let Some(n) = t.strip_suffix("px") {
        (n, 1.0)
    } else if let Some(n) = t.strip_suffix("pt") {
        (n, 96.0 / 72.0)
    } else if let Some(n) = t.strip_suffix("in") {
        (n, 96.0)
    } else {
        (t.as_str(), 1.0)
    };
    let v: f64 = number.trim().parse().ok()?;
    (v.is_finite() && v > 0.0).then_some(v * factor)
}

/// The sum of a CSS padding shorthand's left and right (or top and bottom).
fn padding_pair(decls: &[(String, String)], horizontal: bool) -> f64 {
    let mut pad = 0.0;
    for (name, value) in decls {
        let parts: Vec<f64> = value.split_whitespace().map(|p| length(p).unwrap_or(0.0)).collect();
        match name.as_str() {
            "padding" => {
                pad = match (parts.len(), horizontal) {
                    (1, _) => 2.0 * parts[0],
                    (2 | 3, true) => 2.0 * parts[1],
                    (2, false) => 2.0 * parts[0],
                    (3, false) => parts[0] + parts[2],
                    (4, true) => parts[1] + parts[3],
                    (4, false) => parts[0] + parts[2],
                    _ => pad,
                }
            }
            "padding-left" | "padding-right" if horizontal => pad += parts.first().copied().unwrap_or(0.0),
            "padding-top" | "padding-bottom" if !horizontal => pad += parts.first().copied().unwrap_or(0.0),
            _ => {}
        }
    }
    pad
}

/// A box's outer size from its CSS (Numbers: content width plus padding), or
/// its `width` / `height` attribute (Excel, a browser).
fn box_size(decls: &[(String, String)], attr: Option<&str>, horizontal: bool) -> Option<f64> {
    let key = if horizontal { "width" } else { "height" };
    let css = decls.iter().rev().find(|(n, _)| n == key).and_then(|(_, v)| length(v));
    match css {
        Some(v) => Some(v + padding_pair(decls, horizontal)),
        None => attr.and_then(length),
    }
}

fn horizontal(v: &str) -> Option<HorizontalAlignment> {
    Some(match v.trim().to_ascii_lowercase().as_str() {
        "left" | "start" => HorizontalAlignment::Left,
        "center" | "centre" | "middle" | "-webkit-center" => HorizontalAlignment::Center,
        "right" | "end" => HorizontalAlignment::Right,
        "justify" => HorizontalAlignment::Justify,
        "general" => HorizontalAlignment::General,
        "fill" => HorizontalAlignment::Fill,
        "center-across" | "centeracross" => HorizontalAlignment::CenterContinuous,
        "distributed" => HorizontalAlignment::Distributed,
        _ => return None,
    })
}

fn vertical(v: &str) -> Option<VerticalAlignment> {
    Some(match v.trim().to_ascii_lowercase().as_str() {
        "top" | "text-top" => VerticalAlignment::Top,
        "middle" | "center" => VerticalAlignment::Center,
        "bottom" | "text-bottom" | "baseline" => VerticalAlignment::Bottom,
        "justify" => VerticalAlignment::Justify,
        "distributed" => VerticalAlignment::Distributed,
        _ => return None,
    })
}

impl CellLook {
    /// Puts the look on a style the engine inferred (its number format kept
    /// unless the markup names one).
    pub fn apply(&self, style: &mut Style) {
        if let Some(b) = self.bold {
            style.font.b = b;
        }
        if let Some(i) = self.italic {
            style.font.i = i;
        }
        if let Some(u) = self.underline {
            style.font.u = u;
        }
        if let Some(s) = self.strike {
            style.font.strike = s;
        }
        if let Some(c) = &self.color {
            style.font.color = Color::Rgb(c.clone());
        }
        if let Some(c) = &self.fill {
            style.fill.color = Color::Rgb(c.clone());
        }
        if let Some(f) = &self.num_fmt {
            style.num_fmt = f.clone();
        }
        if self.horizontal.is_some() || self.vertical.is_some() || self.wrap.is_some() {
            let mut a = style.alignment.clone().unwrap_or_default();
            if let Some(h) = &self.horizontal {
                a.horizontal = h.clone();
            }
            if let Some(v) = &self.vertical {
                a.vertical = v.clone();
            }
            if let Some(w) = self.wrap {
                a.wrap_text = w;
            }
            // Excel's td rule names the defaults on every cell: store none.
            style.alignment = (a != Alignment::default()).then_some(a);
        }
    }

    fn take_css(&mut self, decls: &[(String, String)]) {
        for (name, value) in decls {
            let v = value.trim().trim_end_matches("!important").trim().to_ascii_lowercase();
            match name.as_str() {
                "font-weight" => {
                    let n: Option<u32> = v.parse().ok();
                    self.bold = Some(v == "bold" || v == "bolder" || n.is_some_and(|n| n >= 600));
                }
                "font-style" => self.italic = Some(v == "italic" || v == "oblique"),
                "font" => {
                    // The shorthand names a weight or style only when it sets one.
                    let words: Vec<&str> = v.split_whitespace().collect();
                    if words.iter().any(|w| matches!(*w, "bold" | "bolder" | "600" | "700" | "800" | "900")) {
                        self.bold = Some(true);
                    }
                    if words.iter().any(|w| matches!(*w, "italic" | "oblique")) {
                        self.italic = Some(true);
                    }
                }
                "text-decoration" | "text-decoration-line" => {
                    self.underline = Some(v.contains("underline"));
                    self.strike = Some(v.contains("line-through"));
                }
                "color" => self.color = colour(&v).filter(|c| c != "#000000"),
                "background-color" | "background" => {
                    // A white or transparent fill is the sheet's own ground.
                    self.fill = v.split_whitespace().find_map(colour).filter(|c| c != "#FFFFFF");
                }
                "mso-number-format" => self.num_fmt = excel_number_format(value.trim()),
                "text-align" => {
                    if let Some(h) = horizontal(&v) {
                        self.horizontal = Some(h);
                    }
                }
                "vertical-align" => {
                    if let Some(a) = vertical(&v) {
                        self.vertical = Some(a);
                    }
                }
                "white-space" => match v.as_str() {
                    "normal" | "pre-wrap" | "pre-line" | "break-spaces" => self.wrap = Some(true),
                    "nowrap" | "pre" => self.wrap = Some(false),
                    _ => {}
                },
                "word-wrap" | "overflow-wrap" if v == "break-word" || v == "anywhere" => self.wrap = Some(true),
                _ => {}
            }
        }
    }
}

/// A CSS colour as "#RRGGBB": #rgb, #rrggbb, rgb()/rgba() (alpha 0 is none)
/// and the basic names Excel and browsers write.
fn colour(text: &str) -> Option<String> {
    let t = text.trim().trim_end_matches(';').to_ascii_lowercase();
    if let Some(hex) = t.strip_prefix('#') {
        let full = match hex.len() {
            3 => hex.chars().flat_map(|c| [c, c]).collect::<String>(),
            6 => hex.to_string(),
            8 => hex[..6].to_string(),
            _ => return None,
        };
        return u32::from_str_radix(&full, 16).ok().map(|_| format!("#{}", full.to_ascii_uppercase()));
    }
    if let Some(args) = t.strip_prefix("rgba(").or_else(|| t.strip_prefix("rgb(")) {
        let parts: Vec<&str> = args.trim_end_matches(')').split([',', ' ', '/']).filter(|p| !p.is_empty()).collect();
        if parts.len() < 3 {
            return None;
        }
        if parts.len() >= 4 && parts[3].parse::<f64>().is_ok_and(|a| a == 0.0) {
            return None;
        }
        let channel = |p: &str| -> Option<u8> {
            if let Some(pct) = p.strip_suffix('%') {
                pct.parse::<f64>().ok().map(|v| (v.clamp(0.0, 100.0) * 2.55).round() as u8)
            } else {
                p.parse::<f64>().ok().map(|v| v.clamp(0.0, 255.0).round() as u8)
            }
        };
        return Some(format!("#{:02X}{:02X}{:02X}", channel(parts[0])?, channel(parts[1])?, channel(parts[2])?));
    }
    let named = match t.as_str() {
        "black" | "windowtext" => "000000",
        "white" | "window" => "FFFFFF",
        "red" => "FF0000",
        "green" => "008000",
        "lime" => "00FF00",
        "blue" => "0000FF",
        "yellow" => "FFFF00",
        "orange" => "FFA500",
        "gray" | "grey" => "808080",
        "silver" => "C0C0C0",
        "maroon" => "800000",
        "navy" => "000080",
        "purple" => "800080",
        "teal" => "008080",
        "olive" => "808000",
        "aqua" | "cyan" => "00FFFF",
        "fuchsia" | "magenta" => "FF00FF",
        _ => return None,
    };
    Some(format!("#{named}"))
}

/// Excel's mso-number-format: a quoted format code with backslash escapes
/// ("\0022" is a quote by its hex code, "\#" a literal), or a named format.
fn excel_number_format(raw: &str) -> Option<String> {
    let quoted = raw.trim_matches(|c| c == '"' || c == '\'');
    let mut out = String::new();
    let chars: Vec<char> = quoted.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            let hex: String = chars[i + 1..chars.len().min(i + 5)].iter().collect();
            if hex.len() == 4 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
                if let Some(c) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                    out.push(c);
                    i += 5;
                    continue;
                }
            }
            out.push(chars[i + 1]);
            i += 2;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    let code = match out.trim() {
        "" | "General" | "General Number" => return None,
        "Standard" => "#,##0.00",
        "Fixed" => "0.00",
        "Percent" => "0.00%",
        "Short Date" => "m/d/yyyy",
        "Medium Date" => "d-mmm-yy",
        "Long Date" => "dddd, mmmm d, yyyy",
        "Short Time" => "h:mm",
        "Medium Time" => "h:mm AM/PM",
        "Long Time" => "h:mm:ss AM/PM",
        other => other,
    };
    Some(code.to_string())
}

/// Google Sheets' data-sheets-numberformat: JSON whose "2" is the pattern.
fn sheets_number_format(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let pattern = v.get("2")?.as_str()?.trim();
    (!pattern.is_empty()).then(|| pattern.to_string())
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest[..rest.len().min(12)].find(';');
        let decoded = end.and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => name
                    .strip_prefix("#x")
                    .or_else(|| name.strip_prefix("#X"))
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                    .and_then(char::from_u32),
            };
            c.map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// "a: b; c: d" as (lowercased name, value) pairs. A ';' inside quotes stays
/// in its value (an Excel format code's sections: "0.00;[Red]-0.00").
fn declarations(css: &str) -> Vec<(String, String)> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut quote: Option<char> = None;
    for (i, c) in css.char_indices() {
        match (quote, c) {
            (None, '"' | '\'') => quote = Some(c),
            (Some(q), c) if c == q => quote = None,
            (None, ';') => {
                parts.push(&css[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    parts.push(&css[start..]);
    parts
        .into_iter()
        .filter_map(|d| {
            let (name, value) = d.split_once(':')?;
            Some((name.trim().to_ascii_lowercase(), value.trim().to_string()))
        })
        .collect()
}

/// The <style> blocks' rules by selector ("td", ".xl65", "td.xl65").
fn style_rules(html: &str) -> HashMap<String, Vec<(String, String)>> {
    let mut rules: HashMap<String, Vec<(String, String)>> = HashMap::new();
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(open) = lower[from..].find("<style").map(|i| i + from) {
        let Some(body) = lower[open..].find('>').map(|i| open + i + 1) else { break };
        let close = lower[body..].find("</style").map(|i| i + body).unwrap_or(html.len());
        let mut css = html[body..close].replace("<!--", "").replace("-->", "");
        while let Some(a) = css.find("/*") {
            let b = css[a..].find("*/").map(|i| a + i + 2).unwrap_or(css.len());
            css.replace_range(a..b, "");
        }
        for rule in css.split('}') {
            if let Some((selectors, body)) = rule.split_once('{') {
                let decls = declarations(body);
                for sel in selectors.split(',') {
                    let sel = sel.trim().to_ascii_lowercase();
                    if !sel.is_empty() {
                        rules.entry(sel).or_default().extend(decls.iter().cloned());
                    }
                }
            }
        }
        from = close;
    }
    rules
}

struct Tag<'a> {
    name: String,
    end: bool,
    attrs: Vec<(String, &'a str)>,
}

impl Tag<'_> {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(n, _)| n == name).map(|(_, v)| *v)
    }
}

/// The tag at `html[start]` ('<'), and the index past its '>'.
fn read_tag(html: &str, start: usize) -> Option<(Tag<'_>, usize)> {
    let bytes = html.as_bytes();
    let mut i = start + 1;
    if html[i..].starts_with("!--") {
        let end = html[i..].find("-->").map(|e| i + e + 3).unwrap_or(html.len());
        return Some((Tag { name: "!--".into(), end: false, attrs: Vec::new() }, end));
    }
    let end = bytes.get(i) == Some(&b'/');
    if end {
        i += 1;
    }
    let name_start = i;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-' || bytes[i] == b':') {
        i += 1;
    }
    if i == name_start {
        return None;
    }
    let name = html[name_start..i].to_ascii_lowercase();
    let mut attrs = Vec::new();
    loop {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            return Some((Tag { name, end, attrs }, i));
        }
        if bytes[i] == b'>' {
            return Some((Tag { name, end, attrs }, i + 1));
        }
        let an = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' && bytes[i] != b'>' {
            i += 1;
        }
        let attr_name = html[an..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = "";
        if bytes.get(i) == Some(&b'=') {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            match bytes.get(i) {
                Some(&q) if q == b'"' || q == b'\'' => {
                    let vs = i + 1;
                    let ve = html[vs..].find(q as char).map(|e| vs + e).unwrap_or(html.len());
                    value = &html[vs..ve];
                    i = (ve + 1).min(html.len());
                }
                _ => {
                    let vs = i;
                    while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                        i += 1;
                    }
                    value = &html[vs..i];
                }
            }
        }
        attrs.push((attr_name, value));
    }
}

struct OpenCell {
    text: String,
    look: CellLook,
    span: usize,
    row_span: usize,
    /// The inline tags open inside the cell (<b>, <font>, <span style>...)
    /// and what each says.
    inline: Vec<(String, CellLook)>,
    /// Each piece of text: its visible characters and the inline look over it.
    runs: Vec<(usize, CellLook)>,
}

impl CellLook {
    /// `other`'s settings over this one's.
    fn overlay(&mut self, other: &CellLook) {
        macro_rules! take {
            ($($f:ident),*) => { $(if other.$f.is_some() { self.$f = other.$f.clone(); })* };
        }
        take!(bold, italic, underline, strike, color, fill, num_fmt, horizontal, vertical, wrap, code, link);
    }

    /// The settings a run of text can carry.
    fn run_look(&self) -> RunLook {
        RunLook {
            bold: self.bold,
            italic: self.italic,
            underline: self.underline,
            strike: self.strike,
            color: self.color.clone(),
            code: self.code,
            link: self.link.clone(),
        }
    }

    /// What every run of visible text agrees on, for the whole cell: a style
    /// that covers only part of the text ("partly bold") is left to the
    /// cell's runs (#1088), and the cell itself reads plain.
    fn common(runs: &[(usize, CellLook)]) -> CellLook {
        let mut out = CellLook::default();
        let seen: Vec<&CellLook> = runs.iter().filter(|(n, _)| *n > 0).map(|(_, l)| l).collect();
        let Some(first) = seen.first() else { return out };
        macro_rules! agree {
            ($($f:ident),*) => { $(if first.$f.is_some() && seen.iter().all(|l| l.$f == first.$f) { out.$f = first.$f.clone(); })* };
        }
        agree!(bold, italic, underline, strike, color, fill, num_fmt, horizontal, vertical, wrap);
        out
    }
}

/// The first <table>: its cells row by row, and the widths and heights its
/// markup gives. No rows when there is none.
pub fn parse_table(html: &str) -> HtmlTable {
    let rules = style_rules(html);
    let rule = |sel: &str| rules.get(sel).cloned().unwrap_or_default();
    let mut rows: Vec<Vec<HtmlCell>> = Vec::new();
    let mut heights: Vec<Option<f64>> = Vec::new();
    // <col width> (Excel, Sheets); else the first row's cell sizes (Numbers).
    let mut col_widths: Vec<Option<f64>> = Vec::new();
    let mut cell_widths: Vec<Option<f64>> = Vec::new();
    let mut row: Option<Vec<HtmlCell>> = None;
    let mut row_height: Option<f64> = None;
    let mut cell: Option<OpenCell> = None;
    // Per column, the row a rowspan above occupies it until (exclusive), and
    // the spanning cells found.
    let mut occupied: Vec<usize> = Vec::new();
    let mut merges: Vec<(usize, usize, usize, usize)> = Vec::new();
    let mut depth = 0; // tables open; only depth 1 is read
    let mut done = false;
    let mut skip_until: Option<&str> = None; // inside <style> / <script>
    let mut i = 0;

    fn pad(r: &mut Vec<HtmlCell>) {
        r.push(HtmlCell { text: String::new(), look: CellLook::default(), runs: None });
    }
    // `at`: the row's index in the table, for the spans above it.
    fn close_cell(cell: &mut Option<OpenCell>, row: &mut Option<Vec<HtmlCell>>, at: usize, occupied: &mut Vec<usize>, merges: &mut Vec<(usize, usize, usize, usize)>) {
        if let Some(mut c) = cell.take() {
            let inline = CellLook::common(&c.runs);
            c.look.overlay(&inline);
            let text = c
                .text
                .split('\n')
                .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
                .collect::<Vec<_>>()
                .join("\n")
                .trim_matches('\n')
                .to_string();
            let pieces: Vec<(usize, RunLook)> = c.runs.iter().map(|(n, l)| (*n, l.run_look())).collect();
            let runs = crate::runs::from_pieces(&text, &pieces, &c.look.run_look());
            let r = row.get_or_insert_with(Vec::new);
            // Past the columns a cell above still spans.
            while occupied.get(r.len()).is_some_and(|&until| until > at) {
                pad(r);
            }
            let column = r.len();
            r.push(HtmlCell { text, look: c.look, runs });
            for _ in 1..c.span {
                pad(r);
            }
            if c.row_span > 1 {
                if occupied.len() < column + c.span {
                    occupied.resize(column + c.span, 0);
                }
                for until in &mut occupied[column..column + c.span] {
                    *until = (*until).max(at + c.row_span);
                }
            }
            if c.span > 1 || c.row_span > 1 {
                merges.push((at, column, c.row_span, c.span));
            }
        }
    }
    let close_row = |row: &mut Option<Vec<HtmlCell>>, height: &mut Option<f64>, rows: &mut Vec<Vec<HtmlCell>>, heights: &mut Vec<Option<f64>>, occupied: &[usize]| {
        if let Some(mut r) = row.take() {
            // The columns a cell above spans past this row's last cell (a row
            // a span covers whole has none of its own).
            let at = rows.len();
            if let Some(last) = occupied.iter().rposition(|&until| until > at) {
                while r.len() <= last {
                    pad(&mut r);
                }
            }
            if !r.is_empty() {
                rows.push(r);
                heights.push(*height);
            }
        }
        *height = None;
    };

    while i < html.len() && !done {
        let next = html[i..].find('<').map(|n| i + n).unwrap_or(html.len());
        if next > i {
            if let (Some(c), None, 1) = (cell.as_mut(), skip_until, depth) {
                // A newline in the source is whitespace, as in a browser
                // (Numbers writes one around each <p>); <br> and a closing
                // </p> or </div> are the cell's line breaks.
                let raw = html[i..next].replace(['\r', '\n', '\t'], " ");
                let text = decode_entities(&raw);
                let mut over = CellLook::default();
                for (_, l) in &c.inline {
                    over.overlay(l);
                }
                c.runs.push((text.chars().filter(|ch| !ch.is_whitespace()).count(), over));
                c.text.push_str(&text);
            }
        }
        if next >= html.len() {
            break;
        }
        let Some((tag, after)) = read_tag(html, next) else {
            if let Some(c) = cell.as_mut() {
                c.text.push('<');
            }
            i = next + 1;
            continue;
        };
        i = after;
        if let Some(until) = skip_until {
            if tag.end && tag.name == until {
                skip_until = None;
            }
            continue;
        }
        let inline = || declarations(&decode_entities(tag.attr("style").unwrap_or("")));
        match (tag.name.as_str(), tag.end) {
            ("style", false) => skip_until = Some("style"),
            ("script", false) => skip_until = Some("script"),
            ("table", false) => depth += 1,
            ("table", true) => {
                depth -= 1;
                if depth == 0 {
                    close_cell(&mut cell, &mut row, rows.len(), &mut occupied, &mut merges);
                    close_row(&mut row, &mut row_height, &mut rows, &mut heights, &occupied);
                    done = true;
                }
            }
            _ if depth != 1 => {}
            ("col", false) => {
                let span = tag.attr("span").and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(1).clamp(1, 1000);
                let width = box_size(&inline(), tag.attr("width"), true);
                col_widths.extend(std::iter::repeat_n(width, span));
            }
            ("tr", false) | ("tr", true) => {
                close_cell(&mut cell, &mut row, rows.len(), &mut occupied, &mut merges);
                close_row(&mut row, &mut row_height, &mut rows, &mut heights, &occupied);
                if !tag.end {
                    row = Some(Vec::new());
                    row_height = box_size(&inline(), tag.attr("height"), false);
                }
            }
            ("td", false) | ("th", false) => {
                close_cell(&mut cell, &mut row, rows.len(), &mut occupied, &mut merges);
                let mut look = CellLook::default();
                if tag.name == "th" {
                    look.bold = Some(true);
                    look.horizontal = Some(HorizontalAlignment::Center);
                }
                look.take_css(&rule("td"));
                look.take_css(&rule(&tag.name));
                // The attributes (Excel's align, Numbers' valign), then CSS.
                if let Some(h) = tag.attr("align").and_then(horizontal) {
                    look.horizontal = Some(h);
                }
                if let Some(v) = tag.attr("valign").and_then(vertical) {
                    look.vertical = Some(v);
                }
                let mut decls = Vec::new();
                for class in tag.attr("class").unwrap_or("").split_whitespace() {
                    let class = class.to_ascii_lowercase();
                    decls.extend(rule(&format!(".{class}")));
                    decls.extend(rule(&format!("{}.{class}", tag.name)));
                }
                decls.extend(inline());
                look.take_css(&decls);
                if let Some(f) = tag.attr("data-sheets-numberformat").and_then(|j| sheets_number_format(&decode_entities(j))) {
                    look.num_fmt = Some(f);
                }
                let span = tag.attr("colspan").and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(1).clamp(1, 1000);
                if rows.is_empty() {
                    // A spanning cell's width is not one column's.
                    let width = if span == 1 { box_size(&decls, tag.attr("width"), true) } else { None };
                    cell_widths.extend(std::iter::repeat_n(width, span));
                }
                let row_span = tag.attr("rowspan").and_then(|s| s.trim().parse::<usize>().ok()).unwrap_or(1).clamp(1, 1000);
                // A spanning cell's height is not one row's.
                if let Some(h) = box_size(&decls, tag.attr("height"), false).filter(|_| row_span == 1) {
                    row_height = Some(row_height.map_or(h, |r| r.max(h)));
                }
                cell = Some(OpenCell { text: String::new(), look, span, row_span, inline: Vec::new(), runs: Vec::new() });
            }
            ("td", true) | ("th", true) => close_cell(&mut cell, &mut row, rows.len(), &mut occupied, &mut merges),
            (name, end) => {
                let Some(c) = cell.as_mut() else { continue };
                const INLINE: [&str; 12] = ["b", "strong", "i", "em", "u", "s", "strike", "del", "font", "span", "a", "code"];
                if end && INLINE.contains(&name) {
                    // Close the innermost open tag of this name.
                    if let Some(at) = c.inline.iter().rposition(|(n, _)| n == name) {
                        c.inline.truncate(at);
                    }
                    continue;
                }
                let mut style = CellLook::default();
                match name {
                    "b" | "strong" => style.bold = Some(true),
                    "i" | "em" => style.italic = Some(true),
                    "u" => style.underline = Some(true),
                    "s" | "strike" | "del" => style.strike = Some(true),
                    // Numbers writes both a color attribute and a style.
                    "font" => {
                        style.take_css(&inline());
                        if let Some(col) = tag.attr("color").and_then(colour).filter(|c| c != "#000000") {
                            style.color = Some(col);
                        }
                    }
                    "span" => style.take_css(&inline()),
                    "code" => style.code = Some(true),
                    // A web address or mail link; the rest (script, an
                    // anchor in the page) stays plain text.
                    "a" => {
                        style.take_css(&inline());
                        style.link = tag.attr("href").map(|h| decode_entities(h.trim())).filter(|h| crate::runs::openable(h).is_some());
                    }
                    _ => {}
                }
                if INLINE.contains(&name) {
                    c.inline.push((name.to_string(), style));
                    continue;
                }
                match name {
                    "br" => c.text.push('\n'),
                    "p" | "div" if end && !c.text.is_empty() => c.text.push('\n'),
                    _ if end => {}
                    // Numbers aligns a cell's text on its <p>.
                    "p" | "div" => {
                        if let Some(h) = tag.attr("align").and_then(horizontal) {
                            c.look.horizontal = Some(h);
                        }
                        c.look.take_css(&inline().into_iter().filter(|(n, _)| n == "text-align").collect::<Vec<_>>());
                    }
                    _ => {}
                }
            }
        }
    }
    close_cell(&mut cell, &mut row, rows.len(), &mut occupied, &mut merges);
    close_row(&mut row, &mut row_height, &mut rows, &mut heights, &occupied);
    let columns = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let mut widths = if col_widths.iter().any(Option::is_some) { col_widths } else { cell_widths };
    widths.resize(columns, None);
    HtmlTable { rows, widths, heights, merges }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(rows: &[Vec<HtmlCell>]) -> Vec<Vec<&str>> {
        rows.iter().map(|r| r.iter().map(|c| c.text.as_str()).collect()).collect()
    }

    #[test]
    fn excel_classes_and_number_formats() {
        let html = "<html><head><style><!--\ntd {color:windowtext; font-weight:400;}\n.xl65 {font-weight:700; background:yellow; mso-pattern:black none;}\n.xl66 {mso-number-format:\"\\0022$\\0022\\#\\,\\#\\#0\\.00\"; color:red;}\n--></style></head><body><table><tr><td class=xl65>Item</td><td class=xl65>Price</td></tr><tr><td>Ink</td><td class=xl66 align=right x:num=\"4.5\">$4.50</td></tr></table></body></html>";
        let rows = parse_table(html).rows;
        assert_eq!(texts(&rows), vec![vec!["Item", "Price"], vec!["Ink", "$4.50"]]);
        assert_eq!(rows[0][0].look.bold, Some(true));
        assert_eq!(rows[0][0].look.fill.as_deref(), Some("#FFFF00"));
        assert_eq!(rows[1][0].look.bold, Some(false));
        assert_eq!(rows[1][0].look.color, None);
        assert_eq!(rows[1][1].look.color.as_deref(), Some("#FF0000"));
        assert_eq!(rows[1][1].look.num_fmt.as_deref(), Some("\"$\"#,##0.00"));
    }

    #[test]
    fn sheets_inline_styles_and_formats() {
        let html = "<meta charset=\"utf-8\"><google-sheets-html-origin><style type=\"text/css\"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style><table><tbody><tr><td style=\"font-weight:bold;background-color:#d9ead3;\">Shot</td><td style=\"font-style:italic;text-decoration:underline line-through;color:#1155cc;\">Note</td></tr><tr><td>A</td><td data-sheets-value=\"{&quot;1&quot;:3,&quot;3&quot;:0.25}\" data-sheets-numberformat=\"{&quot;1&quot;:3,&quot;2&quot;:&quot;0.0%&quot;,&quot;3&quot;:1}\">25.0%</td></tr><tr><td>two<br>lines</td><td>x &amp; y</td></tr></tbody></table>";
        let rows = parse_table(html).rows;
        assert_eq!(texts(&rows), vec![vec!["Shot", "Note"], vec!["A", "25.0%"], vec!["two\nlines", "x & y"]]);
        assert_eq!((rows[0][0].look.bold, rows[0][0].look.fill.as_deref()), (Some(true), Some("#D9EAD3")));
        let note = &rows[0][1].look;
        assert_eq!((note.italic, note.underline, note.strike, note.color.as_deref()), (Some(true), Some(true), Some(true), Some("#1155CC")));
        assert_eq!(rows[1][1].look.num_fmt.as_deref(), Some("0.0%"));
    }

    #[test]
    fn browser_tags_th_colspan_and_white_ground() {
        let html = "<table><tr><th>Name</th><th>Qty</th></tr><tr><td colspan=\"2\" style=\"background-color: rgb(255, 255, 255)\"><b>Total</b> <font color=\"#00ff00\">5</font></td></tr><tr><td><table><tr><td>nested</td></tr></table>outer</td><td>2</td></tr></table>";
        let rows = parse_table(html).rows;
        assert_eq!(texts(&rows), vec![vec!["Name", "Qty"], vec!["Total 5", ""], vec!["outer", "2"]]);
        assert_eq!(rows[0][0].look.bold, Some(true));
        // Bold on "Total" and green on "5" each cover part of the cell: plain.
        let total = &rows[1][0].look;
        assert_eq!((total.bold, total.color.as_deref(), total.fill.as_deref()), (None, None, None));
    }

    #[test]
    fn merged_cells_span_columns_and_rows() {
        // Excel's merged B1:C2 (colspan and rowspan on one td, the next row
        // writing only the cells past it), and Sheets' merged A3:A5 (a
        // rowspan, then rows that start one column in).
        let excel = "<table><tr height=20><td>a</td><td colspan=2 rowspan=2 height=40 class=xl65>Big</td><td>d</td></tr><tr height=20><td>e</td><td>h</td></tr><tr><td>i</td><td>j</td></tr></table>";
        let t = parse_table(excel);
        assert_eq!(texts(&t.rows), vec![vec!["a", "Big", "", "d"], vec!["e", "", "", "h"], vec!["i", "j"]]);
        assert_eq!(t.merges, vec![(0, 1, 2, 2)]);
        // The spanning cell's height is two rows', not the first row's.
        assert_eq!(t.heights, vec![Some(20.0), Some(20.0), None]);
        let sheets = "<table><tbody><tr><td>top</td><td>x</td></tr><tr><td rowspan=\"3\" style=\"vertical-align:middle\">tall</td><td>1</td></tr><tr><td>2</td></tr><tr><td>3</td></tr></tbody></table>";
        let t = parse_table(sheets);
        assert_eq!(texts(&t.rows), vec![vec!["top", "x"], vec!["tall", "1"], vec!["", "2"], vec!["", "3"]]);
        assert_eq!(t.merges, vec![(1, 0, 3, 1)]);
        // A row the span covers whole still counts, and a span at the end.
        let covered = "<table><tr><td>a</td><td rowspan=3>b</td></tr><tr></tr><tr><td>c</td></tr></table>";
        let t = parse_table(covered);
        assert_eq!(texts(&t.rows), vec![vec!["a", "b"], vec!["", ""], vec!["c", ""]]);
        assert_eq!(t.merges, vec![(0, 1, 3, 1)]);
    }

    #[test]
    fn numbers_paragraphs_fonts_and_fills() {
        // Numbers 14's public.html: each cell a <p> on its own source line,
        // the look inline (td background, <font color>, <b>).
        let td = |style: &str, inner: &str| {
            format!("<td valign=\"top\" style=\"width: 89.0px; {style}border-style: solid; padding: 4.0px 4.0px 4.0px 4.0px\">\n<p style=\"margin: 0.0px 0.0px 0.0px 0.0px; -webkit-hyphens: auto\"><font face=\"Helvetica Neue\" size=\"2\" color=\"#000000\" style=\"font: 10.0px 'Helvetica Neue'; font-variant-ligatures: common-ligatures; color: #000000\">{inner}</font></p>\n</td>\n")
        };
        let html = format!(
            "<table cellspacing=\"0\" cellpadding=\"0\" style=\"border-collapse: collapse\">\n<tbody>\n<tr>\n{}{}{}</tr>\n</tbody>\n</table>",
            td("background-color: #7aff3e; ", "abc"),
            td("", "<b>ggg</b><b></b>"),
            td("", "two\nwords<br>next"),
        );
        let rows = parse_table(&html).rows;
        assert_eq!(texts(&rows), vec![vec!["abc", "ggg", "two words\nnext"]]);
        assert_eq!((rows[0][0].look.fill.as_deref(), rows[0][0].look.color.as_deref(), rows[0][0].look.bold), (Some("#7AFF3E"), None, None));
        assert_eq!(rows[0][1].look.bold, Some(true));
    }

    #[test]
    fn sizes_and_alignment() {
        // Excel: <col span>, a sized row (height attr and pt style), classes over the td rule.
        let excel = "<style>td {text-align:general; vertical-align:bottom; white-space:nowrap;}\n.xl70 {text-align:center; vertical-align:middle; white-space:normal;}</style><table><col width=68 span=2 style='width:51pt'><col width=120><tr height=40 style='mso-height-source:userset;height:30.0pt'><td class=xl70>a</td><td align=right>5</td><td>x</td></tr><tr height=19><td>b</td></tr></table>";
        let t = parse_table(excel);
        assert_eq!(t.widths, vec![Some(68.0), Some(68.0), Some(120.0)]);
        assert_eq!(t.heights, vec![Some(40.0), Some(19.0)]);
        let a = &t.rows[0][0].look;
        assert_eq!((a.horizontal.clone(), a.vertical.clone(), a.wrap), (Some(HorizontalAlignment::Center), Some(VerticalAlignment::Center), Some(true)));
        assert_eq!(t.rows[0][1].look.horizontal, Some(HorizontalAlignment::Right));
        // Excel's defaults alone store no alignment.
        let mut style = Style::default();
        t.rows[0][2].look.apply(&mut style);
        assert_eq!(style.alignment, None);
        // Numbers: the first row's cell width plus padding; a spanning cell gives none.
        let numbers = "<table><tr><td valign=\"top\" style=\"width: 89.0px; height: 11.0px; padding: 4.0px 4.0px 4.0px 4.0px\"><p style=\"text-align: right\">1</p></td><td colspan=\"2\" style=\"width: 200px\">w</td></tr></table>";
        let t = parse_table(numbers);
        assert_eq!(t.widths, vec![Some(97.0), None, None]);
        assert_eq!(t.heights, vec![Some(19.0)]);
        assert_eq!((t.rows[0][0].look.horizontal.clone(), t.rows[0][0].look.vertical.clone()), (Some(HorizontalAlignment::Right), Some(VerticalAlignment::Top)));
    }

    #[test]
    fn partly_styled_text_stays_plain() {
        let html = "<table><tr><td>The <b>bold</b> part</td><td><b>all</b> <b>bold</b></td><td><span style=\"color:#ff0000\">red</span> and <span style=\"font-weight:bold;color:#ff0000\">red</span></td><td><i><b>ab</b>cd</i></td></tr></table>";
        let rows = parse_table(html).rows;
        let l = |c: usize| &rows[0][c].look;
        assert_eq!((l(0).bold, l(1).bold), (None, Some(true)));
        assert_eq!((l(2).color.as_deref(), l(2).bold), (None, None));
        assert_eq!((l(3).italic, l(3).bold), (Some(true), None));
    }

    #[test]
    fn partly_styled_text_keeps_its_runs() {
        let html = "<table><tr><td>The <b>bold</b> part</td><td><b>all</b> <b>bold</b></td><td><span style=\"color:#ff0000\">red</span> and blue</td><td><i><b>ab</b>cd</i></td></tr></table>";
        let rows = parse_table(html).rows;
        let runs = |c: usize| {
            let cell = &rows[0][c];
            cell.runs.as_ref().map(|r| r.runs.iter().map(|x| (&cell.text[x.start..x.end], x.look.clone())).collect::<Vec<_>>()).unwrap_or_default()
        };
        let bold = RunLook { bold: Some(true), ..RunLook::default() };
        // "The <b>bold</b> part": "bold " (the space goes with it).
        assert_eq!(runs(0), vec![("bold ", bold.clone())]);
        // All bold: the cell is bold, no runs.
        assert_eq!(runs(1), vec![]);
        assert_eq!(runs(2), vec![("red ", RunLook { color: Some("#FF0000".to_string()), ..RunLook::default() })]);
        // Italic all through (the cell's), bold in part.
        assert_eq!(runs(3), vec![("ab", bold)]);
    }

    #[test]
    fn no_table_is_empty() {
        assert!(parse_table("<p>just a note</p>").rows.is_empty());
        assert!(parse_table("<img src=\"cat.png\">").rows.is_empty());
    }
}
