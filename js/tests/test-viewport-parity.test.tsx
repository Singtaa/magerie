// The test window is the same size on both platforms.
//
// Mac creates it at 1280x800 (the contentRect in
// platform/apple/macos/MagerieWindowController.mm). Windows sizes the
// TEST-MODE client area to match (platform/windows/WindowsWindow.cpp,
// kTestClientWidth / kTestClientHeight). Both come from kDefaultClientWidth /
// kDefaultClientHeight in core/app/App.h, which the shipping window's first
// launch uses too (fitted to the screen on Windows); this pins only the test
// window.
//
// Why it is worth a test of its own: the suite is one suite running on two
// platforms, and most boards in it are authored and first verified on the Mac.
// Windows used to give those boards 813x635 - 800x600 plus the chrome that
// WM_NCCALCSIZE promotes into the client area - and a click aimed past the
// right edge hits NOTHING: `hitTestAt` returns null there, not the element and
// not even the root. The gesture silently does nothing and the assertion that
// follows fails somewhere far from the cause, reading like a product bug.
// `signal-export-badge` and `timeline-drop-ghost-regression` both did exactly
// that, for two different reasons, before the windows matched.
//
// IF THIS FAILS, DO NOT RELAX IT TO WHATEVER THE BOX REPORTS. A smaller number
// means the window came out smaller than it asked for - a display that cannot
// hold 1280x800 at this DPI would do it - and every board wider than the result
// is quietly unreliable again. Fix the window, or the box.

import React from "react"
import { test, expect, mountTestHarness, getRect } from "./framework"
import { View } from "magerie-react"
import type { ElementSnapshot } from "../src/frame-debugger/types"

const EXPECTED_WIDTH = 1280
const EXPECTED_HEIGHT = 800

test("the test viewport is 1280x800, the same on Mac and Windows", () => {
    const snapshot = magerie.snapshotElementTree() as ElementSnapshot | null
    // Liveness: a null snapshot would make every read below vacuous.
    expect(snapshot !== null).toBe(true)

    const rect = (snapshot as ElementSnapshot).rect
    expect({ width: rect.w, height: rect.h })
        .toEqual({ width: EXPECTED_WIDTH, height: EXPECTED_HEIGHT })
})

test("a full-bleed element is hit-testable at the far right, and not past the edge", () => {
    // The property the size is FOR. `hitTestAt` answering null past the edge is
    // the failure mode that made the two signal suites red, so it is pinned
    // directly rather than inferred from the width above.
    mountTestHarness(<View testID="bleed" style={{ flex: 1 }} />)

    // Liveness: the element really does span the viewport, so "hit at the far
    // right" below is a claim about hit-testing and not about a short element.
    const rect = getRect("bleed")
    expect({ width: rect.width, height: rect.height })
        .toEqual({ width: EXPECTED_WIDTH, height: EXPECTED_HEIGHT })

    const y = Math.round(EXPECTED_HEIGHT / 2)
    expect(magerie.hitTestAt(EXPECTED_WIDTH - 4, y)).toBe("bleed")
    expect(magerie.hitTestPath(EXPECTED_WIDTH + 200, y).length).toBe(0)
})

test("readPixel reaches the bottom of the viewport, not just the old window height", () => {
    // The PHYSICAL readback surface, which is a separate thing from layout:
    // `setWindowSize` grows the logical tree without growing the framebuffer,
    // so a pixel assertion below the real surface reads black and the test
    // blames the component.
    // That ceiling used to sit
    // at the old ~635px window; this pins where it actually is now, so the
    // number in docs/windows-pixel-e2e-gotchas.md has something keeping it honest.
    mountTestHarness(<View testID="bleed-paint" style={{ flex: 1, backgroundColor: "#ff0000" }} />)
    magerie.forceRender()

    const mid = magerie.readPixel(Math.round(EXPECTED_WIDTH / 2), Math.round(EXPECTED_HEIGHT / 2))
    const low = magerie.readPixel(Math.round(EXPECTED_WIDTH / 2), EXPECTED_HEIGHT - 10)
    // Liveness: the mid-screen read works, so a black read low down would be
    // the surface ending early and not readPixel being broken outright.
    expect(mid ? `${mid.r},${mid.g},${mid.b}` : "none").toBe("255,0,0")
    expect(low ? `${low.r},${low.g},${low.b}` : "none").toBe("255,0,0")
})

test("setWindowSize grows the framebuffer too, so readPixel reaches past 800 (#922 M16)", () => {
    const TALL = 1000
    magerie.setWindowSize(EXPECTED_WIDTH, TALL)
    mountTestHarness(
        <View style={{ flex: 1, backgroundColor: "#0000ff" }}>
            <View testID="below-800" style={{ position: "absolute", left: 0, right: 0, top: 900, height: 60, backgroundColor: "#ff0000" }} />
        </View>
    )
    magerie.forceRender()

    // Liveness: layout grew, and a read inside the old window works.
    expect(getRect("below-800").y).toBe(900)
    const top = magerie.readPixel(Math.round(EXPECTED_WIDTH / 2), 400)
    expect(top ? `${top.r},${top.g},${top.b}` : "none").toBe("0,0,255")
    const low = magerie.readPixel(Math.round(EXPECTED_WIDTH / 2), 930)
    expect(low ? `${low.r},${low.g},${low.b}` : "none").toBe("255,0,0")
})
