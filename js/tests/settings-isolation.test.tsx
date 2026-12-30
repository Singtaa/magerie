// Regression pin for the suite-wide settings isolation
// (framework/settings-isolation.ts): the native settings store must
// point at the per-run scratch file, NOT the user's real
// ~/.magerie/settings.json.
//
// A suite that re-points the store and leaves it there (e.g. a stray
// _setPathForTests("")) fails in the runner, checked after every suite in
// every shard (framework/runner.ts, #822 item 15).

import { describe, test, expect, TEST_SETTINGS_PATH, checkSettingsStore, type TestOutput, type TestSuite } from "./framework"

function emptyOutput(): TestOutput {
    return {
        passed: 0, failed: 0, skipped: 0, duration: 0, suites: [], standalone: [],
        conditionalRan: 0, conditionalSkipped: 0, conditionalSkippedNames: [],
        platformGatedSkipped: 0, platformGatedSkippedNames: [],
    }
}

describe("settings isolation", () => {
    // A suite left on another path must fail the RUN, not only its own
    // listing: the leak's result has to be counted, or the run exits 0 (it
    // did: "16 passed, 0 failed" with the entry present).
    test("a suite that leaves the settings store off the scratch file fails the run", () => {
        if (!magerie.settings) throw new Error("magerie.settings not bound")
        const elsewhere = magerie.fs.join(magerie.fs.tempDir, `magerie-leak-${Date.now()}.json`)
        const suite: TestSuite = { name: "a leaking suite", tests: [] }
        const output = emptyOutput()
        magerie.settings._setPathForTests(elsewhere)
        try {
            checkSettingsStore(suite, output)
        } finally {
            magerie.settings._setPathForTests(TEST_SETTINGS_PATH)
        }
        // Liveness: the check saw the leak.
        expect(suite.tests.map(t => t.status).join(",")).toBe("failed")
        expect(output.failed).toBe(1)
    })

    test("a suite that leaves the store on the scratch file adds nothing", () => {
        const suite: TestSuite = { name: "a tidy suite", tests: [] }
        const output = emptyOutput()
        checkSettingsStore(suite, output)
        expect(suite.tests.length).toBe(0)
        expect(output.failed).toBe(0)
    })

    test("native settings store writes the scratch file, not the user's settings.json", () => {
        if (!magerie.settings) throw new Error("magerie.settings not bound")

        const sentinel = "__isolationPin"
        magerie.settings.set(sentinel, JSON.stringify(true))
        try {
            // The store writes one file, and the sentinel is in the scratch one.
            // The person's own settings.json is not read to check: no test
            // reaches their data (#1403, framework/app-data-guard.ts).
            const scratch = magerie.fs.readFile(TEST_SETTINGS_PATH)
            expect(scratch.ok && scratch.value.includes(sentinel)).toBe(true)
        } finally {
            magerie.settings.remove(sentinel)
        }
    })

    // A fixture or bench bundle never loads settings-isolation.ts, so the
    // native default itself must stay out of the person's data folder. Only
    // read here: a red run writes nothing of theirs either.
    test("the native default path under --test is the run's own folder", () => {
        if (!magerie.settings) throw new Error("magerie.settings not bound")
        const dir = magerie.fs.appDataDir
        const file = magerie.fs.join(dir, "settings.json")
        expect(magerie.fs.mkdir(dir).ok || magerie.fs.exists(dir)).toBe(true)
        expect(magerie.fs.writeFile(file, JSON.stringify({ __defaultPathPin: 7 })).ok).toBe(true)
        try {
            magerie.settings._setPathForTests("")
            expect(magerie.settings.get("__defaultPathPin")).toBe("7")
        } finally {
            magerie.settings._setPathForTests(TEST_SETTINGS_PATH)
            magerie.fs.delete(file)
        }
    })
})
