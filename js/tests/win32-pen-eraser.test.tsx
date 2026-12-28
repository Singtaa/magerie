// #899: a pen's eraser end on Windows, through the REAL WindowProc
// (WinMain.cpp, WintabInput.cpp).
//
// Windows Ink marks the flipped-over pen in POINTER_PEN_INFO.penFlags
// (PEN_FLAG_INVERTED hovering, PEN_FLAG_ERASER in contact); Wintab marks it in
// each packet's status (TPS_INVERT). WM_MAGERIE_TEST_INPUT sets those on the
// fake pen and the fake Wintab context, so the mapping itself runs here.
//
// Win32 only: the Mac's native-message sender refuses the Win32 probe (message 0), so the suite skips.

import { useRef, useState } from "react"
import { View, Text } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, flushAll, getText, pointerSequence } from "./framework"
import { usePenEraserEnd } from "../src/app"
import type { ActiveTool } from "../src/document"

const WM_POINTERUPDATE = 0x0245
const WM_POINTERDOWN = 0x0246
const WM_POINTERUP = 0x0247

// WintabInput.h: the context's messages and the fake context's handle.
const WT_PACKET = 0x7FF0
const WT_PROXIMITY = 0x7FF5
const FAKE_CONTEXT = 0x898

// WinMain.cpp, "Test-only input".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_ID = 0x767
const TEST_WINTAB_OPEN = 9
const TEST_WINTAB_BUTTONS = 11
const TEST_WINTAB_PACKET = 13
const TEST_WINTAB_LEAVE = 14
const TEST_PEN_FLAGS = 16
const TEST_WINTAB_INVERTED = 17

// winuser.h POINTER_PEN_INFO.penFlags.
const PEN_FLAG_INVERTED = 0x2
const PEN_FLAG_ERASER = 0x4

const TIP = 1

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

function testInput(op: number, lParam = 0): void {
    send(WM_MAGERIE_TEST_INPUT, op, lParam)
}

/** One Windows Ink message with one sample at logical client (x, y). */
function inkSample(msg: number, x: number, y: number): void {
    testInput(TEST_PEN_FRAME)
    testInput(TEST_PEN_SAMPLE, (y << 16) | x)
    send(msg, TEST_PEN_ID, 0)
}

let serial = 1

function wintabPacket(x: number, y: number): void {
    testInput(TEST_WINTAB_PACKET, (y << 16) | x)
    send(WT_PACKET, serial++, FAKE_CONTEXT)
}

type Seen = { kind: string; type: string; eraser: boolean }
let seen: Seen[] = []
let flips: boolean[] = []

function PointerLog() {
    const log = (kind: string) => (e: PointerEvent) => {
        seen.push({ kind, type: e.pointerType, eraser: e.eraser })
    }
    return (
        <View testID="win-eraser-log" style={{ flex: 1 }}
            onPointerDown={log("down")} onPointerMove={log("move")} onPointerUp={log("up")} />
    )
}

function events(): string[] {
    return seen.map(s => `${s.kind}:${s.type}:${s.eraser}`)
}

function resetPenEnd(): void {
    magerie.onPenEndChange(null)
    pointerSequence([{ type: "move", x: 1, y: 1, pressure: 0, eraser: false, tiltX: 0 }], { flush: "none" })
}

