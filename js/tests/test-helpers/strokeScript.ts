// The stroke script, v1 (#962): one description of a set of strokes that two
// apps draw, so their marks compare lane by lane. The Procreate rig
// plays it on the iPad; scriptEvents plays it into Magerie's stroke player.
// Format agreed with the rig: one brush per file, pressure constant per
// stroke (the rig sets it at the press-down), no tilt, t in ms from the
// stroke's first point, canvas px from the top left. The rig ignores
// `lanes`: they say where each group of marks lies and how to read it.

import { stroke } from "./strokePlayer"
import type { OracleEvent } from "./strokePlayer"
import { readMark, readCross, readTips, TOLERANCE } from "./markInstrument"
import type { MarkImage, MarkReading, CrossReading, TipReading } from "./markInstrument"

export const SCRIPT_FORMAT = "magerie-stroke-script"

export interface ScriptPoint {
    t: number
    x: number
    y: number
    p: number
}

/** A straight drag, for the rig's true-speed route (XCUICoordinate
 *  press-then-drag): one segment at one speed, a plain finger. The stroke's
 *  points are the same segment, for Magerie's playback. */
export interface ScriptDrag {
    from: [number, number]
    to: [number, number]
    /** canvas px/s */
    speed: number
    /** ms held still at `from` before moving */
    pressMs: number
    /** ms held still at `to` before the lift */
    holdMs: number
}

export interface ScriptStroke {
    id: string
    brush: string
    lane: string
    /** ms after the previous stroke's last point (the first: after the start) */
    gapBeforeMs: number
    points: ScriptPoint[]
    /** the finger set's strokes: the same stroke as one straight drag */
    drag?: ScriptDrag
}

/** staircase: stroke k of N starts k-1 segments in, so segment j holds j
 *  strokes; scrub: one stroke back and forth N times; pressure: one pass
 *  at the lane's pressure; one-pass: one pass with a finger (one fixed
 *  pressure); cross: two strokes crossing at `centre`; ends: one pass, read
 *  at its start and end. */
export type ScriptLaneKind = "staircase" | "scrub" | "pressure" | "one-pass" | "cross" | "ends"

export interface ScriptLane {
    id: string
    brush: string
    kind: ScriptLaneKind
    /** The line the marks run along, x0 to x1 at height y (cross: the arms'
     *  horizontal span, centred on (x0 + x1) / 2, y). */
    x0: number
    x1: number
    y: number
    /** Marks lie within this many px of the line. */
    band: number
    pressure: number
    /** px/s */
    speed: number
    /** staircase segments, or scrub passes */
    count?: number
    /** cross: each arm's angle from horizontal, degrees */
    angle?: number
    note: string
}

export interface ScriptBrush {
    id: string
    /** Procreate's library path, "Set > Brush" */
    procreate: string
    color: string
    opacity: number
    /** Procreate's size slider, once calibrated; until then null and the
     *  target width below is what to aim the size at. */
    sizePercent: number | null
    /** px: a full press (p = 1) draws a line this wide */
    targetFullWidthPx: number
    layer: string
}

export interface StrokeScript {
    format: typeof SCRIPT_FORMAT
    version: 1
    name: string
    canvas: { width: number; height: number }
    units: string
    sampleHz: number
    brushes: [ScriptBrush]
    lanes: ScriptLane[]
    strokes: ScriptStroke[]
    export: { format: "png"; hide: string[]; oneFilePerLayer: boolean }
}

const HZ = 240
const GAP_MS = 400

/** Points every 1000 / HZ ms along `path` (u = 0..1 over `ms`), pressure held. */
function sample(path: (u: number) => [number, number], ms: number, p: number): ScriptPoint[] {
    const n = Math.max(2, Math.round((ms / 1000) * HZ) + 1)
    return Array.from({ length: n }, (_v, i) => {
        const [x, y] = path(i / (n - 1))
        return { t: Math.round((i * 100000) / HZ) / 100, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, p }
    })
}

