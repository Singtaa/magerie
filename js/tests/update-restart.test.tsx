// Restart on the "Update ready" card asks to save, as closing the window does (#1512).
//
// On Windows it quit with no question, and the clean quit took the crash
// backups with it: the work was gone. Here the card, the updater and the
// prompt are the real ones; only the download is pretended (_commandForTests).
// Under --test the prompt's answer is recorded, never acted on, so the window
// stays and "installs" tells what the end of the process would do.

import React from "react"

import {
    describeIf, test, expect, afterEach, wallSleep, mountTestHarness, withAppProviders,
    click, flushAll, elementExists, expectElement,
} from "./framework"
import { NotificationArea, NotificationProvider } from "../src/notifications"
import { UpdateReadyNotifier, UPDATE_READY_NOTIFICATION_ID } from "../src/updater"
import { offersUpdates } from "../src/distribution"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS_DIRECT = isWindowsPlatform() && offersUpdates()
const MUST = { mustRun: "Restart's save question", timeout: 20000 }
const CARD = `notification-${UPDATE_READY_NOTIFICATION_ID}`

const updater = (command: "ready" | "idle" | "installs"): boolean => magerie.updater._commandForTests!(command)
const prompt = (answer?: "cancel" | "dontSave"): boolean => magerie.injectDocumentCommand("closePrompt", answer)
const arm = (): boolean => magerie.injectDocumentCommand("closePromptArmForTests")

/** Until `cond` holds, or `ms` of wall time. */
async function until(cond: () => boolean, ms: number): Promise<boolean> {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) {
        await wallSleep(10)
        flushAll()
    }
    return cond()
}

async function showCard(): Promise<void> {
    mountTestHarness(withAppProviders(
        <NotificationProvider>
            <UpdateReadyNotifier />
            <NotificationArea />
        </NotificationProvider>
    ))
    expect(updater("ready"), "liveness: the updater takes the pretended download").toBe(true)
    expect(await until(() => elementExists(CARD), 3000), "liveness: the card is up").toBe(true)
}

describeIf(WINDOWS_DIRECT, "Restart to update asks to save (#1512)", () => {
    afterEach(async () => {
        if (prompt()) prompt("cancel")
        await until(() => !prompt(), 8000)
        magerie.document!.setDirty(false)
        updater("idle")
    })

    test("Cancel keeps the app and the card, and a second press asks again", MUST, async () => {
        await showCard()
        magerie.document!.setDirty(true)
        for (const press of ["first", "second"]) {
            expect(arm(), "liveness: the prompt is armed").toBe(true)
            click(`${CARD}-action`)
            expect(await until(prompt, 8000), `${press} press: the save question comes`).toBe(true)
            expect(updater("installs"), `${press} press: nothing installs while the question is open`).toBe(false)
            expect(prompt("cancel")).toBe(true)
            expect(await until(() => !prompt(), 8000), `${press} press: the question closes`).toBe(true)
            expect(updater("installs"), `${press} press: nothing installs after Cancel`).toBe(false)
            expect(magerie.updater.state, `${press} press: the update still waits`).toBe("ready")
            expectElement(CARD).toBeVisible()
        }
    })

    test("the update goes in only once the question is answered", MUST, async () => {
        await showCard()
        magerie.document!.setDirty(true)
        expect(arm(), "liveness: the prompt is armed").toBe(true)
        click(`${CARD}-action`)
        expect(await until(prompt, 8000), "the save question comes").toBe(true)
        expect(updater("installs"), "not before the answer").toBe(false)
        expect(prompt("dontSave")).toBe(true)
        expect(await until(() => updater("installs"), 8000), "Don't Save: it installs when the process ends").toBe(true)
    })
}, { platformGated: !WINDOWS_DIRECT })
