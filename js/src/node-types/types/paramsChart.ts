// The Chart node's params (nodes/generators/chart).

export type ChartKind = "columns" | "bars" | "stacked" | "line" | "ring"
/** "auto": the ground of Magerie's own theme. */
export type ChartLook = "auto" | "dark" | "light"
/** "full": 1,234. "short": 1.2K. "auto": full until a number is long. */
export type ChartNumbers = "auto" | "full" | "short"
export type ChartTextSize = "normal" | "large"

export interface ChartParams {
    kind: ChartKind
    title: string
    /** Cells to draw, "A1:C5" or "Sheet2!A1:A5, C1:C5"; "" is the whole of
     *  the first sheet. */
    range: string
    showValues: boolean
    subtitle: string
    look: ChartLook
    textSize: ChartTextSize
    /** Off leaves the ground transparent. */
    background: boolean
    numbers: ChartNumbers
    /** The picture's size in pixels. */
    width: number
    height: number
    /** By series (by slice in a ring). Absent, or at its default, a colour
     *  follows the look. */
    color1?: string
    color2?: string
    color3?: string
    color4?: string
    color5?: string
    color6?: string
    color7?: string
    color8?: string
}
