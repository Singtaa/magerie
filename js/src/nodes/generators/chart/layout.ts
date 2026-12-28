// Where everything in a chart goes, as plain shapes (types.ts): no drawing
// and no GPU here, so a test reads a layout directly. Sizes are in layout
// units; the painter scales them to the picture.

import type { ChartKind, ChartTextSize } from "../../../node-types"
import type { ChartSeries, ChartShape, ChartSpec, ChartTable, ChartText, ChartValue, TextMeasure } from "./types"
import { CHART_MAX_SERIES } from "./look"
import { axisTicks, numberStyle, shareTexts, shortNumber, tickText, valueText } from "./numberText"
import type { NumberStyle } from "./numberText"
import { inEvenSteps } from "./nameSteps"

/** The room a default picture has: a Chart node's size on the board, so a
 *  size below is what it measures there. */
export const BASE_WIDTH = 480
export const BASE_HEIGHT = 300

const PAD = 20
/** Capital height over size, for text centred by its capitals. */
const CAP = 0.71
/** Between bars that touch, and between stacked parts. */
const GAP = 2
const CORNER = 4

/** The text of a chart, and what is measured by it. No text is ever made
 *  smaller to fit: names slant, and the values go to an axis. */
interface TextSizes {
    title: number
    subtitle: number
    /** Names, legend and axis. */
    label: number
    value: number
    /** Values inside a stack's parts, and the note. */
    small: number
    swatch: number
}

/** On a node of 576 x 420 a value is 20 units, or 26 large. */
const TEXT: Record<ChartTextSize, TextSizes> = {
    normal: { title: 22, subtitle: 16, label: 16, value: 16.7, small: 14, swatch: 12 },
    large: { title: 27, subtitle: 20.5, label: 20.8, value: 21.7, small: 18.2, swatch: 15 },
}

interface Box { x: number; y: number; w: number; h: number }

const down = (y: number, size: number) => y + (size * CAP) / 2
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0)

function cut(text: string, size: number, weight: number, room: number, measure: TextMeasure): string {
    // Room worked out from the text's own width can come out a hair less.
    if (measure(text, size, weight) <= room + 0.01) return text
    let n = text.length - 1
    while (n > 0 && measure(`${text.slice(0, n).trimEnd()}…`, size, weight) > room) n--
    return n > 0 ? `${text.slice(0, n).trimEnd()}…` : ""
}

/** Lines of at most `room`, the last one cut when there are more. */
function wrap(text: string, size: number, weight: number, room: number, most: number, measure: TextMeasure): string[] {
    const words = text.split(/\s+/).filter(w => w.length > 0)
    const lines: string[] = []
    let line = ""
    for (let i = 0; i < words.length; i++) {
        const next = line ? `${line} ${words[i]}` : words[i]
        if (!line || measure(next, size, weight) <= room) { line = next; continue }
        if (lines.length === most - 1) {
            line = [line, ...words.slice(i)].join(" ")
            break
        }
        lines.push(line)
        line = words[i]
    }
    if (line) lines.push(line)
    return lines.map(l => cut(l, size, weight, room, measure))
}

/** Which of too many parts keep a colour of their own beside an "Other": the
 *  largest, in the order they came in. */
function largest(sizes: readonly number[]): number[] {
    return sizes.map((size, i) => ({ size, i })).sort((a, b) => b.size - a.size || a.i - b.i)
        .slice(0, CHART_MAX_SERIES - 1).map(p => p.i).sort((a, b) => a - b)
}

/** Adds up what does not fit the colours. Parts of a whole fold their
 *  smallest into "Other"; anything else keeps the first ones and says so. */
function foldSeries(table: ChartTable, kind: ChartKind): { table: ChartTable; folded: boolean; note: string } {
    const { names, series } = table
    if (series.length <= CHART_MAX_SERIES) return { table, folded: false, note: "" }
    if (kind !== "stacked") {
        return { table: { names, series: series.slice(0, CHART_MAX_SERIES) }, folded: false, note: `First ${CHART_MAX_SERIES} of ${series.length} series` }
    }
    const kept = largest(series.map(s => sum(s.values.map(v => Math.abs(v?.value ?? 0)))))
    const rest = series.filter((_, i) => !kept.includes(i))
    const values = names.map((_, i) => ({ value: sum(rest.map(s => s.values[i]?.value ?? 0)) }))
    return { table: { names, series: [...kept.map(i => series[i]), { name: "Other", values }] }, folded: true, note: "" }
}

