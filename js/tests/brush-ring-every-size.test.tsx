// The brush ring shows at every size (#911).
//
// The ring is drawn two ways (BrushCursor.tsx): up to a 128 px diameter it is
// an OS cursor bitmap (magerie.setCustomCursor), above it a View in the frame.
// On Windows that hid the ring three ways at once: the OS stops drawing the
// cursor while a pen is in use (CURSOR_SUPPRESSED), so every OS-cursor size
// showed nothing for a pen; the cursor override (the crosshair under 4 px and
// beside the large in-frame ring) never reached WM_SETCURSOR; and every size
// change rebuilt a full bitmap in a per-pixel JS loop. These pin each size
// across both handoffs at 100% and 200%, for the mouse and for a pen, and
// 200 rapid changes against handle growth and per-change cost.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, stubNative } from "./framework"
import { getRect } from "./framework/utils"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import { MAX_HARDWARE_CURSOR_SIZE, MIN_HARDWARE_CURSOR_SIZE, clearCursorImageCache, setInterimBrushSettings, clearInterimBrushSettings, generatePreciseCursorImage } from "../src/brush"
import { isWindowsPlatform } from "../src/utils"

const isWindows = isWindowsPlatform()
const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

// WinMain.cpp, "Test-only input (#767)".
const WM_MOUSEMOVE = 0x0200
const WM_POINTERUPDATE = 0x0245
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_PEN_CONTACT = 1
const TEST_PEN_FRAME = 2
const TEST_PEN_SAMPLE = 3
const TEST_PEN_ID = 0x767

function send(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

/** A hovering pen over (x, y), logical client px: one WM_POINTERUPDATE. */
function penHover(x: number, y: number): void {
    send(WM_MAGERIE_TEST_INPUT, TEST_PEN_CONTACT, 0)
    send(WM_MAGERIE_TEST_INPUT, TEST_PEN_FRAME, 0)
    send(WM_MAGERIE_TEST_INPUT, TEST_PEN_SAMPLE, (Math.round(y) << 16) | Math.round(x))
    send(WM_POINTERUPDATE, TEST_PEN_ID, 0)
    flushAll()
}

/** A mouse move to (x, y), logical client px (lParam carries physical px). */
function mouseMove(x: number, y: number): void {
    const dpr = magerie.getDevicePixelRatio()
    send(WM_MOUSEMOVE, 0, ((Math.round(y * dpr) & 0xFFFF) << 16) | (Math.round(x * dpr) & 0xFFFF))
    flushAll()
}

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 400, height: 300 })], connections: [] }
}

const BASE: BrushSettings = { size: 10, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" }

let setSize: ((size: number) => void) | null = null

/** No dynamics, so the ring's diameter is 2 x size. */
function Harness({ initialSize }: { initialSize: number }) {
    const [size, set] = useState(initialSize)
    setSize = set
    return (
        <View style={{ flex: 1 }}>
            <NodeGraph initialGraph={graph()} toolMode="brush" brushSettings={{ ...BASE, size }} />
        </View>
    )
}

function resize(size: number): void {
    setSize!(size)
    flushAll()
}

// The bitmap the ring hands the OS, as BrushCursor sends it, and every
// cursor call in order.
let lastCustom: { width: number; height: number } | null = null
let customCalls = 0
let cursorCalls: string[] = []

function spyOnCursor(): void {
    const realSet = magerie.setCustomCursor
    const realClear = magerie.clearCustomCursor
    const realOverride = magerie.setCursorOverride
    lastCustom = null
    customCalls = 0
    cursorCalls = []
    stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
        lastCustom = { width: w, height: h }
        customCalls++
        cursorCalls.push(`bitmap ${w}`)
        realSet.call(magerie, buf, w, h, hx, hy, scale)
    })
    stubNative(magerie, "clearCustomCursor", () => {
        lastCustom = null
        cursorCalls.push("clear")
        realClear.call(magerie)
    })
    stubNative(magerie, "setCursorOverride", (style: string) => {
        cursorCalls.push(`override ${style || "-"}`)
        realOverride.call(magerie, style)
    })
}

