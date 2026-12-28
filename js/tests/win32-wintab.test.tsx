// #898: a Wintab pen (the tablet driver's "Windows Ink" off) paints as a pen,
// with pressure, through the REAL WindowProc (WinMain.cpp, WintabInput.cpp).
//
// With Windows Ink off a driver sends the pen as Wintab packets plus
// synthesized mouse messages. Under --test WinMain never loads the real
// wintab32.dll; WM_MAGERIE_TEST_INPUT opens a fake context and queues packets
// (screen positions in the context's units, as a driver reports them), and
// the suite delivers WT_PACKET / WT_PROXIMITY itself, so the decode, the
// mouse swallow and the Windows Ink latch all run as they do on a real box.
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
const TEST_WINTAB_PRESSURE = 10
const TEST_WINTAB_BUTTONS = 11
const TEST_WINTAB_TILT = 12
const TEST_WINTAB_PACKET = 13
const TEST_WINTAB_LEAVE = 14
const TEST_WINTAB_AGE = 15

const TIP = 1
const BARREL = 2

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

function testInput(op: number, lParam = 0): void {
    send(WM_MAGERIE_TEST_INPUT, op, lParam)
}

let serial = 1

/** Queue one packet per point (logical client px) at the current buttons. */
function queue(points: Array<[number, number]>): void {
    for (const [x, y] of points) testInput(TEST_WINTAB_PACKET, (Math.round(y) << 16) | Math.round(x))
}

/** Queue one packet per point and deliver them with one WT_PACKET, as a
 *  driver coalesces a burst. */
function packets(points: Array<[number, number]>): void {
    queue(points)
    send(WT_PACKET, serial++, FAKE_CONTEXT)
}

function proximity(entering: boolean): void {
    send(WT_PROXIMITY, FAKE_CONTEXT, entering ? 0x10001 : 0)
}

/** Client PHYSICAL pixels, as a mouse message's lParam carries them. */
function mouseLParam(x: number, y: number): number {
    const dpr = magerie.getDevicePixelRatio()
    return ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF)
}

type Seen = { kind: string; type: string; x: number; y: number; button: number; pressure: number; tiltX: number; tiltY: number }
let seen: Seen[] = []
/** The press acts as a paint stroke: it sets low-latency input on its down
 *  and clears it on its up, as usePainting does. Every packet in contact is
 *  a move only under it (#965). */
let strokeGate = false

function PointerLog() {
    const log = (kind: string) => (e: PointerEvent) => {
        seen.push({ kind, type: e.pointerType, x: Math.round(e.x), y: Math.round(e.y), button: e.button, pressure: e.pressure, tiltX: e.tiltX, tiltY: e.tiltY })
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
        <View testID="wintab-log" style={{ flex: 1 }}
            onPointerDown={down} onPointerMove={log("move")} onPointerUp={up} />
    )
}

function events(): string[] {
    return seen.map(s => `${s.kind}:${s.type}:${s.x},${s.y}`)
}

