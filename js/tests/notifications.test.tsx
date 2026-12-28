// Notification system (js/src/notifications) — the top-right stack that
// replaced the two self-positioned pills.
//
// The bug this pins: UpdateReadyBadge and SignInNudge both hardcoded
// `position:absolute; top:8; right:8`, so each covered the titlebar's tool
// pill AND, when both were up, each other. The anchoring block below asserts
// geometrically that neither can happen again.
//
// Timing is driven with mock timers (the provider's enter/exit scheduling)
// plus magerie.advanceTime (the native opacity/transform transition). Both are
// needed: firing the JS timer only flips the requested opacity, the animation
// still has to run.

import React from "react"
import { View } from "magerie-react"

import {
    describe, test, expect, beforeEach, afterEach,
    mountTestHarness, withAppProviders, click, flushAll,
    getRect, getText, getVisibility, elementExists,
    expectElement, auditLayout,
    installMockTimers, uninstallMockTimers,
    type MockTimerHandle, stubNative,
} from "./framework"

import {
    NotificationArea,
    NotificationProvider,
    useNotifications,
    NOTIFICATION_EXIT_MS,
    type NotificationSpec,
    type NotificationsApi,
} from "../src/notifications"
import { UpdateReadyNotifier, UPDATE_READY_NOTIFICATION_ID } from "../src/updater"
import { SignInNudge, SIGNIN_NUDGE_NOTIFICATION_ID } from "../src/license"
import { TitleBar } from "../src/panels"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import type { AuthState } from "../src/auth"
import { isWindowsPlatform } from "../src/utils"

registerUiIcons()
registerAppIcons()

const noop = () => {}

/**
 * The pill the notification stack hangs under. macOS keeps the tools pill
 * top-right; Windows gives that corner to the caption buttons and swaps the
 * pills, so the meta pill is the top-right one there (#529).
 */
const TOP_RIGHT_PILL_ID = isWindowsPlatform() ? "titlebar-meta-pill" : "titlebar-tools-pill"

// Harness

/** Imperative handle onto the live provider, captured on mount. */
let api: NotificationsApi | null = null

function ApiCapture(): null {
    api = useNotifications()
    return null
}

function notify(spec: NotificationSpec): void {
    if (!api) throw new Error("notify(): no NotificationProvider mounted")
    api.notify(spec)
    flushAll()
}

interface HarnessOptions {
    /** Mount the real TitleBar so the tool pill is present to collide with. */
    withTitleBar?: boolean
    /**
     * Width of the harness root the area right-anchors against. Default 1200.
     *
     * Tests that call `magerie.readPixel` must narrow this: readback is bounded
     * by the REAL test window, which is smaller than 1200, and `setWindowSize`
     * does not help - `App::SetWindowSize` only resizes the logical root and
     * leaves `renderer->Resize()` to platform code. So layout happily reports
     * rects out at x=1184 while the framebuffer stops short of them, and
     * readPixel there returns null. Layout-only tests can ignore this.
     */
    rootWidth?: number
    children?: React.ReactNode
}

function mountArea({ withTitleBar = false, rootWidth = 1200, children }: HarnessOptions = {}): void {
    api = null
    mountTestHarness(
        withAppProviders(
            <SettingsProvider>
                <NotificationProvider>
                    <View testID="harness-root" style={{ width: rootWidth, height: 760 }}>
                        <ApiCapture />
                        <NotificationArea />
                        {withTitleBar ? (
                            <TitleBar
                                documentName="Untitled"
                                isDirty={false}
                                onAction={noop}
                                activeTool="pointer"
                                isPlaying={false}
                                gridSnapEnabled={false}
                                gridSize={20}
                                gridMajorEvery={5}
                            />
                        ) : null}
                        {children}
                    </View>
                </NotificationProvider>
            </SettingsProvider>,
        ),
    )
}

/**
 * Fire the provider's lifecycle timers (enter 16 ms, removal 200 ms), then run
 * the native transition. `fireUpTo` rather than `fireAll` on purpose: a card's
 * `durationMs` countdown is a pending timer too, and settling must not
 * fast-forward it.
 */
function settle(timers: MockTimerHandle, ms = NOTIFICATION_EXIT_MS + 60): void {
    timers.fireUpTo(NOTIFICATION_EXIT_MS)
    flushAll()
    magerie.advanceTime(ms)
    flushAll()
}

