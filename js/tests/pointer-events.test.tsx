// Pointer Events Tests
// Tests the pointer event system: coordinates, event types, modifiers

import { useState } from "react"
import { View, Text } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getRect,
    mountTestHarness,
    getText,
    pointerSequence,
} from "./framework"

// Test Harness Component

interface PointerState {
    lastEventType: string
    lastX: number
    lastY: number
    lastOffsetX: number
    lastOffsetY: number
    lastContainerX: number
    lastContainerY: number
    lastButton: number
    modifiers: {
        shift: boolean
        ctrl: boolean
        alt: boolean
        meta: boolean
    }
    enterCount: number
    leaveCount: number
    downCount: number
    upCount: number
    moveCount: number
}

function PointerEventsHarness() {
    const [state, setState] = useState<PointerState>({
        lastEventType: "none",
        lastX: 0,
        lastY: 0,
        lastOffsetX: 0,
        lastOffsetY: 0,
        lastContainerX: 0,
        lastContainerY: 0,
        lastButton: -1,
        modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        enterCount: 0,
        leaveCount: 0,
        downCount: 0,
        upCount: 0,
        moveCount: 0,
    })

    const handleEvent = (type: string) => (e: PointerEvent) => {
        setState(s => ({
            ...s,
            lastEventType: type,
            lastX: e.x,
            lastY: e.y,
            lastOffsetX: e.offsetX,
            lastOffsetY: e.offsetY,
            lastContainerX: e.containerX,
            lastContainerY: e.containerY,
            lastButton: e.button,
            modifiers: {
                shift: e.shiftKey,
                ctrl: e.ctrlKey,
                alt: e.altKey,
                meta: e.metaKey,
            },
            enterCount: type === "enter" ? s.enterCount + 1 : s.enterCount,
            leaveCount: type === "leave" ? s.leaveCount + 1 : s.leaveCount,
            downCount: type === "down" ? s.downCount + 1 : s.downCount,
            upCount: type === "up" ? s.upCount + 1 : s.upCount,
            moveCount: type === "move" ? s.moveCount + 1 : s.moveCount,
        }))
    }

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Main event target */}
            <View
                testID="event-target"
                style={{
                    width: 200,
                    height: 150,
                    backgroundColor: "#2a4a6a",
                    borderRadius: 8,
                }}
                onPointerDown={handleEvent("down")}
                onPointerUp={handleEvent("up")}
                onPointerMove={handleEvent("move")}
                onPointerEnter={handleEvent("enter")}
                onPointerLeave={handleEvent("leave")}
            >
                <Text style={{ color: "#ffffff", padding: 10 }}>Event Target</Text>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="event-type" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastEventType}
                </Text>
                <Text testID="event-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastX).toString()}
                </Text>
                <Text testID="event-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastY).toString()}
                </Text>
                <Text testID="event-offset-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastOffsetX).toString()}
                </Text>
                <Text testID="event-offset-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastOffsetY).toString()}
                </Text>
                <Text testID="event-container-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastContainerX).toString()}
                </Text>
                <Text testID="event-container-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastContainerY).toString()}
                </Text>
                <Text testID="event-button" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastButton.toString()}
                </Text>
                <Text testID="modifier-shift" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.modifiers.shift ? "true" : "false"}
                </Text>
                <Text testID="modifier-ctrl" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.modifiers.ctrl ? "true" : "false"}
                </Text>
                <Text testID="modifier-alt" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.modifiers.alt ? "true" : "false"}
                </Text>
                <Text testID="modifier-meta" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.modifiers.meta ? "true" : "false"}
                </Text>
                <Text testID="enter-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.enterCount.toString()}
                </Text>
                <Text testID="leave-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.leaveCount.toString()}
                </Text>
                <Text testID="down-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.downCount.toString()}
                </Text>
                <Text testID="up-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.upCount.toString()}
                </Text>
            </View>

            {/* Nested elements for offset testing */}
            <View
                testID="outer-container"
                style={{
                    width: 200,
                    height: 100,
                    backgroundColor: "#16213e",
                    padding: 20,
                    borderRadius: 8,
                }}
            >
                <View
                    testID="inner-element"
                    style={{
                        width: 100,
                        height: 60,
                        backgroundColor: "#e94560",
                        borderRadius: 4,
                    }}
                    onPointerDown={handleEvent("down")}
                />
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<PointerEventsHarness />)
    advanceFrames(2)
}

