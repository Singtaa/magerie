// The Chart node: a Spreadsheet's Table as a picture of columns, bars, stacked
// columns, lines or a ring. What it reads and where things go are checked on
// the plain shapes; the wire, the live edit and the body on the real engine.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, readTexture, expectElement, auditLayout, click, elementExists, getElement, hoverAt, settle } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { ActionLog } from "../src/actions"
import { cellsInRange, chartColorCount, chartInk, chartTable, inEvenSteps, layoutChart, seriesColors, BASE_WIDTH, BASE_HEIGHT, DEFAULT_SERIES_COLORS } from "../src/nodes/generators/chart"
import type { ChartShape, ChartSpec, ChartText } from "../src/nodes/generators/chart"
import type { ChartParams } from "../src/node-types"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { invalidateSheetOutputs } from "../src/app"
import { commitSheetChange, releaseAllSheets, sheetForNode } from "../src/spreadsheet"
import { NativePipelineEngine, createGPUContext, isGPUAvailable, toExecutableNodes } from "../src/pipeline"
import type { TableCell, TableSheet } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DragBoard, dragBoardState } from "./test-helpers/dragBoard"

const TWO: TableCell[][] = [["City", "Spring", "Autumn"], ["Porto", 412, 893], ["Bergen", 1240, 655]]
const measure = (text: string, size: number) => text.length * size * 0.56

type Settings = Partial<Omit<ChartParams, "width" | "height">> & { w?: number; h?: number }

function draw(cells: TableCell[][], settings: Settings = {}): ChartShape[] {
    const { w = BASE_WIDTH, h = BASE_HEIGHT, ...params } = settings
    const ink = chartInk(params.look ?? "auto")
    const spec: ChartSpec = {
        kind: params.kind ?? "columns", title: params.title ?? "", subtitle: params.subtitle ?? "",
        showValues: params.showValues ?? true, numbers: params.numbers ?? "auto", textSize: params.textSize ?? "normal",
        table: chartTable(cells), ink, colors: seriesColors(params, ink), width: w, height: h, measure,
    }
    return layoutChart(spec)
}
const KINDS = ["columns", "bars", "stacked", "line", "ring"] as const
const CITIES = ["Porto", "Bergen", "Kyoto", "Tallinn", "Valparaiso", "Ghent", "Oaxaca", "Hobart", "Reykjavik", "Cork", "Nairobi", "Riga"]

/** `names` rows by `series` columns of numbers from `least` up. */
const table = (names: number, series: number, least: number): TableCell[][] => [
    ["City", ...Array.from({ length: series }, (_, s) => ["Spring", "Late summer", "Autumn"][s % 3] + (s > 2 ? ` ${s}` : ""))],
    ...Array.from({ length: names }, (_, i): TableCell[] => [
        CITIES[i % 12] + (i > 11 ? ` ${i}` : ""), ...Array.from({ length: series }, (_, s) => Math.round(least * (1 + ((i * 7 + s * 5) % 11) / 3)))]),
]
const bars = (shapes: ChartShape[]) => shapes.flatMap(s => s.kind === "rect" && s.role === "bar" ? [s] : [])
const texts = (shapes: ChartShape[], role: ChartText["role"]) => shapes.flatMap(s => s.kind === "text" && s.role === role ? [s] : [])
const words = (shapes: ChartShape[], role: ChartText["role"]) => texts(shapes, role).map(t => t.text)

function box(t: ChartText): { x0: number; x1: number; y0: number; y1: number } {
    const w = measure(t.text, t.size)
    const x0 = t.align === "left" ? t.x : t.align === "right" ? t.x - w : t.x - w / 2
    return { x0, x1: x0 + w, y0: t.y - t.size * 0.72, y1: t.y }
}

type Point = readonly [number, number]

/** The corners of what a text covers, turned with it. */
function corners(t: ChartText): Point[] {
    const { x0, x1, y0, y1 } = box(t)
    const [sin, cos] = [Math.sin(t.angle ?? 0), Math.cos(t.angle ?? 0)]
    return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(([x, y]) => [t.x + (x - t.x) * cos - (y - t.y) * sin, t.y + (x - t.x) * sin + (y - t.y) * cos] as const)
}

/** Whether two boxes, turned or not, overlap by more than half a unit. */
function cross(a: readonly Point[], b: readonly Point[]): boolean {
    return [a, b].every(of => [0, 1].every(side => {
        const [nx, ny] = [of[side + 1][1] - of[side][1], of[side][0] - of[side + 1][0]]
        const long = Math.hypot(nx, ny) || 1
        const along = (points: readonly Point[]) => points.map(([x, y]) => (x * nx + y * ny) / long)
        const [p, q] = [along(a), along(b)]
        return Math.min(...p) < Math.max(...q) - 0.5 && Math.min(...q) < Math.max(...p) - 0.5
    }))
}

