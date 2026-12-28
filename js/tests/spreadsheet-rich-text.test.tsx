// Rich text in a sheet's cells (#1088, "partly bold"). A paste from another
// app with part of a cell bold, italic or coloured keeps that part's look;
// the grid draws it; an edit carries it through (text typed into a run
// takes its look, replaced text loses its runs); undo and redo move it with
// the cell; a save keeps it.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, click, pressKey, type, primaryModifier, settle, getRect } from "./framework"
import { ActionLog } from "../src/actions"
import { ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import type { SpreadsheetElement, TextInputElement } from "../src/magerie"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

function mountSheet(id: string, actionLog?: ActionLog): string {
    const node = createGraphNode({ type: "spreadsheet", x: 40, y: 40, id, label: "Sheet" })
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} actionLog={actionLog} /></ContextMenuProvider>)
    flushAll()
    const sheetId = peekSheetForNode(id)
    expect(sheetId === undefined ? "no workbook" : "workbook").toBe("workbook")
    return sheetId!
}

async function selectAndFocus(id: string): Promise<void> {
    click(`node-${id}`)
    await settle("the grid takes focus", () => magerie.getFocusedTestId() === `spreadsheet-grid-${id}`, { budgetMs: 3000 })
}

const key = (k: string, mods = 0) => pressKey(k, k, mods)

/** F2 on the cell at row 1, column 1: the editor is ready once it has focus AND
 *  its cursor sits after the cell's text. TextInput places the cursor a timer
 *  after the focus, so a key sent between the two lands at the start (#1165:
 *  under a full's load the focus check passed first, and "est" went before "The"). */
async function openEditor(sheet: string, id: string): Promise<void> {
    const editor = `spreadsheet-editor-${id}`
    const end = (magerie.sheet!.editText(sheet, 0, 1, 1) ?? "").length
    key("F2")
    await settle("the editor has focus and its cursor after the text", () => magerie.getFocusedTestId() === editor
        && (magerie.findElementByTestId(editor) as TextInputElement | undefined)?.getSelection().start === end, { budgetMs: 3000 })
}

/** Pastes `html` (a one-row table, `text` its TSV) at the cell, as Cmd+V. */
function paste(sheet: string, row: number, column: number, html: string, text: string): void {
    magerie.sheet!.selectCell(sheet, row, column)
    expect(magerie._setClipboardForTests({ text, tsv: text, html })).toBe(true)
    key("v", primaryModifier())
}

const PARTLY_BOLD = "<table><tr><td>The <b>bold</b> part</td></tr></table>"

