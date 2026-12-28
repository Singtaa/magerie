import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, getElement, advanceFrames, getText, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import { useRotate } from "../src/node-graph"

// Constants

const SNAP_ANGLE = Math.PI / 12  // 15 degrees

// Test Harness

function RotateTestHarness({ initialRotation = 0 }: { initialRotation?: number }) {
    const [rotation, setRotation] = useState(initialRotation)
    const [endRotation, setEndRotation] = useState<number | null>(null)
    const [rotateCalled, setRotateCalled] = useState(false)
    const [endCalled, setEndCalled] = useState(false)

    // Handle is offset 100px to the right from center
    const handleOffset = { x: 100, y: 0 }

    const { isRotating, handlers } = useRotate({
        initialRotation: rotation,
        handleOffset,
        onRotate: (newRotation) => {
            setRotation(newRotation)
            setRotateCalled(true)
        },
        onRotateEnd: (finalRotation) => {
            setEndRotation(finalRotation)
            setEndCalled(true)
        },
    })

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            {/* The rotation handle - positioned to the right of center */}
            <View
                testID="rotate-handle"
                style={{
                    position: "absolute",
                    left: 300,
                    top: 200,
                    width: 30,
                    height: 30,
                    backgroundColor: isRotating ? "#e94560" : "#333",
                }}
                onPointerDown={handlers.onPointerDown}
                onPointerMove={handlers.onPointerMove}
                onPointerUp={handlers.onPointerUp}
            />
            <Text testID="rotation">{rotation.toFixed(6)}</Text>
            <Text testID="is-rotating">{isRotating ? "yes" : "no"}</Text>
            <Text testID="end-rotation">{endRotation !== null ? endRotation.toFixed(6) : "null"}</Text>
            <Text testID="rotate-called">{rotateCalled ? "yes" : "no"}</Text>
            <Text testID="end-called">{endCalled ? "yes" : "no"}</Text>
        </View>
    )
}

// Tests

describe("useRotate Hook", () => {
    beforeEach(() => {
        mountTestHarness(<RotateTestHarness />)
    })

    test("initial state is not rotating", () => {
        expect(getText("is-rotating")).toBe("no")
        expect(getText("rotation")).toBe("0.000000")
    })

    test("rotation callback fires during pointer move", () => {
        const rect = getElement("rotate-handle").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Start rotation with pointer down
        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        // Move pointer to create a rotation (move vertically from handle position)
        pointerSequence([{ type: "move", x: cx, y: cy + 50 }], { flush: "layout" })
        advanceFrames(1)

        // Rotation callback should have been called
        expect(getText("rotate-called")).toBe("yes")

        // Rotation should be non-zero
        const rot = parseFloat(getText("rotation"))
        expect(rot).not.toBe(0)

        // Clean up
        pointerSequence([{ type: "up", x: cx, y: cy + 50 }], { flush: "layout" })
    })

    test("onRotateEnd fires with final rotation on pointer up", () => {
        const rect = getElement("rotate-handle").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Start rotation
        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        // Move to create rotation
        pointerSequence([{ type: "move", x: cx, y: cy + 50 }], { flush: "layout" })
        advanceFrames(1)

        // End rotation
        pointerSequence([{ type: "up", x: cx, y: cy + 50 }], { flush: "layout" })
        advanceFrames(1)

        // onRotateEnd should have been called
        expect(getText("end-called")).toBe("yes")

        // End rotation should be non-null
        expect(getText("end-rotation")).not.toBe("null")

        // isRotating should return to false
        expect(getText("is-rotating")).toBe("no")
    })

    test("right button does not trigger rotation", () => {
        const rect = getElement("rotate-handle").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Try right-click
        pointerSequence([{ type: "down", x: cx, y: cy, button: 2 }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("is-rotating")).toBe("no")

        pointerSequence([{ type: "up", x: cx, y: cy, button: 2 }], { flush: "layout" })
    })
})

describe("useRotate shift-snap", () => {
    test("shift key snaps to 15-degree increments", () => {
        mountTestHarness(<RotateTestHarness />)

        const rect = getElement("rotate-handle").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Start rotation
        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        // Move with shift held to create a rotation of roughly 20 degrees
        // Shift snapping should round to nearest 15-degree (SNAP_ANGLE = pi/12)
        pointerSequence([{ type: "move", x: cx - 30, y: cy + 50, modifiers: magerie.Modifier.Shift }], { flush: "layout" })
        advanceFrames(1)

        // Read the rotation value
        const rot = parseFloat(getText("rotation"))

        // The rotation should be a multiple of SNAP_ANGLE (15 degrees = pi/12)
        const snappedRemainder = rot % SNAP_ANGLE
        const tolerance = 0.0001
        const isSnapped = Math.abs(snappedRemainder) < tolerance ||
            Math.abs(snappedRemainder - SNAP_ANGLE) < tolerance
        expect(isSnapped).toBe(true)

        // End rotation with shift
        pointerSequence([{ type: "up", x: cx - 30, y: cy + 50, modifiers: magerie.Modifier.Shift }], { flush: "layout" })
        advanceFrames(1)

        // End rotation should also be snapped
        const endRot = parseFloat(getText("end-rotation"))
        const endRemainder = endRot % SNAP_ANGLE
        const endIsSnapped = Math.abs(endRemainder) < tolerance ||
            Math.abs(endRemainder - SNAP_ANGLE) < tolerance
        expect(endIsSnapped).toBe(true)
    })
})