/** Texts that cross each other or leave the picture. */
function clashes(shapes: ChartShape[], w = BASE_WIDTH, h = BASE_HEIGHT): string[] {
    const all = shapes.flatMap(s => s.kind === "text" ? [{ text: s.text, points: corners(s) }] : [])
    const bad = all.filter(t => t.points.some(([x, y]) => x < -0.5 || x > w + 0.5 || y < 0 || y > h + 0.01)).map(t => `"${t.text}" leaves the picture`)
    all.forEach((a, i) => all.slice(i + 1).forEach(b => { if (cross(a.points, b.points)) bad.push(`"${a.text}" over "${b.text}"`) }))
    return bad
}

describe("chart: reading the table", () => {
    const sheets: TableSheet[] = [{ name: "Sheet1", rows: TWO }, { name: "Next year", rows: [["City", "Spring"], ["Oslo", 7]] }]

    test("the first column is the names and the first row the series", () => {
        const t = chartTable(TWO)
        expect(t.names).toEqual(["Porto", "Bergen"])
        expect(t.series.map(s => [s.name, ...s.values.map(v => v?.value)])).toEqual([["Spring", 412, 1240], ["Autumn", 893, 655]])
    })

    test("a heading over the table, empty rows and a column of words are passed over", () => {
        const t = chartTable([["My cities"], [], ["City", "Note", "Spring"], ["Porto", "warm", 4], [], ["Bergen", "wet", 5], ["Source: me"]])
        expect(t.names).toEqual(["Porto", "Bergen"])
        expect(t.series.map(s => s.name)).toEqual(["Spring"])
    })

    test("a range takes a block, two blocks side by side, or another sheet", () => {
        const names = (range: string) => {
            const read = cellsInRange(sheets, range)
            if ("error" in read) return read.error
            const t = chartTable(read.cells)
            return `${t.names.join("+")} ${t.series.map(s => s.name).join("+")}`
        }
        expect(names("")).toBe("Porto+Bergen Spring+Autumn")
        expect(names("A1:B2")).toBe("Porto Spring")
        expect(names("a1:a3, c1:c3")).toBe("Porto+Bergen Autumn")
        expect(names("'Next year'!A1:B2")).toBe("Oslo Spring")
        expect(names("Nowhere!A1:B2")).toContain("Nowhere")
        expect(names("the lot")).toContain("A1:C5")
    })
})

