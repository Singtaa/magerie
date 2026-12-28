// Dashed / dotted border on a rounded View draws SOLID; dev builds warn once
// per element.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"

function captureWarnings(run: () => void): string[] {
    const warnings: string[] = []
    const origWarn = console.warn
    console.warn = (...a: unknown[]) => { warnings.push(a.join(" ")) }
    try {
        run()
    } finally {
        console.warn = origWarn
    }
    return warnings.filter(w => w.includes("borderStyle"))
}

let grow: () => void = () => {}
let renders = 0

function Growing() {
    const [width, setWidth] = useState(40)
    grow = () => setWidth(w => w + 1)
    renders++
    return <View testID="dashed-rounded" style={{ width, height: 40, borderWidth: 1, borderColor: "#888888", borderStyle: "dashed", borderRadius: 6 }} />
}

describe("dashed border on a rounded View", () => {
    test("the test runner is a development build, so the warning can fire", () => {
        expect(magerie.isDevBuild).toBe(true)
    })

    test("dashed with a borderRadius warns once, naming the element", () => {
        const warnings = captureWarnings(() => {
            mountTestHarness(<Growing />)
            // Re-render with a new style object: no second warning.
            const before = renders
            grow()
            flushAll()
            expect(renders).toBeGreaterThan(before)
        })
        expect(warnings.length).toBe(1)
        expect(warnings[0]).toContain("\"dashed\"")
        expect(warnings[0]).toContain("dashed-rounded")
    })

    test("dotted with one rounded corner warns too", () => {
        const warnings = captureWarnings(() => {
            mountTestHarness(
                <View testID="dotted-corner" style={{ width: 40, height: 40, borderWidth: 1, borderColor: "#888888", borderStyle: "dotted", borderTopLeftRadius: 4 }} />,
            )
        })
        expect(warnings.length).toBe(1)
        expect(warnings[0]).toContain("dotted-corner")
    })

    test("dashed on a square box, and solid on a rounded one, draw as asked and stay quiet", () => {
        const warnings = captureWarnings(() => {
            mountTestHarness(
                <View>
                    <View testID="dashed-square" style={{ width: 40, height: 40, borderWidth: 1, borderColor: "#888888", borderStyle: "dashed" }} />
                    <View testID="solid-rounded" style={{ width: 40, height: 40, borderWidth: 1, borderColor: "#888888", borderStyle: "solid", borderRadius: 6 }} />
                    <View testID="dashed-radius-zero" style={{ width: 40, height: 40, borderWidth: 1, borderColor: "#888888", borderStyle: "dashed", borderRadius: 0 }} />
                </View>,
            )
        })
        expect(warnings).toEqual([])
    })
})
