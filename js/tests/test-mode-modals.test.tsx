// Test-mode modal suppression (#419 infra / MAC.md).
// In --test mode the native dialog provider must NEVER present a blocking modal
// (it hangs the headless run waiting for a click); it routes to stderr + answers
// with the default button. The document-open path is suppressed the same way
// (MagerieDocumentController no-ops opens/reopens in test mode), which kills the
// NSDocumentController "could not be opened" restoration alert. This pins the
// dialog half (the doc-open half needs saved state, covered natively).

import { skip, describe, test, expect, settle, missing } from "./framework"

describe("test-mode modal suppression", () => {
    test("showAlert does not block; the callback fires with the default button", async () => {
        if (typeof magerie === "undefined" || !magerie.dialog?.showAlert) return skip(missing("dialog"))
        let answered: number | undefined
        magerie.dialog.showAlert(
            { title: "Should Not Block", message: "suppressed in test mode", buttons: ["OK", "Cancel"], defaultButtonIndex: 0 },
            (idx: number) => { answered = idx },
        )
        // If a real NSAlert were presented, this poll would time out (the modal
        // blocks the main thread). Suppression answers immediately with the default.
        await settle("answered !== undefined", () => answered !== undefined, { budgetMs: 2000 })
        expect(answered).toBe(0)
        // Unexpected on purpose (no expectDialog): recorded for the runner,
        // which this test takes itself (#922 M22).
        expect(magerie.dialog._takeUnexpected().map(d => d.title)).toEqual(["Should Not Block"])
    })

    test("showSaveDialog / showOpenDialog do not block; return a cancelled result", async () => {
        if (typeof magerie === "undefined" || !magerie.dialog?.showSaveDialog) return skip(missing("dialog"))
        let savePath: string | undefined
        magerie.dialog.showSaveDialog({ title: "Save", defaultName: "x.mp4" }, (p: string) => { savePath = p })
        await settle("savePath !== undefined", () => savePath !== undefined, { budgetMs: 2000 })
        expect(savePath).toBe("")   // cancelled (no modal)
        expect(magerie.dialog._takeUnexpected().map(d => d.kind)).toEqual(["save"])
    })
})
