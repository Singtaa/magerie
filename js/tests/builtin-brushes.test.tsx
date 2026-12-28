// Brush mechanics tests — scatter modes, flow dynamics, hidden/managedBy
// serialization. Lives under the historical filename `builtin-brushes`
// because these tests originally rode along with the now-deleted built-in
// brush delivery suite; the rest of the file covers behaviors that still
// matter and there was no reason to relocate the cases.

import React from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
} from "./framework"
import { View, Text } from "magerie-react"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import type { BrushSettings, Dab, DynamicsMapping } from "../src/brush"

// Lateral jitter (positional perpendicular offset)
// The legacy positional `scatter` field (with its lateral/radial/both modes)
// was removed; `jitterLateral` is the single positional-spread param. These
// pin its perpendicular-offset behavior.

forEachStrokeEngine("StrokeCoordinator jitterLateral", (engine) => {
    test("jitterLateral offsets dabs perpendicular to a horizontal stroke", () => {
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (dab) => dabs.push({ ...dab }))

        const settings: BrushSettings = {
            size: 20,
            color: { r: 0, g: 0, b: 0 },
            opacity: 1,
            spacing: 0.1,
            blendMode: "normal",
            jitterLateral: 0.8,
        }

        // Horizontal stroke at y=100 — lateral offset is purely in Y.
        coord.beginStroke(0, 100, 1.0, settings)
        for (let x = 10; x <= 300; x += 5) {
            coord.strokeTo(x, 100, 1.0)
        }
        coord.endStroke()

        expect(dabs.length).toBeGreaterThan(5)
        // Some dab pulled off the y=100 line by the perpendicular jitter.
        const offLine = dabs.filter((_, i) => i > 0).some(d => Math.abs(d.y - 100) > 0.5)
        expect(offLine).toBe(true)
    })

    test("no jitterLateral keeps dabs on the stroke line", () => {
        const dabs: Dab[] = []
        const coord = coordinatorOn(engine, (dab) => dabs.push({ ...dab }))

        const settings: BrushSettings = {
            size: 20,
            color: { r: 0, g: 0, b: 0 },
            opacity: 1,
            spacing: 0.1,
            blendMode: "normal",
        }

        coord.beginStroke(0, 100, 1.0, settings)
        for (let x = 10; x <= 300; x += 5) {
            coord.strokeTo(x, 100, 1.0)
        }
        coord.endStroke()

        expect(dabs.length).toBeGreaterThan(5)
        // With no positional jitter every dab sits on y=100.
        const allOnLine = dabs.every(d => Math.abs(d.y - 100) < 1e-6)
        expect(allOnLine).toBe(true)
    })
})

// Flow Dynamics

forEachStrokeEngine("Flow dynamics", (engine) => {
    test("flow dynamics affect dab opacity in StrokeCoordinator", () => {
        const lowPressureDabs: Dab[] = []
        const highPressureDabs: Dab[] = []

        const settings: BrushSettings = {
            size: 20,
            color: { r: 0, g: 0, b: 0 },
            opacity: 1,
            spacing: 0.5,
            blendMode: "normal",
            dynamics: {
                flow: { min: 0.1, max: 1.0, curve: 1.0 },
            },
        }

        // Low pressure stroke
        const coord1 = coordinatorOn(engine, (dab) => lowPressureDabs.push({ ...dab }))
        coord1.beginStroke(0, 0, 0.1, settings)
        coord1.strokeTo(100, 0, 0.1)
        coord1.endStroke()

        // High pressure stroke
        const coord2 = coordinatorOn(engine, (dab) => highPressureDabs.push({ ...dab }))
        coord2.beginStroke(0, 0, 1.0, settings)
        coord2.strokeTo(100, 0, 1.0)
        coord2.endStroke()

        expect(lowPressureDabs.length).toBeGreaterThan(0)
        expect(highPressureDabs.length).toBeGreaterThan(0)

        // Low pressure should produce lower dab opacity due to flow dynamics
        const avgLowOpacity = lowPressureDabs.reduce((sum, d) => sum + d.dabOpacity, 0) / lowPressureDabs.length
        const avgHighOpacity = highPressureDabs.reduce((sum, d) => sum + d.dabOpacity, 0) / highPressureDabs.length

        expect(avgLowOpacity).toBeLessThan(avgHighOpacity)
    })

    test("dab flow field is populated when flow dynamics active", () => {
        const dabs: Dab[] = []

        const settings: BrushSettings = {
            size: 20,
            color: { r: 0, g: 0, b: 0 },
            opacity: 1,
            spacing: 0.5,
            blendMode: "normal",
            dynamics: {
                flow: { min: 0.2, max: 1.0, curve: 1.0 },
            },
        }

        const coord = coordinatorOn(engine, (dab) => dabs.push({ ...dab }))
        coord.beginStroke(0, 0, 0.5, settings)
        coord.strokeTo(100, 0, 0.5)
        coord.endStroke()

        expect(dabs.length).toBeGreaterThan(0)
        // Flow field should be present
        for (const dab of dabs) {
            expect(dab.flow).toBeDefined()
            expect(dab.flow).toBeGreaterThan(0)
            expect(dab.flow).toBeLessThanOrEqual(1)
        }
    })

    test("no flow dynamics means flow is 1.0", () => {
        const dabs: Dab[] = []

        const settings: BrushSettings = {
            size: 20,
            color: { r: 0, g: 0, b: 0 },
            opacity: 1,
            spacing: 0.5,
            blendMode: "normal",
        }

        const coord = coordinatorOn(engine, (dab) => dabs.push({ ...dab }))
        coord.beginStroke(0, 0, 0.5, settings)
        coord.strokeTo(100, 0, 0.5)
        coord.endStroke()

        expect(dabs.length).toBeGreaterThan(0)
        // When no flow dynamics, flow should be 1.0
        for (const dab of dabs) {
            expect(dab.flow).toBe(1.0)
        }
    })

})