describe("chart: layout", () => {
    test("two series of columns stand side by side from one base, as tall as their numbers, each with its value", () => {
        const shapes = draw(TWO)
        // Name by name: Porto's two, then Bergen's.
        const [a, b, c, d] = bars(shapes)
        expect(bars(shapes)).toHaveLength(4)
        const base = a.y + a.h
        for (const bar of [b, c, d]) expect(Math.abs(bar.y + bar.h - base) < 0.01).toBe(true)
        const perUnit = c.h / 1240
        expect([a.h, b.h, d.h].map(h => Math.round(h / perUnit))).toEqual([412, 893, 655])
        expect(a.color === c.color && b.color === d.color && a.color !== b.color).toBe(true)
        expect(a.x + a.w <= b.x && b.x + b.w < c.x && c.x + c.w <= d.x).toBe(true)
        expect(words(shapes, "legend")).toEqual(["Spring", "Autumn"])
        expect([...words(shapes, "value")].sort()).toEqual(["1,240", "412", "655", "893"])
        // The numbers are on the bars, so no axis says them again.
        expect(words(shapes, "axis")).toEqual([])
        expect(clashes(shapes)).toEqual([])
    })

    test("bars run across, longest for the largest, names on the left", () => {
        const shapes = draw(TWO, { kind: "bars" })
        const all = bars(shapes)
        const left = all[0].x
        expect(all.every(b => Math.abs(b.x - left) < 0.01)).toBe(true)
        expect(all.map(b => Math.round(b.w / all[2].w * 1240))).toEqual([412, 893, 1240, 655])
        expect(texts(shapes, "name").every(t => t.x < left)).toBe(true)
        expect(clashes(shapes)).toEqual([])
    })

    test("millions are written in short, or in full where asked", () => {
        const cells: TableCell[][] = [["City", "Letters"], ["Porto", 3912345], ["Bergen", 640000]]
        expect(words(draw(cells), "value")).toEqual(["3.9M", "640K"])
        expect(words(draw(cells, { numbers: "full" }), "value")).toEqual(["3,912,345", "640,000"])
    })

    test("a sheet's own formats are kept, and one series names the chart instead of a legend", () => {
        const shapes = draw([["City", "Share"], ["Porto", { value: 0.4, text: "40%" }], ["Bergen", { value: 0.25, text: "25%" }]])
        expect(words(shapes, "value")).toEqual(["40%", "25%"])
        expect([words(shapes, "title"), words(shapes, "legend")]).toEqual([["Share"], []])
    })

    test("numbers below zero go below the base; zero has a value and no bar", () => {
        const shapes = draw([["Quarter", "Profit"], ["Q1", 12], ["Q2", -4], ["Q3", 0]])
        const base = shapes.find(s => s.kind === "rule" && s.role === "baseline") as Extract<ChartShape, { kind: "rule" }>
        const [up, below] = bars(shapes)
        expect(bars(shapes)).toHaveLength(2)
        expect(up.y + up.h <= base.y1 + 0.01 && below.y >= base.y1 - 0.01).toBe(true)
        expect(words(shapes, "value")).toEqual(["12", "-4", "0"])
        expect(clashes(shapes)).toEqual([])
    })

    test("with no room for the numbers, or Show Values off, an axis stands in", () => {
        const many: TableCell[][] = [["Day", "Visits"], ...Array.from({ length: 40 }, (_, i): TableCell[] => [`Day ${i + 1}`, 10000 + i * 731])]
        for (const shapes of [draw(many), draw(TWO, { showValues: false })]) {
            expect(words(shapes, "value")).toEqual([])
            expect(words(shapes, "axis").length > 2).toBe(true)
            expect(clashes(shapes)).toEqual([])
        }
    })

    test("stacked columns add up; a line has a point for each number; a ring closes and folds small parts", () => {
        const stacked = draw(TWO, { kind: "stacked" })
        expect(words(stacked, "total")).toEqual(["1,305", "1,895"])
        const line = draw([["Month", "Visits"], ["Jan", 3], ["Feb", null], ["Mar", 5], ["Apr", 6]], { kind: "line" })
        expect(line.filter(s => s.kind === "dot")).toHaveLength(3)
        // The gap stays a gap.
        const runs = line.flatMap(s => s.kind === "polyline" ? [s.points.length] : [])
        expect(runs).toEqual([2])
        const ring = draw([["Part", "Share"], ...Array.from({ length: 11 }, (_, i): TableCell[] => [`Part ${i}`, 20 - i])], { kind: "ring" })
        const slices = ring.flatMap(s => s.kind === "sector" ? [s] : [])
        expect(slices).toHaveLength(8)
        expect(Math.abs(slices[7].to - slices[0].from - Math.PI * 2) < 1e-6).toBe(true)
        expect(words(ring, "name")[7]).toBe("Other")
        for (const shapes of [stacked, line, ring]) expect(clashes(shapes)).toEqual([])
    })

    test("a line's grid ends at its last point, clear of the numbers beside it", () => {
        const line = draw([["Month", "Visits", "Sales"], ["Jan", 1200, 700], ["Feb", 2300, 980], ["Mar", 3180, 1090]], { kind: "line" })
        const last = Math.max(...line.flatMap(s => s.kind === "dot" ? [s.x] : []))
        const rules = line.flatMap(s => s.kind === "rule" ? [s] : [])
        expect(rules.length > 2).toBe(true)
        for (const r of rules) expect(Math.abs(r.x2 - last) < 0.01).toBe(true)
        expect(texts(line, "value")).toHaveLength(2)
        for (const t of texts(line, "value")) expect(box(t).x0 > last + 4).toBe(true)
    })

    test("a ring's shares add up to 100", () => {
        const shares = (...n: number[]) => words(draw([["Wood", "Pieces"], ...n.map((v, i): TableCell[] => [`Wood ${i}`, v])], { kind: "ring" }), "axis").filter(t => t.endsWith("%"))
        const sum = (of: string[]) => of.reduce((n, t) => n + parseInt(t, 10), 0)
        // Rounded one by one these are 40, 26, 19, 9 and 5: 99.
        expect(shares(412, 268, 190, 96, 54)).toEqual(["40%", "26%", "19%", "10%", "5%"])
        expect(shares(1, 1, 1)).toEqual(["34%", "33%", "33%"])
        expect(sum(shares(7, 7, 7, 7, 7, 7))).toBe(100)
    })

    test("on a node of 576 x 420 a value is about 20 units, and about 26 with Large Text", () => {
        const node = Math.min(576 / BASE_WIDTH, 420 / BASE_HEIGHT)
        const w = 576 / node, h = 420 / node
        for (const kind of ["columns", "bars", "stacked", "line", "ring"] as const) {
            const size = (textSize: "normal" | "large") => {
                const shapes = draw(TWO, { kind, textSize, title: "Letters", w, h })
                const own = [...texts(shapes, "value"), ...texts(shapes, "total")].map(t => t.size * node)
                return kind === "stacked" ? Math.max(...own) : own[0]
            }
            expect(`${kind} ${Math.round(size("normal"))} ${Math.round(size("large"))}`).toBe(`${kind} 20 26`)
        }
    })

    test("text is 13 units or more at the size a Chart starts at on the board, in every kind", () => {
        const sizes = KINDS.map(kind =>
            draw(TWO, { kind, title: "Letters", subtitle: "By season" }).reduce((n, s) => s.kind === "text" ? Math.min(n, s.size) : n, 99))
        expect(sizes.filter(s => s < 13)).toEqual([])
    })

    test("twelve cities under columns or a line are all named, on a slant, and the numbers move to an axis", () => {
        const cells = table(12, 1, 1240)
        for (const textSize of ["normal", "large"] as const) for (const kind of ["columns", "stacked", "line"] as const) {
            const shapes = draw(cells, { textSize, kind, h: 350 })
            const names = texts(shapes, "name")
            expect(names.map(t => t.text)).toEqual(CITIES)
            expect(names.filter(t => t.angle === undefined || t.angle > -0.78 || t.angle < -1.05 || t.align !== "right").map(t => t.text)).toEqual([])
            // The end of each is under its own mark.
            const marks = kind === "line" ? shapes.flatMap(s => s.kind === "dot" ? [s.x] : []) : bars(shapes).map(b => b.x + b.w / 2)
            const ends = names.map((t, i) => Math.abs(t.x - t.size * 0.28 - marks[i]))
            expect(ends.filter(off => off > 1)).toEqual([])
            expect(words(shapes, "axis").length > 1).toBe(true)
            expect(words(shapes, "value")).toHaveLength(kind === "line" ? 1 : 0)
            expect(clashes(shapes, BASE_WIDTH, 350)).toEqual([])
        }
        // Few names stand level.
        expect(texts(draw(TWO), "name").map(t => t.angle)).toEqual([undefined, undefined])
    })

    test("a name too long for its slant is cut, and stays in the picture", () => {
        const long = "The post office at the end of the longest street in the old town"
        const shapes = draw([["Office", "Letters"], ...Array.from({ length: 10 }, (_, i): TableCell[] => [i === 6 ? long : CITIES[i], 1000 + i])])
        const names = words(shapes, "name")
        expect(names).toHaveLength(10)
        expect(names[6].endsWith("\u2026") && names[6].length > 8).toBe(true)
        expect(clashes(shapes)).toEqual([])
    })

    test("names are left out where slanted ones would touch, and among months or years, which stand level", () => {
        const under = (names: string[], textSize: "normal" | "large" = "large") =>
            texts(draw([["When", "Letters"], ...names.map((n, i): TableCell[] => [n, 1000 + i])], { textSize }), "name")
        const many = under(Array.from({ length: 40 }, (_, i) => `${CITIES[i % 12]} ${i}`), "normal")
        expect(many.length >= 12 && many.length < 40 && many.every(t => t.angle !== undefined)).toBe(true)
        const months = under(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"])
        const years = under(Array.from({ length: 24 }, (_, i) => String(2001 + i)))
        for (const shown of [months, years]) {
            expect(shown.length >= 3 && shown.length < 24).toBe(true)
            expect(shown.filter(t => t.angle !== undefined)).toEqual([])
        }
        expect(months.length < 12).toBe(true)
    })

    test("a line with four times the dates is about four times the work, not sixteen", () => {
        // Work is what map and filter walk while a chart is laid out: a time
        // would differ from run to run.
        const walked = (days: number) => {
            const cells: TableCell[][] = [["Day", "Letters"], ...Array.from({ length: days }, (_, i): TableCell[] =>
                [new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), 1000 + i])]
            const { map, filter } = Array.prototype
            let count = 0
            Array.prototype.map = function (this: unknown[], ...args: Parameters<typeof map>) { count += this.length; return map.apply(this, args) } as typeof map
            Array.prototype.filter = function (this: unknown[], ...args: Parameters<typeof map>) { count += this.length; return filter.apply(this, args) } as typeof filter
            try {
                expect(texts(draw(cells, { kind: "line" }), "name").length > 2).toBe(true)
            } finally {
                Array.prototype.map = map
                Array.prototype.filter = filter
            }
            return count
        }
        const times = walked(1200) / walked(300)
        expect(times < 5 ? "in step" : `${times.toFixed(1)} times the work`).toBe("in step")
    })

    test("dates and plain numbers in even steps are a scale; other names, and uneven steps, are not", () => {
        const even = ["1,2,3", "1990,2000,2010", "0.5,1,1.5", "-10,0,10", "Jan,Feb,Mar", "Nov,Dec,Jan,Feb", "January 2026,February 2026,March 2026", "Mon,Tue,Wed", "Q3,Q4,Q1", "Q4 2025,Q1 2026,Q2 2026",
            "2026-01-05,2026-01-12,2026-01-19", "1/1/2026,2/1/2026,3/1/2026", "28 Feb 2026,1 Mar 2026,2 Mar 2026", "Dec 30,Dec 31,Jan 1", "9:00,9:30,10:00", "2026-01,2026-04,2026-07"]
        const uneven = ["Porto,Bergen,Kyoto", "1,2,4", "5,5,5", "Jan,Feb,Apr", "Jan,Feb,Total", "Marble,Oak,Pine", "March,Wed,Dawn", "2026-01-05,2026-01-12,2026-03-19", "Room 1,Room 2,Room 3", "1,2"]
        expect(even.filter(n => !inEvenSteps(n.split(",")))).toEqual([])
        expect(uneven.filter(n => inEvenSteps(n.split(",")))).toEqual([])
    })

    test("a number is never written for a mark whose name is left out, few names or many", () => {
        const bad: string[] = []
        for (const textSize of ["normal", "large"] as const) for (const kind of ["columns", "bars", "stacked"] as const) for (let names = 2; names <= 30; names++) for (const series of [1, 2, 3]) for (const least of [2, 1240]) {
            const shapes = draw(table(names, series, least), { textSize, kind })
            const numbers = [...words(shapes, "value"), ...words(shapes, "total")].length
            if (numbers > 0 && words(shapes, "name").length < names) bad.push(`${textSize} ${kind}, ${names} names, ${series} series`)
        }
        expect(bad).toEqual([])
        // Twelve bars with Large Text have the room for every name.
        const large = draw(table(12, 1, 1240), { textSize: "large", kind: "bars", title: "Letters sorted", h: 350 })
        expect([words(large, "name").length, words(large, "value").length]).toEqual([12, 12])
        // A line's end number has its name too.
        expect(words(draw([["When", "Letters"], ...Array.from({ length: 23 }, (_, i): TableCell[] => [String(2001 + i), 1000 + i])], { kind: "line" }), "name").pop()).toBe("2023")
    })

    test("a ring and a stack fold their smallest parts into Other, wherever they stand, and keep the table's order", () => {
        const letters = [412, 893, 1240, 655, 780, 341, 1105, 960, 502, 288, 1334, 719]
        const ring = draw([["City", "Letters"], ...letters.map((n, i): TableCell[] => [CITIES[i], n])], { kind: "ring" })
        expect(words(ring, "name")).toEqual(["Bergen", "Kyoto", "Valparaiso", "Oaxaca", "Hobart", "Nairobi", "Riga", "Other"])
        expect(words(ring, "value")).toEqual(["893", "1,240", "780", "1,105", "960", "1,334", "719", "2,198"])
        const stacked = draw([["Season", ...CITIES], ["Spring", ...letters], ["Autumn", ...letters]], { kind: "stacked" })
        expect(words(stacked, "legend")).toEqual(["Bergen", "Kyoto", "Valparaiso", "Oaxaca", "Hobart", "Nairobi", "Riga", "Other"])
        expect(words(stacked, "total")).toEqual(["9,229", "9,229"])
    })

    test("a ring's list has its names whole where the ring can give way to them", () => {
        const cut: string[] = []
        for (const textSize of ["normal", "large"] as const) for (let n = 5; n < 9; n++) for (const number of [3, 77, 1334, 14884]) {
            const name = "Oaxacaxacaxa".slice(0, n)
            if (words(draw([["City", "Letters"], [name, number], ["Rye", 7]], { kind: "ring", textSize }), "name")[0] !== name) cut.push(`${textSize} ${name} ${number}`)
        }
        expect(cut).toEqual([])
    })

    test("one long name does not cost its neighbours theirs, while they clear each other", () => {
        const cells: TableCell[][] = [["City", "Letters"], ["Porto", 412], ["Riga", 893], ["Santiago", 1240], ["Cork", 655], ["Oslo", 780]]
        for (const textSize of ["normal", "large"] as const) {
            const shapes = draw(cells, { textSize })
            expect(words(shapes, "name")).toEqual(["Porto", "Riga", "Santiago", "Cork", "Oslo"])
            expect(clashes(shapes)).toEqual([])
        }
    })

    test("a line's low point has its number under it, clear of the line; the others over them", () => {
        const line = draw([["Month", "Visits"], ["Jan", 600], ["Feb", 900], ["Mar", 500], ["Apr", 800]], { kind: "line" })
        const dots = line.flatMap(s => s.kind === "dot" ? [s] : [])
        expect(texts(line, "value").map((t, i) => t.y > dots[i].y ? "under" : "over")).toEqual(["under", "over", "under", "over"])
    })

    test("no text crosses another or leaves the picture, at either size, few names or many", () => {
        const bad: string[] = []
        for (const textSize of ["normal", "large"] as const) for (const kind of KINDS) for (const names of [1, 2, 5, 12, 40]) for (const series of [1, 2, 8, 10]) {
            for (const [title, subtitle] of [["", ""], ["Letters sorted by hand in one long evening", "All cities, spring and autumn, counted by two people"]]) {
                const found = clashes(draw(table(names, series, 1240), { textSize, kind, title, subtitle }))
                if (found.length > 0) bad.push(`${textSize} ${kind}, ${names} names, ${series} series: ${found[0]}`)
            }
        }
        expect(bad).toEqual([])
    })

    test("as many colours are counted as are drawn: a series or a part each, eight at most, none for Other", () => {
        const drawn = (cells: TableCell[][], kind: ChartParams["kind"]) => {
            const used = new Set(draw(cells, { kind }).flatMap(s => s.kind === "rect" || s.kind === "sector" || s.kind === "dot" ? [s.color] : []))
            used.delete(chartInk("auto").other)
            return used.size
        }
        for (const kind of KINDS) for (const n of [1, 2, 8, 11]) {
            const cells = kind === "ring" ? table(n, 2, 50) : table(3, n, 50)
            expect(`${kind} ${n}: ${chartColorCount(chartTable(cells), kind)}`).toBe(`${kind} ${n}: ${drawn(cells, kind)}`)
        }
        expect([chartColorCount(chartTable(TWO), "columns"), chartColorCount(chartTable(table(11, 1, 5)), "ring"), chartColorCount(chartTable([]), "ring")]).toEqual([2, 7, 0])
    })

    test("a set colour is used; a row left alone follows the look", () => {
        const light = chartInk("light")
        expect(seriesColors({ color1: "#aa3366", color2: DEFAULT_SERIES_COLORS[1] }, light).slice(0, 2)).toEqual(["#aa3366", light.series[1]])
    })

    test("no numbers, nothing drawn", () => {
        expect(draw([])).toEqual([])
        expect(draw([["Only", "words"], ["a", "b"]])).toEqual([])
    })
})

