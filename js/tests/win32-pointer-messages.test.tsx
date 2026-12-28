// #767: raw Win32 pointer, focus and key messages -> the board, through the
// REAL WindowProc (WinMain.cpp).
//
// injectPointerEvent / injectPointerCaptureLoss / injectKey hand App a
// ready-made event, so they cannot see what WinMain does with the OS messages.
// _sendNativeMessageForTests delivers the messages themselves. A pen cannot be
// sent that way (a WM_POINTER* message carries only a pointer id, and WinMain
// reads the sample from the OS), so under --test WinMain serves a fake pen for
// pointer id 0x767, programmed with WM_MAGERIE_TEST_INPUT, and that message
// also sets the thread's key state so a held Ctrl / Alt / Shift reads as held.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe (message 0), so the suite skips.

import { useState } from "react"
import { View } from "magerie-react"
import type { KeyboardEvent, PointerEvent } from "magerie-react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, flushAll } from "./framework"
import { getRect, getText } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import { parseKeyboardEvent, buildShortcutString, normalizeShortcut } from "../src/keybindings"

const WM_KILLFOCUS = 0x0008
const WM_KEYDOWN = 0x0100
const WM_KEYUP = 0x0101
const WM_CHAR = 0x0102
const WM_MOUSEMOVE = 0x0200
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const WM_CAPTURECHANGED = 0x0215
const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247
const WM_POINTERLEAVE = 0x024A
const MK_LBUTTON = 0x0001

// WinMain.cpp, "Test-only input (#767)".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_FAIL_NEXT_READ = 4
const TEST_KEY_STATE = 5
const TEST_PEN_ID = 0x767
const OTHER_POINTER_ID = 0x55

const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_SPACE = 0x20
const VK_B = 0x42
const VK_OEM_4 = 0xDB

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

function testInput(op: number, lParam = 0): void {
    send(WM_MAGERIE_TEST_INPUT, op, lParam)
}

/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}

/** One pen message whose only sample(s) are `points` (logical client px). */
function pen(msg: number, points: Array<[number, number]>): void {
    testInput(TEST_PEN_FRAME)
    for (const [x, y] of points) testInput(TEST_PEN_SAMPLE, (Math.round(y) << 16) | Math.round(x))
    send(msg, TEST_PEN_ID, 0)
}

function keyLParam(scanCode: number, up: boolean): number {
    return up ? (0xC0000001 | (scanCode << 16)) >>> 0 : (1 | (scanCode << 16))
}

function setKey(vk: number, down: boolean): void {
    testInput(TEST_KEY_STATE, vk | (down ? 0x100 : 0))
}

function resetInput(): void {
    if (canSend) testInput(TEST_INPUT_RESET)
}

// Pointer log: every pointer event the board root receives, in order.

let pointerLog: string[] = []
/** The press acts as a paint stroke: it sets low-latency input on its down
 *  and clears it on its up, as usePainting does. The history replays only
 *  under it (#965). */
let strokeGate = false

function PointerLog() {
    const log = (kind: string) => (e: PointerEvent) => {
        pointerLog.push(`${kind}:${e.pointerType}:${Math.round(e.x)},${Math.round(e.y)}`)
    }
    const down = (e: PointerEvent) => {
        if (strokeGate) magerie.window.setLowLatencyInput(true)
        log("down")(e)
    }
    const up = (e: PointerEvent) => {
        log("up")(e)
        if (strokeGate) magerie.window.setLowLatencyInput(false)
    }
    return (
        <View testID="pointer-log" style={{ flex: 1 }}
            onPointerDown={down} onPointerMove={log("move")} onPointerUp={up} />
    )
}

function kinds(prefix: string): string[] {
    return pointerLog.filter(l => l.startsWith(prefix))
}

