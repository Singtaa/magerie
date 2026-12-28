// Open Recent with more than one window open (#278).
//
// The recents list lives in the one shared settings store, but each window
// kept its own copy: seeded once at mount, then written back whole on every
// open. So window B's open never showed in window A, and A's next open wrote
// A's list over the store, dropping B's entry. Every window pushes its list
// into the one process-wide Open Recent menu (App::SetRecentDocuments), so
// the menu showed whichever window pushed last.
//
// The list is now settings.recentDocuments alone (#821 item 7), read where
// it shows: app/'s RecentsTitleBar and RecentDocumentsMenuSync.
//
// What a test can reach: the harness is one App, so another window's open is
// a native write of recentDocuments on the shared store, exactly what that
// window's settings write is. The Probe below wires useDocumentLifecycle
// inside SettingsProvider the way index.tsx's App does (updateSettingsRef
// from the provider, recents read from the store), beside the two readers.

import React, { useRef } from "react"
import { View } from "magerie-react"
import { describe, test, expect, flushAll, mountTestHarness, click, hover, TEST_SETTINGS_PATH, stubNative } from "./framework"
import { SettingsProvider, useSettings, loadSettings } from "../src/settings"
import type { AppSettings, RecentDocument } from "../src/settings"
import { useDocumentLifecycle } from "../src/document"
import type { UseDocumentLifecycleResult } from "../src/document"
import { RecentsTitleBar, RecentDocumentsMenuSync } from "../src/app"
import { ThemeProvider } from "../src/theme"
import type { TitleBarAction } from "../src/panels"
import { registerUiIcons, registerAppIcons } from "../src/components"

registerUiIcons()
registerAppIcons()

/** The shared settings store: bound in the app and the harness, optional in
 *  the platform types. */
function store(): NonNullable<typeof magerie.settings> {
    const settings = magerie.settings
    if (!settings) throw new Error("magerie.settings is not bound")
    return settings
}

let life: UseDocumentLifecycleResult | null = null

function Probe(): null {
    const { updateSettings } = useSettings()
    const updateSettingsRef = useRef<((partial: Partial<AppSettings>, options?: { immediate?: boolean }) => void) | null>(null)
    updateSettingsRef.current = updateSettings
    life = useDocumentLifecycle({
        initialName: "Main Board",
        readStoredRecents: () => loadSettings().recentDocuments ?? [],
        updateSettingsRef,
    })
    return null
}

function Window(): React.ReactElement {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <View style={{ width: 1200, height: 600 }}>
                    <RecentsTitleBar documentName="Test" isDirty={false} onAction={onTitleBarAction} />
                </View>
            </ThemeProvider>
            <Probe />
            <RecentDocumentsMenuSync />
        </SettingsProvider>
    )
}

/** The paths this window last pushed to the native Open Recent menu. */
let menuPaths: string[] | null = null
/** The path the titlebar's Open Recent last opened. */
let openedPath: string | null = null

function onTitleBarAction(action: TitleBarAction): void {
    if (action.type === "openRecent") openedPath = action.path
}

function entry(path: string): RecentDocument {
    return { path, name: path.split("/").pop() ?? path, lastOpened: 1 }
}

/** Another window opened `paths` (newest first): its write on the shared store. */
function otherWindowRecents(paths: string[]): void {
    store().set("recentDocuments", JSON.stringify(paths.map(entry)))
    flushAll()
}

function storedPaths(): string[] {
    return (loadSettings().recentDocuments ?? []).map(d => d.path)
}

function withScratch(fn: () => void): void {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-recents-mw-${Date.now()}.json`)
    store()._setPathForTests(path)
    const restore = stubNative(magerie, "setRecentDocuments", (paths: string[]) => { menuPaths = paths })
    try {
        store().replace({})
        mountTestHarness(<Window />)
        flushAll()
        if (!life) throw new Error("Probe did not mount")
        fn()
    } finally {
        mountTestHarness(null)
        restore()
        life = null
        menuPaths = null
        openedPath = null
        if (magerie.fs.exists(path)) magerie.fs.delete(path)
        store()._setPathForTests(TEST_SETTINGS_PATH)
    }
}

describe("Open Recent with two windows open (#278)", () => {
    test("another window's open shows in this window's Open Recent menus", () => withScratch(() => {
        otherWindowRecents(["/b/other.mage"])
        // The native File menu.
        expect(menuPaths).toEqual(["/b/other.mage"])
        // The titlebar's submenu.
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        click("titlebar-submenu-item-0")
        expect(openedPath).toBe("/b/other.mage")
    }))

    test("this window's open shows in its own menus", () => withScratch(() => {
        life!.addRecentDocument("/a/mine.mage")
        flushAll()
        expect(menuPaths).toEqual(["/a/mine.mage"])
    }))

    test("this window's open keeps another window's entry", () => withScratch(() => {
        life!.addRecentDocument("/a/mine.mage")
        flushAll()
        otherWindowRecents(["/b/other.mage", "/a/mine.mage"])

        life!.addRecentDocument("/a/second.mage")
        flushAll()
        // Liveness: this window's open was written.
        expect(storedPaths()[0]).toBe("/a/second.mage")
        expect(storedPaths()).toEqual(["/a/second.mage", "/b/other.mage", "/a/mine.mage"])
    }))

    test("removing an entry here keeps the others' entries", () => withScratch(() => {
        otherWindowRecents(["/b/other.mage", "/a/mine.mage"])
        life!.removeRecentDocument("/a/mine.mage")
        flushAll()
        expect(storedPaths()).toEqual(["/b/other.mage"])
    }))
})
