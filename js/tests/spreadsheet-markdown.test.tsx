// Markdown in a sheet's cells: the cell editor shows a cell's
// rich text as raw markdown, the grid draws it. **bold**, *italic*,
// ~~strike~~, <u>underline</u>, `code` and [links](url) typed in the editor
// become the cell's rich text; Cmd+B / I / U in the editor wrap the selected
// words; a link draws in the accent, underlined, and a chip under the
// selected cell opens it (Cmd/Ctrl+click stays the selection's); a code span
// draws on a fill. A paste of text reads its marks, a .csv file
// keeps its asterisks, and a copy's text is the markdown.

import React from "react"
import {
    describe,
    test,
    expect,
    afterEach,
    mountTestHarness,
    flushAll,
    click,
    clickAt,
    pressKey,
    type,
    primaryModifier,
    settle,
    getRect,
    getText,
    stubNative,
    expectElement,
    auditLayout,
    readRegion,
} from "./framework"
import { ActionLog } from "../src/actions"
import { ContextMenuProvider } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { importTableFile, peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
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

async function openEditor(id: string, sheet: string, row: number, column: number): Promise<TextInputElement> {
    magerie.sheet!.selectCell(sheet, row, column)
    key("F2")
    await settle("the editor takes focus", () => magerie.getFocusedTestId() === `spreadsheet-editor-${id}`, { budgetMs: 3000 })
    return magerie.findElementByTestId(`spreadsheet-editor-${id}`) as unknown as TextInputElement
}

async function commit(id: string): Promise<void> {
    key("Enter")
    await settle("the grid takes focus back", () => magerie.getFocusedTestId() === `spreadsheet-grid-${id}`, { budgetMs: 3000 })
}

function grid(id: string): { el: SpreadsheetElement; x: number; y: number } {
    magerie.forceRender()
    const g = getRect(`spreadsheet-grid-${id}`)
    return { el: magerie.findElementByTestId(`spreadsheet-grid-${id}`) as unknown as SpreadsheetElement, x: g.x, y: g.y }
}

type Px = { r: number; g: number; b: number }
const neutral = (p: Px) => Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b) < 24
const far = (p: Px, q: Px, d: number) => Math.abs(p.r - q.r) + Math.abs(p.g - q.g) + Math.abs(p.b - q.b) > d

/** The cell's pixels, and its ground (a corner the text never reaches). */
function cellPixels(id: string, row: number, column: number): { ground: Px; pixels: { x: number; y: number; p: Px }[] } {
    const { el, x, y } = grid(id)
    const r = el.cellRect(row, column)!
    const cell = readRegion({ x: x + r.x, y: y + r.y, width: r.width, height: r.height })
    const ground = cell.at(cell.width - 3, 2)
    const pixels: { x: number; y: number; p: Px }[] = []
    for (let dx = 1; dx < cell.width - 1; dx++) {
        for (let dy = 1; dy < cell.height - 1; dy++) pixels.push({ x: dx, y: dy, p: cell.at(dx, dy) })
    }
    return { ground, pixels }
}