/** x0 to x1 at `speed`, then, if `easeMs`, slowing to a stop over that long. */
function line(x0: number, x1: number, y: number, speed: number, p: number, easeMs = 0): ScriptPoint[] {
    const len = Math.abs(x1 - x0)
    const dir = Math.sign(x1 - x0)
    const easeLen = (speed * easeMs) / 2000
    const cruiseMs = ((len - easeLen) / speed) * 1000
    const ms = cruiseMs + easeMs
    return sample(u => {
        const t = u * ms
        if (t <= cruiseMs) return [x0 + (dir * speed * t) / 1000, y]
        const s = (t - cruiseMs) / 1000
        const e = easeMs / 1000
        return [x0 + dir * ((speed * cruiseMs) / 1000 + speed * (s - (s * s) / (2 * e))), y]
    }, ms, p)
}

/** `passes` runs between x0 and x1 in one stroke. */
function scrub(x0: number, x1: number, y: number, speed: number, p: number, passes: number): ScriptPoint[] {
    const len = Math.abs(x1 - x0)
    const ms = ((len * passes) / speed) * 1000
    return sample(u => {
        const s = u * passes
        const k = Math.min(Math.floor(s), passes - 1)
        const f = s - k
        return [k % 2 === 0 ? x0 + (x1 - x0) * f : x1 - (x1 - x0) * f, y]
    }, ms, p)
}

export interface ScriptSpec {
    brush: Omit<ScriptBrush, "layer" | "targetFullWidthPx" | "sizePercent"> & { sizePercent?: number | null }
    /** "probe": 24 px wide, the probe's own scale; "small": 12 px, Magerie's
     *  default Pencil size, so the same scenes show how the brush scales. The
     *  width is Magerie's full press and the rig's finger width (the largest
     *  a finger reaches with the 6B is about 30 px, so no larger size). */
    size: "probe" | "small"
    /** The band read either side of each lane, in widths (default 1). A soft
     *  brush's fade runs well past its half-darkness width, so its band must
     *  take the fade in; the lanes stay where they are, so a band of 2 is
     *  for the small size only (40 px apart, the neighbour's ink then starts
     *  16 px past the band's rim). */
    bandWidths?: number
}

/** Magerie's own ladder of the brush probe's scenes: the 1-5 pass ladder
 *  (staircases), scrub, a pressure ladder, X crossings and stroke ends,
 *  for the guard proofs, which need pressure (a full press, light against
 *  mid). The rig draws fingerScript instead. Canvas 1000 x 1000 (square, as
 *  the stroke player's canvases are), lanes 600 px long. */
