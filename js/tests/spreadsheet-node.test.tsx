// The Spreadsheet node (#1088 phase 1): the native grid on the board, with
// Sheets / Excel selection and keys. The workbook is the node's
// (sheet/sheetDirectory.ts), so the selection the keys and presses make
// is read back from the workbook's own view.

import React from "react"
import {
    describe,
    test,
    expect,
    afterEach,
    expectElement,
    mountTestHarness,
    flushAll,
    click,
    clickAt,
    dragFromTo,
    pressKey,
    getRect,
    getText,
    getTextInputElement,
    type,
    primaryModifier,
    auditLayout,
    scroll,
    settle,
    pointerSequence,
    repoPath,
} from "./framework"
import { ActionLog } from "../src/actions"
import { ContextMenuProvider } from "../src/components"
import { getNodeRegistry } from "../src/nodes"
import { createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import { peekSheetForNode, releaseAllSheets, seedSpreadsheetFromPaste } from "../src/spreadsheet"
import type { SpreadsheetElement } from "../src/magerie"
import { createMockContext } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph } from "../src/node-graph/types"
import { isWindowsPlatform } from "../src/utils"


function mountSheet(id: string, actionLog?: ActionLog): string {
    const node = createGraphNode({ type: "spreadsheet", x: 40, y: 40, id, label: "Sheet" })
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} actionLog={actionLog} /></ContextMenuProvider>)
    flushAll()
    const sheetId = peekSheetForNode(id)
    expect(sheetId === undefined ? "no workbook" : "workbook").toBe("workbook")
    return sheetId!
}

function grid(id: string): SpreadsheetElement {
    return magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement
}

// A cell's centre on screen.
function cellCentre(id: string, row: number, column: number): { x: number; y: number } {
    magerie.forceRender()
    const r = grid(id).cellRect(row, column)
    expect(r === null ? `cell ${row},${column} not laid out` : "laid out").toBe("laid out")
    const g = getRect(`spreadsheet-grid-${id}`)
    // cellRect is in layout points; at the harness's 100% zoom they are screen points.
    return { x: g.x + r!.x + r!.width / 2, y: g.y + r!.y + r!.height / 2 }
}

async function selectAndFocus(id: string): Promise<void> {
    click(`node-${id}`)
    await settle("the grid takes focus", () => magerie.getFocusedTestId() === `spreadsheet-grid-${id}`, { budgetMs: 3000 })
}

const key = (k: string, mods = 0) => pressKey(k, k, mods)

describe("spreadsheet node - definition", () => {
    test("defaults, one Table output, and a resizable floor like Image", async () => {
        const spreadsheetNode = getNodeRegistry().get("spreadsheet")!
        expect(spreadsheetNode === undefined ? "unregistered" : "registered").toBe("registered")
        expect(spreadsheetNode.getDefaultParams()).toEqual({ fontSize: 13 })
        expect(spreadsheetNode.ports.inputs).toHaveLength(0)
        expect(spreadsheetNode.ports.outputs.map(p => p.id)).toEqual(["out-table"])
        expect(spreadsheetNode.capabilities?.userSized).toBe(true)
        expect(spreadsheetNode.capabilities?.sizing).toEqual({ kind: "floor" })
        expect(calculateNodeMinSize("spreadsheet")).toEqual({ width: 200, height: 120 })
        // No workbook yet: nothing on the wire, and none is made for asking.
        expect((await spreadsheetNode.execute(spreadsheetNode.getDefaultParams(), createMockContext())).map(o => o.output.type)).toEqual(["empty"])
    })
})

