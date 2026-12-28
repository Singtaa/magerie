// PEN panel — Phase 0 engine tests (tilt + pressure response curve).
//
// Covers the StrokeCoordinator + dynamics + curve additions that let a brush
// respond to pen tilt (altitude→size, azimuth→rotation) and reshape its
// pressure response through a draggable curve. The load-bearing test is the
// LAST describe block: with no tilt params and no pressure curve, every dab is
// byte-identical to the pre-PEN path — the shipped-brush invariant.

import { describe, test, expect } from "./framework"
import { coordinatorOn, forEachStrokeEngine, STROKE_ENGINES } from "./test-helpers"
import {
    evalCurve,
    buildCurveLUT,
    sampleCurveLUT,
    TILT_SIZE_MULTIPLIER_AT_FULL,
    TILT_DEADZONE_ALTITUDE,
    TILT_SATURATION_ALTITUDE,
    tiltSignal,
    applyTiltGradation,
    tiltOvalRotation,
} from "../src/brush"
import type { BrushSettings, Dab, DabCallback, CurvePoint } from "../src/brush"

function createDabCollector(): { dabs: Dab[]; callback: DabCallback } {
    const dabs: Dab[] = []
    return { dabs, callback: (dab: Dab) => { dabs.push({ ...dab }) } }
}

const DEFAULT_SETTINGS: BrushSettings = {
    size: 20,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.25,
    blendMode: "normal",
}

// Curve evaluator (monotone cubic + LUT)

describe("brush response curve (monotone cubic)", () => {
    test("undefined / identity curves bake to null (raw passthrough)", () => {
        expect(buildCurveLUT(undefined)).toBe(null)
        expect(buildCurveLUT([{ x: 0, y: 0 }])).toBe(null) // < 2 points
        expect(buildCurveLUT([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(null) // diagonal
    })

    test("evalCurve passes exactly through its control points", () => {
        const pts: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.5, y: 0.25 }, { x: 1, y: 1 }]
        expect(Math.abs(evalCurve(pts, 0) - 0)).toBeLessThan(1e-6)
        expect(Math.abs(evalCurve(pts, 0.5) - 0.25)).toBeLessThan(1e-6)
        expect(Math.abs(evalCurve(pts, 1) - 1)).toBeLessThan(1e-6)
    })

    test("collinear points reproduce the identity line (no wiggle)", () => {
        const pts: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]
        for (const x of [0.1, 0.25, 0.4, 0.6, 0.75, 0.9]) {
            expect(Math.abs(evalCurve(pts, x) - x)).toBeLessThan(1e-6)
        }
    })

    test("a left-shifted curve responds faster to light pressure", () => {
        // Concave: rises quickly then flattens — light pressure already near full.
        const pts: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.25, y: 0.6 }, { x: 1, y: 1 }]
        expect(evalCurve(pts, 0.1)).toBeGreaterThan(0.1) // above the diagonal
        expect(Math.abs(evalCurve(pts, 0.25) - 0.6)).toBeLessThan(1e-6)
    })

    test("monotone, no overshoot beyond [0,1] even with a flattening top", () => {
        // Catmull-Rom would bow above 1 between the last two points; monotone
        // cubic must not.
        const pts: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 1 }]
        let prev = -1
        for (let i = 0; i <= 100; i++) {
            const y = evalCurve(pts, i / 100)
            expect(y).toBeGreaterThanOrEqual(-1e-9)
            expect(y).toBeLessThanOrEqual(1 + 1e-9)
            expect(y).toBeGreaterThanOrEqual(prev - 1e-9) // non-decreasing
            prev = y
        }
    })

    test("LUT sampling matches the analytic curve", () => {
        const pts: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0.5, y: 0.25 }, { x: 1, y: 1 }]
        const lut = buildCurveLUT(pts)
        expect(lut).not.toBe(null)
        for (const x of [0, 0.2, 0.5, 0.73, 1]) {
            expect(Math.abs(sampleCurveLUT(lut!, x) - evalCurve(pts, x))).toBeLessThan(0.01)
        }
    })
})

// Device class (#395 P1c enabler)

forEachStrokeEngine("stroke device class", (engine) => {
    test("beginStroke stores the device class; absent = pen (the no-policy class)", () => {
        const c = createDabCollector()
        const coord = coordinatorOn(engine, c.callback)
        coord.beginStroke(0, 0, 0.5, DEFAULT_SETTINGS)
        expect(coord.deviceClass).toBe("pen")
        coord.endStroke()
        coord.beginStroke(0, 0, 0.5, DEFAULT_SETTINGS, "s2", undefined, 0, 0, "mouse")
        expect(coord.deviceClass).toBe("mouse")
        coord.endStroke()
    })
})

