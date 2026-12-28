// Dev launches keep their own Magerie data (src/core/runtime/AppDataDir.h).
//
// The user's data is keyed by PATH: ~/.magerie/settings.json (the recent
// documents among it), ~/.magerie/user-library/, and the session and draft
// files under the temp dir. A dev build run with the real HOME read and wrote
// the real data: agents' scratch documents filled the recents on both
// machines, a dead dev instance was offered to the installed app as a crash
// backup, and a dev run's draft sweep could delete real drafts. A dev launch
// (the dev marker, and not a build stamped with the real bundle id for daily
// use) now uses ~/.magerie-dev and -dev session and draft names; agent
// discovery stays in ~/.magerie for every build.
//
// The harness is a dev build under <id>.harness, so it is a dev launch.
//
// A test process never reaches that data either (#1403): a test that mounted
// the App made ~/.magerie-dev/takes and scanned it, where the App finishes a
// take a crash cut short. Under --test magerie.fs.appDataDir is the process's
// own, and the framework's guard (framework/app-data-guard.ts) fails a test
// that hands the native side a path inside the real data.

import { describe, describeIf, test, expect, afterEach, guardedAppDataRoots, appDataTouchCount, takeAppDataTouches, appDataAtTestEnd, appDataOutsideTests } from "./framework"
import { hasNativeFS } from "../src/fs"
import { hasArchive, isDraftPath, createDraftDocument, purgeStaleDrafts } from "../src/document"
import { isUserLibraryPath } from "../src/user-library"
import { detectLibraryFromPath } from "../src/library"

describe("dev app data: the rule", () => {
    test("only a dev build without the real bundle id uses the dev data", () => {
        const rule = (devBuild: boolean, id: string) => magerie._appDataIsDevForTests(devBuild, id)
        // Release builds: always the real data (Mac ids, and Windows' none).
        expect(rule(false, "com.magerie.app")).toBe(false)
        expect(rule(false, "")).toBe(false)
        // A dev build stamped back to the real id (the staging script,
        // the builds staged for real use) keeps the real data.
        expect(rule(true, "com.magerie.app")).toBe(false)
        // Every other dev launch: run.sh's <id>.dev, a harness, Windows.
        expect(rule(true, "com.magerie.app.dev")).toBe(true)
        expect(rule(true, "com.magerie.app.harness")).toBe(true)
        expect(rule(true, "")).toBe(true)
    })
})

describeIf(hasNativeFS(), "dev app data: this process", () => {
    test("the harness is a dev launch: data in ~/.magerie-dev, agent files in ~/.magerie (a test process has its own)", () => {
        const home = magerie.fs.homeDir
        expect(home.length > 0).toBe(true)
        expect(magerie.fs.appDataIsDev).toBe(true)
        expect(magerie.fs._appDataDirForTests(false)).toBe(magerie.fs.join(home, ".magerie-dev"))
        expect(magerie.fs._agentDirForTests(false)).toBe(magerie.fs.join(home, ".magerie"))
        expect(magerie.fs.agentDir).toBe(magerie.fs.join(magerie.fs.tempDir, "agent"))
    })

    test("a dev launch's User Library is under the dev data (a test process has its own, #984)", () => {
        expect(magerie.fs._userLibraryDirForTests(false)).toBe(magerie.fs.join(magerie.fs._appDataDirForTests(false), "user-library"))
        expect(magerie.fs._userLibraryDirForTests(true)).toBe(magerie.fs.userLibraryDir)
    })

    test("a test process's app data is its own, never the dev launch's (#1403)", () => {
        const own = magerie.fs.appDataDir
        expect(own).toBe(magerie.fs.join(magerie.fs.tempDir, "app-data"))
        expect(magerie.fs._appDataDirForTests(true)).toBe(own)
        for (const real of [".magerie", ".magerie-dev"]) expect(own.startsWith(magerie.fs.join(magerie.fs.homeDir, real))).toBe(false)
    })

    test("a library file is recognised in either data folder", () => {
        for (const dir of [".magerie", ".magerie-dev"]) {
            expect(isUserLibraryPath(`/Users/x/${dir}/user-library/oil.mage`)).toBe(true)
            expect(isUserLibraryPath(`C:\\Users\\x\\${dir}\\user-library\\oil.mage`)).toBe(true)
            expect(detectLibraryFromPath(`/Users/x/${dir}/user-library/oil.mage`)).toBe("userLib")
            expect(detectLibraryFromPath(`C:\\Users\\x\\${dir}\\user-library\\oil.mage`)).toBe("userLib")
        }
        expect(isUserLibraryPath("/Users/x/.magerie-devx/user-library/oil.mage")).toBe(false)
        expect(detectLibraryFromPath("/Users/x/.magerie-old/user-library/oil.mage")).toBe(null)
    })
})

