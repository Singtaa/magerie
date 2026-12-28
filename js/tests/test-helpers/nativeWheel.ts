// nativeWheel: one mouse wheel notch as Windows sends it, a WM_MOUSEWHEEL in
// screen coordinates with the Shift state in its wParam, through the window
// procedure (kTestWheel, src/platform/windows/WindowsTestInput.h). So a test
// drives WindowsPointer's own routing: Shift+wheel as a horizontal scroll, and
// a wheel nobody consumes falling through to the zoom. injectScroll starts
// past that routing, at App::OnScroll.

import { flushAll } from "../framework"

const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_WHEEL = 22
const WHEEL_DELTA = 120
const MK_SHIFT = 0x0004

/** Only the Windows window procedure takes it. */
export const canSendNativeWheel = typeof magerie !== "undefined" && magerie.platform === "windows"
    && magerie._sendNativeMessageForTests?.(0, 0, 0) === true

/** `notches` > 0 is the wheel turned away from you (up). At window px x, y. */
export function nativeWheel(x: number, y: number, notches: number, opts: { shift?: boolean } = {}): void {
    const delta = Math.round(notches * WHEEL_DELTA) & 0xFFFF
    const keys = opts.shift ? MK_SHIFT : 0
    // Above 32 bits: built with multiplication, not shifts.
    const lParam = (Math.round(x) & 0xFFFF) + (Math.round(y) & 0xFFFF) * 0x10000 + delta * 0x100000000 + keys * 0x1000000000000
    if (!magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_WHEEL, lParam)) {
        throw new Error("nativeWheel: the window procedure did not take the test message")
    }
    flushAll()
}
