// The Chart's own shapes: a table as it reads it, and a drawing as its layout
// hands it to the painter.

import type { ChartKind, ChartNumbers, ChartTextSize } from "../../../node-types"

/** A number, and the text the sheet shows for it when it has a format. */
export interface ChartValue {
    value: number
    text?: string
}

export interface ChartSeries {
    name: string
    /** One per name, null where the sheet has no number. */
    values: Array<ChartValue | null>
}

/** Rows of the sheet are the names, columns the series. */
export interface ChartTable {
    names: string[]
    series: ChartSeries[]
}

/** The colours a look draws with. */
export interface ChartInk {
    surface: string
    text: string
    textSoft: string
    grid: string
    baseline: string
    /** What a fold of many small parts ("Other") is drawn in. */
    other: string
    series: readonly string[]
}

export type TextMeasure = (text: string, size: number, weight: number) => number

export interface ChartSpec {
    kind: ChartKind
    title: string
    subtitle: string
    showValues: boolean
    numbers: ChartNumbers
    textSize: ChartTextSize
    table: ChartTable
    ink: ChartInk
    /** By series, or by slice in a ring. */
    colors: readonly string[]
    /** The room to draw in, in layout units (BASE_WIDTH by BASE_HEIGHT is
     *  the size a Chart node starts at on the board). */
    width: number
    height: number
    measure: TextMeasure
}

/** `role` says what a shape stands for; nothing is drawn from it. */
export type ChartShape =
    | { kind: "rect"; role: "bar" | "swatch"; x: number; y: number; w: number; h: number; color: string; radii: [number, number, number, number]; series: number; index: number }
    | { kind: "rule"; role: "grid" | "baseline"; x1: number; y1: number; x2: number; y2: number; color: string }
    | { kind: "polyline"; role: "line"; points: Array<{ x: number; y: number }>; color: string; series: number }
    | { kind: "dot"; role: "point"; x: number; y: number; r: number; color: string; series: number; index: number }
    | { kind: "sector"; role: "slice"; cx: number; cy: number; inner: number; outer: number; from: number; to: number; gap: number; color: string; index: number }
    | { kind: "text"; role: "title" | "subtitle" | "legend" | "axis" | "name" | "value" | "total" | "note"; text: string; x: number; y: number; size: number; weight: number; color: string; align: "left" | "center" | "right"; /** Turned about its own point, in radians. */ angle?: number }

export type ChartText = Extract<ChartShape, { kind: "text" }>