describe("spreadsheet node - on the board", () => {
    afterEach(() => releaseAllSheets())

    test("it shows a grid inside the node, and one click selects the node and gives the grid the keys", async () => {
        mountSheet("s1")
        expectElement("spreadsheet-grid-s1").toBeVisible()
        expectElement("spreadsheet-grid-s1").toBeInsideOf("node-s1")
        expect(auditLayout("node-s1").filter(i => i.severity === "error")).toHaveLength(0)
        // The click selects without moving the node.
        const before = getRect("node-s1")
        await selectAndFocus("s1")
        const after = getRect("node-s1")
        expect([after.x, after.y]).toEqual([before.x, before.y])
    })

    test("a scroll moves the sheet as every scroll in the app moves its content, on both axes", async () => {
        const sheet = mountSheet("s20")
        for (let r = 1; r <= 60; r++) magerie.sheet!.setInput(sheet, 0, r, 1, String(r))
        await selectAndFocus("s20")
        const before = cellCentre("s20", 5, 1).y
        // The settings page's convention (settings-page.test): a negative
        // deltaY brings what is below into view. Three rows of it.
        expect(scroll("spreadsheet-grid-s20", 0, -75)).toBe(true)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 4, leftColumn: 1 })
        // ...so row 5 moved up the screen.
        const after = cellCentre("s20", 5, 1).y
        expect(after < before ? "row 5 moved up" : `row 5 at ${after}, was ${before}`).toBe("row 5 moved up")
        // A negative deltaX brings what is to the right: two columns.
        expect(scroll("spreadsheet-grid-s20", -180, 0)).toBe(true)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 4, leftColumn: 3 })
        // And back the other way.
        scroll("spreadsheet-grid-s20", 180, 75)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 1, leftColumn: 1 })
    })

    test("a scroll is smooth: half a row moves the grid half a row, and a click lands on the cell under the pointer", async () => {
        const sheet = mountSheet("s21")
        for (let r = 1; r <= 60; r++) magerie.sheet!.setInput(sheet, 0, r, 1, String(r))
        await selectAndFocus("s21")
        const before = cellCentre("s21", 5, 1)
        expect(scroll("spreadsheet-grid-s21", 0, -12.5)).toBe(true)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 1, offsetY: 12.5, leftColumn: 1, offsetX: 0 })
        const after = cellCentre("s21", 5, 1)
        expect(Math.round((before.y - after.y) * 10) / 10).toBe(12.5)
        // Row 1 shows its lower half: just under the header is still row 1,
        // and 15 points under it is row 2 (row 1 without the part scroll).
        const g = getRect("spreadsheet-grid-s21")
        const header = grid("s21").getHeaderSize()!.height
        clickAt(after.x, g.y + header + 3)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 1, column: 1 })
        clickAt(after.x, g.y + header + 15)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 2, column: 1 })
        clickAt(after.x, after.y)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 5, column: 1 })
        // Sideways too: a third of a column.
        scroll("spreadsheet-grid-s21", -30, 0)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ leftColumn: 1, offsetX: 30 })
        // Past a row's end it carries into the next, and back to the top it stops.
        scroll("spreadsheet-grid-s21", 0, -50)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 3, offsetY: 12.5 })
        scroll("spreadsheet-grid-s21", 30, 500)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 1, offsetY: 0, leftColumn: 1, offsetX: 0 })
    })

    test("a mouse wheel's notch moves three rows", async () => {
        const sheet = mountSheet("s22")
        await selectAndFocus("s22")
        // One notch as each platform sends it (Mac: 10 points a line, Windows: 40).
        magerie.injectScrollOnElement("spreadsheet-grid-s22", 0, isWindowsPlatform() ? -40 : -10, { wheel: true })
        flushAll()
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 4, offsetY: 0 })
    })

    test("frozen rows stay put under a part scroll, and the scrolled row never paints over them or the header", async () => {
        const sheet = mountSheet("s23")
        magerie.sheet!.setFrozen(sheet, 0, 1, 0)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "head")
        // Row 2, the first scrolled row, filled red so any spill shows.
        magerie.sheet!.setRangeStyle(sheet, 0, 2, 1, 2, 3, "fill.color", "#FF0000")
        await selectAndFocus("s23")
        const frozenBefore = cellCentre("s23", 1, 1)
        scroll("spreadsheet-grid-s23", 0, -20)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 2, offsetY: 20 })
        expect(cellCentre("s23", 1, 1)).toEqual(frozenBefore)
        // Inside the frozen row (above row 2's visible sliver), no red.
        magerie.forceRender()
        const g = getRect("spreadsheet-grid-s23")
        const header = grid("s23").getHeaderSize()!
        const frozenRect = grid("s23").cellRect(1, 2)!
        const isRed = (x: number, y: number) => {
            const p = magerie.readPixel(Math.round(x), Math.round(y))!
            return p.r > 200 && p.g < 60 && p.b < 60
        }
        const midX = g.x + frozenRect.x + frozenRect.width / 2
        expect([isRed(midX, g.y + header.height / 2), isRed(midX, g.y + frozenRect.y + frozenRect.height / 2)]).toEqual([false, false])
        // Row 2's sliver below the frozen row is red: the liveness check.
        const row2 = grid("s23").cellRect(2, 2)!
        expect(isRed(midX, g.y + row2.y + row2.height - 2)).toBe(true)
        // A press on the frozen row hits it, not the row scrolled under it.
        clickAt(midX, g.y + frozenRect.y + frozenRect.height / 2)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 1, column: 2 })
    })

    test("an arrow onto a part-hidden top row brings it fully into view", async () => {
        const sheet = mountSheet("s24")
        await selectAndFocus("s24")
        scroll("spreadsheet-grid-s24", 0, -60)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ topRow: 3, offsetY: 10 })
        magerie.sheet!.selectCell(sheet, 4, 1)
        key("ArrowUp")
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 3, topRow: 3, offsetY: 0 })
    })

    test("a selection drag held below the cells scrolls down and selects to the edge cell; farther past scrolls faster", async () => {
        const sheet = mountSheet("s25")
        await selectAndFocus("s25")
        const g = getRect("spreadsheet-grid-s25")
        // How long a drag held `past` points below the grid takes to scroll 8 rows.
        const timeToScroll = async (past: number): Promise<number> => {
            magerie.sheet!.scrollTo(sheet, 1, 1)
            const start = cellCentre("s25", 2, 1)
            pointerSequence([{ type: "down", x: start.x, y: start.y }, { type: "move", x: start.x, y: g.y + g.height + past }])
            const t0 = Date.now()
            await settle("the sheet scrolls 8 rows", () => magerie.sheet!.view(sheet)!.topRow >= 9)
            const took = Date.now() - t0
            // The selection runs from the pressed cell to the last row on screen.
            const view = magerie.sheet!.view(sheet)!
            magerie.forceRender()
            expect(view.range[0]).toBe(2)
            expect(view.range[2] > view.topRow ? "below the top row" : `to row ${view.range[2]}`).toBe("below the top row")
            expect(grid("s25").cellRect(view.range[2], 1) === null ? "off screen" : "on screen").toBe("on screen")
            pointerSequence([{ type: "up", x: start.x, y: g.y + g.height + past }])
            // Released, it stops.
            const stopped = magerie.sheet!.view(sheet)!.topRow
            await new Promise(r => setTimeout(r, 120))
            expect(magerie.sheet!.view(sheet)!.topRow).toBe(stopped)
            return took
        }
        const near = await timeToScroll(4)
        const far = await timeToScroll(120)
        expect(far < near ? "faster farther" : `far ${far} ms, near ${near} ms`).toBe("faster farther")
    })

    test("a fill-handle drag held below the cells scrolls and fills on past the first screen", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("s26", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "1")
        magerie.sheet!.setInput(sheet, 0, 2, 1, "2")
        await selectAndFocus("s26")
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 1)
        magerie.forceRender()
        const g = getRect("spreadsheet-grid-s26")
        const a2 = grid("s26").cellRect(2, 1)!
        const handle = { x: g.x + a2.x + a2.width, y: g.y + a2.y + a2.height }
        pointerSequence([{ type: "down", x: handle.x, y: handle.y }, { type: "move", x: g.x + a2.x + 10, y: g.y + g.height + 40 }])
        await settle("the sheet scrolls past the first screen", () => magerie.sheet!.view(sheet)!.topRow >= 20)
        pointerSequence([{ type: "up", x: g.x + a2.x + 10, y: g.y + g.height + 40 }])
        flushAll()
        // The series runs on to rows that were never on the first screen.
        expect(magerie.sheet!.content(sheet, 0, 20, 1)).toBe("20")
        expect(log.getActionsByScope("node:s26").map(a => a.kind)).toEqual(["sheet-edit"])
    })

    test("a row-header drag held below scrolls rows only and selects whole rows", async () => {
        const sheet = mountSheet("s27")
        await selectAndFocus("s27")
        const g = getRect("spreadsheet-grid-s27")
        const header = grid("s27").getHeaderSize()!
        const row2 = cellCentre("s27", 2, 1)
        const at = { x: g.x + header.width / 2, y: row2.y }
        // Past the bottom and past the right edge at once: only rows move.
        pointerSequence([{ type: "down", x: at.x, y: at.y }, { type: "move", x: g.x + g.width + 60, y: g.y + g.height + 30 }])
        await settle("rows scroll", () => magerie.sheet!.view(sheet)!.topRow >= 5)
        pointerSequence([{ type: "up", x: g.x + g.width + 60, y: g.y + g.height + 30 }])
        const view = magerie.sheet!.view(sheet)!
        expect([view.leftColumn, view.offsetX]).toEqual([1, 0])
        expect([view.range[0], view.range[1], view.range[3]]).toEqual([2, 1, 16384])
        expect(view.range[2] > 2).toBe(true)
    })

    test("arrows move the workbook's selection, Shift extends it, and the command key jumps to the data's edge", async () => {
        const sheet = mountSheet("s2")
        for (let r = 1; r <= 5; r++) magerie.sheet!.setInput(sheet, 0, r, 1, String(r))
        await selectAndFocus("s2")

        key("ArrowDown")
        key("ArrowDown")
        key("ArrowRight")
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 3, column: 2 })

        key("ArrowRight", magerie.Modifier.Shift)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 3, column: 2, range: [3, 2, 3, 3] })

        magerie.sheet!.selectCell(sheet, 1, 1)
        key("ArrowDown", primaryModifier())
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 5, column: 1 })
        // The node did not move under the keys (the board's arrow nudge is held off).
        expect(magerie.getFocusedTestId()).toBe("spreadsheet-grid-s2")
    })

    test("a press on a cell selects it, a Shift-press extends, a column header takes the column", async () => {
        const sheet = mountSheet("s3")
        await selectAndFocus("s3")

        const b3 = cellCentre("s3", 3, 2)
        clickAt(b3.x, b3.y)
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 3, column: 2, range: [3, 2, 3, 2] })

        const c5 = cellCentre("s3", 5, 3)
        clickAt(c5.x, c5.y, { modifiers: magerie.Modifier.Shift })
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 3, column: 2, range: [3, 2, 5, 3] })

        const header = grid("s3").getHeaderSize()!
        const d1 = cellCentre("s3", 1, 4)
        clickAt(d1.x, d1.y - header.height + 2)
        expect(magerie.sheet!.view(sheet)!.range).toEqual([1, 4, 1048576, 4])
    })

    test("unselected, a drag on the grid moves the node and leaves the selection alone", () => {
        const sheet = mountSheet("s4")
        const before = getRect("node-s4")
        const viewBefore = magerie.sheet!.view(sheet)
        const from = cellCentre("s4", 3, 2)
        dragFromTo(from.x, from.y, from.x + 60, from.y + 40)
        flushAll()
        const after = getRect("node-s4")
        expect(Math.round(after.x - before.x)).toBe(60)
        expect(Math.round(after.y - before.y)).toBe(40)
        expect(magerie.sheet!.view(sheet)).toEqual(viewBefore)
    })

    test("the workbook outlives a remount: the node finds the same one, cells and all", () => {
        const sheet = mountSheet("s5")
        magerie.sheet!.setInput(sheet, 0, 2, 2, "=6*7")
        const again = mountSheet("s5")
        expect(again).toBe(sheet)
        expect(magerie.sheet!.formattedValue(again, 0, 2, 2)).toBe("42")
    })
})