describe("spreadsheet rich text (#1088)", () => {
    // The copies here write the system clipboard: leave it empty, or a later
    // file's paste reads this file's table (a Cmd+V made a sheet in m100).
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    test("a paste with part of a cell bold keeps that part bold, and the cell stays plain", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("rt1", log)
        await selectAndFocus("rt1")
        paste(sheet, 1, 1, PARTLY_BOLD, "The bold part")
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("The bold part")
        expect(magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.bold).toBe(false)
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "bold ", bold: true }])
        expect(log.getActionsByScope("node:rt1").map(a => a.kind)).toEqual(["sheet-edit"])
        // Undo of the paste takes the runs with the text.
        log.undo()
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toBe(null)
        log.redo()
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "bold ", bold: true }])
    })

    test("an edit in the cell's editor carries the runs; undo and redo move them with the text", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("rt2", log)
        await selectAndFocus("rt2")
        paste(sheet, 1, 1, PARTLY_BOLD, "The bold part")
        magerie.sheet!.selectCell(sheet, 1, 1)
        // F2 edits the cell as it is; text typed at its end is outside the run.
        await openEditor(sheet, "rt2")
        type("spreadsheet-editor-rt2", ", done")
        key("Enter")
        await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-rt2", { budgetMs: 3000 })
        expect(magerie.sheet!.content(sheet, 0, 1, 1)).toBe("The bold part, done")
        // The editor shows the run as markdown ("The **bold** part"), and a
        // mark ends at the word: the space after it, bold from the paste,
        // comes back plain (it looks the same).
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "bold", bold: true }])
        // Typed inside the bold word: it takes the run's look.
        magerie.sheet!.selectCell(sheet, 1, 1)
        await openEditor(sheet, "rt2")
        // From the end, back over " part, done" and the closing "**" to the
        // end of "bold" (the editor shows "The **bold** part, done").
        for (let i = 0; i < " part, done".length + 2; i++) key("ArrowLeft")
        type("spreadsheet-editor-rt2", "est")
        key("Enter")
        await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-rt2", { budgetMs: 3000 })
        expect(magerie.sheet!.content(sheet, 0, 1, 1)).toBe("The boldest part, done")
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "boldest", bold: true }])
        log.undo()
        expect(magerie.sheet!.content(sheet, 0, 1, 1)).toBe("The bold part, done")
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "bold", bold: true }])
        log.redo()
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "boldest", bold: true }])
    })

    test("Cmd+B on the cell makes all of it bold, over the run", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("rt3", log)
        await selectAndFocus("rt3")
        paste(sheet, 1, 1, "<table><tr><td>a <b>b</b> c</td></tr></table>", "a b c")
        magerie.sheet!.selectCell(sheet, 1, 1)
        key("b", primaryModifier())
        expect(magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.bold).toBe(true)
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toBe(null)
        log.undo()
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "b ", bold: true }])
    })

    test("the runs survive a save and a reopen, and a copy pastes them into another sheet", async () => {
        const sheet = mountSheet("rt4")
        await selectAndFocus("rt4")
        paste(sheet, 2, 2, "<table><tr><td><i>Draft</i> by <span style=\"color:#ff0000\">Ada</span></td></tr></table>", "Draft by Ada")
        const runs = [{ text: "Draft ", italic: true }, { text: "Ada", color: "#FF0000" }]
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 2)).toEqual(runs)
        const bytes = magerie.sheet!.toBytes(sheet)
        expect(bytes).toBeTruthy()
        const reopened = magerie.sheet!.fromBytes(bytes!)
        expect(reopened).toBeTruthy()
        expect(magerie.sheet!.cellRuns(reopened!, 0, 2, 2)).toEqual(runs)
        // The sheet clipboard carries them to another workbook.
        magerie.sheet!.selectCell(sheet, 2, 2)
        const copied = magerie.sheet!.copy(sheet, false)
        expect(copied?.html).toContain("<span style=\"font-style:italic\">Draft </span>")
        magerie.sheet!.selectCell(reopened!, 5, 1)
        expect(magerie.sheet!.pasteCopy(reopened!, copied!.tsv)).toBe(1)
        expect(magerie.sheet!.cellRuns(reopened!, 0, 5, 1)).toEqual(runs)
        magerie.sheet!.release(reopened!)
    })

    test("the grid draws the bold part bold: it holds more ink than the same text plain, the rest the same", async () => {
        const sheet = mountSheet("rt5")
        await selectAndFocus("rt5")
        // The same red text twice: once plain, once with its first half bold.
        magerie.sheet!.setInput(sheet, 0, 2, 2, "MMMMMM")
        paste(sheet, 3, 2, "<table><tr><td><b>MMM</b>MMM</td></tr></table>", "MMMMMM")
        expect(magerie.sheet!.cellRuns(sheet, 0, 3, 2)).toEqual([{ text: "MMM", bold: true }])
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 160)).toBe(true)
        expect(magerie.sheet!.setRangeStyle(sheet, 0, 2, 2, 3, 2, "font.color", "#FF0000")).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const grid = magerie.findElementByTestId("spreadsheet-grid-rt5") as unknown as SpreadsheetElement
        const g = getRect("spreadsheet-grid-rt5")
        // Red pixels in each half of the text, by row. A bold M is about as
        // wide as a regular one in the UI font, so the weight shows as ink.
        const ink = (row: number) => {
            const r = grid.cellRect(row, 2)!
            const xs: number[] = []
            for (let x = 0; x < r.width; x++) {
                for (let y = 2; y < r.height - 2; y++) {
                    const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
                    if (p && p.r > 150 && p.g < 110 && p.b < 110) xs.push(x)
                }
            }
            const mid = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0
            return { first: xs.filter(x => x < mid).length, second: xs.filter(x => x >= mid).length }
        }
        const plain = ink(2), rich = ink(3)
        expect(plain.first > 0 && rich.first > 0 ? "ink" : `no ink: ${JSON.stringify({ plain, rich })}`).toBe("ink")
        expect(rich.first > plain.first * 1.15 ? "first half heavier" : `first half ${rich.first} vs ${plain.first}`).toBe("first half heavier")
        expect(Math.abs(rich.second - plain.second) <= plain.second * 0.1 ? "second half alike" : `second half ${rich.second} vs ${plain.second}`).toBe("second half alike")
    })

    test("a long rich cell in a narrow column stays on its one line, as a plain one does", async () => {
        const sheet = mountSheet("rt7")
        await selectAndFocus("rt7")
        paste(sheet, 2, 2, "<table><tr><td><b>Long</b> text that runs well past a narrow column</td></tr></table>", "Long text that runs well past a narrow column")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 2)).toEqual([{ text: "Long ", bold: true }])
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 60)).toBe(true)
        expect(magerie.sheet!.setRangeStyle(sheet, 0, 2, 2, 2, 2, "font.color", "#FF0000")).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const grid = magerie.findElementByTestId("spreadsheet-grid-rt7") as unknown as SpreadsheetElement
        const g = getRect("spreadsheet-grid-rt7")
        const r = grid.cellRect(2, 2)!
        // Red ink by row, from the row above the cell to the one below it.
        const rows: number[] = []
        for (let y = -r.height; y < 2 * r.height; y++) {
            for (let x = 2; x < r.width - 2; x += 2) {
                const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
                if (p && p.r > 150 && p.g < 110 && p.b < 110) { rows.push(y); break }
            }
        }
        expect(rows.length > 0 ? "ink" : "no ink").toBe("ink")
        const bands = rows.filter((y, i) => i === 0 || y - rows[i - 1] > 2).length
        expect(bands === 1 ? "one line" : `${bands} bands at ${rows[0]}..${rows[rows.length - 1]}`).toBe("one line")
        expect(rows[0] >= 0 && rows[rows.length - 1] < r.height ? "inside its row" : `ink at ${rows[0]}..${rows[rows.length - 1]} of ${r.height}`).toBe("inside its row")
        // And clipped at the cell's right edge: no red past it.
        let past = 0
        for (let y = 0; y < r.height; y++) {
            for (let x = r.width + 1; x < r.width + 40; x++) {
                const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
                if (p && p.r > 150 && p.g < 110 && p.b < 110) past++
            }
        }
        expect(past).toBe(0)
    })

    test("a colour run draws its part in its colour and leaves the rest the cell's", async () => {
        const sheet = mountSheet("rt6")
        await selectAndFocus("rt6")
        paste(sheet, 2, 2, "<table><tr><td><span style=\"color:#ff0000\">MMM</span> MMMMMM</td></tr></table>", "MMM MMMMMM")
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 200)).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const grid = magerie.findElementByTestId("spreadsheet-grid-rt6") as unknown as SpreadsheetElement
        const g = getRect("spreadsheet-grid-rt6")
        const r = grid.cellRect(2, 2)!
        // Columns of red ink, and of any other ink, across the cell.
        const red: number[] = [], other: number[] = []
        const bg = magerie.readPixel(g.x + r.x + r.width - 3, g.y + r.y + 3)!
        for (let x = 0; x < r.width - 4; x++) {
            for (let y = 2; y < r.height - 2; y++) {
                const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
                if (!p) continue
                if (p.r > 150 && p.g < 110 && p.b < 110) { red.push(x); break }
                // The grid's own ink is neutral (grey to white); a red
                // glyph's soft edge is not.
                const neutral = Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b) < 24
                if (neutral && Math.abs(p.r - bg.r) + Math.abs(p.g - bg.g) + Math.abs(p.b - bg.b) > 120) { other.push(x); break }
            }
        }
        expect(red.length > 0 && other.length > 0 ? "both" : `red ${red.length}, other ${other.length}`).toBe("both")
        // The red run comes first, and the cell's own colour after it.
        expect(Math.max(...red) < Math.min(...other) ? "red, then plain" : `red ${red[0]}-${red[red.length - 1]}, other ${other[0]}-${other[other.length - 1]}`).toBe("red, then plain")
    })

    // The cell's ink split at its middle ("aaaa aaaa": the run, then the
    // plain part), and the longest unbroken row of ink in each half: a line
    // through four letters spans them, the letters alone do not. `under` is
    // the run half's longest row below the plain half's lowest ink: an
    // underline's (the letters' bowls nearly touch at the baseline).
    function decorationSpans(id: string, row: number, ink: (p: { r: number; g: number; b: number }) => boolean) {
        const grid = magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement
        const g = getRect(`spreadsheet-grid-${id}`)
        const r = grid.cellRect(row, 2)!
        const at = (x: number, y: number) => {
            const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
            return !!p && ink(p)
        }
        const xs: number[] = []
        for (let x = 1; x < r.width - 1; x++) {
            for (let y = 1; y < r.height - 1; y++) if (at(x, y)) { xs.push(x); break }
        }
        if (xs.length === 0) return null
        const lo = Math.min(...xs), hi = Math.max(...xs), mid = (lo + hi) / 2
        const longest = (x0: number, x1: number, fromY = 1) => {
            let best = 0
            for (let y = fromY; y < r.height - 1; y++) {
                let n = 0
                for (let x = x0; x <= x1; x++) {
                    n = at(x, y) ? n + 1 : 0
                    best = Math.max(best, n)
                }
            }
            return best
        }
        let plainBottom = 0
        for (let y = 1; y < r.height - 1; y++) {
            for (let x = Math.ceil(mid); x <= hi; x++) if (at(x, y)) { plainBottom = y; break }
        }
        return { width: Math.floor(mid - lo), run: longest(lo, Math.floor(mid)), plain: longest(Math.ceil(mid), hi), all: longest(lo, hi), under: longest(lo, Math.floor(mid), plainBottom + 1) }
    }

    test("an underline on part of a cell draws under that part only", async () => {
        const sheet = mountSheet("rt8")
        await selectAndFocus("rt8")
        paste(sheet, 2, 2, "<table><tr><td><u>aaaa</u> aaaa</td></tr></table>", "aaaa aaaa")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 2)).toEqual([{ text: "aaaa", underline: true }])
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 200)).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const cell = (magerie.findElementByTestId("spreadsheet-grid-rt8") as unknown as SpreadsheetElement).cellRect(2, 2)!
        const bg = magerie.readPixel(getRect("spreadsheet-grid-rt8").x + cell.x + cell.width - 3, getRect("spreadsheet-grid-rt8").y + cell.y + 3)!
        const spans = decorationSpans("rt8", 2, p => Math.abs(p.r - bg.r) + Math.abs(p.g - bg.g) + Math.abs(p.b - bg.b) > 120)
        expect(spans === null ? "no ink" : "ink").toBe("ink")
        expect(spans!.under >= spans!.width * 0.8 ? "underlined" : `run's longest row below the letters ${spans!.under} of ${spans!.width}`).toBe("underlined")
    })

    test("a line through part of a cell strikes that part only, in its colour", async () => {
        const sheet = mountSheet("rt9")
        await selectAndFocus("rt9")
        paste(sheet, 2, 2, "<table><tr><td><s><span style=\"color:#ff0000\">aaaa</span></s> aaaa</td></tr></table>", "aaaa aaaa")
        // The space after the run keeps its colour (it does not show) but not its line.
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 2)).toEqual([{ text: "aaaa", strike: true, color: "#FF0000" }, { text: " ", color: "#FF0000" }])
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 200)).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const cell = (magerie.findElementByTestId("spreadsheet-grid-rt9") as unknown as SpreadsheetElement).cellRect(2, 2)!
        const bg = magerie.readPixel(getRect("spreadsheet-grid-rt9").x + cell.x + cell.width - 3, getRect("spreadsheet-grid-rt9").y + cell.y + 3)!
        const any = decorationSpans("rt9", 2, p => Math.abs(p.r - bg.r) + Math.abs(p.g - bg.g) + Math.abs(p.b - bg.b) > 120)
        expect(any === null ? "no ink" : "ink").toBe("ink")
        expect(any!.plain < any!.width * 0.5 ? "plain" : `plain part's longest row ${any!.plain} of ${any!.width}`).toBe("plain")
        // The line is red: red ink alone holds a row as long as the run.
        const red = decorationSpans("rt9", 2, p => p.r > 150 && p.g < 110 && p.b < 110)
        expect(red !== null && red.all >= any!.width * 0.8 ? "struck in red" : `red's longest row ${red?.all} of ${any!.width}`).toBe("struck in red")
    })
})