class Drawing {
    readonly shapes: ChartShape[] = []
    readonly sizes: TextSizes
    constructor(readonly spec: ChartSpec) {
        this.sizes = TEXT[spec.textSize] ?? TEXT.normal
    }

    text(role: ChartText["role"], text: string, x: number, y: number, size: number, color: string, align: ChartText["align"] = "left", weight = 400, angle?: number) {
        if (text) this.shapes.push({ kind: "text", role, text, x, y, size, weight, color, align, ...(angle === undefined ? {} : { angle }) })
    }
    rule(role: "grid" | "baseline", x1: number, y1: number, x2: number, y2: number) {
        this.shapes.push({ kind: "rule", role, x1, y1, x2, y2, color: role === "grid" ? this.spec.ink.grid : this.spec.ink.baseline })
    }
    width(text: string, size: number, weight = 400) {
        return this.spec.measure(text, size, weight)
    }
}

/** Where each name of a legend goes. Long names are cut, to a half of the
 *  width and then less, where whole ones would take more height than `most`. */
function legendRows(d: Drawing, names: readonly string[], room: number, most: number) {
    const { label: size, swatch } = d.sizes
    const rowHeight = size * 1.42
    const lay = (across: number) => {
        let x = 0
        let row = 0
        const places = names.map(name => {
            const label = cut(name, size, 400, (room - 16 * (across - 1)) / across - swatch - 6, d.spec.measure)
            const w = swatch + 6 + d.width(label, size)
            if (x > 0 && x + w > room + 0.01) { x = 0; row++ }
            const at = { label, x, row }
            x += w + 16
            return at
        })
        return { places, rows: row + 1, rowHeight }
    }
    for (let across = 1; across < 4; across++) {
        const rows = lay(across)
        if (rows.rows * rowHeight <= most) return rows
    }
    return lay(4)
}

/** Title, subtitle and legend from the top; returns the room under them. */
function drawHeader(d: Drawing, title: string, legend: ReadonlyArray<{ name: string; color: string }>): Box {
    const { width, height, subtitle, ink, measure } = d.spec
    const { title: titleSize, subtitle: subtitleSize, label: labelSize, swatch } = d.sizes
    const room = width - PAD * 2
    const legendBox = legend.length > 0 ? legendRows(d, legend.map(l => l.name), room, height * 0.3) : null
    const titles = (most: number) => ({ title: wrap(title, titleSize, 600, room, most, measure), subtitle: wrap(subtitle, subtitleSize, 400, room, most, measure) })
    // Two lines each, or one where two would leave the chart under half the height.
    let lines = titles(2)
    const above = lines.title.length * titleSize * 1.25 + lines.subtitle.length * subtitleSize * 1.35 + (legendBox ? legendBox.rows * legendBox.rowHeight : 0)
    if (above > height * 0.4) lines = titles(1)
    let y = PAD
    for (const line of lines.title) {
        d.text("title", line, PAD, y + titleSize * CAP, titleSize, ink.text, "left", 600)
        y += titleSize * 1.25
    }
    for (const line of lines.subtitle) {
        d.text("subtitle", line, PAD, y + subtitleSize * CAP + 1, subtitleSize, ink.textSoft)
        y += subtitleSize * 1.35
    }
    if (legendBox) {
        if (y > PAD) y += 5
        const { places, rows, rowHeight } = legendBox
        legend.forEach(({ color }, series) => {
            const { label, x, row } = places[series]
            const mid = y + row * rowHeight + labelSize / 2
            d.shapes.push({ kind: "rect", role: "swatch", x: PAD + x, y: mid - swatch / 2, w: swatch, h: swatch, color, radii: [2.5, 2.5, 2.5, 2.5], series, index: -1 })
            d.text("legend", label, PAD + x + swatch + 6, down(mid, labelSize), labelSize, ink.textSoft)
        })
        y += (rows - 1) * rowHeight + labelSize + 2
    }
    const top = y > PAD ? y + 12 : PAD
    return { x: PAD, y: top, w: room, h: Math.max(1, height - PAD - top) }
}

/** Of ticks this far apart, up a picture, every how many-th has its number. */
const everyTick = (apart: number, labelSize: number) => Math.max(1, Math.ceil(labelSize / Math.max(1, apart)))

interface Scale { min: number; max: number; ticks: number[]; step: number }

/** From zero for anything drawn as a length. `exact`: the numbers are written
 *  on the marks, so the longest one fills the room and there are no ticks. */
function lengthScale(values: readonly number[], count: number, exact: boolean): Scale {
    const lo = Math.min(0, ...values)
    const hi = Math.max(0, ...values)
    if (exact) return { min: lo, max: hi > lo ? hi : lo + 1, ticks: [], step: 1 }
    const { ticks, step } = axisTicks(lo, hi, count, values.every(Number.isInteger))
    return { min: ticks[0], max: ticks[ticks.length - 1], ticks, step }
}