describeIf(canSend, "Win32 pen messages reach the board (#767)", () => {
    afterEach(() => {
        resetInput()
        strokeGate = false
        magerie.window.setLowLatencyInput(false)
    })
    beforeEach(() => {
        pointerLog = []
        mountTestHarness(<PointerLog />)
        advanceFrames(1)
    })

    test("liveness: a fake pen stroke arrives as pen down, move, up", () => {
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 100]])
        pen(WM_POINTERUPDATE, [[140, 110]])
        pen(WM_POINTERUP, [[140, 110]])
        expect(pointerLog).toEqual(["down:pen:100,100", "move:pen:140,110", "up:pen:140,110"])
    })

    test("W1: a pen Up whose sample cannot be read still ends the stroke, at the last sample", () => {
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 100]])
        pen(WM_POINTERUPDATE, [[150, 120]])
        testInput(TEST_PEN_FAIL_NEXT_READ)
        pen(WM_POINTERUP, [[150, 120]])
        expect(kinds("down")).toEqual(["down:pen:100,100"])
        expect(kinds("up")).toEqual(["up:pen:150,120"])
    })

    test("W2: in a stroke the coalesced history is replayed; hovering, only the newest sample", () => {
        const four: Array<[number, number]> = [[110, 100], [120, 100], [130, 100], [140, 100]]
        strokeGate = true
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 100]])
        pen(WM_POINTERUPDATE, four)
        pen(WM_POINTERUP, [[140, 100]])
        // Liveness: in contact every sample is a move.
        expect(kinds("move")).toEqual(["move:pen:110,100", "move:pen:120,100", "move:pen:130,100", "move:pen:140,100"])

        pointerLog = []
        testInput(TEST_PEN_CONTACT, 0)
        pen(WM_POINTERUPDATE, four.map(([x, y]) => [x, y + 50] as [number, number]))
        expect(kinds("move")).toEqual(["move:pen:140,150"])
    })

    test("#965: in contact but not a stroke (a slider drag), only the newest sample, as the mouse and the Mac", () => {
        const four: Array<[number, number]> = [[110, 100], [120, 100], [130, 100], [140, 100]]
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 100]])
        pen(WM_POINTERUPDATE, four)
        pen(WM_POINTERUPDATE, four.map(([x, y]) => [x + 40, y] as [number, number]))
        pen(WM_POINTERUP, [[180, 100]])
        // Liveness: the press is a drag, each message moves it to its newest sample.
        expect(kinds("down")).toEqual(["down:pen:100,100"])
        expect(kinds("move")).toEqual(["move:pen:140,100", "move:pen:180,100"])
        expect(kinds("up")).toEqual(["up:pen:180,100"])
    })

    test("#909: a history longer than the cap replays its newest samples in order, and nothing past the buffer", () => {
        // WinMain's kPenHistoryCap. The fake pen reports the TOTAL count, as
        // GetPointerPenInfoHistory does, so a loop over the returned count
        // reads past its buffer.
        const cap = 256
        const line: Array<[number, number]> = []
        for (let i = 0; i < cap + 44; i++) line.push([101 + i * 2, 200 + (i % 3)])
        strokeGate = true
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 200]])
        pen(WM_POINTERUPDATE, line)
        pen(WM_POINTERUP, [line[line.length - 1]])
        expect(kinds("move")).toEqual(line.slice(-cap).map(([x, y]) => `move:pen:${x},${y}`))
    })

    test("W3: another pointer leaving does not end the pen's contact; the mouse stays swallowed", () => {
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, [[100, 100]])
        expect(kinds("down")).toEqual(["down:pen:100,100"])

        // A palm or touch contact lifts mid-stroke, then its synthesized mouse
        // press arrives.
        send(WM_POINTERLEAVE, OTHER_POINTER_ID, 0)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(300, 300))
        send(WM_LBUTTONUP, 0, mouseLParam(300, 300))
        expect(kinds("down")).toEqual(["down:pen:100,100"])

        // The pen's own leave still ends the contact (the failsafe for a lost
        // pen-up): the mouse is live again.
        send(WM_POINTERLEAVE, TEST_PEN_ID, 0)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(300, 300))
        send(WM_LBUTTONUP, 0, mouseLParam(300, 300))
        expect(kinds("down")).toEqual(["down:pen:100,100", "down:mouse:300,300"])
    })
}, { platformGated: magerie.platform !== "windows" })

// Finding 3 on Windows: a stroke whose capture is lost ends there, and the
// board hovers again. The real WM_CAPTURECHANGED / WM_KILLFOCUS, not
// injectPointerCaptureLoss.

function createImageTestGraph(): Graph {
    // Large, so a hover far from the stroke still lands on the canvas, where
    // the ring is drawn. Square, as the 1024² canvas is: a wide node
    // letterboxes it, and a press in the margin paints nothing.
    const img = createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 620, height: 620 })
    return { nodes: [img], connections: [] }
}

// Radius 70: a 140 px ring, past the 128 px hardware-cursor ceiling, so the
// ring is an element whose position the test can read.
const RED: BrushSettings = { size: 70, color: { r: 255, g: 0, b: 0 }, opacity: 1.0, spacing: 0.05, blendMode: "normal" }

function BoardHarness() {
    const [graph] = useState(createImageTestGraph)
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph initialGraph={graph} toolMode="brush" brushSettings={RED} />
        </View>
    )
}

