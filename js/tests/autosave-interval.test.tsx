// Tests for resolveAutoSaveIntervalMs — the Settings -> session-interval
// bridge. Regression cover for the dead-setting bug: the Settings "Autosave"
// toggle + "Save Interval" slider used to write `autoSaveEnabled` /
// `autoSaveIntervalSec` that nothing read, so the interval was stuck at the
// 30 s default. App now feeds this resolver into useSession({ autoSaveInterval }).

import { describe, test, expect } from "./framework"
import { resolveAutoSaveIntervalMs } from "../src/settings"

describe("resolveAutoSaveIntervalMs — Settings to session interval", () => {
    test("default settings resolve to 30 s in ms", () => {
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: true, autoSaveIntervalSec: 30 })).toBe(30_000)
    })

    test("a custom interval is converted seconds -> ms", () => {
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: true, autoSaveIntervalSec: 120 })).toBe(120_000)
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: true, autoSaveIntervalSec: 5 })).toBe(5_000)
    })

    test("autosave disabled resolves to 0 regardless of the interval", () => {
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: false, autoSaveIntervalSec: 120 })).toBe(0)
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: false, autoSaveIntervalSec: 30 })).toBe(0)
    })

    test("missing interval falls back to the 30 s default when enabled", () => {
        expect(resolveAutoSaveIntervalMs({ autoSaveEnabled: true })).toBe(30_000)
    })

    test("absent enabled flag is treated as on (default-on setting)", () => {
        expect(resolveAutoSaveIntervalMs({ autoSaveIntervalSec: 45 })).toBe(45_000)
    })
})
