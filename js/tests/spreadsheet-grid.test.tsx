// The Spreadsheet node's grid (#1088 phase 1): the native SpreadsheetElement
// paints a magerie.sheet workbook's visible range. Its selection, scroll and
// frozen panes are the workbook's view, so a change through magerie.sheet
// repaints with no React render. Pixels are read on screen: cell text as ink
// in the cell, the selection as the accent on the active cell's edge.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, advanceFrames, expectElement, auditLayout, getRect, readRegion, pixelAt, skip, optIn } from "./framework"
import { View, Text } from "../src/magerie-react"
import { SpreadsheetGrid } from "../src/spreadsheet"
import type { SpreadsheetElement } from "../src/magerie"
import { defaultTheme } from "../src/theme"

const made: string[] = []

function newWorkbook(): string {
    const id = magerie.sheet!.create()
    expect(id === null ? magerie.sheet!.lastError() : "made").toBe("made")
    made.push(id!)
    return id!
}

function rgb(hex: string): { r: number; g: number; b: number } {
    const v = parseInt(hex.replace("#", "").slice(0, 6), 16)
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 }
}

const BACKGROUND = rgb(defaultTheme.colors.background)
const ACCENT = rgb(defaultTheme.colors.accent)

function near(px: { r: number; g: number; b: number } | null, want: { r: number; g: number; b: number }, tol: number): boolean {
    if (!px) return false
    return Math.abs(px.r - want.r) <= tol && Math.abs(px.g - want.g) <= tol && Math.abs(px.b - want.b) <= tol
}

let gridEl: SpreadsheetElement | null = null
let renders = 0

function Harness({ sheetId, width = 520, height = 260 }: { sheetId: string; width?: number; height?: number }) {
    renders++
    return (
        <View testID="sheet-root" style={{ padding: 20 }}>
            <View testID="sheet-box" style={{ width, height }}>
                <SpreadsheetGrid
                    ref={(el: SpreadsheetElement | null) => { gridEl = el }}
                    sheetId={sheetId}
                    testID="sheet-grid"
                    style={{ flex: 1 }}
                />
            </View>
            <Text testID="sheet-caption">Sheet</Text>
        </View>
    )
}

function mount(sheetId: string, width?: number, height?: number): void {
    mountTestHarness(<Harness sheetId={sheetId} width={width} height={height} />)
    paint()
}

function paint(): void {
    advanceFrames(2)
    magerie.forceRender()
}

// A cell's rect on screen, from the element's own layout.
function screenCell(row: number, column: number): { x: number; y: number; width: number; height: number } {
    const r = gridEl!.cellRect(row, column)
    expect(r === null ? `cell ${row},${column} not on screen` : "on screen").toBe("on screen")
    const g = getRect("sheet-grid")
    return { x: g.x + r!.x, y: g.y + r!.y, width: r!.width, height: r!.height }
}

// Points inside a cell (inset past its borders) that are not the background.
function inkIn(row: number, column: number): number {
    const c = screenCell(row, column)
    const x0 = Math.ceil(c.x + 3)
    const y0 = Math.ceil(c.y + 3)
    const px = readRegion({ x: x0, y: y0, width: Math.floor(c.x + c.width - 3) - x0, height: Math.floor(c.y + c.height - 3) - y0 })
    let ink = 0
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            if (!near(px.at(x, y), BACKGROUND, 40)) ink++
        }
    }
    return ink
}

// The accent on the cell's left edge, halfway down.
function accentOnLeftEdge(row: number, column: number): boolean {
    const c = screenCell(row, column)
    return near(pixelAt(Math.round(c.x), Math.round(c.y + c.height / 2)), ACCENT, 48)
}

