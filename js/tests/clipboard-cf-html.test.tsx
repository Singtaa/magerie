// CF_HTML ("HTML Format"), what the Windows clipboard writes the Spreadsheet's
// copy as and reads Excel's and Sheets' tables from (#1088). Test mode's
// clipboard is process-local, so the payload rule is driven directly, on
// both platforms.

import { describe, test, expect, repoPath } from "./framework"
import { htmlTableRows } from "../src/paste"

const build = (html: string) => magerie._clipboardCfHtmlForTests({ build: html })
const parse = (payload: string) => magerie._clipboardCfHtmlForTests({ parse: payload })

// CF_HTML offsets count UTF-8 bytes; QuickJS has no TextEncoder.
const bytesOf = (cp: number) => cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
function utf8Length(s: string): number {
    let n = 0
    for (const ch of s) n += bytesOf(ch.codePointAt(0)!)
    return n
}
function byteSlice(s: string, start: number, end: number): string {
    let at = 0
    let out = ""
    for (const ch of s) {
        if (at >= start && at < end) out += ch
        at += bytesOf(ch.codePointAt(0)!)
    }
    return out
}

function header(payload: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of payload.split("\r\n")) {
        const colon = line.indexOf(":")
        if (line.startsWith("<") || colon < 0) break
        out[line.slice(0, colon)] = line.slice(colon + 1)
    }
    return out
}

// A payload as another app writes it: `before` and `after` around the fragment.
function payloadOf(before: string, fragment: string, after: string): string {
    const pad = (n: number) => String(n).padStart(10, "0")
    const head = (sh: number, eh: number, sf: number, ef: number) =>
        `Version:0.9\r\nStartHTML:${pad(sh)}\r\nEndHTML:${pad(eh)}\r\nStartFragment:${pad(sf)}\r\nEndFragment:${pad(ef)}\r\n`
    const sh = utf8Length(head(0, 0, 0, 0))
    const sf = sh + utf8Length(before)
    const ef = sf + utf8Length(fragment)
    const eh = ef + utf8Length(after)
    return head(sh, eh, sf, ef) + before + fragment + after
}

// The Spreadsheet's copy (lib.rs html_table), with multibyte cells.
const SHEET = "<meta charset=\"utf-8\"><table><tr><td style=\"font-weight:bold\">Größe</td><td>日本 &amp; €</td></tr>" +
    "<tr><td>1.5</td><td>😀</td></tr></table>"
const SHEET_ROWS = [["Größe", "日本 & €"], ["1.5", "😀"]]

describe("CF_HTML: the payload Windows writes (#1088)", () => {
    test("Version 0.9, and each offset lands on its markup, in UTF-8 bytes", () => {
        const p = build(SHEET)
        const h = header(p)
        expect(h.Version).toBe("0.9")
        const at = (name: string) => {
            expect(`${name}:${/^\d{10}$/.test(h[name] ?? "")}`).toBe(`${name}:true`)
            return Number(h[name])
        }
        const [sh, eh, sf, ef] = [at("StartHTML"), at("EndHTML"), at("StartFragment"), at("EndFragment")]
        expect(byteSlice(p, sf, ef)).toBe(SHEET)
        const section = byteSlice(p, sh, eh)
        expect(section.startsWith("<html>")).toBe(true)
        expect(section.endsWith("</html>")).toBe(true)
        expect(byteSlice(p, sh, sf).endsWith("<!--StartFragment-->")).toBe(true)
        expect(byteSlice(p, ef, eh).startsWith("<!--EndFragment-->")).toBe(true)
        expect(eh).toBe(utf8Length(p))
    })

    test("it reads back: the fragment as written, the document holding the table", () => {
        const back = parse(build(SHEET))
        expect(back.html).toBe(SHEET)
        expect(htmlTableRows(back.document)).toEqual(SHEET_ROWS)
    })

    test("markup that is already a document is written as it is", () => {
        const doc = "<html><body><table><tr><td>a</td><td>b</td></tr></table></body></html>"
        const back = parse(build(doc))
        expect(back.document).toBe(doc)
        expect(htmlTableRows(back.document)).toEqual([["a", "b"]])
    })

    test("nothing to write, no payload", () => {
        expect(build("")).toBe("")
    })
})

describe("CF_HTML: the tables Windows reads (#1088)", () => {
    test("Excel opens its fragment inside the <table>: the document still holds it", () => {
        const p = payloadOf(
            "<html><body><table border=0 width=128>\r\n<!--StartFragment-->",
            "\r\n <tr height=20>\r\n  <td height=20 width=64>Größe</td>\r\n  <td align=right width=64>1.5</td>\r\n </tr>\r\n",
            "<!--EndFragment-->\r\n</table>\r\n</body></html>",
        )
        const back = parse(p)
        expect(back.html.includes("<table")).toBe(false)
        expect(htmlTableRows(back.document)).toEqual([["Größe", "1.5"]])
    })

    test("a real Excel copy: the fragment opens inside its <table>, the document reads as the cells", () => {
        const read = magerie.fs.readFile(repoPath("js/tests/fixtures/clipboard/excel-a1d2.cf_html.txt"))
        if (!read.ok) throw new Error(`excel-a1d2.cf_html.txt: ${read.error.message}`)
        const sample = read.value
        expect(sample.startsWith("Version:1.0\r\n")).toBe(true)
        const back = parse(sample)
        expect(back.html.includes("<table")).toBe(false)
        expect(htmlTableRows(back.document)).toEqual([["Item", "Price", "", ""], ["Coffee", "$4.50", "25%", "Decaf"]])
    })

    test("Google Sheets (Chrome) carries the table in the fragment and the document", () => {
        const table = "<meta charset=\"utf-8\"><google-sheets-html-origin><table xmlns=\"http://www.w3.org/1999/xhtml\" " +
            "cellspacing=\"0\" cellpadding=\"0\" dir=\"ltr\" border=\"1\"><colgroup><col width=\"100\"/></colgroup><tbody>" +
            "<tr><td>日本</td><td>2</td></tr><tr><td>x</td><td>3</td></tr></tbody></table></google-sheets-html-origin>"
        const back = parse(payloadOf("<html>\r\n<body>\r\n<!--StartFragment-->", table, "<!--EndFragment-->\r\n</body>\r\n</html>"))
        const rows = [["日本", "2"], ["x", "3"]]
        expect(htmlTableRows(back.html)).toEqual(rows)
        expect(htmlTableRows(back.document)).toEqual(rows)
    })
})