export function probeScript(spec: ScriptSpec): StrokeScript {
    const width = spec.size === "small" ? 12 : 24
    const id = spec.brush.id
    const lanes: ScriptLane[] = []
    const strokes: ScriptStroke[] = []
    const X0 = 200
    const X1 = 800
    const FAST = 720
    const SLOW = 180
    const RUN_OUT = 120
    const add = (lane: ScriptLane, runs: ScriptPoint[][]) => {
        lanes.push(lane)
        runs.forEach((points, k) => strokes.push({ id: `${lane.id}/${k + 1}`, brush: id, lane: lane.id, gapBeforeMs: GAP_MS, points }))
    }
    const staircase = (y: number, p: number) => {
        const seg = (X1 - X0) / 5
        add({ id: `staircase-p${p}`, brush: id, kind: "staircase", x0: X0, x1: X1, y, band: width, pressure: p, speed: FAST, count: 5, note: `5 separate strokes over one line at p ${p}, stroke k starting k-1 fifths in: segment j holds j strokes; each runs ${RUN_OUT} px past the lane, so a finger stroke's undrawn tail falls beyond the last segment` },
            [0, 1, 2, 3, 4].map(k => line(X0 + k * seg, X1 + RUN_OUT, y, FAST, p)))
    }
    const scrubLane = (y: number, p: number) => add({ id: `scrub-p${p}`, brush: id, kind: "scrub", x0: X0, x1: X1, y, band: width, pressure: p, speed: FAST, count: 5, note: `one stroke, back and forth 5 times at p ${p}` }, [scrub(X0, X1, y, FAST, p, 5)])
    const pass = (y: number, p: number, kind: "pressure" | "ends", speed: number, easeMs = 0, tag = "") =>
        add({ id: `${kind}-p${p}${tag}`, brush: id, kind, x0: X0, x1: X1, y, band: width, pressure: p, speed, note: `one stroke at p ${p}, ${speed} px/s${easeMs ? `, slowing to a stop over its last ${easeMs} ms` : ""}` }, [line(X0, X1, y, speed, p, easeMs)])
    const cross = (cx: number, cy: number, p: number) => {
        const half = 130
        const a = (25 * Math.PI) / 180
        const dx = half * Math.cos(a)
        const dy = half * Math.sin(a)
        const arm = (sx: number, sy: number, ex: number, ey: number) => {
            const len = Math.hypot(ex - sx, ey - sy)
            return sample(u => [sx + (ex - sx) * u, sy + (ey - sy) * u], (len / FAST) * 1000, p)
        }
        add({ id: `cross-p${p}`, brush: id, kind: "cross", x0: cx - dx, x1: cx + dx, y: cy, band: width, pressure: p, speed: FAST, angle: 25, note: `an X: two strokes at p ${p} crossing at (${cx}, ${cy}), 25 degrees either side of horizontal` },
            [arm(cx - dx, cy - dy, cx + dx, cy + dy), arm(cx - dx, cy + dy, cx + dx, cy - dy)])
    }
    staircase(50, 0.3)
    staircase(100, 0.6)
    scrubLane(150, 0.3)
    scrubLane(200, 0.6)
    for (let i = 0; i < 10; i++) pass(250 + 40 * i, Math.round((i + 1) * 10) / 100, "pressure", FAST)
    cross(350, 740, 0.6)
    cross(650, 740, 0.3)
    pass(850, 0.6, "ends", SLOW)
    pass(900, 0.6, "ends", SLOW, 200, "-stop")
    pass(950, 0.6, "ends", FAST, 0, "-fast")
    return {
        format: SCRIPT_FORMAT,
        version: 1,
        name: `${id}-ladder-${spec.size}`,
        canvas: { width: 1000, height: 1000 },
        units: "canvas px, origin top-left; t in ms from the stroke's first point; p = pressure 0-1, constant per stroke",
        sampleHz: HZ,
        brushes: [{ ...spec.brush, sizePercent: spec.brush.sizePercent ?? null, targetFullWidthPx: width, layer: id }],
        lanes,
        strokes,
        export: { format: "png", hide: ["Background colour"], oneFilePerLayer: false },
    }
}

/** Magerie's own overlap scenes at each of `pressures` (#962: on the
 *  glaze airbrushes "only the intersection gets darker ... like putting 2
 *  colored but transparent types on top of each other"): one pass, one
 *  stroke back and forth 5 times over the same line (building within a
 *  stroke), and an X of two strokes (building across strokes). Canvas
 *  1000 x 1000, a row of three lanes per pressure. */