/** A slanted name runs up to its mark at 45 degrees, or steeper, up to this,
 *  where they would touch at 45. */
const SLANT = Math.PI / 4
const STEEPEST = Math.PI / 3
/** From a line's capitals to under its tails, over size, and a hair more. */
const LINE = 0.95

/** How low slanted names may go in the room for a plot and them. */
const nameDrop = (room: number, size: number) => Math.min(room * 0.4, Math.max(size, room * 0.6 - size * 1.2))
/** How far a plot moves in for the first of them, over its width. */
const NAME_INDENT = 0.14

interface NameRow { lines: string[]; x: number }
interface Names {
    rows: NameRow[]
    /** The angle of names on a slant; 0 where they are level. */
    slant: number
    height: number
    shown: ReadonlySet<number>
    /** How far a slanted one would reach past the picture's left edge. */
    over: number
}

/** Names under a plot, `slot` apart, held inside `left` to `right`: level on
 *  one line or on two where they all clear each other, else all of them on a
 *  slant and no lower than `drop`, long ones cut. Some are left out only where
 *  slanted ones would touch, or where they are a scale (nameSteps.ts). Then
 *  the first is written, or with `keepLast` the last. */
function placeNames(d: Drawing, names: readonly string[], slot: number, at: (i: number) => number, left: number, right: number, drop: number, keepLast = false): Names {
    const { measure } = d.spec
    const size = d.sizes.label
    const words = names.map(name => name.split(/\s+/).filter(w => w).join(" "))
    // Walks only the ones it gives: a scale asks for one n after another.
    const every = (n: number) => {
        const shown: number[] = []
        for (let i = keepLast ? (names.length - 1) % n : 0; i < names.length; i += n) shown.push(i)
        return shown
    }
    // Stops at the first one that does not fit: a sheet can have thousands.
    const level = (shown: readonly number[], lines: (i: number) => string[] | null, apart: number): Names | null => {
        const rows: NameRow[] = []
        let end = -Infinity
        let most = 1
        for (const i of shown) {
            const own = lines(i)
            if (!own) return null
            const half = Math.max(0, ...own.map(line => d.width(line, size))) / 2
            const x = Math.min(Math.max(at(i), left + half), Math.max(left + half, right - half))
            if (half * 2 > right - left + 0.01 || x - half < end + apart) return null
            end = x + half
            most = Math.max(most, own.length)
            rows.push({ lines: own, x })
        }
        return { rows, slant: 0, height: most === 1 ? size * 1.8 : size * (0.6 + 1.2 * most), shown: new Set(shown), over: 0 }
    }
    // Two lines of a wide slot hold more of a long name than a slant does.
    const room = Math.max(8, slot - 6)
    const twoLines = (i: number) => {
        const lines = wrap(words[i], size, 400, room, 2, measure)
        return room >= size * 5 || lines.join(" ") === words[i] ? lines : null
    }
    const all = every(1)
    const scale = inEvenSteps(names)
    const apartBy = size * (scale ? 0.35 : 0.5)
    const whole = level(all, i => [words[i]], apartBy) ?? level(all, twoLines, 4)
    if (whole) return whole
    if (scale) {
        for (let n = 2; n < names.length; n++) {
            const fewer = level(every(n), i => [words[i]], apartBy)
            if (fewer) return fewer
        }
    }
    const shown = every(Math.max(1, Math.ceil((size * LINE) / Math.sin(STEEPEST) / slot - 1e-9)))
    const apart = shown.length > 1 ? Math.abs(shown[1] - shown[0]) * slot : Infinity
    const slant = Math.min(STEEPEST, Math.max(SLANT, Math.asin(Math.min(1, (size * LINE) / apart))))
    const [sin, cos] = [Math.sin(slant), Math.cos(slant)]
    let over = 0
    let longest = 0
    const rows = shown.map(i => {
        // The middle of its last capital is under the mark.
        const x = at(i) + size * CAP * sin / 2
        const reach = x - 4 - size * CAP * sin
        const low = cut(words[i], size, 400, drop / sin, measure)
        over = Math.max(over, d.width(low, size) * cos - reach)
        const line = cut(low, size, 400, Math.max(0, reach) / cos, measure)
        longest = Math.max(longest, d.width(line, size))
        return { lines: [line], x }
    })
    return { rows, slant, height: size * 1.2 + longest * sin, shown: new Set(shown), over }
}

