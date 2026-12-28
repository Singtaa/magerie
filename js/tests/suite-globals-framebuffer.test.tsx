// The "window size" suite global reads the framebuffer, not only layout
// (#1074). setWindowSize moves the window and layout at once, but a swap chain
// that refuses the resize (#983) keeps the old back buffer, and every later
// suite draws and culls at that size: pointer-buttons' 1100x900 survived the
// runner's restore and text-offscreen-cull's Text at x 1180 issued no draw.
// The check read layout, which was back at 1280x800, and passed.
//
// Windows only: the refusal is made with the back-buffer hold (#983,
// WM_MAGERIE_TEST_INPUT).

import { describeIf, test, expect, captureSuiteGlobals, restoreSuiteGlobals, unrestoredSuiteGlobals } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_HOLD_BACK_BUFFER = 21

const canSend = isWindowsPlatform() && magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function hold(on: boolean): void {
    expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_HOLD_BACK_BUFFER, on ? 1 : 0)).toBe(true)
}

function framebuffer(): string {
    const fb = magerie.getFramebufferSize()
    return fb ? `${Math.round(fb.width)}x${Math.round(fb.height)}` : "none"
}

describeIf(canSend, "window size suite global: the framebuffer is part of it (#1074)", () => {
    test("a restore the swap chain refuses is flagged, and one that lands is not", () => {
        const startup = captureSuiteGlobals()
        const start = framebuffer()
        // Liveness: the window starts with its framebuffer at its own size.
        expect(start).toBe("1280x800")
        try {
            magerie.setWindowSize(1100, 900)
            expect(framebuffer()).toBe("1100x900")
            hold(true)
            restoreSuiteGlobals(startup)
            magerie.flushLayout()
            // Window and layout came back; the framebuffer did not.
            expect([Math.round(magerie.snapshotElementTree()!.rect.w), Math.round(magerie.snapshotElementTree()!.rect.h)]).toEqual([1280, 800])
            expect(framebuffer()).toBe("1100x900")
            expect(unrestoredSuiteGlobals(startup).map(u => u.name)).toContain("window size")
        } finally {
            hold(false)
            // A size other than the window's first, so the next one is a real resize.
            magerie.setWindowSize(1100, 900)
            restoreSuiteGlobals(startup)
        }
        expect(framebuffer()).toBe(start)
        expect(unrestoredSuiteGlobals(startup).map(u => u.name)).not.toContain("window size")
    })
}, { platformGated: !isWindowsPlatform() })

// What made the swap chain refuse in the suite (#1074): a GPU op that reads a
// texture flushed D2D's device context between frames, and that Flush holds a
// reference on the back buffer until the next frame's EndDraw. The left stroke
// in pointer-buttons did it through the canvas recorder's readback, and no
// frame drew before the runner's restore. These ops flush the same way and JS
// calls them between frames.
const flushingOps: Array<{ name: string; run: (tex: string) => unknown }> = [
    { name: "computeHistogram", run: tex => magerie.gpu!.computeHistogram(tex) },
    { name: "computeKeyStats", run: tex => magerie.gpu!.computeKeyStats(tex) },
]

describeIf(isWindowsPlatform() && !!magerie.gpu, "a GPU read between frames leaves the next resize free (#1074)", () => {
    for (const op of flushingOps) {
        test(`${op.name}, then a resize: the framebuffer follows the window`, () => {
            // A frame first: its EndDraw drops whatever an earlier read left
            // held, so this case stands on its own op.
            magerie.forceRender()
            const startup = captureSuiteGlobals()
            expect(framebuffer()).toBe("1280x800")
            const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
            try {
                // Liveness: the op ran on the GPU path, the one that flushes.
                expect(op.run(tex)).not.toBe(null)
                magerie.setWindowSize(1100, 900)
                expect(framebuffer()).toBe("1100x900")
            } finally {
                magerie.gpu!.releaseTexture(tex)
                restoreSuiteGlobals(startup)
            }
            expect(framebuffer()).toBe("1280x800")
        })
    }
}, { platformGated: !isWindowsPlatform() })
