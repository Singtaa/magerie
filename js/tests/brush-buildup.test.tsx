// Intra-stroke buildup (#552 scrub-to-solid) — the Procreate-6B behavior:
// repeatedly drawing over the same spot WITHOUT lifting fills a grainy
// stroke's holes toward solid, while the classic Glaze envelope invariants
// hold (soft edges never harden, nothing exceeds the dab envelope, and
// buildup 0 stays byte-identical to the flat max-alpha era).
//
// Three layers of pins:
//   1. StrokeCoordinator: every dab gets EXACTLY ONE final fire — the width
//      catch-up's growth re-stamps are marked non-final so the kernel's
//      per-dab deposit can't compound across re-stamps of the same dab.
//   2. Converters: BrushDefinition.buildup → BrushSettings → CanvasStrokeOpts.
//   3. Native kernel e2e (real canvas + GPU): accumulation, ceiling cap,
//      soft-edge preservation, grain floor, and the buildup-0 flatness pin.

import { describe, describeIf, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import { createDefaultBrushDefinition, applyTiltToStrokeSettings } from "../src/brush"
import type { BrushSettings, Dab, DabCallback } from "../src/brush/types"
import { brushDefinitionToSettings } from "../src/brush-library"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import { BRUSH_CATEGORIES } from "../src/brush-simple"

const TAPER_SETTINGS: BrushSettings = {
    size: 20,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.1,
    blendMode: "normal",
    smoothing: 0,
    taperStartLength: 0.25,
    taperEndLength: 0.4,
    taperSize: 0.9,
    taperOpacity: 0,
    taperPressure: 0,
    taperTip: 0,
}

function collector(): { dabs: Dab[]; callback: DabCallback } {
    const dabs: Dab[] = []
    return { dabs, callback: (d: Dab) => { dabs.push({ ...d }) } }
}

/** Group fires by dab position (unique per dab on a jitter-free moving
 *  stroke) and count total vs final fires at each. */
function firesByPos(dabs: Dab[]): Map<string, { total: number; final: number }> {
    const m = new Map<string, { total: number; final: number }>()
    for (const d of dabs) {
        const k = `${d.x.toFixed(3)},${d.y.toFixed(3)}`
        const e = m.get(k) ?? { total: 0, final: 0 }
        e.total++
        if (d.final !== false) e.final++
        m.set(k, e)
    }
    return m
}

forEachStrokeEngine("brush buildup: exactly one final fire per dab (#552)", (engine) => {
    function runCatchupStroke(settle: boolean): Dab[] {
        const c = collector()
        const coord = coordinatorOn(engine, c.callback)
        coord.setCatchupEnabled(true)
        coord.setSettleEnabled(settle)
        coord.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "buildup-pin")
        for (let i = 1; i <= 10; i++) coord.strokeTo(i * 30, 0, 1.0)
        coord.endStroke()
        if (settle) coord.settleTick(Date.now() + 100000)
        return c.dabs
    }

    test("catch-up + instant freeze: every dab position fires final exactly once", () => {
        const fires = firesByPos(runCatchupStroke(false))
        expect(fires.size).toBeGreaterThan(10)
        let multiFired = 0
        for (const [k, e] of fires) {
            if (e.final !== 1) throw new Error(`dab at ${k}: ${e.final} final fires (of ${e.total}) — buildup would deposit ${e.final}x`)
            if (e.total > 1) multiFired++
        }
        // Liveness: the catch-up actually re-stamped dabs (growth fires exist),
        // otherwise "exactly one final" is vacuously the single birth fire.
        expect(multiFired).toBeGreaterThan(0)
    })

    test("catch-up + settle: every dab position fires final exactly once", () => {
        const fires = firesByPos(runCatchupStroke(true))
        expect(fires.size).toBeGreaterThan(10)
        let multiFired = 0
        for (const [k, e] of fires) {
            if (e.final !== 1) throw new Error(`dab at ${k}: ${e.final} final fires (of ${e.total})`)
            if (e.total > 1) multiFired++
        }
        expect(multiFired).toBeGreaterThan(0)
    })

    test("no catch-up: every fire is final", () => {
        const c = collector()
        const coord = coordinatorOn(engine, c.callback)
        coord.setCatchupEnabled(false)
        coord.beginStroke(0, 0, 1.0, { ...TAPER_SETTINGS, taperStartLength: 0, taperEndLength: 0 }, "buildup-pin-flat")
        for (let i = 1; i <= 5; i++) coord.strokeTo(i * 30, 0, 1.0)
        coord.endStroke()
        expect(c.dabs.length).toBeGreaterThan(5)
        for (const d of c.dabs) {
            if (d.final === false) throw new Error("non-final fire on a catch-up-free stroke")
        }
    })
})

