// Gesture fidelity (#922 M15): what a test injects is what a person's hand
// would send. A right-button drag holds the right button, a hover keeps its
// modifiers, a held key repeats, typing sends one key per character (Shift
// where the US layout needs it), a file lands where it was dropped, a pen
// sample keeps its pen fields, and gesture() can let time pass between moves.

import { View, TextInput } from "magerie-react"
import { useState } from "react"
import { defaultTheme } from "../src/theme"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    flushAll,
    getRect,
    getText,
    pointerSequence,
    pressKey,
    type,
    gesture,
    drag,
    fileDropAt,
} from "./framework"

interface Seen {
    kind: string
    buttons: number
    pointerType: string
    pressure: number
    tiltX: number
    timestamp: number
    shiftKey: boolean
    x: number
}

const seen: Seen[] = []
const keys: Array<{ key: string; code: string; shift: boolean; repeat: boolean }> = []

function record(kind: string) {
    return (e: { buttons: number; pointerType: string; pressure: number; tiltX: number; timestamp: number; shiftKey: boolean; x: number }) => {
        seen.push({ kind, buttons: e.buttons, pointerType: e.pointerType, pressure: e.pressure, tiltX: e.tiltX, timestamp: e.timestamp, shiftKey: e.shiftKey, x: e.x })
    }
}

function Harness() {
    const [text, setText] = useState("")
    return (
        <View testID="gf-root" style={{ flex: 1, padding: 20, gap: 12 }}>
            <View
                testID="gf-pad"
                style={{ width: 200, height: 80, backgroundColor: defaultTheme.colors.surface }}
                onPointerDown={record("down")}
                onPointerMove={record("move")}
                onPointerUp={record("up")}
            />
            <View
                testID="gf-keys"
                style={{ width: 120, height: 30 }}
                onKeyDown={(e: { key: string; code: string; shiftKey: boolean; repeat: boolean }) => keys.push({ key: e.key, code: e.code, shift: e.shiftKey, repeat: e.repeat })}
            />
            <TextInput testID="gf-input" value={text} onChangeText={setText} style={{ width: 240, height: 30 }} />
        </View>
    )
}

