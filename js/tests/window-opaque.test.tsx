// The Mac window tells the OS it is opaque (Window.mm
// applyTitlebarEdgeForNativeTitlebar:). One that is not has the window server
// blend the desktop into every frame, and the renderer's own passes wait for
// that on the GPU: a pan drew 61 frames a second of 120 (22 Dec 2026). The
// golden path's launch step holds the app's own window to it, on a display;
// this needs none, so every run of the suite does too.

import { describeIf, test, expect } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const ON_MAC = !isWindowsPlatform()

describeIf(ON_MAC, "the Mac window", () => {
    test("is opaque with the app's own titlebar, so no frame is blended with the desktop", () => {
        const seen = magerie.windowCoverage()
        expect(seen).not.toBeNull()
        expect(seen!.opaque, JSON.stringify(seen)).toBe(true)
    })
}, { platformGated: !ON_MAC })