describe("brush buildup — converter plumbing (#552)", () => {
    test("definition.buildup → settings.buildup → opts.buildup", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), buildup: 0.4 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        expect(settings.buildup).toBe(0.4)
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        expect(opts.buildup).toBe(0.4)
    })

    test("absent buildup defaults to 0 (classic flat Glaze)", () => {
        const opts = brushSettingsToCanvasStrokeOpts({
            size: 12, color: { r: 0, g: 0, b: 0 }, opacity: 1,
            spacing: 0.1, blendMode: "normal",
        })
        expect(opts.buildup).toBe(0)
    })

    test("the Pencil recipe scrubs to solid (buildup > 0)", () => {
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        expect((pencil.recipe.buildup ?? 0)).toBeGreaterThan(0)
    })
})

// Hard-press ceiling (#552 follow-up, user ask 2026-08-18): the buildup
// deposit is capped at the dab envelope, so "hard-press scrubbing reaches
// fully opaque" is only true if the pencil's pressure curve actually tops
// out at 1.0. These pins drive the REAL chain (recipe + macro defaults ->
// brushDefinitionToSettings -> StrokeCoordinator) and read the emitted dabs.
forEachStrokeEngine("pencil hard-press ceiling (#552)", (engine) => {
    function pencilDef(macroOverrides?: Record<string, number>): Record<string, unknown> {
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        const def: Record<string, unknown> = { ...pencil.recipe }
        for (const m of pencil.macros) {
            Object.assign(def, m.apply(macroOverrides?.[m.key] ?? m.defaultValue))
        }
        return def
    }

    function maxDabOpacityAt(pressure: number, macroOverrides?: Record<string, number>): number {
        const def = pencilDef(macroOverrides)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const settings = brushDefinitionToSettings(def as any, 20, { r: 0, g: 0, b: 0 }, 1)
        const c = collector()
        const coord = coordinatorOn(engine, c.callback)
        coord.setCatchupEnabled(false)
        coord.beginStroke(0, 0, pressure, settings, "ceiling-pin")
        for (let i = 1; i <= 10; i++) coord.strokeTo(i * 40, 0, pressure)
        coord.endStroke()
        expect(c.dabs.length).toBeGreaterThan(10)
        return Math.max(...c.dabs.map(d => d.dabOpacity))
    }

    test("full pressure resolves a fully opaque dab (scrub can reach solid ink)", () => {
        expect(maxDabOpacityAt(1.0)).toBeGreaterThan(0.99)
    })

    test("mid-pressure tone stays on the previously tuned line (~0.43)", () => {
        const mid = maxDabOpacityAt(0.5)
        expect(mid).toBeGreaterThan(0.38)
        expect(mid).toBeLessThan(0.48)
    })

    test("full-Hard lead keeps a capped ceiling (a 6H can't make black)", () => {
        const hard = maxDabOpacityAt(1.0, { hardness: 1 })
        expect(hard).toBeLessThan(0.6)
        expect(hard).toBeGreaterThan(0.45)
    })
})

