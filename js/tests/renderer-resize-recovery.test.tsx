// A resize the swap chain refuses keeps the window drawing (#983). Something
// holding a back buffer makes ResizeBuffers fail with DXGI_ERROR_INVALID_CALL;
// without a fallback the renderer drops its target, builds a second swap chain
// on the same window (which fails) and crashes on the next resize. Windows only: the hold
// and the WM_SIZE go through WindowProc (WM_MAGERIE_TEST_INPUT, #767).

import React from "react"
import { describeIf, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { isWindowsPlatform } from "../src/utils"

const WM_SIZE = 0x0005
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_HOLD_BACK_BUFFER = 21

const canSend = isWindowsPlatform() && magerie._sendNativeMessageForTests?.(0, 0, 0) === true

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

function centre(): string {
    magerie.forceRender()
    const p = magerie.readPixel(640, 400)
    return p ? `${p.r},${p.g},${p.b}` : "none"
}

/** A device pixel below the old buffer: none while the buffers kept their size. */
function belowOld(x: number, y: number): string {
    const p = magerie.readDevicePixel(x, y)
    return p ? `${p.r},${p.g},${p.b}` : "none"
}

describeIf(canSend, "renderer resize recovery (#983)", () => {
    test("a refused ResizeBuffers keeps the old buffers; the window draws and resizes again", () => {
        mountTestHarness(<View style={{ flex: 1, backgroundColor: "#ff0000" }} />)
        expect(centre()).toBe("255,0,0")
        const dpr = magerie.getDevicePixelRatio()
        const w = Math.round(1280 * dpr), h = Math.round(800 * dpr)
        const size = (pw: number, ph: number) => send(WM_SIZE, 0, (ph << 16) | pw)
        try {
            send(WM_MAGERIE_TEST_INPUT, TEST_HOLD_BACK_BUFFER, 1)
            size(w, h + 64)              // refused: a back buffer is held
            expect(centre()).toBe("255,0,0")
            expect(belowOld(w >> 1, h + 32)).toBe("none")   // liveness: the resize really was refused
            send(WM_MAGERIE_TEST_INPUT, TEST_HOLD_BACK_BUFFER, 0)
            size(w, h + 64)              // let go: this one lands
            expect(centre()).toBe("255,0,0")
            expect(belowOld(w >> 1, h + 32)).toBe("255,0,0")
        } finally {
            send(WM_MAGERIE_TEST_INPUT, TEST_HOLD_BACK_BUFFER, 0)
            size(w, h)
        }
        expect(centre()).toBe("255,0,0")
    })
}, { platformGated: !isWindowsPlatform() })