describe("spreadsheet node - editing", () => {
    afterEach(() => releaseAllSheets())

    // The editor puts its caret after what it holds a timer after focus
    // (TextInput's `selection`, read on focus): a key typed before it lands
    // goes in front (an "0" typed into "=1+1" read "0=1+1").
    const editorFocused = (id: string) => settle("the editor takes focus, its caret after what it holds", () => {
        if (magerie.getFocusedTestId() !== `spreadsheet-editor-${id}`) return false
        const input = getTextInputElement(`spreadsheet-editor-${id}`)
        const end = input.getText().length
        const sel = input.getSelection()
        return sel.start === end && sel.end === end
    }, { budgetMs: 3000 })
    const gridFocused = (id: string) => settle("the grid takes focus back", () => magerie.getFocusedTestId() === `spreadsheet-grid-${id}`, { budgetMs: 3000 })
    const steps = (log: ActionLog, id: string) => log.getActionsByScope(`node:${id}`).map(a => a.kind)

    test("a typed key opens the editor over the cell with that key; Enter writes the cell, moves down, and is one undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("e1", log)
        await selectAndFocus("e1")
        expect(getText("spreadsheet-address-e1")).toBe("A1")

        key("=")
        await editorFocused("e1")
        expectElement("spreadsheet-editor-e1").toBeVisible()
        expectElement("spreadsheet-editor-e1").toBeInsideOf("node-e1")
        type("spreadsheet-editor-e1", "6*7")
        // The formula bar shows the draft as it is typed.
        expect(getText("spreadsheet-content-e1")).toBe("=6*7")

        key("Enter")
        await gridFocused("e1")
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("42")
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 2, column: 1 })
        expect(getText("spreadsheet-address-e1")).toBe("A2")
        expect(steps(log, "e1")).toEqual(["sheet-edit"])

        log.undo()
        expect(magerie.sheet!.content(sheet, 0, 1, 1)).toBe("")
        log.redo()
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("42")
    })

    test("with the grid focused, Cmd+Z takes the last cell back, Cmd+Shift+Z and Cmd+Y put it back", async () => {
        const log = new ActionLog()
        // The board's Undo and Redo wired to the log, as App wires them.
        const node = createGraphNode({ type: "spreadsheet", x: 40, y: 40, id: "undo1", label: "Sheet" })
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [node], connections: [] }} actionLog={log} graphUndo={() => log.undo()} graphRedo={() => log.redo()} />)
        flushAll()
        const sheet = peekSheetForNode("undo1")!
        await selectAndFocus("undo1")
        key("7")
        await editorFocused("undo1")
        key("Enter")
        await gridFocused("undo1")
        // Back on the cell, so the formula bar shows what it holds.
        key("ArrowUp")
        const shown = () => [getText("spreadsheet-address-undo1"), getText("spreadsheet-content-undo1"), magerie.sheet!.content(sheet, 0, 1, 1)]
        expect(shown()).toEqual(["A1", "7", "7"])

        pressKey("z", "KeyZ", primaryModifier())
        flushAll()
        expect(shown()).toEqual(["A1", "", ""])
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
        flushAll()
        expect(shown()).toEqual(["A1", "7", "7"])
        pressKey("z", "KeyZ", primaryModifier())
        flushAll()
        pressKey("y", "KeyY", primaryModifier())
        flushAll()
        expect(shown()).toEqual(["A1", "7", "7"])
        // The keys stay the grid's.
        expect(magerie.getFocusedTestId()).toBe("spreadsheet-grid-undo1")
    })

    test("Escape closes the editor and leaves the cell and the history as they were", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("e2", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "keep")
        await selectAndFocus("e2")
        key("9")
        await editorFocused("e2")
        expect(getText("spreadsheet-content-e2")).toBe("9")
        key("Escape")
        await gridFocused("e2")
        expect(magerie.sheet!.content(sheet, 0, 1, 1)).toBe("keep")
        expect(steps(log, "e2")).toEqual([])
    })

    test("Enter on a cell edits what it holds; Tab writes it and moves right", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("e3", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "=1+1")
        await selectAndFocus("e3")
        key("Enter")
        await editorFocused("e3")
        expect(getText("spreadsheet-editor-e3")).toBe("=1+1")
        type("spreadsheet-editor-e3", "0")
        key("Tab")
        await gridFocused("e3")
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("11")
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 1, column: 2 })
        expect(steps(log, "e3")).toEqual(["sheet-edit"])
    })

    test("a double press on a cell edits it", async () => {
        const sheet = mountSheet("e4")
        magerie.sheet!.setInput(sheet, 0, 2, 2, "hello")
        await selectAndFocus("e4")
        const b2 = cellCentre("e4", 2, 2)
        clickAt(b2.x, b2.y)
        clickAt(b2.x, b2.y)
        await editorFocused("e4")
        expect(getText("spreadsheet-editor-e4")).toBe("hello")
        key("Escape")
        await gridFocused("e4")
    })

    test("Delete clears the selection in one undo step, and undo brings the values back", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("e5", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "1")
        magerie.sheet!.setInput(sheet, 0, 2, 1, "2")
        await selectAndFocus("e5")
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 1)
        key("Delete")
        expect([magerie.sheet!.content(sheet, 0, 1, 1), magerie.sheet!.content(sheet, 0, 2, 1)]).toEqual(["", ""])
        expect(steps(log, "e5")).toEqual(["sheet-edit"])
        log.undo()
        expect([magerie.sheet!.content(sheet, 0, 1, 1), magerie.sheet!.content(sheet, 0, 2, 1)]).toEqual(["1", "2"])
    })

    test("Delete on the whole sheet clears it at once; Delete on empty cells makes no undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("e6", log)
        magerie.sheet!.setInput(sheet, 0, 3, 2, "x")
        await selectAndFocus("e6")
        // The corner: every row and column.
        magerie.sheet!.selectRange(sheet, 1, 1, 1048576, 16384)
        const t0 = Date.now()
        key("Delete")
        expect(Date.now() - t0).toBeLessThan(500)
        expect(magerie.sheet!.content(sheet, 0, 3, 2)).toBe("")
        expect(steps(log, "e6")).toEqual(["sheet-edit"])
        // Nothing left: the next Delete is no step, so an undo still brings x back.
        key("Delete")
        expect(steps(log, "e6")).toEqual(["sheet-edit"])
        log.undo()
        expect(magerie.sheet!.content(sheet, 0, 3, 2)).toBe("x")
    })
})

