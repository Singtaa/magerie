// The real App in the test harness (#922 H9): the root the binary boots
// (js/src/app/App.tsx AppRoot), with no stand-in providers, so app-level
// wiring (menus, hotkeys, export, overlays) runs as it ships.

import React from "react"
import { mountTestHarness, flushAll, stubNative, expect, settle, elementExists, click, pressKey, type, getText, primaryModifier, restoreAtTestEnd } from "../framework"
import { AppRoot } from "../../src/app"
import { registerAppIcons, registerUiIcons } from "../../src/components"
import { saveSettingsKeys } from "../../src/settings"
import { _setTakesFolderForTests, _setSavedTakesFolderForTests } from "../../src/record/testing"
import type { AppSettings } from "../../src/settings"

export interface ProductionAppOptions {
    /** A .mage path the App opens as if the OS passed it at launch. */
    document?: string
    /** Logical window size; the test window (1280 x 800) when absent. */
    windowSize?: { width: number; height: number }
    /** Settings keys written to the run's sandboxed store before mount. */
    settings?: Partial<AppSettings>
}

let mounts = 0

/** How many times this run mounted the App. Each mount registers App's own
 *  save handler with native and leaves it there (App.tsx registers once and
 *  never unregisters), which document-save-request must run before. */
export function productionAppMounts(): number {
    return mounts
}

export function mountProductionApp(options: ProductionAppOptions = {}): void {
    mounts++
    if (options.windowSize) magerie.setWindowSize(options.windowSize.width, options.windowSize.height)
    if (options.settings) saveSettingsKeys(options.settings)
    // The launch file: the one the test names, or none, as a fresh process
    // has. The native path is whatever an earlier test left open, since it
    // follows the open file for a reload (#1028, #1034).
    const doc = options.document ?? null
    // Takes: the App recovers cut-short takes from the takes folder at mount
    // and saves an untitled board's takes in Movies. This process's own
    // folders, never the person's recordings (#1403).
    _setTakesFolderForTests(magerie.fs.join(magerie.fs.tempDir, "app-takes"))
    _setSavedTakesFolderForTests(magerie.fs.join(magerie.fs.tempDir, "app-saved-takes"))
    restoreAtTestEnd(() => {
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
    })
    if (magerie.document) stubNative(magerie.document, "getInitialFilePath", () => doc)
    // The icons the binary registers before AppRoot (js/src/index.tsx, which
    // the test bundle cannot import): without them every icon draws blank.
    registerAppIcons()
    registerUiIcons()
    mountTestHarness(<AppRoot />)
    flushAll()
}

const selectedNodes = (): string[] => JSON.parse(getText("debug-selected-nodes") || "[]")

/** On a mounted production App: a Noise node through the Omni menu, as a person adds one; its id. */
export async function addNoiseNode(): Promise<string> {
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    await settle("the omni menu", () => elementExists("omni-search"))
    // The unfiltered list has Blur; the click waits for the filtered one, or
    // it lands where the Noise row was before the list re-laid out.
    expect(elementExists("omni-item-blur")).toBe(true)
    type("omni-search", "noise")
    await settle("the filtered list", () => elementExists("omni-item-noise") && !elementExists("omni-item-blur"))
    expect(click("omni-item-noise")).toBe(true)
    await settle("a selected node", () => selectedNodes().length === 1)
    return selectedNodes()[0]
}