function opacityOf(testID: string): number {
    return getVisibility(testID).effectiveOpacity
}

const SPEC_A: NotificationSpec = { id: "a", title: "First notice", body: "Body of the first.", tone: "accent", priority: 10 }
const SPEC_B: NotificationSpec = { id: "b", title: "Second notice", body: "Body of the second.", tone: "neutral" }

let timers: MockTimerHandle

// beforeEach/afterEach register on the enclosing describe only (they are
// silently dropped at module scope), so every suite below opts in explicitly.
function setUp(): void {
    magerie.setWindowSize(1200, 760)
    timers = installMockTimers()
}

function tearDown(): void {
    uninstallMockTimers()
    api = null
}

// Anchoring — the reported bug

describe("NotificationArea - anchoring", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("hangs below the titlebar and never covers the tool pill", () => {
        mountArea({ withTitleBar: true })
        notify(SPEC_A)
        settle(timers)

        const pill = getRect(TOP_RIGHT_PILL_ID)
        const area = getRect("notification-area")
        const card = getRect("notification-a")

        // The whole stack starts below the pill's bottom edge.
        expect(area.y >= pill.y + pill.height).toBe(true)
        expect(card.y >= pill.y + pill.height).toBe(true)

        // And the pill is still hit-testable — the old badges occluded it.
        // Check the pill the stack actually hangs under (see TOP_RIGHT_PILL_ID).
        expectElement(TOP_RIGHT_PILL_ID).toBeVisible()
        expectElement("notification-a").toBeVisible()
    })

    test("hugs the window edge on Windows, lines up with the tool pill on macOS", () => {
        mountArea({ withTitleBar: true })
        notify(SPEC_A)
        settle(timers)

        const card = getRect("notification-a")

        if (isWindowsPlatform()) {
            // The caption buttons own the top-right corner and TitleBar puts
            // the tools pill LEFT, so no pill sits above the stack: it hugs
            // the window edge as a corner toast instead. The close button is
            // flush right (Fitt's law), so its right edge IS the window's.
            // Asserting alignment to the tools pill here was the #529 test
            // bug - it measured a LEFT-hand pill on Windows.
            const close = getRect("titlebar-win-close")
            const windowRight = close.x + close.width
            const inset = windowRight - (card.x + card.width)
            expect(inset).toBeGreaterThanOrEqual(15)
            expect(inset).toBeLessThanOrEqual(17)
            // ...and the stack clears the caption column vertically, so
            // hugging the edge can never hide min/max/close behind a card.
            expect(card.y).toBeGreaterThanOrEqual(close.y + close.height)
        } else {
            // macOS keeps the tools pill top-right; they share one right edge.
            const pill = getRect("titlebar-tools-pill")
            const delta = Math.abs((card.x + card.width) - (pill.x + pill.width))
            expect(delta).toBeLessThanOrEqual(1)
        }
    })

    test("two notifications stack instead of covering each other", () => {
        mountArea()
        notify(SPEC_A)
        notify(SPEC_B)
        settle(timers)

        const a = getRect("notification-a")
        const b = getRect("notification-b")

        // Disjoint vertically, higher priority on top.
        expect(a.y + a.height <= b.y).toBe(true)
        expectElement("notification-a").toBeVisible()
        expectElement("notification-b").toBeVisible()
    })

    test("priority outranks insertion order", () => {
        mountArea()
        // Publish the low-priority one FIRST; priority must still win.
        notify({ id: "low", title: "Low", priority: 0 })
        notify({ id: "high", title: "High", priority: 10 })
        settle(timers)

        expect(getRect("notification-high").y < getRect("notification-low").y).toBe(true)
    })

    test("area unmounts entirely when nothing is pending", () => {
        mountArea()
        expect(elementExists("notification-area")).toBe(false)
        notify(SPEC_A)
        settle(timers)
        expect(elementExists("notification-area")).toBe(true)
    })
})

// Enter / exit fade

