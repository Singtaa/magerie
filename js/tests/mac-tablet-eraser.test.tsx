// #899: a pen's eraser end on macOS, through MetalView's real event handling.
//
// AppKit names the end in tablet proximity events (pointingDeviceType ==
// NSPointingDeviceTypeEraser); the tablet-point mouse events after it carry
// no type of their own. Under --test the Mac's native-message sender builds
// those events from CGEvents (MetalView.mm, "Test-only tablet events"): a
// proximity event goes through NSApp's sendEvent: (the local monitor sees it,
// as it sees a driver's), a tablet-point move straight to the view.
//
// macOS only: the Windows sender answers every message, so the probe below
// runs only where the Win32 probe (message 0) is refused.

import { View } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import { describeIf, test, expect, beforeEach, afterEach, mountTestHarness, advanceFrames, pointerSequence } from "./framework"

// MetalView.mm, "Test-only tablet events".
const MAC_TABLET_PROBE = 0x7A00
const MAC_TABLET_PROXIMITY = 0x7A01   // wParam 1 entering / 0 leaving, lParam pointer type
const MAC_TABLET_MOVE = 0x7A02        // lParam: logical client x | y << 16, a hovering tablet point

// NSPointingDeviceType (= IOKit's NX_TABLET_POINTER_*).
const POINTER_PEN = 1
const POINTER_ERASER = 3

const win32 = magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const canSend = !win32 && magerie._sendNativeMessageForTests?.(MAC_TABLET_PROBE, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

function proximity(entering: boolean, pointerType: number): void {
    send(MAC_TABLET_PROXIMITY, entering ? 1 : 0, pointerType)
}

function move(x: number, y: number): void {
    send(MAC_TABLET_MOVE, 0, (y << 16) | x)
}

type Seen = { type: string; eraser: boolean; x: number; y: number }
let seen: Seen[] = []
let flips: boolean[] = []

function PointerLog() {
    return (
        <View testID="mac-eraser-log" style={{ flex: 1 }}
            onPointerMove={(e: PointerEvent) => { seen.push({ type: e.pointerType, eraser: e.eraser, x: e.x, y: e.y }) }} />
    )
}

// Liveness: the moves land on the log (#910). Once, under load, no move
// reached it at all: a red here names what sits under the point instead (an
// overlay, or nothing when the window is not its size yet); green here and
// an empty log points at a pointer capture an earlier suite left.
function expectLogUnder(x: number, y: number): void {
    expect(magerie.hitTestPath(x, y)).toContain("mac-eraser-log")
}

function resetPenEnd(): void {
    magerie.onPenEndChange(null)
    pointerSequence([{ type: "move", x: 1, y: 1, pressure: 0, eraser: false, tiltX: 0 }], { flush: "none" })
}

describeIf(canSend, "macOS: the pen's eraser end (#899)", () => {
    afterEach(() => {
        if (canSend) proximity(false, POINTER_PEN)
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

    test("tablet points after an eraser proximity are the eraser end; after a pen proximity, the tip", () => {
        expectLogUnder(100, 100)
        proximity(true, POINTER_ERASER)
        move(100, 100)
        move(110, 100)
        proximity(false, POINTER_ERASER)
        proximity(true, POINTER_PEN)
        move(120, 100)
        expect(seen.map(s => `${s.type}:${s.eraser}`)).toEqual(["pen:true", "pen:true", "pen:false"])
        expect(flips).toEqual([true, false])
    })

    // #1046: AppKit gave the synthetic tablet point a location of its own
    // (measured with the console locked: about 10/9 of the aim's distance
    // from near the screen's centre), so a move missed its spot, and near
    // an edge the window.
    test("a tablet move lands at the point it was sent to (#1046)", () => {
        const root = magerie.snapshotElementTree()!
        const w = Math.round(root.rect.w), h = Math.round(root.rect.h)
        const aims = [[100, 100], [w - 100, 100], [Math.round(w / 2), Math.round(h / 2)], [100, h - 60], [w - 100, h - 60]]
        for (const [x, y] of aims) expectLogUnder(x, y)
        proximity(true, POINTER_PEN)
        for (const [x, y] of aims) move(x, y)
        expect(seen.map(s => `${Math.round(s.x)},${Math.round(s.y)}`)).toEqual(aims.map(([x, y]) => `${x},${y}`))
    })

    test("leaving proximity forgets the eraser end", () => {
        expectLogUnder(100, 100)
        proximity(true, POINTER_ERASER)
        move(100, 100)
        proximity(false, POINTER_ERASER)
        move(110, 100)
        expect(seen.map(s => `${s.type}:${s.eraser}`)).toEqual(["pen:true", "pen:false"])
    })
}, { platformGated: magerie.platform !== "macos" })
