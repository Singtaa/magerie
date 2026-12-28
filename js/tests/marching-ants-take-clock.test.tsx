// Marching-ants dash phase under a recorded take (#674, #708).
//
// The ants age on a 20fps setInterval and count FIRES. Native
// `magerie.advanceTime` ticks the same timer queue the real frame loop does,
// so inside a take the fire count was part virtual clock and part "how fast
// did this machine render". Measured on the loop below at 120 frames: 67
// fires, where virtual time alone predicts 40 and virtual + wall predicts 80.
// Two takes of `selection` disagreed on 15 frames of 720 for exactly that
// reason, which breaks the byte-identical claim js/tests/video/README.md
// rests on.
//
// #674 had the take push the phase through a store of the ants' own. #708
// found the same class in the video status poll and put the whole timer
// queue on the take's clock (`magerie.setTimerClockMs`), which made the store
// redundant. These pin both halves of what replaced it:
//   - in a take, two runs whose frames cost different REAL time record the
//     same phases, and the ants march at their own 20 fps on SHOT time;
//   - outside a take, the ants still age on their own timer (the app is
//     unchanged), including after a take hands the clock back.
//
// Confirmed RED on a build without the timer clock: "two runs whose frames
// cost different real time" fails with arrays that diverge from the first
// frame that crosses a tick boundary.

import { View } from "magerie-react"
import { useSharedValue } from "../src/animation"
import { MarchingAnts, type AntsPolyline } from "../src/lasso"
import {
    describe, test, expect, flushAll, getElement, mountTestHarness, wallSleep,
} from "./framework"
import type { PathElement } from "../src/magerie"

/** Matches MarchingAnts' DEFAULT_SPEED_PX_PER_SEC and TICK_INTERVAL_MS. */
const SPEED_PX_PER_SEC = 30
const TICK_MS = 50
const FPS = 60
const FRAMES = 40

function Harness() {
    const scale = useSharedValue(1)
    const polylines: AntsPolyline[] = [{
        points: [
            { x: 50, y: 40 }, { x: 250, y: 40 }, { x: 250, y: 160 }, { x: 50, y: 160 },
        ],
        closed: true,
    }]
    return (
        <View testID="ants-root" style={{ width: 320, height: 240, backgroundColor: "#222" }}>
            <MarchingAnts polylines={polylines} viewportScale={scale} testID="ants" />
        </View>
    )
}

/** The dashed Path's native dash offset. `getElement` is loosely typed in the
 *  test suite, so narrow once here rather than at four call sites. */
function dashOffset(): number {
    const el = getElement("ants-dashed") as PathElement | undefined
    if (!el) throw new Error("ants-dashed not mounted")
    return el.getStrokeDashOffset()
}

/**
 * The recorder's per-frame rhythm, in miniature (video-recorder.test.tsx,
 * step 6): flush, advance the timers by exactly one frame, flush, burn
 * `realMs` of REAL time, sample. In a take the timer push is the take's
 * clock; a build without one gets the `advanceTime` the recorder used.
 */
async function recordPhases(realMs: number): Promise<number[]> {
    mountTestHarness(<Harness />)
    flushAll()
    const hasTimerClock = typeof magerie.setTimerClockMs === "function"
    if (hasTimerClock) magerie.setTimerClockMs(0)
    const phases: number[] = []
    try {
        for (let f = 0; f < FRAMES; f++) {
            flushAll()
            if (hasTimerClock) magerie.setTimerClockMs((f + 1) * 1000 / FPS)
            else magerie.advanceTime(1000 / FPS)
            flushAll()
            if (realMs > 0) await wallSleep(realMs)
            phases.push(dashOffset())
        }
    } finally {
        if (hasTimerClock) magerie.setTimerClockMs(null)
    }
    return phases
}

describe("marching ants: a take's timer clock owns the dash phase (#674, #708)", () => {
    test("two runs whose frames cost different real time record the same phases", async () => {
        const fast = await recordPhases(0)
        const slow = await recordPhases(12)

        // Liveness first: a pair of frozen arrays would match for free.
        expect(fast[FRAMES - 1]).toBeGreaterThan(fast[0])
        expect(slow[FRAMES - 1]).toBeGreaterThan(slow[0])
        expect(fast).toEqual(slow)
    })

    test("in a take, the ants march at 20 fps of shot time, exactly", async () => {
        const phases = await recordPhases(12)
        // 50 ms is exactly 3 frames at 60 fps, and the take's clock is whole
        // microseconds, so the interval fires on every third push and never a
        // frame early or late: after push f + 1 the ants have ticked
        // floor((f + 1) / 3) times. Real time spent (12 ms x 40) would add
        // about 10 more ticks if it still counted.
        const stepPx = (TICK_MS * SPEED_PX_PER_SEC) / 1000
        const want = phases.map((_, f) => Math.floor((f + 1) / 3) * stepPx)
        expect(phases).toEqual(want)
    })

    test("outside a take, the ants still age on their own timer", async () => {
        mountTestHarness(<Harness />)
        flushAll()
        const before = dashOffset()
        magerie.advanceTime(500)
        flushAll()
        expect(dashOffset()).toBeGreaterThan(before)
    })

    test("after a take hands the clock back, real time ages the ants again", async () => {
        await recordPhases(0)
        mountTestHarness(<Harness />)
        flushAll()
        const before = dashOffset()
        // Real time only: no advanceTime, so this moves only if the frame
        // loop's wall delta reaches the timer queue again.
        await wallSleep(300)
        flushAll()
        expect(dashOffset()).toBeGreaterThan(before)
    })
})
