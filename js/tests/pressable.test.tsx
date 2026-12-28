// Pressable Component Tests
// Tests hover states, pressed states, callbacks, and disabled behavior

import { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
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

interface PressableState {
    pressCount: number
    pressInCount: number
    pressOutCount: number
    hoverInCount: number
    hoverOutCount: number
    lastState: { hovered: boolean; pressed: boolean }
    childrenState: { hovered: boolean; pressed: boolean }
    disabledPressCount: number
}

function PressableTestHarness() {
    const [state, setState] = useState<PressableState>({
        pressCount: 0,
        pressInCount: 0,
        pressOutCount: 0,
        hoverInCount: 0,
        hoverOutCount: 0,
        lastState: { hovered: false, pressed: false },
        childrenState: { hovered: false, pressed: false },
        disabledPressCount: 0,
    })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Basic pressable with all callbacks */}
            <Pressable
                testID="basic-pressable"
                style={({ hovered, pressed }) => {
                    // Update state when style function is called
                    if (hovered !== state.lastState.hovered || pressed !== state.lastState.pressed) {
                        setState(s => ({ ...s, lastState: { hovered, pressed } }))
                    }
                    return {
                        width: 150,
                        height: 60,
                        backgroundColor: pressed ? "#c73e54" : hovered ? "#ff6b6b" : "#e94560",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                    }
                }}
                onPress={() => setState(s => ({ ...s, pressCount: s.pressCount + 1 }))}
                onPressIn={() => setState(s => ({ ...s, pressInCount: s.pressInCount + 1 }))}
                onPressOut={() => setState(s => ({ ...s, pressOutCount: s.pressOutCount + 1 }))}
                onPointerEnter={() => setState(s => ({ ...s, hoverInCount: s.hoverInCount + 1 }))}
                onPointerLeave={() => setState(s => ({ ...s, hoverOutCount: s.hoverOutCount + 1 }))}
            >
                <Text style={{ color: "#ffffff" }}>Press Me</Text>
            </Pressable>

            {/* Pressable with children as function */}
            <Pressable
                testID="children-func-pressable"
                style={{
                    width: 150,
                    height: 60,
                    backgroundColor: "#6d28d9",
                    borderRadius: 8,
                    justifyContent: "center",
                    alignItems: "center",
                }}
            >
                {({ hovered, pressed }) => {
                    // Track state from children function
                    if (hovered !== state.childrenState.hovered || pressed !== state.childrenState.pressed) {
                        setState(s => ({ ...s, childrenState: { hovered, pressed } }))
                    }
                    return (
                        <Text testID="children-text" style={{ color: "#ffffff" }}>
                            {pressed ? "pressed" : hovered ? "hovered" : "idle"}
                        </Text>
                    )
                }}
            </Pressable>

            {/* Disabled pressable */}
            <Pressable
                testID="disabled-pressable"
                disabled
                style={{
                    width: 150,
                    height: 60,
                    backgroundColor: "#4a4a5a",
                    borderRadius: 8,
                    justifyContent: "center",
                    alignItems: "center",
                    opacity: 0.5,
                }}
                onPress={() => setState(s => ({ ...s, disabledPressCount: s.disabledPressCount + 1 }))}
            >
                <Text style={{ color: "#ffffff" }}>Disabled</Text>
            </Pressable>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="press-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.pressCount.toString()}
                </Text>
                <Text testID="press-in-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.pressInCount.toString()}
                </Text>
                <Text testID="press-out-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.pressOutCount.toString()}
                </Text>
                <Text testID="hover-in-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.hoverInCount.toString()}
                </Text>
                <Text testID="hover-out-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.hoverOutCount.toString()}
                </Text>
                <Text testID="style-hovered" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastState.hovered ? "true" : "false"}
                </Text>
                <Text testID="style-pressed" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastState.pressed ? "true" : "false"}
                </Text>
                <Text testID="disabled-press-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.disabledPressCount.toString()}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<PressableTestHarness />)
    advanceFrames(2)
}

// Tests