describe("NotificationCard - fade lifecycle", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("enters from transparent, settles at full opacity", () => {
        mountArea()
        notify(SPEC_A)

        // Enter timer has not fired: the card is mounted but invisible, which
        // is what gives the transition a "before" value to run from.
        expect(elementExists("notification-a")).toBe(true)
        expect(opacityOf("notification-a")).toBe(0)

        settle(timers)
        expect(opacityOf("notification-a")).toBe(1)
    })

    test("dismiss fades out over NOTIFICATION_EXIT_MS, then unmounts", () => {
        mountArea()
        notify(SPEC_A)
        settle(timers)
        expect(opacityOf("notification-a")).toBe(1)

        click("notification-a-dismiss")
        flushAll()

        // Still mounted (it has to be, to fade) and on its way out.
        expect(elementExists("notification-a")).toBe(true)
        magerie.advanceTime(NOTIFICATION_EXIT_MS / 2)
        flushAll()
        const mid = opacityOf("notification-a")
        expect(mid < 1).toBe(true)
        expect(mid > 0).toBe(true)

        // Removal timer fires only after the fade window.
        settle(timers)
        expect(elementExists("notification-a")).toBe(false)
    })

    test("dismissing one card leaves the other alone", () => {
        mountArea()
        notify(SPEC_A)
        notify(SPEC_B)
        settle(timers)

        click("notification-a-dismiss")
        flushAll()
        settle(timers)

        expect(elementExists("notification-a")).toBe(false)
        expectElement("notification-b").toBeVisible()
    })

    test("onDismiss fires exactly once", () => {
        mountArea()
        let dismissed = 0
        notify({ ...SPEC_A, onDismiss: () => { dismissed++ } })
        settle(timers)

        click("notification-a-dismiss")
        flushAll()
        click("notification-a-dismiss")   // second click during the fade
        flushAll()
        settle(timers)

        expect(dismissed).toBe(1)
    })

    test("dismissible:false renders no dismiss affordance", () => {
        mountArea()
        notify({ id: "sticky", title: "Sticky", dismissible: false })
        settle(timers)
        expect(elementExists("notification-sticky-dismiss")).toBe(false)
        expectElement("notification-sticky").toBeVisible()
    })
})

// Actions + update-in-place

describe("NotificationCard - actions", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("action fires and dismisses by default", () => {
        mountArea()
        let pressed = 0
        notify({ ...SPEC_A, action: { label: "Do it", onPress: () => { pressed++ } } })
        settle(timers)

        expectElement("notification-a-action").toBeVisible()
        click("notification-a-action")
        flushAll()
        expect(pressed).toBe(1)

        settle(timers)
        expect(elementExists("notification-a")).toBe(false)
    })

    test("dismissOnPress:false keeps the card up", () => {
        mountArea()
        let pressed = 0
        notify({ ...SPEC_A, action: { label: "Stay", onPress: () => { pressed++ }, dismissOnPress: false } })
        settle(timers)

        click("notification-a-action")
        flushAll()
        settle(timers)

        expect(pressed).toBe(1)
        expectElement("notification-a").toBeVisible()
    })

    test("re-notifying the same id updates in place without duplicating", () => {
        mountArea()
        notify({ id: "a", title: "Before" })
        settle(timers)
        const before = getRect("notification-a")

        notify({ id: "a", title: "After", body: "Now with a body." })
        flushAll()

        expect(getText("notification-a-title")).toBe("After")
        expectElement("notification-a-body").toBeVisible()
        // Same slot, no re-entry flash: still fully opaque right after update.
        expect(opacityOf("notification-a")).toBe(1)
        expect(getRect("notification-a").y).toBe(before.y)
    })

    test("durationMs auto-dismisses", () => {
        mountArea()
        notify({ id: "temp", title: "Temporary", durationMs: 1000 })
        settle(timers)
        expectElement("notification-temp").toBeVisible()

        // The card's duration timer, then the provider's removal timer.
        timers.fireAll()
        flushAll()
        settle(timers)
        expect(elementExists("notification-temp")).toBe(false)
    })

    // Connect then disconnect a few seconds later: the Disconnect card
    // replaced the Connect one under its id and kept the old countdown, so it
    // went in a fraction of a second. A replaced card gets its own full time.
    test("re-notifying the same id restarts the countdown at its full time", () => {
        mountArea()
        const countdowns = () => timers.list().filter(t => t.delay === 3000)
        notify({ id: "agent", title: "Connected", durationMs: 3000 })
        settle(timers)
        const first = countdowns()
        expect(first.length).toBe(1)

        notify({ id: "agent", title: "Disconnected", durationMs: 3000 })
        settle(timers)
        const second = countdowns()
        expect(second.length).toBe(1)
        // The first card's countdown is gone, so it cannot end the second.
        expect(second[0].id === first[0].id).toBe(false)
        expect(getText("notification-agent-title")).toBe("Disconnected")
        expect(opacityOf("notification-agent")).toBe(1)

        // The new countdown, then the exit: the second card goes on its own time.
        timers.fireAll()
        flushAll()
        settle(timers)
        expect(elementExists("notification-agent")).toBe(false)
    })
})

