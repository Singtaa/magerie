// Brush Node Preview Canvas Tests
// Verifies the built-in paintable preview on brush nodes

import { describe, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import { brushNodeParamsToBrushSettings, brushDefinitionToSettings } from "../src/brush-library"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushNodeParams } from "../src/document"
import { createGraphNode, BRUSH_PREVIEW_HEIGHT, HEADER_HEIGHT } from "../src/node-graph"
import { brushNode } from "../src/nodes/io/brush"
import type { Dab, BrushDefinition } from "../src/brush"

// brushNodeParamsToBrushSettings converter

function makeDefaultBrushParams(): BrushNodeParams {
    // The full canonical definition, with the stroke-path values the tests
    // below assert. (Pre-0a this object listed a partial flat shape and the
    // converter hard-coded the rest; now the definition is the source of
    // truth, so build from the shared default + overrides.)
    return {
        ...createDefaultBrushDefinition(),
        spacing: 0.3,
        spacingJitter: 0.1,
        jitterLateral: 0.2,
        jitterLinear: 0.15,
        fallOff: 0.5,
    }
}

forEachStrokeEngine("brushNodeParamsToBrushSettings converter", (engine) => {
    test("maps spacing and stroke params correctly", () => {
        const params = makeDefaultBrushParams()
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.spacing).toBe(0.3)
        expect(settings.spacingJitter).toBe(0.1)
        expect(settings.jitterLateral).toBe(0.2)
        expect(settings.jitterLinear).toBe(0.15)
        expect(settings.fallOff).toBe(0.5)
        expect(settings.blendMode).toBe("normal")
    })

    test("forces color to black", () => {
        const params = makeDefaultBrushParams()
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.color.r).toBe(0)
        expect(settings.color.g).toBe(0)
        expect(settings.color.b).toBe(0)
    })

    test("maps size range to dynamics", () => {
        const params = makeDefaultBrushParams()
        params.sizeMin = 0.3
        params.sizeMax = 0.8
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.dynamics).toBeDefined()
        expect(settings.dynamics!.size!.min).toBe(0.3)
        expect(settings.dynamics!.size!.max).toBe(0.8)
        expect(settings.dynamics!.size!.curve).toBe(1)
    })

    test("maps opacity range to dynamics", () => {
        const params = makeDefaultBrushParams()
        params.opacityMin = 0.1
        params.opacityMax = 0.9
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.dynamics!.opacity!.min).toBe(0.1)
        expect(settings.dynamics!.opacity!.max).toBe(0.9)
    })

    test("flow scales per-dab dynamics (min === max so it's a flat multiplier)", () => {
        const params = makeDefaultBrushParams()
        params.flow = 0.5
        const settings = brushNodeParamsToBrushSettings(params)

        // The engine reads dynamics.flow at every pressure → multiplier in
        // [min, max]. min === max means "always 0.5", giving a static
        // per-dab alpha multiplier independent of pen pressure.
        expect(settings.dynamics!.flow!.min).toBe(0.5)
        expect(settings.dynamics!.flow!.max).toBe(0.5)
        expect(settings.dynamics!.flow!.curve).toBe(1)
    })

    test("default flow=1 is a no-op (no regression)", () => {
        const params = makeDefaultBrushParams()
        const settings = brushNodeParamsToBrushSettings(params)

        // Default flow=1 means dynamics.flow evaluates to 1 at any pressure
        // — engine multiplies dabOpacity by 1.0, no behavior change.
        expect(settings.dynamics!.flow!.min).toBe(1)
        expect(settings.dynamics!.flow!.max).toBe(1)
    })

    test("end-to-end: flow=0.5 on a Brush node halves per-dab opacity through the engine", () => {
        // Pipes BrushNodeParams → brushNodeParamsToBrushSettings →
        // StrokeCoordinator to prove the converter feeds the engine the right
        // *value*, not just the right *shape*. Without this, the converter's
        // unit test (shape check above) and the engine's dynamics test
        // (in builtin-brushes.test.tsx) could both pass even if the bridge
        // between them broke (e.g. wrong field name, wrong scale).
        const params = makeDefaultBrushParams()
        params.flow = 0.5
        // Isolate the flow bridge: the helper's fallOff (0.5) fades opacity
        // with TRAVEL, which would mix into the assertion. (Historical note:
        // this test passed with fallOff on only because its same-millisecond
        // wall-clock stroke was swallowed by the position filter's dt
        // collapse — every dab sat at ~zero travel. The #248 filter dt floor
        // made the stroke actually move.)
        params.fallOff = 0
        const settings = brushNodeParamsToBrushSettings(params)

        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (dab) => dabs.push({ ...dab }))
        // Explicit timestamps: deterministic dab count/positions across
        // machines (the no-time path reads the wall clock).
        coord.beginStroke(0, 0, 1.0, settings, "flow-bridge", 0)
        coord.strokeTo(100, 0, 1.0, 0.016)
        coord.endStroke()

        expect(dabs.length).toBeGreaterThan(0)
        // At full pressure: dynamics.opacity = opacityMax (1.0); dynamics.flow
        // = 0.5 (min === max). StrokeCoordinator emits dabOpacity * flow
        // (StrokeCoordinator.ts:262) = 1.0 * 0.5 = 0.5.
        for (const d of dabs) {
            expect(d.dabOpacity).toBeCloseTo(0.5, 3)
        }
    })

    test("rotation defaults to random", () => {
        const params = makeDefaultBrushParams()
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.rotationMode).toBe("random")
    })

    test("no shape texture by default", () => {
        const params = makeDefaultBrushParams()
        const settings = brushNodeParamsToBrushSettings(params)

        expect(settings.shapeTexturePath).toBeUndefined()
        expect(settings.shapeTextureId).toBeUndefined()
    })
})

