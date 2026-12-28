// magerie.getFontMetrics answers a zeroed struct when native can't resolve the
// font. Both JS metrics caches kept that answer for the session, so text laid
// out from them stayed wrong until a restart (#937). A zero answer is now a
// failure: neither cache keeps it, the next call asks native again, and canvas
// text measures from its estimate meanwhile.

import { describe, test, expect, stubNative } from "./framework"
import { getTextFontMetrics, clearTextRasterCache, DEFAULT_FONT_SPEC } from "../src/canvas2d"
import { getCachedFontMetrics } from "../src/node-graph"

type FontMetricsFn = typeof magerie.getFontMetrics

/** Native answers zeros on its first call, then answers for real. Returns how
 *  often native was asked. */
function withOneZeroAnswer(run: () => void): number {
    const real: FontMetricsFn = magerie.getFontMetrics
    let calls = 0
    const restore = stubNative(magerie, "getFontMetrics", style => {
        calls++
        return calls === 1 ? { ascent: 0, descent: 0, capHeight: 0, xHeight: 0, leading: 0 } : real.call(magerie, style)
    })
    try {
        run()
    } finally {
        restore()
    }
    return calls
}

describe("font metrics: a zero answer is not cached (#937)", () => {
    test("canvas text measures from the estimate, then from native's next answer", () => {
        clearTextRasterCache()
        const sizes: number[] = []
        const calls = withOneZeroAnswer(() => {
            for (let i = 0; i < 3; i++) {
                const m = getTextFontMetrics(DEFAULT_FONT_SPEC, 37.25)
                sizes.push(m.ascent + m.descent)
            }
        })
        clearTextRasterCache()
        // Asked twice: the zero answer is not kept, the real one is.
        expect(calls).toBe(2)
        expect(sizes.every(s => s > 0)).toBe(true)
    })

    test("node sizing asks again after a zero answer, and keeps the real one", () => {
        const sizes: number[] = []
        const calls = withOneZeroAnswer(() => {
            for (let i = 0; i < 3; i++) {
                const m = getCachedFontMetrics(41.75)
                sizes.push(m.ascent + m.descent)
            }
        })
        expect(calls).toBe(2)
        expect(sizes[0]).toBe(0)
        expect(sizes[1] > 0 && sizes[2] === sizes[1]).toBe(true)
    })
})
