//! A cell's rich text as markdown, for the cell editor: the
//! editor shows the raw text, the grid draws it. The runs (runs.rs) stay the
//! storage, so formulas, sorting and other apps see the plain text; this
//! module turns a cell's text and runs into the markdown the editor shows
//! (`write`), and the editor's text back into text and runs (`parse`).
//!
//! The marks: **bold**, *italic* or _italic_, ~~strike~~, <u>underline</u>
//! (markdown has none; GitHub, Obsidian and Typora read the tag), `code`,
//! [text](url), and "- " at a line's start for a bullet ("• "). Emphasis
//! follows CommonMark, except that a single * never opens or closes inside a
//! word (as _ already does not), so 2*3*4, a lone * and snake_case stay
//! plain. A backslash escapes a mark.
//!
//! What markdown cannot say (a colour, an explicit "not bold", italic inside
//! a word) is left out of the editor's text and carried through the edit by
//! the text diff instead (runs::through_edit), as the runs always were.

use crate::runs::{normalize, CellRuns, Run, RunLook};

/// The bullet a line's "- " draws as, and writes back as.
const BULLET: &str = "\u{2022} ";

/// The look markdown can say, from a run's: the rest is dropped.
fn said(look: &RunLook) -> RunLook {
    RunLook {
        bold: look.bold.filter(|&b| b),
        italic: look.italic.filter(|&b| b),
        underline: look.underline.filter(|&b| b),
        strike: look.strike.filter(|&b| b),
        code: look.code.filter(|&b| b),
        link: look.link.clone(),
        color: None,
    }
}

/// The look markdown cannot say, from a run's.
fn unsaid(look: &RunLook) -> RunLook {
    RunLook {
        bold: look.bold.filter(|&b| !b),
        italic: look.italic.filter(|&b| !b),
        underline: look.underline.filter(|&b| !b),
        strike: look.strike.filter(|&b| !b),
        code: look.code.filter(|&b| !b),
        link: None,
        color: look.color.clone(),
    }
}

/// `top` over `base`: each setting `top` gives wins.
fn over(base: &RunLook, top: &RunLook) -> RunLook {
    RunLook {
        bold: top.bold.or(base.bold),
        italic: top.italic.or(base.italic),
        underline: top.underline.or(base.underline),
        strike: top.strike.or(base.strike),
        code: top.code.or(base.code),
        link: top.link.clone().or_else(|| base.link.clone()),
        color: top.color.clone().or_else(|| base.color.clone()),
    }
}

/// Two sets of runs over one text, `top`'s settings over `base`'s.
pub fn overlay(text: &str, base: &[Run], top: &[Run]) -> Option<CellRuns> {
    let mut cuts: Vec<usize> = vec![0, text.len()];
    for r in base.iter().chain(top) {
        cuts.push(r.start.min(text.len()));
        cuts.push(r.end.min(text.len()));
    }
    cuts.sort_unstable();
    cuts.dedup();
    let at = |runs: &[Run], i: usize| runs.iter().find(|r| r.start <= i && i < r.end).map(|r| r.look.clone()).unwrap_or_default();
    let runs = cuts
        .windows(2)
        .map(|w| Run { start: w[0], end: w[1], look: over(&at(base, w[0]), &at(top, w[0])) })
        .collect();
    normalize(text, runs)
}

/// Splits a cell's runs into what markdown says and what it cannot. Bold,
/// italic and strike leave the spaces at a run's edges (a paste gives a
/// run the space after it, and "**bold **" is no mark): a space looks the
/// same bold or not.
pub fn split(text: &str, runs: &[Run]) -> (Vec<Run>, Vec<Run>) {
    let mut said_runs = Vec::new();
    for r in runs {
        let look = said(&r.look);
        let body = &text[r.start..r.end];
        let start = r.start + (body.len() - body.trim_start().len());
        let end = (r.end - (body.len() - body.trim_end().len())).max(start);
        let edge = RunLook { bold: None, italic: None, strike: None, ..look.clone() };
        said_runs.push(Run { start: r.start, end: start, look: edge.clone() });
        said_runs.push(Run { start, end, look });
        said_runs.push(Run { start: end, end: r.end, look: edge });
    }
    let unsaid_runs = runs.iter().map(|r| Run { start: r.start, end: r.end, look: unsaid(&r.look) }).collect();
    let tidy = |runs: Vec<Run>| normalize(text, runs).map(|c| c.runs).unwrap_or_default();
    (tidy(said_runs), tidy(unsaid_runs))
}

