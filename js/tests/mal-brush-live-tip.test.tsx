// Live leading-edge lag (#310, re-pinned in #930): GPU pixel regression.
//
// #310: Nikko Rull (now Charcoal) shipped taperSize 1 + taperOpacity 1 +
// tip 0. Both catch-up floors sat at 0, so the live front painted nothing
// for a paint tick and read as cursor lag. Fixed by authoring (8a0f096ea).
// The 10-brush rebuild (3e9fabd54) ships Charcoal with no end taper; the
// catch-up floors in StrokeCoordinator are unchanged.
//
// Lessons from three failed instruments:
//   1. Param-shape heuristics pass real lag: the ~33ms paint tick outruns a
//      30ms window, so only the floors render live, at pixel magnitude.
//   2. A per-dab size/alpha model mis-scores both ways (overlap, sparse
//      shapes).
//   3. No one number classifies lag across families: faint washes, sprays
//      and wet development are authored looks. Lag = a crisp body whose
//      front is absent near the pen, a relative percept. So: pin against a
//      crisp reference (Ink, the old Inker) in the same run, and check the
//      instrument still flags #310's taper.
//
// Instrument: the real StrokeCoordinator (explicit time, catch-up on as in
// usePainting, 33ms ticks) into a real native stroke session (MAL shape +
// grain resolved); read the live composite mid-stroke. Two gaps, both pen to
// the nearest column: `trace` where the ink is >= 2% of the body's, `visible`
// where it is >= 10%. 2400px/s: an invisible tail scales with speed, a
// visible one doesn't.
//
// Charcoal is averaged over strokes on different grain: at its pointed end the
// last 15px are single faint dots between the grain's holes, so one stroke
// reads where a dark dot happens to fall (pressure .35, 24 places: 24 to 44px
// with the tip picture of 0.1.37, 26 to 48px with the one after it).
//
// Brushes by MAL node id (`mal-<category>-brush`, rebuild-mal.ts): a display
// rename can't empty the pin.
//
// Measured 2026-12-28 (radius 15, pressures .5/.35, worst case, js = native),
// trace / visible:
//   Ink (reference)                  24 / 24px
//   Charcoal, Pencil shipped         19 / 20, 23 / 23px
//   Charcoal + #310's taper          65 / 68px   2.7x
//   Sliders toward pointed (#931), before -> now:
//     Charcoal Taper .75             26 / 49 -> 23 / 23px
//     Charcoal Taper .9              50 / 74 -> 24 / 24px
//     Charcoal Taper 1               74 / 84 -> 24 / 44px (34 with 0.1.37's tip)
//     Pencil Point Sharp             53 / 61 -> 24 / 24px
//     Ink Taper 1                    24 / 24px

import { describeIf, test, expect, repoPath } from "./framework"
import { hasArchive } from "../src/document"
import { hasNativeFS } from "../src/fs"
import { loadMal, MAL_PRESET_PREFIX } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import { brushDefinitionToSettings } from "../src/brush-library"
import type { BrushDefinition } from "../src/brush-library"
import { BRUSH_CATEGORIES } from "../src/brush-simple"
import type { BrushMacroDef } from "../src/brush-simple"
import { coordinatorOn, STROKE_ENGINES } from "./test-helpers"
import type { StrokeEngineName } from "./test-helpers"
import type { BrushSettings } from "../src/brush"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"

const nativeReady = hasArchive() && hasNativeFS()
    && typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu

const SPEED_PX_S = 2400
const SAMPLE_DT_S = 0.008   // ~120Hz pen input
const TICK_MS = 33          // usePainting's paint timer cadence
const SIM_END_S = 0.4
const BRUSH_RADIUS = 15
const PRESSURES = [0.5, 0.35]
const START_X = 60
const CENTER_Y = 32
const CANVAS_W = 1300
const CANVAS_H = 64
// How far right each averaged stroke starts, across one 256px grain tile.
const SHIFTS = [0, 101, 202, 47, 148, 249]
const FRONT_PX = 120        // how far behind the pen the front is looked for

const REFERENCE = "ink"
const PINNED = ["charcoal", "pencil"]
// Nikko Rull's taper before #310's fix.
const PRE_310_TAPER = { taperSize: 1, taperTip: 0, taperOpacity: 1, taperPressure: 1, taperEndLength: 0.2 }
// Each Simple-mode slider that reaches taperSize 1, and that end's t (#931).
const TAPER_SLIDERS = [
    { slug: "charcoal", macro: "taper", pointedEnd: 1 },
    { slug: "pencil", macro: "point", pointedEnd: 0 },
    { slug: "ink", macro: "taper", pointedEnd: 1 },
]
// The same sliders' pointed ends as they were before #931: a tip of size 0,
// and an opacity taper. Planted, so the instrument is seen to catch them.
const PRE_931: { label: string; slug: string; params: Partial<BrushDefinition> }[] = [
    ...[0.75, 0.9, 1].map(t => ({
        label: `charcoal taper=${t}`, slug: "charcoal",
        params: { taperStartLength: 0.3 * t, taperEndLength: 0.35 * t, taperSize: t, taperTip: 0, taperOpacity: 0.6 * t, taperPressure: 0.4 * t },
    })),
    {
        label: "pencil point=0", slug: "pencil",
        params: { sizeMin: 0.11, taperStartLength: 0.2, taperEndLength: 0.25, taperSize: 1, taperTip: 0, taperOpacity: 0.5, taperPressure: 0.3 },
    },
]
// Fractions of the way to the pointed end; Charcoal lagged from 0.75.
const TOWARD_POINTED = [0.75, 0.9, 1]
const PASS_RATIO = 1.15
// The visible gap's bound for Charcoal at its most pointed, whose last dots
// are fainter than 10% by design; its trace gap keeps PASS_RATIO.
const POINTED_DOTS_RATIO = 2
const DISCRIMINATION_RATIO = 1.4