// A mouse cannot press lightly (#861 follow-up): it reports a flat 1.0, and in
// height-grain mode the dab opacity IS the grain cut, so every mouse dab was
// the hard-press crush, solid with no tooth. A mouse stroke on a height-grain
// brush resolves its opacity and flow at MOUSE_GRAIN_PRESSURE; size keeps the
// mouse's full pressure, and a pen or a multiply-grain brush is unchanged.
forEachStrokeEngine("a mouse draws the grain, not the crush (#861)", (engine) => {
    function categoryDef(id: string): Record<string, unknown> {
        const cat = BRUSH_CATEGORIES.find(c => c.id === id)!
        const def: Record<string, unknown> = { ...cat.recipe }
        for (const m of cat.macros) Object.assign(def, m.apply(m.defaultValue))
        return def
    }

    function strokeMax(id: string, pressure: number, deviceClass: "pen" | "mouse"): { opacity: number; size: number } {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const settings = brushDefinitionToSettings(categoryDef(id) as any, 20, { r: 0, g: 0, b: 0 }, 1)
        const c = collector()
        const coord = coordinatorOn(engine, c.callback)
        coord.setCatchupEnabled(false)
        coord.beginStroke(0, 0, pressure, settings, "mouse-grain-pin", undefined, 0, 0, deviceClass)
        for (let i = 1; i <= 10; i++) coord.strokeTo(i * 40, 0, pressure)
        coord.endStroke()
        expect(c.dabs.length).toBeGreaterThan(10)
        return {
            opacity: Math.max(...c.dabs.map(d => d.dabOpacity)),
            size: Math.max(...c.dabs.map(d => d.size)),
        }
    }

    test("Pencil: a mouse cuts at mid pressure but draws at full size", () => {
        expect(BRUSH_CATEGORIES.find(c => c.id === "pencil")!.recipe.grainApply).toBe("height")
        const mouse = strokeMax("pencil", 1.0, "mouse")
        const penHard = strokeMax("pencil", 1.0, "pen")
        const penMid = strokeMax("pencil", 0.5, "pen")
        // Liveness: the pen still crushes to solid at full pressure.
        expect(penHard.opacity).toBeGreaterThan(0.99)
        expect(mouse.opacity).toBe(penMid.opacity)
        expect(mouse.size).toBe(penHard.size)
    })

    test("Charcoal (height grain) gets the same mid cut from a mouse", () => {
        expect(BRUSH_CATEGORIES.find(c => c.id === "charcoal")!.recipe.grainApply).toBe("height")
        const mouse = strokeMax("charcoal", 1.0, "mouse")
        expect(mouse.opacity).toBe(strokeMax("charcoal", 0.5, "pen").opacity)
        expect(mouse.opacity).toBeLessThan(strokeMax("charcoal", 1.0, "pen").opacity)
    })

    test("a multiply-grain brush keeps the mouse's full pressure", () => {
        expect(BRUSH_CATEGORIES.find(c => c.id === "paint")!.recipe.grainApply).toBe("multiply")
        // Liveness: Paint's opacity does follow pressure, so the equality
        // below would fail if a mouse were cut to mid pressure here too.
        expect(strokeMax("paint", 0.5, "pen").opacity).toBeLessThan(strokeMax("paint", 1.0, "pen").opacity)
        expect(strokeMax("paint", 1.0, "mouse").opacity).toBe(strokeMax("paint", 1.0, "pen").opacity)
    })
})