describe("chart: the node", () => {
    test("few settings in view, each explained, the rest folded", () => {
        const def = getNodeRegistry().get("chart")!
        const rows = Object.entries(def.parameters)
        expect(rows.filter(([, s]) => !s.group).map(([k]) => k)).toEqual(["kind", "title", "range", "showValues"])
        expect(rows.filter(([, s]) => !s.description).map(([k]) => k)).toEqual([])
        expect(Object.values(def.parameterGroups ?? {}).every(g => g.collapsed)).toBe(true)
    })

    test("a dropdown row, which draws no name, tells by its choice alone which setting it is", () => {
        const rows = Object.values(getNodeRegistry().get("chart")!.parameters!)
        const choices = rows.flatMap(p => p.type === "select" ? p.options.map(o => o.label) : [])
        expect(choices.length > 8).toBe(true)
        expect(choices.filter((label, i) => choices.indexOf(label) !== i)).toEqual([])
        for (const p of rows) if (p.type === "text") expect(p.placeholder === p.label).toBe(false)
    })

    test("unwired it waits; a range that is not one says so", async () => {
        const def = getNodeRegistry().get("chart")!
        const run = async (range: string, wired: boolean) => {
            const out = await def.execute({ ...def.getDefaultParams(), range }, createMockContext({
                getInput: () => wired ? { type: "table", sheets: [{ name: "Sheet1", rows: TWO }] } : null,
            }))
            const first = out[0]?.output
            return first?.type === "error" ? first.message : first?.type ?? "nothing"
        }
        expect(await run("", false)).not.toBe("image")
        expect(await run("nope", true)).toContain("nope")
    })
})

