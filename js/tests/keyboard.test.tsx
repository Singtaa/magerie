// Keyboard Event Tests
// Tests the keyboard event system: key events, codes, modifiers

import { useState } from "react"
import { View, Text } from "magerie-react"
import type { KeyboardEvent } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getText,
} from "./framework"

// Test Harness Component

interface KeyboardState {
    lastKeyDownKey: string
    lastKeyDownCode: string
    lastKeyUpKey: string
    lastKeyUpCode: string
    keyDownCount: number
    keyUpCount: number
    modifiers: {
        shift: boolean
        ctrl: boolean
        alt: boolean
        meta: boolean
    }
    keySequence: string[]
}

function KeyboardEventsHarness() {
    const [state, setState] = useState<KeyboardState>({
        lastKeyDownKey: "none",
        lastKeyDownCode: "none",
        lastKeyUpKey: "none",
        lastKeyUpCode: "none",
        keyDownCount: 0,
        keyUpCount: 0,
        modifiers: { shift: false, ctrl: false, alt: false, meta: false },
        keySequence: [],
    })

    const handleKeyDown = (e: KeyboardEvent) => {
        setState(s => ({
            ...s,
            lastKeyDownKey: e.key,
            lastKeyDownCode: e.code,
            keyDownCount: s.keyDownCount + 1,
            modifiers: {
                shift: e.shiftKey,
                ctrl: e.ctrlKey,
                alt: e.altKey,
                meta: e.metaKey,
            },
            keySequence: [...s.keySequence, `down:${e.key}`],
        }))
    }

    const handleKeyUp = (e: KeyboardEvent) => {
        setState(s => ({
            ...s,
            lastKeyUpKey: e.key,
            lastKeyUpCode: e.code,
            keyUpCount: s.keyUpCount + 1,
            keySequence: [...s.keySequence, `up:${e.key}`],
        }))
    }

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Key event target */}
            <View
                testID="key-target"
                style={{
                    width: 200,
                    height: 100,
                    backgroundColor: "#2a4a6a",
                    borderRadius: 8,
                }}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
            >
                <Text style={{ color: "#ffffff", padding: 10 }}>Key Target</Text>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="key-down-key" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastKeyDownKey}
                </Text>
                <Text testID="key-down-code" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastKeyDownCode}
                </Text>
                <Text testID="key-up-key" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastKeyUpKey}
                </Text>
                <Text testID="key-up-code" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastKeyUpCode}
                </Text>
                <Text testID="key-down-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.keyDownCount.toString()}
                </Text>
                <Text testID="key-up-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.keyUpCount.toString()}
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
                <Text testID="key-sequence" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.keySequence.join(",")}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<KeyboardEventsHarness />)
    advanceFrames(2)
}

// One edge per call; injectKey sends both.
function keyEdge(type: "down" | "up", key: string, code: string) {
    magerie.injectKeyboardEvent(type, key, code)
    magerie.flushLayout()
    advanceFrames(1)
}

// Tests

describe("Keyboard Events - Key Down", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("onKeyDown fires on the press with its key and code", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        keyEdge("down", "a", "KeyA")

        expect(getText("key-down-key")).toBe("a")
        expect(getText("key-down-code")).toBe("KeyA")
        expect(getText("key-down-count")).toBe("1")
        expect(getText("key-up-count")).toBe("0")
    })

    test("onKeyDown does not fire on the release", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        keyEdge("down", "x", "KeyX")
        keyEdge("up", "x", "KeyX")

        expect(getText("key-up-count")).toBe("1")
        expect(getText("key-down-count")).toBe("1")
    })

    test("special keys have correct key values", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("Enter", "Enter")
        magerie.flushLayout()
        advanceFrames(1)

        const key = getText("key-down-key")
        expect(key).toBe("Enter")
    })

    test("arrow keys work correctly", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("ArrowDown", "ArrowDown")
        magerie.flushLayout()
        advanceFrames(1)

        const key = getText("key-down-key")
        const code = getText("key-down-code")

        expect(key).toBe("ArrowDown")
        expect(code).toBe("ArrowDown")
    })
})

