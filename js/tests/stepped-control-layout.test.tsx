// Layout test for SteppedControl — verifies spacing, alignment, and overflow behavior
import { describe, test, expect, beforeEach, mountTestHarness, advanceFrames, elementExists, expectElement, auditLayout, getRect } from "./framework"
import React, { useState } from "react"
import { View } from "../src/components"
import { SteppedControl } from "../src/node-graph/controls"

// Test harness — mimics the node parameter row layout for W/H controls

const STEPS = [null, 256, 512, 1024, 2048, 4096] as const

function TestSteppedRow() {
    const [w, setW] = useState<number | null>(1024)
    const [h, setH] = useState<number | null>(1024)

    return (
        <View testID="root" style={{ width: 200, padding: 10, backgroundColor: "#1e1e2e" }}>
            <View
                testID="stepped-row"
                style={{
                    flexDirection: "row",
                    gap: 10,
                    marginBottom: 8,
                }}
            >
                <SteppedControl
                    label="W"
                    value={w}
                    steps={STEPS as unknown as (number | null)[]}
                    autoLabel="Auto"
                    onChange={(v) => setW(v)}
                    onOpenDropdown={() => {}}
                />
                <SteppedControl
                    label="H"
                    value={h}
                    steps={STEPS as unknown as (number | null)[]}
                    autoLabel="Auto"
                    onChange={(v) => setH(v)}
                    onOpenDropdown={() => {}}
                />
            </View>
        </View>
    )
}

// Tests

describe("SteppedControl Layout", () => {
    beforeEach(() => {
        mountTestHarness(<TestSteppedRow />)
        advanceFrames(3)
    })

    test("layout audit passes with no errors", () => {
        const issues = auditLayout("root")
        const errors = issues.filter(i => i.severity === "error")
        for (const e of errors) {
            console.log(`[AUDIT] ${e.element}: ${e.message}`)
        }
        expect(errors).toHaveLength(0)
    })

    test("stepped row has correct dimensions", () => {
        expectElement("stepped-row").toHaveNonZeroSize()
        const row = getRect("stepped-row")
        console.log(`[LAYOUT] Row: x=${row.x} y=${row.y} w=${row.width} h=${row.height}`)
        expect(row.width).toBeGreaterThan(100)
        expect(row.height).toBeGreaterThanOrEqual(20)
    })

    test("clicking value enters edit mode without overflow", () => {
        const row = getRect("stepped-row")

        // Click the value area of the W control (left half of row, right of "W" label)
        const clickX = row.x + row.width * 0.2
        const clickY = row.y + row.height / 2
        magerie.injectClick(clickX, clickY)
        advanceFrames(3)

        // The click entered edit mode, or there is no edit input to measure.
        expect(elementExists("stepped-control-edit")).toBe(true)
        const editRect = getRect("stepped-control-edit")

        // Edit input should fit within the row
        const editRight = editRect.x + editRect.width
        const rowRight = row.x + row.width
        expect(editRight).toBeLessThanOrEqual(rowRight + 2)
        expect(editRect.width).toBeGreaterThan(15)
    })
})