// Start taper (Phase 1)

// Velocity signal (V1, #248) — per-dab speed exposed on Dab.velocity.
// Uses explicit `time` args so dt is deterministic (no wall-clock).

forEachStrokeEngine("velocity signal", (engine) => {
    function settings() {
        // smoothing 0: isolate the velocity computation from the 1-Euro
        // position filter (the default brush now ships a small floor).
        return brushDefinitionToSettings({ ...createDefaultBrushDefinition(), smoothing: 0 }, 10, { r: 0, g: 0, b: 0 }, 1)
    }

    test("fast motion yields higher dab.velocity than slow motion", () => {
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (d) => dabs.push({ ...d }))
        // Same distance per step (100px), but fast = 10ms/step, slow = 200ms/step.
        coord.beginStroke(0, 0, 1.0, settings(), "vel", 0)
        coord.strokeTo(100, 0, 1.0, 0.010)
        coord.strokeTo(200, 0, 1.0, 0.020)
        const fast = dabs[dabs.length - 1].velocity ?? 0
        const fastCount = dabs.length
        coord.endStroke()

        const slowDabs: Dab[] = []
        const coord2 = coordinatorOn(engine, (d) => slowDabs.push({ ...d }))
        coord2.beginStroke(0, 0, 1.0, settings(), "vel", 0)
        coord2.strokeTo(100, 0, 1.0, 0.200)
        coord2.strokeTo(200, 0, 1.0, 0.400)
        const slow = slowDabs[slowDabs.length - 1].velocity ?? 0
        coord2.endStroke()

        expect(fastCount).toBeGreaterThan(0)
        expect(fast).toBeGreaterThan(0)
        expect(slow).toBeGreaterThan(0)
        // 20x faster motion -> markedly higher measured speed.
        expect(fast).toBeGreaterThan(slow * 5)
    })

    test("first dab (touch-down) has zero velocity", () => {
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (d) => dabs.push({ ...d }))
        coord.beginStroke(0, 0, 1.0, settings(), "vel", 0)
        expect(dabs[0].velocity).toBe(0)
        coord.endStroke()
    })
})

// Velocity → size/opacity (#248) — OFF by default. Direct comparison vs
// Procreate showed it does not thin the line by speed (a fast flick stays full
// width; width is pressure-driven), so the always-on velocity taper was
// disabled (dynamics.ts VELOCITY_*_AMOUNT = 0). The velocity SIGNAL is still
// computed (see the "velocity signal" describe) and still drives the end-taper
// gate; only the size/opacity mapping is off. These tests pin "speed does not
// modulate the stroke".