// Parsing.

#[derive(Clone, Debug)]
enum Tok {
    Text { text: String, look: RunLook },
    Delim { ch: char, count: usize, orig: usize, open: bool, close: bool, look: RunLook },
}

fn is_punct(c: char) -> bool {
    c.is_ascii_punctuation() || (!c.is_alphanumeric() && !c.is_whitespace() && !c.is_control())
}

/// The editor's text as the cell's text and the runs its marks make.
pub fn parse(md: &str) -> (String, Vec<Run>) {
    let mut toks = Vec::new();
    // Bullets first: "- " at a line's start.
    let lines: Vec<String> = md
        .split('\n')
        .map(|l| match l.strip_prefix("- ") {
            Some(rest) => format!("{BULLET}{rest}"),
            None => l.to_string(),
        })
        .collect();
    inline(&lines.join("\n"), &RunLook::default(), &mut toks);
    let mut text = String::new();
    let mut runs = Vec::new();
    for t in toks {
        let (piece, look) = match t {
            Tok::Text { text, look } => (text, look),
            Tok::Delim { ch, count, look, .. } => (ch.to_string().repeat(count), look),
        };
        let start = text.len();
        text.push_str(&piece);
        if !look.is_plain() && text.len() > start {
            runs.push(Run { start, end: text.len(), look });
        }
    }
    let runs = normalize(&text, runs).map(|c| c.runs).unwrap_or_default();
    (text, runs)
}

/// One level of inline markdown into tokens, every text carrying `base`:
/// escapes, code spans, links and <u> are read here (links and <u> parse
/// their insides at a level of their own), then emphasis.
fn inline(s: &str, base: &RunLook, out: &mut Vec<Tok>) {
    let start = out.len();
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    let char_at = |k: usize| chars.get(k).map(|&(_, c)| c);
    let mut plain = String::new();
    let flush = |plain: &mut String, out: &mut Vec<Tok>| {
        if !plain.is_empty() {
            out.push(Tok::Text { text: std::mem::take(plain), look: base.clone() });
        }
    };
    let mut k = 0;
    while k < chars.len() {
        let (i, c) = chars[k];
        // An escaped mark is itself.
        if c == '\\' {
            if let Some(n) = char_at(k + 1).filter(|n| n.is_ascii_punctuation()) {
                plain.push(n);
                k += 2;
                continue;
            }
        }
        // A code span: as many backticks close it as opened it.
        if c == '`' {
            let run = chars[k..].iter().take_while(|&&(_, x)| x == '`').count();
            let after = k + run;
            let mut j = after;
            let mut found = None;
            while j < chars.len() {
                if chars[j].1 == '`' {
                    let n = chars[j..].iter().take_while(|&&(_, x)| x == '`').count();
                    if n == run {
                        found = Some(j);
                        break;
                    }
                    j += n;
                } else {
                    j += 1;
                }
            }
            if let Some(end) = found.filter(|&e| e > after) {
                flush(&mut plain, out);
                let body: String = chars[after..end].iter().map(|&(_, x)| x).collect();
                out.push(Tok::Text { text: body, look: over(base, &RunLook { code: Some(true), ..Default::default() }) });
                k = end + run;
                continue;
            }
            plain.extend(std::iter::repeat_n('`', run));
            k = after;
            continue;
        }
        // <u>...</u>, nested ones counted.
        if c == '<' && s[i..].to_ascii_lowercase().starts_with("<u>") {
            if let Some(end) = closing_u(s, i + 3) {
                flush(&mut plain, out);
                inline(&s[i + 3..end], &over(base, &RunLook { underline: Some(true), ..Default::default() }), out);
                let next = end + 4;
                k = chars.iter().position(|&(x, _)| x >= next).unwrap_or(chars.len());
                continue;
            }
        }
        // [text](url).
        if c == '[' {
            if let Some((close, url, next)) = link_at(s, i) {
                flush(&mut plain, out);
                inline(&s[i + 1..close], &over(base, &RunLook { link: Some(url), ..Default::default() }), out);
                k = chars.iter().position(|&(x, _)| x >= next).unwrap_or(chars.len());
                continue;
            }
        }
        // A run of *, _ or ~: a delimiter for emphasis.
        if c == '*' || c == '_' || c == '~' {
            let count = chars[k..].iter().take_while(|&&(_, x)| x == c).count();
            let before = if k == 0 { None } else { Some(chars[k - 1].1) };
            let after = char_at(k + count);
            let ws = |x: Option<char>| x.is_none_or(|x| x.is_whitespace());
            let pu = |x: Option<char>| x.is_some_and(is_punct);
            let left = !ws(after) && (!pu(after) || ws(before) || pu(before));
            let right = !ws(before) && (!pu(before) || ws(after) || pu(after));
            let alnum = |x: Option<char>| x.is_some_and(|x| x.is_alphanumeric());
            let (open, close) = match c {
                '_' => (left && (!right || pu(before)), right && (!left || pu(after))),
                // A single * is not emphasis inside a word: 2*3*4 stays.
                '*' if count == 1 => (left && !alnum(before), right && !alnum(after)),
                // ~~ only.
                '~' if count != 2 => (false, false),
                _ => (left, right),
            };
            flush(&mut plain, out);
            out.push(Tok::Delim { ch: c, count, orig: count, open, close, look: base.clone() });
            k += count;
            continue;
        }
        plain.push(c);
        k += 1;
    }
    flush(&mut plain, out);
    emphasis(&mut out[start..]);
}

