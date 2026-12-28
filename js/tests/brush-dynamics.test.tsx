// Bounded dynamics evaluator (#248 step 3). Pins the shared kernel + table
// composition that unifies pressure dynamics and the velocity taper.

import { describe, test, expect } from "./framework"
import { evalMapping, resolveMultiplier, buildDynamicsRows, createDefaultBrushDefinition } from "../src/brush"
import type { DynamicsRow } from "../src/brush"
import { brushDefinitionToSettings } from "../src/brush-library"

describe("dynamics kernel (evalMapping)", () => {
    test("min/max/curve transfer", () => {
        const m = { min: 0.2, max: 1.0, curve: 1 }
        expect(evalMapping(m, 0)).toBeCloseTo(0.2, 6)   // input 0 -> min
        expect(evalMapping(m, 1)).toBeCloseTo(1.0, 6)   // input 1 -> max
        expect(evalMapping(m, 0.5)).toBeCloseTo(0.6, 6) // linear midpoint
    })

    test("curve exponent shapes the ramp", () => {
        // curve 2 = convex: low input barely moves off min (body protection).
        expect(evalMapping({ min: 0, max: 1, curve: 2 }, 0.5)).toBeCloseTo(0.25, 6)
    })

    test("clamps input to 0..1", () => {
        const m = { min: 0.2, max: 1.0, curve: 1 }
        expect(evalMapping(m, -5)).toBeCloseTo(0.2, 6)
        expect(evalMapping(m, 5)).toBeCloseTo(1.0, 6)
    })
})

describe("dynamics table (resolveMultiplier)", () => {
    const rows: DynamicsRow[] = [
        { source: "pressure", target: "size", min: 0.5, max: 1, curve: 1 },
        { source: "velocity", target: "size", min: 1, max: 0.2, curve: 1 },
    ]

    test("rows for one target compose multiplicatively", () => {
        // full pressure + at rest -> 1 * 1
        expect(resolveMultiplier(rows, "size", { pressure: 1, velocity: 0 })).toBeCloseTo(1, 6)
        // full pressure + fast -> 1 * 0.2
        expect(resolveMultiplier(rows, "size", { pressure: 1, velocity: 1 })).toBeCloseTo(0.2, 6)
        // light pressure + at rest -> 0.5 * 1
        expect(resolveMultiplier(rows, "size", { pressure: 0, velocity: 0 })).toBeCloseTo(0.5, 6)
        // both -> 0.5 * 0.2
        expect(resolveMultiplier(rows, "size", { pressure: 0, velocity: 1 })).toBeCloseTo(0.1, 6)
    })

    test("a target with no rows is a no-op (multiplier 1)", () => {
        expect(resolveMultiplier(rows, "flow", { pressure: 0.5 })).toBe(1)
    })
})

describe("dynamics table build (buildDynamicsRows)", () => {
    test("includes pressure rows from settings; global velocity rows off by default (#248)", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), sizeMin: 0.2, sizeMax: 1, opacityMin: 0.3, opacityMax: 1 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const rows = buildDynamicsRows(settings)
        const sources = rows.map(r => r.source)
        expect(sources.includes("pressure")).toBe(true)
        // Velocity -> size/opacity thinning is OFF by default (Procreate
        // fast=uniform). The velocity signal still drives the end-taper gate
        // outside the dynamics table.
        expect(sources.includes("velocity")).toBe(false)
    })

    test("velocity does not modulate size/opacity (off by default, #248)", () => {
        const settings = brushDefinitionToSettings(
            { ...createDefaultBrushDefinition(), sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1 },
            10, { r: 0, g: 0, b: 0 }, 1,
        )
        const rows = buildDynamicsRows(settings)
        // Width/opacity are pressure-driven; speed has no effect at any velocity.
        expect(resolveMultiplier(rows, "size", { pressure: 1, velocity: 0 })).toBeCloseTo(1, 6)
        expect(resolveMultiplier(rows, "size", { pressure: 1, velocity: 1 })).toBeCloseTo(1, 6)
        expect(resolveMultiplier(rows, "opacity", { pressure: 1, velocity: 1 })).toBeCloseTo(1, 6)
    })
})