describeIf(canSend, "Win32: the pen's eraser end (#899)", () => {
    afterEach(() => {
        if (canSend) testInput(TEST_INPUT_RESET)
        resetPenEnd()
    })
    beforeEach(() => {
        resetPenEnd()
        seen = []
        flips = []
        mountTestHarness(<PointerLog />)
        advanceFrames(1)
        magerie.onPenEndChange(eraser => { flips.push(eraser) })
    })

    test("Windows Ink: an inverted pen hovers and draws as the eraser end; the tip is the tip", () => {
        testInput(TEST_PEN_CONTACT, 0)
        testInput(TEST_PEN_FLAGS, PEN_FLAG_INVERTED)
        inkSample(WM_POINTERUPDATE, 100, 100)
        testInput(TEST_PEN_CONTACT, 1)
        testInput(TEST_PEN_FLAGS, PEN_FLAG_INVERTED | PEN_FLAG_ERASER)
        inkSample(WM_POINTERDOWN, 100, 100)
        inkSample(WM_POINTERUPDATE, 120, 100)
        inkSample(WM_POINTERUP, 120, 100)
        testInput(TEST_PEN_CONTACT, 0)
        testInput(TEST_PEN_FLAGS, 0)
        inkSample(WM_POINTERUPDATE, 130, 100)
        expect(events()).toEqual([
            "move:pen:true", "down:pen:true", "move:pen:true", "up:pen:true", "move:pen:false",
        ])
        expect(flips).toEqual([true, false])
    })

    test("Windows Ink: the eraser button alone (in contact, not inverted) is the eraser end too", () => {
        testInput(TEST_PEN_CONTACT, 1)
        testInput(TEST_PEN_FLAGS, PEN_FLAG_ERASER)
        inkSample(WM_POINTERDOWN, 100, 100)
        inkSample(WM_POINTERUP, 100, 100)
        expect(events()).toEqual(["down:pen:true", "up:pen:true"])
    })

    test("Wintab: an inverted cursor's packets are the eraser end, hovering and in contact", () => {
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        testInput(TEST_WINTAB_INVERTED, 1)
        wintabPacket(100, 100)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        wintabPacket(110, 100)
        testInput(TEST_WINTAB_BUTTONS, 0)
        wintabPacket(110, 100)
        // Flipped back to the tip: the pen leaves and comes back.
        send(WT_PROXIMITY, FAKE_CONTEXT, 0)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        testInput(TEST_WINTAB_INVERTED, 0)
        wintabPacket(120, 100)
        expect(events()).toEqual(["move:pen:true", "down:pen:true", "up:pen:true", "move:pen:false"])
        expect(flips).toEqual([true, false])
    })

    // A pen's end changes only when it leaves and comes back, so the end is
    // decided on the first packet in range: a driver's TPS_INVERT bit that
    // flickers or sticks mid-hover or mid-stroke changes nothing until then.
    test("Wintab: the end is the first packet's in range; a flickering bit after it changes nothing", () => {
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        testInput(TEST_WINTAB_INVERTED, 0)
        wintabPacket(100, 100)
        for (let i = 1; i <= 4; i++) {
            testInput(TEST_WINTAB_INVERTED, i % 2)
            wintabPacket(100 + i * 10, 100)
        }
        testInput(TEST_WINTAB_BUTTONS, TIP)
        for (let i = 0; i < 4; i++) {
            testInput(TEST_WINTAB_INVERTED, i % 2)
            wintabPacket(150 + i * 10, 100)
        }
        testInput(TEST_WINTAB_BUTTONS, 0)
        testInput(TEST_WINTAB_INVERTED, 1)
        wintabPacket(190, 100)
        expect(new Set(seen.map(e => e.eraser))).toEqual(new Set([false]))
        expect(flips).toEqual([])
        // Liveness: out of range and back on the eraser end, it flips.
        send(WT_PROXIMITY, FAKE_CONTEXT, 0)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        wintabPacket(200, 100)
        expect(flips).toEqual([true])
        expect(seen[seen.length - 1].eraser).toBe(true)
    })

    test("Wintab: a packet that reports leaving ends the end too; the next pen in decides afresh", () => {
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
        testInput(TEST_WINTAB_INVERTED, 0)
        wintabPacket(100, 100)
        testInput(TEST_WINTAB_LEAVE)
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        testInput(TEST_WINTAB_INVERTED, 1)
        wintabPacket(110, 100)
        expect(flips).toEqual([true])
    })
}, { platformGated: magerie.platform !== "windows" })

// The tool, as App wires usePenEraserEnd (index.tsx): the ref follows the
// render. Under Wintab, each time the pen leaves and comes back on
// its other end, the tool follows.
function ToolProbe() {
    const [tool, setTool] = useState<ActiveTool>("brush")
    const toolRef = useRef(tool)
    toolRef.current = tool
    const canEraseRef = useRef(true)
    usePenEraserEnd({ activeToolRef: toolRef, setActiveTool: setTool, canEraseRef })
    return (
        <View testID="win-eraser-tool-surface" style={{ flex: 1 }}>
            <Text testID="win-eraser-tool">{tool}</Text>
        </View>
    )
}

describeIf(canSend, "Win32: a Wintab pen flipped between its ends switches the tool each time (#899)", () => {
    afterEach(() => {
        if (canSend) testInput(TEST_INPUT_RESET)
        resetPenEnd()
    })
    beforeEach(() => {
        resetPenEnd()
        mountTestHarness(<ToolProbe />)
        advanceFrames(1)
        testInput(TEST_WINTAB_OPEN)
        send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
    })

    for (const stroke of [false, true]) {
        test(stroke ? "with a stroke on each end" : "hovering", () => {
            const tools: string[] = []
            for (let i = 0; i <= 6; i++) {
                // Each flip: the pen leaves and comes back on its other end.
                if (i > 0) {
                    send(WT_PROXIMITY, FAKE_CONTEXT, 0)
                    send(WT_PROXIMITY, FAKE_CONTEXT, 0x10001)
                }
                testInput(TEST_WINTAB_INVERTED, i % 2)
                wintabPacket(100 + i * 10, 100)
                if (stroke) {
                    testInput(TEST_WINTAB_BUTTONS, TIP)
                    wintabPacket(105 + i * 10, 110)
                    testInput(TEST_WINTAB_BUTTONS, 0)
                    wintabPacket(105 + i * 10, 110)
                }
                flushAll()
                tools.push(getText("win-eraser-tool"))
            }
            testInput(TEST_WINTAB_INVERTED, 0)
            expect(tools).toEqual(["brush", "eraser", "brush", "eraser", "brush", "eraser", "brush"])
        })
    }
}, { platformGated: magerie.platform !== "windows" })
