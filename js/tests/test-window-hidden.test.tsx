// The test window stays off the desktop (lane rework): Windows hides a --test
// window from the compositor, so a run shows nothing on the screen of whoever
// is at the machine, and a suite that needs the window seen says so with
// needsVisibleWindow. This pins the default, so a new test that needs the
// window fails until it declares it. The first three suites run in this order.
//
// The middle one shows the window, so it runs only with
// MAGERIE_TEST_SHOW_WINDOW=1: no test needs the mark yet, and a full run puts
// nothing on the screen. Once one does, it runs every time again.
import { describeIf, test, expect, skip, optIn, needsVisibleWindow } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const windowState = () => magerie._testWindowForTests()
const ON_WINDOWS = isWindowsPlatform()
const SHOW = magerie.getenv?.("MAGERIE_TEST_SHOW_WINDOW") === "1"

type WindowState = NonNullable<ReturnType<typeof magerie._testWindowForTests>>

/** The state, or a skip when the run chose the placement itself. */
function chosenByDefault(): WindowState {
    const s = windowState()
    expect(s !== null).toBe(true)
    if (s!.forced) skip(optIn("MAGERIE_TEST_WINDOW", "the run chose the window's placement"))
    return s!
}

let showsBefore = 0
let shownBySuite = false

describeIf(ON_WINDOWS, "the test window: a run keeps it off the desktop", () => {
    test("hidden from the compositor, with no test asking to see it", () => {
        const s = chosenByDefault()
        expect(s.hidden).toBe(true)
        showsBefore = s.shows
    })
    // Hidden is not enough: a hidden window that is the foreground one still
    // takes the keyboard of whoever is at the machine (m104's red, 3 Nov). The
    // launch does not activate it, and any take since went back at once.
    test("not the foreground window: the keyboard stays with whoever is at the machine", () => {
        const s = chosenByDefault()
        expect(s.foreground, `the foreground window (taken ${s.foregroundTakes} time(s))`).toBe(false)
    })
    // Nor can Windows hand it the foreground (#1432: a cloaked window
    // took the person's keyboard when their front window closed, with no test
    // input, and held it while a long test kept the hand-back timer from
    // firing): a no-activate tool window, never brought forward, with no
    // taskbar button. Every --test window, whatever placement the run chose.
    test("a no-activate tool window: Windows never brings it forward, and it has no taskbar button", () => {
        const s = windowState()!
        expect(s.noActivate, "no-activate").toBe(true)
        expect(s.taskbar, "a taskbar button").toBe(false)
    })
}, { platformGated: !ON_WINDOWS })

describeIf(ON_WINDOWS, "the test window: a suite that needs it seen", () => {
    // Marked only when opted in: the mark's beforeEach shows the window.
    if (SHOW) needsVisibleWindow("the test-window pin: the mark shows it (MAGERIE_TEST_SHOW_WINDOW=1)")
    test("has it shown for each of its tests", () => {
        if (!SHOW) skip(optIn("MAGERIE_TEST_SHOW_WINDOW", "shows the window on the desktop"))
        const s = chosenByDefault()
        expect(s.hidden, "hidden while marked").toBe(false)
        expect(s.shows, "shows while marked").toBe(showsBefore + 1)
        expect(s.noActivate, "no-activate while shown").toBe(true)
        shownBySuite = true
    })
}, { platformGated: !ON_WINDOWS })

describeIf(ON_WINDOWS, "the test window: after that suite", () => {
    test("is hidden again, any time it was shown counted", () => {
        const s = chosenByDefault()
        expect(s.hidden, "hidden after").toBe(true)
        expect(s.shows, "shows after").toBe(showsBefore + (shownBySuite ? 1 : 0))
        if (shownBySuite) expect(s.shownMs > 0, "time shown counted").toBe(true)
    })
}, { platformGated: !ON_WINDOWS })

// A take goes back to the window it came from: the last foreground window of
// another process. m131's red (4 Nov): Docker Desktop started mid-run and the
// window it had in front closed, so the take found nothing to go back to and
// the hidden window kept the keyboard. Then it goes to the topmost window
// another process shows, or the desktop's. The probe asks the same choice the
// hand-back makes (a real take needs the foreground, which a test cannot
// count on getting).
describeIf(ON_WINDOWS, "the test window: a take goes back even when the window it came from has closed", () => {
    test("while that window is open, the take goes back to it (control)", () => {
        const back = magerie._foregroundHandBackForTests("shell")
        expect(back !== null).toBe(true)
        expect(back!.source).toBe("tracked")
        expect(back!.pid > 0, "another process's window").toBe(true)
    })
    test("once it has closed, the take goes to another process's window, never nowhere", () => {
        const back = magerie._foregroundHandBackForTests("gone")
        expect(back !== null).toBe(true)
        expect(back!.source === "z-order" || back!.source === "shell", `went to: ${back!.source}`).toBe(true)
        expect(back!.pid > 0, "another process's window").toBe(true)
    })
}, { platformGated: !ON_WINDOWS })

// A take never goes to another hidden test window. #1137 (pm215, 6 Nov): a
// 4-shard full had each shard's hidden window take the foreground from a
// sibling's and hand it straight back to that one, 217 times; no take went
// to a window the person at the PC could see, so their typing reached the
// test windows. Two helper processes stand in for the sibling shards: each
// holds a shown, cloaked top-level window, as a shard's test window is.
describeIf(ON_WINDOWS, "the test window: a take never goes to a sibling shard's hidden window (#1137)", () => {
    function siblingHandBack(track: "siblings" | "sibling-tracked") {
        const back = magerie._foregroundHandBackForTests(track)
        expect(back !== null).toBe(true)
        expect(back!.siblings?.length, "sibling processes started").toBe(2)
        expect(back!.siblingsCloaked, "each sibling's window is shown and cloaked, like a shard's").toBe(true)
        return back!
    }
    test("their hidden windows coming to the foreground in turn leave the person's window tracked", () => {
        const back = siblingHandBack("siblings")
        expect(back.siblings!.includes(back.pid), `went to sibling pid ${back.pid} (${back.source})`).toBe(false)
        expect(back.source, "the person's window, still tracked").toBe("tracked")
        expect(back.pid > 0, "another process's window").toBe(true)
    })
    test("one tracked outright is passed over for a window the person can see", () => {
        const back = siblingHandBack("sibling-tracked")
        expect(back.siblings!.includes(back.pid), `went to sibling pid ${back.pid} (${back.source})`).toBe(false)
        expect(back.source === "z-order" || back.source === "shell", `went to: ${back.source}`).toBe(true)
        expect(back.pid > 0, "another process's window").toBe(true)
    })
}, { platformGated: !ON_WINDOWS })