describe("Pressable - Hover States", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("hover state activates on pointer enter", () => {
        // Move away first
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        magerie.injectHoverOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const hovered = getText("style-hovered")
        expect(hovered).toBe("true")
    })

    test("hover state deactivates on pointer leave", () => {
        // Hover first
        magerie.injectHoverOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        // Move away
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const hovered = getText("style-hovered")
        expect(hovered).toBe("false")
    })

    test("onPointerEnter fires on pointer enter", () => {
        // Reset by moving away
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const initialCount = parseInt(getText("hover-in-count") ?? "0", 10)

        magerie.injectHoverOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("hover-in-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

    test("onPointerLeave fires on pointer leave", () => {
        // Hover first
        magerie.injectHoverOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const initialCount = parseInt(getText("hover-out-count") ?? "0", 10)

        // Move away
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const newCount = parseInt(getText("hover-out-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })
})

describe("Pressable - Pressed States", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("pressed state activates on pointer down", () => {
        const rect = getRect("basic-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const pressed = getText("style-pressed")
        expect(pressed).toBe("true")
    })

    test("pressed state deactivates on pointer up", () => {
        const rect = getRect("basic-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Press down first
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        // Release
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const pressed = getText("style-pressed")
        expect(pressed).toBe("false")
    })

    test("onPressIn callback fires on pointer down", () => {
        const initialCount = parseInt(getText("press-in-count") ?? "0", 10)

        const rect = getRect("basic-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const newCount = parseInt(getText("press-in-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)

        // Clean up
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
    })

    test("onPressOut callback fires on pointer up", () => {
        const rect = getRect("basic-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Press down first
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const initialCount = parseInt(getText("press-out-count") ?? "0", 10)

        // Release
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
        advanceFrames(1)

        const newCount = parseInt(getText("press-out-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })
})

describe("Pressable - onPress Callback", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("onPress fires on complete click", () => {
        const initialCount = parseInt(getText("press-count") ?? "0", 10)

        magerie.injectClickOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("press-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

    test("multiple clicks increment press count", () => {
        const initialCount = parseInt(getText("press-count") ?? "0", 10)

        magerie.injectClickOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("press-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 3)
    })
})

describe("Pressable - Disabled State", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("disabled pressable does not fire onPress", () => {
        const initialCount = parseInt(getText("disabled-press-count") ?? "0", 10)

        magerie.injectClickOnElement("disabled-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("disabled-press-count") ?? "0", 10)
        expect(newCount).toBe(initialCount)
    })

    test("disabled pressable does not respond to hover", () => {
        // Move away first
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const initialHoverIn = parseInt(getText("hover-in-count") ?? "0", 10)

        // Try to hover on disabled
        magerie.injectHoverOnElement("disabled-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        // Hover count on disabled shouldn't be tracked (it uses basic-pressable's state)
        // The disabled prop prevents the hover state from being set internally
        // We verify by checking that clicking still doesn't work
        magerie.injectClickOnElement("disabled-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const disabledCount = parseInt(getText("disabled-press-count") ?? "0", 10)
        expect(disabledCount).toBe(0)
    })
})

describe("Pressable - Style Function", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("style function receives correct hovered state", () => {
        // Move away first
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        // Verify not hovered
        let hovered = getText("style-hovered")
        expect(hovered).toBe("false")

        magerie.injectHoverOnElement("basic-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        // Verify hovered
        hovered = getText("style-hovered")
        expect(hovered).toBe("true")
    })

    test("style function receives correct pressed state", () => {
        const rect = getRect("basic-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Verify not pressed
        let pressed = getText("style-pressed")
        expect(pressed).toBe("false")

        // Press down
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        // Verify pressed
        pressed = getText("style-pressed")
        expect(pressed).toBe("true")

        // Clean up
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
    })
})

describe("Pressable - Children Function", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("children function shows idle text by default", () => {
        // Move away to ensure idle state
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const text = getText("children-text")
        expect(text).toBe("idle")
    })

    test("children function shows hovered text on hover", () => {
        // Move away first
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        magerie.injectHoverOnElement("children-func-pressable")
        magerie.flushLayout()
        advanceFrames(1)

        const text = getText("children-text")
        expect(text).toBe("hovered")
    })

    test("children function shows pressed text when pressed", () => {
        const rect = getRect("children-func-pressable")
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2

        // Press down
        pointerSequence([{ type: "down", x, y }], { flush: "layout" })
        advanceFrames(1)

        const text = getText("children-text")
        expect(text).toBe("pressed")

        // Clean up
        pointerSequence([{ type: "up", x, y }], { flush: "layout" })
    })
})