forEachStrokeEngine("velocity → size/opacity (off by default)", (engine) => {
    // sizeMin = sizeMax and opacity flat so PRESSURE doesn't move size/opacity;
    // this isolates the velocity contribution. Base radius 10 (diameter 20).
    function settings() {
        return brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1, smoothing: 0 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
    }
    // Constant-distance (100px/step) stroke at a chosen ms-per-step cadence;
    // lower ms = faster. At diameter 20: 1600ms is ~3 diam/sec (crawl), 200ms
    // is ~25 diam/sec (normal drawing), 8ms is ~600 diam/sec (a fast flick).
    function run(msPerStep: number): Dab[] {
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (d) => dabs.push({ ...d }))
        let t = 0
        coord.beginStroke(0, 0, 1.0, settings(), "vt", 0)
        for (let i = 1; i <= 4; i++) {
            t += msPerStep / 1000
            coord.strokeTo(i * 100, 0, 1.0, t)
        }
        coord.endStroke()
        return dabs
    }
    const lastSize = (d: Dab[]) => d[d.length - 1].size

    test("speed does NOT modulate width (Procreate fast=uniform, #248)", () => {
        // With the velocity→size row off, a fast flick stays the same width as a
        // near-crawl; width is pressure-driven only. (No pressure dynamics here
        // and no taper, so every speed lands at the base radius 10.)
        expect(lastSize(run(1600))).toBeCloseTo(10, 4)
        expect(lastSize(run(200))).toBeCloseTo(10, 4)
        expect(lastSize(run(8))).toBeCloseTo(10, 4)
    })

    test("a stroke always starts full (first dab, velocity 0)", () => {
        // Even a fast stroke: the touch-down dab has no prior sample, so
        // velocity is 0 and the start is unmodulated.
        expect(run(8)[0].size).toBeCloseTo(10, 5)
    })

    test("speed does NOT fade opacity (fast=uniform, #248)", () => {
        const fast = run(8)
        const slow = run(400)
        expect(fast[fast.length - 1].dabOpacity).toBeCloseTo(slow[slow.length - 1].dabOpacity, 4)
    })

    test("jittery sample timing does not oscillate stroke width (#248 regression)", () => {
        // Constant spatial step (uniform hand speed) but JITTERY timestamps:
        // the live-path condition (no time arg -> noisy wall-clock dt, plus
        // coalesced/bursty pointer events). Before the fix this produced
        // "normal -> suddenly skinny -> normal" because a sub-frame dt spiked
        // distance/dt and the square amplified it. The conditioned velocity
        // (dt floor + dt-aware low-pass) must absorb the timing noise. Uses the
        // default brush (smoothing 0) so position is raw too - the worst case.
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1, smoothing: 0 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (d) => dabs.push({ ...d }))
        // 15px steps (speeds stay in the responsive band), dt alternating
        // ~4ms / ~20ms - the bursty cadence that spikes distance/dt.
        const dts = [0.004, 0.02, 0.004, 0.02, 0.004, 0.02, 0.004, 0.02]
        let t = 0
        coord.beginStroke(0, 0, 1.0, settings, "jit", 0)
        for (let i = 0; i < dts.length; i++) {
            t += dts[i]
            coord.strokeTo((i + 1) * 15, 0, 1.0, t)
        }
        coord.endStroke()
        expect(dabs.length).toBeGreaterThan(4)
        // No "suddenly skinny" dab: every adjacent pair stays within a tight
        // band (uniform hand speed -> near-uniform width despite dt jitter).
        // Pre-fix this ratio exceeded ~1.8; conditioned it stays near 1.0.
        const sizes = dabs.map(d => d.size)
        let maxRatio = 1
        for (let i = 1; i < sizes.length; i++) {
            const r = Math.max(sizes[i], sizes[i - 1]) / Math.min(sizes[i], sizes[i - 1])
            if (r > maxRatio) maxRatio = r
        }
        expect(maxRatio).toBeLessThan(1.3)
    })
})