// Synthetic mouse taper (R1c): flat-pressure mouse strokes get start/end taper
// when the brush has none authored. Pen strokes and previews are untouched.

forEachStrokeEngine("synthetic mouse taper", (engine) => {
    // Fast horizontal stroke with explicit times: 20 px per 10 ms = 2000 px/s,
    // well above the end-taper velocity gate reference for a size-20 brush.
    // End-taper strokes re-stamp everything in renderResolved after clearing
    // the layer (onBeforeRestamp); mirror that so only the RESOLVED pass is
    // measured, like pixels on canvas.
    function runStroke(settings: BrushSettings, deviceClass?: "pen" | "mouse"): number[] {
        const c = createDabCollector()
        const coord = coordinatorOn(engine, c.callback, () => { c.dabs.length = 0 })
        coord.beginStroke(0, 0, 0.5, settings, "syn-taper", 0, 0, 0, deviceClass)
        for (let i = 1; i <= 20; i++) coord.strokeTo(i * 20, 0, 0.5, i * 0.01)
        coord.endStroke()
        return c.dabs.map(d => d.size)
    }
    const NO_TAPER: BrushSettings = { ...DEFAULT_SETTINGS, smoothing: 0 }

    test("mouse + taperless brush: dab sizes ramp in at the start and out at the end", () => {
        const sizes = runStroke(NO_TAPER, "mouse")
        expect(sizes.length).toBeGreaterThan(8)
        const mid = sizes[Math.floor(sizes.length / 2)]
        expect(sizes[0]).toBeLessThan(mid * 0.9)
        expect(sizes[sizes.length - 1]).toBeLessThan(mid * 0.9)
    })

    test("default (pen) stroke with the same brush stays uniform", () => {
        const sizes = runStroke(NO_TAPER)
        expect(sizes.length).toBeGreaterThan(8)
        for (const s of sizes) expect(Math.abs(s - sizes[0])).toBeLessThan(1e-9)
    })

    test("authored taper wins: mouse and pen strokes are identical", () => {
        const authored: BrushSettings = { ...NO_TAPER, taperStartLength: 0.2, taperEndLength: 0.3, taperSize: 0.8 }
        const mouse = runStroke(authored, "mouse")
        const pen = runStroke(authored, "pen")
        expect(mouse.length).toBe(pen.length)
        for (let i = 0; i < mouse.length; i++) {
            expect(Math.abs(mouse[i] - pen[i])).toBeLessThan(1e-9)
        }
    })

    test("stateful and heal dab paths are exempt (uniform on mouse)", () => {
        for (const settings of [
            { ...NO_TAPER, pull: 0.5 },
            { ...NO_TAPER, blendMode: "smudge" as const },
            { ...NO_TAPER, blendMode: "heal" as const },
        ]) {
            const sizes = runStroke(settings, "mouse")
            for (const s of sizes) expect(Math.abs(s - sizes[0])).toBeLessThan(1e-9)
        }
    })
})

// Tilt → size (altitude, threshold-gated)

forEachStrokeEngine("tilt → size", (engine) => {
    test("a fully tilted pen widens the dab; upright leaves it at base", () => {
        // tiltSize 1, tiltAngle 0 → full range. tiltX=1 → altitude 1 → signal 1 →
        // size multiplier = TILT_SIZE_MULTIPLIER_AT_FULL. Upright → base (20).
        const tilted = createDabCollector()
        coordinatorOn(engine, tilted.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltSize: 1, tiltAngle: 0 }, "s", undefined, 1, 0)
        const upright = createDabCollector()
        coordinatorOn(engine, upright.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltSize: 1, tiltAngle: 0 }, "s", undefined, 0, 0)

        // Derive from the constant so recalibration doesn't break the test.
        expect(Math.abs(tilted.dabs[0].size - 20 * TILT_SIZE_MULTIPLIER_AT_FULL)).toBeLessThan(1e-6)
        expect(Math.abs(upright.dabs[0].size - 20)).toBeLessThan(1e-6)
    })

    test("the tiltAngle threshold gates off below the trigger, saturates above", () => {
        // tiltAngle 45 → threshold 0.5. altitude 0.25 < threshold → no effect.
        const below = createDabCollector()
        coordinatorOn(engine, below.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltSize: 1, tiltAngle: 45 }, "s", undefined, 0.25, 0)
        // altitude 0.9 is past the saturation altitude → full effect.
        const above = createDabCollector()
        coordinatorOn(engine, above.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltSize: 1, tiltAngle: 45 }, "s", undefined, 0.9, 0)

        expect(Math.abs(below.dabs[0].size - 20)).toBeLessThan(1e-6)
        expect(Math.abs(above.dabs[0].size - 20 * TILT_SIZE_MULTIPLIER_AT_FULL)).toBeLessThan(1e-6)
    })

    test("tiltSize 0 adds no row — size is exactly the base", () => {
        const c = createDabCollector()
        coordinatorOn(engine, c.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltSize: 0, tiltAngle: 0 }, "s", undefined, 1, 0)
        expect(c.dabs[0].size).toBe(20)
    })
})

