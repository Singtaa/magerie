// Line breaks in a sheet's cells: Option+Enter (Alt+Enter on
// Windows) breaks the line in the cell editor while Enter still keeps the
// edit; the editor grows a line at a time; a cell with line breaks draws
// every line, wrap or no wrap, and its row grows to fit them unless the user
// sized the row; a merged cell lays its lines across its whole span; a
// pasted cell keeps its break; one Cmd+Z takes the edit back.

import React from "react"
import {
    describe,
    test,
    expect,
    afterEach,
    mountTestHarness,
    flushAll,
    click,
    pressKey,
    type,
    primaryModifier,
    settle,
    getRect,
    getText,
    expectElement,
    auditLayout,
    readRegion,
} from "./framework"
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

async function openEditor(id: string, sheet: string, row: number, column: number): Promise<void> {
    magerie.sheet!.selectCell(sheet, row, column)
    key("F2")
    await settle("the editor takes focus", () => magerie.getFocusedTestId() === `spreadsheet-editor-${id}`, { budgetMs: 3000 })
}

function gridEl(id: string): { el: SpreadsheetElement; x: number; y: number } {
    magerie.forceRender()
    const g = getRect(`spreadsheet-grid-${id}`)
    return { el: magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement, x: g.x, y: g.y }
}

/** Rows of the cell (from its top) that hold text ink: pixels far from the
 *  cell's ground (a corner the text never reaches). */
function inkRows(id: string, row: number, column: number): { height: number; rows: number[] } {
    const { el, x, y } = gridEl(id)
    const r = el.cellRect(row, column)!
    const cell = readRegion({ x: x + r.x, y: y + r.y, width: r.width, height: r.height })
    const ground = cell.at(cell.width - 3, 2)
    const rows: number[] = []
    for (let dy = 2; dy < cell.height - 2; dy++) {
        for (let dx = 2; dx < cell.width - 2; dx++) {
            const p = cell.at(dx, dy)
            if (Math.abs(p.r - ground.r) + Math.abs(p.g - ground.g) + Math.abs(p.b - ground.b) > 150) {
                rows.push(dy)
                break
            }
        }
    }
    return { height: r.height, rows }
}

/** The bands of rows holding ink in a screen region, [first, last] from its
 *  top: one per line of text drawn. */
function inkBands(region: { x: number; y: number; width: number; height: number }): [number, number][] {
    const px = readRegion(region)
    // Inside any edge (the editor's accent border is 2 px), right of the text.
    const ground = px.at(px.width - 8, Math.floor(px.height / 2))
    const out: [number, number][] = []
    for (let dy = 0; dy < px.height; dy++) {
        let lit = false
        for (let dx = 6; dx < Math.min(px.width - 6, 120); dx++) {
            const p = px.at(dx, dy)
            if (Math.abs(p.r - ground.r) + Math.abs(p.g - ground.g) + Math.abs(p.b - ground.b) > 150) { lit = true; break }
        }
        if (!lit) continue
        const last = out[out.length - 1]
        if (last && last[1] >= dy - 1) last[1] = dy
        else out.push([dy, dy])
    }
    return out
}

/** Separate bands of ink rows: one per line of text drawn. */
function bands(rows: number[]): number {
    let n = 0
    for (let i = 0; i < rows.length; i++) if (i === 0 || rows[i] > rows[i - 1] + 1) n++
    return n
}

