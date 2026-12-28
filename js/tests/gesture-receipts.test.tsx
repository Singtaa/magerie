// Gesture receipts (#922 H6): a click, drag, hover, scroll or drop that lands
// on something else throws, naming what it hit; typing and keys say whether
// anything took them.

import { useState } from "react"
import { View, Text, TextInput, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getText,
    click,
    drag,
    hover,
    type,
    pressKey,
    pressReceipt,
    getTextInputElement,
} from "./framework"

function Harness() {
    const [presses, setPresses] = useState(0)
    const [keys, setKeys] = useState("")
    const [text, setText] = useState("")
    return (
        <View testID="gr-root" style={{ flex: 1, padding: 20, gap: 12 }}>
            <Pressable testID="gr-open" onPress={() => setPresses(p => p + 1)} style={{ width: 120, height: 40 }}>
                <Text testID="gr-open-label">Open</Text>
            </Pressable>
            <View style={{ width: 120, height: 40 }}>
                <Pressable testID="gr-covered" onPress={() => setPresses(p => p + 1)} style={{ width: 120, height: 40 }} />
                <View testID="gr-cover" style={{ position: "absolute", left: 0, top: 0, width: 120, height: 40 }} />
            </View>
            <Pressable testID="gr-container" onPress={() => setPresses(p => p + 1)} style={{ width: 120, height: 40 }}>
                <View testID="gr-click-through" style={{ width: 60, height: 20, pointerEvents: "none" }} />
            </Pressable>
            <View testID="gr-keys" onKeyDown={(e) => setKeys(k => k + e.key)} style={{ width: 120, height: 40 }} />
            <View testID="gr-deaf" style={{ width: 120, height: 40 }} />
            <TextInput testID="gr-input" value={text} onChangeText={setText} style={{ width: 200, height: 30 }} />
            <Text testID="gr-presses">{String(presses)}</Text>
            <Text testID="gr-keys-seen">{keys}</Text>
        </View>
    )
}

describe("gesture receipts", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
        magerie.setFocusByTestId("gr-root")
    })

    test("a click that reaches the element returns true and presses", () => {
        expect(pressReceipt("gr-open").reachedTarget).toBe(true)
        expect(click("gr-open")).toBe(true)
        expect(getText("gr-presses")).toBe("1")
    })

    test("a click on a covered element throws, naming the cover", () => {
        const receipt = pressReceipt("gr-covered")
        expect(receipt.reachedTarget).toBe(false)
        expect(receipt.landedOn).toBe("gr-cover")
        expect(() => click("gr-covered")).toThrow('click("gr-covered") landed on "gr-cover"')
        expect(() => drag("gr-covered", 10, 0)).toThrow('drag("gr-covered") landed on "gr-cover"')
        expect(() => hover("gr-covered")).toThrow('hover("gr-covered") landed on "gr-cover"')
        expect(getText("gr-presses")).toBe("0")
    })

    test("allowMiss presses anyway and returns false", () => {
        expect(click("gr-covered", { allowMiss: true })).toBe(false)
        expect(getText("gr-presses")).toBe("0")
    })

    test("a click-through element reaches the container that handles it", () => {
        expect(pressReceipt("gr-click-through").landedOn).toBe("gr-container")
        expect(click("gr-click-through")).toBe(true)
        expect(getText("gr-presses")).toBe("1")
    })

    test("a click on a missing testID throws with the registered ones", () => {
        expect(() => click("gr-nope")).toThrow('Element with testID "gr-nope" not found')
    })

    test("typing into a text input lands; into an element nothing listens on, throws", () => {
        type("gr-input", "hi")
        expect(getTextInputElement("gr-input").getText()).toBe("hi")
        expect(() => type("gr-deaf", "x")).toThrow("some keys reached nothing")
    })

    test("pressKey says whether anything took the key", () => {
        magerie.setFocusByTestId("gr-keys")
        expect(pressKey("q", "KeyQ", undefined, { expectTaken: true })).toBe(true)
        expect(getText("gr-keys-seen")).toBe("q")
        expect(magerie.injectKey("w", "KeyW")).toEqual({ to: "element", testId: "gr-keys" })
        magerie.setFocusByTestId("gr-deaf")
        expect(pressKey("q", "KeyQ")).toBe(false)
        expect(() => pressKey("q", "KeyQ", undefined, { expectTaken: true })).toThrow("nothing took it")
    })
})