// Tilt → opacity (fade)

forEachStrokeEngine("tilt → opacity", (engine) => {
    test("a fully tilted pen fades the dab; upright leaves it full", () => {
        // tiltOpacity 0.8, tiltAngle 0. tiltX=1 → signal 1 → opacity mult
        // (1 - 0.8) = 0.2. Upright → 1.0.
        const tilted = createDabCollector()
        coordinatorOn(engine, tilted.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltOpacity: 0.8, tiltAngle: 0 }, "s", undefined, 1, 0)
        const upright = createDabCollector()
        coordinatorOn(engine, upright.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltOpacity: 0.8, tiltAngle: 0 }, "s", undefined, 0, 0)

        expect(Math.abs(tilted.dabs[0].dabOpacity - 0.2)).toBeLessThan(1e-6)
        expect(Math.abs(upright.dabs[0].dabOpacity - 1.0)).toBeLessThan(1e-6)
    })

    // Height mode: opacity is the cut depth. Tilt spreads the press over the
    // side of the stick, so it lowers the press going into the opacity curve
    // (an even, lighter tone at mid pressure, texture kept at a hard press),
    // not the cut after it. Multiply mode keeps the fade.
    test("height mode: tilt lowers the press into the opacity curve", () => {
        const opacity = { min: 0.4, max: 1, curve: 2.2 }
        const height: BrushSettings = { ...DEFAULT_SETTINGS, dynamics: { opacity }, grainApply: "height", tiltOpacity: 0.4, tiltAngle: 0 }
        const dabAt = (s: BrushSettings, tiltX: number) => {
            const c = createDabCollector()
            coordinatorOn(engine, c.callback).beginStroke(0, 0, 0.5, s, "s", undefined, tiltX, 0)
            return c.dabs[0].dabOpacity
        }
        const curve = (p: number) => opacity.min + (opacity.max - opacity.min) * Math.pow(p, opacity.curve)
        expect(Math.abs(dabAt(height, 1) - curve(0.5 * 0.6))).toBeLessThan(1e-9)
        expect(Math.abs(dabAt(height, 0) - curve(0.5))).toBeLessThan(1e-9)
        const multiply = { ...height, grainApply: "multiply" as const }
        expect(Math.abs(dabAt(multiply, 1) - curve(0.5) * 0.6)).toBeLessThan(1e-9)
    })

    test("tiltOpacity 0 adds no row — opacity is exactly the base", () => {
        const c = createDabCollector()
        coordinatorOn(engine, c.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, tiltOpacity: 0, tiltAngle: 0 }, "s", undefined, 1, 0)
        expect(c.dabs[0].dabOpacity).toBe(1.0)
    })
})

forEachStrokeEngine("tilt → roundness", (engine) => {
    // rotation 1 rad, no scatter or follow: the dab's own rotation is 1.
    const s: BrushSettings = { ...DEFAULT_SETTINGS, tiltRoundness: 0.5, tiltAngle: 0, rotationMode: "fixed", rotation: 1, rotationScatter: 0 }
    const first = (settings: BrushSettings, tiltX: number, tiltY: number) => {
        const c = createDabCollector()
        coordinatorOn(engine, c.callback).beginStroke(0, 0, 1, settings, "s", undefined, tiltX, tiltY)
        return c.dabs[0]
    }

    test("full tilt squashes the dab and turns it to the azimuth", () => {
        const d = first(s, 0, 1)   // leaning toward +y: azimuth pi/2
        expect(d.roundness).toBe(0.5)
        expect(Math.abs(d.rotation - Math.PI / 2)).toBeLessThan(1e-12)
    })

    test("upright: round, own rotation", () => {
        const d = first(s, 0, 0)
        expect("roundness" in d).toBe(false)
        expect(d.rotation).toBe(1)
    })

    test("tiltRoundness 0: round and unturned under tilt", () => {
        const d = first({ ...s, tiltRoundness: 0 }, 0, 1)
        expect("roundness" in d).toBe(false)
        expect(d.rotation).toBe(1)
    })

    test("an oval half a turn from the azimuth stays put", () => {
        const d = first({ ...s, rotation: Math.PI }, 1, 0)   // azimuth 0
        expect(Math.abs(d.rotation - Math.PI)).toBeLessThan(1e-12)
    })
})