/// Where the </u> closing a <u> opened before `from` starts.
fn closing_u(s: &str, from: usize) -> Option<usize> {
    let lower = s.to_ascii_lowercase();
    let mut depth = 1;
    let mut at = from;
    while at < s.len() {
        let open = lower[at..].find("<u>").map(|n| at + n);
        let close = lower[at..].find("</u>").map(|n| at + n)?;
        match open {
            Some(o) if o < close => {
                depth += 1;
                at = o + 3;
            }
            _ => {
                depth -= 1;
                if depth == 0 {
                    return Some(close);
                }
                at = close + 4;
            }
        }
    }
    None
}

/// A link starting at the [ at `i`: where its ] is, its url, and the byte
/// after its ).
fn link_at(s: &str, i: usize) -> Option<(usize, String, usize)> {
    let b = s.as_bytes();
    let mut depth = 0;
    let mut j = i;
    let close = loop {
        match b.get(j)? {
            b'\\' => j += 1,
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    break j;
                }
            }
            _ => {}
        }
        j += 1;
    };
    if b.get(close + 1) != Some(&b'(') || close == i + 1 {
        return None;
    }
    let rest = &s[close + 2..];
    let end = rest.find(')')?;
    let url = &rest[..end];
    if url.is_empty() || url.chars().any(char::is_whitespace) {
        return None;
    }
    Some((close, url.to_string(), close + 2 + end + 1))
}

/// CommonMark's emphasis over one level's tokens: each closer takes the
/// nearest opener of its kind before it; what lies between takes the look.
fn emphasis(toks: &mut [Tok]) {
    let mut c = 0;
    while c < toks.len() {
        let Tok::Delim { ch, count, orig, close: true, .. } = toks[c].clone() else {
            c += 1;
            continue;
        };
        if count == 0 {
            c += 1;
            continue;
        }
        // The nearest opener of the same kind.
        let mut found = None;
        for o in (0..c).rev() {
            if let Tok::Delim { ch: oc, count: on, orig: oo, open: true, close: oclose, .. } = &toks[o] {
                if *oc != ch || *on == 0 {
                    continue;
                }
                // The rule of three (CommonMark): a run that can both open
                // and close does not pair with one whose lengths sum to a
                // multiple of 3, unless both are.
                let closer_opens = matches!(&toks[c], Tok::Delim { open: true, .. });
                if ch != '~' && (*oclose || closer_opens) && (oo + orig) % 3 == 0 && !(oo % 3 == 0 && orig % 3 == 0) {
                    continue;
                }
                found = Some(o);
                break;
            }
        }
        let Some(o) = found else {
            c += 1;
            continue;
        };
        let on = if let Tok::Delim { count, .. } = &toks[o] { *count } else { 0 };
        let used = if ch == '~' { 2 } else if on >= 2 && count >= 2 { 2 } else { 1 };
        let mark = match (ch, used) {
            ('~', _) => RunLook { strike: Some(true), ..Default::default() },
            (_, 2) => RunLook { bold: Some(true), ..Default::default() },
            _ => RunLook { italic: Some(true), ..Default::default() },
        };
        for t in &mut toks[o + 1..c] {
            match t {
                Tok::Text { look, .. } => *look = over(look, &mark),
                Tok::Delim { look, open, close, .. } => {
                    // Delimiters inside a pair stay literal.
                    *look = over(look, &mark);
                    *open = false;
                    *close = false;
                }
            }
        }
        if let Tok::Delim { count, .. } = &mut toks[o] {
            *count -= used;
        }
        if let Tok::Delim { count, .. } = &mut toks[c] {
            *count -= used;
        }
        // The closer may close another opener with what is left.
    }
}