// Tilt = side-of-the-lead charcoal shading (#552, user ask 2026-08-19):
// past the ergonomic deadzone a tilted pen draws THICKER (tiltSize),
// LIGHTER (tiltOpacity — in height mode a shallower grain cut = sparser,
// rougher marks), with a deeper tooth (tiltGradation -> grainDepth).
forEachStrokeEngine("pencil tilt = charcoal shading (#552)", (engine) => {
    function runTiltStroke(tiltX: number): { maxSize: number; maxOpacity: number } {
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        const def: Record<string, unknown> = { ...pencil.recipe }
        for (const m of pencil.macros) Object.assign(def, m.apply(m.defaultValue))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const settings = brushDefinitionToSettings(def as any, 20, { r: 0, g: 0, b: 0 }, 1)
        const c = collector()
        const coord = coordinatorOn(engine, c.callback)
        coord.setCatchupEnabled(false)
        coord.beginStroke(0, 0, 0.6, settings, "tilt-pin", undefined, tiltX, 0)
        for (let i = 1; i <= 8; i++) coord.strokeTo(i * 40, 0, 0.6, undefined, tiltX, 0)
        coord.endStroke()
        expect(c.dabs.length).toBeGreaterThan(8)
        return {
            maxSize: Math.max(...c.dabs.map(d => d.size)),
            maxOpacity: Math.max(...c.dabs.map(d => d.dabOpacity)),
        }
    }

    test("a deliberate tilt draws thicker and lighter; upright is unaffected", () => {
        const upright = runTiltStroke(0.3)        // normal grip — under the deadzone
        const tilted = runTiltStroke(0.95)        // laid-down charcoal tilt
        expect(tilted.maxSize).toBeGreaterThan(upright.maxSize * 1.8)
        // Lighter but not gone: in height mode opacity is the grain cut
        // depth, so the fade band is deliberately gentler than Procreate's
        // multiply-model 80% reference (see the recipe note).
        expect(tilted.maxOpacity).toBeLessThan(upright.maxOpacity * 0.75)
        expect(tilted.maxOpacity).toBeGreaterThan(upright.maxOpacity * 0.5)
    })

    test("tilt deepens the tooth (tiltGradation -> grainDepth)", () => {
        const pencil = BRUSH_CATEGORIES.find(c => c.id === "pencil")!
        const def: Record<string, unknown> = { ...pencil.recipe }
        for (const m of pencil.macros) Object.assign(def, m.apply(m.defaultValue))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const settings = brushDefinitionToSettings(def as any, 20, { r: 0, g: 0, b: 0 }, 1)
        const tilted = applyTiltToStrokeSettings(settings, 0.95, 0)
        expect(tilted.grainDepth ?? 0).toBeGreaterThan(0.99)
        const upright = applyTiltToStrokeSettings(settings, 0.3, 0)
        expect(upright.grainDepth).toBe(settings.grainDepth)
    })
})