describe("tiltOvalRotation", () => {
    test("turns the short way, modulo a half turn, by t", () => {
        expect(tiltOvalRotation(0, 1, 0.5)).toBe(0.5)
        expect(Math.abs(tiltOvalRotation(0.1, Math.PI - 0.1, 1) - (-0.1))).toBeLessThan(1e-12)
        expect(tiltOvalRotation(2, 0.3, 0)).toBe(2)
    })
})

// The two engines agree dab for dab on a tilted height-mode stroke.
describe("tilt → opacity, engine parity", () => {
    test("js and native give the same dabs on a tilted height-mode stroke", () => {
        const s: BrushSettings = {
            ...DEFAULT_SETTINGS, dynamics: { opacity: { min: 0.4, max: 1, curve: 2.2 }, size: { min: 0.3, max: 1, curve: 1 } },
            grainApply: "height", tiltOpacity: 0.4, tiltSize: 0.7, tiltAngle: 0,
            tiltRoundness: 0.45, rotationMode: "followStroke", rotationScatter: 0.2, count: 2,
        }
        const run = (engine: typeof STROKE_ENGINES[number]) => {
            const c = createDabCollector()
            const k = coordinatorOn(engine, c.callback)
            k.beginStroke(0, 0, 0.2, s, "parity", 0, 0, 0)
            for (let i = 1; i <= 40; i++) {
                const u = i / 40
                k.strokeTo(i * 4, 0, 0.2 + 0.8 * u, i * 4, 0.95 * u, 0.3 * u)
            }
            k.endStroke()
            return c.dabs.map(d => [d.size, d.dabOpacity, d.rotation, d.roundness])
        }
        const js = run("js")
        expect(js.length > 10).toBe(true)
        expect(run("native")).toEqual(js)
    })
})

// Tilt helpers (signal + gradation)

describe("tilt helpers", () => {
    test("tiltSignal: deadzone through the normal grip, full at saturation", () => {
        const DZ = TILT_DEADZONE_ALTITUDE
        const SAT = TILT_SATURATION_ALTITUDE
        expect(tiltSignal(DZ, 0, 0)).toBe(0)                                       // at the deadzone → 0
        expect(tiltSignal(DZ * 0.5, 0, 0)).toBe(0)                                // well below → 0 (clean pencil)
        expect(Math.abs(tiltSignal(SAT, 0, 0) - 1)).toBeLessThan(1e-6)             // full at saturation
        expect(Math.abs(tiltSignal(SAT * 1.05, 0, 0) - 1)).toBeLessThan(1e-6)      // clamped above
        expect(Math.abs(tiltSignal((DZ + SAT) / 2, 0, 0) - 0.5)).toBeLessThan(1e-6) // mid-ramp
        expect(tiltSignal(DZ + 0.05, 0, 90)).toBe(0)                              // a high trigger angle pushes the deadzone up → off
    })

    test("applyTiltGradation eases grain depth toward 1 with tilt", () => {
        expect(applyTiltGradation(0.5, 1, 1)).toBe(1)        // full tilt + full gradation → max grain
        expect(applyTiltGradation(0.5, 0, 1)).toBe(0.5)      // no tilt → unchanged
        expect(applyTiltGradation(0.5, 1, 0)).toBe(0.5)      // no gradation → unchanged
        expect(Math.abs(applyTiltGradation(0.4, 0.5, 0.5) - (0.4 + 0.5 * 0.5 * 0.6))).toBeLessThan(1e-6)
    })
})

// Tilt azimuth → rotation

