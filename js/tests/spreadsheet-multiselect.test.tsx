// A selection of several ranges in a sheet: Cmd+click (Ctrl on
// Windows) adds a cell, Cmd+drag a range, Cmd+click on a header a row or a
// column, and each shows selected. Bold, colours, number formats and Clear
// act on every range as one undo step. A copy of ranges in the same rows or
// the same columns joins them, as Excel's does; any other copy, or a cut,
// takes the last range and says so. Merge and the fill handle need one
// range. A plain click, an arrow or an edit of the sheet's shape leaves one.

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
    dragFromTo,
    getRect,
    getText,
    pressKey,
    pointerSequence,
    primaryModifier,
    readRegion,
    settle,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import { ActionLog } from "../src/actions"
import { AppOverlayProvider, ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import type { SpreadsheetElement } from "../src/magerie"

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

function grid(id: string): { el: SpreadsheetElement; x: number; y: number } {
    magerie.forceRender()
    const g = getRect(`spreadsheet-grid-${id}`)
    return { el: magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement, x: g.x, y: g.y }
}

function cellCentre(id: string, row: number, column: number): { x: number; y: number } {
    const { el, x, y } = grid(id)
    const r = el.cellRect(row, column)
    expect(r === null ? `cell ${row},${column} not laid out` : "laid out").toBe("laid out")
    return { x: x + r!.x + r!.width / 2, y: y + r!.y + r!.height / 2 }
}

/** A cell's ground: a pixel near its top-left corner, clear of any text. */
function cellGround(id: string, row: number, column: number): { r: number; g: number; b: number } {
    const { el, x, y } = grid(id)
    const r = el.cellRect(row, column)!
    return readRegion({ x: x + r.x + 4, y: y + r.y + 4, width: 1, height: 1 }).at(0, 0)
}

const cmd = () => primaryModifier()
const ranges = (sheet: string) => magerie.sheet!.ranges(sheet)
const labels = () => Array.from({ length: 30 }, (_, i) => magerie.findElementByTestId(`context-menu-item-${i}-label`) ? getText(`context-menu-item-${i}-label`) : null).filter(Boolean)

/** Clicks a cell plainly (selecting it and giving the grid the keys). */
function press(id: string, row: number, column: number, modifiers = 0): void {
    const p = cellCentre(id, row, column)
    clickAt(p.x, p.y, { modifiers })
    flushAll()
}

describe("spreadsheet multi-select", () => {
    // The copies here write the system clipboard: leave it empty, or a later
    // file's paste reads this file's table (a Cmd+V made a sheet in m100).
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    test("Cmd/Ctrl+click adds a cell, Cmd/Ctrl+drag a range, a header a row; each draws selected; a plain click leaves one", async () => {
        const sheet = mountSheet("ms1", new ActionLog())
        press("ms1", 1, 1)
        await settle("the grid takes focus", () => magerie.getFocusedTestId() === "spreadsheet-grid-ms1", { budgetMs: 3000 })
        const plain = cellGround("ms1", 5, 2)
        press("ms1", 3, 3, cmd())
        expect(ranges(sheet)).toEqual([[1, 1, 1, 1], [3, 3, 3, 3]])
        // A Cmd+drag adds a range and grows it.
        const from = cellCentre("ms1", 5, 1), to = cellCentre("ms1", 6, 2)
        dragFromTo(from.x, from.y, to.x, to.y, { steps: 6, modifiers: cmd() })
        expect(ranges(sheet)).toEqual([[1, 1, 1, 1], [3, 3, 3, 3], [5, 1, 6, 2]])
        // The ranges before the active one draw selected, not only the active.
        const a1 = cellGround("ms1", 1, 1), c3 = cellGround("ms1", 3, 3)
        const tinted = (p: { r: number; g: number; b: number }) => Math.abs(p.b - plain.b) + Math.abs(p.g - plain.g) > 12
        expect([tinted(a1), tinted(c3)]).toEqual([true, true])
        // A Cmd+click on a row number adds the row.
        const { el, x, y } = grid("ms1")
        const row8 = el.cellRect(8, 1)!
        clickAt(x + 6, y + row8.y + row8.height / 2, { modifiers: cmd() })
        flushAll()
        expect(ranges(sheet).at(-1)).toEqual([8, 1, 8, 16384])
        // A plain click leaves one range.
        press("ms1", 2, 4)
        expect(ranges(sheet)).toEqual([[2, 4, 2, 4]])
    })

    test("bold, a format key and Delete act on every range as one undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("ms2", log)
        for (const [r, c] of [[1, 1], [3, 3], [4, 3]]) magerie.sheet!.setInput(sheet, 0, r, c, "12")
        press("ms2", 1, 1)
        await settle("the grid takes focus", () => magerie.getFocusedTestId() === "spreadsheet-grid-ms2", { budgetMs: 3000 })
        const from = cellCentre("ms2", 3, 3), to = cellCentre("ms2", 4, 3)
        dragFromTo(from.x, from.y, to.x, to.y, { steps: 4, modifiers: cmd() })
        expect(ranges(sheet).length).toBe(2)
        pressKey("b", "b", cmd())
        flushAll()
        const bold = (r: number, c: number) => magerie.sheet!.cellStyle(sheet, 0, r, c)!.bold
        expect([bold(1, 1), bold(3, 3), bold(4, 3), bold(2, 2)]).toEqual([true, true, true, false])
        // Percent on both.
        pressKey("%", "5", cmd() | magerie.Modifier.Shift)
        flushAll()
        const shown = () => [magerie.sheet!.formattedValue(sheet, 0, 1, 1), magerie.sheet!.formattedValue(sheet, 0, 3, 3), magerie.sheet!.formattedValue(sheet, 0, 4, 3)]
        expect(shown()).toEqual(["1200.00%", "1200.00%", "1200.00%"])
        // Delete clears every range.
        pressKey("Delete", "Delete")
        flushAll()
        expect(shown()).toEqual(["", "", ""])
        // One undo step each: the clear, the format, the bold, on every range.
        log.undo()
        flushAll()
        expect(shown()).toEqual(["1200.00%", "1200.00%", "1200.00%"])
        log.undo()
        flushAll()
        expect(shown()).toEqual(["12", "12", "12"])
        expect([bold(1, 1), bold(3, 3), bold(4, 3)]).toEqual([true, true, true])
        log.undo()
        flushAll()
        expect([bold(1, 1), bold(3, 3), bold(4, 3)]).toEqual([false, false, false])
        // Undo leaves one range (it may move cells).
        expect(ranges(sheet).length).toBe(1)
    })

    test("ranges in the same rows copy joined; others copy the last range and say so", async () => {
        const sheet = mountSheet("ms3", new ActionLog())
        for (let r = 1; r <= 3; r++) for (let c = 1; c <= 3; c++) magerie.sheet!.setInput(sheet, 0, r, c, `${"ABC"[c - 1]}${r}`)
        press("ms3", 1, 1)
        await settle("the grid takes focus", () => magerie.getFocusedTestId() === "spreadsheet-grid-ms3", { budgetMs: 3000 })
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 1)
        magerie.sheet!.addRange(sheet, 1, 3, 2, 3)
        pressKey("c", "c", cmd())
        flushAll()
        expect(magerie.getClipboardText()).toBe("A1\tC1\nA2\tC2")
        expect(magerie.findElementByTestId("spreadsheet-toast-ms3") ?? null).toBe(null)
        // Neither the same rows nor the same columns: the last range, and a note.
        magerie.sheet!.selectCell(sheet, 1, 1)
        magerie.sheet!.addRange(sheet, 3, 2, 3, 3)
        pressKey("c", "c", cmd())
        flushAll()
        expect(magerie.getClipboardText()).toBe("B3\tC3")
        expect(getText("spreadsheet-toast-ms3")).toBe("Copied the last range only")
        expectElement("spreadsheet-toast-ms3").toBeVisible()
        expectElement("spreadsheet-toast-ms3").toMeetWCAG("AA")
    })

    test("a right-click in any range keeps them all, and the menu has no Merge", async () => {
        const sheet = mountSheet("ms4", new ActionLog())
        press("ms4", 1, 1)
        await settle("the grid takes focus", () => magerie.getFocusedTestId() === "spreadsheet-grid-ms4", { budgetMs: 3000 })
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 2)
        magerie.sheet!.addRange(sheet, 4, 4, 5, 5)
        // Right-click in the first range, not the active one.
        const p = cellCentre("ms4", 2, 2)
        pointerSequence([{ type: "down", x: p.x, y: p.y, button: 2 }, { type: "up", x: p.x, y: p.y, button: 2 }])
        flushAll()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        expect(ranges(sheet)).toEqual([[1, 1, 2, 2], [4, 4, 5, 5]])
        expect(labels().includes("Cut") && !labels().includes("Merge cells")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
    })
})