function chartGraph(params: Partial<ChartParams> = {}): Graph {
    const sheet = createGraphNode({ type: "spreadsheet", id: "sheet", x: 40, y: 40 })
    const chart = createGraphNode({ type: "chart", id: "chart", x: 500, y: 40 })
    chart.params = { ...chart.params, ...params }
    return { nodes: [sheet, chart], connections: [{ id: "c1", fromNodeId: "sheet", fromPortId: "sheet-out-table", toNodeId: "chart", toPortId: "chart-in-table" }] }
}

describeIf(isGPUAvailable(), "chart: live from a Spreadsheet", () => {
    afterEach(() => releaseAllSheets())

    test("the picture follows an edit, its undo and a new colour, at its set size", async () => {
        const id = sheetForNode("sheet")!
        const set = (row: number, column: number, text: string) => magerie.sheet!.setInput(id, 0, row, column, text)
        set(1, 1, "City"); set(1, 2, "Letters"); set(2, 1, "Porto"); set(2, 2, "10"); set(3, 1, "Bergen"); set(3, 2, "10")
        const graph = chartGraph({ width: 800, height: 500, color1: "#ff0000" })
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const stop = invalidateSheetOutputs(engine, () => graph)
        let texture = ""
        engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
            const out = r.nodeId === "chart" ? r.outputs[0]?.output : undefined
            if (out?.type === "image" && out.handle) texture = out.handle.textureId
        })
        /** Red pixels in the left and the right half: the two columns. */
        const red = (): [number, number] => {
            const px = readTexture(texture)
            const n: [number, number] = [0, 0]
            for (let y = 0; y < 500; y += 4) for (let x = 0; x < 800; x += 4) {
                const p = px.at(x, y)
                if (p.r > 200 && p.g < 60 && p.b < 60) n[x < 400 ? 0 : 1]++
            }
            return n
        }
        const log = new ActionLog()
        try {
            engine.setGraph(toExecutableNodes(graph.nodes), graph.connections)
            await engine.execute()
            expect(texture === "" ? "no picture" : "picture").toBe("picture")
            const size = magerie.gpu!.getTextureSize(texture)!
            expect([size.width, size.height]).toEqual([800, 500])
            const [left, right] = red()
            expect(left > 200 && Math.abs(left - right) < left * 0.05 ? "even" : `${left} and ${right}`).toBe("even")

            expect(commitSheetChange(log, "sheet", "Edit", s => magerie.sheet!.setInput(s, 0, 3, 2, "5"))).toBe(true)
            await engine.execute()
            const [, half] = red()
            expect(Math.abs(half / right - 0.5) < 0.05 ? "half as tall" : `${half} of ${right}`).toBe("half as tall")

            log.undo()
            await engine.execute()
            expect(red()).toEqual([left, right])

            engine.updateNodeParams("chart", { color1: "#00ff00" })
            await engine.execute()
            expect(red()).toEqual([0, 0])
        } finally {
            stop()
            engine.dispose()
        }
    })
})