function drawNames(d: Drawing, names: Names, y: number) {
    const size = d.sizes.label
    for (const { lines, x } of names.rows) {
        if (names.slant) d.text("name", lines[0], x, y + size, size, d.spec.ink.textSoft, "right", 400, -names.slant)
        else lines.forEach((line, k) => d.text("name", line, x, y + size * (0.6 + CAP + k * 1.2), size, d.spec.ink.textSoft, "center"))
    }
}

/** Ink that reads on a bar of this colour. */
function inkOn(color: string): string {
    const hex = /^#([0-9a-f]{6})/i.exec(color)?.[1]
    if (!hex) return "#ffffff" // eslint-disable-line magerie/no-raw-hex-colors -- a picture's own ink
    const [r, g, b] = [0, 2, 4].map(i => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    })
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return 1.05 / (light + 0.05) >= 3 ? "#ffffff" : "#0b0b0b" // eslint-disable-line magerie/no-raw-hex-colors -- a picture's own ink
}

interface BarPlan {
    names: string[]
    series: ChartSeries[]
    colors: readonly string[]
    style: NumberStyle
    note: string
}

/** Parts of one bar that sit on each other, positive up and negative down. */
function stackOf(series: readonly ChartSeries[], i: number): { parts: Array<{ from: number; to: number; s: number; v: ChartValue }>; up: number; downTo: number } {
    let up = 0
    let downTo = 0
    const parts: Array<{ from: number; to: number; s: number; v: ChartValue }> = []
    series.forEach((one, s) => {
        const v = one.values[i]
        if (!v || v.value === 0) return
        const from = v.value > 0 ? up : downTo
        const to = from + v.value
        if (v.value > 0) up = to
        else downTo = to
        parts.push({ from, to, s, v })
    })
    return { parts, up, downTo }
}

/** Columns, stacked columns and bars: one drawing, its value axis up the
 *  picture or across it. */