// Layout + contrast

describe("NotificationCard - layout and contrast", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("title, body and action all readable; layout audit clean", () => {
        mountArea()
        notify({
            id: "a",
            title: "Update ready",
            body: "Restart to install the new version.",
            tone: "accent",
            action: { label: "Restart", onPress: noop },
        })
        settle(timers)

        expectElement("notification-a-title").toMeetWCAG("AA")
        expectElement("notification-a-body").toMeetWCAG("AA")
        expectElement("notification-a-action-label").toMeetWCAG("AA")

        expectElement("notification-a-title").toBeInsideOf("notification-a")
        expectElement("notification-a-body").toBeInsideOf("notification-a")
        expectElement("notification-a-action").toBeInsideOf("notification-a")
        expectElement("notification-a-dismiss").toBeInsideOf("notification-a")
        expectElement("notification-a-tone").toBeInsideOf("notification-a")

        expect(auditLayout("notification-area").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("title does not run under the dismiss button", () => {
        mountArea()
        notify({ id: "a", title: "A fairly long notification title here", dismissible: true })
        settle(timers)

        const title = getRect("notification-a-title")
        const dismissBtn = getRect("notification-a-dismiss")
        expect(title.x + title.width <= dismissBtn.x).toBe(true)
    })

    test("tone stripe is clipped to the card, and neutral draws none", () => {
        mountArea()
        notify(SPEC_A)   // accent
        notify(SPEC_B)   // neutral
        settle(timers)

        const card = getRect("notification-a")
        const stripe = getRect("notification-a-tone")
        expect(stripe.width).toBe(3)
        // Flush to the card's edges — the pill's overflow:hidden clips it back
        // to the rounded silhouette. A stripe that extended past the corners
        // is exactly the artifact this pins.
        expect(stripe.x).toBe(card.x)
        expect(stripe.y).toBe(card.y)
        expect(stripe.height).toBe(card.height)

        // Neutral flags nothing, so it draws nothing.
        expect(elementExists("notification-b-tone")).toBe(false)
    })

    test("tone stripe does not paint outside the card's rounded corner", () => {
        // Narrow root on purpose: this is a readPixel test and the card is
        // right-anchored, so the default 1200 root parks it outside the
        // readback region (see HarnessOptions.rootWidth).
        mountArea({ rootWidth: 700 })
        notify(SPEC_A)   // accent tone → cyan stripe
        settle(timers)

        const card = getRect("notification-a")
        magerie.flushLayout()
        magerie.forceRender()

        // A point 1.5px diagonally in from the corner: inside the stripe's
        // straight-bar bounds, but OUTSIDE the radius-10 rounded rect. The
        // unclipped stripe painted here, which is what made it read as a
        // detached floating bar.
        const px = magerie.readPixel(Math.round(card.x + 1.5), Math.round(card.y + 1.5))
        expect(px).not.toBeNull()
        if (!px) return
        // colors.accent is #3fc7eb — bright cyan. Anything close to it here
        // means the stripe escaped the silhouette.
        const looksAccent = px.g > 150 && px.b > 180
        expect(looksAccent).toBe(false)
    })
})

// Publishers — the two real notifications, together

const signedOut: AuthState = { isAuthenticated: false }
const signedIn: AuthState = { isAuthenticated: true, token: "tok_1", email: "a@b.c", username: "Artist" }

interface UpdaterStub {
    state: "idle" | "downloading" | "ready"
    onStateChanged: (cb: (s: "idle" | "downloading" | "ready") => void) => { unsubscribe: () => void }
    installPendingUpdate: () => void
}

function withUpdaterStub(state: UpdaterStub["state"], onInstall: () => void): () => void {
    const host = magerie as unknown as { updater?: UpdaterStub }
    const original = host.updater
    host.updater = {
        state,
        onStateChanged: () => ({ unsubscribe: noop }),
        installPendingUpdate: onInstall,
    }
    return () => { host.updater = original }
}

describe("Update-ready + sign-in notifications", () => {
    // The nudge never publishes on a Steam build, so pin the flavor these
    // tests assume; otherwise `./test.sh --steam` fails every nudge test.
    beforeEach(() => {
        setUp()
        stubNative(magerie, "buildFlavor", "direct")
    })
    afterEach(() => {
        tearDown()
    })

    test("both publish at once and stack without overlapping", () => {
        const restore = withUpdaterStub("ready", noop)
        try {
            mountArea({
                children: (
                    <>
                        <UpdateReadyNotifier />
                        <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} />
                    </>
                ),
            })
            settle(timers)

            const update = getRect(`notification-${UPDATE_READY_NOTIFICATION_ID}`)
            const signin = getRect(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)

            expectElement(`notification-${UPDATE_READY_NOTIFICATION_ID}`).toBeVisible()
            expectElement(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`).toBeVisible()
            // Update ready is the more actionable one — it sits on top.
            expect(update.y + update.height <= signin.y).toBe(true)
        } finally {
            restore()
        }
    })

    test("update-ready action calls installPendingUpdate", () => {
        let installed = 0
        const restore = withUpdaterStub("ready", () => { installed++ })
        try {
            mountArea({ children: <UpdateReadyNotifier /> })
            settle(timers)
            click(`notification-${UPDATE_READY_NOTIFICATION_ID}-action`)
            flushAll()
            expect(installed).toBe(1)
        } finally {
            restore()
        }
    })

    test("no update-ready notification while the updater is idle", () => {
        const restore = withUpdaterStub("idle", noop)
        try {
            mountArea({ children: <UpdateReadyNotifier /> })
            settle(timers)
            expect(elementExists(`notification-${UPDATE_READY_NOTIFICATION_ID}`)).toBe(false)
        } finally {
            restore()
        }
    })

    test("sign-in nudge: action opens Settings, dismiss retracts for the session", () => {
        let opened = 0
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={() => { opened++ }} enabled={true} />,
        })
        settle(timers)

        expectElement(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`).toBeVisible()
        click(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}-action`)
        flushAll()
        expect(opened).toBe(1)

        settle(timers)
        expect(elementExists(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)).toBe(false)
    })

    // #592: the card is a once-per-INSTALLATION prompt. Its own `dismissed`
    // state is session-only, so without the persisted flag every cold start
    // re-published it. These pin both directions of the flag.
    test("sign-in nudge: alreadyShown suppresses it entirely (once per install, #592)", () => {
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} alreadyShown={true} />,
        })
        settle(timers)

        expect(elementExists(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)).toBe(false)
    })

    test("sign-in nudge: reports first publish so the host can persist it (#592)", () => {
        let shown = 0
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} onShown={() => { shown++ }} />,
        })
        settle(timers)

        // Liveness gate: the card really published, so the count below is not
        // passing for free.
        expectElement(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`).toBeVisible()
        expect(shown).toBe(1)
    })

    test("sign-in nudge stays down once dismissed", () => {
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} />,
        })
        settle(timers)

        click(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}-dismiss`)
        flushAll()
        settle(timers)
        settle(timers)

        expect(elementExists(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)).toBe(false)
    })

    // Steam updates the app itself, so a card asking the user to sign in "to
    // keep receiving updates" is false there, and an update affordance the
    // Steam rule forbids. The
    // nudge was mounted with no buildFlavor gate. `enabled` is forced on, so
    // only the flavor can keep it down.
    test("sign-in nudge never publishes on a Steam build (Steam rule)", () => {
        // Liveness: the same mount publishes on a direct build.
        stubNative(magerie, "buildFlavor", "direct")
        let shownDirect = 0
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} onShown={() => { shownDirect++ }} />,
        })
        settle(timers)
        expectElement(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`).toBeVisible()
        expect(shownDirect).toBe(1)

        // mountArea remounts from scratch (mountTestHarness unmounts first).
        stubNative(magerie, "buildFlavor", "steam")
        let shownSteam = 0
        mountArea({
            children: <SignInNudge authState={signedOut} onOpenSettings={noop} enabled={true} onShown={() => { shownSteam++ }} />,
        })
        settle(timers)
        expect(elementExists(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)).toBe(false)
        // Nor does it spend the once-per-install flag (#592) on a card it never showed.
        expect(shownSteam).toBe(0)
    })

    test("no sign-in nudge when signed in", () => {
        mountArea({
            children: <SignInNudge authState={signedIn} onOpenSettings={noop} enabled={true} />,
        })
        settle(timers)
        expect(elementExists(`notification-${SIGNIN_NUDGE_NOTIFICATION_ID}`)).toBe(false)
    })
})