function restoreCursor(): void {
    magerie.clearCustomCursor()
    magerie.setCursorOverride("")
    if (canSend) send(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
}

/** The display scale the hardware ring is built for: the bitmap is device px
 *  (BrushCursor's hardwareCursorPixelScale) on both platforms. */
function useScale(scale: number): number {
    stubNative(magerie, "getDevicePixelRatio", () => scale)
    return scale
}

/** The precise cursor's bitmap width at a display scale. */
const preciseWidth = (k: number) => generatePreciseCursorImage(k).size
const preciseInFrame = () => !!magerie.findElementByTestId("brush-cursor-precise")

function softwareRingWidth(): number | null {
    return magerie.findElementByTestId("brush-cursor") ? Math.round(getRect("brush-cursor").width) : null
}

/** What the user sees for this size, read back from both paths. */
function ringAt(size: number) {
    resize(size)
    return { soft: softwareRingWidth(), hard: lastCustom, os: magerie._cursorStateForTests?.() }
}

const SIZES: number[] = []
for (let s = 1; s <= 70; s++) SIZES.push(s)   // diameters 2-140: both handoffs (4 and 128)

for (const scale of [1, 2]) {
    describe(`the brush ring at every size, mouse, ${scale * 100}% (#911)`, () => {
        afterEach(restoreCursor)
        beforeEach(() => {
            clearCursorImageCache()
            spyOnCursor()
            mountTestHarness(<Harness initialSize={1} />)
            advanceFrames(1)
            if (canSend) mouseMove(300, 260)
        })

        test("each size shows exactly one ring, the OS bitmap up to 128 px and the in-frame ring above; the precise cursor marks the spot under 4 px and in the big ring", () => {
            const k = useScale(scale)
            const precise = preciseWidth(k)
            // A change first, so the first size sets its cursor at this scale.
            resize(10)
            const wrong: string[] = []
            for (const size of SIZES) {
                const d = size * 2
                const { soft, hard, os } = ringAt(size)
                if (d < MIN_HARDWARE_CURSOR_SIZE) {
                    // Under 4 px: no ring, the precise cursor marks the spot (the
                    // OS crosshair is too thick and big).
                    if (soft !== null) wrong.push(`${size}: a ring under 4 px (${soft})`)
                    if (hard?.width !== precise) wrong.push(`${size}: OS bitmap ${JSON.stringify(hard)} under 4 px, want the precise cursor ${precise}`)
                    if (os && (os.cursor !== "custom" || os.width !== precise)) wrong.push(`${size}: OS cursor ${os.cursor} ${os.width}, want the precise cursor`)
                } else if (d <= MAX_HARDWARE_CURSOR_SIZE) {
                    const want = Math.round(d * k)
                    if (soft !== null) wrong.push(`${size}: an in-frame ring beside the OS one`)
                    if (!hard || hard.width !== want) wrong.push(`${size}: OS bitmap ${JSON.stringify(hard)}, want ${want}`)
                    if (os && (os.cursor !== "custom" || os.width !== want)) wrong.push(`${size}: OS cursor ${os.cursor} ${os.width}, want custom ${want}`)
                } else {
                    if (soft !== d) wrong.push(`${size}: in-frame ring ${soft}, want ${d}`)
                    if (hard?.width !== precise) wrong.push(`${size}: OS bitmap ${JSON.stringify(hard)} in the large ring, want the precise cursor ${precise}`)
                    if (os && (os.cursor !== "custom" || os.width !== precise)) wrong.push(`${size}: OS cursor ${os.cursor} ${os.width} in the large ring, want the precise cursor`)
                }
            }
            // Liveness: the sweep crossed both handoffs on the OS-bitmap side.
            expect(customCalls).toBeGreaterThan(30)
            expect(wrong).toEqual([])
        })

        test("crossing 4 px and 128 px either way swaps one bitmap for the next, with nothing between", () => {
            const k = useScale(scale)
            const precise = preciseWidth(k)
            const seen: string[] = []
            for (const [from, to] of [[1, 2], [2, 1], [64, 65], [65, 64]]) {
                resize(from)
                cursorCalls = []
                resize(to)
                seen.push(`${from * 2} to ${to * 2}: ${cursorCalls.join(", ") || "nothing"}`)
            }
            const ring = (d: number) => `bitmap ${Math.round(d * k)}`
            expect(seen).toEqual([
                `2 to 4: ${ring(4)}`,
                `4 to 2: bitmap ${precise}`,
                `128 to 130: bitmap ${precise}`,
                `130 to 128: ${ring(128)}`,
            ])
        })
    })
}

describeIf(canSend, "the brush ring with a pen on Windows (#911)", () => {
    afterEach(restoreCursor)
    beforeEach(() => {
        clearCursorImageCache()
        spyOnCursor()
        mountTestHarness(<Harness initialSize={20} />)
        advanceFrames(1)
        mouseMove(300, 260)
    })

    // Windows stops drawing the cursor while a pen is in use, so an OS-cursor
    // ring is invisible under a pen: the ring has to be in the frame. And the
    // in-frame ring is then the whole cursor, as the bitmap is for the mouse:
    // where the OS does draw a cursor under a pen (a Wintab tablet), an OS
    // crosshair sat on top of the ring at every size. A brush too small for a
    // ring gets the precise cursor, in the frame too.
    test("a hovering pen gets the in-frame ring at every size a ring is drawn, and no OS cursor on top; the mouse gets the OS one back", () => {
        // Liveness: with the mouse, size 20 is an OS-cursor ring.
        expect(softwareRingWidth()).toBe(null)
        expect(lastCustom).not.toBe(null)

        penHover(320, 270)
        const wrong: string[] = []
        for (const size of SIZES) {
            const { soft, hard, os } = ringAt(size)
            const d = size * 2
            if (hard !== null) wrong.push(`${size}: an OS-cursor ring under the pen`)
            if (d < MIN_HARDWARE_CURSOR_SIZE) {
                if (soft !== null) wrong.push(`${size}: an in-frame ring under 4 px`)
                if (!preciseInFrame()) wrong.push(`${size}: no precise cursor in the frame under 4 px`)
                if (os && os.cursor !== "none") wrong.push(`${size}: OS cursor ${os.cursor} under 4 px, not hidden`)
            } else {
                if (preciseInFrame()) wrong.push(`${size}: the precise cursor in the frame beside the ring`)
                if (soft !== d) wrong.push(`${size}: in-frame ring ${soft}, want ${d}`)
                if (os && os.cursor !== "none") wrong.push(`${size}: OS cursor ${os.cursor} on top of the in-frame ring`)
            }
        }
        expect(wrong).toEqual([])

        resize(20)
        mouseMove(330, 280)
        expect(softwareRingWidth()).toBe(null)
        expect(lastCustom?.width).toBe(Math.round(40 * magerie.getDevicePixelRatio()))
    })
}, { platformGated: !isWindows })

describeIf(magerie._cursorStateForTests?.() !== undefined, "200 rapid brush size changes (#911)", () => {
    afterEach(restoreCursor)
    beforeEach(() => {
        clearCursorImageCache()
        spyOnCursor()
        mountTestHarness(<Harness initialSize={20} />)
        advanceFrames(1)
        if (canSend) mouseMove(300, 260)
    })

    test("leak no GDI / USER objects and cost no more at the end than at the start", () => {
        const before = magerie._cursorStateForTests!()!
        const ms: number[] = []
        const calls0 = customCalls
        try {
            for (let i = 0; i < 200; i++) {
                // Up and down across the OS-ring range, the largest bitmaps
                // included, the way a size-slider drag delivers it: the
                // interim store, which re-renders the ring and nothing else.
                const size = 20 + (i % 44)
                const t0 = Date.now()
                setInterimBrushSettings({ size })
                flushAll()
                ms.push(Date.now() - t0)
            }
        } finally {
            clearInterimBrushSettings()
            flushAll()
        }
        const after = magerie._cursorStateForTests!()!
        // Liveness: every change built a new OS cursor.
        expect(customCalls - calls0).toBeGreaterThan(150)
        console.log(`[#911] gdi ${before.gdiObjects} -> ${after.gdiObjects}, user ${before.userObjects} -> ${after.userObjects}`)
        expect(after.gdiObjects - before.gdiObjects).toBeLessThanOrEqual(2)
        expect(after.userObjects - before.userObjects).toBeLessThanOrEqual(2)
        const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
        const first = mean(ms.slice(0, 50)), last = mean(ms.slice(-50))
        const sorted = ms.slice().sort((a, b) => a - b)
        console.log(`[#911] per change: first 50 ${first.toFixed(1)} ms, last 50 ${last.toFixed(1)} ms, median ${sorted[100]} ms, max ${sorted[199]} ms`)
        expect(last).toBeLessThanOrEqual(first * 1.5 + 1)
        expect(sorted[100]).toBeLessThanOrEqual(8)
    })
}, { platformGated: !isWindows })