forEachStrokeEngine("tilt azimuth → rotation", (engine) => {
    test("rotationFollowTilt orients the dab to the pen's lean direction", () => {
        // tiltX=0, tiltY=1 → azimuth atan2(1,0) = π/2. rotationScatter 0 + base 0
        // so the only term is the azimuth.
        const follow = createDabCollector()
        coordinatorOn(engine, follow.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, rotationScatter: 0, rotation: 0, rotationFollowTilt: true }, "s", undefined, 0, 1)
        expect(Math.abs(follow.dabs[0].rotation - Math.PI / 2)).toBeLessThan(1e-6)
    })

    test("without rotationFollowTilt, tilt does not rotate the dab", () => {
        const noFollow = createDabCollector()
        coordinatorOn(engine, noFollow.callback)
            .beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, rotationScatter: 0, rotation: 0, rotationFollowTilt: false }, "s", undefined, 0, 1)
        expect(Math.abs(noFollow.dabs[0].rotation - 0)).toBeLessThan(1e-6)
    })
})

// Pressure response curve reshapes the dynamics

forEachStrokeEngine("pressure response curve", (engine) => {
    test("the curve reshapes pressure → size", () => {
        // dynamics.size {0,1,1} makes size = base * effectivePressure. A curve
        // mapping 0.5 → 0.9 should lift a 0.5-pressure dab from 10px to 18px.
        const settings: BrushSettings = {
            ...DEFAULT_SETTINGS,
            dynamics: { size: { min: 0, max: 1, curve: 1 } },
            pressureCurve: [{ x: 0, y: 0 }, { x: 0.5, y: 0.9 }, { x: 1, y: 1 }],
        }
        const curved = createDabCollector()
        coordinatorOn(engine, curved.callback).beginStroke(0, 0, 0.5, settings, "s")
        expect(Math.abs(curved.dabs[0].size - 18)).toBeLessThan(0.2)

        const linear = createDabCollector()
        coordinatorOn(engine, linear.callback)
            .beginStroke(0, 0, 0.5, { ...settings, pressureCurve: undefined }, "s")
        expect(Math.abs(linear.dabs[0].size - 10)).toBeLessThan(1e-6)
    })
})

// Shipped-brush invariant: PEN additions are inert by default

forEachStrokeEngine("byte-identical when PEN params are absent/off", (engine) => {
    // Same seed + geometry → a deterministic dab stream. `pressureCurve`
    // optionally overrides the (otherwise absent) curve.
    function runStroke(pressureCurve?: CurvePoint[]): Dab[] {
        const c = createDabCollector()
        const co = coordinatorOn(engine, c.callback)
        const settings: BrushSettings = {
            ...DEFAULT_SETTINGS,
            dynamics: { size: { min: 0.2, max: 1, curve: 1 } },
            ...(pressureCurve ? { pressureCurve } : {}),
        }
        co.beginStroke(0, 0, 0.6, settings, "seed-X")
        co.strokeTo(120, 0, 0.8)
        co.strokeTo(240, 0, 1.0)
        co.endStroke()
        return c.dabs.map(d => ({ ...d }))
    }

    test("omitting tilt args == passing tiltX=0,tiltY=0", () => {
        const a = createDabCollector()
        const ca = coordinatorOn(engine, a.callback)
        ca.beginStroke(0, 0, 0.6, DEFAULT_SETTINGS, "seed-Y")
        ca.strokeTo(120, 0, 1.0)
        ca.endStroke()

        const b = createDabCollector()
        const cb = coordinatorOn(engine, b.callback)
        cb.beginStroke(0, 0, 0.6, DEFAULT_SETTINGS, "seed-Y", undefined, 0, 0)
        cb.strokeTo(120, 0, 1.0, undefined, 0, 0)
        cb.endStroke()

        expect(a.dabs.length).toBe(b.dabs.length)
        for (let i = 0; i < a.dabs.length; i++) {
            expect(b.dabs[i].x).toBe(a.dabs[i].x)
            expect(b.dabs[i].size).toBe(a.dabs[i].size)
            expect(b.dabs[i].dabOpacity).toBe(a.dabs[i].dabOpacity)
            expect(b.dabs[i].rotation).toBe(a.dabs[i].rotation)
        }
    })

    test("an identity pressureCurve produces the same dabs as no curve", () => {
        const base = runStroke(undefined)
        const identity = runStroke([{ x: 0, y: 0 }, { x: 1, y: 1 }])

        expect(base.length).toBeGreaterThan(1)
        expect(identity.length).toBe(base.length)
        for (let i = 0; i < base.length; i++) {
            expect(identity[i].size).toBe(base[i].size)
            expect(identity[i].x).toBe(base[i].x)
            expect(identity[i].dabOpacity).toBe(base[i].dabOpacity)
        }
    })
})