describeIf(canSend, "Win32: a Wintab pen paints as a pen (#898)", () => {
    afterEach(() => {
        if (canSend) testInput(TEST_INPUT_RESET)
        strokeGate = false
        magerie.window.setLowLatencyInput(false)
    })
    beforeEach(() => {
        seen = []
        mountTestHarness(<PointerLog />)
        advanceFrames(1)
        testInput(TEST_WINTAB_OPEN)
    })

    test("hover, tip down, move and tip up arrive as pen events with the packet's pressure", () => {
        proximity(true)
        packets([[100, 100]])
        testInput(TEST_WINTAB_BUTTONS, TIP)
        testInput(TEST_WINTAB_PRESSURE, 1023)
        packets([[110, 100]])
        testInput(TEST_WINTAB_PRESSURE, 256)
        packets([[150, 120]])
        testInput(TEST_WINTAB_BUTTONS, 0)
        testInput(TEST_WINTAB_PRESSURE, 0)
        packets([[150, 120]])

        expect(events()).toEqual(["move:pen:100,100", "down:pen:110,100", "move:pen:150,120", "up:pen:150,120"])
        expect(seen[0].pressure).toBe(0)
        expect(seen[1].pressure).toBe(1)
        expect(seen[2].pressure).toBeCloseTo(256 / 1023, 4)
        expect(seen[1].button).toBe(0)
    })

    test("a burst in a stroke replays every packet; hovering, only the newest", () => {
        const four: Array<[number, number]> = [[110, 100], [120, 100], [130, 100], [140, 100]]
        strokeGate = true
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100]])
        packets(four)
        testInput(TEST_WINTAB_BUTTONS, 0)
        packets([[140, 100]])
        expect(events()).toEqual(["down:pen:100,100", "move:pen:110,100", "move:pen:120,100", "move:pen:130,100", "move:pen:140,100", "up:pen:140,100"])

        seen = []
        packets(four.map(([x, y]) => [x, y + 50] as [number, number]))
        expect(events()).toEqual(["move:pen:140,150"])
    })

    test("#965: the burst a stroke's own down is in replays every packet after it", () => {
        // The down's dispatch sets the gate, so it is read per packet.
        strokeGate = true
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100], [110, 100], [120, 100], [130, 100]])
        testInput(TEST_WINTAB_BUTTONS, 0)
        packets([[130, 100]])
        expect(events()).toEqual(["down:pen:100,100", "move:pen:110,100", "move:pen:120,100", "move:pen:130,100", "up:pen:130,100"])
    })

    test("#965: in contact but not a stroke (a slider drag), each run's newest packet, and the last before a lift or a leave", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100], [105, 100]])
        packets([[110, 100], [120, 100], [130, 100]])
        // One burst: two moves, then the lift.
        queue([[140, 100], [150, 100]])
        testInput(TEST_WINTAB_BUTTONS, 0)
        packets([[160, 100]])
        expect(events()).toEqual(["down:pen:100,100", "move:pen:105,100", "move:pen:130,100", "move:pen:150,100", "up:pen:160,100"])

        // A leave inside a burst: the drag ends where the pen was.
        seen = []
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[200, 100]])
        queue([[210, 100], [220, 100]])
        testInput(TEST_WINTAB_LEAVE)
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        expect(events()).toEqual(["down:pen:200,100", "move:pen:220,100", "up:pen:220,100"])
    })

    test("the driver's mouse messages are swallowed while the pen is in range, and come back when it leaves", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100]])
        // The driver's synthesized press and drag for the same contact.
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(100, 100))
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(120, 100))
        packets([[120, 100]])
        send(WM_LBUTTONUP, 0, mouseLParam(120, 100))
        testInput(TEST_WINTAB_BUTTONS, 0)
        packets([[120, 100]])
        send(WM_MOUSEMOVE, 0, mouseLParam(130, 100))
        expect(events()).toEqual(["down:pen:100,100", "move:pen:120,100", "up:pen:120,100"])

        // The pen leaves: a real mouse works again.
        proximity(false)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(300, 300))
        send(WM_LBUTTONUP, 0, mouseLParam(300, 300))
        expect(events().slice(3)).toEqual(["down:mouse:300,300", "up:mouse:300,300"])
    })

    test("a mouse message after the quiet window is another device: the stroke ends at its last sample", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100]])
        packets([[140, 110]])
        // Inside the window the mouse is still the pen's.
        testInput(TEST_WINTAB_AGE, 100)
        send(WM_MOUSEMOVE, MK_LBUTTON, mouseLParam(400, 400))
        expect(events()).toEqual(["down:pen:100,100", "move:pen:140,110"])

        // Past it (no packet for 300 ms, no proximity-out): the pen let go.
        testInput(TEST_WINTAB_AGE, 200)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(400, 400))
        send(WM_LBUTTONUP, 0, mouseLParam(400, 400))
        expect(events()).toEqual(["down:pen:100,100", "move:pen:140,110", "up:pen:140,110", "down:mouse:400,400", "up:mouse:400,400"])
    })

    test("a packet that reports leaving mid-stroke ends the stroke at its last sample", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100]])
        packets([[150, 120]])
        testInput(TEST_WINTAB_LEAVE)
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        expect(events()).toEqual(["down:pen:100,100", "move:pen:150,120", "up:pen:150,120"])

        // Out of range: the mouse is live.
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(300, 300))
        expect(events().slice(3)).toEqual(["down:mouse:300,300"])
        send(WM_LBUTTONUP, 0, mouseLParam(300, 300))
    })

    test("a barrel button held at contact makes it a right-button press", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP | BARREL)
        packets([[100, 100]])
        testInput(TEST_WINTAB_BUTTONS, 0)
        packets([[100, 100]])
        expect(events()).toEqual(["down:pen:100,100", "up:pen:100,100"])
        expect(seen.map(s => s.button)).toEqual([2, 2])
    })

    test("tilt: altitude and azimuth become the normalized lean vector", () => {
        proximity(true)
        // Leaning 45 degrees toward the right (azimuth 90).
        testInput(TEST_WINTAB_TILT, 900 | (450 << 16))
        packets([[100, 100]])
        // Upright.
        testInput(TEST_WINTAB_TILT, 0 | (900 << 16))
        packets([[110, 100]])
        expect(events()).toEqual(["move:pen:100,100", "move:pen:110,100"])
        expect(seen[0].tiltX).toBeCloseTo(Math.SQRT1_2, 3)
        expect(Math.abs(seen[0].tiltY)).toBeLessThan(1e-3)
        expect(Math.hypot(seen[1].tiltX, seen[1].tiltY)).toBeLessThan(1e-3)
    })

    test("Windows Ink wins: a WM_POINTER pen ends the Wintab stroke and closes the context", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        packets([[100, 100]])
        packets([[130, 100]])
        // The same driver also delivers Windows Ink.
        testInput(TEST_PEN_CONTACT, 1)
        testInput(TEST_PEN_FRAME)
        testInput(TEST_PEN_SAMPLE, (100 << 16) | 200)
        send(WM_POINTERDOWN, TEST_PEN_ID, 0)
        expect(events()).toEqual(["down:pen:100,100", "move:pen:130,100", "up:pen:130,100", "down:pen:200,100"])

        // Packets after the latch go nowhere.
        packets([[160, 100]])
        testInput(TEST_PEN_FRAME)
        testInput(TEST_PEN_SAMPLE, (100 << 16) | 220)
        send(WM_POINTERUPDATE, TEST_PEN_ID, 0)
        send(WM_POINTERUP, TEST_PEN_ID, 0)
        expect(events().slice(4)).toEqual(["move:pen:220,100", "up:pen:220,100"])
    })
}, { platformGated: magerie.platform !== "windows" })

describeIf(canSend, "Win32: no Wintab context, nothing changes (#898)", () => {
    afterEach(() => { if (canSend) testInput(TEST_INPUT_RESET) })
    beforeEach(() => {
        seen = []
        mountTestHarness(<PointerLog />)
        advanceFrames(1)
    })

    test("without an open context, Wintab messages are ignored and the mouse is a mouse", () => {
        proximity(true)
        testInput(TEST_WINTAB_BUTTONS, TIP)
        send(WT_PACKET, serial++, FAKE_CONTEXT)
        send(WM_LBUTTONDOWN, MK_LBUTTON, mouseLParam(200, 200))
        send(WM_LBUTTONUP, 0, mouseLParam(200, 200))
        expect(events()).toEqual(["down:mouse:200,200", "up:mouse:200,200"])
    })
}, { platformGated: magerie.platform !== "windows" })