describe("Keyboard Events - Key Up", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("onKeyUp waits for the release, then fires with its key and code", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        keyEdge("down", "c", "KeyC")
        expect(getText("key-down-key")).toBe("c")
        expect(getText("key-up-count")).toBe("0")
        expect(getText("key-up-key")).toBe("none")

        keyEdge("up", "c", "KeyC")
        expect(getText("key-up-key")).toBe("c")
        expect(getText("key-up-code")).toBe("KeyC")
        expect(getText("key-up-count")).toBe("1")
    })

    test("each release fires onKeyUp once", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        keyEdge("down", "y", "KeyY")
        keyEdge("up", "y", "KeyY")
        keyEdge("down", "d", "KeyD")
        keyEdge("up", "d", "KeyD")

        expect(getText("key-down-count")).toBe("2")
        expect(getText("key-up-count")).toBe("2")
        expect(getText("key-up-code")).toBe("KeyD")
    })
})

describe("Keyboard Events - Modifiers", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("shiftKey is detected correctly", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("A", "KeyA", { modifiers: magerie.Modifier.Shift })
        magerie.flushLayout()
        advanceFrames(1)

        const shiftState = getText("modifier-shift")
        expect(shiftState).toBe("true")
    })

    test("ctrlKey is detected correctly", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("c", "KeyC", { modifiers: magerie.Modifier.Ctrl })
        magerie.flushLayout()
        advanceFrames(1)

        const ctrlState = getText("modifier-ctrl")
        expect(ctrlState).toBe("true")
    })

    test("altKey is detected correctly", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("a", "KeyA", { modifiers: magerie.Modifier.Alt })
        magerie.flushLayout()
        advanceFrames(1)

        const altState = getText("modifier-alt")
        expect(altState).toBe("true")
    })

    test("metaKey is detected correctly", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("a", "KeyA", { modifiers: magerie.Modifier.Meta })   // bare Meta: this test reads the Meta key itself
        magerie.flushLayout()
        advanceFrames(1)

        const metaState = getText("modifier-meta")
        expect(metaState).toBe("true")
    })

    test("multiple modifiers work together", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        const modifiers = magerie.Modifier.Ctrl | magerie.Modifier.Shift
        magerie.injectKey("A", "KeyA", { modifiers })
        magerie.flushLayout()
        advanceFrames(1)

        const shiftState = getText("modifier-shift")
        const ctrlState = getText("modifier-ctrl")

        expect(shiftState).toBe("true")
        expect(ctrlState).toBe("true")
    })

    test("no modifiers when none specified", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("z", "KeyZ")
        magerie.flushLayout()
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

describe("Keyboard Events - Key Codes", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("letter keys have correct codes", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("m", "KeyM")
        magerie.flushLayout()
        advanceFrames(1)

        const code = getText("key-down-code")
        expect(code).toBe("KeyM")
    })

    test("number keys have correct codes", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("5", "Digit5")
        magerie.flushLayout()
        advanceFrames(1)

        const key = getText("key-down-key")
        const code = getText("key-down-code")

        expect(key).toBe("5")
        expect(code).toBe("Digit5")
    })

})

describe("Keyboard Events - Event Sequence", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("key down fires before key up", () => {
        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        keyEdge("down", "q", "KeyQ")
        expect(getText("key-sequence")).toBe("down:q")

        keyEdge("up", "q", "KeyQ")
        expect(getText("key-sequence")).toBe("down:q,up:q")
    })

    test("multiple key presses accumulate", () => {
        const initialDownCount = parseInt(getText("key-down-count") ?? "0", 10)

        magerie.setFocusByTestId("key-target")
        magerie.flushLayout()

        magerie.injectKey("a", "KeyA")
        magerie.flushLayout()

        magerie.injectKey("b", "KeyB")
        magerie.flushLayout()

        magerie.injectKey("c", "KeyC")
        magerie.flushLayout()
        advanceFrames(1)

        const newDownCount = parseInt(getText("key-down-count") ?? "0", 10)
        expect(newDownCount).toBe(initialDownCount + 3)
    })
})
