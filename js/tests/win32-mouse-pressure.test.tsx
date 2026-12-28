// #861: a plain mouse paints at pressure 1 on Windows, as it does on the Mac
// (NSEvent.pressure is 1.0 for a mouse button held down). WinMain used to give
// every Win32 mouse message 0.5, so a pressure-mapped brush painted a mouse
// stroke at half size on Windows only. A pen that reports no pressure while in
// contact is the same device class: it paints at 1 too, and hovering it reads 0.
//
// injectPointerEvent hands App a ready-made event and never reaches
// BuildPointerEvent, so this drives the REAL WindowProc with
// _sendNativeMessageForTests (mouse) and WinMain's fake pen (pointer id 0x767,
// programmed with WM_MAGERIE_TEST_INPUT). Pattern: win32-pointer-messages.test.tsx.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe (message 0), so the suite skips.

import { View } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames } from "./framework"

const WM_MOUSEMOVE = 0x0200
const WM_LBUTTONDOWN = 0x0201
const WM_LBUTTONUP = 0x0202
const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247
const MK_LBUTTON = 0x0001

// WinMain.cpp, "Test-only input (#767)".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_PRESSURE = 8
const TEST_PEN_HAS_PRESSURE = 19
const TEST_PEN_ID = 0x767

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

/** One pen message whose only sample is (x, y), logical client px. */
function pen(msg: number, x: number, y: number): void {
    testInput(TEST_PEN_FRAME)
    testInput(TEST_PEN_SAMPLE, (Math.round(y) << 16) | Math.round(x))
    send(msg, TEST_PEN_ID, 0)
}

type Seen = { kind: string; type: string; pressure: number; injected: boolean }
let seen: Seen[] = []

function PressureLog() {
    const log = (kind: string) => (e: PointerEvent) => {
        seen.push({ kind, type: e.pointerType, pressure: e.pressure, injected: e.injected === true })
    }
    return (
        <View testID="pressure-log" style={{ flex: 1 }}
            onPointerDown={log("down")} onPointerMove={log("move")} onPointerUp={log("up")} />
    )
}

describeIf(canSend, "a device with no pressure paints at pressure 1 on Windows (#861)", () => {
    afterEach(() => { if (canSend) testInput(TEST_INPUT_RESET) })
    beforeEach(() => {
        seen = []
        mountTestHarness(<PressureLog />)
        advanceFrames(1)
    })

    test("a plain mouse stroke through the WindowProc: the down and every held move are pressure 1", () => {
        send(WM_MOUSEMOVE, 0, mouseLParam(100, 100))
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(100, 100))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(140, 110))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(180, 120))
        send(WM_LBUTTONUP, 0, mouseLParam(180, 120))

        // Liveness: one real mouse down, from the OS path, not an injection.
        const downs = seen.filter(s => s.kind === "down")
        expect(downs.map(s => `${s.type}:${s.injected ? "injected" : "os"}`)).toEqual(["mouse:os"])
        const down = seen.indexOf(downs[0])
        const up = seen.findIndex(s => s.kind === "up")
        const stroke = seen.slice(down, up)
        expect(stroke.length).toBe(3)
        expect(stroke.map(s => s.pressure)).toEqual([1, 1, 1])
    })

    test("a pen that reports no pressure: pressure 1 in contact, 0 hovering", () => {
        testInput(TEST_PEN_HAS_PRESSURE, 0)
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, 100, 100)
        pen(WM_POINTERUPDATE, 140, 110)
        pen(WM_POINTERUP, 140, 110)
        testInput(TEST_PEN_CONTACT, 0)
        pen(WM_POINTERUPDATE, 160, 120)

        // Liveness: the stroke and the hover arrived as pen events.
        expect(seen.map(s => `${s.kind}:${s.type}`)).toEqual(["down:pen", "move:pen", "up:pen", "move:pen"])
        expect(seen.slice(0, 2).map(s => s.pressure)).toEqual([1, 1])
        expect(seen[3].pressure).toBe(0)
    })

    test("a pen with real pressure keeps it (512 of 1024 is 0.5, 256 is 0.25)", () => {
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, 100, 100)
        testInput(TEST_PEN_PRESSURE, 256)
        pen(WM_POINTERUPDATE, 140, 110)
        pen(WM_POINTERUP, 140, 110)

        expect(seen.map(s => `${s.kind}:${s.type}`)).toEqual(["down:pen", "move:pen", "up:pen"])
        expect(seen.slice(0, 2).map(s => s.pressure)).toEqual([0.5, 0.25])
    })

    // Windows Ink sends an in-contact 0 as the tip lifts. Read as "no
    // pressure" it was 1.0: a full dab at the end of a faded stroke.
    test("a pressure pen's in-contact 0 is 0, not a full-pressure dab", () => {
        testInput(TEST_PEN_CONTACT, 1)
        pen(WM_POINTERDOWN, 100, 100)
        testInput(TEST_PEN_PRESSURE, 0)
        pen(WM_POINTERUPDATE, 140, 110)
        pen(WM_POINTERUP, 140, 110)

        expect(seen.map(s => `${s.kind}:${s.type}`)).toEqual(["down:pen", "move:pen", "up:pen"])
        expect(seen.slice(0, 2).map(s => s.pressure)).toEqual([0.5, 0])
    })
}, { platformGated: magerie.platform !== "windows" })
