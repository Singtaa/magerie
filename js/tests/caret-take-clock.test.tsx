// The text caret under a recorded take (#675).
//
// `TextInputElement::UpdateCursorBlink` read
// `std::chrono::high_resolution_clock::now()` and toggled every
// BLINK_INTERVAL_MS = 530. That is the RAW WALL CLOCK - not the JS timer queue
// `magerie.advanceTime` feeds, and not the animation clock #676 installed - so
// no JS seam could reach it. A recorded frame costs far more wall time than the
// 16.67ms of shot time it stands for, and how much more moves with render load,
// so the caret phase at frame N was a function of how fast the machine drew.
//
// Measured on two `getting-started` takes: 827 of 840 frames identical, and
// all 13 that differed were EXACTLY the same 3x44 caret bar and nothing else.
//
// This pins it in pixels rather than through a state getter, because pixels are
// what a take records and what the bug was found in. The observable is a dense
// strip across the caret's home position: the text is static, so the only thing
// that can change it is the caret.

import { useState } from "react"
import { View, TextInput } from "magerie-react"
import {
    describe, test, expect, afterEach, flushAll, getElement, mountTestHarness, wallSleep,
} from "./framework"

const FPS = 60
const FRAMES = 48

function Harness() {
    const [value, setValue] = useState("")
    return (
        <View testID="caret-root" style={{ width: 320, height: 120, backgroundColor: "#101014", padding: 12 }}>
            <TextInput
                testID="caret-input"
                value={value}
                onChangeText={setValue}
                style={{
                    width: 260, height: 34,
                    paddingHorizontal: 8, paddingVertical: 6,
                    backgroundColor: "#101014", textColor: "#ffffff",
                }}
            />
        </View>
    )
}

/**
 * A per-frame signature of the caret's home strip. An EMPTY focused input puts
 * the caret at the text origin, so a dense 1px strip just inside the left
 * padding either contains it or does not. Nothing else in that strip moves.
 */
function caretSignature(): string {
    const el = getElement("caret-input")
    if (!el) throw new Error("caret-input not mounted")
    const r = el.getScreenRect()
    const y = Math.round(r.y + r.height / 2)
    const out: string[] = []
    for (let dx = 4; dx < 28; dx++) {
        const p = magerie.readPixel(Math.round(r.x + dx), y)
        out.push(p ? `${p.r}` : "x")
    }
    return out.join(",")
}

/** The recorder's per-frame rhythm in miniature. `settleMs` is the only
 *  difference between the two runs: it buys REAL time per frame and nothing
 *  else, which is exactly what a slower machine does. */
async function recordCaret(settleMs: number): Promise<string[]> {
    mountTestHarness(<Harness />)
    flushAll()
    magerie.setFocusByTestId("caret-input")
    flushAll()

    const sig: string[] = []
    try {
        for (let f = 0; f < FRAMES; f++) {
            magerie.setCaretClockMs?.((f / FPS) * 1000)
            flushAll()
            magerie.advanceTime(1000 / FPS)
            flushAll()
            if (settleMs > 0) await wallSleep(settleMs)
            magerie.forceRender()
            sig.push(caretSignature())
        }
    } finally {
        magerie.setCaretClockMs?.(null)
    }
    return sig
}

describe("the caret blinks on the TAKE's clock (#675)", () => {
    afterEach(() => { magerie.setCaretClockMs?.(null) })

    test("two runs whose frames cost different real time record the same caret", async () => {
        const fast = await recordCaret(0)
        const slow = await recordCaret(14)

        // Liveness FIRST. Two runs of a caret that never blinked, or a strip
        // that never contains it, would match for free and pin nothing.
        expect(new Set(fast).size).toBeGreaterThan(1)
        expect(new Set(slow).size).toBeGreaterThan(1)

        // The whole sequence, not the end state: the bug was mid-take frames
        // differing while the final picture agreed.
        expect(fast).toEqual(slow)
    })

    test("the phase is a function of SHOT time, so it toggles on the 530ms grid", async () => {
        const sig = await recordCaret(0)
        // 48 frames at 60fps is 800ms of shot time, which crosses exactly one
        // 530ms boundary. So the sequence is two runs of one value.
        const flips = sig.filter((s, i) => i > 0 && s !== sig[i - 1]).length
        expect(flips).toBe(1)
    })

    test("with no clock installed the caret is back on the wall clock", async () => {
        // Production is unchanged: nothing installed means nothing intercepted.
        mountTestHarness(<Harness />)
        flushAll()
        magerie.setFocusByTestId("caret-input")
        flushAll()
        magerie.forceRender()
        const before = caretSignature()
        // 530ms of REAL time, which is what the app blinks on.
        await wallSleep(620)
        magerie.forceRender()
        expect(caretSignature()).not.toBe(before)
    })
})
