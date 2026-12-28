import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, getElement, advanceFrames, getText, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"
import { useNodeShell } from "../src/node-graph"
import type { SelectModifiers } from "../src/node-graph/types"

// Test Harness

function NodeShellTestHarness() {
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [lastModifiers, setLastModifiers] = useState<SelectModifiers | null>(null)
    const [totalDx, setTotalDx] = useState(0)
    const [totalDy, setTotalDy] = useState(0)
    const [moveEndCalled, setMoveEndCalled] = useState(false)
    const [dragStartCalled, setDragStartCalled] = useState(false)

    const { isDragging, dragHandlers, nodeTestId } = useNodeShell({
        nodeId: "test-node",
        isSelected: selectedId === "test-node",
        onSelect: (nodeId, modifiers) => {
            setSelectedId(nodeId)
            setLastModifiers(modifiers)
        },
        onMove: (_nodeId, dx, dy) => {
            setTotalDx(prev => prev + dx)
            setTotalDy(prev => prev + dy)
        },
        onDragStart: (_nodeId) => {
            setDragStartCalled(true)
        },
        onDragEnd: (_nodeId) => {
            setMoveEndCalled(true)
        },
    })

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            <View
                testID={nodeTestId}
                style={{
                    width: 160,
                    height: 80,
                    backgroundColor: isDragging ? "#e94560" : "#333",
                }}
                onPointerDown={dragHandlers.onPointerDown}
                onPointerMove={dragHandlers.onPointerMove}
                onPointerUp={dragHandlers.onPointerUp}
            />
            <Text testID="ns-selected-id">{selectedId ?? "none"}</Text>
            <Text testID="ns-meta">{lastModifiers?.metaKey ? "yes" : "no"}</Text>
            <Text testID="ns-ctrl">{lastModifiers?.ctrlKey ? "yes" : "no"}</Text>
            <Text testID="ns-shift">{lastModifiers?.shiftKey ? "yes" : "no"}</Text>
            <Text testID="ns-total-dx">{totalDx.toString()}</Text>
            <Text testID="ns-total-dy">{totalDy.toString()}</Text>
            <Text testID="ns-is-dragging">{isDragging ? "yes" : "no"}</Text>
            <Text testID="ns-move-end">{moveEndCalled ? "yes" : "no"}</Text>
            <Text testID="ns-drag-start">{dragStartCalled ? "yes" : "no"}</Text>
            <Text testID="ns-test-id">{nodeTestId}</Text>
        </View>
    )
}

// Tests

describe("useNodeShell Hook", () => {
    beforeEach(() => {
        mountTestHarness(<NodeShellTestHarness />)
    })

    test("generates correct testID from nodeId", () => {
        expect(getText("ns-test-id")).toBe("node-test-node")
    })

    test("initially not dragging", () => {
        expect(getText("ns-is-dragging")).toBe("no")
        expect(getText("ns-selected-id")).toBe("none")
    })

    test("onSelect fires on pointer down with correct nodeId", () => {
        // Click on the node shell
        const rect = getElement("node-test-node").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("ns-selected-id")).toBe("test-node")

        // Clean up
        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "layout" })
    })

    test("onSelect passes no modifiers by default", () => {
        const rect = getElement("node-test-node").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy, button: 0 }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("ns-meta")).toBe("no")
        expect(getText("ns-ctrl")).toBe("no")
        expect(getText("ns-shift")).toBe("no")

        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "layout" })
    })

    test("meta modifier is passed to onSelect", () => {
        const rect = getElement("node-test-node").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{
            type: "down", x: cx, y: cy, button: 0,
            modifiers: magerie.Modifier.Meta,   // bare Meta: onSelect gets the Meta flag itself, apart from Ctrl
        }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("ns-meta")).toBe("yes")
        expect(getText("ns-ctrl")).toBe("no")

        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "layout" })
    })

    test("ctrl modifier is passed to onSelect", () => {
        const rect = getElement("node-test-node").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy, button: 0, modifiers: magerie.Modifier.Ctrl }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("ns-ctrl")).toBe("yes")

        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "layout" })
    })

    test("shift modifier is passed to onSelect", () => {
        const rect = getElement("node-test-node").getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy, button: 0, modifiers: magerie.Modifier.Shift }], { flush: "layout" })
        advanceFrames(1)

        expect(getText("ns-shift")).toBe("yes")

        pointerSequence([{ type: "up", x: cx, y: cy }], { flush: "layout" })
    })

    test("onMove fires with dx, dy during drag", () => {
        magerie.injectDragOnElement("node-test-node", 50, 30)
        magerie.flushLayout()
        advanceFrames(1)

        const totalDx = parseInt(getText("ns-total-dx"))
        const totalDy = parseInt(getText("ns-total-dy"))

        expect(totalDx).toBe(50)
        expect(totalDy).toBe(30)
    })

    test("onDragStart fires at beginning of drag", () => {
        magerie.injectDragOnElement("node-test-node", 20, 10)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("ns-drag-start")).toBe("yes")
    })

    test("onDragEnd fires when drag completes", () => {
        magerie.injectDragOnElement("node-test-node", 20, 10)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("ns-move-end")).toBe("yes")
    })

    test("isDragging returns to false after drag ends", () => {
        magerie.injectDragOnElement("node-test-node", 20, 10)
        magerie.flushLayout()
        advanceFrames(1)

        expect(getText("ns-is-dragging")).toBe("no")
    })
})
