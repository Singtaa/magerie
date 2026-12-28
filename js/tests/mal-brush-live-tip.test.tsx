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
// grain resolved); read the live composite mid-stroke. Gap = pen to the
// nearest column at >= 10% of the brush's converged body alpha. 2400px/s:
// an invisible tail scales with speed, a visible one doesn't.
//
// Brushes by MAL node id (`mal-<category>-brush`, rebuild-mal.ts): a display
// rename can't empty the pin.
//
// Measured 2026-10-20 (radius 15, pressures .5/.35, worst case, js = native):
//   Ink (reference)              24px
//   Charcoal / Pencil shipped    20 / 23px   0.83 / 0.96 -> bound 1.15
//   Charcoal + #310's taper      73px        3.0         -> floor 1.4
//   Charcoal + #310's fix        26px        1.08
//   Sliders toward pointed (#931), before -> after the live tip:
//     Charcoal Taper .75/.9/1   52/52/92px -> 22-24px
//     Pencil Point Sharp        66px -> 24px
//     Ink Taper 1               28px -> 24px
//   With the brush pictures of 0.1.37: Charcoal Taper .75/.9/1 reads
//   23/24/26px, 1.08 at worst.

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
const CANVAS_W = 1100
const CANVAS_H = 64
const START_X = 60
const CENTER_Y = 32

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
// Fractions of the way to the pointed end; Charcoal lagged from 0.75.
const TOWARD_POINTED = [0.75, 0.9, 1]
const PASS_RATIO = 1.15
const DISCRIMINATION_RATIO = 1.4

/** Distance (px) from the pen to the nearest column whose rendered alpha
 *  reaches 10% of the brush's own converged body alpha, measured on the
 *  LIVE composite (no commit, no lift — the lift freeze would fill the
 *  tail; mid-stroke is what the user sees while drawing). */
function measureOnsetGapPx(engine: StrokeEngineName, settings: BrushSettings, pressure: number): number {
    const opts = brushSettingsToCanvasStrokeOpts(settings)
    const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
    const layer = handle.addLayer()
    try {
        if (!handle.beginStroke(layer, opts)) {
            throw new Error("beginStroke failed")
        }
        const coord = coordinatorOn(engine, (d) => {
            handle.dab(d.x, d.y, d.size, d.dabOpacity, d.rotation)
        })
        // Production live path enables the width catch-up (usePainting does
        // this on stroke start); without it every dab stamps full and the
        // harness measures nothing. Must precede beginStroke (catchupActive
        // is derived there).
        coord.setCatchupEnabled(true)
        coord.beginStroke(START_X, CENTER_Y, pressure, settings, "live-gap-sim", 0)
        let penX = START_X
        let lastTickMs = 0
        for (let t = SAMPLE_DT_S; t <= SIM_END_S + 1e-9; t += SAMPLE_DT_S) {
            penX = START_X + SPEED_PX_S * t
            coord.strokeTo(penX, CENTER_Y, pressure, t)
            const tMs = t * 1000
            if (tMs - lastTickMs >= TICK_MS) {
                coord.tickCatchup(tMs)
                lastTickMs = tMs
            }
        }
        const tex = magerie.gpu!.readbackTexture(handle.compositeTextureId())
        if (!tex) throw new Error("composite readback failed")
        const colMax = (x: number): number => {
            let m = 0
            for (let y = CENTER_Y - 20; y <= CENTER_Y + 20; y++) {
                m = Math.max(m, tex.data[(y * tex.width + x) * 4 + 3])
            }
            return m
        }
        // Converged body alpha: median over a well-converged window far
        // behind the pen (past the start taper, older than any catch-up).
        const bodySamples: number[] = []
        for (let x = Math.round(penX - 400); x <= Math.round(penX - 200); x += 4) {
            bodySamples.push(colMax(x))
        }
        bodySamples.sort((a, b) => a - b)
        const body = bodySamples[Math.floor(bodySamples.length / 2)]
        const threshold = Math.max(4, body * 0.1)
        let frontX = 0
        for (let x = 0; x < tex.width; x++) {
            if (colMax(x) >= threshold && x > frontX) frontX = x
        }
        return penX - frontX
    } finally {
        handle.cancelStroke()
        handle.release()
    }
}

function worstGap(engine: StrokeEngineName, settings: BrushSettings): number {
    return Math.max(...PRESSURES.map(pr => measureOnsetGapPx(engine, settings, pr)))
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

function gapPx(engine: StrokeEngineName, def: BrushDefinition): number {
    return worstGap(engine, brushDefinitionToSettings(def, BRUSH_RADIUS, { r: 0, g: 0, b: 0 }, 1))
}

for (const engine of STROKE_ENGINES) describeIf(nativeReady, `Live front lag (#310) [${engine}]`, () => {
    test("shipped Charcoal and Pencil fronts track the pen like Ink's; #310's taper still measures as lag", () => {
        withShippedBrushes(definition => {
            const gap = (def: BrushDefinition) => gapPx(engine, def)
            const refGap = gap(definition(REFERENCE))
            const pinned = PINNED.map(slug => ({ slug, gap: gap(definition(slug)) }))
            const brokenGap = gap({ ...definition("charcoal"), ...PRE_310_TAPER })
            const detail = [`${REFERENCE} ${refGap.toFixed(0)}px`, ...pinned.map(p => `${p.slug} ${p.gap.toFixed(0)}px`),
                `charcoal + #310's taper ${brokenGap.toFixed(0)}px`].join(", ")

            for (const p of pinned) {
                if (p.gap > refGap * PASS_RATIO) {
                    throw new Error(`${p.slug}'s live front trails the pen ${(p.gap / refGap).toFixed(2)}x ` +
                        `${REFERENCE}'s (bound ${PASS_RATIO}): reads as lag. ${detail}`)
                }
            }
            if (brokenGap < refGap * DISCRIMINATION_RATIO) {
                throw new Error(`Instrument blind: #310's taper measures ${(brokenGap / refGap).toFixed(2)}x ` +
                    `the reference (need >= ${DISCRIMINATION_RATIO}); engine changed, recalibrate. ${detail}`)
            }
        })
    })

    test("each taper slider keeps a live front toward its pointed end (#931)", () => {
        withShippedBrushes(definition => {
            const refGap = gapPx(engine, definition(REFERENCE))
            const rows = TAPER_SLIDERS.flatMap(s => TOWARD_POINTED.map(p => {
                const t = s.pointedEnd === 1 ? p : +(1 - p).toFixed(2)
                return {
                    label: `${s.slug} ${s.macro}=${t}`,
                    gap: gapPx(engine, { ...definition(s.slug), ...macroOf(s.slug, s.macro).apply(t) }),
                }
            }))
            const detail = [`${REFERENCE} ${refGap.toFixed(0)}px`, ...rows.map(r => `${r.label} ${r.gap.toFixed(0)}px`)].join(", ")
            for (const r of rows) {
                if (r.gap > refGap * PASS_RATIO) {
                    throw new Error(`${r.label}: live front trails the pen ${(r.gap / refGap).toFixed(2)}x ` +
                        `${REFERENCE}'s (bound ${PASS_RATIO}): reads as lag. ${detail}`)
                }
            }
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
