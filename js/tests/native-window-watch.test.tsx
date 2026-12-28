// A native window the app shows without magerie.dialog fails its test by
// name and is closed.
//
// Under --test the dialog provider shows nothing, so #922's check saw only
// the dialogs that went through it. NSDocument's own sheets did not: test and
// golden launches stood on "Do you want to keep this new document?" on
// the screen, bouncing in the Dock, until a timeout killed them. The
// provider now watches for any sheet, panel or app-modal window (macOS,
// AppleForeignWindowWatch) and the runner reports each as an unexpected
// "native" dialog, closing it as its Cancel would.

import { describeIf, test, expect, afterEach, wallSleep, expectDialog, skip, runState } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()
const doc = (command: "close" | "closePrompt", path?: string): boolean => magerie.injectDocumentCommand(command, path)
const NATIVE_SHEETS = magerie.getenv?.("MAGERIE_TEST_NATIVE_SHEETS") === "1"
const OPTIONS = { mustRun: NATIVE_SHEETS ? "the provider's watch for foreign windows" : undefined, timeout: 20000 }
const SCREEN_SLOT = runState("headless", "AppKit sheets run in the unattended screen slot (MAGERIE_TEST_NATIVE_SHEETS=1)")

async function until(cond: () => boolean, ms: number): Promise<boolean> {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) await wallSleep(10)
    return cond()
}

/** NSDocument's save sheet, brought up as a close of an edited board does. */
async function openSheet(): Promise<void> {
    magerie.document!.setDirty(true)
    await wallSleep(20)
    expect(doc("close"), "liveness: the close goes").toBe(true)
    expect(await until(() => doc("closePrompt"), 5000), "liveness: the save sheet came up").toBe(true)
    // The watch looks in the main queue turn after the sheet's notification.
    await wallSleep(150)
}

describeIf(!WINDOWS, "native windows shown without magerie.dialog (macOS)", () => {
    afterEach(async () => {
        if (doc("closePrompt")) doc("closePrompt", "cancel")
        await until(() => !doc("closePrompt"), 3000)
        magerie.document!.setDirty(false)
    })

    if (!NATIVE_SHEETS) {
        test("closing an untitled edited board records the blocked close prompt", { timeout: 10000 }, async () => {
            const document = magerie.document!
            const previousPath = document.getInitialFilePath()
            document.setFilePath("")
            try {
                document.setDirty(true)
                await wallSleep(20)
                expect(doc("close"), "liveness: the close goes").toBe(true)
                const raised: ReturnType<typeof magerie.dialog._takeUnexpected> = []
                expect(await until(() => {
                    raised.push(...magerie.dialog._takeUnexpected())
                    return raised.length > 0
                }, 3000), "liveness: the harness saw the close prompt attempt").toBe(true)
                expect(raised.map(dialog => dialog.kind)).toEqual(["native"])
                expect(raised[0].title).toContain("close prompt ")
                expect(raised[0].message).toBe("Presentation blocked by the windowless test harness")
                expect(doc("closePrompt"), "the close prompt never attached").toBe(false)
            } finally {
                if (doc("closePrompt")) doc("closePrompt", "cancel")
                document.setDirty(false)
                document.setFilePath(previousPath ?? "")
            }
        })
    }

    test("NSDocument's save sheet is an unexpected native window, named, and closed", OPTIONS, async () => {
        if (!NATIVE_SHEETS) return skip(SCREEN_SLOT)
        await openSheet()
        // Taken here, as test-mode-modals does, so the runner sees none left.
        const raised = magerie.dialog._takeUnexpected()
        expect(raised.map(d => d.kind), JSON.stringify(raised)).toEqual(["native"])
        expect(raised[0].title.startsWith("sheet "), raised[0].title).toBe(true)
        expect(await until(() => !doc("closePrompt"), 3000), "the unexpected sheet was closed").toBe(true)
    })

    test("a sheet the test expects meets its expectation and stays up", OPTIONS, async () => {
        if (!NATIVE_SHEETS) return skip(SCREEN_SLOT)
        expectDialog({ kind: "native", title: "sheet" })
        await openSheet()
        expect(magerie.dialog._takeUnexpected(), "no unexpected window").toEqual([])
        expect(doc("closePrompt"), "the expected sheet is still up").toBe(true)
        expect(magerie.dialog._takeUnmet(), "the expectation was met").toEqual([])
    })

    // AppKit asks for the person's attention (a critical request: the icon
    // bounces until the app is brought forward) when an inactive app shows a
    // sheet. A test launch declines it (TestConfig.h MayRequestAttention).
    test("the sheet's request for attention is declined: a test launch never bounces in the Dock", OPTIONS, async () => {
        if (!NATIVE_SHEETS) return skip(SCREEN_SLOT)
        expectDialog({ kind: "native", title: "sheet" })
        const before = magerie.dialog._attentionRequestsForTests()
        await openSheet()
        await wallSleep(100)
        const after = magerie.dialog._attentionRequestsForTests()
        if (after.asked === before.asked) return skip(runState("app active", "AppKit asks only while the app is in the background"))
        expect(after.declined - before.declined, JSON.stringify({ before, after })).toBe(after.asked - before.asked)
    })
}, { platformGated: WINDOWS })
