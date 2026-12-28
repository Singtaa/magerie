// The save prompt on close keeps the app running, and an agent can answer it (#711).
//
// Windows asked with MessageBoxW, whose modal loop ran under WM_CLOSE until
// the box closed: the frame loop that serves agent requests, ticks JS timers
// and draws stopped there, so an agent got no answer (every call timed out
// while the box was up). The Mac's save sheet never held the app. A JS timer
// that fires while the prompt is up proves the service pass ran: it serves
// the agent's requests in the same pass (App::Service).

import { describeIf, test, expect, afterEach, wallSleep, expectDialog, skip, runState } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()
type PromptCommand = "close" | "closePrompt" | "closePromptArmForTests" | "closePromptChoiceForTests"
const doc = (command: PromptCommand, path?: string): boolean => magerie.injectDocumentCommand(command, path)
const setDirty = (edited: boolean): void => magerie.document!.setDirty(edited)
const MUST = { mustRun: "the save prompt's own path", timeout: 20000 }
const NATIVE_SHEETS = magerie.getenv?.("MAGERIE_TEST_NATIVE_SHEETS") === "1"
const MAC_OPTIONS = NATIVE_SHEETS ? MUST : { timeout: MUST.timeout }
const SCREEN_SLOT = runState("headless", "AppKit sheets run in the unattended screen slot (MAGERIE_TEST_NATIVE_SHEETS=1)")

/** Until `cond` holds, or `ms` of wall time. */
async function until(cond: () => boolean, ms: number): Promise<boolean> {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) await wallSleep(10)
    return cond()
}

/** Opens the real prompt; counts the timer ticks that see it up until `ticks`. */
async function openPrompt(ticks: number): Promise<number> {
    setDirty(true)
    await wallSleep(20)
    if (WINDOWS) expect(doc("closePromptArmForTests"), "liveness: the seam arms").toBe(true)
    expect(doc("close"), "liveness: the close goes").toBe(true)
    let seen = 0
    const id = setInterval(() => { if (doc("closePrompt")) seen++ }, 10)
    try {
        await until(() => seen >= ticks, 8000)
    } finally {
        clearInterval(id)
    }
    return seen
}

describeIf(WINDOWS, "the save prompt on close: Windows (#711)", () => {
    afterEach(async () => {
        if (doc("closePrompt")) doc("closePrompt", "cancel")
        await until(() => !doc("closePrompt"), 8000)
        doc("closePromptChoiceForTests", "")
        setDirty(false)
    })

    test("with the prompt up, timers still fire; Cancel answered by command keeps the window", MUST, async () => {
        const seen = await openPrompt(3)
        const answered = seen >= 3 && doc("closePrompt", "cancel")
        await until(() => !doc("closePrompt"), 8000)
        expect(doc("closePromptChoiceForTests", "cancel"), "liveness: the real prompt came up and closed with Cancel").toBe(true)
        expect(seen, "timer ticks that ran while the prompt was up").toBeGreaterThan(2)
        expect(answered, "the command answered it").toBe(true)
    })

    test("Don't Save answered by command closes the prompt with that answer", MUST, async () => {
        const seen = await openPrompt(3)
        expect(seen, "timer ticks that ran while the prompt was up").toBeGreaterThan(2)
        expect(doc("closePrompt", "dontSave")).toBe(true)
        expect(await until(() => !doc("closePrompt"), 8000), "the prompt closed").toBe(true)
        expect(doc("closePromptChoiceForTests", "dontSave")).toBe(true)
    })

    test("a second close while the prompt is up stacks no second prompt", MUST, async () => {
        const seen = await openPrompt(3)
        expect(seen, "timer ticks that ran while the prompt was up").toBeGreaterThan(2)
        expect(doc("close")).toBe(true)
        await wallSleep(100)
        expect(doc("closePrompt", "cancel")).toBe(true)
        expect(await until(() => !doc("closePrompt"), 8000)).toBe(true)
        expect(doc("closePromptChoiceForTests", "cancel")).toBe(true)
        // A stacked prompt would be up again by now.
        await wallSleep(300)
        expect(doc("closePrompt"), "no second prompt").toBe(false)
    })

    // #1281: a test that pressed and never sent the button's up left the window
    // holding the mouse capture, and DefWindowProc drops a posted SC_CLOSE while
    // it is held, so the close never became WM_CLOSE. The input reset
    // (TEST_INPUT_RESET) releases it. When red, this test lifts the button
    // itself, so no later file inherits the capture.
    test("a mouse press left without its up, then the input reset: the close still prompts (#1281)", MUST, async () => {
        const WM_LBUTTONDOWN = 0x0201
        const WM_LBUTTONUP = 0x0202
        const MK_LBUTTON = 0x0001
        const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
        const TEST_INPUT_RESET = 0
        const at = (5 << 16) | 5
        expect(magerie._sendNativeMessageForTests(WM_LBUTTONDOWN, MK_LBUTTON, at), "liveness: the press is sent").toBe(true)
        expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0), "liveness: the reset is sent").toBe(true)
        let seen = 0
        try {
            seen = await openPrompt(3)
        } finally {
            if (seen < 3) magerie._sendNativeMessageForTests(WM_LBUTTONUP, 0, at)
        }
        expect(seen, "the close prompted: the reset freed the press's capture").toBeGreaterThan(2)
        expect(doc("closePrompt", "cancel")).toBe(true)
        expect(await until(() => !doc("closePrompt"), 8000), "the prompt closed").toBe(true)
    })
}, { platformGated: !WINDOWS })

describeIf(!WINDOWS, "the save prompt on close: Mac (#711)", () => {
    afterEach(async () => {
        if (doc("closePrompt")) doc("closePrompt", "cancel")
        await until(() => !doc("closePrompt"), 3000)
        setDirty(false)
    })

    test("the sheet is up while timers fire, and Cancel answered by command keeps the window", MAC_OPTIONS, async () => {
        if (!NATIVE_SHEETS) return skip(SCREEN_SLOT)
        // The real sheet, on purpose (native-window-watch.test.tsx).
        expectDialog({ kind: "native", title: "sheet" })
        const seen = await openPrompt(3)
        expect(seen, "liveness: timer ticks saw the sheet up").toBeGreaterThan(2)
        expect(doc("closePrompt", "cancel"), "the command answered it").toBe(true)
        expect(await until(() => !doc("closePrompt"), 3000), "the sheet closed").toBe(true)
    })

    // A quit right after a save: the golden read the board clean and quit, and
    // the quit's review found it still edited (#1122). The change count was
    // queued on the main queue, and AppKit hands over a waiting Apple Event
    // before it. Now it lands inside the call: a close in the same turn sees it.
    test("the edited mark lands inside setDirty: a close in the same turn finds the board edited (#1122)", MAC_OPTIONS, async () => {
        if (!NATIVE_SHEETS) return skip(SCREEN_SLOT)
        expectDialog({ kind: "native", title: "sheet" })
        await wallSleep(50)
        expect(doc("close"), "liveness: the board reads clean before").toBe(false)
        setDirty(true)
        expect(doc("close"), "the close finds the board edited, with no turn between").toBe(true)
        expect(await until(() => doc("closePrompt"), 3000), "liveness: the save sheet came up").toBe(true)
    })
}, { platformGated: WINDOWS })