// Writing.

/// The look of each byte range of `text` with its runs: the gaps plain.
fn pieces(text: &str, runs: &[Run]) -> Vec<(usize, usize, RunLook)> {
    let mut out = Vec::new();
    let mut at = 0;
    for r in runs {
        if r.start > at {
            out.push((at, r.start, RunLook::default()));
        }
        out.push((r.start, r.end, r.look.clone()));
        at = r.end;
    }
    if at < text.len() {
        out.push((at, text.len(), RunLook::default()));
    }
    out
}

/// The marks, outermost first, a look says.
#[derive(Clone, PartialEq, Debug)]
enum Mark {
    Link(String),
    Underline,
    Strike,
    Bold,
    Italic,
}

fn marks(look: &RunLook) -> Vec<Mark> {
    let mut out = Vec::new();
    if let Some(url) = &look.link {
        out.push(Mark::Link(url.clone()));
    }
    if look.underline == Some(true) {
        out.push(Mark::Underline);
    }
    if look.strike == Some(true) {
        out.push(Mark::Strike);
    }
    if look.bold == Some(true) {
        out.push(Mark::Bold);
    }
    if look.italic == Some(true) {
        out.push(Mark::Italic);
    }
    out
}

fn opener(m: &Mark) -> &'static str {
    match m {
        Mark::Link(_) => "[",
        Mark::Underline => "<u>",
        Mark::Strike => "~~",
        Mark::Bold => "**",
        Mark::Italic => "*",
    }
}

fn closer(m: &Mark) -> String {
    match m {
        Mark::Link(url) => format!("]({url})"),
        Mark::Underline => "</u>".to_string(),
        Mark::Strike => "~~".to_string(),
        Mark::Bold => "**".to_string(),
        Mark::Italic => "*".to_string(),
    }
}

/// Literal text as markdown: with `all`, every character a mark could take
/// is escaped; otherwise none (the caller checks the result reads back).
fn literal(text: &str, all: bool, line_start: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at_line_start = line_start;
    for c in text.chars() {
        if all && (matches!(c, '\\' | '*' | '_' | '~' | '`' | '[' | ']' | '<') || (c == '-' && at_line_start)) {
            out.push('\\');
        }
        out.push(c);
        at_line_start = c == '\n';
    }
    out
}

fn code_span(body: &str) -> String {
    // A fence longer than any run of backticks inside.
    let longest = body.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest + 1);
    format!("{fence}{body}{fence}")
}

