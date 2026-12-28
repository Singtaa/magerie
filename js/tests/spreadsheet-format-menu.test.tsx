// The Format part of the grid's right-click menu: B, I and U beside the
// alignment, text colours, fills, the number format and Merge / Unmerge
// cells at the top of the cell menu. Each control styles the whole selection
// as one undo step, and the menu shows the active cell's current values
// (ringed chips, the number format as a sample).

import React from "react"
import {
    describe,
    test,
    expect,
    afterEach,
    advanceFrames,
    expectElement,
    mountTestHarness,
    flushAll,
    clickAt,
    getElement,
    getRect,
    getText,
    hover,
    pressKey,
    pointerSequence,
    auditLayout,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import { ActionLog } from "../src/actions"
import { AppOverlayProvider, ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import type { SpreadsheetElement } from "../src/magerie"
// The menu's chips, as sheetFormatMenu.tsx lists them: seven text colours
// (the first the grid's own) and seven fills (the first none), then the
// six number formats as samples.
const CHIPS = 7
const TEXT_RED = "#E75C5C"     // text chip 2
const TEXT_GREEN = "#6CC070"   // text chip 3
const FILL_BLUE = "#2E4A62"    // fill chip 1
const FILL_BROWN = "#5C4028"   // fill chip 2
const FILL_GREEN = "#2C5434"   // fill chip 4
const SAMPLES = ["1234.5", "1,234.50", "$1,234.50", "12.34%", "10/31/2026", "22:55"]

function mountSheet(id: string, log: ActionLog): string {
    const node = createGraphNode({ type: "spreadsheet", x: 40, y: 40, id, label: "Sheet" })
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(
        <AppOverlayProvider>
            <ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} actionLog={log} /></ContextMenuProvider>
        </AppOverlayProvider>,
    )
    flushAll()
    const sheetId = peekSheetForNode(id)
    expect(sheetId === undefined ? "no workbook" : "workbook").toBe("workbook")
    return sheetId!
}

function cellCentre(id: string, row: number, column: number): { x: number; y: number } {
    magerie.forceRender()
    const grid = magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement
    const r = grid.cellRect(row, column)
    expect(r === null ? `cell ${row},${column} not laid out` : "laid out").toBe("laid out")
    const g = getRect(`spreadsheet-grid-${id}`)
    return { x: g.x + r!.x + r!.width / 2, y: g.y + r!.y + r!.height / 2 }
}

// Selects the node and gives the grid the keys (once per node: a second
// press on the same cell would be a double press and open its editor),
// selects `range`, then right-clicks the cell, inside the selection, so
// the menu acts on all of it (a right-click outside it selects the cell).
const focused = new Set<string>()
function openMenuOn(id: string, sheet: string, row: number, column: number, range?: [number, number, number, number]): void {
    const p = cellCentre(id, row, column)
    if (!focused.has(id)) {
        focused.add(id)
        clickAt(p.x, p.y)
        flushAll()
    }
    if (range) magerie.sheet!.selectRange(sheet, ...range)
    pointerSequence([{ type: "down", x: p.x, y: p.y, button: 2 }, { type: "up", x: p.x, y: p.y, button: 2 }])
    flushAll()
    // The menu measures itself, then shows (one timer tick).
    advanceFrames(2)
    expectElement("context-menu").toBeVisible()
}

function ringed(testID: string): boolean {
    return getElement(testID).getStyle("borderWidth") === 2
}

const RANGE: [number, number, number, number] = [2, 2, 3, 3]
const cellsOf = ([r0, c0, r1, c1]: number[]) => {
    const out: [number, number][] = []
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push([r, c])
    return out
}

describe("spreadsheet format menu", () => {
    afterEach(() => releaseAllSheets())

    test("the Format part sits at the top of the cell menu, inside the window, and shows the active cell's look", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f1", log)
        magerie.sheet!.setInput(sheet, 0, 3, 3, "60")
        for (const [path, value] of [["font.color", TEXT_RED], ["fill.color", FILL_GREEN], ["alignment.horizontal", "center"], ["num_fmt", "$#,##0.00"]]) {
            magerie.sheet!.setRangeStyle(sheet, 0, 3, 3, 3, 3, path, value)
        }
        openMenuOn("f1", sheet, 3, 3)
        // Rows of chips, then the number format as a sample (the submenu row,
        // item 3), then the menu's own items.
        for (const id of ["sheet-format-face", "sheet-format-text", "sheet-format-fill"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("context-menu")
        }
        expect(getText("context-menu-item-3-label")).toBe("$1,234.50")
        expectElement("context-menu-item-3-label").toMeetWCAG("AA", "context-menu")
        expect(getRect("sheet-format-face").y < getRect("sheet-format-text").y).toBe(true)
        expect(getRect("sheet-format-text").y < getRect("context-menu-item-3").y).toBe(true)
        // Ringed: the cell's text colour, fill and alignment, and only those.
        const rings = (row: string, n: number) => Array.from({ length: n }, (_, i) => ringed(`${row}-${i}`))
        expect(rings("sheet-format-text", CHIPS)).toEqual(Array.from({ length: CHIPS }, (_, i) => i === 2))
        expect(rings("sheet-format-fill", CHIPS)).toEqual(Array.from({ length: CHIPS }, (_, i) => i === 4))
        expect(rings("sheet-format-align", 3)).toEqual([false, true, false])
        expect(["bold", "italic", "underline"].map(f => ringed(`sheet-format-${f}`))).toEqual([false, false, false])
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)

        // A plain cell: the default colour and no fill are ringed, the
        // alignment as drawn (a number sits right), the sample is General's.
        pressKey("Escape", "Escape")
        magerie.sheet!.setInput(sheet, 0, 5, 2, "7")
        openMenuOn("f1", sheet, 5, 2)
        expect([ringed("sheet-format-text-0"), ringed("sheet-format-fill-0"), ringed("sheet-format-align-2")]).toEqual([true, true, true])
        expect(getText("context-menu-item-3-label")).toBe("1234.5")
    })

    test("a text colour, a fill and an alignment each style the whole selection, and one undo takes each back", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f2", log)
        // Text, so the alignment as drawn starts left.
        for (const [r, c] of cellsOf(RANGE)) magerie.sheet!.setInput(sheet, 0, r, c, `v${r}${c}`)
        const cases: { chip: string; read: (r: number, c: number) => unknown; want: unknown; was: unknown }[] = [
            { chip: "sheet-format-text-3", read: (r, c) => magerie.sheet!.cellStyle(sheet, 0, r, c)!.color?.toUpperCase(), want: TEXT_GREEN, was: undefined },
            { chip: "sheet-format-fill-1", read: (r, c) => magerie.sheet!.cellStyle(sheet, 0, r, c)!.fill?.toUpperCase(), want: FILL_BLUE, was: undefined },
            { chip: "sheet-format-align-2", read: (r, c) => magerie.sheet!.cellStyle(sheet, 0, r, c)!.align, want: "right", was: "left" },
        ]
        for (const k of cases) {
            openMenuOn("f2", sheet, 2, 2, RANGE)
            magerie.injectClickOnElement(k.chip)
            flushAll()
            expect(magerie.findElementByTestId("context-menu") ? "menu open" : "menu closed").toBe("menu closed")
            expect(cellsOf(RANGE).map(([r, c]) => k.read(r, c))).toEqual(cellsOf(RANGE).map(() => k.want))
            // Outside the selection: untouched.
            expect(k.read(4, 2)).toEqual(k.chip.startsWith("sheet-format-align") ? "left" : k.was)
            // One undo puts every cell back: the chip made one step.
            log.undo()
            expect(cellsOf(RANGE).map(([r, c]) => k.read(r, c))).toEqual(cellsOf(RANGE).map(() => k.was))
        }
    })

    test("the number format row opens its samples; one styles the whole selection, and one undo takes it back", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f3", log)
        for (const [r, c] of cellsOf(RANGE)) magerie.sheet!.setInput(sheet, 0, r, c, "1234.5")
        openMenuOn("f3", sheet, 2, 2, RANGE)
        hover("context-menu-item-3")
        flushAll()
        advanceFrames(2)
        expectElement("context-menu-submenu").toBeVisible()
        const menu = getRect("context-menu")
        const sub = getRect("context-menu-submenu")
        expect(sub.x >= menu.x + menu.width - 8 || sub.x + sub.width <= menu.x + 8).toBe(true)
        expect(SAMPLES.map((_, i) => getText(`context-menu-submenu-item-${i}-label`))).toEqual(SAMPLES)
        expectElement("context-menu-submenu-item-2-label").toMeetWCAG("AA", "context-menu-submenu")
        expect(auditLayout("context-menu-submenu").filter(i => i.severity === "error")).toHaveLength(0)
        magerie.injectClickOnElement("context-menu-submenu-item-2")
        flushAll()
        expect(magerie.findElementByTestId("context-menu-submenu") ? "open" : "closed").toBe("closed")
        expect(cellsOf(RANGE).map(([r, c]) => magerie.sheet!.formattedValue(sheet, 0, r, c))).toEqual(cellsOf(RANGE).map(() => "$1,234.50"))
        expect(log.getActionsByScope("node:f3").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        expect(cellsOf(RANGE).map(([r, c]) => magerie.sheet!.formattedValue(sheet, 0, r, c))).toEqual(cellsOf(RANGE).map(() => "1234.5"))
    })

    test("every number format's sample is what a cell in that format shows", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f4", log)
        // A value each sample is drawn from: 10/31/2026 is day 46326, 22:55 is 0.955 of one.
        const values = ["1234.5", "1234.5", "1234.5", "0.1234", "46326", "0.955"]
        values.forEach((v, i) => magerie.sheet!.setInput(sheet, 0, i + 1, 1, v))
        const shown: string[] = []
        SAMPLES.forEach((_, i) => {
            openMenuOn("f4", sheet, i + 1, 1)
            hover("context-menu-item-3")
            flushAll()
            advanceFrames(2)
            const label = getText(`context-menu-submenu-item-${i}-label`)
            magerie.injectClickOnElement(`context-menu-submenu-item-${i}`)
            flushAll()
            expect(magerie.sheet!.formattedValue(sheet, 0, i + 1, 1)).toBe(label)
            shown.push(label)
        })
        expect(shown).toEqual(SAMPLES)
    })

    test("… opens the app's colour picker on the selection; its None clears the fill as one undo step", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f5", log)
        for (const [r, c] of cellsOf(RANGE)) magerie.sheet!.setRangeStyle(sheet, 0, r, c, r, c, "fill.color", FILL_BROWN)
        openMenuOn("f5", sheet, 2, 2, RANGE)
        magerie.injectClickOnElement("sheet-format-fill-more")
        flushAll()
        advanceFrames(2)
        expectElement("spreadsheet-colour-picker-f5").toBeVisible()
        magerie.injectClickOnElement("spreadsheet-colour-picker-f5-none")
        flushAll()
        expect(cellsOf(RANGE).map(([r, c]) => magerie.sheet!.cellStyle(sheet, 0, r, c)!.fill)).toEqual(cellsOf(RANGE).map(() => null))
        expect(log.getActionsByScope("node:f5").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        expect(magerie.sheet!.cellStyle(sheet, 0, 3, 3)!.fill?.toUpperCase()).toBe(FILL_BROWN)
    })

    test("B, I and U sit before the alignment, ring when the active cell has them, and toggle the whole selection as one undo step", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f6", log)
        for (const [r, c] of cellsOf(RANGE)) magerie.sheet!.setInput(sheet, 0, r, c, `v${r}${c}`)
        magerie.sheet!.setRangeStyle(sheet, 0, 2, 2, 2, 2, "font.i", "true")
        openMenuOn("f6", sheet, 2, 2, RANGE)
        for (const f of ["bold", "italic", "underline"]) {
            expectElement(`sheet-format-${f}`).toBeVisible()
            expectElement(`sheet-format-${f}`).toBeInsideOf("sheet-format-face")
            expectElement(`sheet-format-${f}-label`).toMeetWCAG("AA", "context-menu")
        }
        // One row: B I U, then a wider gap, then the three alignments.
        const u = getRect("sheet-format-underline"), left = getRect("sheet-format-align-0")
        expect(Math.abs(u.y - left.y) < 1).toBe(true)
        expect(left.x - (u.x + u.width) > getRect("sheet-format-italic").x - (getRect("sheet-format-bold").x + getRect("sheet-format-bold").width)).toBe(true)
        expect(["bold", "italic", "underline"].map(f => ringed(`sheet-format-${f}`))).toEqual([false, true, false])
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        const faces = () => cellsOf(RANGE).map(([r, c]) => {
            const st = magerie.sheet!.cellStyle(sheet, 0, r, c)!
            return `${st.bold ? "B" : "-"}${st.italic ? "I" : "-"}${st.underline ? "U" : "-"}`
        })
        const before = faces()
        // Bold on: every cell; one undo takes it off every cell.
        magerie.injectClickOnElement("sheet-format-bold")
        flushAll()
        expect(magerie.findElementByTestId("context-menu") ? "menu open" : "menu closed").toBe("menu closed")
        expect(faces().every(f => f.startsWith("B"))).toBe(true)
        log.undo()
        expect(faces()).toEqual(before)
        // Italic is on at the active cell: the chip takes it off everywhere.
        openMenuOn("f6", sheet, 2, 2, RANGE)
        magerie.injectClickOnElement("sheet-format-italic")
        flushAll()
        expect(faces().every(f => f[1] === "-")).toBe(true)
        // Underline, ringed after.
        openMenuOn("f6", sheet, 2, 2, RANGE)
        magerie.injectClickOnElement("sheet-format-underline")
        flushAll()
        expect(faces().every(f => f[2] === "U")).toBe(true)
        openMenuOn("f6", sheet, 2, 2, RANGE)
        expect(ringed("sheet-format-underline")).toBe(true)
        expect(log.getActionsByScope("node:f6").map(a => a.kind)).toEqual(["sheet-edit", "sheet-edit"])
    })

    test("B on a partly bold cell bolds all of it; the cell's other part styles stay", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f7", log)
        expect(magerie.sheet!.importHtml(sheet, 0, 2, 2, "<table><tr><td>The <b>bold</b> and <i>slanted</i></td></tr></table>")?.rows).toBe(1)
        expect((magerie.sheet!.cellRuns(sheet, 0, 2, 2) ?? []).map(r => r.bold === true ? "b" : r.italic === true ? "i" : "?")).toEqual(["b", "i"])
        openMenuOn("f7", sheet, 2, 2)
        expect(ringed("sheet-format-bold")).toBe(false)
        magerie.injectClickOnElement("sheet-format-bold")
        flushAll()
        expect(magerie.sheet!.cellStyle(sheet, 0, 2, 2)!.bold).toBe(true)
        // The bold run is gone (the cell is bold), the italic one stays.
        expect((magerie.sheet!.cellRuns(sheet, 0, 2, 2) ?? []).map(r => `${r.text}:${r.bold ?? "-"}:${r.italic ?? "-"}`)).toEqual(["slanted:-:true"])
    })

    test("Merge cells joins the selection into one cell with the first value, drawn as one; Unmerge splits it; each one undo step", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f8", log)
        // C2 is the first value reading across, then down; B3 goes.
        magerie.sheet!.setInput(sheet, 0, 2, 3, "WWWWWWWWWWWWWWWWWWWWWWWW")
        magerie.sheet!.setInput(sheet, 0, 3, 2, "gone")
        // Ink inside a cell's rect (3 points in from its edges and the
        // selection's stroke), against the ground of an empty cell (F6).
        const inkIn = (row: number, column: number) => {
            magerie.forceRender()
            const grid = magerie.findElementByTestId("spreadsheet-grid-f8") as unknown as SpreadsheetElement
            const r = grid.cellRect(row, column)!
            const g = getRect("spreadsheet-grid-f8")
            const e = grid.cellRect(6, 5)!
            const bg = magerie.readPixel(Math.round(g.x + e.x + e.width / 2), Math.round(g.y + e.y + e.height / 2))!
            let ink = 0
            for (let y = Math.ceil(g.y + r.y + 3); y < g.y + r.y + r.height - 3; y++) {
                for (let x = Math.ceil(g.x + r.x + 3); x < g.x + r.x + r.width - 3; x++) {
                    const px = magerie.readPixel(x, y)!
                    if (Math.abs(px.r - bg.r) + Math.abs(px.g - bg.g) + Math.abs(px.b - bg.b) > 60) ink++
                }
            }
            return ink
        }
        // Before (the menu, opened over B2, would hide it): B2 is empty, the
        // long text is C2's and clipped to C2.
        expect(inkIn(2, 2)).toBe(0)
        openMenuOn("f8", sheet, 2, 2, RANGE)
        expect(getText("context-menu-item-4-label")).toBe("Merge cells")
        expectElement("context-menu-item-4-label").toMeetWCAG("AA", "context-menu")
        magerie.injectClickOnElement("context-menu-item-4")
        flushAll()
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([[2, 2, 3, 3]])
        expect([[2, 2], [2, 3], [3, 2], [3, 3]].map(([r, c]) => magerie.sheet!.formattedValue(sheet, 0, r, c)))
            .toEqual(["WWWWWWWWWWWWWWWWWWWWWWWW", "", "", ""])
        // Drawn as one: the merged cell's rect spans both columns and rows,
        // and its text (at its foot) now runs on into what was C3 (the grid
        // lays out on its next frame).
        magerie.forceRender()
        const grid = magerie.findElementByTestId("spreadsheet-grid-f8") as unknown as SpreadsheetElement
        const merged = grid.cellRect(2, 2)!, corner = grid.cellRect(3, 3)!
        expect([Math.round(merged.x + merged.width), Math.round(merged.y + merged.height)])
            .toEqual([Math.round(corner.x + corner.width), Math.round(corner.y + corner.height)])
        expect(inkIn(3, 3) > 20).toBe(true)
        // One undo: both values back, no merge.
        log.undo()
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([])
        expect([magerie.sheet!.formattedValue(sheet, 0, 2, 3), magerie.sheet!.formattedValue(sheet, 0, 3, 2)]).toEqual(["WWWWWWWWWWWWWWWWWWWWWWWW", "gone"])
        log.redo()
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([[2, 2, 3, 3]])
        // On the merged cell the item reads Unmerge cells.
        openMenuOn("f8", sheet, 2, 2)
        expect(getText("context-menu-item-4-label")).toBe("Unmerge cells")
        magerie.injectClickOnElement("context-menu-item-4")
        flushAll()
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([])
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 2)).toBe("WWWWWWWWWWWWWWWWWWWWWWWW")
        log.undo()
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([[2, 2, 3, 3]])
    })

    test("a double press anywhere in a merged cell edits it over its whole span; no Merge on one cell or whole columns", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f9", log)
        magerie.sheet!.setInput(sheet, 0, 2, 2, "big")
        expect(magerie.sheet!.merge(sheet, 0, 2, 2, 3, 3)).toBe(1)
        // A press elsewhere first (it selects the node and gives the grid
        // the keys), then one on the merged cell's bottom-right part and one
        // on its top-right: two parts of the one cell.
        const away = cellCentre("f9", 5, 5)
        clickAt(away.x, away.y)
        flushAll()
        const p = cellCentre("f9", 3, 3)
        clickAt(p.x, p.y)
        flushAll()
        expect([magerie.sheet!.view(sheet)!.row, magerie.sheet!.view(sheet)!.column]).toEqual([2, 2])
        const q = cellCentre("f9", 2, 3)
        clickAt(q.x, q.y)
        flushAll()
        expectElement("spreadsheet-editor-f9").toBeVisible()
        const grid = magerie.findElementByTestId("spreadsheet-grid-f9") as unknown as SpreadsheetElement
        const merged = grid.cellRect(2, 2)!
        // The editor's box, its accent edge, over the span (its field sits
        // where the cell draws the text: one line low in a tall cell).
        const g = getRect("spreadsheet-grid-f9"), ed = getRect("spreadsheet-editor-box-f9")
        expect(Math.abs(ed.x - (g.x + merged.x)) <= 4 && Math.abs(ed.width - merged.width) <= 6).toBe(true)
        expect(Math.abs(ed.y - (g.y + merged.y)) <= 4 && Math.abs(ed.height - merged.height) <= 6).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        // One cell, and whole columns: no Merge.
        focused.add("f9")
        const labels = () => Array.from({ length: 30 }, (_, i) => magerie.findElementByTestId(`context-menu-item-${i}-label`) ? getText(`context-menu-item-${i}-label`) : null).filter(Boolean)
        openMenuOn("f9", sheet, 5, 5, [5, 5, 5, 5])
        expect(labels().includes("Cut") && !labels().includes("Merge cells")).toBe(true)
        pressKey("Escape", "Escape")
        openMenuOn("f9", sheet, 5, 5, [1, 5, 1048576, 6])
        expect(labels().includes("Cut") && !labels().includes("Merge cells")).toBe(true)
    })

    test("an app's table with merged cells (colspan, rowspan) pastes them merged", () => {
        const log = new ActionLog()
        const sheet = mountSheet("f10", log)
        const sheetsHtml = "<google-sheets-html-origin><table><tbody><tr><td colspan=\"2\" style=\"font-weight:bold\">Q1</td><td>x</td></tr><tr><td rowspan=\"2\">North</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>"
        const done = magerie.sheet!.importHtml(sheet, 0, 1, 1, sheetsHtml)
        expect(done?.rows).toBe(3)
        expect(magerie.sheet!.merges(sheet, 0)).toEqual([[1, 1, 1, 2], [2, 1, 3, 1]])
        expect([magerie.sheet!.formattedValue(sheet, 0, 1, 3), magerie.sheet!.formattedValue(sheet, 0, 3, 2)]).toEqual(["x", "3"])
    })
})