describe("spreadsheet node - a pasted table", () => {
    afterEach(() => releaseAllSheets())

    test("the seed fills the node's workbook before it mounts; a header row is frozen; the node shows it", () => {
        const csv = "Fruit,Count\nApple,3\nPear,5"
        expect(seedSpreadsheetFromPaste("p1", { text: csv, delimiter: ",", hasHeader: true, sample: [["Fruit", "Count"]] })).toBe(true)
        const seeded = peekSheetForNode("p1")!
        const sheet = mountSheet("p1")
        expect(sheet).toBe(seeded)
        expect(magerie.sheet!.formattedValue(sheet, 0, 3, 2)).toBe("5")
        expect(magerie.sheet!.view(sheet)).toMatchObject({ row: 1, column: 1, frozenRows: 1 })
        expect(getText("spreadsheet-content-p1")).toBe("Fruit")
    })

    test("a table with no header row imports with nothing frozen", () => {
        expect(seedSpreadsheetFromPaste("p2", { text: "a,b", delimiter: ",", hasHeader: false })).toBe(true)
        const id = peekSheetForNode("p2")!
        expect(magerie.sheet!.content(id, 0, 1, 2)).toBe("b")
        expect(magerie.sheet!.view(id)!.frozenRows).toBe(0)
    })
})