// Native kernel e2e: real canvas + GPU. Uniform gray grains keep the pins
// UV-mapping-agnostic (every texel modulates identically), following the
// brush-grain-plumbing template.
describeIf(
    typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu,
    "brush buildup — native kernel (#552)",
    () => {
        /** Paint `scrubs` full-final dabs at the same spot (the scrub-in-place
         *  scenario: distinct dabs overlapping) and return the committed layer
         *  alpha at center (8,8) and at a rim point (12,8 — dist 4 of radius 6). */
        function scrubAlpha(opts2: {
            scrubs: number
            buildup: number
            grainTextureId?: string
            dabOpacity: number
            hardness?: number
        }): { center: number; rim: number } {
            const opts = brushSettingsToCanvasStrokeOpts({
                size: 12,
                color: { r: 0, g: 0, b: 0 },
                opacity: 1,
                spacing: 0.1,
                blendMode: "normal",
                buildup: opts2.buildup,
                grainTextureId: opts2.grainTextureId,
                grainMode: "texturized",
                grainDepth: 1.0,
                grainScale: 1.0,
                grade: 0,
            })
            if (opts2.hardness !== undefined) opts.hardness = opts2.hardness
            const handle = magerie.canvas!.create(16, 16)!
            const layer = handle.addLayer()
            const layerTex = handle.layerTextureId(layer)
            handle.beginStroke(layer, opts)
            for (let i = 0; i < opts2.scrubs; i++) {
                handle.dab(8, 8, 6, opts2.dabOpacity, 0)
            }
            handle.commitStroke()
            const tex = magerie.gpu!.readbackTexture(layerTex)!
            const center = tex.data[(8 * tex.width + 8) * 4 + 3]
            const rim = tex.data[(8 * tex.width + 12) * 4 + 3]
            handle.release()
            return { center, rim }
        }

        test("scrubbing fills grain holes toward solid; buildup 0 stays flat", () => {
            const gray = magerie.gpu!.createBlankTexture(8, 8, 0.4, 0.4, 0.4, 1)
            try {
                // Classic flat Glaze: N identical overlapping dabs = 1 dab, byte-exact.
                const flat1 = scrubAlpha({ scrubs: 1, buildup: 0, grainTextureId: gray, dabOpacity: 1 })
                const flat12 = scrubAlpha({ scrubs: 12, buildup: 0, grainTextureId: gray, dabOpacity: 1 })
                expect(flat12.center).toBe(flat1.center)
                // Liveness for the pin above: the grain really suppressed the dab
                // (a broken grain path would sit at 255 and pass "flat" for free).
                expect(flat1.center).toBeGreaterThan(40)
                expect(flat1.center).toBeLessThan(180)

                // Buildup: the same scrub climbs well above the single-dab mark.
                const built1 = scrubAlpha({ scrubs: 1, buildup: 0.5, grainTextureId: gray, dabOpacity: 1 })
                const built12 = scrubAlpha({ scrubs: 12, buildup: 0.5, grainTextureId: gray, dabOpacity: 1 })
                expect(built12.center).toBeGreaterThan(built1.center * 1.3)
            } finally {
                magerie.gpu!.releaseTexture(gray)
            }
        })

        test("accumulation is capped at the dab envelope (opacity ceiling)", () => {
            const gray = magerie.gpu!.createBlankTexture(8, 8, 0.4, 0.4, 0.4, 1)
            try {
                // Envelope reference: the SAME dab with no grain and no buildup —
                // its alpha IS ColorA*opacity*falloff, the buildup ceiling.
                const env = scrubAlpha({ scrubs: 1, buildup: 0, dabOpacity: 0.6 })
                // 40 buildup-1 scrubs through a 0.4 gray grain: converges to the
                // envelope, never past it (0.6 opacity → cap ≈ 153, not 255).
                const built = scrubAlpha({ scrubs: 40, buildup: 1, grainTextureId: gray, dabOpacity: 0.6 })
                expect(built.center).toBeLessThan(env.center + 2)
                expect(built.center).toBeGreaterThan(env.center - 8)
            } finally {
                magerie.gpu!.releaseTexture(gray)
            }
        })

        test("soft edges never harden: scrubbed rim converges to the soft envelope", () => {
            const gray = magerie.gpu!.createBlankTexture(8, 8, 0.4, 0.4, 0.4, 1)
            try {
                // Soft round brush (hardness 0.2): the rim pixel's envelope is a
                // mid falloff value, well under the interior.
                const env = scrubAlpha({ scrubs: 1, buildup: 0, dabOpacity: 0.6, hardness: 0.2 })
                const built = scrubAlpha({ scrubs: 40, buildup: 1, grainTextureId: gray, dabOpacity: 0.6, hardness: 0.2 })
                // Liveness: the rim really is soft (a hard-edge regression would
                // put the envelope near the interior value).
                expect(env.rim).toBeLessThan(env.center * 0.75)
                expect(env.rim).toBeGreaterThan(10)
                // Cap + convergence: the scrubbed rim matches its own soft
                // envelope — filled in, but not hardened toward the interior.
                expect(Math.abs(built.rim - env.rim)).toBeLessThan(4)
            } finally {
                magerie.gpu!.releaseTexture(gray)
            }
        })

        test("near-black grain valleys still fill (the 0.05 deposit floor)", () => {
            const black = magerie.gpu!.createBlankTexture(8, 8, 0, 0, 0, 1)
            try {
                // Full-depth black grain zeroes the stamp — flat Glaze leaves
                // nothing no matter how long you scrub.
                const flat = scrubAlpha({ scrubs: 40, buildup: 0, grainTextureId: black, dabOpacity: 1 })
                expect(flat.center).toBeLessThan(8)
                // With buildup the floored deposit (5% of envelope per pass)
                // still climbs the valley toward ink.
                const built = scrubAlpha({ scrubs: 40, buildup: 1, grainTextureId: black, dabOpacity: 1 })
                expect(built.center).toBeGreaterThan(100)
            } finally {
                magerie.gpu!.releaseTexture(black)
            }
        })
    },
)