/// One attempt at the markdown for `text` with `runs` (what markdown says).
fn emit(text: &str, runs: &[Run], escape_all: bool) -> String {
    let mut out = String::new();
    let mut open: Vec<Mark> = Vec::new();
    for (start, end, look) in pieces(text, runs) {
        let want = marks(&look);
        // Close down to the deepest mark both keep in place.
        let keep = open.iter().zip(&want).take_while(|(a, b)| a == b).count();
        while open.len() > keep {
            let m = open.pop().unwrap();
            out.push_str(&closer(&m));
        }
        for m in &want[keep..] {
            out.push_str(opener(m));
            open.push(m.clone());
        }
        let body = &text[start..end];
        if look.code == Some(true) {
            out.push_str(&code_span(body));
        } else {
            // Bullets back to "- ".
            let line_start = start == 0 || text[..start].ends_with('\n');
            let mut first = true;
            for (n, line) in body.split('\n').enumerate() {
                if n > 0 {
                    out.push('\n');
                }
                let at_start = if first { line_start } else { true };
                first = false;
                match line.strip_prefix(BULLET).filter(|_| at_start && open.is_empty()) {
                    Some(rest) => {
                        out.push_str("- ");
                        out.push_str(&literal(rest, escape_all, false));
                    }
                    None => out.push_str(&literal(line, escape_all, at_start)),
                }
            }
        }
    }
    while let Some(m) = open.pop() {
        out.push_str(&closer(&m));
    }
    out
}

