import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, click, flushAll, getElement, captureAndDiff } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { captureFrame, diffFrames, formatSnapshot, formatDiff, startRecording, stopRecording, captureRecordingFrame } from "../src/frame-debugger"

function TestApp() {
    const [count, setCount] = useState(0)
    const [showExtra, setShowExtra] = useState(false)

    return (
        <View testID="root" style={{ padding: 10 }}>
            <Pressable testID="increment" onPress={() => setCount(c => c + 1)}>
                <Text testID="counter" style={{ color: "#fff" }}>{String(count)}</Text>
            </Pressable>
            <Pressable testID="toggle" onPress={() => setShowExtra(s => !s)}>
                <Text style={{ color: "#fff" }}>Toggle</Text>
            </Pressable>
            {showExtra && (
                <View testID="extra-panel" style={{ width: 100, height: 50, opacity: 0.8 }}>
                    <Text testID="extra-text" style={{ color: "#fff" }}>Extra</Text>
                </View>
            )}
        </View>
    )
}

describe("Frame Debugger", () => {
    test("captureFrame returns correct element count and testId index", () => {
        mountTestHarness(<TestApp />)
        const frame = captureFrame()

        expect(frame.elementCount).toBeGreaterThan(0)
        expect(frame.visibleCount).toBeGreaterThan(0)
        expect(frame.testIdIndex["root"]).toBeDefined()
        expect(frame.testIdIndex["counter"]).toBeDefined()
        expect(frame.testIdIndex["counter"].text).toBe("0")
        expect(frame.testIdIndex["counter"].type).toBe("Text")
        expect(frame.tree).toBeDefined()
        expect(frame.tree.type).toBe("Box")
    })

    test("captureFrame returns render stats", () => {
        mountTestHarness(<TestApp />)
        // getRenderStats() reads from the LAST completed frame. mountTestHarness
        // only flushes layout, not render, so without an explicit forceRender
        // the stats reflect a no-op frame and drawCalls is 0.
        magerie.forceRender()
        const frame = captureFrame()

        expect(frame.renderStats).toBeDefined()
        expect(frame.renderStats.drawCalls).toBeGreaterThan(0)
        expect(frame.renderStats.vertices.total).toBeGreaterThan(0)
    })

    test("captureFrame with testIdOnly filters elements", () => {
        mountTestHarness(<TestApp />)
        const frame = captureFrame({ testIdOnly: true })

        // All entries in testIdIndex should have testIds
        for (const [key, elem] of Object.entries(frame.testIdIndex)) {
            expect(elem.testId).toBe(key)
        }
    })

    test("captureFrame with depth limit", () => {
        mountTestHarness(<TestApp />)
        const shallow = captureFrame({ depth: 1 })
        const deep = captureFrame()

        // Shallow should have fewer total elements
        expect(shallow.elementCount).toBeLessThan(deep.elementCount)
    })

    test("diffFrames detects text changes", () => {
        mountTestHarness(<TestApp />)
        const before = captureFrame()

        click("increment")
        const after = captureFrame()

        const diff = diffFrames(before, after)
        const textChange = diff.changed.find(c => c.testId === "counter" && c.property === "text")
        expect(textChange).toBeDefined()
        expect(textChange!.from).toBe("0")
        expect(textChange!.to).toBe("1")
    })

    test("diffFrames detects added/removed elements", () => {
        mountTestHarness(<TestApp />)
        const before = captureFrame()

        click("toggle")
        const after = captureFrame()

        const diff = diffFrames(before, after)
        const addedPanel = diff.added.find(a => a.testId === "extra-panel")
        expect(addedPanel).toBeDefined()

        // Toggle back - should detect removal
        const before2 = captureFrame()
        click("toggle")
        const after2 = captureFrame()

        const diff2 = diffFrames(before2, after2)
        const removedPanel = diff2.removed.find(r => r.testId === "extra-panel")
        expect(removedPanel).toBeDefined()
    })

    test("captureAndDiff helper works", () => {
        mountTestHarness(<TestApp />)
        const diff = captureAndDiff(() => click("increment"))

        const textChange = diff.changed.find(c => c.testId === "counter" && c.property === "text")
        expect(textChange).toBeDefined()
    })

    test("formatSnapshot produces output at each level", () => {
        mountTestHarness(<TestApp />)
        const frame = captureFrame()

        const minimal = formatSnapshot(frame, "minimal")
        expect(minimal).toContain("Frame #")
        expect(minimal).toContain("GPU:")

        const standard = formatSnapshot(frame, "standard")
        expect(standard).toContain("Frame #")

        const full = formatSnapshot(frame, "full")
        expect(full).toContain("Frame #")
        // Full should be longer than minimal
        expect(full.length).toBeGreaterThan(minimal.length)
    })

    test("formatDiff produces readable output", () => {
        mountTestHarness(<TestApp />)
        const before = captureFrame()
        click("toggle")
        const after = captureFrame()

        const diff = diffFrames(before, after)
        const text = formatDiff(diff)
        expect(text).toContain("Diff #")
        expect(text).toContain("ADDED")
    })

    test("recording captures multiple frames", () => {
        mountTestHarness(<TestApp />)
        startRecording()

        click("increment")
        captureRecordingFrame()

        click("increment")
        captureRecordingFrame()

        const rec = stopRecording()
        // Initial + 2 intermediate + final = 4
        expect(rec.frames.length).toBe(4)
    })
})