/** Red pixels on the canvas's middle row, within [from, to) of its width. */
function redColumns(from: number, to: number): number {
    const ids = JSON.parse((magerie.findElementByTestId("debug-native-canvas-ids") as unknown as { getText(): string }).getText() || "{}") as Record<string, string>
    if (!ids["img1"]) return -1
    const px = magerie.gpu!.readbackTexture(magerie.canvas!.get(ids["img1"])!.compositeTextureId())!
    const row = Math.round(px.height / 2)
    let n = 0
    for (let x = Math.round(px.width * from); x < Math.round(px.width * to); x++) {
        const i = (row * px.width + x) * 4
        if (px.data[i + 1] < 100 && Math.max(px.data[i], px.data[i + 2]) > 150) n++
    }
    return n
}

function ringCenter(): { x: number; y: number } | null {
    const el = magerie.findElementByTestId("brush-cursor")
    if (!el) return null
    const r = getRect("brush-cursor")
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describeIf(canSend, "Win32: a stroke ends when the window loses capture or focus (#767 finding 3)", () => {
    // Each test presses and ends the stroke by a loss, with no button up: lift
    // the button, as a real one rises, so the window is left as the test found
    // it (#1281: the press's mouse capture outlived the file).
    afterEach(() => {
        send(WM_LBUTTONUP, 0, mouseLParam(0, 0))
        resetInput()
    })
    beforeEach(() => {
        mountTestHarness(<BoardHarness />)
        advanceFrames(2)
    })

    for (const [name, msg] of [["WM_CAPTURECHANGED", WM_CAPTURECHANGED], ["WM_KILLFOCUS", WM_KILLFOCUS]] as const) {
        test(`${name} mid-stroke: the paint so far is kept, and the hover after it paints nothing`, () => {
            const node = getRect("node-img1")
            const y = node.y + node.height / 2
            send(WM_MOUSEMOVE, 0, mouseLParam(node.x + 20, y))
            send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(node.x + 20, y))
            send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(node.x + 40, y))
            flushAll()
            magerie.forceRender()
            // Liveness: the stroke is live and the right of the canvas is
            // unpainted. (A live stroke is not in the composite yet, so what
            // it painted is read after the loss.)
            expect(getText("debug-brush-stroking")).toBe("true")
            expect(redColumns(0.75, 1)).toBe(0)

            send(msg, 0, 0)
            flushAll()
            advanceFrames(2)
            send(WM_MOUSEMOVE, 0, mouseLParam(node.x + node.width - 10, y))
            flushAll()
            magerie.forceRender()
            advanceFrames(2)
            expect(getText("debug-brush-stroking")).toBe("false")
            expect(magerie.findElementByTestId("brush-cursor")).not.toBe(undefined)
            expect(redColumns(0.75, 1)).toBe(0)
            expect(redColumns(0, 0.3)).toBeGreaterThan(0)
        })
    }

    test("a long hover jump right after the loss is not held back as a stroke spike", () => {
        const node = getRect("node-img1")
        const y = node.y + 20
        send(WM_MOUSEMOVE, 0, mouseLParam(node.x + 20, y))
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(node.x + 20, y))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(node.x + 40, y))
        // Straight on, with no frame between: the jump below is ~800 px, corner
        // to corner, in a few milliseconds, which a live stroke's spike filter
        // holds back.
        send(WM_CAPTURECHANGED, 0, 0)
        const far = { x: node.x + node.width - 30, y: node.y + node.height - 30 }
        send(WM_MOUSEMOVE, 0, mouseLParam(far.x, far.y))
        flushAll()
        magerie.forceRender()
        advanceFrames(2)
        // The ring shows mid-stroke too (#911), so the stroke flag is what
        // says the loss ended it.
        expect(getText("debug-brush-stroking")).toBe("false")
        const ring = ringCenter()
        expect(ring).not.toBe(null)
        expect(Math.abs(ring!.x - far.x)).toBeLessThan(3)
        expect(Math.abs(ring!.y - far.y)).toBeLessThan(3)
    })
}, { platformGated: magerie.platform !== "windows" })

// Keys: what a shortcut sees for the bracket keys, held keys at focus loss.

let keyLog: string[] = []

function KeyLog() {
    // kind:key|code|held modifiers (C, A, S)|the shortcut the matcher reads
    const log = (kind: string) => (e: KeyboardEvent) => {
        const mods = `${e.ctrlKey ? "C" : ""}${e.altKey ? "A" : ""}${e.shiftKey ? "S" : ""}`
        keyLog.push(`${kind}:${e.key}|${e.code}|${mods}|${buildShortcutString(parseKeyboardEvent(e))}`)
    }
    return (
        <View testID="key-log" focusable={true} style={{ flex: 1 }}
            onKeyDown={log("down")} onKeyUp={log("up")} />
    )
}

