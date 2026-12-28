// The Chart's two looks. The series colours are eight hues in a fixed order,
// one set per ground, checked together for colour-blind readers and for
// contrast on it (README.md, "Colours"). A ninth series never gets a new hue.

import type { ChartLook, ChartParams } from "../../../node-types"
import type { ChartInk } from "./types"

/* eslint-disable magerie/no-raw-hex-colors -- a picture's own colours, not the app's chrome */
const DARK: ChartInk = {
    surface: "#1b1b1b",
    text: "#f2f2f2",
    textSoft: "#a6a6a6",
    grid: "#333333",
    baseline: "#5a5a5a",
    other: "#7a7a7a",
    series: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
}
const LIGHT: ChartInk = {
    surface: "#ffffff",
    text: "#191919",
    textSoft: "#5f5f5f",
    grid: "#e7e7e7",
    baseline: "#b8b8b8",
    other: "#9a9a9a",
    series: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
}
/* eslint-enable magerie/no-raw-hex-colors */

/** What a colour row shows until someone sets it. */
export const DEFAULT_SERIES_COLORS = DARK.series
export const CHART_MAX_SERIES = DARK.series.length

/** Automatic is Magerie's own ground, and Magerie's one theme is dark. */
export function chartInk(look: ChartLook): ChartInk {
    return look === "light" ? LIGHT : DARK
}

/** The colour of each series: the one set on its row, else the look's. A row
 *  still at its default follows the look. */
export function seriesColors(params: Partial<ChartParams>, ink: ChartInk): string[] {
    return ink.series.map((own, i) => {
        const set = params[`color${i + 1}` as "color1"]
        return typeof set === "string" && set !== "" && set.toLowerCase() !== DEFAULT_SERIES_COLORS[i] ? set : own
    })
}
