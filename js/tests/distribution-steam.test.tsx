// What a build offers by its flavour, through the production App (#922 M6,
// src/distribution). A Steam build gets its updates and its license from
// Steam, so About shows no Check for Updates and no Account section offers a
// magerie.com purchase or an update sign-in.
// Each flavour opens the same surfaces: the direct build is the liveness
// that the control exists and the surface rendered. The sign-in nudge's
// flavour pin is in notifications.test; the buy button's (signed in,
// unlicensed) in license-account.test.

import { describe, test, expect, expectElement, elementExists, flushAll, stubNative, getText, click } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { _setSharePausedForTests } from "../src/share/testing"

/** Every testID that offers an update or a magerie.com purchase. */
const OFFER_IDS = ["about-dialog-check-updates", "account-buy", "notification-license.signin-nudge"]

function testIdsInTree(): string[] {
    type Snap = { testId?: string; children?: Snap[] }
    const out: string[] = []
    const walk = (n: Snap) => { if (n.testId) out.push(n.testId); (n.children ?? []).forEach(walk) }
    walk(magerie.snapshotElementTree() as Snap)
    return out
}

function mountAs(flavor: "direct" | "steam"): void {
    stubNative(magerie, "buildFlavor", flavor)
    mountProductionApp()
}

/** Pick an item of the title bar's menu, as a person does (both platforms;
 *  the Mac's app menu is a separate path, app-menu-about.test). */
function openFromMenu(item: "about" | "settings"): void {
    click("titlebar-menu-button")
    flushAll()
    click(`titlebar-menu-item-${item}`)
    flushAll()
}

describe("a Steam build offers no update or magerie.com purchase (#922 M6)", () => {
    test("About: Check for Updates on a released direct build, none on Steam or built from source", () => {
        stubNative(magerie, "isDevBuild", true)
        mountAs("direct")
        openFromMenu("about")
        expectElement("about-dialog-version").toBeVisible()
        expect(testIdsInTree()).not.toContain("about-dialog-check-updates")

        stubNative(magerie, "isDevBuild", false)
        mountAs("direct")
        openFromMenu("about")
        expectElement("about-dialog").toBeVisible()
        expectElement("about-dialog-check-updates").toBeVisible()

        mountAs("steam")
        openFromMenu("about")
        // Liveness: the dialog rendered, version row and all.
        expectElement("about-dialog").toBeVisible()
        expectElement("about-dialog-version").toBeVisible()
        expect(testIdsInTree().filter(id => OFFER_IDS.includes(id))).toEqual([])
    })

    test("Settings: the direct build's Account section is for updates; on Steam, with share paused, there is none", () => {
        _setSharePausedForTests(true)
        mountAs("direct")
        openFromMenu("settings")
        expectElement("settings-nav-account").toBeVisible()
        click("settings-nav-account")
        flushAll()
        expect(getText("account-signin-intro")).toContain("Early Access license")

        mountAs("steam")
        openFromMenu("settings")
        // Liveness: Settings opened.
        expectElement("settings-nav-general").toBeVisible()
        expect(elementExists("settings-nav-account")).toBe(false)
        expect(elementExists("account-signin-intro")).toBe(false)
        expect(testIdsInTree().filter(id => OFFER_IDS.includes(id))).toEqual([])
    })

    test("Settings on Steam with share on: an Account section for publishing, naming no update or license", () => {
        _setSharePausedForTests(false)
        mountAs("steam")
        openFromMenu("settings")
        expectElement("settings-nav-account").toBeVisible()
        click("settings-nav-account")
        flushAll()
        const intro = getText("account-signin-intro")
        expect(intro).toContain("publish")
        expect(intro.toLowerCase()).not.toContain("update")
        expect(intro).not.toContain("license")
        expect(testIdsInTree().filter(id => OFFER_IDS.includes(id))).toEqual([])
    })
})
