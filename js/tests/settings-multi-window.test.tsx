// Settings with more than one window open (#748 follow-up).
//
// Settings are one process-wide store; each window has its own App, JS
// runtime and SettingsProvider. The native store had ONE change hook, so
// the newest window's subscription replaced every other window's, and no
// window subscribed anyway: each read the store once at mount and wrote its
// whole snapshot back with replace() on every change, so window A's next
// change silently reverted whatever window B had changed meanwhile.
//
// What a test can reach: the harness is one App. Another window's write is
// a native set on the shared store, which is exactly what it is in the app;
// another window's subscription is _subscribeAsOtherWindowForTests, a
// second owner hooking the store the way a second App's binding does.

import React from "react"
import { describe, test, expect, flushAll, mountTestHarness, TEST_SETTINGS_PATH } from "./framework"
import { SettingsProvider, useSettings } from "../src/settings"
import type { SettingsContextValue } from "../src/settings"

let ctx: SettingsContextValue | null = null

/** The shared settings store: bound in the app and the harness, optional in
 *  the platform types. */
function store(): NonNullable<typeof magerie.settings> {
    const settings = magerie.settings
    if (!settings) throw new Error("magerie.settings is not bound")
    return settings
}

function Probe(): null {
    ctx = useSettings()
    return null
}

function withScratch(fn: () => void): void {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-settings-mw-${Date.now()}.json`)
    store()._setPathForTests(path)
    try {
        store().replace({})
        fn()
    } finally {
        mountTestHarness(null)   // unmount: the provider unsubscribes
        ctx = null
        if (magerie.fs.exists(path)) magerie.fs.delete(path)
        store()._setPathForTests(TEST_SETTINGS_PATH)
    }
}

function mountWindow(): SettingsContextValue {
    mountTestHarness(<SettingsProvider><Probe /></SettingsProvider>)
    flushAll()
    if (!ctx) throw new Error("SettingsProvider did not mount")
    return ctx
}

describe("settings with two windows open (#748 follow-up)", () => {
    test("another window's change reaches this window", () => withScratch(() => {
        const before = mountWindow().settings.fontSize
        const other = before === 15 ? 16 : 15
        // Another window's write: a native set on the shared store.
        store().set("fontSize", JSON.stringify(other))
        flushAll()
        expect(ctx!.settings.fontSize).toBe(other)
    }))

    test("this window's next change does not revert another window's", () => withScratch(() => {
        const before = mountWindow().settings.fontSize
        const other = before === 15 ? 16 : 15
        store().set("fontSize", JSON.stringify(other))
        flushAll()

        ctx!.updateSettings({ codeFontSize: 13 }, { immediate: true })
        flushAll()
        // Liveness: this window's own change was written.
        expect(store().get("codeFontSize")).toBe(JSON.stringify(13))
        expect(store().get("fontSize")).toBe(JSON.stringify(other))
    }))

    test("a second window subscribing does not silence the first", () => withScratch(() => {
        const before = mountWindow().settings.fontSize
        const heard: string[][] = []
        const second = store()._subscribeAsOtherWindowForTests(keys => { heard.push(keys) })
        try {
            const other = before === 15 ? 16 : 15
            store().set("fontSize", JSON.stringify(other))
            flushAll()
            // Liveness: the second window heard it...
            expect(heard).toEqual([["fontSize"]])
            // ...and so did the first.
            expect(ctx!.settings.fontSize).toBe(other)
        } finally {
            second.unsubscribe()
        }
    }))
})