function drawBars(d: Drawing, box: Box, plan: BarPlan, across: boolean, stacked: boolean) {
    const { ink, showValues } = d.spec
    const { label: labelSize, value: size, small } = d.sizes
    const { series, colors, style } = plan
    const perName = stacked ? 1 : series.length
    const lengthRoom = across ? box.w : box.h
    let names = plan.names
    // A bar needs a few units to be one: past that, the first ones that fit.
    const slotsRoom = across ? box.h : box.w
    const fits = Math.max(1, Math.floor(slotsRoom / (perName * 3 + 3)))
    let note = plan.note
    if (names.length > fits) {
        note = `First ${fits} of ${names.length} rows`
        names = names.slice(0, fits)
    }
    const noteRoom = note ? small * 1.45 : 0

    const stacks = names.map((_, i) => stackOf(series, i))
    const ends = stacked
        ? stacks.flatMap(s => [s.up, s.downTo])
        : series.flatMap(s => names.map((_, i) => s.values[i]?.value ?? 0))
    const anyBelow = ends.some(v => v < 0)
    const anyAbove = ends.some(v => v > 0)

    const nameWidth = across
        ? Math.min(box.w * 0.36, names.reduce((n, name) => Math.max(n, d.width(name, labelSize)), 0))
        : 0

    const totalText = (i: number) => {
        const s = stacks[i]
        const parts = s.parts
        return parts.length === 1 ? valueText(parts[0].v, style) : valueText({ value: s.up + s.downTo }, style)
    }
    const labels = stacked
        ? names.map((_, i) => stacks[i].parts.length ? totalText(i) : "")
        : series.flatMap(s => names.map((_, i) => { const v = s.values[i]; return v ? valueText(v, style) : "" }))
    const widest = labels.reduce((n, l) => Math.max(n, d.width(l, size, 600)), 0)

    // Columns side by side are as wide as their numbers, where there is room.
    const thickest = across ? 30 : perName === 1 ? 56 : Math.max(46, showValues ? widest + 1 : 0)
    const thick = (slot: number) => Math.min(thickest, (slot * 0.72 - GAP * (perName - 1)) / perName)
    const drop = nameDrop(box.h, labelSize)
    const right = box.x + box.w
    const namesFrom = (from: number) => placeNames(d, names, (right - from) / names.length, i => from + ((right - from) / names.length) * (i + 0.5), box.x, right, drop)
    const indented = (from: number) => from + Math.min(namesFrom(from).over, box.w * NAME_INDENT)
    // The numbers go on the marks only where all of them fit; else an axis
    // and its lines stand in for them.
    const slotGuess = (across ? box.h - noteRoom : right - indented(box.x)) / names.length
    const pitch = perName === 1 ? slotGuess : thick(slotGuess) + GAP
    // Nor is a number written where some names are left out.
    const roomy = across ? null : namesFrom(indented(box.x))
    const named = across ? slotGuess >= labelSize * LINE : roomy!.shown.size === names.length
    const written = showValues && named && (across ? pitch >= size && widest < lengthRoom * 0.4 : widest <= pitch - (perName === 1 ? 4 : 1))
    const labelLong = across ? widest + 6 : size + 5

    const scale = lengthScale(ends, Math.max(2, Math.round((lengthRoom - (roomy?.slant ? roomy.height - labelSize * 1.8 : 0)) / (labelSize * (across ? 7.5 : 3)))), written)
    const tickLabels = scale.ticks.map(t => tickText(t, scale.step, style))
    const tickWidth = tickLabels.reduce((n, t) => Math.max(n, d.width(t, labelSize)), 0)
    const tickRow = across && scale.ticks.length ? 8 + labelSize : 0

    const beside = box.x + (across ? (nameWidth > 0 ? nameWidth + 10 : 0) : scale.ticks.length ? tickWidth + 8 : 0)
    const left = across ? beside : indented(beside)
    const slot = (across ? box.h - noteRoom - tickRow : right - left) / names.length
    const under = across ? null : namesFrom(left)
    // Names beside bars: one line each, some left out only where they would touch.
    const everyName = Math.max(1, Math.ceil((labelSize * LINE) / slot))
    const top = box.y + (!across && !written ? labelSize * 0.4 : 0)
    const bottom = box.y + box.h - noteRoom - (across ? tickRow : under!.height)

    // Along the value axis: `at(v)` is where the value v ends.
    const headAbove = written && anyAbove ? labelLong : 0
    const headBelow = written && anyBelow ? labelLong : 0
    const tickHalf = across && scale.ticks.length ? d.width(tickLabels[tickLabels.length - 1], labelSize) / 2 : 0
    const start = across ? left + headBelow : bottom - headBelow
    const end = across ? right - Math.max(headAbove, tickHalf) : top + headAbove
    const at = (v: number) => start + ((v - scale.min) / (scale.max - scale.min)) * (end - start)

    const numbered = everyTick(Math.abs(end - start) / (scale.ticks.length - 1), labelSize)
    scale.ticks.forEach((t, i) => {
        if (across) {
            if (t !== 0) d.rule("grid", at(t), top, at(t), bottom)
            d.text("axis", tickLabels[i], at(t), bottom + 8 + labelSize * CAP, labelSize, ink.textSoft, "center")
        } else {
            if (t !== 0) d.rule("grid", left, at(t), right, at(t))
            if (i % numbered === 0) d.text("axis", tickLabels[i], left - 8, down(at(t), labelSize), labelSize, ink.textSoft, "right")
        }
    })

    const w = Math.max(1, thick(slot))
    const group = w * perName + GAP * (perName - 1)
    const middle = (i: number) => (across ? top : left) + slot * (i + 0.5)

    const bar = (from: number, to: number, cross: number, s: number, i: number, rounded: boolean, lift: boolean) => {
        const sign = to >= from ? 1 : -1
        let a = at(from)
        let b = at(to)
        const forward = across ? sign : -sign
        // The gap between stacked parts comes off the far part's near end.
        if (lift && Math.abs(b - a) > GAP * 2) a += forward * GAP
        if (Math.abs(b - a) < 1.5) b = a + forward * 1.5
        const long = Math.abs(b - a)
        const r = rounded ? Math.min(CORNER, w * 0.3, long) : 0
        const radii: [number, number, number, number] = across
            ? (sign > 0 ? [0, r, r, 0] : [r, 0, 0, r])
            : (sign > 0 ? [r, r, 0, 0] : [0, 0, r, r])
        const rect = across
            ? { x: Math.min(a, b), y: cross, w: long, h: w }
            : { x: cross, y: Math.min(a, b), w, h: long }
        d.shapes.push({ kind: "rect", role: "bar", ...rect, color: colors[s], radii, series: s, index: i })
        return rect
    }
    const label = (role: "value" | "total", text: string, v: number, cross: number) => {
        if (across) d.text(role, text, at(v) + (v < 0 ? -6 : 6), down(cross, size), size, ink.text, v < 0 ? "right" : "left", 600)
        else d.text(role, text, cross, v < 0 ? at(v) + 5 + size * CAP : at(v) - 5, size, ink.text, "center", 600)
    }

    names.forEach((name, i) => {
        const first = middle(i) - group / 2
        if (across && i % everyName === 0) d.text("name", cut(name, labelSize, 400, nameWidth, d.spec.measure), left - 10, down(middle(i), labelSize), labelSize, ink.textSoft, "right")
        if (stacked) {
            const { parts, up, downTo } = stacks[i]
            for (const p of parts) {
                const outer = p.v.value > 0 ? p.to === up : p.to === downTo
                const rect = bar(p.from, p.to, first, p.s, i, outer, p.from !== 0)
                const text = valueText(p.v, style)
                if (showValues && under!.shown.size === names.length && parts.length > 1 && rect.h >= small * 1.5 && d.width(text, small, 600) <= w - 6) {
                    d.text("value", text, first + w / 2, down(rect.y + rect.h / 2, small), small, inkOn(colors[p.s]), "center", 600)
                }
            }
            if (written && labels[i]) label("total", labels[i], up > 0 || downTo === 0 ? up : downTo, middle(i))
            return
        }
        series.forEach((one, s) => {
            const v = one.values[i]
            if (!v) return
            const cross = first + s * (w + GAP)
            if (v.value !== 0) bar(0, v.value, cross, s, i, true, false)
            if (written) label("value", labels[s * names.length + i], v.value, cross + w / 2)
        })
    })
    if (across) d.rule("baseline", at(0), top, at(0), bottom)
    else d.rule("baseline", left, at(0), right, at(0))
    if (under) drawNames(d, under, bottom)
    d.text("note", note, box.x, box.y + box.h, small, ink.textSoft)
}