forEachStrokeEngine("start taper", (engine) => {
    // Slow cadence (250ms/step) keeps the always-on velocity taper negligible
    // so these isolate the GEOMETRIC start taper. The first dab (velocity 0,
    // dist 0) is the cleanest probe: its size is exactly base * tipFloor,
    // independent of speed.
    function runStroke(taper: Partial<BrushDefinition>): Dab[] {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), ...taper },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (d) => dabs.push({ ...d }))
        let t = 0
        coord.beginStroke(0, 0, 1.0, settings, "st", 0)
        for (const x of [75, 150, 225, 300]) { t += 0.25; coord.strokeTo(x, 0, 1.0, t) }
        coord.endStroke()
        return dabs
    }

    test("ramps size + opacity up from the tip over the leading stretch", () => {
        const dabs = runStroke({ taperStartLength: 0.5, taperSize: 1, taperOpacity: 1 })
        expect(dabs.length).toBeGreaterThan(3)
        const first = dabs[0]
        const last = dabs[dabs.length - 1]
        // The first dab is at the tip; past the taper length the stroke is full.
        expect(first.size).toBeLessThan(last.size)
        expect(first.dabOpacity).toBeLessThan(last.dabOpacity)
        expect(first.size).toBeLessThan(last.size * 0.2)
    })

    test("taperTip sets the floor (blunt tip, not a point)", () => {
        // Tip floor 0.5 + full Size: the first dab (base 10) is ~half, not zero.
        const first = runStroke({ taperStartLength: 0.5, taperSize: 1, taperTip: 0.5 })[0]
        expect(first.size).toBeGreaterThan(10 * 0.4)
        expect(first.size).toBeLessThan(10 * 0.6)
    })

    test("taperStartLength 0 leaves the first dab full (no leading taper)", () => {
        expect(runStroke({ taperStartLength: 0 })[0].size).toBeCloseTo(10, 5)
    })

    test("taperSize scales the width falloff independently of length", () => {
        // First dab sits at the tip (ramp 0), so size = base * (1 - taperSize).
        expect(runStroke({ taperStartLength: 0.5, taperSize: 1 })[0].size).toBeCloseTo(0, 4)
        expect(runStroke({ taperStartLength: 0.5, taperSize: 0.5 })[0].size).toBeCloseTo(5, 4)
        // Zone present but Size 0 = no size falloff at all.
        expect(runStroke({ taperStartLength: 0.5, taperSize: 0 })[0].size).toBeCloseTo(10, 4)
    })

    test("taperPressure makes the ramp pointier (thinner inside the zone)", () => {
        // Partway into the zone a convex ramp stays nearer the tip, so the
        // dab is thinner with Pressure up.
        const linear = runStroke({ taperStartLength: 0.8, taperSize: 1, taperPressure: 0 })
        const pointy = runStroke({ taperStartLength: 0.8, taperSize: 1, taperPressure: 1 })
        expect(pointy[1].size).toBeLessThan(linear[1].size)
    })
})