export function overlapScript(spec: ScriptSpec, pressures: number[]): StrokeScript {
    const width = spec.size === "small" ? 12 : 24
    const band = Math.round(width * (spec.bandWidths ?? 1))
    const id = spec.brush.id
    const lanes: ScriptLane[] = []
    const strokes: ScriptStroke[] = []
    const X0 = 200
    const X1 = 800
    const FAST = 720
    const add = (lane: ScriptLane, runs: ScriptPoint[][]) => {
        lanes.push(lane)
        runs.forEach((points, k) => strokes.push({ id: `${lane.id}/${k + 1}`, brush: id, lane: lane.id, gapBeforeMs: GAP_MS, points }))
    }
    pressures.forEach((p, i) => {
        const y = 100 + 300 * i
        add({ id: `pass-p${p}`, brush: id, kind: "pressure", x0: X0, x1: X1, y, band, pressure: p, speed: FAST, note: `one stroke at p ${p}` }, [line(X0, X1, y, FAST, p)])
        add({ id: `scrub-p${p}`, brush: id, kind: "scrub", x0: X0, x1: X1, y: y + 60, band, pressure: p, speed: FAST, count: 5, note: `one stroke, back and forth 5 times at p ${p}` }, [scrub(X0, X1, y + 60, FAST, p, 5)])
        const cx = 500
        const cy = y + 170
        const half = 130
        const a = (25 * Math.PI) / 180
        const dx = half * Math.cos(a)
        const dy = half * Math.sin(a)
        const arm = (sx: number, sy: number, ex: number, ey: number) =>
            sample(u => [sx + (ex - sx) * u, sy + (ey - sy) * u], (Math.hypot(ex - sx, ey - sy) / FAST) * 1000, p)
        add({ id: `cross-p${p}`, brush: id, kind: "cross", x0: cx - dx, x1: cx + dx, y: cy, band, pressure: p, speed: FAST, angle: 25, note: `an X: two strokes at p ${p} crossing at (${cx}, ${cy}), 25 degrees either side of horizontal` },
            [arm(cx - dx, cy - dy, cx + dx, cy + dy), arm(cx - dx, cy + dy, cx + dx, cy - dy)])
    })
    return {
        format: SCRIPT_FORMAT,
        version: 1,
        name: `${id}-overlap-${spec.size}`,
        canvas: { width: 1000, height: 1000 },
        units: "canvas px, origin top-left; t in ms from the stroke's first point; p = pressure 0-1, constant per stroke",
        sampleHz: HZ,
        brushes: [{ ...spec.brush, sizePercent: spec.brush.sizePercent ?? null, targetFullWidthPx: width, layer: id }],
        lanes,
        strokes,
        export: { format: "png", hide: ["Background colour"], oneFilePerLayer: false },
    }
}

/** ms the rig holds a finger still before it drags (Procreate drops a
 *  finger stroke that moves at once). */
export const FINGER_PRESS_MS = 150

/** The finger set the rig draws at true speed: one straight
 *  segment at one speed per stroke (its `drag`), a plain finger at one fixed
 *  pressure (so `p` is 1 and the rig ignores it; Magerie plays the matched
 *  pressure). Two staircases, ten one-pass lanes (repeats of one finger
 *  stroke: their spread is the rig's own noise), two X's and two ends at
 *  constant speed. No scrub or slow-to-stop: they need a turn or a ramp
 *  inside one touch. Canvas 1000 x 1000, lanes 600 px long. */
