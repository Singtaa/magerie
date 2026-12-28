// Record Mode hidden (record/hidden.ts, 7 Nov 2026): on the Mac a talk records
// the board, and nothing on it says so; no takes in Open Recent (the
// titlebar's or the OS menu's); on Windows nothing records. The suite runs
// Record Mode shown (js/tests/framework/suite-globals.ts) so its own suites
// run on both platforms; this file pins the hidden app.

import { describe, describeIf, test, expect, afterEach, beforeEach, flushAll, stubNative, click, hover, pressKey, elementExists, settle, primaryModifier } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { RECORD_MODE_HIDDEN, recordAvailable, replayAvailable, recentListed, startTake, stopTake, getRecordState } from "../src/record"
import { _setCustomersTalksRecordedForTests, _setRecordModeHiddenForTests, _setTakesFolderForTests, _setSavedTakesFolderForTests, _boardBakePendingForTests, setRecordState, _resetReplayForTests } from "../src/record/testing"
import { loadSettings } from "../src/settings"
import type { RecentDocument } from "../src/settings"

const fs = () => magerie.fs
const MAC = magerie.platform === "macos"



/** Every Text string under the element with `testId`, joined by "|". */
function textUnder(testId: string): string {
    type Snap = { testId?: string; text?: string; children?: Snap[] }
    const find = (n: Snap): Snap | null => {
        if (n.testId === testId) return n
        for (const c of n.children ?? []) { const f = find(c); if (f) return f }
        return null
    }
    const out: string[] = []
    const collect = (n: Snap) => { if (n.text) out.push(n.text); (n.children ?? []).forEach(collect) }
    const node = find(magerie.snapshotElementTree() as Snap)
    if (node) collect(node)
    return out.join("|")
}


describe("Record Mode ships hidden", () => {
    test("the switch is on: shown is one line in record/hidden.ts", () => {
        expect(RECORD_MODE_HIDDEN).toBe(true)
    })

    test("Open Recent leaves takes out while hidden, and lists them once shown", () => {
        _setRecordModeHiddenForTests(true)
        expect([recentListed("/a/Intro.mage"), recentListed("/a/Intro take 1.mgr"), recentListed("/a/X.MGR")]).toEqual([true, false, false])
        _setRecordModeHiddenForTests(false)
        expect(recentListed("/a/Intro take 1.mgr")).toBe(true)
    })
})

describeIf(MAC, "Record Mode hidden, on the Mac", () => {
    let dir = ""
    afterEach(() => {
        stopTake("call")
        magerie.record?._finishEndingForTests?.()
        _setTakesFolderForTests(null)
        _setSavedTakesFolderForTests(null)
        setRecordState({ lastTake: null, error: null })
        if (dir && fs().exists(dir)) fs().deleteRecursive(dir)
    })

    test("a customer's build records where that is switched on, and replays nothing where it is not; Record Mode itself, shown, is a dev build's", () => {
        _setRecordModeHiddenForTests(true)
        // Liveness: a dev build records either way.
        _setCustomersTalksRecordedForTests(false)
        expect(recordAvailable()).toBe(true)
        stubNative(magerie, "isDevBuild", false)
        expect([recordAvailable(), replayAvailable()]).toEqual([false, false])
        _setCustomersTalksRecordedForTests(true)
        expect([recordAvailable(), replayAvailable()]).toEqual([true, true])
        _setRecordModeHiddenForTests(false)
        expect(recordAvailable()).toBe(false)
    })

    test("a take on the production App shows nothing on the board, is written whole and stays out of Open Recent; the old key does nothing", async () => {
        _setRecordModeHiddenForTests(true)
        dir = fs().join(fs().processCacheDir("record-hidden"), `case-${Date.now()}`)
        fs().mkdir(dir, true)
        _setTakesFolderForTests(fs().join(dir, "support"))
        _setSavedTakesFolderForTests(fs().join(dir, "saved"))
        const pushed: string[][] = []
        stubNative(magerie, "setRecentDocuments", (paths: string[]) => { pushed.push(paths) })
        mountProductionApp()
        expect(recordAvailable()).toBe(true)
        pressKey("r", "KeyR", primaryModifier() | magerie.Modifier.Alt)
        flushAll()
        expect(magerie.record!.isRecording()).toBe(false)
        expect(startTake("call")).toBe(true)
        await settle("the take recording", () => getRecordState().recording)
        await settle("the board lands", () => !_boardBakePendingForTests(), { pump: "wall", budgetMs: 10000 })
        expect(elementExists("recorder-panel")).toBe(false)
        stopTake("call")
        expect(getRecordState().recording).toBe(false)
        magerie.record!._finishEndingForTests!()
        await settle("the take written", () => !!getRecordState().lastTake)
        const take = getRecordState().lastTake!.path
        expect(fs().exists(take)).toBe(true)
        expect((loadSettings().recentDocuments ?? []).map(d => d.path).includes(take)).toBe(false)
        expect(pushed.some(paths => paths.includes(take))).toBe(false)
    })

    test("a take an earlier build put in Open Recent is not listed, in the titlebar or the OS menu", () => {
        _setRecordModeHiddenForTests(true)
        const recents: RecentDocument[] = [
            { path: "/a/Intro take 1.mgr", name: "Intro take 1", lastOpened: 2 },
            { path: "/a/Intro.mage", name: "Intro", lastOpened: 1 },
        ]
        const pushed: string[][] = []
        stubNative(magerie, "setRecentDocuments", (paths: string[]) => { pushed.push(paths) })
        mountProductionApp({ settings: { recentDocuments: recents } })
        expect(pushed[pushed.length - 1]).toEqual(["/a/Intro.mage"])
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        flushAll()
        // The board, the separator (no row), Clear: the take has no row.
        expect(textUnder("titlebar-submenu-item-0")).toContain("Intro")
        expect(elementExists("titlebar-submenu-item-1")).toBe(false)
        expect(textUnder("titlebar-submenu-item-2")).toContain("Clear")
        expect(elementExists("titlebar-submenu-item-3")).toBe(false)
        pressKey("Escape", "Escape")
        flushAll()
    })
}, { platformGated: !MAC })

describe("Record Mode hidden, on Windows: off", () => {
    // A clean record state, as a fresh app has: on Windows the Mac suite's
    // afterEach that clears it never runs.
    beforeEach(() => {
        _resetReplayForTests()
        setRecordState({ recording: false, startedAt: 0, lastTake: null, error: null })
    })

    test("no replay, no take", () => {
        _setRecordModeHiddenForTests(true)
        stubNative(magerie, "platform", "windows")
        expect(recordAvailable()).toBe(false)
        expect(replayAvailable()).toBe(false)
        expect(startTake("call")).toBe(false)
        expect(getRecordState().recording).toBe(false)
        // Liveness: shown, Windows records.
        _setRecordModeHiddenForTests(false)
        expect(recordAvailable()).toBe(!!magerie.record && magerie.isDevBuild)
    })
})