describeIf(isGPUAvailable(), "chart: what is drawn", () => {
    /** The pixels and the box of one mark where `is` holds, in a chart drawn
     *  at 960 x 600: the first from column `from` on, ending where more than
     *  `gap` columns hold none of it. */
    async function ink(cells: TableCell[][], params: Partial<ChartParams>, is: (p: { r: number; g: number; b: number }) => boolean, from = 0, gap = 0) {
        const def = getNodeRegistry().get("chart")!
        const out = await def.execute({ ...def.getDefaultParams(), width: 960, height: 600, ...params }, createMockContext({
            nodeId: "drawn", gpu: createGPUContext(), outputSize: { width: 960, height: 600 },
            getInput: () => ({ type: "table", sheets: [{ name: "Sheet1", rows: cells }] }),
        }))
        const o = out[0].output
        const id = o.type === "image" ? (o.handle as { textureId?: string }).textureId : undefined
        if (!id) throw new Error(`gave a ${o.type}`)
        const px = readTexture(id)
        const hits: Array<[number, number]> = []
        let [x0, x1, y0, y1] = [960, -1, 600, -1]
        // The first mark from `from` on, up to a column without any.
        for (let x = from; x < 960; x++) {
            const column = Array.from({ length: 600 }, (_, y) => y).filter(y => is(px.at(x, y)))
            if (column.length === 0) {
                if (hits.length > 0 && x - x1 > gap) break
                continue
            }
            for (const y of column) hits.push([x, y])
            x0 = Math.min(x0, x); x1 = x; y0 = Math.min(y0, column[0]); y1 = Math.max(y1, column[column.length - 1])
        }
        magerie.gpu!.releaseTexture(id)
        return { hits, x0, x1, y0, y1 }
    }
    const red = (p: { r: number; g: number; b: number }) => p.r > 200 && p.g < 60 && p.b < 60

    test("a value is level with the middle of its bar", async () => {
        const cells: TableCell[][] = [["City", "x"], ["", 1111]]
        const params: Partial<ChartParams> = { kind: "bars", color1: "#ff0000" }
        const bar = await ink(cells, params, red)
        const text = await ink(cells, params, p => p.r > 150 && p.g > 150 && p.b > 150, bar.x1 + 3, 12)
        expect(text.hits.length > 50).toBe(true)
        const off = (text.y0 + text.y1) / 2 - (bar.y0 + bar.y1) / 2
        expect(Math.abs(off) <= 2.5 ? "level" : `${off} px off`).toBe("level")
    })

    test("a ring is round and a line has its width", async () => {
        const ring = await ink([["Part", "x"], ["All", 5]], { kind: "ring", color1: "#ff0000" }, red)
        const [cx, cy, r] = [(ring.x0 + ring.x1) / 2, (ring.y0 + ring.y1) / 2, (ring.x1 - ring.x0) / 2]
        // The outermost ink along each of 72 directions.
        const reach = new Array<number>(72).fill(0)
        for (const [x, y] of ring.hits) {
            const d = Math.hypot(x - cx, y - cy)
            const k = Math.floor(((Math.atan2(y - cy, x - cx) / Math.PI + 1) / 2) * 71.999)
            reach[k] = Math.max(reach[k], d)
        }
        const worst = Math.max(...reach.map(d => Math.abs(d - r)))
        expect(worst < 2 ? "round" : `${worst} px off`).toBe("round")

        const line = await ink([["Month", "x"], ["Jan", 5], ["Feb", 5]], { kind: "line", color1: "#ff0000", showValues: false }, red, 0, 8)
        // Both dots and the line between them, across the clear ring at each dot.
        expect(line.x1 - line.x0 > 400).toBe(true)
        const middle = Math.round((line.x0 + line.x1) / 2)
        const thick = line.hits.filter(([x]) => x === middle).length
        // 2.25 units at two pixels to a unit.
        expect(thick >= 3 && thick <= 5 ? "its width" : `${thick} px`).toBe("its width")
    })
})