export function fingerScript(spec: ScriptSpec): StrokeScript {
    const width = spec.size === "small" ? 12 : 24
    const id = spec.brush.id
    const lanes: ScriptLane[] = []
    const strokes: ScriptStroke[] = []
    const X0 = 200
    const X1 = 800
    const FAST = 720
    const SLOW = 180
    const RUN_OUT = 120
    const drag = (from: [number, number], to: [number, number], speed: number) => ({
        points: sample(u => [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u], (Math.hypot(to[0] - from[0], to[1] - from[1]) / speed) * 1000, 1),
        drag: { from, to, speed, pressMs: FINGER_PRESS_MS, holdMs: 0 },
    })
    const add = (lane: Omit<ScriptLane, "brush" | "band" | "pressure">, runs: Array<{ points: ScriptPoint[]; drag: ScriptDrag }>) => {
        lanes.push({ ...lane, brush: id, band: width * (spec.bandWidths ?? 1), pressure: 1 })
        runs.forEach((r, k) => strokes.push({ id: `${lane.id}/${k + 1}`, brush: id, lane: lane.id, gapBeforeMs: GAP_MS, points: r.points, drag: r.drag }))
    }
    const seg = (X1 - X0) / 5
    for (const [n, y] of [[1, 50], [2, 100]]) {
        add({ id: `staircase-${n}`, kind: "staircase", x0: X0, x1: X1, y, speed: FAST, count: 5, note: `5 separate strokes over one line, stroke k starting k-1 fifths in: segment j holds j strokes; each runs ${RUN_OUT} px past the lane, so a finger stroke's undrawn tail falls beyond the last segment` },
            [0, 1, 2, 3, 4].map(k => drag([X0 + k * seg, y], [X1 + RUN_OUT, y], FAST)))
    }
    for (let k = 1; k <= 10; k++) {
        const y = 250 + 40 * (k - 1)
        add({ id: `one-pass-${k}`, kind: "one-pass", x0: X0, x1: X1, y, speed: FAST, note: `one stroke at ${FAST} px/s, repeat ${k} of 10` }, [drag([X0, y], [X1, y], FAST)])
    }
    for (const [n, cx] of [[1, 350], [2, 650]]) {
        const cy = 740
        const half = 130
        const a = (25 * Math.PI) / 180
        const dx = Math.round(half * Math.cos(a) * 100) / 100
        const dy = Math.round(half * Math.sin(a) * 100) / 100
        add({ id: `cross-${n}`, kind: "cross", x0: cx - dx, x1: cx + dx, y: cy, speed: FAST, angle: 25, note: `an X: two strokes crossing at (${cx}, ${cy}), 25 degrees either side of horizontal` },
            [drag([cx - dx, cy - dy], [cx + dx, cy + dy], FAST), drag([cx - dx, cy + dy], [cx + dx, cy - dy], FAST)])
    }
    add({ id: "ends-slow", kind: "ends", x0: X0, x1: X1, y: 850, speed: SLOW, note: `one stroke at ${SLOW} px/s` }, [drag([X0, 850], [X1, 850], SLOW)])
    add({ id: "ends-fast", kind: "ends", x0: X0, x1: X1, y: 950, speed: FAST, note: `one stroke at ${FAST} px/s` }, [drag([X0, 950], [X1, 950], FAST)])
    return {
        format: SCRIPT_FORMAT,
        version: 1,
        name: `${id}-${spec.size}`,
        canvas: { width: 1000, height: 1000 },
        units: "canvas px, origin top-left; t in ms from the stroke's first point; a plain finger: one fixed pressure nobody sets, so p is 1 and unused by the rig (Magerie plays the matched pressure); each stroke's drag is the same segment as its points: from, to, speed in canvas px/s, held still pressMs before moving and holdMs before the lift",
        sampleHz: HZ,
        brushes: [{ ...spec.brush, sizePercent: spec.brush.sizePercent ?? null, targetFullWidthPx: width, layer: id }],
        lanes,
        strokes,
        export: { format: "png", hide: ["Background colour"], oneFilePerLayer: false },
    }
}

/** The script as a file: one stroke per line, its points on that line. */
export function scriptJson(script: StrokeScript): string {
    const body = JSON.stringify({ ...script, strokes: script.strokes.map((s, i) => ({ ...s, points: `@points${i}@` })) }, null, 1)
    return body.replace(/"@points(\d+)@"/g, (_m, i: string) => JSON.stringify(script.strokes[Number(i)].points)) + "\n"
}

/** The script as stroke-player input, from `at` (ms on the paint clock);
 *  returns the events and when the last stroke lifts. `dwellMs` holds each
 *  stroke still at its first point that long before it moves, as the
 *  Procreate rig does (Procreate drops a finger stroke that moves at once). */