function padCentre(): { x: number; y: number } {
    const r = getRect("gf-pad")
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

const ofKind = (kind: string) => seen.filter(s => s.kind === kind)

describe("gesture fidelity: buttons (#922 M15)", () => {
    beforeEach(() => {
        seen.length = 0
        mountTestHarness(<Harness />)
        flushAll()
    })

    test("a right-button drag holds the right button on its down and moves", () => {
        magerie.injectDragOnElement("gf-pad", 40, 0, { button: 2, steps: 3 })
        flushAll()
        // Liveness: the drag reached the pad.
        expect(ofKind("move").length).toBe(3)
        expect(ofKind("down").map(s => s.buttons)).toEqual([2])
        expect(ofKind("move").map(s => s.buttons)).toEqual([2, 2, 2])
        expect(ofKind("up").map(s => s.buttons)).toEqual([0])
    })

    test("a raw right-button down and move hold the right button", () => {
        const { x, y } = padCentre()
        magerie.injectPointerEvent("down", x, y, { button: 2 })
        magerie.injectPointerEvent("move", x + 5, y, { button: 2 })
        magerie.injectPointerEvent("up", x + 5, y, { button: 2 })
        flushAll()
        expect(seen.map(s => `${s.kind} ${s.buttons}`)).toEqual(["down 2", "move 2", "up 0"])
    })

    test("a middle click holds the middle button", () => {
        magerie.injectClickOnElement("gf-pad", { button: 1 })
        flushAll()
        expect(ofKind("down").map(s => s.buttons)).toEqual([4])
    })

    test("a left drag still holds the left button", () => {
        magerie.injectDragOnElement("gf-pad", 20, 0, { steps: 2 })
        flushAll()
        expect(ofKind("move").map(s => s.buttons)).toEqual([1, 1])
    })
})

describe("gesture fidelity: hover and keys (#922 M15)", () => {
    beforeEach(() => {
        seen.length = 0
        keys.length = 0
        mountTestHarness(<Harness />)
        flushAll()
    })

    test("a hover keeps its modifiers", () => {
        magerie.injectHoverOnElement("gf-pad", { modifiers: magerie.Modifier.Shift })
        flushAll()
        expect(ofKind("move").map(s => s.shiftKey)).toEqual([true])
        expect(ofKind("move").map(s => s.buttons)).toEqual([0])
    })

    test("a held key repeats: one down, then repeats, then the up", () => {
        magerie.setFocusByTestId("gf-keys")
        pressKey("a", "KeyA", 0, { repeat: 3 })
        expect(keys.map(k => `${k.key} ${k.repeat}`)).toEqual(["a false", "a true", "a true", "a true"])
    })

    test("typing sends one key per character, with Shift where the layout needs it", () => {
        magerie.setFocusByTestId("gf-keys")
        magerie.injectType("a!Ü€")
        flushAll()
        expect(keys).toEqual([
            { key: "a", code: "KeyA", shift: false, repeat: false },
            { key: "!", code: "Digit1", shift: true, repeat: false },
            { key: "Ü", code: "Unidentified", shift: false, repeat: false },
            { key: "€", code: "Unidentified", shift: false, repeat: false },
        ])
    })

    test("any text types whole into a text input", () => {
        type("gf-input", "Ünïcode !@# 日本")
        expect(getText("gf-input")).toBe("Ünïcode !@# 日本")
    })
})

describe("gesture fidelity: drops, pen fields, gesture() (#922 M15)", () => {
    beforeEach(() => {
        seen.length = 0
        mountTestHarness(<Harness />)
        flushAll()
    })

    test("a file drop lands at the point given", () => {
        const drops: Array<{ files: string[]; x: number; y: number }> = []
        magerie.registerFileDrop((files, x, y) => drops.push({ files, x, y }))
        try {
            fileDropAt(37, 51, ["/tmp/a.png"])
        } finally {
            magerie.registerFileDrop(null)
        }
        expect(drops).toEqual([{ files: ["/tmp/a.png"], x: 37, y: 51 }])
    })

    test("pointerSequence keeps the pen's fields", () => {
        const { x, y } = padCentre()
        pointerSequence([
            { type: "down", x, y, pointerType: "pen", pressure: 0.3, timestamp: 5 },
            { type: "move", x: x + 4, y, pointerType: "pen", pressure: 0.6, tiltX: 0.25, timestamp: 5.01 },
            { type: "up", x: x + 4, y, pointerType: "pen", pressure: 0, timestamp: 5.02 },
        ])
        expect(seen.map(s => s.pointerType)).toEqual(["pen", "pen", "pen"])
        // Pressure is a float32 natively (PointerEvent.h).
        expect(seen.map(s => s.pressure)).toEqual([0.3, 0.6, 0].map(Math.fround))
        expect(seen[1].tiltX).toBe(0.25)
        expect(seen.map(s => s.timestamp)).toEqual([5, 5.01, 5.02])
    })

    test("gesture() moves a pen in steps with its pressure", () => {
        const { x, y } = padCentre()
        gesture({ pointer: "pen" }).down(x, y, { pressure: 0.4 }).moveTo(x + 30, y, { steps: 3 }).up().run()
        expect(seen.map(s => s.kind)).toEqual(["down", "move", "move", "move", "up"])
        expect(seen.map(s => s.pointerType)).toEqual(["pen", "pen", "pen", "pen", "pen"])
        expect(ofKind("move").map(s => Math.round(s.x - x))).toEqual([10, 20, 30])
        expect(ofKind("move").map(s => s.pressure)).toEqual([0.4, 0.4, 0.4].map(Math.fround))
    })

    test("gesture() with a right button holds it", () => {
        const { x, y } = padCentre()
        gesture({ button: 2 }).down(x, y).moveTo(x + 10, y, { steps: 2 }).up().run()
        expect(seen.map(s => `${s.kind} ${s.buttons}`)).toEqual(["down 2", "move 2", "move 2", "up 0"])
    })

    test("gesture() lets time pass between moves when it has a frame time", () => {
        const { x, y } = padCentre()
        let fired = false
        // Two moves at 16 ms a frame pass 32 ms: a 30 ms timer fires inside.
        const timer = setTimeout(() => { fired = true }, 30)
        try {
            gesture({ frameMs: 16 }).down(x, y).moveTo(x + 20, y, { steps: 2 }).up().run()
            expect(ofKind("move").length).toBe(2)
            expect(fired).toBe(true)
        } finally {
            clearTimeout(timer)
        }
    })

    test("without a frame time no time passes inside the gesture", () => {
        const { x, y } = padCentre()
        let fired = false
        const timer = setTimeout(() => { fired = true }, 30)
        try {
            gesture().down(x, y).moveTo(x + 20, y, { steps: 2 }).up().run()
            expect(fired).toBe(false)
            // Liveness: the gesture ran.
            expect(ofKind("move").length).toBe(2)
        } finally {
            clearTimeout(timer)
        }
    })

    test("drag() lets a frame pass between samples (#922 M15c)", () => {
        let fired = false
        // Ten moves at 16 ms a frame pass 160 ms: a 100 ms timer fires inside.
        const timer = setTimeout(() => { fired = true }, 100)
        try {
            drag("gf-pad", 50, 0, { steps: 10 })
            // Liveness: the drag reached the pad.
            expect(ofKind("move").length).toBe(10)
            expect(fired).toBe(true)
        } finally {
            clearTimeout(timer)
        }
    })

    test("drag() with frameMs: null is a burst: no time passes", () => {
        let fired = false
        const timer = setTimeout(() => { fired = true }, 100)
        try {
            drag("gf-pad", 50, 0, { steps: 10, frameMs: null })
            expect(ofKind("move").length).toBe(10)
            expect(fired).toBe(false)
        } finally {
            clearTimeout(timer)
        }
    })
})