describe("chart: on the board", () => {
    afterEach(() => releaseAllSheets())

    test("at rest only the wired Table port shows; the pointer over the body brings out the output", () => {
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={chartGraph()} /></ContextMenuProvider>)
        flushAll()
        const dot = (port: string) => elementExists(`port-chart-chart-${port}-shape-circle`)
        expect([dot("in-table"), dot("out-image")]).toEqual([true, false])
        const r = getElement("node-chart")!.getScreenRect()
        hoverAt(r.x + r.width / 2, r.y + r.height / 2)
        expect([dot("in-table"), dot("out-image")]).toEqual([true, true])
    })

    test("the body says what to wire in, and the gear opens the settings", () => {
        const graph = chartGraph()
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={{ ...graph, connections: [] }} /></ContextMenuProvider>)
        flushAll()
        expectElement("node-chart").toBeVisible()
        expectElement("chart-hint-chart").toBeVisible()
        expectElement("chart-hint-chart").toBeInsideOf("node-chart")
        expectElement("chart-hint-chart").toMeetWCAG("AA")
        expect(auditLayout("node-chart").filter(i => i.severity === "error")).toHaveLength(0)
        click("chart-settings-badge-chart")
        flushAll()
        expectElement("chart-settings-chart").toBeVisible()
        expect(auditLayout("chart-settings-chart").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

describeIf(isGPUAvailable(), "chart: the colours listed", () => {
    afterEach(() => releaseAllSheets())

    test("More has a colour for each series or part drawn, and follows the kind, also back to a picture that was kept", async () => {
        const id = sheetForNode("sheet")!
        table(5, 2, 40).forEach((row, r) => row.forEach((cell, c) => magerie.sheet!.setInput(id, 0, r + 1, c + 1, String(cell))))
        mountTestHarness(<ContextMenuProvider><DragBoard graph={chartGraph({ width: 320, height: 200 })} /></ContextMenuProvider>)
        flushAll()
        const rows = () => [1, 2, 3, 4, 5, 6, 7, 8].filter(n => elementExists(`color-label-chart-color${n}`)).join("")
        // The hint gives way to the picture.
        await settle("the first picture", () => elementExists("chart-image-chart"), { budgetMs: 8000 })
        click("chart-settings-badge-chart")
        flushAll()
        click("param-group-more-chart")
        flushAll()
        expect(rows()).toBe("12")
        expectElement("select-control-chart-textSize-value").toBeVisible()
        expect(auditLayout("chart-settings-chart").filter(i => i.severity === "error")).toHaveLength(0)

        let runs = 0
        dragBoardState.pipe!.engine.on("nodeComplete", (r: { nodeId: string }) => { if (r.nodeId === "chart") runs++ })
        dragBoardState.pipe!.updateNodeParams("chart", { kind: "ring" })
        await settle("a ring's five parts", () => rows() === "12345", { budgetMs: 8000 })
        dragBoardState.pipe!.updateNodeParams("chart", { kind: "columns" })
        await settle("the two series again", () => rows() === "12", { budgetMs: 8000 })
        expect(runs > 0).toBe(true)
    })
})
