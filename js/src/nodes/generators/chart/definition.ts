// A Spreadsheet's cells as a picture of a chart: columns, bars, stacked
// columns, lines or a ring. The table is read by chartTable.ts, placed by
// layout.ts and drawn by paint.ts; this file is the settings and the run.

import type { NodeDefinition, ParameterSchema } from "../../types"
import type { ExecutionContext, PortOutput, Renderable } from "../../../pipeline"
import type { ChartParams } from "../../../node-types"
import type { Canvas2DContext } from "../../../canvas2d"
import { createGPUImageHandle } from "../../imageHandles"
import { drawSize } from "../../_drawSize"
import { waitingFor } from "../../_waiting"
import { renderRenderableToTexture } from "../renderer2d"
import { cellsInRange, chartTable } from "./chartTable"
import { BASE_HEIGHT, BASE_WIDTH, chartColorCount, layoutChart } from "./layout"
import { DEFAULT_SERIES_COLORS, chartInk, seriesColors } from "./look"
import { canvasMeasure, paintChart } from "./paint"
import type { ChartTable } from "./types"

const DEFAULTS: ChartParams = {
    kind: "columns", title: "", range: "", showValues: true,
    subtitle: "", look: "auto", textSize: "normal", background: true, numbers: "auto", width: 1600, height: 1000,
    // Left at these, a colour follows the look (look.ts).
    ...Object.fromEntries(DEFAULT_SERIES_COLORS.map((color, i) => [`color${i + 1}`, color])),
}

const MIN_SIZE = 64
const MAX_SIZE = 8192

/** Everything the first look at a chart does not need. */
const MORE = "More"

const colorRows = Object.fromEntries(DEFAULT_SERIES_COLORS.map((color, i): [string, ParameterSchema] => [
    `color${i + 1}`,
    { type: "color", label: `Color ${i + 1}`, description: `Series ${i + 1}, or part ${i + 1} of a ring.`, default: color, group: MORE },
]))

/** By picture, how many of its colours it draws with, for the settings to
 *  list no others. Kept with the picture: one from the cache (an undo) runs
 *  nothing here. */
const COLORS_STATE_KEY = "chartColors"
const COLORS_KEPT = 64
type ColorsByPicture = Array<[textureId: string, count: number]>

function noteColors(context: ExecutionContext, textureId: string, count: number): void {
    const before = context.getState<ColorsByPicture>(COLORS_STATE_KEY) ?? []
    context.setState<ColorsByPicture>(COLORS_STATE_KEY, [...before.filter(([id]) => id !== textureId), [textureId, count] as [string, number]].slice(-COLORS_KEPT))
}

/** How many colours the picture a Chart shows draws with; none without one.
 *  `getState` reads the node's instance state. */
export function chartColorsShown(getState: (key: string) => unknown, textureId: string | undefined): number {
    if (!textureId) return 0
    const known = getState(COLORS_STATE_KEY) as ColorsByPicture | undefined
    return known?.find(([id]) => id === textureId)?.[1] ?? DEFAULT_SERIES_COLORS.length
}

/** The settings listed for a chart that draws with `colors` colours. */
export function chartRowsShown(colors: number): Set<string> {
    const over = new Set(Object.keys(colorRows).slice(colors))
    return new Set(Object.keys(chartNode.parameters).filter(key => !over.has(key)))
}

/** The chart as a recipe at `width` x `height` pixels. */
function chartRenderable(table: ChartTable, params: ChartParams, width: number, height: number): Renderable {
    const ink = chartInk(params.look)
    const surface = params.background ? ink.surface : null
    // Text keeps its share of the picture at any size of it.
    const scale = Math.min(width / BASE_WIDTH, height / BASE_HEIGHT)
    return {
        kind: "canvas2d",
        id: "chart",
        paint(target: unknown) {
            const ctx = target as Canvas2DContext
            if (surface) {
                ctx.fillStyle = surface
                ctx.fillRect(0, 0, width, height)
            }
            paintChart(ctx, layoutChart({
                ...params, table, ink, colors: seriesColors(params, ink),
                width: width / scale, height: height / scale, measure: canvasMeasure(ctx, scale),
            }), scale, surface)
        },
    } as Renderable
}