/** One live stroke, no commit and no lift (the lift freeze would fill the
 *  tail). `front[k]` is the highest alpha in the column k px behind the pen;
 *  `body` the mean of that over a converged window far behind it (past the
 *  start taper, older than any catch-up). */
function liveFront(engine: StrokeEngineName, settings: BrushSettings, pressure: number, startX: number): { front: number[]; body: number } {
    const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
    const layer = handle.addLayer()
    try {
        if (!handle.beginStroke(layer, brushSettingsToCanvasStrokeOpts(settings))) throw new Error("beginStroke failed")
        const coord = coordinatorOn(engine, (d) => {
            handle.dab(d.x, d.y, d.size, d.dabOpacity, d.rotation)
        })
        // Production live path enables the width catch-up (usePainting does
        // this on stroke start); without it every dab stamps full and the
        // harness measures nothing. Must precede beginStroke (catchupActive
        // is derived there).
        coord.setCatchupEnabled(true)
        coord.beginStroke(startX, CENTER_Y, pressure, settings, "live-gap-sim", 0)
        let penX = startX
        let lastTickMs = 0
        for (let t = SAMPLE_DT_S; t <= SIM_END_S + 1e-9; t += SAMPLE_DT_S) {
            penX = startX + SPEED_PX_S * t
            coord.strokeTo(penX, CENTER_Y, pressure, t)
            const tMs = t * 1000
            if (tMs - lastTickMs >= TICK_MS) {
                coord.tickCatchup(tMs)
                lastTickMs = tMs
            }
        }
        const tex = magerie.gpu!.readbackTexture(handle.compositeTextureId())
        if (!tex) throw new Error("composite readback failed")
        const pen = Math.round(penX)
        const colMax = (x: number): number => {
            let m = 0
            for (let y = CENTER_Y - 20; y <= CENTER_Y + 20; y++) m = Math.max(m, tex.data[(y * tex.width + x) * 4 + 3])
            return m
        }
        let body = 0
        let n = 0
        for (let x = pen - 400; x <= pen - 200; x += 8, n++) body += colMax(x)
        return { front: Array.from({ length: FRONT_PX }, (_, k) => colMax(pen - k)), body: body / n }
    } finally {
        handle.cancelStroke()
        handle.release()
    }
}

interface Gaps { trace: number; visible: number }

/** Pen to the nearest column with ink, worst over PRESSURES; FRONT_PX when
 *  there is none. */
function gapsPx(engine: StrokeEngineName, slug: string, def: BrushDefinition): Gaps {
    const settings = brushDefinitionToSettings(def, BRUSH_RADIUS, { r: 0, g: 0, b: 0 }, 1)
    const worst: Gaps = { trace: 0, visible: 0 }
    for (const pressure of PRESSURES) {
        const strokes = (slug === "charcoal" ? SHIFTS : [0]).map(dx => liveFront(engine, settings, pressure, START_X + dx))
        const mean = (of: (s: { front: number[]; body: number }) => number) => strokes.reduce((sum, s) => sum + of(s), 0) / strokes.length
        const body = mean(s => s.body)
        if (body < 20) throw new Error(`${slug}'s body reads ${body.toFixed(1)} of 255: nothing painted`)
        const front = Array.from({ length: FRONT_PX }, (_, k) => mean(s => s.front[k]))
        const gap = (share: number) => { const k = front.findIndex(a => a >= body * share); return k < 0 ? FRONT_PX : k }
        worst.trace = Math.max(worst.trace, gap(0.02))
        worst.visible = Math.max(worst.visible, gap(0.1))
    }
    return worst
}

/** `run` with the shipped MAL brushes, by node id (`mal-<slug>-brush`). */
function withShippedBrushes(run: (definition: (slug: string) => BrushDefinition) => void): void {
    const result = loadMal({ candidatePaths: [repoPath("assets/mal/library.mage")] })
    if (!result.ok) throw new Error(result.error)
    const reg = result.registry
    try {
        const presets = getMalBrushPresets(reg)
        run(slug => {
            const id = `${MAL_PRESET_PREFIX}mal-${slug}-brush`
            const preset = presets.find(p => p.id === id)
            if (!preset) throw new Error(`${id} left the shipped MAL library: re-pin or retire this test (#930)`)
            return preset.definition
        })
    } finally {
        reg.close()
    }
}