describe("spreadsheet markdown in cells", () => {
    // The copies here write the system clipboard: leave it empty, or a later
    // file's paste reads this file's table (a Cmd+V made a sheet in m100).
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    test("the editor shows a rich cell as markdown, and markdown typed there becomes the cell's rich text", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("md1", log)
        await selectAndFocus("md1")
        // A paste with part of a cell bold (#1088) shows its marks.
        expect(magerie._setClipboardForTests({ text: "The bold part", tsv: "The bold part", html: "<table><tr><td>The <b>bold</b> part</td></tr></table>" })).toBe(true)
        magerie.sheet!.selectCell(sheet, 1, 1)
        key("v", primaryModifier())
        let input = await openEditor("md1", sheet, 1, 1)
        expect(input.getText()).toBe("The **bold** part")
        // The bar above the grid shows the same text.
        expect(getText("spreadsheet-content-md1")).toBe("The **bold** part")
        key("Escape")
        await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-md1", { budgetMs: 3000 })
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "bold ", bold: true }])

        // Typed into an empty cell: the marks become runs, the text plain.
        input = await openEditor("md1", sheet, 2, 1)
        type("spreadsheet-editor-md1", "Note **big** ~~old~~ `ls` [docs](magerie.com/docs)")
        await commit("md1")
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("Note big old ls docs")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 1)).toEqual([
            { text: "big", bold: true },
            { text: "old", strike: true },
            { text: "ls", code: true },
            { text: "docs", link: true },
        ])
        // The cell's own look is untouched.
        expect(magerie.sheet!.cellStyle(sheet, 0, 2, 1)?.bold).toBe(false)
        // Reopened, it shows what was typed.
        input = await openEditor("md1", sheet, 2, 1)
        expect(input.getText()).toBe("Note **big** ~~old~~ `ls` [docs](magerie.com/docs)")
        key("Escape")
        await settle("the grid takes focus back", () => magerie.getFocusedTestId() === "spreadsheet-grid-md1", { budgetMs: 3000 })
        // One undo step takes it all back.
        log.undo()
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 1)).toBe(null)
        log.redo()
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 1)?.length).toBe(4)

        // Numbers, formulas and text without marks look as typed.
        for (const [row, typed, shown] of [[3, "2*3*4", "2*3*4"], [4, "=2*3", "6"], [5, "snake_case_name", "snake_case_name"], [6, "**5**", "5"]] as const) {
            await openEditor("md1", sheet, row, 1)
            type("spreadsheet-editor-md1", typed)
            await commit("md1")
            expect(magerie.sheet!.formattedValue(sheet, 0, row, 1)).toBe(shown)
            expect(magerie.sheet!.cellRuns(sheet, 0, row, 1)).toBe(null)
        }
        expect(magerie.sheet!.editText(sheet, 0, 4, 1)).toBe("=2*3")
    })

    test("Cmd+B, I and U in the editor wrap the selected words in marks, and take them off again", async () => {
        const log = new ActionLog()
        const sheet = mountSheet("md2", log)
        await selectAndFocus("md2")
        magerie.sheet!.setInput(sheet, 0, 1, 1, "make this bold")
        const input = await openEditor("md2", sheet, 1, 1)
        // "this ", the space as a double-click often takes it.
        input.setSelection(5, 10)
        key("b", primaryModifier())
        expect(input.getText()).toBe("make **this** bold")
        expect(input.getSelectedText()).toBe("this")
        // Again: off.
        key("b", primaryModifier())
        expect(input.getText()).toBe("make this bold")
        key("i", primaryModifier())
        key("u", primaryModifier())
        expect(input.getText()).toBe("make *<u>this</u>* bold")
        await commit("md2")
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "this", italic: true, underline: true }])
        // The keys styled the words, not the cell.
        expect(magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.italic).toBe(false)
        expect(log.getActionsByScope("node:md2").map(a => a.kind)).toEqual(["sheet-edit"])
        // Nothing selected: the pair goes in with the cursor between.
        const again = await openEditor("md2", sheet, 2, 1)
        key("b", primaryModifier())
        type("spreadsheet-editor-md2", "loud")
        expect(again.getText()).toBe("**loud**")
        await commit("md2")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 1)).toEqual([{ text: "loud", bold: true }])
    })

    test("a link draws in the accent, underlined, and a chip under the selected cell opens it", async () => {
        const sheet = mountSheet("md3")
        await selectAndFocus("md3")
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 200)).toBe(true)
        expect(magerie.sheet!.setEditText(sheet, 0, 2, 2, "[Magerie](magerie.com)")).toBe(true)
        expect(magerie.sheet!.setEditText(sheet, 0, 3, 2, "Magerie")).toBe(true)
        expect(magerie.sheet!.setEditText(sheet, 0, 4, 2, "[a](https://a.com/x) and [b](mailto:b@c.com)")).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        flushAll()
        // The link's ink has colour; the same word plain is the grid's grey.
        const coloured = (row: number) => {
            const { ground, pixels } = cellPixels("md3", row, 2)
            return pixels.filter(({ p }) => far(p, ground, 90) && !neutral(p)).length
        }
        expect(coloured(2) > 20 ? "accent ink" : `${coloured(2)} coloured pixels`).toBe("accent ink")
        expect(coloured(3)).toBe(0)
        // Underlined: a row of ink as wide as the word, below the letters.
        const { ground, pixels } = cellPixels("md3", 2, 2)
        const ink = pixels.filter(({ p }) => far(p, ground, 90))
        const lowest = Math.max(...ink.map(i => i.y))
        const underline = ink.filter(i => i.y === lowest || i.y === lowest - 1)
        const xs = ink.map(i => i.x)
        expect(Math.max(...underline.map(i => i.x)) - Math.min(...underline.map(i => i.x)) > (Math.max(...xs) - Math.min(...xs)) * 0.8 ? "underlined" : "no line").toBe("underlined")
        // No chip while another cell is selected.
        expect(magerie.findElementByTestId("spreadsheet-links-md3") ?? null).toBe(null)

        const opened: string[] = []
        stubNative(magerie.shell, "openUrl", (url: string) => { opened.push(url) })
        // A click on the link selects its cell (opens nothing) and shows
        // the chip under it.
        const { el, x, y } = grid("md3")
        const r = el.cellRect(2, 2)!
        clickAt(x + r.x + 16, y + r.y + r.height / 2)
        expect(opened).toEqual([])
        expect(magerie.sheet!.view(sheet)?.row).toBe(2)
        expectElement("spreadsheet-link-md3-0").toBeVisible()
        expect(getText("spreadsheet-link-md3-0-label")).toBe("magerie.com")
        expectElement("spreadsheet-link-md3-0-label").toMeetWCAG("AA", "spreadsheet-link-md3-0")
        // Under the cell, at its left edge.
        const chip = getRect("spreadsheet-link-md3-0")
        expect(chip.y >= y + r.y + r.height && chip.y <= y + r.y + r.height + 8 ? "under" : `chip y ${chip.y}, cell bottom ${y + r.y + r.height}`).toBe("under")
        expect(Math.abs(chip.x - (x + r.x))).toBeLessThan(2)
        expectElement("spreadsheet-links-md3").toBeInsideOf("node-md3")
        click("spreadsheet-link-md3-0")
        expect(opened).toEqual(["https://magerie.com"])
        // Still selected, and the grid keeps its keys.
        expect(magerie.sheet!.view(sheet)?.row).toBe(2)
        // Two links: a chip each, in order.
        clickAt(x + el.cellRect(4, 2)!.x + 16, y + el.cellRect(4, 2)!.y + 5)
        expect(getText("spreadsheet-link-md3-0-label")).toBe("a.com/x")
        expect(getText("spreadsheet-link-md3-1-label")).toBe("b@c.com")
        click("spreadsheet-link-md3-1")
        expect(opened).toEqual(["https://magerie.com", "mailto:b@c.com"])
        expect(auditLayout("node-md3").filter(i => i.severity === "error")).toHaveLength(0)
        // A plain cell has none, and editing hides them.
        clickAt(x + el.cellRect(3, 2)!.x + 16, y + el.cellRect(3, 2)!.y + 5)
        expect(magerie.findElementByTestId("spreadsheet-links-md3") ?? null).toBe(null)
        clickAt(x + r.x + 16, y + r.y + r.height / 2)
        expectElement("spreadsheet-links-md3").toBeVisible()
        await openEditor("md3", sheet, 2, 2)
        expect(magerie.findElementByTestId("spreadsheet-links-md3") ?? null).toBe(null)
    })

    test("a code span draws on a faint fill behind its letters", async () => {
        const sheet = mountSheet("md4")
        await selectAndFocus("md4")
        expect(magerie.sheet!.resize(sheet, 0, "column", 2, 2, 160)).toBe(true)
        expect(magerie.sheet!.setEditText(sheet, 0, 2, 2, "`ls -la`")).toBe(true)
        expect(magerie.sheet!.setEditText(sheet, 0, 3, 2, "ls -la")).toBe(true)
        magerie.sheet!.selectCell(sheet, 8, 8)
        // The most common colour off the ground: a fill is one colour over
        // a block; glyph edges are many colours, a few pixels each.
        const block = (row: number) => {
            const { ground, pixels } = cellPixels("md4", row, 2)
            const counts = new Map<string, number>()
            for (const { p } of pixels) {
                if (!far(p, ground, 12)) continue
                const k = `${p.r >> 3},${p.g >> 3},${p.b >> 3}`
                counts.set(k, (counts.get(k) ?? 0) + 1)
            }
            return Math.max(0, ...counts.values())
        }
        const code = block(2), plain = block(3)
        expect(code > 150 && plain < 60 ? "filled" : `code ${code}, plain ${plain}`).toBe("filled")
    })

    test("a paste of text reads its marks; a .csv file keeps its asterisks; a copy's text is the markdown", async () => {
        const sheet = mountSheet("md5")
        await selectAndFocus("md5")
        expect(magerie._setClipboardForTests({ text: "**a**\tb\n=1+1\t*c*", tsv: "**a**\tb\n=1+1\t*c*" })).toBe(true)
        magerie.sheet!.selectCell(sheet, 1, 1)
        key("v", primaryModifier())
        expect(magerie.sheet!.formattedValue(sheet, 0, 1, 1)).toBe("a")
        expect(magerie.sheet!.cellRuns(sheet, 0, 1, 1)).toEqual([{ text: "a", bold: true }])
        expect(magerie.sheet!.formattedValue(sheet, 0, 2, 1)).toBe("2")
        expect(magerie.sheet!.cellRuns(sheet, 0, 2, 2)).toEqual([{ text: "c", italic: true }])

        // A copy: the rich cell as its markdown, the rest as shown.
        magerie.sheet!.selectRange(sheet, 1, 1, 2, 2)
        key("c", primaryModifier())
        expect(magerie.getClipboardText()).toBe("**a**\tb\n2\t*c*")

        // A file from disk keeps its text as written.
        const path = magerie.fs.join(magerie.fs.tempDir, `magerie-md-${Date.now()}.csv`)
        expect(magerie.fs.writeFile(path, "**a**,2*3*4\n").ok).toBe(true)
        try {
            expect(importTableFile("md5-file", path)).toBe(null)
        } finally {
            magerie.fs.delete(path)
        }
        const fileSheet = peekSheetForNode("md5-file")!
        expect(magerie.sheet!.formattedValue(fileSheet, 0, 1, 1)).toBe("**a**")
        expect(magerie.sheet!.cellRuns(fileSheet, 0, 1, 1)).toBe(null)
        // And shows escaped in the editor, so it commits as itself.
        expect(magerie.sheet!.editText(fileSheet, 0, 1, 1)).toBe("\\*\\*a\\*\\*")
        expect(magerie.sheet!.editText(fileSheet, 0, 1, 2)).toBe("2*3*4")
    })
})
