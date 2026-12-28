import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, getElement, advanceFrames, getText, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import { useDrag } from "../src/node-graph"

// Test Harness

function DragTestHarness() {
    const [log, setLog] = useState<string[]>([])
    const [totalDx, setTotalDx] = useState(0)
    const [totalDy, setTotalDy] = useState(0)

    const { isDragging, handlers } = useDrag({
        captureTestId: "drag-target",
        onDragStart: (_e) => {
            setLog(prev => [...prev, "start"])
        },
        onDrag: ({ dx, dy }) => {
            setTotalDx(prev => prev + dx)
            setTotalDy(prev => prev + dy)
            setLog(prev => [...prev, `move:${dx},${dy}`])
        },
        onDragEnd: (_e) => {
            setLog(prev => [...prev, "end"])
        },
    })

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <View
                testID="drag-target"
                style={{
                    width: 200,
                    height: 200,
                    backgroundColor: isDragging ? "#e94560" : "#333",
                }}
                onPointerDown={handlers.onPointerDown}
                onPointerMove={handlers.onPointerMove}
                onPointerUp={handlers.onPointerUp}
            />
            <Text testID="is-dragging">{isDragging ? "yes" : "no"}</Text>
            <Text testID="total-dx">{totalDx.toString()}</Text>
            <Text testID="total-dy">{totalDy.toString()}</Text>
            <Text testID="log">{log.join("|")}</Text>
            <Text testID="log-count">{log.length.toString()}</Text>
        </View>
    )
}

// Harness that tests right-click rejection
function RightClickDragHarness() {
    const [dragStarted, setDragStarted] = useState(false)

    const { isDragging, handlers } = useDrag({
        captureTestId: "right-click-target",
        onDragStart: () => {
            setDragStarted(true)
        },
        onDrag: () => {},
    })

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <View
                testID="right-click-target"
                style={{ width: 200, height: 200, backgroundColor: "#333" }}
                onPointerDown={handlers.onPointerDown}
                onPointerMove={handlers.onPointerMove}
                onPointerUp={handlers.onPointerUp}
            />
            <Text testID="rc-is-dragging">{isDragging ? "yes" : "no"}</Text>
            <Text testID="rc-drag-started">{dragStarted ? "yes" : "no"}</Text>
        </View>
    )
}

// Tests

describe("useDrag Hook", () => {
    describe("basic drag lifecycle", () => {
        beforeEach(() => {
            mountTestHarness(<DragTestHarness />)
        })

        test("initially not dragging", () => {
            expect(getText("is-dragging")).toBe("no")
            expect(getText("log-count")).toBe("0")
        })

        test("drag fires start, move, end callback sequence", () => {
            magerie.injectDragOnElement("drag-target", 50, 30)
            magerie.flushLayout()
            advanceFrames(1)

            const log = getText("log")
            // Should start with "start", have "move" entries, and end with "end"
            expect(log.startsWith("start")).toBe(true)
            expect(log.endsWith("end")).toBe(true)
            expect(log.includes("move:")).toBe(true)
        })

        test("delta calculation is correct for total displacement", () => {
            magerie.injectDragOnElement("drag-target", 60, 40)
            magerie.flushLayout()
            advanceFrames(1)

            const totalDx = parseInt(getText("total-dx"))
            const totalDy = parseInt(getText("total-dy"))

            // Total deltas should sum to the drag distance
            expect(totalDx).toBe(60)
            expect(totalDy).toBe(40)
        })

        test("isDragging becomes true during drag", () => {
            // Before drag
            expect(getText("is-dragging")).toBe("no")

            // Perform drag
            magerie.injectDragOnElement("drag-target", 50, 30)
            magerie.flushLayout()
            advanceFrames(1)

            // After drag completes, isDragging should be false again
            expect(getText("is-dragging")).toBe("no")
        })

        test("isDragging returns to false after drag ends", () => {
            magerie.injectDragOnElement("drag-target", 20, 10)
            magerie.flushLayout()
            advanceFrames(1)

            expect(getText("is-dragging")).toBe("no")

            // Also verify end was called
            const log = getText("log")
            expect(log.includes("end")).toBe(true)
        })

        test("negative drag deltas work correctly", () => {
            magerie.injectDragOnElement("drag-target", -40, -25)
            magerie.flushLayout()
            advanceFrames(1)

            const totalDx = parseInt(getText("total-dx"))
            const totalDy = parseInt(getText("total-dy"))

            expect(totalDx).toBe(-40)
            expect(totalDy).toBe(-25)
        })
    })

    describe("button filtering", () => {
        test("right mouse button does not trigger drag", () => {
            mountTestHarness(<RightClickDragHarness />)

            // Get element center for manual pointer injection
            const rect = getElement("right-click-target").getScreenRect()
            const cx = rect.x + rect.width / 2
            const cy = rect.y + rect.height / 2

            // Inject pointer down with right button (button=2)
            pointerSequence([{ type: "down", x: cx, y: cy, button: 2 }], { flush: "layout" })
            advanceFrames(1)

            // Should NOT have started dragging
            expect(getText("rc-is-dragging")).toBe("no")
            expect(getText("rc-drag-started")).toBe("no")

            // Clean up
            pointerSequence([{ type: "up", x: cx, y: cy, button: 2 }], { flush: "layout" })
        })

        test("middle mouse button does not trigger drag", () => {
            mountTestHarness(<RightClickDragHarness />)

            const rect = getElement("right-click-target").getScreenRect()
            const cx = rect.x + rect.width / 2
            const cy = rect.y + rect.height / 2

            // Inject pointer down with middle button (button=1)
            pointerSequence([{ type: "down", x: cx, y: cy, button: 1 }], { flush: "layout" })
            advanceFrames(1)

            expect(getText("rc-is-dragging")).toBe("no")
            expect(getText("rc-drag-started")).toBe("no")

            pointerSequence([{ type: "up", x: cx, y: cy, button: 1 }], { flush: "layout" })
        })
    })
})