/// The markdown the editor shows for a cell's text and runs, and the runs
/// it leaves out (what markdown cannot say, or could not say here), which
/// an edit carries through by the text diff. Reading the markdown back
/// (`parse`) always gives `text` and the runs it kept.
pub fn write(text: &str, runs: &[Run]) -> (String, Vec<Run>) {
    let (mut said_runs, mut unsaid_runs) = split(text, runs);
    // Markdown that reads back as `text` with `runs`: as few escapes as
    // that takes, else every escape.
    let reads_back = |runs: &[Run]| {
        [false, true].into_iter().find_map(|all| {
            let md = emit(text, runs, all);
            let (back, back_runs) = parse(&md);
            (back == text && back_runs == runs).then_some(md)
        })
    };
    loop {
        if let Some(md) = reads_back(&said_runs) {
            return (md, unsaid_runs);
        }
        // A run markdown cannot say here (italic inside a word, a mark
        // pressed against another): leave it to the diff, and try again.
        let Some(drop) = (0..said_runs.len()).rev().find(|&i| {
            let mut fewer = said_runs.clone();
            fewer.remove(i);
            reads_back(&fewer).is_some()
        }) else {
            break;
        };
        let gone = said_runs.remove(drop);
        unsaid_runs = overlay(text, &unsaid_runs, &[gone]).map(|c| c.runs).unwrap_or_default();
    }
    // Nothing reads back: the text escaped, every run left to the diff.
    let all_runs = overlay(text, &unsaid_runs, &said_runs).map(|c| c.runs).unwrap_or_default();
    (emit(text, &[], true), all_runs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn look(f: impl FnOnce(&mut RunLook)) -> RunLook {
        let mut l = RunLook::default();
        f(&mut l);
        l
    }

    fn bold() -> RunLook {
        look(|l| l.bold = Some(true))
    }

    /// (text, [(run text, kind)]) for a compact check.
    fn read(md: &str) -> (String, Vec<(String, String)>) {
        let (text, runs) = parse(md);
        let named = runs
            .iter()
            .map(|r| {
                let l = &r.look;
                let mut k = String::new();
                if l.bold == Some(true) {
                    k.push('b');
                }
                if l.italic == Some(true) {
                    k.push('i');
                }
                if l.underline == Some(true) {
                    k.push('u');
                }
                if l.strike == Some(true) {
                    k.push('s');
                }
                if l.code == Some(true) {
                    k.push('c');
                }
                if let Some(u) = &l.link {
                    k.push_str(&format!("@{u}"));
                }
                (text[r.start..r.end].to_string(), k)
            })
            .collect();
        (text, named)
    }

    fn r(t: &str, k: &str) -> (String, String) {
        (t.to_string(), k.to_string())
    }

    #[test]
    fn the_marks() {
        assert_eq!(read("The **bold** part"), ("The bold part".into(), vec![r("bold", "b")]));
        assert_eq!(read("*one* and _two_"), ("one and two".into(), vec![r("one", "i"), r("two", "i")]));
        assert_eq!(read("***both***"), ("both".into(), vec![r("both", "bi")]));
        assert_eq!(read("~~gone~~ <u>under</u>"), ("gone under".into(), vec![r("gone", "s"), r("under", "u")]));
        assert_eq!(read("run `ls -la` now"), ("run ls -la now".into(), vec![r("ls -la", "c")]));
        assert_eq!(read("see [the docs](https://magerie.com/docs) **now**"), ("see the docs now".into(), vec![r("the docs", "@https://magerie.com/docs"), r("now", "b")]));
        assert_eq!(read("[**bold link**](x.com)"), ("bold link".into(), vec![r("bold link", "b@x.com")]));
        assert_eq!(read("- one\n- two"), ("\u{2022} one\n\u{2022} two".into(), vec![]));
    }

    #[test]
    fn what_stays_plain() {
        for plain in ["2*3*4", "a * b", "*", "**", "snake_case_name", "5 * 6 = 30", "~one~", "a [b] c", "[x]()", "<u>open", "`open", "price: $5", "1-2", "x - y", "2**3"] {
            assert_eq!(read(plain), (plain.to_string(), vec![]), "{plain}");
        }
        // A backslash escapes a mark.
        assert_eq!(read("\\*\\*not bold\\*\\*"), ("**not bold**".into(), vec![]));
        assert_eq!(read("\\- not a bullet"), ("- not a bullet".into(), vec![]));
        // Bold inside a word is still bold (CommonMark's **); italic is not.
        assert_eq!(read("Ma**gerie**"), ("Magerie".into(), vec![r("gerie", "b")]));
        assert_eq!(read("Ma*gerie*"), ("Ma*gerie*".into(), vec![]));
    }

    /// Whatever the editor shows reads back as the same text and the runs
    /// it showed, and the runs it left out are the rest.
    #[test]
    fn write_reads_back() {
        let colour = look(|l| l.color = Some("#FF0000".into()));
        let cases: Vec<(&str, Vec<Run>)> = vec![
            ("The bold part", vec![Run { start: 4, end: 8, look: bold() }]),
            ("2*3*4", vec![]),
            ("**literal**", vec![]),
            ("- literal dash", vec![]),
            ("a\\b", vec![]),
            ("tick ` here", vec![]),
            ("see the docs now", vec![Run { start: 4, end: 12, look: look(|l| l.link = Some("https://x.com/a_b".into())) }, Run { start: 13, end: 16, look: bold() }]),
            ("red and bold", vec![Run { start: 0, end: 3, look: colour.clone() }, Run { start: 8, end: 12, look: bold() }]),
            ("bold red", vec![Run { start: 0, end: 8, look: over(&bold(), &colour) }]),
            ("ab", vec![Run { start: 0, end: 1, look: bold() }, Run { start: 1, end: 2, look: look(|l| { l.bold = Some(true); l.italic = Some(true) }) }]),
            ("Magerie", vec![Run { start: 2, end: 7, look: look(|l| l.italic = Some(true)) }]),
            ("code `x` here", vec![Run { start: 5, end: 8, look: look(|l| l.code = Some(true)) }]),
            ("\u{2022} one\n\u{2022} two", vec![Run { start: 4, end: 7, look: bold() }]),
            ("under strike", vec![Run { start: 0, end: 5, look: look(|l| l.underline = Some(true)) }, Run { start: 6, end: 12, look: look(|l| l.strike = Some(true)) }]),
        ];
        for (text, runs) in cases {
            let runs = normalize(text, runs).map(|c| c.runs).unwrap_or_default();
            let (md, left) = write(text, &runs);
            let (back, back_runs) = parse(&md);
            assert_eq!(back, text, "{md}");
            // What read back and what was left out make the runs again.
            let joined = overlay(text, &left, &back_runs).map(|c| c.runs).unwrap_or_default();
            assert_eq!(joined, runs, "{text} as {md}");
            // And it is stable: written again, the same markdown.
            let (again, _) = write(&back, &joined);
            assert_eq!(again, md);
        }
        // Plain cases stay as typed.
        assert_eq!(write("2*3*4", &[]).0, "2*3*4");
        assert_eq!(write("**literal**", &[]).0, "\\*\\*literal\\*\\*");
        assert_eq!(write("The bold part", &[Run { start: 4, end: 8, look: bold() }]).0, "The **bold** part");
        // Italic inside a word cannot be said: left to the diff.
        let (md, left) = write("Magerie", &[Run { start: 2, end: 7, look: look(|l| l.italic = Some(true)) }]);
        assert_eq!((md.as_str(), left.len()), ("Magerie", 1));
    }
}