describe("spreadsheet node - copy and paste", () => {
    // The copies here write the system clipboard: leave it empty, or a later
    // file's paste reads this file's table (a Cmd+V made a sheet in m100).
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })
    const cmd = () => primaryModifier()

    test("Cmd+C then Cmd+V elsewhere copies the formula, shifted, in one undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("c1", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "4")
        magerie.sheet!.setInput(sheet, 0, 2, 1, "=A1+1")
        await selectAndFocus("c1")
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 1)
        const changes = magerie.getClipboardChangeCount()
        key("c", cmd())
        expect(magerie.getClipboardText()).toBe("4\n5")
        // Other apps get a table: the text, an HTML table and TSV, in one change.
        const flavors = magerie.getClipboardFlavors()
        expect([flavors.tsv, flavors.html.includes("<table>"), flavors.html.includes("<td>5</td>")]).toEqual(["4\n5", true, true])
        expect(magerie.getClipboardChangeCount() - changes).toBe(1)
        magerie.sheet!.selectCell(sheet, 1, 3)
        key("v", cmd())
        expect(magerie.sheet!.content(sheet, 0, 2, 3)).toBe("=C1+1")
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 3)).toBe("5")
        expect(log.getActionsByScope("node:c1").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        expect(magerie.sheet!.content(sheet, 0, 2, 3)).toBe("")
    })

    test("a table copied in another app pastes as values at the active cell", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("c2", log)
        await selectAndFocus("c2")
        magerie.sheet!.selectCell(sheet, 2, 2)
        expect(magerie.copyToClipboard("Name\tScore\nAda\t12")).toBe(true)
        key("v", cmd())
        expect([magerie.sheet!.content(sheet, 0, 2, 2), magerie.sheet!.content(sheet, 0, 3, 3)]).toEqual(["Name", "12"])
        expect(log.getActionsByScope("node:c2").map(a => a.kind)).toEqual(["sheet-edit"])
    })

    test("an HTML table from another app (Excel, Sheets, Numbers) pastes at the active cell with its widths; one undo reverts both", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("c4", log)
        await selectAndFocus("c4")
        magerie.sheet!.selectCell(sheet, 1, 2)
        expect(magerie._setClipboardForTests({
            text: "Fruit Count Fig 7",
            html: "<meta charset=utf-8><table><col width=140><col width=60><tr><td>Fruit</td><td>Count</td></tr><tr><td>Fig &amp; Date</td><td>7</td></tr></table>",
        })).toBe(true)
        key("v", cmd())
        expect([magerie.sheet!.content(sheet, 0, 1, 2), magerie.sheet!.content(sheet, 0, 2, 2), magerie.sheet!.formattedValue(sheet, 0, 2, 3)])
            .toEqual(["Fruit", "Fig & Date", "7"])
        expect([2, 3].map(c => magerie.sheet!.trackSize(sheet, 0, "column", c))).toEqual([140, 60])
        // The paste and its widths are one action: one Cmd+Z takes both back, one redo brings both.
        expect(log.getActionsByScope("node:c4").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        expect([magerie.sheet!.content(sheet, 0, 1, 2), magerie.sheet!.trackSize(sheet, 0, "column", 2), magerie.sheet!.trackSize(sheet, 0, "column", 3)]).toEqual(["", 90, 90])
        log.redo()
        expect([magerie.sheet!.content(sheet, 0, 1, 2), magerie.sheet!.trackSize(sheet, 0, "column", 2)]).toEqual(["Fruit", 140])
    })

    test("Excel's copy pasted into a sheet keeps its look, as on the board: bold, fill, formats, strikethrough, widths", async () => {
        // A capture of a real Excel 16 copy (Windows): the CF_HTML
        // payload and its TSV. Pasting into a sheet reads the same HTML the
        // board's paste does (importTableAt), not the TSV alone.
        const html = magerie.fs.readFile(repoPath("js/tests/fixtures/clipboard/excel-a1d2.cf_html.txt"))
        const tsv = magerie.fs.readFile(repoPath("js/tests/fixtures/clipboard/excel-a1d2.tsv.txt"))
        if (!html.ok || !tsv.ok) throw new Error("excel-a1d2 fixtures missing")
        const log = new ActionLog()
        const sheet = mountSheet("c5", log)
        await selectAndFocus("c5")
        magerie.sheet!.selectCell(sheet, 3, 2)
        expect(magerie._setClipboardForTests({ text: tsv.value, tsv: tsv.value, html: html.value })).toBe(true)
        key("v", cmd())
        expect([2, 3, 4, 5].map(c => magerie.sheet!.formattedValue(sheet, 0, 4, c))).toEqual(["Coffee", "$4.50", "25%", "Decaf"])
        const style = (r: number, c: number) => magerie.sheet!.cellStyle(sheet, 0, r, c)
        expect([style(3, 2)?.bold, style(3, 3)?.bold, style(4, 2)?.fill, style(4, 5)?.strike]).toEqual([true, false, "#FFFF00", true])
        // Excel's <col width=68>, on columns still at the default width.
        expect([2, 3, 4, 5].map(c => magerie.sheet!.trackSize(sheet, 0, "column", c))).toEqual([68, 68, 68, 68])
        expect(log.getActionsByScope("node:c5").map(a => a.kind)).toEqual(["sheet-edit"])
    })

    test("the grid draws vertical alignment in a tall row, and wrapped text on several lines inside its cell", () => {
        const sheet = mountSheet("v1")
        expect(magerie.sheet!.resize(sheet, 0, "row", 2, 2, 96)).toBe(true)
        expect(magerie.sheet!.resize(sheet, 0, "column", 5, 5, 60)).toBe(true)
        const cells: [number, string, string][] = [[2, "top", "MMM"], [3, "center", "MMM"], [4, "bottom", "MMM"], [5, "top", "MM MM MM MM"]]
        for (const [c, v, text] of cells) {
            magerie.sheet!.setInput(sheet, 0, 2, c, text)
            expect(magerie.sheet!.setRangeStyle(sheet, 0, 2, c, 2, c, "alignment.vertical", v)).toBe(true)
            expect(magerie.sheet!.setRangeStyle(sheet, 0, 2, c, 2, c, "font.color", "#FF0000")).toBe(true)
        }
        expect(magerie.sheet!.setRangeStyle(sheet, 0, 2, 5, 2, 5, "alignment.wrap_text", "true")).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        magerie.forceRender()
        const g = getRect("spreadsheet-grid-v1")
        // The rows (cell-relative) where red text ink is, and its bands of lines.
        const ink = (column: number) => {
            const r = grid("v1").cellRect(2, column)!
            const rows: number[] = []
            for (let y = 0; y < r.height; y++) {
                for (let x = 4; x < Math.min(r.width - 2, 40); x += 2) {
                    const p = magerie.readPixel(g.x + r.x + x, g.y + r.y + y)
                    if (p && p.r > 150 && p.g < 110 && p.b < 110) { rows.push(y); break }
                }
            }
            const bands = rows.filter((y, i) => i === 0 || y - rows[i - 1] > 2).length
            return { first: rows[0] ?? -1, last: rows[rows.length - 1] ?? -1, bands, height: r.height }
        }
        const [top, mid, bottom, wrapped] = [2, 3, 4, 5].map(ink)
        expect(top.first >= 0 && mid.first >= 0 && bottom.first >= 0 ? "ink" : `no ink: ${JSON.stringify([top, mid, bottom])}`).toBe("ink")
        expect(top.last < top.height / 3 ? "top third" : `top ink at ${top.first}-${top.last} of ${top.height}`).toBe("top third")
        expect(Math.abs((mid.first + mid.last) / 2 - mid.height / 2) < 6 ? "centred" : `centre ink at ${mid.first}-${mid.last}`).toBe("centred")
        expect(bottom.first > (bottom.height * 2) / 3 ? "bottom third" : `bottom ink at ${bottom.first}-${bottom.last}`).toBe("bottom third")
        // Four "MM" words in a 60 pt column: at least two lines, all inside the row.
        expect(wrapped.bands >= 2 ? "wrapped" : `${wrapped.bands} band(s)`).toBe("wrapped")
        expect(wrapped.last < wrapped.height).toBe(true)
    })

    test("Cmd+X then Cmd+V moves the cells", async () => {
        const sheet = mountSheet("c3")
        magerie.sheet!.setInput(sheet, 0, 1, 1, "here")
        await selectAndFocus("c3")
        magerie.sheet!.selectCell(sheet, 1, 1)
        key("x", cmd())
        magerie.sheet!.selectCell(sheet, 5, 5)
        key("v", cmd())
        expect([magerie.sheet!.content(sheet, 0, 1, 1), magerie.sheet!.content(sheet, 0, 5, 5)]).toEqual(["", "here"])
    })
})