// Tests

describe("Pointer Events - Event Types", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("onPointerDown fires on mouse down", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const eventType = getText("event-type")
        expect(eventType).toBe("down")
    })

    test("onPointerUp fires on mouse up", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // First down, then up
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })

        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const eventType = getText("event-type")
        expect(eventType).toBe("up")
    })

    test("onPointerEnter fires when entering element", () => {
        const initialCount = parseInt(getText("enter-count") ?? "0", 10)

        magerie.injectHoverOnElement("event-target")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("enter-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

    test("onPointerMove fires on mouse move", () => {
        const rect = getRect("event-target")

        // Move within the element
        pointerSequence([{ type: "move", x: rect.x + 10, y: rect.y + 10 }], { flush: "layout" })
        advanceFrames(1)

        const eventType = getText("event-type")
        expect(eventType).toBe("move")
    })
})

describe("Pointer Events - Coordinates", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("event coordinates (x, y) are screen-relative", () => {
        const rect = getRect("event-target")
        const targetX = rect.x + 50
        const targetY = rect.y + 30

        pointerSequence([{ type: "down", x: targetX, y: targetY }], { flush: "layout" })
        advanceFrames(1)

        const eventX = parseInt(getText("event-x") ?? "0", 10)
        const eventY = parseInt(getText("event-y") ?? "0", 10)

        // Allow small tolerance for rounding
        expect(Math.abs(eventX - targetX)).toBeLessThan(2)
        expect(Math.abs(eventY - targetY)).toBeLessThan(2)
    })

    test("offset coordinates (offsetX, offsetY) are element-relative", () => {
        const rect = getRect("event-target")
        const targetX = rect.x + 50
        const targetY = rect.y + 30

        pointerSequence([{ type: "down", x: targetX, y: targetY }], { flush: "layout" })
        advanceFrames(1)

        const offsetX = parseInt(getText("event-offset-x") ?? "0", 10)
        const offsetY = parseInt(getText("event-offset-y") ?? "0", 10)

        // Offset should be relative to element's top-left
        // Allow tolerance for padding/border calculations
        expect(Math.abs(offsetX - 50)).toBeLessThan(5)
        expect(Math.abs(offsetY - 30)).toBeLessThan(5)
    })

    test("nested element receives correct offset coordinates", () => {
        const innerRect = getRect("inner-element")
        const targetX = innerRect.x + 20
        const targetY = innerRect.y + 15

        pointerSequence([{ type: "down", x: targetX, y: targetY }], { flush: "layout" })
        advanceFrames(1)

        const offsetX = parseInt(getText("event-offset-x") ?? "0", 10)
        const offsetY = parseInt(getText("event-offset-y") ?? "0", 10)

        // Offset should be relative to inner element
        expect(Math.abs(offsetX - 20)).toBeLessThan(5)
        expect(Math.abs(offsetY - 15)).toBeLessThan(5)
    })

    test("container coordinates (containerX, containerY) are handler-element-relative", () => {
        const rect = getRect("event-target")
        const targetX = rect.x + 50
        const targetY = rect.y + 30

        pointerSequence([{ type: "down", x: targetX, y: targetY }], { flush: "layout" })
        advanceFrames(1)

        const containerX = parseInt(getText("event-container-x") ?? "0", 10)
        const containerY = parseInt(getText("event-container-y") ?? "0", 10)

        // Container coordinates should be relative to the handler element (event-target)
        // This should match offset coordinates when the target and handler are the same element
        expect(Math.abs(containerX - 50)).toBeLessThan(5)
        expect(Math.abs(containerY - 30)).toBeLessThan(5)
    })
})