const SC_8 = 0x09
const SC_B = 0x30
const SC_OEM_4 = 0x1A
const SC_SPACE = 0x39
const SC_Q = 0x10
const SC_MINUS = 0x0C
const VK_A = 0x41

describeIf(canSend, "Win32 key messages: brackets and held keys (#767)", () => {
    afterEach(resetInput)
    beforeEach(() => {
        keyLog = []
        mountTestHarness(<KeyLog />)
        magerie.setFocusByTestId("key-log")
        advanceFrames(1)
    })

    test("W5: [ goes down and comes up as the same key, with its physical code", () => {
        send(WM_KEYDOWN, VK_OEM_4, keyLParam(SC_OEM_4, false))
        send(WM_CHAR, "[".charCodeAt(0), keyLParam(SC_OEM_4, false))
        send(WM_KEYUP, VK_OEM_4, keyLParam(SC_OEM_4, true))
        expect(keyLog).toEqual([
            `down:[|BracketLeft||${normalizeShortcut("[")}`,
            `up:[|BracketLeft||${normalizeShortcut("[")}`,
        ])
    })

    test("the code names the key's place, as on the Mac: AZERTY's A key, where US has Q, is KeyQ", () => {
        send(WM_KEYDOWN, VK_A, keyLParam(SC_Q, false))
        send(WM_CHAR, "a".charCodeAt(0), keyLParam(SC_Q, false))
        send(WM_KEYUP, VK_A, keyLParam(SC_Q, true))
        // The letter still follows the layout: the shortcut is A.
        expect(keyLog[0]).toBe(`down:a|KeyQ||${normalizeShortcut("A")}`)
    })

    test("German ß, where US has the minus key, is Minus, though its virtual key is OEM_4", () => {
        send(WM_KEYDOWN, VK_OEM_4, keyLParam(SC_MINUS, false))
        send(WM_CHAR, "ß".charCodeAt(0), keyLParam(SC_MINUS, false))
        send(WM_KEYUP, VK_OEM_4, keyLParam(SC_MINUS, true))
        expect(keyLog[0].startsWith("down:ß|Minus|")).toBe(true)
    })

    test("W6: Shift+[ is the shortcut Shift+[, as on the Mac, not Shift+{", () => {
        setKey(VK_SHIFT, true)
        send(WM_KEYDOWN, VK_OEM_4, keyLParam(SC_OEM_4, false))
        send(WM_CHAR, "{".charCodeAt(0), keyLParam(SC_OEM_4, false))
        send(WM_KEYUP, VK_OEM_4, keyLParam(SC_OEM_4, true))
        setKey(VK_SHIFT, false)
        expect(keyLog[0]).toBe(`down:{|BracketLeft|S|${normalizeShortcut("Shift+[")}`)
    })

    test("W4: the [ that AltGr types (Ctrl+Alt to Windows) is the bare [ shortcut", () => {
        // German layout: AltGr+8 types "[". TranslateMessage turns the
        // keydown into this WM_CHAR with Ctrl and Alt held. The keydown
        // itself is left out: whether it types a character depends on the
        // installed layout, and this box runs US English.
        setKey(VK_CONTROL, true)
        setKey(VK_MENU, true)
        send(WM_CHAR, "[".charCodeAt(0), keyLParam(SC_8, false))
        setKey(VK_MENU, false)
        setKey(VK_CONTROL, false)
        expect(keyLog).toEqual([`down:[|||${normalizeShortcut("[")}`])
    })

    test("W4 liveness: a Ctrl+Alt chord that types nothing stays a chord", () => {
        // B: no common AltGr layout types anything on it.
        setKey(VK_CONTROL, true)
        setKey(VK_MENU, true)
        send(WM_KEYDOWN, VK_B, keyLParam(SC_B, false))
        send(WM_KEYUP, VK_B, keyLParam(SC_B, true))
        setKey(VK_MENU, false)
        setKey(VK_CONTROL, false)
        expect(keyLog.length).toBe(2)
        expect(keyLog[0].startsWith("down:b|KeyB|CA|")).toBe(true)
    })

    test("W7: a key still down when the window loses focus is released", () => {
        send(WM_KEYDOWN, VK_SPACE, keyLParam(SC_SPACE, false))
        send(WM_CHAR, 0x20, keyLParam(SC_SPACE, false))
        expect(keyLog.length).toBe(1)
        send(WM_KILLFOCUS, 0, 0)
        expect(keyLog).toEqual([
            `down: |Space||${normalizeShortcut("Space")}`,
            `up: |Space||${normalizeShortcut("Space")}`,
        ])
    })
}, { platformGated: magerie.platform !== "windows" })