export function scriptEvents(script: StrokeScript, at: number, opts: { dwellMs?: number } = {}): { events: OracleEvent[]; endMs: number } {
    const dwell = opts.dwellMs ?? 0
    const events: OracleEvent[] = []
    let clock = at
    for (const s of script.strokes) {
        const start = clock + s.gapBeforeMs
        const first = s.points[0]
        const held: ScriptPoint[] = []
        for (let t = 0; t < dwell; t += 1000 / script.sampleHz) held.push({ ...first, t })
        const pts = [...held, ...s.points.map(p => ({ ...p, t: p.t + dwell }))]
        events.push(...stroke({
            at: start, hz: script.sampleHz, n: pts.length,
            path: u => { const p = pts[Math.round(u * (pts.length - 1))]; return [p.x, p.y] },
            pressure: (_u, i) => pts[i].p,
            time: i => start + pts[i].t,
        }))
        clock = start + pts[pts.length - 1].t
    }
    return { events, endMs: clock }
}

export interface ScriptReadings {
    /** a staircase's segments (the middle 40% of each), a scrub's or a
     *  pass's middle third */
    marks: Array<{ lane: string; part: string; reading: MarkReading }>
    crosses: Array<{ lane: string; reading: CrossReading }>
    /** the ends lanes' starts and ends */
    tips: Array<{ lane: string; reading: TipReading }>
}

/** px before a stroke's end where a finger stroke may lay no ink: the rig
 *  found Procreate's 6B drops about the last 90 ms of a fast finger stroke
 *  (some 65 px at 720 px/s). */
export const FINGER_TAIL_PX = 100

/** Every lane of `script`, read from `img`, both apps alike. A staircase
 *  segment within FINGER_TAIL_PX of a stroke's end is skipped, and an X's
 *  arms are read only on the side they start from (drawn left to right).
 *  A scrub's ends are read like a stroke's: they are its turns. */
export function readScript(img: MarkImage, script: StrokeScript): ScriptReadings {
    const out: ScriptReadings = { marks: [], crosses: [], tips: [] }
    for (const l of script.lanes) {
        const line = { x0: l.x0, x1: l.x1, cy: l.y, band: l.band }
        if (l.kind === "staircase") {
            const seg = (l.x1 - l.x0) / (l.count ?? 5)
            const ends = script.strokes.filter(s => s.lane === l.id).map(s => s.points[s.points.length - 1].x)
            for (let j = 0; j < (l.count ?? 5); j++) {
                const a = l.x0 + j * seg
                const x0 = Math.round(a + 0.3 * seg)
                const x1 = Math.round(a + 0.7 * seg)
                if (ends.some(e => e - FINGER_TAIL_PX < x1 && e > x0)) continue
                out.marks.push({ lane: l.id, part: `${j + 1} strokes`, reading: readMark(img, { ...line, x0, x1 }) })
            }
        } else if (l.kind === "scrub" || l.kind === "pressure" || l.kind === "one-pass") {
            const third = (l.x1 - l.x0) / 3
            out.marks.push({ lane: l.id, part: l.kind === "scrub" ? `${l.count} passes` : "one pass", reading: readMark(img, { ...line, x0: Math.round(l.x0 + third), x1: Math.round(l.x1 - third) }) })
            // A scrub's ends are its turns: how far short of each the ink falls.
            if (l.kind === "scrub") out.tips.push({ lane: l.id, reading: readTips(img, line) })
        } else if (l.kind === "cross") {
            const angle = l.angle ?? 25
            const half = (l.x1 - l.x0) / 2 / Math.cos((angle * Math.PI) / 180)
            out.crosses.push({ lane: l.id, reading: readCross(img, { cx: Math.round((l.x0 + l.x1) / 2), cy: l.y, angle, half, band: l.band, leftOnly: true }) })
        } else {
            out.tips.push({ lane: l.id, reading: readTips(img, line) })
        }
    }
    return out
}

/** The complaints about the pencils of #552, each a row no brush change
 *  may bring back. */
export type GuardId = "ribbon" | "porous" | "crossing" | "solid"