// End taper — drawn live at full width, end taper applied at lift.
//
// While drawing, dabs fire live with the START-taper-only envelope (full
// width up to the cursor: no forcefield, never invisible). End-taper strokes
// ALSO buffer, so endStroke clears + re-stamps the whole stroke once with the
// final start+end envelope. A live tip-relative re-render was tried (#248) and
// reverted: measuring the end envelope against the live cursor each frame
// produced a shrinking "forcefield" halo.
forEachStrokeEngine("end taper (live full-width, velocity-gated at lift)", (engine) => {
    function runStroke(
        taper: Partial<BrushDefinition>,
        opts?: { suppressBeforeEnd?: boolean; snapshotBeforeEnd?: boolean },
    ): { dabs: Dab[]; cleared: boolean; beforeEnd: Dab[] } {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), ...taper },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        let out: Dab[] = []
        let cleared = false
        const coord = coordinatorOn(engine, 
            (d) => out.push({ ...d }),
            () => { cleared = true; out.length = 0 },
        )
        // Fast cadence (8ms/step) so the end-taper velocity GATE engages (a
        // slow lift gates it off). The velocity layer thins every dab, so the
        // geometric taper is isolated by comparing configs at the same cadence.
        let t = 0
        coord.beginStroke(0, 0, 1.0, settings, "et", 0)
        for (const x of [60, 120, 180, 240, 300]) { t += 0.008; coord.strokeTo(x, 0, 1.0, t) }
        // Snapshot what was fired BEFORE lift (should be nothing for end taper).
        const beforeEnd = opts?.snapshotBeforeEnd ? out.map(d => ({ ...d })) : []
        if (opts?.suppressBeforeEnd) coord.suppressEndTaper()
        coord.endStroke()
        return { dabs: out, cleared, beforeEnd }
    }

    test("narrows the tail toward the stroke tip", () => {
        const { dabs, cleared } = runStroke({ taperEndLength: 0.5, taperSize: 1, taperOpacity: 1 })
        expect(cleared).toBe(true)
        expect(dabs.length).toBeGreaterThan(3)
        // taperStartLength defaults to 0, so the head is full; the tail rides the
        // end envelope down toward the tip. Compare a mid-stroke dab to the
        // last dab.
        const mid = dabs[Math.floor(dabs.length / 2)]
        const last = dabs[dabs.length - 1]
        expect(last.size).toBeLessThan(mid.size)
        expect(last.dabOpacity).toBeLessThan(mid.dabOpacity)
        expect(last.size).toBeLessThan(mid.size * 0.5)
    })

    test("taperTip raises the tail floor (fuller than a pointed tail)", () => {
        // Same cadence both sides (velocity cancels): a higher Tip keeps the
        // final dab fuller than a pointed (Tip 0) tail.
        const lastSize = (r: { dabs: Dab[] }) => r.dabs[r.dabs.length - 1].size
        const pointed = runStroke({ taperEndLength: 0.5, taperSize: 1, taperTip: 0 })
        const blunt = runStroke({ taperEndLength: 0.5, taperSize: 1, taperTip: 0.5 })
        expect(lastSize(blunt)).toBeGreaterThan(lastSize(pointed))
    })

    test("fires live while drawing (full width), then re-stamps tapered at lift", () => {
        // The live pass emits dabs as the stroke is drawn (so it's visible and
        // forcefield-free); the pre-lift snapshot is therefore NON-empty and
        // its trailing dabs are full-width (start-taper-only envelope). At lift
        // onBeforeRestamp clears and the buffer is re-stamped with the end
        // envelope, so the final tail is narrower than the live tail was.
        const { dabs, beforeEnd, cleared } = runStroke({ taperEndLength: 0.5, taperSize: 1 }, { snapshotBeforeEnd: true })
        expect(beforeEnd.length).toBeGreaterThan(3)   // drawn live, not invisible
        expect(cleared).toBe(true)                    // re-stamp ran at lift
        expect(dabs.length).toBeGreaterThan(3)
        // Live tail was full width; final (re-stamped) tail is tapered smaller.
        const liveTail = beforeEnd[beforeEnd.length - 1]
        const finalTail = dabs[dabs.length - 1]
        expect(finalTail.size).toBeLessThan(liveTail.size)
    })

    test("taperEndLength 0 uses the incremental path (no buffer re-stamp)", () => {
        // needsBufferRender is false, so onBeforeRestamp is never called.
        expect(runStroke({ taperEndLength: 0 }).cleared).toBe(false)
    })

    test("end taper is velocity-gated: a paused lift stays blunt, a fast lift points", () => {
        // Same brush + body; only the final step's speed differs. A paused lift
        // gates the end taper off (blunt); a fast lift engages it (pointy). This
        // is the fix for "the end snapped pointy even when I paused at the tip".
        function liftEndSize(lastStepSec: number): number {
            const settings = brushDefinitionToSettings(
                { ...createDefaultBrushDefinition(), taperEndLength: 0.5, taperSize: 1, taperTip: 0 },
                10, { r: 0, g: 0, b: 0 }, 1,
            )
            const out: Dab[] = []
            const coord = coordinatorOn(engine, (d) => out.push({ ...d }), () => { out.length = 0 })
            let t = 0
            coord.beginStroke(0, 0, 1.0, settings, "gate", 0)
            for (const x of [60, 120, 180, 240]) { t += 0.05; coord.strokeTo(x, 0, 1.0, t) }
            t += lastStepSec; coord.strokeTo(300, 0, 1.0, t)
            coord.endStroke()
            return out[out.length - 1].size
        }
        const fast = liftEndSize(0.008)   // fast lift -> gate ~1 -> pointy
        const paused = liftEndSize(1.0)   // paused lift -> gate ~0 -> blunt
        expect(paused).toBeGreaterThan(fast * 2)
    })

    test("suppressEndTaper stops the lift re-stamp (QuickShape snap)", () => {
        // After suppression, renderResolved early-returns before the reset
        // hook, so no clear fires at lift.
        let cleared = false
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), taperEndLength: 0.5 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const coord = coordinatorOn(engine, (_d) => {}, () => { cleared = true })
        coord.beginStroke(0, 0, 1.0, settings)
        coord.strokeTo(100, 0, 1.0)
        coord.strokeTo(200, 0, 1.0)
        coord.suppressEndTaper()
        cleared = false  // ignore clears from before the snap
        coord.endStroke()
        expect(cleared).toBe(false)
    })

    test("points the tail even at high pressure + fast motion (the headline goal)", () => {
        // The Pressure Taper multiplies the END toward the tip floor regardless
        // of pressure/velocity, so a hard, fast stroke still gets a pointy end
        // (the case velocity+pressure alone could not produce).
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), taperEndLength: 0.5, taperSize: 1, taperTip: 0 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const out: Dab[] = []
        const coord = coordinatorOn(engine, (d) => out.push({ ...d }), () => { out.length = 0 })
        let t = 0
        coord.beginStroke(0, 0, 1.0, settings, "hf", 0)  // full pressure throughout
        for (const x of [60, 120, 180, 240, 300]) { t += 0.008; coord.strokeTo(x, 0, 1.0, t) }  // fast (8ms/step)
        coord.endStroke()
        const mid = out[Math.floor(out.length / 2)]
        const last = out[out.length - 1]
        expect(last.size).toBeLessThan(mid.size * 0.5)
    })
})