describe("spreadsheet node - rows and columns", () => {
    afterEach(() => releaseAllSheets())

    test("dragging a column header's edge widens the column on release, one undo step", async () => {
        const log = new ActionLog()
        mountSheet("r1", log)
        await selectAndFocus("r1")
        magerie.forceRender()
        const g = getRect("spreadsheet-grid-r1")
        const a1 = grid("r1").cellRect(1, 1)!
        const header = grid("r1").getHeaderSize()!
        const edge = { x: g.x + a1.x + a1.width, y: g.y + header.height / 2 }
        pointerSequence([
            { type: "down", x: edge.x, y: edge.y },
            { type: "move", x: edge.x + 20, y: edge.y },
        ])
        flushAll()
        expectElement("spreadsheet-resize-guide-r1").toBeVisible()
        pointerSequence([
            { type: "move", x: edge.x + 40, y: edge.y },
            { type: "up", x: edge.x + 40, y: edge.y },
        ])
        flushAll()
        magerie.forceRender()
        expect(grid("r1").cellRect(1, 1)!.width).toBe(a1.width + 40)
        expect(magerie.findElementByTestId("spreadsheet-resize-guide-r1") ? "guide shown" : "guide gone").toBe("guide gone")
        expect(log.getActionsByScope("node:r1").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        magerie.forceRender()
        expect(grid("r1").cellRect(1, 1)!.width).toBe(a1.width)
    })

    test("Cmd+Shift+= inserts above whole selected rows, Cmd+- deletes them", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("r2", log)
        magerie.sheet!.setInput(sheet, 0, 2, 1, "two")
        await selectAndFocus("r2")
        magerie.sheet!.selectRange(sheet, 2, 1, 2, 16384)
        pressKey("=", "Equal", primaryModifier() | magerie.Modifier.Shift)
        expect(magerie.sheet!.content(sheet, 0, 3, 1)).toBe("two")
        magerie.sheet!.selectRange(sheet, 3, 1, 3, 16384)
        pressKey("-", "Minus", primaryModifier())
        expect(magerie.sheet!.content(sheet, 0, 3, 1)).toBe("")
        expect(log.getActionsByScope("node:r2").map(a => a.kind)).toEqual(["sheet-edit", "sheet-edit"])
    })
})

