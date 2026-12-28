// The macOS app menu (Magerie > ...): About Magerie opens the app's own About
// dialog, where Check for Updates lives, and the menu has no Check for Updates
// item of its own, so updates live in one place. Windows has
// no app menu: its title bar menu is JS (titlebar-menu.test.tsx).

import React, { useEffect, useState } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, expectElement, mountTestHarness, flushAll, elementExists, wallSleep } from "./framework"
import { AboutDialog } from "../src/app"
import { routeMenuCommand } from "../src/app"

describe("routeMenuCommand", () => {
    test("About, Open Recent and Clear Menu are routed; anything else is left to the command registry", () => {
        const calls: string[] = []
        const routes = {
            openRecent: (path: string) => { calls.push(`recent ${path}`) },
            clearRecent: () => { calls.push("clear") },
            showAbout: () => { calls.push("about") },
        }
        expect(routeMenuCommand("app.about", "", routes)).toBe(true)
        expect(routeMenuCommand("app.openRecent", "/tmp/a.mage", routes)).toBe(true)
        expect(routeMenuCommand("app.openRecent", "", routes)).toBe(true)
        expect(routeMenuCommand("app.clearRecent", "", routes)).toBe(true)
        expect(routeMenuCommand("graph.undo", "", routes)).toBe(false)
        expect(calls).toEqual(["about", "recent /tmp/a.mage", "clear"])
    })
})

/** The App's menu wiring (index.tsx): routed commands, About as an overlay. */
function MenuHarness() {
    const [about, setAbout] = useState(false)
    useEffect(() => {
        magerie.setMenuCommandHandler((type: string, arg?: string) =>
            routeMenuCommand(type, arg, { openRecent: () => {}, clearRecent: () => {}, showAbout: () => setAbout(true) }))
        return () => magerie.setMenuCommandHandler(null)
    }, [])
    return (
        <View testID="menu-harness" style={{ flex: 1 }}>
            {about && <AboutDialog onClose={() => setAbout(false)} onCheckForUpdates={() => {}} />}
        </View>
    )
}

describeIf(typeof magerie !== "undefined" && magerie.platform === "macos", "macOS app menu: one About, with updates inside it", () => {
    test("About Magerie opens the app's About dialog, not the system panel; the menu has no Check for Updates", async () => {
        mountTestHarness(<MenuHarness />)
        expect(elementExists("about-dialog")).toBe(false)
        expect(magerie.injectDocumentCommand("appMenu", "Check for Updates…")).toBe(false)
        expect(magerie.injectDocumentCommand("appMenu", "Check for Updates")).toBe(false)

        // Liveness: the same press finds an item that is there.
        expect(magerie.injectDocumentCommand("appMenu", "About Magerie")).toBe(true)
        for (let i = 0; i < 100 && !elementExists("about-dialog"); i++) {
            await wallSleep(10)
            flushAll()
        }
        expect(elementExists("about-dialog")).toBe(true)
        expectElement("about-dialog-check-updates").toBeVisible()
    })
}, { platformGated: magerie.platform !== "macos" })
