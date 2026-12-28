// The spreadsheet engine in the build (#1088 phase 0): IronCalc, linked from
// Rust behind the C ABI, reached through magerie.sheet. A workbook is made,
// edited, recalculated, undone and redone, saved to bytes and loaded back, and
// every workbook a test makes is released.

import { describe, test, expect, afterEach, repoPath } from "./framework"

const made: string[] = []

/** A cell's font flags and colours (cellStyle less its alignment). */
function fontLook(id: string, row: number, column: number): object | null {
    const s = magerie.sheet!.cellStyle(id, 0, row, column)
    return s && { bold: s.bold, italic: s.italic, underline: s.underline, strike: s.strike, color: s.color, fill: s.fill }
}

/** The import's rows, or -1 when there was no table. */
function importRows(id: string, html: string): number {
    return magerie.sheet!.importHtml(id, 0, 1, 1, html)?.rows ?? -1
}

function newWorkbook(): string {
    const id = magerie.sheet!.create()
    expect(id === null ? magerie.sheet!.lastError() : "made").toBe("made")
    made.push(id!)
    return id!
}

const cell = (id: string, row: number, column: number) => magerie.sheet!.formattedValue(id, 0, row, column)

describe("sheet engine (#1088 phase 0)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.sheet!.release(id)
    })

    test("a formula recalculates when its input changes, and keeps what was typed", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.setInput(id, 0, 1, 1, "2")).toBe(true)
        expect(magerie.sheet!.setInput(id, 0, 2, 1, "=A1*3")).toBe(true)
        expect(magerie.sheet!.setInput(id, 0, 3, 1, "=SUM(A1:A2)")).toBe(true)
        const before = `${cell(id, 2, 1)} ${cell(id, 3, 1)}`
        magerie.sheet!.setInput(id, 0, 1, 1, "5")
        expect(`${before} | ${cell(id, 2, 1)} ${cell(id, 3, 1)} | ${magerie.sheet!.content(id, 0, 2, 1)}`)
            .toBe("6 8 | 15 20 | =A1*3")
    })

    test("undo and redo step through the workbook's own history", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "2")
        magerie.sheet!.setInput(id, 0, 1, 2, "=A1+1")
        magerie.sheet!.setInput(id, 0, 1, 1, "10")
        const steps: string[] = [cell(id, 1, 2)!]
        expect(magerie.sheet!.undo(id)).toBe(true)
        steps.push(cell(id, 1, 2)!)
        expect(magerie.sheet!.redo(id)).toBe(true)
        steps.push(cell(id, 1, 2)!)
        expect(steps.join(" ")).toBe("11 3 11")
    })

    test("a workbook saved to bytes loads back with its sheets, inputs and values", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "Price")
        magerie.sheet!.setInput(id, 0, 2, 1, "4.5")
        magerie.sheet!.setInput(id, 0, 3, 1, "=A2*2")
        expect(magerie.sheet!.newSheet(id)).toBe(true)
        magerie.sheet!.setInput(id, 1, 1, 1, "=Sheet1!A3+1")
        const bytes = magerie.sheet!.toBytes(id)
        expect(bytes !== null && bytes.byteLength > 0).toBe(true)

        const back = magerie.sheet!.fromBytes(new Uint8Array(bytes!))
        expect(back === null ? magerie.sheet!.lastError() : "loaded").toBe("loaded")
        made.push(back!)
        const read = [magerie.sheet!.sheetCount(back!), cell(back!, 1, 1), cell(back!, 3, 1),
                      magerie.sheet!.content(back!, 0, 3, 1), magerie.sheet!.formattedValue(back!, 1, 1, 1)]
        expect(read.join(" | ")).toBe("2 | Price | 9 | =A2*2 | 10")
        // A loaded workbook starts its own history: nothing to undo.
        expect(magerie.sheet!.undo(back!)).toBe(false)
    })

    test("a bad address or bad bytes fails with a reason, and no workbook outlives its release", () => {
        const before = magerie.sheet!.count()
        const id = newWorkbook()
        expect(magerie.sheet!.setInput(id, 0, 0, 1, "1")).toBe(false)
        const reason = magerie.sheet!.lastError()
        expect(magerie.sheet!.fromBytes(new Uint8Array([1, 2, 3]))).toBe(null)
        expect(magerie.sheet!.formattedValue("sheet_none", 0, 1, 1)).toBe(null)
        expect(`row 0 refused: ${reason.length > 0}, live: ${magerie.sheet!.count() - before}`).toBe("row 0 refused: true, live: 1")
        expect(magerie.sheet!.release(made.pop()!)).toBe(true)
        expect(`live after release: ${magerie.sheet!.count() - before}, again: ${magerie.sheet!.release(id)}`).toBe("live after release: 0, again: false")
    })

    test("delimited text imports as typed values, quoting honoured, in one undo step", () => {
        const id = newWorkbook()
        const csv = 'Item,Price,Note\nTea,"1,50","says ""hi"""\nCake,3,\n'
        expect(magerie.sheet!.importDelimited(id, 0, 1, 1, csv, ",")).toBe(3)
        const row = (r: number) => [1, 2, 3].map(c => magerie.sheet!.content(id, 0, r, c)).join("|")
        expect([row(1), row(2), row(3)]).toEqual(["Item|Price|Note", 'Tea|1,50|says "hi"', "Cake|3|"])
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(row(2)).toBe("||")
        expect(magerie.sheet!.undo(id)).toBe(false)

        // Semicolons and tabs; a formula imports as one.
        const semi = newWorkbook()
        const semiRows = magerie.sheet!.importDelimited(semi, 0, 2, 2, "a;b\n2;=B3*2", ";")
        expect(`${semiRows} ${magerie.sheet!.lastError()}`).toBe("2 ")
        expect(magerie.sheet!.formattedValue(semi, 0, 3, 3)).toBe("4")
        const tabs = newWorkbook()
        const tabRows = magerie.sheet!.importDelimited(tabs, 0, 1, 1, "x\ty\n1\t2", "\t")
        expect(`${tabRows} ${magerie.sheet!.lastError()}`).toBe("2 ")
        expect(magerie.sheet!.content(tabs, 0, 2, 2)).toBe("2")
    })

    test("a copy pastes into another workbook with its formula shifted, one undo step; the OS text is its values", () => {
        const from = newWorkbook()
        magerie.sheet!.setInput(from, 0, 1, 1, "2")
        magerie.sheet!.setInput(from, 0, 1, 2, "=A1*10")
        magerie.sheet!.selectRange(from, 1, 1, 1, 2)
        const copiedOrNull = magerie.sheet!.copy(from, false)
        expect(copiedOrNull === null ? `copy failed: ${magerie.sheet!.lastError()}` : "copied").toBe("copied")
        const copied = copiedOrNull!
        expect(copied.tsv).toBe("2\t20")
        expect(copied.html).toContain("<td>20</td>")

        const to = newWorkbook()
        magerie.sheet!.setInput(to, 0, 3, 3, "5")
        magerie.sheet!.selectCell(to, 3, 3)
        expect(magerie.sheet!.pasteCopy(to, copied.tsv)).toBe(1)
        // C3 = 2 over the 5, D3 = C3*10: the reference moved with the paste.
        expect(magerie.sheet!.content(to, 0, 3, 4)).toBe("=C3*10")
        expect(magerie.sheet!.formattedValue(to, 0, 3, 4)).toBe("20")
        expect(magerie.sheet!.undo(to)).toBe(true)
        expect(magerie.sheet!.content(to, 0, 3, 3)).toBe("5")
        expect(magerie.sheet!.undo(to)).toBe(true)
        expect(magerie.sheet!.undo(to)).toBe(false)
        // A copy pastes again; other text on the clipboard is not it.
        expect(magerie.sheet!.pasteCopy(to, copied.tsv)).toBe(1)
        expect(magerie.sheet!.pasteCopy(to, "something else")).toBe(0)
    })

    test("a cut empties its source when pasted, once", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "move me")
        magerie.sheet!.selectCell(id, 1, 1)
        const cut = magerie.sheet!.copy(id, true)!
        expect(magerie.sheet!.content(id, 0, 1, 1)).toBe("move me")
        magerie.sheet!.selectCell(id, 4, 2)
        expect(magerie.sheet!.pasteCopy(id, cut.tsv)).toBe(1)
        expect([magerie.sheet!.content(id, 0, 1, 1), magerie.sheet!.content(id, 0, 4, 2)]).toEqual(["", "move me"])
        expect(magerie.sheet!.pasteCopy(id, cut.tsv)).toBe(0)
    })

    test("the HTML copy carries bold and escapes markup", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "<b>&")
        magerie.sheet!.setRangeBold(id, 0, 1, 1, 1, 1, true)
        magerie.sheet!.selectCell(id, 1, 1)
        expect(magerie.sheet!.copy(id, false)!.html).toContain('<td style="font-weight:bold">&lt;b&gt;&amp;</td>')
    })

    test("rows and columns insert and delete as one undo step each; a delete past the data is no step", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "a")
        magerie.sheet!.setInput(id, 0, 2, 1, "b")
        magerie.sheet!.setInput(id, 0, 1, 2, "=A2")
        expect(magerie.sheet!.insert(id, 0, "row", 2, 1)).toBe(1)
        expect(magerie.sheet!.content(id, 0, 3, 1)).toBe("b")
        // The reference follows the row it named.
        expect(magerie.sheet!.content(id, 0, 1, 2)).toBe("=A3")
        expect(magerie.sheet!.delete(id, 0, "column", 1, 1)).toBe(1)
        // Column B (the formula) is now A; the column it named is gone.
        expect(magerie.sheet!.content(id, 0, 1, 1)?.startsWith("=")).toBe(true)
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(magerie.sheet!.content(id, 0, 1, 1)).toBe("a")
        // Rows below the data are empty already: nothing to delete, no step.
        expect(magerie.sheet!.delete(id, 0, "row", 50, 1048527)).toBe(0)
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(magerie.sheet!.content(id, 0, 2, 1)).toBe("b")
        // An insert is capped.
        expect(magerie.sheet!.insert(id, 0, "column", 3, 16384)).toBe(1000)
    })

    test("a resize takes a positive size and undoes", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.resize(id, 0, "column", 2, 3, 140)).toBe(true)
        expect(magerie.sheet!.resize(id, 0, "row", 1, 1, 0)).toBe(false)
        expect(magerie.sheet!.lastError()).toContain("above zero")
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(magerie.sheet!.undo(id)).toBe(false)
    })

    test("sheets: names, the one shown, rename with formulas following, delete but never the last", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.newSheet(id)).toBe(true)
        expect(magerie.sheet!.sheetNames(id)).toEqual(["Sheet1", "Sheet2"])
        magerie.sheet!.setInput(id, 1, 1, 1, "7")
        magerie.sheet!.setInput(id, 0, 1, 1, "=Sheet2!A1*2")
        expect(magerie.sheet!.renameSheet(id, 1, "Data")).toBe(true)
        expect(magerie.sheet!.content(id, 0, 1, 1)).toBe("=Data!A1*2")
        expect(magerie.sheet!.renameSheet(id, 0, "Data")).toBe(false)
        expect(magerie.sheet!.selectSheet(id, 1)).toBe(true)
        expect(magerie.sheet!.view(id)!.sheet).toBe(1)
        expect(magerie.sheet!.deleteSheet(id, 1)).toBe(true)
        expect(magerie.sheet!.sheetNames(id)).toEqual(["Sheet1"])
        expect(magerie.sheet!.deleteSheet(id, 0)).toBe(false)
        expect(magerie.sheet!.lastError()).toContain("at least one sheet")
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(magerie.sheet!.sheetNames(id)).toEqual(["Sheet1", "Data"])
    })

    test("a fill continues a series and copies a formula with its references shifted, one undo step", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "1")
        magerie.sheet!.setInput(id, 0, 2, 1, "2")
        magerie.sheet!.setInput(id, 0, 1, 2, "=A1*10")
        expect(magerie.sheet!.fill(id, 0, 1, 1, 2, 1, "down", 4)).toBe(true)
        expect([3, 4].map(r => magerie.sheet!.formattedValue(id, 0, r, 1))).toEqual(["3", "4"])
        expect(magerie.sheet!.fill(id, 0, 1, 2, 1, 2, "down", 3)).toBe(true)
        expect(magerie.sheet!.content(id, 0, 3, 2)).toBe("=A3*10")
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect(magerie.sheet!.content(id, 0, 3, 2)).toBe("")
    })

    test("a sheet exports as CSV from A1, values as shown, quoted where needed", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.sheetCsv(id, 0)).toBe("")
        magerie.sheet!.setInput(id, 0, 2, 2, "a, b")
        magerie.sheet!.setInput(id, 0, 3, 3, "=2*21")
        expect(magerie.sheet!.sheetCsv(id, 0)).toBe(",,\n,\"a, b\",\n,,42\n")
    })

    test("an .xlsx another app wrote imports, its formulas recalculated", () => {
        // openpyxl's sample from IronCalc's test set: an inline string and
        // two formulas saved with no values, as openpyxl writes them.
        const id = magerie.sheet!.fromXlsxFile(repoPath("js/tests/fixtures/spreadsheet/openpyxl-example.xlsx"))
        expect(id === null ? `import failed: ${magerie.sheet!.lastError()}` : "imported").toBe("imported")
        made.push(id!)
        expect(magerie.sheet!.sheetNames(id!)).toEqual(["Sheet"])
        expect([[1, 1], [1, 2], [2, 1]].map(([r, c]) => magerie.sheet!.formattedValue(id!, 0, r, c)))
            .toEqual(["Hello, World!", "It is what it is", "2"])
        expect(magerie.sheet!.content(id!, 0, 2, 1)).toBe("=1+1")
    })

    test("a styled cell an .xlsx gives no value imports blank, keeping its fill, not as 0 (#1139)", () => {
        // Palette.xlsx's swatches: `<c r="A2" s="1" t="n"/>`, a fill and no
        // <v>, which Excel shows blank. Palette is the file's sheet2.xml,
        // listed first; Notes (sheet1.xml) has an empty t="n" and t="b".
        const id = magerie.sheet!.fromXlsxFile(repoPath("js/tests/fixtures/spreadsheet/empty-styled-cells.xlsx"))
        expect(id === null ? `import failed: ${magerie.sheet!.lastError()}` : "imported").toBe("imported")
        made.push(id!)
        expect(magerie.sheet!.sheetNames(id!)).toEqual(["Palette", "Notes"])
        const shown = (sheet: number, cells: [number, number][]) => cells.map(([r, c]) => magerie.sheet!.formattedValue(id!, sheet, r, c))
        // The swatches are blank and keep their fill; a written 0 stays 0;
        // COUNT skips the blanks and A2+B2 reads A2 as empty.
        expect(shown(0, [[2, 1], [3, 1], [3, 2], [2, 3], [3, 3]])).toEqual(["", "", "0", "0", "87"])
        expect([magerie.sheet!.content(id!, 0, 2, 1), magerie.sheet!.content(id!, 0, 3, 1)]).toEqual(["", ""])
        expect([magerie.sheet!.cellStyle(id!, 0, 2, 1)?.fill, magerie.sheet!.cellStyle(id!, 0, 3, 1)?.fill]).toEqual(["#3366CC", "#3366CC"])
        expect(shown(1, [[1, 1], [1, 2], [1, 3]])).toEqual(["", "5", ""])
    })

    test("a workbook saved as .xlsx opens with its sheets, formulas and bold", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "Fig & Date")
        magerie.sheet!.setInput(id, 0, 2, 1, "7")
        magerie.sheet!.setInput(id, 0, 3, 1, "=A2*6")
        magerie.sheet!.setRangeBold(id, 0, 1, 1, 1, 1, true)
        magerie.sheet!.newSheet(id)
        magerie.sheet!.renameSheet(id, 1, "Notes")
        magerie.sheet!.setInput(id, 1, 1, 1, "=Sheet1!A3+1")
        const path = magerie.fs.join(magerie.fs.tempDir, `sheet-engine-${Date.now()}.xlsx`)
        expect(magerie.sheet!.toXlsxFile(id, path) ? "written" : `write failed: ${magerie.sheet!.lastError()}`).toBe("written")
        const back = magerie.sheet!.fromXlsxFile(path)
        magerie.fs.delete(path)
        expect(back === null ? `read failed: ${magerie.sheet!.lastError()}` : "read").toBe("read")
        made.push(back!)
        expect(magerie.sheet!.sheetNames(back!)).toEqual(["Sheet1", "Notes"])
        expect([magerie.sheet!.formattedValue(back!, 0, 1, 1), magerie.sheet!.content(back!, 0, 3, 1), magerie.sheet!.formattedValue(back!, 1, 1, 1)])
            .toEqual(["Fig & Date", "=A2*6", "43"])
        expect(magerie.sheet!.cellStyle(back!, 0, 1, 1)?.bold).toBe(true)
    })

    test("a file that is not a workbook does not import, and says why", () => {
        const path = magerie.fs.join(magerie.fs.tempDir, `sheet-engine-not-${Date.now()}.xlsx`)
        expect(magerie.fs.writeFile(path, "a,b\n1,2\n").ok).toBe(true)
        const id = magerie.sheet!.fromXlsxFile(path)
        magerie.fs.delete(path)
        expect([id, magerie.sheet!.lastError() !== ""]).toEqual([null, true])
    })

    test("an Excel HTML table imports with its classes' look and number formats, as one undo step", () => {
        const id = newWorkbook()
        // Excel's clipboard HTML: a <style> block of classes, mso-number-format with escapes.
        const html = "<html xmlns:x=\"urn:schemas-microsoft-com:office:excel\"><head><style><!--\ntd {color:windowtext; font-weight:400; font-style:normal; text-decoration:none;}\n.xl65 {font-weight:700; background:#FFFF00; mso-pattern:black none;}\n.xl66 {mso-number-format:\"\\0022$\\0022\\#\\,\\#\\#0\\.00\"; color:red;}\n.xl67 {mso-number-format:Percent; font-style:italic;}\n--></style></head><body><table><tr height=20><td class=xl65>Item</td><td class=xl65>Price</td><td class=xl65>Share</td></tr><tr><td>Ink</td><td class=xl66 align=right x:num=\"4.5\">$4.50</td><td class=xl67 x:num=\"0.25\">25.00%</td></tr></table></body></html>"
        expect(importRows(id, html)).toBe(2)
        expect([1, 2, 3].map(c => magerie.sheet!.formattedValue(id, 0, 2, c))).toEqual(["Ink", "$4.50", "25.00%"])
        expect(magerie.sheet!.content(id, 0, 2, 2)).toBe("4.5")
        expect(fontLook(id, 1, 1)).toEqual({ bold: true, italic: false, underline: false, strike: false, color: null, fill: "#FFFF00" })
        expect([magerie.sheet!.cellStyle(id, 0, 2, 2)?.color, magerie.sheet!.cellStyle(id, 0, 2, 3)?.italic]).toEqual(["#FF0000", true])
        expect(magerie.sheet!.numberFormat(id, 0, 2, 2)).toBe("\"$\"#,##0.00")
        expect(magerie.sheet!.undo(id)).toBe(true)
        expect([magerie.sheet!.content(id, 0, 1, 1), magerie.sheet!.cellStyle(id, 0, 1, 1)?.bold]).toEqual(["", false])
    })

    test("a Google Sheets HTML table imports with its inline styles, formats and line breaks", () => {
        const id = newWorkbook()
        const html = "<meta charset=\"utf-8\"><google-sheets-html-origin><style type=\"text/css\"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style><table xmlns=\"http://www.w3.org/1999/xhtml\" cellspacing=\"0\" cellpadding=\"0\" dir=\"ltr\" border=\"1\"><colgroup><col width=\"100\"/><col width=\"100\"/></colgroup><tbody><tr style=\"height:21px;\"><td style=\"overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;background-color:#d9ead3;\">Shot</td><td style=\"font-style:italic;text-decoration:underline line-through;color:#1155cc;\">Note</td></tr><tr><td>A</td><td data-sheets-value=\"{&quot;1&quot;:3,&quot;3&quot;:0.25}\" data-sheets-numberformat=\"{&quot;1&quot;:3,&quot;2&quot;:&quot;0.0%&quot;,&quot;3&quot;:1}\" style=\"text-align:right;\">25.0%</td></tr><tr><td>two<br>lines</td><td>x &amp; y</td></tr></tbody></table>"
        expect(importRows(id, html)).toBe(3)
        expect(fontLook(id, 1, 1)).toEqual({ bold: true, italic: false, underline: false, strike: false, color: null, fill: "#D9EAD3" })
        expect(fontLook(id, 1, 2)).toEqual({ bold: false, italic: true, underline: true, strike: true, color: "#1155CC", fill: null })
        expect([magerie.sheet!.formattedValue(id, 0, 2, 2), magerie.sheet!.numberFormat(id, 0, 2, 2)]).toEqual(["25.0%", "0.0%"])
        expect([magerie.sheet!.content(id, 0, 3, 1), magerie.sheet!.content(id, 0, 3, 2)]).toEqual(["two\nlines", "x & y"])
    })

    test("a real Excel copy (Windows, Excel 16) imports with its bold, fill, formats and strikethrough", () => {
        // A Windows capture: the whole CF_HTML payload, header and CRLFs included.
        const read = magerie.fs.readFile(repoPath("js/tests/fixtures/clipboard/excel-a1d2.cf_html.txt"))
        if (!read.ok) throw new Error(`excel-a1d2.cf_html.txt: ${read.error.message}`)
        const id = newWorkbook()
        expect(magerie.sheet!.importHtml(id, 0, 1, 1, read.value)).toEqual({ rows: 2, steps: 2 })
        // <col width=68 span=4>: Excel's widths; its 19 px rows are shorter than ours and stay.
        expect([1, 2, 3, 4, 5].map(c => magerie.sheet!.trackSize(id, 0, "column", c))).toEqual([68, 68, 68, 68, 90])
        expect(magerie.sheet!.trackSize(id, 0, "row", 1)).toBe(25)
        expect([1, 2, 3, 4].map(c => magerie.sheet!.formattedValue(id, 0, 2, c))).toEqual(["Coffee", "$4.50", "25%", "Decaf"])
        expect([magerie.sheet!.content(id, 0, 2, 2), magerie.sheet!.content(id, 0, 2, 3)]).toEqual(["4.5", "0.25"])
        expect(fontLook(id, 1, 1)).toEqual({ bold: true, italic: false, underline: false, strike: false, color: null, fill: null })
        expect(magerie.sheet!.cellStyle(id, 0, 2, 1)?.fill).toBe("#FFFF00")
        expect([magerie.sheet!.numberFormat(id, 0, 2, 2), magerie.sheet!.numberFormat(id, 0, 2, 3)]).toEqual(["\"$\"#,##0.00", "0%"])
        expect([magerie.sheet!.cellStyle(id, 0, 2, 4)?.strike, magerie.sheet!.cellStyle(id, 0, 1, 2)?.bold]).toEqual([true, false])
    })

    test("alignment and wrap come from Excel classes, Sheets styles and Numbers' valign and <p>", () => {
        const excel = newWorkbook()
        const excelHtml = "<style>td {text-align:general; vertical-align:bottom; white-space:nowrap;}\n.xl70 {text-align:center; vertical-align:middle; white-space:normal;}\n.xl71 {text-align:right; vertical-align:top;}</style><table><tr><td class=xl70>Wrapped title</td><td class=xl71>note</td><td align=right>12</td><td>plain</td></tr></table>"
        expect(importRows(excel, excelHtml)).toBe(1)
        const align = (id: string, c: number) => { const s = magerie.sheet!.cellStyle(id, 0, 1, c)!; return [s.align, s.valign, s.wrap] }
        expect([1, 2, 3, 4].map(c => align(excel, c))).toEqual([["center", "center", true], ["right", "top", false], ["right", "bottom", false], ["left", "bottom", false]])
        // Excel's align=right on a number is how it shows, not a choice: it stays general.
        magerie.sheet!.setInput(excel, 0, 1, 3, "now text")
        expect(align(excel, 3)[0]).toBe("left")
        const sheets = newWorkbook()
        expect(importRows(sheets, "<google-sheets-html-origin><table><tbody><tr><td style=\"text-align:center;vertical-align:top;white-space:normal;\">a</td><td style=\"text-align:right;\">7</td><td style=\"text-align:right;\">b</td></tr></tbody></table>")).toBe(1)
        expect([1, 2, 3].map(c => align(sheets, c))).toEqual([["center", "top", true], ["right", "bottom", false], ["right", "bottom", false]])
        magerie.sheet!.setInput(sheets, 0, 1, 2, "x")
        expect(align(sheets, 2)[0]).toBe("left")
        const numbers = newWorkbook()
        expect(importRows(numbers, "<table><tr><td valign=\"top\" style=\"width: 89.0px; padding: 4.0px 4.0px 4.0px 4.0px\">\n<p style=\"margin: 0.0px; text-align: center\"><font>mid</font></p>\n</td><td valign=\"middle\" style=\"width: 89.0px; padding: 4.0px\"><p>low</p></td></tr></table>")).toBe(1)
        expect([1, 2].map(c => align(numbers, c))).toEqual([["center", "top", false], ["left", "center", false]])
    })

    test("a style on part of a cell's text comes in plain; one over all of it styles the cell", () => {
        const id = newWorkbook()
        // A sheet styles whole cells: "partly bold" must not read as all bold.
        expect(importRows(id, "<table><tr><td>The <b>bold</b> part</td><td><b>all</b> <b>bold</b></td><td><font color=\"#cc0000\">red</font> or not</td><td><i>all <u>italic</u></i></td></tr></table>")).toBe(1)
        expect([1, 2, 3, 4].map(c => { const s = magerie.sheet!.cellStyle(id, 0, 1, c)!; return [s.bold, s.color, s.italic, s.underline] }))
            .toEqual([[false, null, false, false], [true, null, false, false], [false, null, false, false], [false, null, true, false]])
    })

    test("a pasted table's column widths go on default columns; a column the user sized keeps its width", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.resize(id, 0, "column", 2, 2, 200)).toBe(true)
        // Sheets: <colgroup>; a sized row taller than ours comes along, a shorter one does not.
        const html = "<table><colgroup><col width=\"100\"/><col width=\"150\"/><col width=\"60\"/></colgroup><tbody><tr style=\"height:48px\"><td>a</td><td>b</td><td>c</td></tr><tr style=\"height:21px\"><td>1</td><td>2</td><td>3</td></tr></tbody></table>"
        expect(magerie.sheet!.importHtml(id, 0, 1, 1, html)).toEqual({ rows: 2, steps: 4 })
        expect([1, 2, 3].map(c => magerie.sheet!.trackSize(id, 0, "column", c))).toEqual([100, 200, 60])
        expect([1, 2].map(r => magerie.sheet!.trackSize(id, 0, "row", r))).toEqual([48, 25])
        // The steps undo together: values and sizes both go.
        for (let i = 0; i < 4; i++) expect(magerie.sheet!.undo(id)).toBe(true)
        expect([magerie.sheet!.content(id, 0, 1, 1), magerie.sheet!.trackSize(id, 0, "column", 1), magerie.sheet!.trackSize(id, 0, "column", 2), magerie.sheet!.trackSize(id, 0, "row", 1)]).toEqual(["", 90, 200, 25])
    })

    test("real Sheets and Numbers copies bring their column widths", () => {
        const capture = (name: string) => {
            const read = magerie.fs.readFile(repoPath(`js/tests/fixtures/clipboard/${name}.pasteboard.txt`))
            if (!read.ok) throw new Error(`${name}: ${read.error.message}`)
            return read.value.slice(read.value.indexOf("\n---\n") + 5)
        }
        const sheets = newWorkbook()
        expect(importRows(sheets, capture("mac-sheets"))).toBe(1)
        expect([1, 4].map(c => magerie.sheet!.trackSize(sheets, 0, "column", c))).toEqual([100, 100])
        // Numbers: each cell's content width plus its padding (89 + 4 + 4), top-aligned.
        const numbers = newWorkbook()
        expect(importRows(numbers, capture("mac-numbers"))).toBe(1)
        expect([1, 4].map(c => magerie.sheet!.trackSize(numbers, 0, "column", c))).toEqual([97, 97])
        expect(magerie.sheet!.cellStyle(numbers, 0, 1, 1)?.valign).toBe("top")
    })

    test("our copy's HTML carries what Excel and Sheets read, and imports back with the same look", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "Total")
        magerie.sheet!.setInput(id, 0, 1, 2, "12.5")
        for (const [path, value] of [["font.b", "true"], ["font.strike", "true"], ["font.color", "#CC0000"], ["fill.color", "#FFF2CC"]]) {
            expect(magerie.sheet!.setRangeStyle(id, 0, 1, 1, 1, 1, path, value)).toBe(true)
        }
        expect(magerie.sheet!.setRangeStyle(id, 0, 1, 2, 1, 2, "num_fmt", "$#,##0.00")).toBe(true)
        magerie.sheet!.selectRange(id, 1, 1, 1, 2)
        const copied = magerie.sheet!.copy(id, false)!
        // Sheets reads inline CSS; Excel also reads mso-number-format.
        for (const piece of ["font-weight:bold", "text-decoration:line-through", "color:#CC0000", "background-color:#FFF2CC", "mso-number-format:'$#,##0.00'"]) {
            expect(copied.html.includes(piece) ? piece : `missing ${piece} in ${copied.html}`).toBe(piece)
        }
        // Alignment, wrap and the column widths go out too.
        expect(magerie.sheet!.setRangeStyle(id, 0, 1, 1, 1, 1, "alignment.horizontal", "center")).toBe(true)
        expect(magerie.sheet!.setRangeStyle(id, 0, 1, 1, 1, 1, "alignment.vertical", "top")).toBe(true)
        expect(magerie.sheet!.setRangeStyle(id, 0, 1, 1, 1, 1, "alignment.wrap_text", "true")).toBe(true)
        expect(magerie.sheet!.resize(id, 0, "column", 1, 1, 140)).toBe(true)
        magerie.sheet!.selectRange(id, 1, 1, 1, 2)
        const again = magerie.sheet!.copy(id, false)!
        for (const piece of ["text-align:center", "vertical-align:top", "white-space:normal", "<col width=\"140\"", "<col width=\"90\""]) {
            expect(again.html.includes(piece) ? piece : `missing ${piece} in ${again.html}`).toBe(piece)
        }
        const back = newWorkbook()
        expect(importRows(back, again.html)).toBe(1)
        expect([magerie.sheet!.cellStyle(back, 0, 1, 1)?.align, magerie.sheet!.cellStyle(back, 0, 1, 1)?.valign, magerie.sheet!.cellStyle(back, 0, 1, 1)?.wrap]).toEqual(["center", "top", true])
        expect([magerie.sheet!.trackSize(back, 0, "column", 1), magerie.sheet!.trackSize(back, 0, "column", 2)]).toEqual([140, 90])
        expect(fontLook(back, 1, 1)).toEqual({ bold: true, italic: false, underline: false, strike: true, color: "#CC0000", fill: "#FFF2CC" })
        expect([magerie.sheet!.formattedValue(back, 0, 1, 2), magerie.sheet!.numberFormat(back, 0, 1, 2)]).toEqual(["$12.50", "$#,##0.00"])
    })

    test("HTML with no table imports nothing", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.importHtml(id, 0, 1, 1, "<p>just a note</p>")).toBe(null)
        expect(magerie.sheet!.undo(id)).toBe(false)
    })
})
