// How a chart writes its numbers: 1,234 in full, 3.9M in short, and a sheet's
// own format (12%, $4.50) where its cells have one.

import type { ChartNumbers } from "../../../node-types"
import type { ChartValue } from "./types"

/** From here on Automatic writes a value in short. */
const AUTO_SHORT_FROM = 1_000_000
/** And an axis' numbers, which are round. */
const AUTO_SHORT_TICKS_FROM = 10_000
const UNITS: ReadonlyArray<[number, string]> = [[1, ""], [1e3, "K"], [1e6, "M"], [1e9, "B"], [1e12, "T"]]

/** The marks round a chart's numbers, and how many decimals they need. */
export interface NumberStyle {
    short: boolean
    shortTicks: boolean
    percent: boolean
    /** A currency sign the sheet's own format leads with. */
    prefix: string
    decimals: number
    /** The sheet's text stands as it is. */
    keepText: boolean
}

function decimalsNeeded(n: number, most: number): number {
    for (let d = 0; d < most; d++) if (Math.abs(Number(n.toFixed(d)) - n) < 1e-9 * Math.max(1, Math.abs(n))) return d
    return most
}

function fullNumber(n: number, decimals: number): string {
    const [whole, rest] = Math.abs(n).toFixed(decimals).split(".")
    const text = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (rest ? `.${rest}` : "")
    return n < 0 && /[1-9]/.test(text) ? `-${text}` : text
}

export function shortNumber(n: number): string {
    const size = Math.abs(n)
    let u = 0
    while (u < UNITS.length - 1 && size >= UNITS[u + 1][0]) u++
    const written = (at: number) => {
        const scaled = size / UNITS[at][0]
        return scaled.toFixed(scaled < 99.95 ? 1 : 0).replace(/\.0$/, "")
    }
    // 999,950 rounds up to 1000K: that is 1M.
    if (u < UNITS.length - 1 && Number(written(u)) >= 1000) u++
    const text = written(u) + UNITS[u][1]
    return n < 0 && /[1-9]/.test(text) ? `-${text}` : text
}

export function numberStyle(values: readonly ChartValue[], numbers: ChartNumbers): NumberStyle {
    const largest = values.reduce((n, v) => Math.max(n, Math.abs(v.value)), 0)
    const texts = values.flatMap(v => v.text === undefined ? [] : [v.text.trim()])
    const percent = texts.length > 0 && texts.every(t => t.endsWith("%"))
    const prefixes = texts.map(t => /^-?\(?([^\d\s.,()-]{1,3})\s?-?\d/.exec(t)?.[1] ?? "")
    const prefix = prefixes.length > 0 && prefixes.every(p => p === prefixes[0]) ? prefixes[0] : ""
    const short = !percent && (numbers === "short" || (numbers === "auto" && largest >= AUTO_SHORT_FROM))
    return {
        short,
        shortTicks: short || (!percent && numbers === "auto" && largest >= AUTO_SHORT_TICKS_FROM),
        percent,
        prefix,
        decimals: values.reduce((n, v) => Math.max(n, decimalsNeeded(v.value * (percent ? 100 : 1), largest >= 1000 ? 1 : 2)), 0),
        keepText: !short,
    }
}

function dressed(n: number, style: NumberStyle, short: boolean, decimals: number): string {
    if (style.percent) return `${fullNumber(n * 100, decimals)}%`
    const text = short ? shortNumber(Math.abs(n)) : fullNumber(Math.abs(n), decimals)
    return `${n < 0 && /[1-9]/.test(text) ? "-" : ""}${style.prefix}${text}`
}

export function valueText(v: ChartValue, style: NumberStyle): string {
    return style.keepText && v.text !== undefined ? v.text.trim() : dressed(v.value, style, style.short, style.decimals)
}

export function tickText(n: number, step: number, style: NumberStyle): string {
    return dressed(n, style, style.shortTicks, decimalsNeeded(step * (style.percent ? 100 : 1), 4))
}

/** Round axis numbers that hold `min` to `max`, about `count` steps of them.
 *  Whole numbers get no fractions between them. */
export function axisTicks(min: number, max: number, count: number, whole: boolean): { ticks: number[]; step: number } {
    const span = max - min || Math.abs(max) || 1
    const rough = span / Math.max(1, count)
    const power = Math.pow(10, Math.floor(Math.log10(rough)))
    const lead = [1, 2, 2.5, 5, 10].find(n => n * power >= rough * 0.999) ?? 10
    let step = lead * power
    if (whole) step = step <= 1 ? 1 : lead === 2.5 && power < 10 ? 5 * power : step
    const from = Math.floor(min / step + 1e-9)
    const to = Math.max(from + 1, Math.ceil(max / step - 1e-9))
    return { ticks: Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step), step }
}

/** Each value's share of them all in whole percents that add up to 100: the
 *  largest remainders take what rounding down leaves. */
export function shareTexts(values: readonly number[]): string[] {
    const total = values.reduce((n, v) => n + v, 0)
    const exact = values.map(v => (v / total) * 100)
    const whole = exact.map(Math.floor)
    const left = 100 - whole.reduce((n, v) => n + v, 0)
    exact.map((v, i) => ({ i, rest: v - whole[i] })).sort((a, b) => b.rest - a.rest || a.i - b.i)
        .slice(0, left).forEach(({ i }) => { whole[i]++ })
    return whole.map(n => `${n}%`)
}