describe("Pointer Events - Modifiers", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("shiftKey is detected correctly", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, modifiers: magerie.Modifier.Shift }], { flush: "layout" })
        advanceFrames(1)

        const shiftState = getText("modifier-shift")
        expect(shiftState).toBe("true")
    })

    test("ctrlKey is detected correctly", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, modifiers: magerie.Modifier.Ctrl }], { flush: "layout" })
        advanceFrames(1)

        const ctrlState = getText("modifier-ctrl")
        expect(ctrlState).toBe("true")
    })

    test("altKey is detected correctly", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, modifiers: magerie.Modifier.Alt }], { flush: "layout" })
        advanceFrames(1)

        const altState = getText("modifier-alt")
        expect(altState).toBe("true")
    })

    test("metaKey is detected correctly", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, modifiers: magerie.Modifier.Meta }], { flush: "none" })   // bare Meta: this test reads the Meta key itself
        magerie.flushLayout()
        advanceFrames(1)

        const metaState = getText("modifier-meta")
        expect(metaState).toBe("true")
    })

    test("multiple modifiers work together", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // bare Meta: this test reads the Meta key itself, with Shift
        const modifiers = magerie.Modifier.Shift | magerie.Modifier.Meta
        pointerSequence([{ type: "down", x, y, modifiers }], { flush: "layout" })
        advanceFrames(1)

        const shiftState = getText("modifier-shift")
        const metaState = getText("modifier-meta")

        expect(shiftState).toBe("true")
        expect(metaState).toBe("true")
    })

    test("no modifiers when none specified", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const shiftState = getText("modifier-shift")
        const ctrlState = getText("modifier-ctrl")
        const altState = getText("modifier-alt")
        const metaState = getText("modifier-meta")

        expect(shiftState).toBe("false")
        expect(ctrlState).toBe("false")
        expect(altState).toBe("false")
        expect(metaState).toBe("false")
    })
})

describe("Pointer Events - Button", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("left button (0) is default", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const button = parseInt(getText("event-button") ?? "-1", 10)
        expect(button).toBe(0)
    })

    test("right button (2) can be specified", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, button: 2 }], { flush: "layout" })
        advanceFrames(1)

        const button = parseInt(getText("event-button") ?? "-1", 10)
        expect(button).toBe(2)
    })

    test("middle button (1) can be specified", () => {
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y, button: 1 }], { flush: "layout" })
        advanceFrames(1)

        const button = parseInt(getText("event-button") ?? "-1", 10)
        expect(button).toBe(1)
    })
})

describe("Pointer Events - Event Counting", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("multiple down events increment count", () => {
        const initialCount = parseInt(getText("down-count") ?? "0", 10)
        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })

        advanceFrames(1)

        const newCount = parseInt(getText("down-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 2)
    })

    test("down and up events fire in sequence", () => {
        const initialDownCount = parseInt(getText("down-count") ?? "0", 10)
        const initialUpCount = parseInt(getText("up-count") ?? "0", 10)

        const rect = getRect("event-target")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Simulate click (down + up)
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const newDownCount = parseInt(getText("down-count") ?? "0", 10)
        const newUpCount = parseInt(getText("up-count") ?? "0", 10)

        expect(newDownCount).toBe(initialDownCount + 1)
        expect(newUpCount).toBe(initialUpCount + 1)
    })
})

// The stopPropagation closure is now shared per-context (#377). It mutates
// only the event object it is invoked on, so its effect must not bleed from
// one event to the next. This pins that isolation: a regression to a truly
// shared _stopped flag would leave event 2's parent handler silenced.
describe("Pointer Events - shared stopPropagation isolation (#377)", () => {
    let parentDowns = 0
    let childStops = true

    function StopPropHarness() {
        return (
            <View
                testID="sp-parent"
                style={{ position: "absolute", left: 40, top: 40, width: 200, height: 200, backgroundColor: "#101820" }}
                onPointerDown={() => { parentDowns++ }}
            >
                <View
                    testID="sp-child"
                    style={{ position: "absolute", left: 40, top: 40, width: 100, height: 100, backgroundColor: "#22cc55" }}
                    onPointerDown={(e: PointerEvent) => { if (childStops) e.stopPropagation() }}
                />
            </View>
        )
    }

    test("stopPropagation affects only the event it was called on", () => {
        parentDowns = 0
        mountTestHarness(<StopPropHarness />)
        advanceFrames(2)

        const r = getRect("sp-child")
        const x = r.x + r.width / 2
        const y = r.y + r.height / 2

        // Event 1: child stops propagation -> parent must NOT receive it.
        childStops = true
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)
        expect(parentDowns).toBe(0)

        // Event 2: child does NOT stop -> parent MUST receive it. Proves the
        // shared closure's _stopped did not carry over from event 1.
        childStops = false
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)
        expect(parentDowns).toBe(1)
    })
})
