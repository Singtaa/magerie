// The app's layer order (#1044, styles/appLayers.ts): dialogs, then notices,
// then the crash-recovery dialog, then what the person opened, then tooltips.
// Checked by what paints in front where two surfaces overlap, in the production
// App. The open title bar menu over a toast is in titlebar-menu.test.

import React from "react"
import { View } from "magerie-react"
import { API_BASE } from "../src/api-target"
import { AppLayer } from "../src/components"
import { describe, test, expect, afterEach, mountTestHarness, click, elementExists, expectElement, getRect, settle, stubNative } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { saveSettingsKeys } from "../src/settings"

/** Named elements that paint at the element's centre, back to front. */
function paintedAtCentre(testId: string): string[] {
    const r = getRect(testId)
    return magerie.paintedElementsAt(r.x + r.width / 2, r.y + r.height / 2).map(e => e.split(" > ")[0])
}

describe("AppLayer: the table decides, not JSX order (#1044)", () => {
    test("a popover layer written first paints and takes the press above a notice layer written after it", () => {
        const box = { position: "absolute", left: 20, top: 20, width: 100, height: 60 } as const
        mountTestHarness(
            <View testID="layers-root" style={{ width: 300, height: 200 }}>
                <AppLayer name="popover"><View testID="layer-popover" style={{ ...box, backgroundColor: "#3366ff" }} /></AppLayer>
                <AppLayer name="notice"><View testID="layer-notice" style={{ ...box, backgroundColor: "#ff6633" }} /></AppLayer>
            </View>
        )
        const painted = paintedAtCentre("layer-popover")
        // Liveness: both paint at the point.
        expect(painted).toContain("layer-notice")
        expect(painted.lastIndexOf("layer-popover")).toBeGreaterThan(painted.lastIndexOf("layer-notice"))
        expect(magerie.pressReceipt("layer-popover")!.reachedTarget).toBe(true)
    })

    test("an empty layer mounts nothing", () => {
        mountTestHarness(
            <View testID="layers-root" style={{ width: 300, height: 200 }}>
                <AppLayer name="dialog">{false}{null}</AppLayer>
                <View testID="layer-sibling" style={{ width: 10, height: 10 }} />
            </View>
        )
        const root = magerie.snapshotElementTree()!
        const find = (n: { testId: string | null; children: unknown[] }): { children: unknown[] } | null =>
            n.testId === "layers-root" ? n : (n.children as typeof n[]).map(find).find(Boolean) ?? null
        expect(find(root)!.children.length).toBe(1)
    })
})

describe("app layers: a dialog's own feedback shows above its scrim (#1044)", () => {
    afterEach(() => {
        mountTestHarness(<></>)
        saveSettingsKeys({ authToken: undefined, authEmail: undefined, authApi: undefined })
        for (const e of magerie.progress.getSnapshot()) {
            magerie.progress.cancel(e.id)
            magerie.progress.clear(e.id)
        }
    })

    test("About > Check for Updates: the toast paints above About's scrim", async () => {
        // A signed-in released build: one from source has no such button, and
        // signed out it asks for sign-in instead of checking. Offline keeps
        // the stored sign-in; the check is a no-op.
        stubNative(magerie, "buildFlavor", "direct")
        stubNative(magerie, "isDevBuild", false)
        stubNative(magerie.http, "request", ((_opts: { url: string }, cb: (r: { ok: boolean; error?: string }) => void) => {
            cb({ ok: false, error: "offline in tests" })
        }) as typeof magerie.http.request)
        if (magerie.updater) stubNative(magerie.updater, "checkForUpdates", () => {})
        mountProductionApp({ settings: { authToken: "tok_1", authEmail: "artist@example.com", authApi: API_BASE } })
        click("titlebar-menu-button")
        click("titlebar-menu-item-about")
        click("about-dialog-check-updates")
        const entry = () => magerie.progress.getSnapshot().find(e => e.label === "Checking for updates")
        await settle("the check's toast", () => {
            const e = entry()
            return !!e && elementExists(`progress-toast-${e.id}`)
        }, { pump: "clock" })
        const toast = `progress-toast-${entry()!.id}`
        // Liveness: About is still open and its scrim covers the toast's point.
        expectElement("about-dialog").toBeVisible()
        const painted = paintedAtCentre(toast)
        expect(painted).toContain("about-dialog-backdrop")
        // The toast is in front of it. Relative order: the always-mounted layer
        // wrappers are transparent and cover the window, so they paint frontmost.
        expect(painted.lastIndexOf(toast)).toBeGreaterThan(painted.lastIndexOf("about-dialog-backdrop"))

        // The acknowledgement's 2.5 s wait goes with the App (#897).
        const acks = () => magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "endUpdateCheckAck").length
        const armed = acks()
        mountTestHarness(<View />)
        expect(`armed: ${armed}, left: ${acks()}`).toBe("armed: 1, left: 0")
    })
})
