// The test window's place on screen is process-global test state, and the
// runner puts it back before every top-level suite with the window's size
// (the "window size" suite global, framework/suite-globals.ts): the Mac's test
// setWindowSize sets the whole frame, top-left where the window first was.
//
// A suite that grew the window past the screen (frame-snap-e2e and
// frame-points at 2000 x 1600, 28 Oct 2026) left the next suites a window
// lower on screen: AppKit clamped it to the visible height and moved it, and
// setContentSize: kept the moved top-left when the size came back (measured
// on a 1728 x 1117 point screen: 100,100 before, 100,284 after). A tablet
// move reaches the view through a CGEvent placed on screen, so the moves
// near the top landed above the window, and mac-tablet-eraser went red.
//
// macOS only: the tablet seam is the Mac's (mac-tablet-eraser.test.tsx).

import { View } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import { describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, skip, notInRun } from "./framework"

// MetalView.mm, "Test-only tablet events".
const MAC_TABLET_PROBE = 0x7A00
const MAC_TABLET_PROXIMITY = 0x7A01   // wParam 1 entering / 0 leaving, lParam pointer type
const MAC_TABLET_MOVE = 0x7A02        // lParam: logical client x | y << 16
const POINTER_PEN = 1

const win32 = magerie._sendNativeMessageForTests?.(0, 0, 0) === true
const canSend = !win32 && magerie._sendNativeMessageForTests?.(MAC_TABLET_PROBE, 0, 0) === true

/** The size frame-snap-e2e and frame-points set: wider and taller than a
 *  16-inch MacBook Pro's screen (1728 x 1117 points). */
const PAST_THE_SCREEN = { w: 2000, h: 1600 }

/** Set by the suite that grows the window, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let grown = false

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

describeIf(canSend, "test window: a suite that grows it past the screen", () => {
    test("the layout takes the size, and the suite ends without shrinking it", () => {
        magerie.setWindowSize(PAST_THE_SCREEN.w, PAST_THE_SCREEN.h)
        advanceFrames(2)
        magerie.flushLayout()
        const root = magerie.snapshotElementTree()!
        expect([root.rect.w, root.rect.h]).toEqual([PAST_THE_SCREEN.w, PAST_THE_SCREEN.h])
        grown = true
    })
}, { platformGated: magerie.platform !== "macos" })

describeIf(canSend, "test window: the next suite's tablet moves land where they are aimed", () => {
    afterEach(() => {
        if (canSend) send(MAC_TABLET_PROXIMITY, 0, POINTER_PEN)
    })

    test("a pen hovering across the default window reaches the view at each aim", () => {
        if (!grown) return skip(notInRun("the suite that grows the window"))
        const seen: { x: number; y: number }[] = []
        mountTestHarness(
            <View testID="window-place-log" style={{ flex: 1 }}
                onPointerMove={(e: PointerEvent) => { if (e.pointerType === "pen") seen.push({ x: e.x, y: e.y }) }} />,
        )
        advanceFrames(1)
        const root = magerie.snapshotElementTree()!
        const w = Math.round(root.rect.w), h = Math.round(root.rect.h)
        // Liveness: the runner gave the layout back its size, and the log
        // covers every aim, so a missing move is the move, not the layout.
        expect([w, h]).not.toEqual([PAST_THE_SCREEN.w, PAST_THE_SCREEN.h])
        const aims = [[200, 150], [w - 200, 150], [Math.round(w / 2), Math.round(h / 2)], [200, h - 150], [w - 200, h - 150]]
        for (const [x, y] of aims) expect(magerie.hitTestPath(x, y)).toContain("window-place-log")

        send(MAC_TABLET_PROXIMITY, 1, POINTER_PEN)
        for (const [x, y] of aims) send(MAC_TABLET_MOVE, 0, (y << 16) | x)
        expect(seen.map(p => `${Math.round(p.x)},${Math.round(p.y)}`)).toEqual(aims.map(([x, y]) => `${x},${y}`))
    })
}, { platformGated: magerie.platform !== "macos" })
