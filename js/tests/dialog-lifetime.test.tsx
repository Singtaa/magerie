// macOS dialogs under ARC (#766): each native dialog object lives exactly as
// long as it is up.
//
// AppleDialogProvider used to build without ARC, so the NSColorSampler and
// NSAlert it allocated were never released, which is also what kept them
// alive while the user answered. Under ARC nothing owns them once the
// presenting block returns, so each one's completion handler holds it, and
// lets it go when it runs. The probe runs the REAL showEyedropper / showAlert
// with only the system call that presents them replaced; it keeps the
// completion and a WEAK reference to the object, so the object is alive only
// if the handler holds it.

import { describe, test, expect, skip, flushAll, missing, expectDialog } from "./framework"

const probe = (op: "arm" | "complete" | "cancel" | "disarm" | "state") => magerie.dialog._presentProbeForTests(op)

/** Hand the run loop a turn: the presenting block runs on the main queue,
 *  and its autorelease pool drains when it returns. */
async function turns(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
        await new Promise(r => setTimeout(r, 16))
        flushAll()
    }
}

async function presented(): Promise<boolean> {
    for (let i = 0; i < 120; i++) {
        if (probe("state").presented === 1) return true
        await turns(1)
    }
    return false
}

describe("macOS dialogs keep their object exactly while up (#766, ARC)", () => {
    test("the eyedropper's sampler lives until the pick, then goes", async () => {
        if (!probe("state").supported) return skip(missing("dialog-probe"))
        probe("arm")
        try {
            const got: { color: string | null } = { color: null }
            magerie.dialog.showEyedropper(r => { got.color = r.color })
            expect(await presented()).toBe(true)
            await turns(3)
            expect(probe("state").alive).toBe(true)
            expect(got.color).toBe(null)

            probe("complete")
            expect(got.color).toBe("#ff0000")
            await turns(3)
            expect(probe("state").alive).toBe(false)
        } finally {
            probe("disarm")
        }
    })

    test("an alert lives until it is answered, then goes", async () => {
        if (!probe("state").alerts) return skip(missing("alert-probe"))
        probe("arm")
        try {
            let answer = -1
            expectDialog({ kind: "alert", title: "Probe" })
            magerie.dialog.showAlert({ title: "Probe", message: "Lifetime", buttons: ["OK", "Cancel"] }, i => { answer = i })
            expect(await presented()).toBe(true)
            await turns(3)
            expect(probe("state").alive).toBe(true)
            expect(answer).toBe(-1)

            probe("complete")
            expect(answer).toBe(0)
            await turns(3)
            expect(probe("state").alive).toBe(false)
        } finally {
            probe("disarm")
        }
    })
})