describe("spreadsheet grid (#1088 phase 1)", () => {
    afterEach(() => {
        gridEl = null
        for (const id of made.splice(0)) magerie.sheet!.release(id)
    })

    test("shows the workbook's cells where they are, inside its box, with a clean layout", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "Price")
        magerie.sheet!.setInput(id, 0, 2, 2, "=2*21")
        mount(id)

        expectElement("sheet-grid").toBeVisible()
        expectElement("sheet-grid").toBeInsideOf("sheet-box")
        expectElement("sheet-caption").toMeetWCAG("AA")
        expect(auditLayout("sheet-root").filter(i => i.severity === "error")).toHaveLength(0)

        // A1 starts right of the row header and below the column header.
        const header = gridEl!.getHeaderSize()!
        const a1 = gridEl!.cellRect(1, 1)!
        expect([a1.x, a1.y]).toEqual([header.width, header.height])
        expect(header.width).toBeGreaterThan(0)
        expect(magerie.sheet!.formattedValue(id, 0, 2, 2)).toBe("42")
        // Text draws where its cells are, and an empty cell stays empty.
        expect(inkIn(1, 1)).toBeGreaterThan(5)
        expect(inkIn(2, 2)).toBeGreaterThan(5)
        expect(inkIn(3, 3)).toBe(0)
    })

    test("an edit through magerie.sheet repaints the grid with no React render", () => {
        const id = newWorkbook()
        mount(id)
        expect(inkIn(3, 3)).toBe(0)
        const rendersBefore = renders

        expect(magerie.sheet!.setInput(id, 0, 3, 3, "7")).toBe(true)
        paint()
        expect(inkIn(3, 3)).toBeGreaterThan(5)
        expect(renders).toBe(rendersBefore)

        // Undo takes it away the same way.
        expect(magerie.sheet!.undo(id)).toBe(true)
        paint()
        expect(inkIn(3, 3)).toBe(0)
        expect(renders).toBe(rendersBefore)
    })

    test("the selection is the workbook's: a select and a key move the accent border, and hitAt maps a point back", () => {
        const id = newWorkbook()
        mount(id)
        expect(magerie.sheet!.selectCell(id, 2, 2)).toBe(true)
        paint()
        expect(accentOnLeftEdge(2, 2)).toBe(true)
        expect(accentOnLeftEdge(2, 3)).toBe(false)

        expect(magerie.sheet!.navigate(id, "ArrowRight", false, false)).toBe(true)
        paint()
        expect(magerie.sheet!.view(id)).toMatchObject({ row: 2, column: 3 })
        expect(accentOnLeftEdge(2, 3)).toBe(true)
        expect(accentOnLeftEdge(2, 2)).toBe(false)
        // Not a navigation key: nothing moves.
        expect(magerie.sheet!.navigate(id, "KeyQ", false, false)).toBe(false)

        // Shift extends: the range grows, the active cell stays.
        expect(magerie.sheet!.navigate(id, "ArrowDown", true, false)).toBe(true)
        expect(magerie.sheet!.view(id)).toMatchObject({ row: 2, column: 3, range: [2, 3, 3, 3] })

        const c4 = gridEl!.cellRect(4, 3)!
        expect(gridEl!.hitAt(c4.x + c4.width / 2, c4.y + c4.height / 2)).toEqual({ area: "cell", row: 4, column: 3 })
        const header = gridEl!.getHeaderSize()!
        expect(gridEl!.hitAt(header.width / 2, c4.y + 2)).toEqual({ area: "rowHeader", row: 4, column: 0 })
        expect(gridEl!.hitAt(c4.x + 2, header.height / 2)).toEqual({ area: "columnHeader", row: 0, column: 3 })
        expect(gridEl!.hitAt(1, 1)!.area).toBe("corner")
    })

    test("moving down past the bottom scrolls by the grid's size, and the active cell stays on screen", () => {
        const id = newWorkbook()
        mount(id, 360, 150)
        for (let i = 0; i < 12; i++) magerie.sheet!.navigate(id, "ArrowDown", false, false)
        paint()
        const view = magerie.sheet!.view(id)!
        expect(view.row).toBe(13)
        expect(view.topRow).toBeGreaterThan(1)
        expect(gridEl!.cellRect(13, 1)).not.toBeNull()
        expect(gridEl!.cellRect(1, 1)).toBeNull()
        expect(accentOnLeftEdge(13, 1)).toBe(true)
    })

    test("frozen rows stay on screen when the sheet scrolls under them", () => {
        const id = newWorkbook()
        magerie.sheet!.setInput(id, 0, 1, 1, "Header")
        expect(magerie.sheet!.setFrozen(id, 0, 1, 0)).toBe(true)
        mount(id)
        expect(magerie.sheet!.scrollTo(id, 20, 1)).toBe(true)
        paint()

        const header = gridEl!.getHeaderSize()!
        const row1 = gridEl!.cellRect(1, 1)!
        expect(row1.y).toBe(header.height)
        expect(gridEl!.cellRect(2, 1)).toBeNull()
        // Row 20 sits straight below the frozen row.
        expect(gridEl!.cellRect(20, 1)!.y).toBe(row1.y + row1.height)
        expect(inkIn(1, 1)).toBeGreaterThan(5)
    })

    test("a grid with no workbook draws its background and lays out nothing", () => {
        mountTestHarness(<Harness sheetId="sheet_none" />)
        paint()
        expectElement("sheet-grid").toBeVisible()
        expect(gridEl!.cellRect(1, 1)).toBeNull()
        expect(gridEl!.hitAt(50, 50)!.area).toBe("none")
    })
})

