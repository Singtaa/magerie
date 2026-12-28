// A test run's window stays off the desktop where the platform can keep it
// there (Windows: hidden from the compositor, the default under --test), so a
// run shows nothing on the screen of whoever is at the machine. A suite whose
// tests need the window seen calls needsVisibleWindow inside its describe:
// the window shows before each of its tests and hides again after.
import { beforeEach, afterEach } from "./test"
import { advanceFrames } from "./utils"

/** The suites that showed the window this run, each with its reason. */
const shownBy: Array<{ why: string }> = []

/** In a describe body: show the test window for each of the suite's tests.
 *  `why` names what needs it (a capture of the composited window, the
 *  foreground, the system's own capture), for the run's report. A no-op
 *  where the window is always on screen (the Mac). */
export function needsVisibleWindow(why: string): void {
    let noted = false
    beforeEach(() => {
        const state = magerie._testWindowForTests?.(true)
        if (!state) return
        if (!noted) {
            noted = true
            shownBy.push({ why })
            console.log(`  [test-window] shown: ${why}`)
        }
        // A frame for the compositor to take the window back in.
        advanceFrames(2)
    })
    afterEach(() => {
        magerie._testWindowForTests?.(false)
    })
}

/** The reasons the window was shown this run, in order. */
export function visibleWindowReasons(): string[] {
    return shownBy.map(s => s.why)
}