export const chartNode: NodeDefinition<"chart"> = {
    type: "chart",
    displayName: "Chart",
    searchAliases: ["graph", "plot", "columns", "bar chart", "column chart", "line chart", "pie", "donut", "ring", "data", "statistics"],
    description: "Draws a Spreadsheet's numbers as columns, bars, lines or a ring.",
    category: "GENERATORS",
    width: 480,
    height: 300,
    minWidth: 160,
    minHeight: 100,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        suppressAutoHeader: true,
        userSized: true,
        hasOwnPreview: true,
    },

    ports: {
        inputs: [{ id: "in-table", name: "Table", type: "table" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    // The body is the picture; these rows open from the gear on its title
    // (node-graph/ChartNode.tsx).
    parameterGroups: { [MORE]: { collapsed: true } },
    parameters: {
        kind: {
            type: "select", label: "Kind", description: "How the numbers are drawn.", default: "columns",
            options: [
                { label: "Columns", value: "columns" },
                { label: "Bars", value: "bars" },
                { label: "Stacked Columns", value: "stacked" },
                { label: "Line", value: "line" },
                { label: "Ring", value: "ring" },
            ],
        },
        title: { type: "text", label: "Title", description: "Empty, a single series shows its own name.", default: "", placeholder: "None", clearable: true },
        range: { type: "text", label: "Range", description: "Cells to draw: A1:C5, Sheet2!A1:C5, or two blocks, A1:A5, C1:C5. Empty is the whole first sheet. The first column is the names, the first row the series.", default: "", placeholder: "Whole table", clearable: true },
        showValues: { type: "toggle", label: "Show Values", description: "Writes the numbers on the chart where they fit; else an axis shows them.", default: true },
        subtitle: { type: "text", label: "Subtitle", description: "A smaller line under the title.", default: "", placeholder: "None", clearable: true, group: MORE },
        look: {
            type: "select", label: "Look", description: "Automatic follows Magerie's theme.", default: "auto", group: MORE,
            // A dropdown row shows its choice and no name, so the choice says it.
            options: [{ label: "Automatic Look", value: "auto" }, { label: "Dark Look", value: "dark" }, { label: "Light Look", value: "light" }],
        },
        textSize: {
            type: "select", label: "Text Size", description: "Large suits a chart shown small or read from far away. A crowded chart then slants its names and moves its numbers to an axis.", default: "normal", group: MORE,
            options: [{ label: "Normal Text", value: "normal" }, { label: "Large Text", value: "large" }],
        },
        background: { type: "toggle", label: "Background", description: "Off, the picture is transparent behind the chart.", default: true, group: MORE },
        numbers: {
            type: "select", label: "Numbers", description: "Full writes 1,234,567 and Short 1.2M. Automatic goes short from a million.", default: "auto", group: MORE,
            options: [{ label: "Automatic Numbers", value: "auto" }, { label: "Full Numbers", value: "full" }, { label: "Short Numbers", value: "short" }],
        },
        width: { type: "number", label: "Width", description: "The picture's width in pixels.", default: 1600, min: MIN_SIZE, max: MAX_SIZE, step: 1, group: MORE },
        height: { type: "number", label: "Height", description: "The picture's height in pixels.", default: 1000, min: MIN_SIZE, max: MAX_SIZE, step: 1, group: MORE },
        ...colorRows,
    },

    getDefaultParams(): ChartParams {
        return { ...DEFAULTS }
    },

    async execute(own: ChartParams, context: ExecutionContext): Promise<PortOutput[]> {
        const params = { ...DEFAULTS, ...own }
        const input = context.getInput("in-table")
        if (!input || input.type !== "table") return waitingFor("in-table")
        const read = cellsInRange(input.sheets, params.range)
        if ("error" in read) return [{ portId: "out-image", output: { type: "error", message: read.error } }]
        const table = chartTable(read.cells)
        // A sheet with no number yet: nothing to draw, and no mistake.
        if (table.series.length === 0 || !context.gpu) return waitingFor("in-table")
        const size = drawSize(params, context)
        // The recipe is painted at twice the size it is given, so half the
        // picture's gives the picture its own pixels.
        const [w, h] = [size.width, size.height].map(n => Math.round(Math.min(MAX_SIZE, Math.max(1, n)) / 2) || 1)
        const drawn = renderRenderableToTexture(chartRenderable(table, params, w, h), { suggestedResolution: { width: w, height: h } }, context.gpu, 0)
        if (!drawn) return [{ portId: "out-image", output: { type: "error", message: "The chart did not draw" } }]
        noteColors(context, drawn.textureId, chartColorCount(table, params.kind))
        return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("chart", drawn.textureId, drawn.width, drawn.height) } }]
    },
}