describe("spreadsheet node - sheet tabs", () => {
    afterEach(() => releaseAllSheets())

    test("+ adds a sheet and shows it, a tab press goes back, both inside the node; the add is one undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("t1", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "first")
        await selectAndFocus("t1")
        expectElement("spreadsheet-tabs-t1").toBeInsideOf("node-t1")
        expectElement("spreadsheet-tab-t1-0").toBeVisible()
        click("spreadsheet-tab-add-t1")
        flushAll()
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1", "Sheet2"])
        expect(magerie.sheet!.view(sheet)!.sheet).toBe(1)
        expectElement("spreadsheet-tab-t1-1").toBeVisible()
        expect(getText("spreadsheet-content-t1")).toBe("")
        click("spreadsheet-tab-t1-0")
        flushAll()
        expect(magerie.sheet!.view(sheet)!.sheet).toBe(0)
        expect(getText("spreadsheet-content-t1")).toBe("first")
        expect(log.getActionsByScope("node:t1").map(a => a.kind)).toEqual(["sheet-edit"])
        expect(auditLayout("node-t1").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describe("spreadsheet node - fill", () => {
    afterEach(() => releaseAllSheets())

    test("Cmd+D fills the selection from its first row", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("f1", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "=ROW()*2")
        await selectAndFocus("f1")
        magerie.sheet!.selectRange(sheet, 1, 1, 3, 1)
        key("d", primaryModifier())
        expect(magerie.sheet!.formattedValue(sheet, 0, 3, 1)).toBe("6")
        expect(log.getActionsByScope("node:f1").map(a => a.kind)).toEqual(["sheet-edit"])
    })

    test("dragging the fill handle down continues the series and selects what it filled", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("f2", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "10")
        magerie.sheet!.setInput(sheet, 0, 2, 1, "20")
        await selectAndFocus("f2")
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 1)
        magerie.forceRender()
        const g = getRect("spreadsheet-grid-f2")
        const a2 = grid("f2").cellRect(2, 1)!
        const handle = { x: g.x + a2.x + a2.width, y: g.y + a2.y + a2.height }
        const a4 = cellCentre("f2", 4, 1)
        pointerSequence([
            { type: "down", x: handle.x, y: handle.y },
            { type: "move", x: a4.x, y: a4.y },
        ])
        flushAll()
        expectElement("spreadsheet-fill-preview-f2").toBeVisible()
        pointerSequence([{ type: "up", x: a4.x, y: a4.y }])
        flushAll()
        expect([3, 4].map(r => magerie.sheet!.formattedValue(sheet, 0, r, 1))).toEqual(["30", "40"])
        expect(magerie.sheet!.view(sheet)!.range).toEqual([1, 1, 4, 1])
        expect(magerie.findElementByTestId("spreadsheet-fill-preview-f2") ? "preview shown" : "preview gone").toBe("preview gone")
        expect(log.getActionsByScope("node:f2").map(a => a.kind)).toEqual(["sheet-edit"])
    })
})

describe("spreadsheet node - formatting", () => {
    afterEach(() => releaseAllSheets())

    test("Cmd+B bolds the selection and again unbolds it; Cmd+Shift+5 shows percent", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("s1", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "0.25")
        magerie.sheet!.setInput(sheet, 0, 1, 2, "x")
        await selectAndFocus("s1")
        magerie.sheet!.selectRange(sheet, 1, 1, 1, 2)
        key("b", primaryModifier())
        expect([1, 2].map(c => magerie.sheet!.cellStyle(sheet, 0, 1, c)!.bold)).toEqual([true, true])
        key("b", primaryModifier())
        expect(magerie.sheet!.cellStyle(sheet, 0, 1, 2)!.bold).toBe(false)
        magerie.sheet!.selectCell(sheet, 1, 1)
        pressKey("%", "Digit5", primaryModifier() | magerie.Modifier.Shift)
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("25.00%")
        expect(magerie.sheet!.numberFormat(sheet, 0, 1, 1)).toBe("0.00%")
        expect(log.getActionsByScope("node:s1").map(a => a.kind)).toEqual(["sheet-edit", "sheet-edit", "sheet-edit"])
    })
})

