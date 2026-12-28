// A dialog can outlive the runtime that asked for it (#748).
//
// Each window has its own App and JS runtime, and a native dialog answers
// later: a window closing (App::Shutdown) or a hot reload
// (App::ReloadJavaScript) while it is up used to leave its callback holding
// a raw JSContext, so the answer called into, and freed a value on, a dead
// runtime. Now every pending dialog callback is tracked per App
// (DialogBindingState) and released while the runtime is still alive, before
// either path drops it; an answer after that goes nowhere.
//
// What a test can reach: the harness cannot take down its own runtime, so
// the release runs through _releasePendingForTests, the same
// DialogBindingState::ReleaseAll that Shutdown and Reload call (that they
// call it, before the runtime goes, is App.cpp's order). Test mode
// suppresses blocking modals (#419), so the alert runs through the #766
// present probe: the real showAlert / showEyedropper with only the system
// call that presents them replaced. The open and save panels stay
// suppressed; they share the same callback path in DialogBindings.cpp.
//
// The sheet also belongs to the asking window now, not [NSApp keyWindow]:
// with window B key, window A's alert used to land on B, where closing A
// could not be stopped by its own sheet.

import { describe, test, expect, skip, flushAll, missing, expectDialog } from "./framework"

const probe = (op: "arm" | "complete" | "cancel" | "disarm" | "state") => magerie.dialog._presentProbeForTests(op)

/** Hand the run loop a turn: the presenting block runs on the main queue. */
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

describe("a dialog answer after its runtime is released never reaches JS (#748)", () => {
    test("an alert answered after the release calls nothing", async () => {
        if (!probe("state").alerts) return skip(missing("alert-probe"))
        probe("arm")
        try {
            let answer = -1
            expectDialog({ kind: "alert", title: "Probe" })
            magerie.dialog.showAlert({ title: "Probe", message: "Liveness", buttons: ["OK", "Cancel"] }, i => { answer = i })
            expect(await presented()).toBe(true)
            // Liveness: the alert's callback was pending, and the release took it.
            expect(magerie.dialog._releasePendingForTests()).toBe(1)

            probe("complete")
            await turns(3)
            // The dialog did answer (its handler ran and let the alert go)...
            expect(probe("state").alive).toBe(false)
            // ...and the answer went nowhere.
            expect(answer).toBe(-1)
        } finally {
            probe("disarm")
        }
    })

    test("an eyedropper pick after the release calls nothing", async () => {
        if (!probe("state").supported) return skip(missing("dialog-probe"))
        probe("arm")
        try {
            const got: { color: string | null } = { color: null }
            magerie.dialog.showEyedropper(r => { got.color = r.color })
            expect(await presented()).toBe(true)
            expect(magerie.dialog._releasePendingForTests()).toBe(1)

            probe("complete")
            await turns(3)
            expect(probe("state").alive).toBe(false)
            expect(got.color).toBe(null)
        } finally {
            probe("disarm")
        }
    })

    test("an answered dialog is no longer pending", async () => {
        if (!probe("state").alerts) return skip(missing("alert-probe"))
        probe("arm")
        try {
            let answer = -1
            expectDialog({ kind: "alert", title: "Probe" })
            magerie.dialog.showAlert({ title: "Probe", message: "Answered", buttons: ["OK"] }, i => { answer = i })
            expect(await presented()).toBe(true)
            probe("complete")
            expect(answer).toBe(0)
            expect(magerie.dialog._releasePendingForTests()).toBe(0)
        } finally {
            probe("disarm")
        }
    })
})

describe("a dialog belongs to the window that asked (#748)", () => {
    test("the alert is a sheet on this App's window, not the key window", async () => {
        if (!probe("state").alerts) return skip(missing("alert-probe"))
        probe("arm")
        try {
            expectDialog({ kind: "alert", title: "Probe" })
            magerie.dialog.showAlert({ title: "Probe", message: "Owner", buttons: ["OK"] }, () => {})
            expect(await presented()).toBe(true)
            expect(probe("state").sheet).toBe("owner")
            probe("complete")
        } finally {
            probe("disarm")
        }
    })
})
