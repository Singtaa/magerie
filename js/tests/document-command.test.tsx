// injectDocumentCommand runs the command or answers false, the same on every
// platform. Windows once answered "save" and "openRecent" true without running
// them (its title bar menu was the path), so paint-save-old-board asked for a
// save that never came; and both platforms answered "openRecent" true for a
// path Open Recent does not list. A test that takes the answer at its word
// must be able to.

import { describe, test, expect, afterEach, settle, expectDialog } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { createDocument } from "../src/document"
import { isWindowsPlatform } from "../src/utils"

function held(): string[] {
    return magerie.document!._ownersForTests().held
}

describe("injectDocumentCommand runs the command or answers false", () => {
    const dirs: string[] = []
    afterEach(async () => {
        for (const path of held()) {
            await new Promise<boolean>(resolve => magerie.document!.releaseOwner(path, resolve))
        }
        for (const d of dirs.splice(0)) if (magerie.fs.exists(d)) magerie.fs.deleteRecursive(d)
    })

    test("Open Recent runs for a path it lists, and answers false for one it does not", async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-doc-command-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        dirs.push(dir)
        const path = magerie.fs.join(dir, "Recent.mage")
        const made = createDocument(path, "Recent")
        if (!made.ok) throw new Error(made.error.message)
        expect(made.value.save().ok).toBe(true)
        made.value.close()

        mountProductionApp()
        magerie.setRecentDocuments([path])
        expect(magerie.injectDocumentCommand("openRecent", magerie.fs.join(dir, "Not Listed.mage")), "a path Open Recent does not list").toBe(false)
        expect(held(), "nothing opened").not.toContain(path)

        // Liveness: the listed path runs, and the app adopts it (its owner
        // claim is how that shows).
        expect(magerie.injectDocumentCommand("openRecent", path), "the listed path").toBe(true)
        await settle("the recent document opens", () => held().includes(path), { pump: "frames", budgetMs: 10_000 })
    })

    test("the save dialog's answer is a Windows command; the Mac answers false", () => {
        const path = magerie.fs.join(magerie.fs.tempDir, "magerie-doc-command-answer.mage")
        const armed = magerie.injectDocumentCommand("answerSave", path)
        expect(armed).toBe(isWindowsPlatform())
        // Disarm on Windows: the next save dialog in this process is not ours.
        if (armed) {
            expectDialog({ kind: "save" })
            magerie.dialog.showSaveDialog({ title: "Save As" }, () => {})
        }
    })
})
