// The Settings Account section (js/src/license/AccountSection.tsx): the
// app's only sign-in surface, plus license status display. There is no
// launch gate by design (licensing is enforced at the download/update
// layer); these tests cover the section's three states and the magic-link
// machine. All network is injected.

import React from "react"
import {
    describe, test, expect,
    mountWithProviders, expectElement, auditLayout,
    click, type as typeText, flushAll, installMockTimers, uninstallMockTimers, elementExists, getText, stubNative } from "./framework"
import { flushAndRender, getRect } from "./framework"
import { AccountSection } from "../src/license"
import type { FetchEntitlementsFn } from "../src/license"
import { SettingsPage } from "../src/settings"
import { getDefaultSettings } from "../src/settings"
import { storedSession } from "../src/auth"
import type { AuthState } from "../src/auth"

const noop = () => {}

/** Every Text string under the element with `testId` (the whole window when
 *  null), joined by "|". Section and row descriptions carry no testID. */
function textUnder(testId: string | null): string {
    type Snap = { testId?: string; text?: string; children?: Snap[] }
    const find = (n: Snap): Snap | null => {
        if (testId === null || n.testId === testId) return n
        for (const c of n.children ?? []) { const f = find(c); if (f) return f }
        return null
    }
    const out: string[] = []
    const collect = (n: Snap) => { if (n.text) out.push(n.text); (n.children ?? []).forEach(collect) }
    const node = find(magerie.snapshotElementTree() as Snap)
    if (node) collect(node)
    return out.join("|")
}


const signedOut: AuthState = { isAuthenticated: false }
const signedIn: AuthState = { isAuthenticated: true, token: "tok_1", email: "artist@example.com", username: "RoyalWren64" }

const entitled: FetchEntitlementsFn = (_t, cb) =>
    cb({ ok: true, data: { earlyAccess: true, issuedAt: "2026-07-28T00:00:00Z", ttlSeconds: 86400 } })
const notEntitled: FetchEntitlementsFn = (_t, cb) =>
    cb({ ok: true, data: { earlyAccess: false, issuedAt: "2026-07-28T00:00:00Z", ttlSeconds: 86400 } })
const networkDown: FetchEntitlementsFn = (_t, cb) =>
    cb({ ok: false, error: "Request failed", code: "NETWORK_ERROR" })

