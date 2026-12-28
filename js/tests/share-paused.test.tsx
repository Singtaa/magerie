// magerie.com/share hidden at launch (docs/share-hidden-at-launch.md): with
// SHARE_PAUSED on, the Publish node leaves the menus, a saved one has no way
// to publish, the share client sends nothing, and a Steam build has no Account
// section and checks no stored sign-in. Each test runs the paused state and the
// state once share is back on, so both are pinned.

import React from "react"
import { describe, test, beforeEach, expect, expectElement, elementExists, getText, flushAll, clearInput, mountTestHarness, mountWithProviders, pressKey, type, settle, primaryModifier, stubNative } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { mountProductionApp } from "./test-helpers"
import { API_BASE } from "../src/api-target"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import "../src/nodes"
import { SHARE_PAUSED, SHARE_PAUSED_MESSAGE, publish, uploadBlob, setShareAuthToken } from "../src/share"
import { _setShareHttpForTests, _setSharePausedForTests } from "../src/share/testing"
import { SettingsOverlay } from "../src/app"
import { SettingsProvider, saveSettingsKeys } from "../src/settings"

const COVER = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const signedOut = { isAuthenticated: false } as const
const noop = () => {}

/** The Omni menu on the production App, searched for "publish"; whether it lists the Publish node. */
async function omniListsPublish(): Promise<boolean> {
    mountProductionApp({ settings: { userKeybindings: [] } })
    await settle("the board", () => elementExists("node-graph"))
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    await settle("the omni menu", () => elementExists("omni-search"))
    // Liveness: the search filters.
    type("omni-search", "noise")
    await settle("the noise item", () => elementExists("omni-item-noise"))
    clearInput("omni-search")
    type("omni-search", "publish")
    await settle("the filtered list", () => !elementExists("omni-item-noise"))
    return elementExists("omni-item-publish")
}

function mountSavedPublishNode(): string {
    magerie.setWindowSize(1200, 1024)
    // As a document saved after a publish holds it.
    const node = createGraphNode({ type: "publish", x: 120, y: 60, params: { url: "https://magerie.com/s/abc1234567", published: true, needsSignIn: true } })
    mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [node], connections: [] } as Graph} onAction={noop} />)
    magerie.flushLayout()
    return node.id
}

function settingsHasAccount(): boolean {
    mountWithProviders(
        <SettingsProvider>
            <SettingsOverlay onClose={noop} auth={{ authState: signedOut, onSignedIn: noop, onSignOut: noop }} />
        </SettingsProvider>,
    )
    flushAll()
    // Liveness: Settings is up.
    expectElement("settings-page").toBeVisible()
    return elementExists("settings-nav-account")
}

/** The production App with a stored sign-in; the api paths its start asked for. */
function startupRequests(): string[] {
    const urls: string[] = []
    stubNative(magerie.http, "request", ((opts: { url: string }, cb: (r: { ok: boolean; error?: string }) => void) => {
        urls.push(opts.url)
        cb({ ok: false, error: "offline in tests" })
    }) as typeof magerie.http.request)
    try {
        mountProductionApp({ settings: { userKeybindings: [], authToken: "stored-token", authEmail: "ada@example.com", authUsername: "ada", authApi: API_BASE } })
        flushAll()
    } finally {
        mountTestHarness(<></>)
        saveSettingsKeys({ authToken: undefined, authEmail: undefined, authUsername: undefined, authApi: undefined })
    }
    return urls.filter(u => u.includes("/auth/me"))
}

describe("share paused at launch", () => {
    // Each test starts paused; the suite global restores only between suites.
    beforeEach(() => _setSharePausedForTests(true))

    test("the switch ships on", () => {
        expect(SHARE_PAUSED).toBe(true)
    })

    test("the Omni menu has no Publish node; with share on it has", async () => {
        const paused = await omniListsPublish()
        _setSharePausedForTests(false)
        const on = await omniListsPublish()
        expect({ paused, on }).toEqual({ paused: false, on: true })
    })

    test("a saved Publish node says why, with no Publish, Sign in or Manage button and no link", () => {
        const id = mountSavedPublishNode()
        const paused = {
            hint: elementExists(`node-bodyhint-text-${id}`) ? getText(`node-bodyhint-text-${id}`) : null,
            publish: elementExists(`param-button-${id}-publishButton`),
            signIn: elementExists(`param-button-${id}-signInButton`),
            manage: elementExists(`param-button-${id}-manageButton`),
            link: elementExists("text-control-body-url"),
        }
        _setSharePausedForTests(false)
        const onId = mountSavedPublishNode()
        const on = {
            hint: elementExists(`node-bodyhint-text-${onId}`) ? getText(`node-bodyhint-text-${onId}`) : null,
            publish: elementExists(`param-button-${onId}-publishButton`),
            signIn: elementExists(`param-button-${onId}-signInButton`),
            manage: elementExists(`param-button-${onId}-manageButton`),
            link: elementExists("text-control-body-url"),
        }
        expect({ paused, on }).toEqual({
            paused: { hint: SHARE_PAUSED_MESSAGE, publish: false, signIn: false, manage: false, link: false },
            on: { hint: null, publish: true, signIn: true, manage: true, link: true },
        })
    })

    test("the share client sends no request; with share on it does", async () => {
        const urls: string[] = []
        _setShareHttpForTests((opts, cb) => {
            urls.push(opts.url)
            cb({ ok: true, status: 200, body: JSON.stringify({ needsUpload: [] }) })
        })
        setShareAuthToken("test-token")
        try {
            const pausedPublish = await publish({ kind: "brush", title: "Dry Chalk", visibility: "unlisted", allowFork: false, cover: COVER })
            const pausedUpload = await uploadBlob(COVER, "image/png")
            const paused = { publish: pausedPublish.ok ? "ok" : pausedPublish.code, upload: pausedUpload.ok ? "ok" : pausedUpload.code, requests: urls.length }
            _setSharePausedForTests(false)
            await uploadBlob(COVER, "image/png")
            expect({ paused, onRequests: urls.length }).toEqual({ paused: { publish: "SHARE_PAUSED", upload: "SHARE_PAUSED", requests: 0 }, onRequests: 1 })
        } finally {
            setShareAuthToken(undefined)
            _setShareHttpForTests(null)
        }
    })

    test("a Steam build's Settings has no Account; a direct build's has, and Steam's has with share on", () => {
        stubNative(magerie, "buildFlavor", "steam")
        const steam = settingsHasAccount()
        _setSharePausedForTests(false)
        const steamOn = settingsHasAccount()
        _setSharePausedForTests(true)
        stubNative(magerie, "buildFlavor", "direct")
        const direct = settingsHasAccount()
        expect({ steam, steamOn, direct }).toEqual({ steam: false, steamOn: true, direct: true })
    })

    test("a Steam build checks no stored sign-in against /auth/me; a direct build does", () => {
        stubNative(magerie, "buildFlavor", "steam")
        const steam = startupRequests().length
        stubNative(magerie, "buildFlavor", "direct")
        const direct = startupRequests().length
        expect({ steam, direct }).toEqual({ steam: 0, direct: 1 })
    })
})