// Phase 1's performance bar: a 10,000-cell sheet draws only its visible
// window, so its frame costs what a sheet holding just that window costs,
// a scroll step draws only the window it moved to, and (a timing job)
// a step stays far inside a frame.
describe("spreadsheet grid - a 10,000-cell sheet", () => {
    afterEach(() => {
        mountTestHarness(null)
        for (const id of made.splice(0)) magerie.sheet!.release(id)
    })

    // rows x columns of numbers, with a formula column, as tab-separated text.
    function table(rows: number, columns: number): string {
        const lines: string[] = []
        for (let r = 1; r <= rows; r++) {
            const cells: string[] = []
            for (let c = 1; c < columns; c++) cells.push(String(r * 100 + c))
            cells.push(`=SUM(A${r}:B${r})`)
            lines.push(cells.join("\t"))
        }
        return lines.join("\n")
    }

    function frame(): { vertices: number; drawCalls: number } {
        magerie.forceRender()
        const s = magerie.getRenderStats()
        if (!s) throw new Error("render stats unavailable")
        return { vertices: s.totalVertices, drawCalls: s.drawCalls }
    }

    test("draws what a sheet holding only the visible window draws", () => {
        const big = newWorkbook()
        expect(magerie.sheet!.importDelimited(big, 0, 1, 1, table(500, 20), "\t")).toBe(500)
        mount(big, 900, 600)
        const bigFrame = frame()
        // The last row on screen. The 20 columns run past the right edge.
        let lastRow = 1
        while (gridEl!.cellRect(lastRow + 1, 1) !== null) lastRow++
        expect(lastRow).toBeLessThan(100)

        const small = newWorkbook()
        expect(magerie.sheet!.importDelimited(small, 0, 1, 1, table(lastRow, 20), "\t")).toBe(lastRow)
        mount(small, 900, 600)
        const smallFrame = frame()
        expect(bigFrame.vertices).toBe(smallFrame.vertices)
        expect(bigFrame.drawCalls).toBe(smallFrame.drawCalls)
    })

    test("a scroll step through it draws only the visible window, wherever it is", () => {
        const id = newWorkbook()
        expect(magerie.sheet!.importDelimited(id, 0, 1, 1, table(500, 20), "\t")).toBe(500)
        mount(id, 900, 600)
        const steps: string[] = []
        const vertices: number[] = []
        const drawCalls: number[] = []
        for (let top = 2; top <= 400; top += 20) {
            expect(magerie.sheet!.scrollTo(id, top, 1)).toBe(true)
            const f = frame()
            vertices.push(f.vertices)
            drawCalls.push(f.drawCalls)
            steps.push(`${top}: ${f.vertices}v ${f.drawCalls}dc`)
        }
        // Liveness: the window moved down the sheet.
        expect(gridEl!.cellRect(400, 1)).not.toBeNull()
        expect(gridEl!.cellRect(2, 1)).toBeNull()
        // What it draws changes only with the digits on screen (on the Mac,
        // 11 draw calls at every step, 3912 vertices at the top to 5320
        // lower down): all 500 rows would be ten times the window.
        const seen = steps.join(", ")
        const within = (xs: number[]) => Math.min(...xs) > 0 && Math.max(...xs) < 2 * Math.min(...xs)
        expect(`${within(vertices) && within(drawCalls) ? "within 2x" : "spread"}: ${seen}`).toBe(`within 2x: ${seen}`)
    })

    // Its time is a measure of the machine as much as of the sheet: a 21.8 ms
    // median under a Windows full's load, under 8 alone. So
    // a full holds the draw above, and the bar runs as its own timing job on
    // a quiet machine (#1112's split):
    //   node scripts/lane/lane.mjs run --label "<who>: sheet scroll step" --kind timing-test --needs timing --cwd <checkout> \
    //       -- env NP_ENV=MAGERIE_TIMING_TESTS=1 scripts/normal-prio.sh --cwd <checkout> ./test.sh --filter spreadsheet-grid
    // It times each step's draw walk (getFrameTiming().walkUs): the scene's
    // own draw, without the wait for a drawable or forceRender's readback,
    // which hold a frame to the display (8.3 ms at 120 Hz on the Mac,
    // whatever it draws). The old measure, getRenderStats().renderTimeUs,
    // is the platform frame loop's copy of an earlier frame's time: 0 on
    // the Mac, and on Windows not this step at all.
    test("a scroll step through it renders well inside a frame (a timing job: MAGERIE_TIMING_TESTS=1)", () => {
        if (magerie.getenv?.("MAGERIE_TIMING_TESTS") !== "1") return skip(optIn("MAGERIE_TIMING_TESTS", "a lane --kind timing-test job on a quiet machine"))
        const id = newWorkbook()
        expect(magerie.sheet!.importDelimited(id, 0, 1, 1, table(500, 20), "\t")).toBe(500)
        mount(id, 900, 600)
        const walks: number[] = []
        for (let top = 2; top <= 400; top += 20) {
            expect(magerie.sheet!.scrollTo(id, top, 1)).toBe(true)
            magerie.forceRender()
            walks.push(magerie.getFrameTiming()!.walkUs)
        }
        // Liveness: each step drew.
        expect(Math.min(...walks)).toBeGreaterThan(0)
        walks.sort((a, b) => a - b)
        const median = walks[Math.floor(walks.length / 2)]
        console.log(`[sheet] a scroll step's draw: median ${median} us, ${walks[0]}-${walks[walks.length - 1]} us over ${walks.length} steps`)
        expect(median).toBeLessThan(8000)
    })
})