function drawLines(d: Drawing, box: Box, plan: BarPlan) {
    const { ink, showValues } = d.spec
    const { label: labelSize, value: size, small } = d.sizes
    const { names, series, colors, style } = plan
    const values = series.flatMap(s => s.values.flatMap(v => v ? [v.value] : []))
    const lo = Math.min(...values)
    const hi = Math.max(...values)
    const noteRoom = plan.note ? small * 1.45 : 0
    const drop = nameDrop(box.h, labelSize)
    const place = (from: number, to: number) => {
        const inset = Math.min(24, (to - from) / (names.length * 2))
        const gap = names.length > 1 ? (to - from - inset * 2) / (names.length - 1) : to - from
        const x = (i: number) => names.length > 1 ? from + inset + gap * i : (from + to) / 2
        return { inset, x, under: placeNames(d, names, gap, x, box.x, box.x + box.w, drop, true) }
    }
    // The widths beside the plot hang on its height: a first guess at them.
    const guess = place(box.x + labelSize * 2.5, box.x + box.w).under
    // Lines read by their slope, so numbers far from zero need not start there.
    const fromZero = lo <= 0 || lo < hi * 0.6
    const { ticks, step } = axisTicks(fromZero ? Math.min(0, lo) : lo, Math.max(fromZero ? 0 : lo, hi), Math.max(2, Math.round((box.h - labelSize * 2.5 - (guess.slant ? guess.height - labelSize * 1.8 : 0)) / (labelSize * 3))), values.every(Number.isInteger))
    const tickLabels = ticks.map(t => tickText(t, step, style))
    const beside = box.x + tickLabels.reduce((n, t) => Math.max(n, d.width(t, labelSize)), 0) + 8
    const left = beside + Math.min(place(beside, box.x + box.w).under.over, box.w * NAME_INDENT)

    // A number on every point where they fit side by side, else on the last.
    const widest = values.length && series.length === 1 && names.length <= 8 ? Math.max(...series[0].values.map(v => v ? d.width(valueText(v, style), size, 600) : 0)) : 0
    const each = showValues && series.length === 1 && names.length <= 8 && place(left, box.x + box.w).under.shown.size === names.length && widest + 6 <= (box.x + box.w - left) / names.length
    const last = series.map(s => { for (let i = names.length - 1; i >= 0; i--) if (s.values[i]) return i; return -1 })
    // One for each line at its end, unless they stand higher than the plot.
    const ends = showValues && !each && series.length * (size + 1) <= box.h - noteRoom - guess.height - labelSize * 1.2
    const endTexts = series.map((s, k) => ends && last[k] >= 0 ? valueText(s.values[last[k]]!, style) : "")
    const endRoom = endTexts.reduce((n, t) => Math.max(n, d.width(t, size, 600)), 0)
    const right = box.x + box.w - (endRoom > 0 ? endRoom + 10 : 0)
    const { inset, x, under } = place(left, right)
    const bottom = box.y + box.h - noteRoom - under.height
    const top = box.y + (each ? size + 4 : labelSize * 0.4)
    const y = (v: number) => bottom - ((v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * (bottom - top)

    // Where numbers follow the last points, the grid stops short of them.
    const gridEnd = endRoom > 0 ? x(names.length - 1) : right
    const numbered = everyTick((bottom - top) / (ticks.length - 1), labelSize)
    ticks.forEach((t, i) => {
        d.rule(i === 0 ? "baseline" : "grid", left, y(t), gridEnd, y(t))
        if (i % numbered === 0) d.text("axis", tickLabels[i], left - 8, down(y(t), labelSize), labelSize, ink.textSoft, "right")
    })
    series.forEach((s, k) => {
        let run: Array<{ x: number; y: number }> = []
        const flush = () => {
            if (run.length > 1) d.shapes.push({ kind: "polyline", role: "line", points: run, color: colors[k], series: k })
            run = []
        }
        s.values.forEach((v, i) => { if (v) run.push({ x: x(i), y: y(v.value) }); else flush() })
        flush()
    })
    const dots = names.length <= 16
    series.forEach((s, k) => s.values.forEach((v, i) => {
        const alone = v && !s.values[i - 1] && !s.values[i + 1]
        if (!v || !(dots || alone || i === last[k])) return
        d.shapes.push({ kind: "dot", role: "point", x: x(i), y: y(v.value), r: 4, color: colors[k], series: k, index: i })
        if (each) {
            const text = valueText(v, style)
            const half = d.width(text, size, 600) / 2
            // Under a low point, whose lines both go up; over any other.
            const low = [s.values[i - 1], s.values[i + 1]].every(n => !n || n.value > v.value) && names.length > 1
            const below = y(v.value) + 9 + size * CAP
            d.text("value", text, Math.min(Math.max(x(i), left + half + 2), box.x + box.w - half), low && below < bottom - 4 ? below : y(v.value) - 9, size, ink.text, "center", 600)
        }
    }))
    // The last numbers, side by side with their dots, pushed apart where two
    // lines end together.
    const tags = endTexts.map((text, k) => ({ text, k, y: text ? y(series[k].values[last[k]]!.value) : 0 })).filter(t => t.text && under.shown.has(last[t.k])).sort((a, b) => a.y - b.y)
    for (let i = 1; i < tags.length; i++) tags[i].y = Math.max(tags[i].y, tags[i - 1].y + size + 1)
    for (let i = tags.length - 1, floor = bottom; i >= 0; i--) {
        tags[i].y = Math.min(tags[i].y, floor)
        floor = tags[i].y - size - 1
    }
    for (const t of tags) d.text("value", t.text, right - inset + 10, down(t.y, size), size, ink.text, "left", 600)
    drawNames(d, under, bottom)
    d.text("note", plan.note, box.x, box.y + box.h, small, ink.textSoft)
}

/** The rows a ring draws: the first series', where there is something to draw. */
function ringParts(table: Pick<ChartTable, "names" | "series">): Array<{ name: string; v: ChartValue }> {
    return table.names.flatMap((name, i) => {
        const v = table.series[0]?.values[i]
        return v && v.value > 0 ? [{ name, v }] : []
    })
}

/** How many of its colours a chart of this table draws with: one for each
 *  series, or each part of a ring, but none for what "Other" adds up. */
export function chartColorCount(table: ChartTable, kind: ChartKind): number {
    const n = kind === "ring" ? ringParts(table).length : table.series.length
    if (n <= CHART_MAX_SERIES) return n
    return kind === "ring" || kind === "stacked" ? CHART_MAX_SERIES - 1 : CHART_MAX_SERIES
}

function drawRing(d: Drawing, box: Box, plan: BarPlan) {
    const { ink, showValues } = d.spec
    const { label: labelSize, value: valueSize, swatch } = d.sizes
    const { style, colors } = plan
    const parts = ringParts(plan)
    let slices = parts.map((s, i) => ({ ...s, color: colors[i] ?? ink.other }))
    if (parts.length > CHART_MAX_SERIES) {
        const kept = largest(parts.map(s => s.v.value))
        const rest = parts.filter((_, i) => !kept.includes(i))
        slices = [...kept.map((part, i) => ({ ...parts[part], color: colors[i] })), { name: "Other", v: { value: sum(rest.map(s => s.v.value)) }, color: ink.other }]
    }
    const total = sum(slices.map(s => s.v.value))
    if (total <= 0) return

    const beside = box.w > box.h * 1.25
    const row = Math.min(labelSize * 1.9, (beside ? box.h : box.h * 0.45) / slices.length)
    const list = row * slices.length
    const size = Math.min(valueSize, row * 0.8)
    const shares = shareTexts(slices.map(s => s.v.value))
    const numbers = slices.map(s => valueText(s.v, style))
    const longest = (texts: readonly string[], weight = 400) => Math.max(...texts.map(t => d.width(t, size, weight)))
    const nameWidth = swatch + 8 + longest(slices.map(s => s.name))
    const numberWidth = showValues ? 10 + longest(numbers, 600) : 0
    let shareWidth = showValues && !style.percent ? longest(shares) + 10 : 0

    // Beside the ring its list takes the width it needs: the ring gives way
    // first, down to a third of the picture, then the shares.
    const most = Math.max(8, (beside ? Math.min(box.h, box.w * 0.46) : Math.min(box.w, box.h - list - 14)) / 2)
    const gap = 28
    const need = nameWidth + numberWidth + shareWidth
    const outer = beside ? Math.max(Math.min(most, box.w * 0.17), Math.min(most, (box.w - gap - need) / 2)) : most
    const roomFor = beside ? box.w - outer * 2 - gap : box.w
    if (Math.min(nameWidth, swatch + 8 + size * 4) + numberWidth + shareWidth > roomFor) shareWidth = 0

    const cx = beside ? box.x + outer : box.x + box.w / 2
    const cy = beside ? box.y + box.h / 2 : box.y + outer
    const inner = outer * 0.64
    let angle = -Math.PI / 2
    slices.forEach((s, index) => {
        const to = angle + (s.v.value / total) * Math.PI * 2
        d.shapes.push({ kind: "sector", role: "slice", cx, cy, inner, outer, from: angle, to, gap: slices.length > 1 ? GAP : 0, color: s.color, index })
        angle = to
    })
    if (showValues && !style.percent) {
        const under = Math.min(labelSize, inner * 0.3)
        const big = Math.max(under, Math.min(26, inner * 0.46))
        let text = valueText({ value: total }, style)
        if (d.width(text, big, 600) > inner * 1.6) text = style.prefix + shortNumber(total)
        d.text("total", text, cx, cy + big * CAP * 0.3, big, ink.text, "center", 600)
        d.text("axis", "Total", cx, cy + big * CAP * 0.3 + under * 1.42, under, ink.textSoft, "center")
    }

    const x = beside ? cx + outer + gap : box.x
    const right = Math.min(box.x + box.w, x + Math.max(labelSize * 19, need))
    const y0 = beside ? cy - list / 2 : box.y + box.h - list
    slices.forEach((s, i) => {
        const mid = y0 + row * (i + 0.5)
        d.shapes.push({ kind: "rect", role: "swatch", x, y: mid - swatch / 2, w: swatch, h: swatch, color: s.color, radii: [2.5, 2.5, 2.5, 2.5], series: 0, index: i })
        const room = right - x - swatch - 8 - numberWidth - shareWidth
        d.text("name", cut(s.name, size, 400, Math.max(10, room), d.spec.measure), x + swatch + 8, down(mid, size), size, ink.textSoft)
        if (!showValues) return
        d.text("value", numbers[i], right - shareWidth, down(mid, size), size, ink.text, "right", 600)
        if (shareWidth > 0) d.text("axis", shares[i], right, down(mid, size), size, ink.textSoft, "right")
    })
}

/** The whole chart. Empty when the table has no number to draw. */
export function layoutChart(spec: ChartSpec): ChartShape[] {
    const { kind, ink } = spec
    if (spec.table.series.length === 0) return []
    const { table, folded, note } = foldSeries(spec.table, kind)
    const shown = kind === "ring" ? table.series.slice(0, 1) : table.series
    const colors = shown.map((_, i) => folded && i === shown.length - 1 ? ink.other : spec.colors[i])
    const plan: BarPlan = {
        names: table.names,
        series: shown,
        colors: kind === "ring" ? spec.colors : colors,
        style: numberStyle(shown.flatMap(s => s.values.flatMap(v => v ? [v] : [])), spec.numbers),
        note: kind === "ring" ? "" : note,
    }
    const d = new Drawing(spec)
    const legend = shown.length > 1 ? shown.map((s, i) => ({ name: s.name || `Series ${i + 1}`, color: colors[i] })) : []
    // One series has no legend, so its name is the title until there is one.
    const box = drawHeader(d, spec.title.trim() || (shown.length === 1 ? shown[0].name : ""), legend)
    if (kind === "ring") drawRing(d, box, plan)
    else if (kind === "line") drawLines(d, box, plan)
    else drawBars(d, box, plan, kind === "bars", kind === "stacked")
    return d.shapes
}