describe("AccountSection - signed out", () => {
    test("renders the sign-in form, passes layout audit and WCAG", () => {
        stubNative(magerie, "buildFlavor", "direct")
        mountWithProviders(
            <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                requestMagicLinkImpl={(_e, cb) => cb({ ok: true, data: { pendingToken: "p1" } })}
                pollMagicLinkStatusImpl={(_p, cb) => cb({ ok: true, data: { status: "pending" } })}
                fetchEntitlementsImpl={entitled} openUrlImpl={noop}
            />,
        )
        expectElement("account-signin-intro").toBeVisible()
        expectElement("account-signin-intro").toMeetWCAG("AA")
        expectElement("account-signin-email").toBeVisible()
        expectElement("account-signin-send").toBeVisible()
        expectElement("account-signin-email").toBeInsideOf("account-signin")
        expect(auditLayout("account-signin").filter(i => i.severity === "error")).toHaveLength(0)
        // The test binary is a development build, which has no updater.
        expect(textUnder(null)).toContain("This build doesn't update itself")
        expect(getText("account-signin-intro")).toContain("Early Access license")
    })

    test("Steam build: the copy promises no updates and names no off-Steam license (#555 D)", () => {
        // Steam delivers the updates, and a magerie.com license is bought off
        // Steam: neither belongs in a Steam build's Account section.
        stubNative(magerie, "buildFlavor", "steam")
        mountWithProviders(
            <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={entitled} openUrlImpl={noop}
            />,
        )
        // Liveness: the signed-out form rendered.
        expectElement("account-signin-intro").toBeVisible()
        const all = textUnder(null)
        expect(all).toContain("Account")
        expect(all.toLowerCase()).not.toContain("update")
        expect(all).not.toContain("Early Access")
        expect(getText("account-signin-intro")).toContain("magerie.com/share")
        expectElement("account-signin-intro").toMeetWCAG("AA")
        expect(auditLayout("account-signin").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("magic-link flow: send, poll, signed-in callback, polling stops", () => {
        const timers = installMockTimers()
        try {
            const sentTo: string[] = []
            let pollCount = 0
            let signedInWith: { token: string; email: string } | null = null
            mountWithProviders(
                <AccountSection authState={signedOut} onSignOut={noop} openUrlImpl={noop}
                    fetchEntitlementsImpl={entitled}
                    onSignedIn={(token, _u, email) => { signedInWith = { token, email } }}
                    requestMagicLinkImpl={(email, cb) => {
                        sentTo.push(email)
                        cb({ ok: true, data: { pendingToken: "pend_1" } })
                    }}
                    pollMagicLinkStatusImpl={(_p, cb) => {
                        pollCount++
                        if (pollCount < 2) cb({ ok: true, data: { status: "pending" } })
                        else cb({ ok: true, data: { status: "completed", token: "tok_new", user: { id: "u1", username: "ada", email: "ada@example.com" } } })
                    }}
                />,
            )

            typeText("account-signin-email", "ada@example.com")
            click("account-signin-send")
            flushAll()
            expect(sentTo).toEqual(["ada@example.com"])
            expectElement("account-signin-status").toBeVisible()

            timers.fireNext()
            flushAll()
            expect(signedInWith).toBe(null)
            timers.fireNext()
            flushAll()
            expect(signedInWith).not.toBe(null)
            expect(signedInWith!.token).toBe("tok_new")
            expect(timers.pending).toBe(0)   // completion stopped the chain
        } finally {
            uninstallMockTimers()
        }
    })

    test("'Resend or change email' returns to the form", () => {
        mountWithProviders(
            <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                requestMagicLinkImpl={(_e, cb) => cb({ ok: true, data: { pendingToken: "p1" } })}
                pollMagicLinkStatusImpl={(_p, cb) => cb({ ok: true, data: { status: "pending" } })}
                fetchEntitlementsImpl={entitled} openUrlImpl={noop}
            />,
        )
        typeText("account-signin-email", "typo@example.com")
        click("account-signin-send")
        flushAll()
        expectElement("account-signin-status").toBeVisible()
        click("account-signin-restart")
        flushAll()
        expectElement("account-signin-email").toBeVisible()
    })
})

describe("a saved sign-in", () => {
    const LOCAL = "http://localhost:8788/v1", OURS = "https://api.magerie.com/v1"
    const saved = { authToken: "t1", authEmail: "a@example.org", authUsername: "a" }

    test("is used only with the server that gave it", () => {
        expect(storedSession({ ...saved, authApi: OURS }, LOCAL)).toEqual({ isAuthenticated: false })
        expect(storedSession({ ...saved, authApi: LOCAL }, OURS)).toEqual({ isAuthenticated: false })
        expect(storedSession({ ...saved, authApi: LOCAL }, LOCAL).token).toBe("t1")
        expect(storedSession({ ...saved, authApi: OURS }, OURS).token).toBe("t1")
    })

    test("with no server named, it is from ours", () => {
        expect(storedSession(saved, OURS)).toEqual({ isAuthenticated: true, token: "t1", username: "a", email: "a@example.org" })
        expect(storedSession(saved, LOCAL)).toEqual({ isAuthenticated: false })
    })
})

describe("AccountSection - signed in", () => {
    test("entitled account shows details and license status", () => {
        mountWithProviders(
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={entitled} openUrlImpl={noop}
            />,
        )
        flushAll()
        expect(getText("account-license-status")).toBe("Early Access")
        expectElement("account-signout").toBeVisible()
        expect(auditLayout("account-license-row").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("bleeding edge builds: a switch for a licensed account, and no one else", () => {
        stubNative(magerie, "buildFlavor", "direct")
        const turned: boolean[] = []
        const section = (license: FetchEntitlementsFn, on: boolean) => (
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={license} openUrlImpl={noop}
                bleedingEdge={on} onBleedingEdgeChange={(v) => { turned.push(v) }}
            />
        )
        mountWithProviders(section(entitled, false))
        expectElement("account-bleeding-edge").toBeVisible()
        expect(textUnder("account-bleeding-edge")).toContain("Less tested")
        expect(auditLayout("account-bleeding-edge").filter(i => i.severity === "error")).toHaveLength(0)
        click("account-bleeding-edge-switch")
        expect(turned).toEqual([true])

        // On: it says how to go back.
        mountWithProviders(section(entitled, true))
        expect(textUnder("account-bleeding-edge")).toContain("go back to regular releases")
        click("account-bleeding-edge-switch")
        expect(turned).toEqual([true, false])

        for (const none of [notEntitled, networkDown]) {
            mountWithProviders(section(none, false))
            expectElement("account-license-row").toBeVisible()
            expect(elementExists("account-bleeding-edge")).toBe(false)
        }
        // Steam delivers its own updates.
        stubNative(magerie, "buildFlavor", "steam")
        mountWithProviders(section(entitled, false))
        expectElement("account-license-row").toBeVisible()
        expect(elementExists("account-bleeding-edge")).toBe(false)
    })

    test("a bleeding edge build with the switch off offers the regular version", () => {
        stubNative(magerie, "buildFlavor", "direct")
        const opened: string[] = []
        const section = (on: boolean) => (
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={entitled} openUrlImpl={(url) => opened.push(url)}
                bleedingEdge={on} onBleedingEdgeChange={noop}
            />
        )
        stubNative(magerie, "version", "0.1.36")
        mountWithProviders(section(false))
        expectElement("account-bleeding-edge").toBeVisible()
        expect(elementExists("account-regular-version")).toBe(false)

        stubNative(magerie, "version", "0.1.36.2")
        mountWithProviders(section(true))
        expectElement("account-bleeding-edge").toBeVisible()
        expect(elementExists("account-regular-version")).toBe(false)

        mountWithProviders(section(false))
        expectElement("account-regular-version").toBeVisible()
        expectElement("account-regular-version-label").toMeetWCAG("AA")
        expectElement("account-regular-download").toBeInsideOf("account-regular-version")
        expect(textUnder("account-regular-version")).toContain("0.1.36.2")
        expect(auditLayout("account-regular-version").filter(i => i.severity === "error")).toHaveLength(0)
        click("account-regular-download")
        expect(opened).toEqual(["https://magerie.com/account"])
    })

    test("unlicensed account shows a buy button that opens the store", () => {
        stubNative(magerie, "buildFlavor", "direct")
        const opened: string[] = []
        mountWithProviders(
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={notEntitled} openUrlImpl={(url) => opened.push(url)}
            />,
        )
        flushAll()
        expect(getText("account-license-status")).toBe("None")
        expect(textUnder("account-license-row")).toContain("No Early Access purchase on this account")
        click("account-buy")
        expect(opened).toEqual(["https://magerie.com/early-access"])
    })

    test("Steam build: unlicensed account shows the state but NO checkout button (Steam rule)", () => {
        // magerie.buildFlavor is stamped natively per build flavor (#555);
        // the titlebar suite patches it the same way.
        stubNative(magerie, "buildFlavor", "steam")
        mountWithProviders(
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={notEntitled} openUrlImpl={noop}
            />,
        )
        flushAll()
        // Liveness: the unlicensed state rendered (the row the button hangs off).
        expect(getText("account-license-status")).toBe("None")
        expect(elementExists("account-buy")).toBe(false)
        // #617: the row says the license is not linked and names no purchase,
        // which a Steam user cannot make from where they are.
        const row = textUnder("account-license-row")
        expect(row).toContain("No license linked to this account")
        expect(row.toLowerCase()).not.toContain("purchase")
        expect(row).not.toContain("Early Access")
        expectElement("account-license-row").toBeVisible()
        expect(auditLayout("account-license-row").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("entitlement fetch failure degrades to a soft message", () => {
        mountWithProviders(
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={noop}
                fetchEntitlementsImpl={networkDown} openUrlImpl={noop}
            />,
        )
        flushAll()
        expect(getText("account-license-status")).toBe("Could not check right now")
    })

    test("sign out fires the handler", () => {
        let signOuts = 0
        mountWithProviders(
            <AccountSection authState={signedIn} onSignedIn={noop} onSignOut={() => signOuts++}
                fetchEntitlementsImpl={entitled} openUrlImpl={noop}
            />,
        )
        flushAll()
        click("account-signout")
        expect(signOuts).toBe(1)
    })
})

describe("SettingsPage - Account nav integration", () => {
    test("Account leads the nav when supplied and renders the section", () => {
        mountWithProviders(
            <SettingsPage
                settings={getDefaultSettings()}
                onSettingsChange={noop}
                accountSection={
                    <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                        requestMagicLinkImpl={(_e, cb) => cb({ ok: true, data: { pendingToken: "p" } })}
                        pollMagicLinkStatusImpl={(_p, cb) => cb({ ok: true, data: { status: "pending" } })}
                        fetchEntitlementsImpl={entitled} openUrlImpl={noop}
                    />
                }
            />,
        )
        expectElement("settings-nav-account").toBeVisible()
        click("settings-nav-account")
        flushAll()
        expectElement("account-signin-email").toBeVisible()
        expectElement("account-signin-email").toBeInsideOf("settings-page")
    })

    test("sent state is fully visible inside the modal", () => {
        // Production-shaped repro for the dogfood report: after Send, the
        // status line AND a button-looking restart affordance must both
        // render inside the settings content area.
        mountWithProviders(
            <SettingsPage
                settings={getDefaultSettings()}
                onSettingsChange={noop}
                accountSection={
                    <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                        requestMagicLinkImpl={(_e, cb) => cb({ ok: true, data: { pendingToken: "p" } })}
                        pollMagicLinkStatusImpl={(_p, cb) => cb({ ok: true, data: { status: "pending" } })}
                        fetchEntitlementsImpl={entitled} openUrlImpl={noop}
                    />
                }
            />,
        )
        click("settings-nav-account")
        flushAll()
        typeText("account-signin-email", "ada@example.com")
        click("account-signin-send")
        flushAll()
        expectElement("account-signin-status").toBeVisible()
        expectElement("account-signin-status").toMeetWCAG("AA")
        expectElement("account-signin-status").toBeInsideOf("settings-content")
        expectElement("account-signin-restart").toBeVisible()
        expectElement("account-signin-restart").toBeInsideOf("settings-content")

        // Ink pin: rect-based visibility once passed while the glyphs were
        // invisible (lineHeight given as a 1.5 MULTIPLIER, but this engine
        // takes PIXELS - the text box reserved space and painted nothing).
        // Read actual framebuffer pixels inside the status rect and require
        // lit text ink over the dark settings panel.
        flushAndRender()
        const rect = getRect("account-signin-status")
        let lit = 0
        for (let y = Math.round(rect.y); y < rect.y + rect.height; y += 2) {
            for (let x = Math.round(rect.x); x < rect.x + rect.width; x += 2) {
                const p = magerie.readPixel(x, y)
                if (p && p.r + p.g + p.b > 300) lit++
            }
        }
        expect(lit).toBeGreaterThan(10)
    })

    test("initialSection deep-links straight to Account (nudge target)", () => {
        mountWithProviders(
            <SettingsPage
                settings={getDefaultSettings()}
                onSettingsChange={noop}
                initialSection="account"
                accountSection={
                    <AccountSection authState={signedOut} onSignedIn={noop} onSignOut={noop}
                        requestMagicLinkImpl={(_e, cb) => cb({ ok: true, data: { pendingToken: "p" } })}
                        pollMagicLinkStatusImpl={(_p, cb) => cb({ ok: true, data: { status: "pending" } })}
                        fetchEntitlementsImpl={entitled} openUrlImpl={noop}
                    />
                }
            />,
        )
        // No nav click: the Account content must already be showing.
        expectElement("account-signin-email").toBeVisible()
    })

    test("initialSection='account' without an accountSection falls back to General", () => {
        mountWithProviders(
            <SettingsPage settings={getDefaultSettings()} onSettingsChange={noop} initialSection="account" />,
        )
        expect(() => expectElement("account-signin-email").toBeVisible()).toThrow()
    })

    test("no accountSection prop, no Account nav entry", () => {
        mountWithProviders(
            <SettingsPage settings={getDefaultSettings()} onSettingsChange={noop} />,
        )
        expect(() => expectElement("settings-nav-account").toBeVisible()).toThrow()
    })
})

// SignInNudge is a headless publisher now — it raises a card in the top-right
// notification area instead of rendering its own pill. Its behaviour (shows
// signed out, action opens Settings, dismiss retracts for the session, hidden
// when signed in) is covered in notifications.test.tsx, which mounts the
// provider + area it needs.