// The open context menu's item labels, by item index (separators skip one).
function menuLabels(): Map<string, number> {
    flushAll()
    const out = new Map<string, number>()
    for (let i = 0; i < 40; i++) {
        if (magerie.findElementByTestId(`context-menu-item-${i}-label`)) out.set(getText(`context-menu-item-${i}-label`), i)
    }
    return out
}

function choose(label: string): void {
    const at = menuLabels().get(label)
    expect(at === undefined ? `no "${label}" in [${[...menuLabels().keys()].join(", ")}]` : "listed").toBe("listed")
    magerie.injectClickOnElement(`context-menu-item-${at}`)
    flushAll()
}

function rightPress(p: { x: number; y: number }): void {
    pointerSequence([{ type: "down", x: p.x, y: p.y, button: 2 }, { type: "up", x: p.x, y: p.y, button: 2 }])
    flushAll()
}

// A row header's centre (row) or a column header's (column) on screen.
function headerCentre(id: string, axis: "row" | "column", index: number): { x: number; y: number } {
    const head = grid(id).getHeaderSize()
    expect(head === null ? "no header size" : "sized").toBe("sized")
    const g = getRect(`spreadsheet-grid-${id}`)
    const cell = cellCentre(id, axis === "row" ? index : 1, axis === "column" ? index : 1)
    return axis === "row" ? { x: g.x + head!.width / 2, y: cell.y } : { x: cell.x, y: g.y + head!.height / 2 }
}

describe("spreadsheet node - context menus", () => {
    afterEach(() => releaseAllSheets())

    test("a right-click on a row header selects the row; Insert 1 row above is one undo step", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("m1", log)
        magerie.sheet!.setInput(sheet, 0, 1, 1, "top")
        magerie.sheet!.setInput(sheet, 0, 2, 1, "next")
        await selectAndFocus("m1")
        rightPress(headerCentre("m1", "row", 2))
        expect(magerie.sheet!.view(sheet)!.range).toEqual([2, 1, 2, 16384])
        const labels = [...menuLabels().keys()]
        expect(["Cut", "Copy", "Paste", "Insert 1 row above", "Insert 1 row below", "Delete row 2", "Clear contents"].filter(l => !labels.includes(l))).toEqual([])
        expect(labels.some(l => l.includes("column"))).toBe(false)
        choose("Insert 1 row above")
        expect([magerie.sheet!.content(sheet, 0, 2, 1), magerie.sheet!.content(sheet, 0, 3, 1)]).toEqual(["", "next"])
        expect(log.getActionsByScope("node:m1").map(a => a.kind)).toEqual(["sheet-edit"])
        log.undo()
        expect(magerie.sheet!.content(sheet, 0, 2, 1)).toBe("next")
    })

    test("a right-click on column headers inside the selection keeps it; Delete columns B–C removes both", async () => {
        const sheet = mountSheet("m2")
        for (const [c, v] of [[1, "a"], [2, "b"], [3, "c"], [4, "d"]] as const) magerie.sheet!.setInput(sheet, 0, 1, c, v)
        await selectAndFocus("m2")
        magerie.sheet!.selectRange(sheet, 1, 2, 1048576, 3)
        rightPress(headerCentre("m2", "column", 3))
        expect(magerie.sheet!.view(sheet)!.range).toEqual([1, 2, 1048576, 3])
        choose("Delete columns B–C")
        expect([1, 2].map(c => magerie.sheet!.content(sheet, 0, 1, c))).toEqual(["a", "d"])
    })

    test("a right-click on a cell outside the selection selects it; Clear contents clears it", async () => {
        const sheet = mountSheet("m3")
        magerie.sheet!.setInput(sheet, 0, 1, 1, "keep")
        magerie.sheet!.setInput(sheet, 0, 3, 2, "gone")
        await selectAndFocus("m3")
        rightPress(cellCentre("m3", 3, 2))
        expect(magerie.sheet!.view(sheet)!.range).toEqual([3, 2, 3, 2])
        choose("Clear contents")
        expect([magerie.sheet!.content(sheet, 0, 3, 2), magerie.sheet!.content(sheet, 0, 1, 1)]).toEqual(["", "keep"])
    })

    test("a tab's menu deletes its sheet in one undo step, never the last one", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("m4", log)
        await selectAndFocus("m4")
        click("spreadsheet-tab-add-m4")
        flushAll()
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1", "Sheet2"])
        const tab = getRect("spreadsheet-tab-m4-1")
        rightPress({ x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 })
        choose("Delete sheet")
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1"])
        log.undo()
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1", "Sheet2"])
        log.undo()
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1"])
        // The last sheet's menu offers the delete, disabled: a press does nothing.
        const only = getRect("spreadsheet-tab-m4-0")
        rightPress({ x: only.x + only.width / 2, y: only.y + only.height / 2 })
        choose("Delete sheet")
        expect(magerie.sheet!.sheetNames(sheet)).toEqual(["Sheet1"])
    })

    test("a tab's Rename opens its label for editing", async () => {
        mountSheet("m5")
        await selectAndFocus("m5")
        const tab = getRect("spreadsheet-tab-m5-0")
        rightPress({ x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 })
        choose("Rename")
        await settle("the tab's label takes the keys", () => (magerie.getFocusedTestId() ?? "").startsWith("spreadsheet-tab-label-m5-0"), { budgetMs: 2000 })
    })
})