describe("spreadsheet line breaks in cells", () => {
    // The copies here write the system clipboard: leave it empty, or a later
    // file's paste reads this file's table (a Cmd+V made a sheet in m100).
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    test("Option/Alt+Enter breaks the line, Enter keeps the edit, and the cell draws both lines in a row grown to fit", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("ml1", log)
        await selectAndFocus("ml1")
        const before = gridEl("ml1").el.cellRect(2, 1)!.height
        await openEditor("ml1", sheet, 2, 1)
        type("spreadsheet-editor-ml1", "first")
        const editorBefore = getRect("spreadsheet-editor-ml1").height
        key("Enter", magerie.Modifier.Alt)
        flushAll()
        // Still editing: the break is in the field, not a commit.
        expect(magerie.getFocusedTestId()).toBe("spreadsheet-editor-ml1")
        type("spreadsheet-editor-ml1", "second")
        flushAll()
        // The bar above the grid keeps to one line: the break shows as a mark.
        expect(getText("spreadsheet-content-ml1")).toBe("first ↵ second")
        // The editor grew a line.
        expect(getRect("spreadsheet-editor-ml1").height).toBeGreaterThan(editorBefore + 8)
        expectElement("spreadsheet-editor-box-ml1").toBeVisible()
        key("Enter")
        await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-ml1", { budgetMs: 3000 })
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("first\nsecond")
        // Enter moved down, as ever.
        expect(magerie.sheet!.view(sheet)!.row).toBe(3)

        // The row grew, and both lines draw (no Wrap set on the cell).
        const ink = inkRows("ml1", 2, 1)
        expect(ink.height).toBeGreaterThan(before + 10)
        expect(bands(ink.rows)).toBe(2)
        expect(auditLayout("node-ml1").filter(i => i.severity === "error")).toHaveLength(0)

        // One undo step takes the edit and the height back.
        log.undo()
        flushAll()
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("")
        expect(gridEl("ml1").el.cellRect(2, 1)!.height).toBe(before)
    })

    test("a row the user sized keeps its height, and a merged cell lays its lines across its span", async () => {
        const sheet = mountSheet("ml2")
        await selectAndFocus("ml2")
        const sheetApi = magerie.sheet!
        expect(sheetApi.resize(sheet, 0, "row", 1, 1, 30)).toBe(true)
        expect(sheetApi.setEditText(sheet, 0, 1, 1, "a\nb\nc")).toBe(true)
        expect(gridEl("ml2").el.cellRect(1, 1)!.height).toBe(30)

        // Merged across three columns, one row: the row fits both lines, and
        // the second line draws past the first column.
        expect(sheetApi.setEditText(sheet, 0, 3, 1, "top line\nsecond line that runs on past the first column")).toBe(true)
        expect(sheetApi.merge(sheet, 0, 3, 1, 3, 3)).toBeGreaterThan(0)
        flushAll()
        const { el, x, y } = gridEl("ml2")
        const merged = el.cellRect(3, 1)!
        expect(merged.height).toBeGreaterThan(gridEl("ml2").el.cellRect(2, 1)!.height + 10)
        const ink = inkRows("ml2", 3, 1)
        expect(bands(ink.rows)).toBe(2)
        // Ink in the bottom half beyond column A's width.
        const colA = el.cellRect(1, 1)!.width
        const right = readRegion({ x: x + merged.x + colA + 4, y: y + merged.y + merged.height / 2, width: Math.max(4, merged.width - colA - 8), height: merged.height / 2 - 2 })
        const ground = right.at(right.width - 2, 1)
        let lit = 0
        for (let dx = 0; dx < right.width; dx++) {
            for (let dy = 0; dy < right.height; dy++) {
                const p = right.at(dx, dy)
                if (Math.abs(p.r - ground.r) + Math.abs(p.g - ground.g) + Math.abs(p.b - ground.b) > 150) lit++
            }
        }
        expect(lit).toBeGreaterThan(10)
    })

    test("a cell draws its lines where its editor does: none clipped, the same spacing, several lines at the top, plain, merged, a blank line, a tall row", async () => {
        const sheet = mountSheet("ml4")
        await selectAndFocus("ml4")
        const cases: [number, number, string, number][] = [
            [2, 1, "Hello moto\nSecond line\nWhat is **this**?", 3],
            [6, 1, "Hello moto\n\nWhat is **this**?", 2],
            [10, 1, "- one\n- two", 2],
            [14, 1, "Hello moto\n\nWhat is **this**?", 2],
            // Rows taller than their text: several lines sit at
            // the top, where the editor types them; one line keeps Excel's
            // bottom, and the editor puts it there too.
            [18, 1, "Tall row\ntwo lines", 2],
            [22, 1, "One line in a tall row", 1],
        ]
        for (const [row, column, text] of cases) expect(magerie.sheet!.setEditText(sheet, 0, row, column, text)).toBe(true)
        expect(magerie.sheet!.resize(sheet, 0, "row", 18, 18, 90)).toBe(true)
        expect(magerie.sheet!.resize(sheet, 0, "row", 22, 22, 60)).toBe(true)
        // Merged across three columns, as in a real sheet; and across three
        // columns and down two rows, which the row fit must grow to hold.
        expect(magerie.sheet!.merge(sheet, 0, 6, 1, 6, 3)).toBeGreaterThan(0)
        expect(magerie.sheet!.merge(sheet, 0, 14, 1, 15, 3)).toBeGreaterThan(0)
        flushAll()
        for (const [row, column, , lines] of cases) {
            // Each case at the top of the grid.
            magerie.sheet!.scrollTo(sheet, row, 1)
            flushAll()
            const { el, x, y } = gridEl("ml4")
            const r = el.cellRect(row, column)!
            const drawn = inkBands({ x: x + r.x, y: y + r.y, width: Math.min(r.width, 140), height: r.height })
            // Every line drawn whole: none touches the cell's top or bottom.
            expect(drawn.length).toBe(lines)
            expect(drawn[0][0]).toBeGreaterThan(2)
            expect(drawn[drawn.length - 1][1]).toBeLessThan(r.height - 2)
            // Several lines start at the top margin; one line in a tall row sits low.
            if (lines > 1) expect(drawn[0][0]).toBeLessThan(14)
            else expect(drawn[0][0]).toBeGreaterThan(r.height / 2)
            // The editor on the same cell draws the same lines at the same places.
            magerie.sheet!.selectCell(sheet, row, column)
            key("F2")
            await settle("the editor takes focus", () => magerie.getFocusedTestId() === "spreadsheet-editor-ml4", { budgetMs: 3000 })
            // Text only: the caret at the end of the last line is taller than
            // the glyphs (on DirectWrite by 4 px each way) and would read as ink.
            ;(magerie.findElementByTestId("spreadsheet-editor-ml4") as unknown as TextInputElement).setCursorVisible(false)
            magerie.forceRender()
            const box = getRect("spreadsheet-editor-box-ml4")
            const editing = inkBands({ x: box.x, y: box.y + 3, width: Math.min(box.width, 140), height: box.height - 6 }).map(([a, b]): [number, number] => [a + 3, b + 3])
            key("Escape")
            await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-ml4", { budgetMs: 3000 })
            expect(editing.length).toBe(lines)
            // Within a pixel; on a miss the message carries both, for the platform log.
            const off = editing.some((band, i) => Math.abs(band[0] - drawn[i][0]) >= 2)
            expect(off ? `row ${row}: grid ${JSON.stringify(drawn)} (cell ${r.height}) vs editor ${JSON.stringify(editing)} (box ${box.height})` : "lines match").toBe("lines match")
        }
    })

    test("a pasted cell keeps its line break and its row fits it", async () => {
        const sheet = mountSheet("ml3")
        await selectAndFocus("ml3")
        const before = gridEl("ml3").el.cellRect(1, 1)!.height
        // Excel and Sheets quote a cell holding a break in the copy's TSV.
        expect(magerie._setClipboardForTests({ text: "\"two\nlines\"\tnext", tsv: "\"two\nlines\"\tnext" })).toBe(true)
        magerie.sheet!.selectCell(sheet, 1, 1)
        key("v", primaryModifier())
        flushAll()
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("two\nlines")
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 2)).toBe("next")
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("")
        const ink = inkRows("ml3", 1, 1)
        expect(ink.height).toBeGreaterThan(before + 10)
        expect(bands(ink.rows)).toBe(2)
    })
})