describeIf(hasArchive() && hasNativeFS(), "dev app data: drafts", () => {
    const made: string[] = []
    afterEach(() => {
        for (const p of made.splice(0)) {
            for (const suffix of ["", "-wal", "-shm", "-journal"]) {
                try { if (magerie.fs.exists(p + suffix)) magerie.fs.delete(p + suffix) } catch { /* ignore */ }
            }
        }
    })

    test("a dev launch names its drafts magerie-dev-draft-*", () => {
        const result = createDraftDocument("Dev Draft")
        if (!result.ok) throw new Error(`createDraftDocument failed: ${result.error.message}`)
        made.push(result.value.filePath)
        result.value.close()
        expect(magerie.fs.basename(result.value.filePath).startsWith("magerie-dev-draft-")).toBe(true)
        expect(isDraftPath(result.value.filePath)).toBe(true)
    })

    test("the real app's drafts are not this launch's: not a draft here, never swept", () => {
        const temp = magerie.fs.tempDir
        const real = magerie.fs.join(temp, `magerie-draft-devdata-${Date.now()}.mage`)
        const dev = magerie.fs.join(temp, `magerie-dev-draft-devdata-${Date.now()}.mage`)
        made.push(real, dev)
        expect(magerie.fs.writeFile(real, "x").ok).toBe(true)
        expect(magerie.fs.writeFile(dev, "x").ok).toBe(true)
        expect(isDraftPath(real)).toBe(false)
        expect(isDraftPath(dev)).toBe(true)

        // Two days on, both are past the sweep's 24 h cutoff.
        const now = Date.now
        Date.now = () => now() + 48 * 60 * 60 * 1000
        let swept = 0
        try { swept = purgeStaleDrafts() } finally { Date.now = now }
        expect(swept >= 1).toBe(true)
        expect(magerie.fs.exists(dev)).toBe(false)
        expect(magerie.fs.exists(real)).toBe(true)
    })
})

describeIf(hasNativeFS(), "no test reaches the person's own data (#1403)", () => {
    test("the guard watches both data folders and the Movies takes", () => {
        const home = magerie.fs.homeDir
        const roots = guardedAppDataRoots()
        expect(roots.some(r => r.endsWith("/.magerie"))).toBe(true)
        expect(roots.some(r => r.endsWith("/.magerie-dev"))).toBe(true)
        expect(roots.length >= 2 && home.length > 0).toBe(true)
    })

    test("the guarded takes folder is the person's Movies, not this process's own videos folder", () => {
        // Under --test videosFolder() is the process's own temp folder; on
        // Windows that sits under the home, so guarding it failed every
        // take a test made there.
        const own = magerie.fs.join(magerie.shell.videosFolder(), "Magerie Takes")
        const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase()
        expect(guardedAppDataRoots().map(norm).includes(norm(own))).toBe(false)
        const mark = appDataTouchCount()
        magerie.fs.exists(own)
        expect(takeAppDataTouches(mark) ?? "none").toBe("none")
    })

    test("a path into the real data is recorded with its call; this process's own is not", () => {
        const mark = appDataTouchCount()
        magerie.fs.exists(magerie.fs.join(magerie.fs.appDataDir, "takes"))
        magerie.fs.exists(magerie.fs.join(magerie.fs.tempDir, "1403-probe"))
        expect(takeAppDataTouches(mark) ?? "none").toBe("none")
        const real = magerie.fs.join(magerie.fs._appDataDirForTests(false), "takes")
        magerie.fs.exists(real)
        const message = takeAppDataTouches(mark) ?? "none"
        expect(message.includes(`magerie.fs.exists("${real}")`), message).toBe(true)
    })

    test("the native guard watches the same folders: both data folders and the person's takes, not this process's", () => {
        const take = magerie.fs._nativeRealDataTouchesForTests
        expect(take !== undefined).toBe(true)
        const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase()
        const native = (magerie.fs._nativeRealDataRootsForTests?.() ?? []).map(norm)
        for (const root of guardedAppDataRoots().map(norm)) expect(`${root} ${native.includes(root)}`).toBe(`${root} true`)
        const own = norm(magerie.fs.join(magerie.shell.videosFolder(), "Magerie Takes"))
        expect(native.includes(own)).toBe(false)
    })

    test("a native call into the real data is noted by the native guard, by its op", () => {
        const mark = appDataTouchCount()
        const real = magerie.fs.join(magerie.fs._appDataDirForTests(false), "takes")
        // stat goes to the platform file system, past the JS wrapper too.
        magerie.fs.stat(real)
        const message = takeAppDataTouches(mark) ?? "none"
        expect(message.includes(`native Stat("${real}")`), message).toBe(true)
    })

    test("a touch between two tests is named at its suite's end", () => {
        // This test's own end, as the runner marks it; then a touch after it.
        appDataAtTestEnd(appDataTouchCount())
        const real = magerie.fs.join(magerie.fs._appDataDirForTests(false), "between-tests")
        magerie.fs.exists(real)
        // The next test's start sets it aside, and the suite's end names it.
        appDataTouchCount()
        const message = appDataOutsideTests() ?? "none"
        expect(message.includes("between tests") && message.includes(real), message).toBe(true)
        expect(appDataOutsideTests() ?? "taken").toBe("taken")
    })

    // Mounting the App reaches none of it: pinned in record-take-saved, which
    // runs after document-save-request. An App mount keeps App's save handler
    // registered for the rest of the run (#1403's gate red).
})