/** A Simple-mode macro by category id and key. */
function macroOf(slug: string, key: string): BrushMacroDef {
    const macro = BRUSH_CATEGORIES.find(c => c.id === slug)?.macros.find(m => m.key === key)
    if (!macro) throw new Error(`${slug}'s ${key} macro is gone: re-pin this test (#931)`)
    return macro
}

interface Row { label: string; gaps: Gaps; visibleRatio?: number }

const show = (r: Row) => `${r.label} ${r.gaps.trace}/${r.gaps.visible}px`

/** Why the row reads as lag against the reference; null when it doesn't. */
function lag(r: Row, ref: Gaps): string | null {
    const over = ([["trace", PASS_RATIO], ["visible", r.visibleRatio ?? PASS_RATIO]] as const)
        .filter(([level, bound]) => r.gaps[level] > ref[level] * bound)
        .map(([level, bound]) => `${level} ${(r.gaps[level] / ref[level]).toFixed(2)}x ${REFERENCE}'s (bound ${bound})`)
    return over.length ? `${r.label}: the live front trails the pen, ${over.join(", ")}` : null
}

for (const engine of STROKE_ENGINES) describeIf(nativeReady, `Live front lag (#310) [${engine}]`, () => {
    test("shipped Charcoal and Pencil fronts track the pen like Ink's; #310's taper still measures as lag", () => {
        withShippedBrushes(definition => {
            const ref = gapsPx(engine, REFERENCE, definition(REFERENCE))
            const pinned: Row[] = PINNED.map(slug => ({ label: slug, gaps: gapsPx(engine, slug, definition(slug)) }))
            const broken: Row = { label: "charcoal + #310's taper", gaps: gapsPx(engine, "charcoal", { ...definition("charcoal"), ...PRE_310_TAPER }) }
            const detail = [{ label: REFERENCE, gaps: ref }, ...pinned, broken].map(show).join(", ")
            const lags = pinned.map(r => lag(r, ref)).filter(Boolean)
            if (lags.length) throw new Error(`${lags.join("; ")}. Trace/visible: ${detail}`)
            if (Math.min(broken.gaps.trace / ref.trace, broken.gaps.visible / ref.visible) < DISCRIMINATION_RATIO) {
                throw new Error(`Instrument blind: #310's taper is under ${DISCRIMINATION_RATIO}x the reference; ` +
                    `engine changed, recalibrate. Trace/visible: ${detail}`)
            }
        })
    })

    test("each taper slider keeps a live front toward its pointed end (#931)", () => {
        withShippedBrushes(definition => {
            const ref = gapsPx(engine, REFERENCE, definition(REFERENCE))
            const rows: Row[] = TAPER_SLIDERS.flatMap(s => TOWARD_POINTED.map(p => {
                const t = s.pointedEnd === 1 ? p : +(1 - p).toFixed(2)
                return {
                    label: `${s.slug} ${s.macro}=${t}`,
                    gaps: gapsPx(engine, s.slug, { ...definition(s.slug), ...macroOf(s.slug, s.macro).apply(t) }),
                    visibleRatio: s.slug === "charcoal" && p === 1 ? POINTED_DOTS_RATIO : undefined,
                }
            }))
            // The same ends before #931 must each still read as lag, by the
            // same bounds.
            const before: Row[] = PRE_931.map(o => ({
                label: o.label,
                gaps: gapsPx(engine, o.slug, { ...definition(o.slug), ...o.params }),
                visibleRatio: rows.find(r => r.label === o.label)!.visibleRatio,
            }))
            const detail = `${[{ label: REFERENCE, gaps: ref }, ...rows].map(show).join(", ")}; before #931: ${before.map(show).join(", ")}`
            const lags = rows.map(r => lag(r, ref)).filter(Boolean)
            if (lags.length) throw new Error(`${lags.join("; ")}. Trace/visible: ${detail}`)
            const missed = before.filter(r => !lag(r, ref)).map(r => r.label)
            if (missed.length) throw new Error(`Instrument blind: ${missed.join(", ")} as before #931 passes. Trace/visible: ${detail}`)
        })
    })
})

describeIf(hasArchive() && hasNativeFS(), "Taper sliders at their defaults (#931)", () => {
    test("each reproduces its shipped brush: the live-tip change starts past the default", () => {
        withShippedBrushes(definition => {
            const drift: string[] = []
            let compared = 0
            for (const s of TAPER_SLIDERS) {
                const macro = macroOf(s.slug, s.macro)
                const shipped = definition(s.slug) as unknown as Record<string, unknown>
                for (const [key, value] of Object.entries(macro.apply(macro.defaultValue))) {
                    compared++
                    if (shipped[key] !== value) drift.push(`${s.slug} ${key}: shipped ${String(shipped[key])}, default ${String(value)}`)
                }
            }
            expect(compared).toBeGreaterThan(TAPER_SLIDERS.length)
            expect(drift.join("; ")).toBe("")
        })
    })
})