export interface GuardRow {
    id: GuardId
    /** the complaint, verbatim */
    complaint: string
    said: string
    /** what is measured, in words */
    measure: string
    value: number
    /** `value` passes at or above this ("min") or at or below it ("max") */
    threshold: number
    bound: "min" | "max"
    /** the threshold came from the reference's own value, else it is stated */
    against: "reference" | "stated"
    pass: boolean
}

/** A crossing may read this much darker than two layers of its arms. */
export const CROSSING_TOLERANCE = 0.05
/** Arms lighter than this are too sparse to judge a crossing by. */
const CROSSING_MIN_ARM = 0.1

/** The one-pass lanes, at a pressure (Magerie's ladder) or with a finger. */
export const ONE_PASS = /^(pressure|one-pass)-/

function guardValues(r: ScriptReadings): Record<GuardId, number> {
    const mids = r.marks.filter(m => ONE_PASS.test(m.lane) && m.reading.darkness >= 0.15 && m.reading.darkness <= 0.85)
    const fives = r.marks.filter(m => m.lane.startsWith("staircase-") && m.part === "5 strokes")
    const crosses = r.crosses.filter(c => c.reading.arm >= CROSSING_MIN_ARM)
    const full = r.marks.find(m => m.lane === "pressure-p1")
    return {
        ribbon: mids.length ? Math.min(...mids.map(m => m.reading.grainContrast)) : NaN,
        porous: fives.length ? Math.min(...fives.map(m => m.reading.fill)) : NaN,
        crossing: crosses.length ? Math.max(...crosses.map(c => c.reading.crossing - c.reading.layered)) : NaN,
        solid: full ? full.reading.darkness : NaN,
    }
}

/** The rows for `readings`: against the reference's own values (Procreate
 *  drawing the same script) when given, else against stated thresholds. A
 *  guard neither script can read (a full press, in the finger set) is left
 *  out. */
export function guardRows(readings: ScriptReadings, reference?: ScriptReadings): GuardRow[] {
    const v = guardValues(readings)
    const ref = reference ? guardValues(reference) : null
    const rows: Array<Omit<GuardRow, "value" | "threshold" | "against" | "pass"> & { stated: number; fromRef: (x: number) => number }> = [
        { id: "ribbon", complaint: "a smooth gray ribbon", said: "2026-08-16", measure: "the least grain contrast of the one-pass marks between 0.15 and 0.85 dark", bound: "min", stated: TOLERANCE.grainContrast, fromRef: x => x - TOLERANCE.grainContrast },
        { id: "porous", complaint: "stayed porous forever", said: "2026-08-18", measure: "the least fill after 5 separate strokes, light and mid", bound: "min", stated: 0.9, fromRef: x => x - TOLERANCE.fill },
        { id: "crossing", complaint: "much darker than the arms", said: "2026-08-18", measure: "how much darker an X's crossing reads than two layers of its arms", bound: "max", stated: CROSSING_TOLERANCE, fromRef: x => x + CROSSING_TOLERANCE },
        { id: "solid", complaint: "pressing as hard as possible never reached fully solid", said: "2026-08-19", measure: "the darkness of a full press", bound: "min", stated: 0.95, fromRef: x => x - 0.05 },
    ]
    const hasFull = (r: ScriptReadings) => r.marks.some(m => m.lane === "pressure-p1")
    const readable = (id: GuardId) => id !== "solid" || hasFull(readings) || (reference !== undefined && hasFull(reference))
    return rows.filter(row => readable(row.id)).map(({ stated, fromRef, ...row }) => {
        const r = ref ? ref[row.id] : NaN
        const threshold = Number.isFinite(r) ? fromRef(r) : stated
        const value = v[row.id]
        const pass = Number.isFinite(value) && (row.bound === "min" ? value >= threshold : value <= threshold)
        return { ...row, value, threshold, against: Number.isFinite(r) ? "reference" : "stated", pass }
    })
}
