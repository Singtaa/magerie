// Native magerie.settings.* binding + JS shim tests (#181).
//
// Covers the contract that replaced JS-side settings persistence:
//   - get/set/has/remove/replace/setMany round-trip through the in-memory
//     map and persist to disk on each mutating call.
//   - getAll() snapshots the current state without coupling callers to
//     mutation order.
//   - subscribe() fires once per Set with the changed-key list.
//   - The high-level loadSettings/saveSettings shim layers JSON parsing
//     + defaults + clamping over the opaque native key/value contract.
//
// Each test scopes the native singleton to a temp path via
// `_setPathForTests` so the user's real settings file never gets
// touched.

import { describe, test, expect, beforeEach, afterEach, TEST_SETTINGS_PATH } from "./framework"
import { loadSettings, saveSettings, getDefaultSettings } from "../src/settings"

function scratchPath(name: string): string {
    return magerie.fs.join(magerie.fs.tempDir, `magerie-settings-test-${name}-${Date.now()}.json`)
}

function withScratch(fn: (path: string) => void): void {
    if (!magerie.settings) throw new Error("magerie.settings not bound")
    const path = scratchPath("scratch")
    magerie.settings._setPathForTests(path)
    try {
        // Start each test with an empty map. _setPathForTests already
        // calls Load (no-op when the file doesn't exist), but if a
        // previous test on this same path leaked entries, clear them.
        magerie.settings.replace({})
        fn(path)
    } finally {
        // Clean up the scratch file and restore the SUITE scratch path.
        // Never restore with "" here: empty reverts the singleton to the
        // production ~/.magerie/settings.json for every later test
        // (framework/settings-isolation.ts has the full story).
        if (magerie.fs.exists(path)) {
            magerie.fs.delete(path)
        }
        magerie.settings._setPathForTests(TEST_SETTINGS_PATH)
    }
}

describe("magerie.settings — basic CRUD", () => {
    test("set + get round-trips an opaque JSON value", () => withScratch(() => {
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        expect(magerie.settings!.get("theme")).toBe(JSON.stringify("carbon"))
    }))

    test("get returns undefined for missing key", () => withScratch(() => {
        expect(magerie.settings!.get("nope")).toBe(undefined)
    }))

    test("has reflects current state", () => withScratch(() => {
        expect(magerie.settings!.has("k")).toBe(false)
        magerie.settings!.set("k", JSON.stringify(true))
        expect(magerie.settings!.has("k")).toBe(true)
        magerie.settings!.remove("k")
        expect(magerie.settings!.has("k")).toBe(false)
    }))

    test("getAll snapshots every entry", () => withScratch(() => {
        magerie.settings!.set("a", JSON.stringify(1))
        magerie.settings!.set("b", JSON.stringify(2))
        const all = magerie.settings!.getAll()
        expect(all.a).toBe(JSON.stringify(1))
        expect(all.b).toBe(JSON.stringify(2))
    }))

    test("setMany applies entries atomically", () => withScratch(() => {
        magerie.settings!.setMany({
            theme: JSON.stringify("carbon"),
            fontSize: JSON.stringify(14),
            userKeybindings: JSON.stringify([{ id: "x", key: "Cmd+S" }]),
        })
        expect(magerie.settings!.get("theme")).toBe(JSON.stringify("carbon"))
        expect(magerie.settings!.get("fontSize")).toBe(JSON.stringify(14))
        // Complex value passes through as opaque JSON.
        const kb = JSON.parse(magerie.settings!.get("userKeybindings")!)
        expect(kb[0].id).toBe("x")
    }))

    test("replace wipes prior entries", () => withScratch(() => {
        magerie.settings!.set("old", JSON.stringify(1))
        magerie.settings!.replace({ fresh: JSON.stringify(2) })
        expect(magerie.settings!.has("old")).toBe(false)
        expect(magerie.settings!.get("fresh")).toBe(JSON.stringify(2))
    }))
})

describe("magerie.settings — persistence", () => {
    test("set persists to disk; reload reads it back", () => withScratch(path => {
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        expect(magerie.fs.exists(path)).toBe(true)

        // Force a re-load — the in-memory state is replaced by what's
        // on disk. If persistence was broken, the value would vanish.
        expect(magerie.settings!.reload()).toBe(true)
        expect(magerie.settings!.get("theme")).toBe(JSON.stringify("carbon"))
    }))

    test("setMany persists once for the whole batch", () => withScratch(path => {
        magerie.settings!.setMany({
            a: JSON.stringify(1),
            b: JSON.stringify(2),
        })
        expect(magerie.fs.exists(path)).toBe(true)

        magerie.settings!.reload()
        expect(magerie.settings!.get("a")).toBe(JSON.stringify(1))
        expect(magerie.settings!.get("b")).toBe(JSON.stringify(2))
    }))

    test("replace persists the new map and drops removed keys", () => withScratch(() => {
        magerie.settings!.set("stale", JSON.stringify("x"))
        magerie.settings!.replace({ alive: JSON.stringify("y") })
        magerie.settings!.reload()
        expect(magerie.settings!.has("stale")).toBe(false)
        expect(magerie.settings!.get("alive")).toBe(JSON.stringify("y"))
    }))

    test("flush is idempotent and reflects current in-memory state", () => withScratch(() => {
        magerie.settings!.set("k", JSON.stringify("v"))
        expect(magerie.settings!.flush()).toBe(true)
        magerie.settings!.reload()
        expect(magerie.settings!.get("k")).toBe(JSON.stringify("v"))
    }))
})

describe("magerie.settings — subscribe", () => {
    test("subscribe fires once per Set with the changed key", () => withScratch(() => {
        const received: string[][] = []
        magerie.settings!.subscribe(keys => received.push([...keys]))

        magerie.settings!.set("a", JSON.stringify(1))
        magerie.settings!.set("b", JSON.stringify(2))

        expect(received.length).toBe(2)
        expect(received[0]).toEqual(["a"])
        expect(received[1]).toEqual(["b"])

        magerie.settings!.subscribe()  // clear
    }))

    test("setMany fires ONE subscriber call with deduped key set", () => withScratch(() => {
        const received: string[][] = []
        magerie.settings!.subscribe(keys => received.push([...keys]))

        magerie.settings!.setMany({
            x: JSON.stringify(1),
            y: JSON.stringify(2),
        })

        expect(received.length).toBe(1)
        expect(received[0].sort()).toEqual(["x", "y"])

        magerie.settings!.subscribe()
    }))

    test("setMany skips unchanged values", () => withScratch(() => {
        magerie.settings!.set("k", JSON.stringify(1))

        const received: string[][] = []
        magerie.settings!.subscribe(keys => received.push([...keys]))

        // Same value — no notification expected.
        magerie.settings!.set("k", JSON.stringify(1))
        expect(received.length).toBe(0)

        // Different value — one notification.
        magerie.settings!.set("k", JSON.stringify(2))
        expect(received.length).toBe(1)

        magerie.settings!.subscribe()
    }))
})

describe("settings shim — loadSettings / saveSettings", () => {
    test("loadSettings returns defaults when native is empty", () => withScratch(() => {
        const settings = loadSettings()
        const defaults = getDefaultSettings()
        expect(settings.theme).toBe(defaults.theme)
        expect(settings.fontSize).toBe(defaults.fontSize)
        expect(settings.userKeybindings).toEqual([])
    }))

    test("saveSettings round-trips through native", () => withScratch(() => {
        saveSettings({
            ...getDefaultSettings(),
            theme: "carbon",
            fontSize: 16,
            recentDocuments: [{ path: "/tmp/foo.mage", name: "foo", lastOpened: 1700000000000 }],
        })
        const settings = loadSettings()
        expect(settings.fontSize).toBe(16)
        expect(settings.recentDocuments.length).toBe(1)
        expect(settings.recentDocuments[0].name).toBe("foo")
    }))

    test("loadSettings clamps out-of-range numeric fields", () => withScratch(() => {
        // Bypass saveSettings to inject a corrupt value (out-of-range).
        magerie.settings!.set("fontSize", JSON.stringify(999))
        const settings = loadSettings()
        expect(settings.fontSize).toBe(getDefaultSettings().fontSize)
    }))

    test("loadSettings falls back on a choice outside its values: the glide (#848) and the cache", () => withScratch(() => {
        magerie.settings!.set("glideStyle", JSON.stringify("zoom"))
        magerie.settings!.set("glideFit", JSON.stringify(3))
        magerie.settings!.set("cacheCapacity", JSON.stringify("huge"))
        const bad = loadSettings()
        expect({ style: bad.glideStyle, fit: bad.glideFit, cache: bad.cacheCapacity }).toEqual({ style: "fly", fit: "margin", cache: "medium" })
        // Liveness: a value in range is kept.
        magerie.settings!.set("glideStyle", JSON.stringify("slide"))
        magerie.settings!.set("glideFit", JSON.stringify("edge"))
        const good = loadSettings()
        expect({ style: good.glideStyle, fit: good.glideFit }).toEqual({ style: "slide", fit: "edge" })
    }))

    test("loadSettings strips retired legacy fields", () => withScratch(() => {
        magerie.settings!.set("useNativeCanvasPaint", JSON.stringify(true))
        magerie.settings!.set("cachedEntitlements", JSON.stringify({ x: 1 }))
        const settings = loadSettings() as Record<string, unknown>
        expect(settings.useNativeCanvasPaint).toBe(undefined)
        expect(settings.cachedEntitlements).toBe(undefined)
    }))

    test("saveSettings overwrites stale keys via replace", () => withScratch(() => {
        magerie.settings!.set("stale_key_from_prev_session", JSON.stringify("orphan"))
        saveSettings(getDefaultSettings())
        expect(magerie.settings!.has("stale_key_from_prev_session")).toBe(false)
    }))
})

// Schema version (#181 follow-up — issue #193 D #17)
//
// storage.ts pins SETTINGS_VERSION as the on-disk migration anchor.
// loadSettings doesn't yet inspect the version (the current strip/clamp
// logic is the v0→v1 migration in practice), but saveSettings DOES write
// it. These tests pin (a) the write-on-save contract, (b) the no-version-
// is-fine load path that today's untagged files take, and (c) forward-
// compat — a future-version file must not lose user fields silently.
// When SETTINGS_VERSION bumps to 2, the no-version test should fail until
// a real migration is wired.

describe("settings shim — schema version", () => {
    test("saveSettings writes the current schema version to disk", () => withScratch(() => {
        saveSettings(getDefaultSettings())
        const raw = magerie.settings!.get("version")
        expect(raw).toBeDefined()
        // Match the constant via the persisted JSON value — never hardcode
        // the number here (this test should fail when the constant bumps).
        const parsed = JSON.parse(raw!) as unknown
        expect(typeof parsed).toBe("number")
        expect(parsed).toBe(1)
    }))

    test("loadSettings on a file with no version key returns merged defaults (current v0→v1 path)", () => withScratch(() => {
        // Inject a settings entry without the version key — mimics older
        // files written before #181's version anchor landed.
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        magerie.settings!.set("fontSize", JSON.stringify(15))
        expect(magerie.settings!.has("version")).toBe(false)
        const settings = loadSettings()
        // No version migration is wired (yet) — current behaviour is to
        // merge into defaults silently. Pin that contract so the next
        // version bump has to choose between (a) writing a real migration
        // or (b) updating this test.
        expect(settings.theme).toBe("carbon")
        expect(settings.fontSize).toBe(15)
    }))

    test("loadSettings on a future-version file does not silently drop typed fields", () => withScratch(() => {
        // Simulate a settings file written by a future version of Magerie.
        // The user's existing typed fields must round-trip through one
        // launch on the older binary — losing them at load would discard
        // their preferences on every cross-version run.
        magerie.settings!.set("version", JSON.stringify(99))
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        magerie.settings!.set("fontSize", JSON.stringify(16))
        const settings = loadSettings()
        expect(settings.theme).toBe("carbon")
        expect(settings.fontSize).toBe(16)
        // saveSettings then rewrites with the *current* version — this is
        // intentional (the older binary owns its schema). A future migration
        // would need to preserve the future-only opaque fields explicitly.
        saveSettings(settings)
        expect(JSON.parse(magerie.settings!.get("version")!)).toBe(1)
    }))
})

describe("magerie.settings — cloud-AI key scrub (removal, 2026-08)", () => {
    // The three BYOK provider keys are SECRETS, so removing the AppSettings
    // fields is not enough: loadSettings merges whatever the native store
    // holds, and saveSettings' `replace` would write them straight back. These
    // drive the real loader and the real store against a real on-disk settings
    // file (scoped to a scratch path, never the user's own) and assert the keys
    // are actually gone from disk, not merely unread.
    const AI_KEYS = ["openaiApiKey", "geminiApiKey", "elevenLabsApiKey"]

    test("keys present in an existing settings file are dropped on load", () => withScratch(() => {
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        for (const k of AI_KEYS) magerie.settings!.set(k, JSON.stringify("sk-secret-value"))
        // Liveness gate: the store really does hold them before the load.
        for (const k of AI_KEYS) expect(magerie.settings!.has(k)).toBe(true)

        const settings = loadSettings() as unknown as Record<string, unknown>
        for (const k of AI_KEYS) expect(settings[k]).toBe(undefined)
        // An unrelated setting must survive — the strip is not over-broad.
        expect((settings as { theme?: string }).theme).toBe("carbon")
    }))

    test("the next save wipes them from the settings file itself", () => withScratch((path) => {
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        for (const k of AI_KEYS) magerie.settings!.set(k, JSON.stringify("sk-secret-value"))
        const before = magerie.fs.readFile(path)
        expect(before.ok && before.value.includes("sk-secret-value")).toBe(true)

        saveSettings(loadSettings())

        const after = magerie.fs.readFile(path)
        expect(after.ok).toBe(true)
        const onDisk = after.ok ? after.value : ""
        expect(onDisk.includes("sk-secret-value")).toBe(false)
        for (const k of AI_KEYS) expect(magerie.settings!.has(k)).toBe(false)
        // The file is still a working settings file, not an emptied one.
        expect(onDisk.includes("theme")).toBe(true)
    }))
})

// #819: Settings reads its file through the core JSON reader, which is strict.
// A file it cannot read is kept aside (before, the next save overwrote it with
// only that session's keys, and every setting in it was lost), and a value the
// reader would reject is never written, so the file stays readable.
describe("magerie.settings — unreadable files and values (#819)", () => {
    // What JSON.stringify writes for a string cut inside an emoji's surrogate
    // pair: a lone \ud83d escape, which the reader rejects.
    const CUT_EMOJI = JSON.stringify("\u{1F600}".slice(0, 1))

    test("a settings file that does not parse is kept aside, not overwritten", () => withScratch(path => {
        const aside = path + ".bad"
        const corrupt = `{"theme": "carbon", "brushSize": 12,`
        try {
            expect(magerie.fs.writeFile(path, corrupt).ok).toBe(true)
            // The trigger: the load really fails.
            expect(magerie.settings!.reload()).toBe(false)
            expect(magerie.fs.exists(aside)).toBe(true)
            const kept = magerie.fs.readFile(aside)
            expect(kept.ok && kept.value).toBe(corrupt)

            // A save after the failed load writes a fresh file; the kept one is untouched.
            magerie.settings!.set("theme", JSON.stringify("ink"))
            const fresh = magerie.fs.readFile(path)
            expect(fresh.ok && fresh.value.includes(`"ink"`)).toBe(true)
            const still = magerie.fs.readFile(aside)
            expect(still.ok && still.value).toBe(corrupt)
            expect(magerie.settings!.reload()).toBe(true)
        } finally {
            if (magerie.fs.exists(aside)) magerie.fs.delete(aside)
        }
    }))

    test("a value from a string cut mid-emoji is refused; the other settings are kept and the file reloads", () => withScratch(() => {
        // Liveness: this really is the lone-surrogate escape the reader rejects.
        expect(CUT_EMOJI).toBe(`"\\ud83d"`)
        magerie.settings!.set("theme", JSON.stringify("carbon"))
        magerie.settings!.set("docTitle", CUT_EMOJI)
        expect(magerie.settings!.has("docTitle")).toBe(false)
        expect(magerie.settings!.reload()).toBe(true)
        expect(magerie.settings!.get("theme")).toBe(`"carbon"`)
    }))

    test("setMany stores every value but a refused one", () => withScratch(() => {
        magerie.settings!.setMany({ theme: JSON.stringify("carbon"), docTitle: CUT_EMOJI, brushSize: "12" })
        expect(magerie.settings!.get("theme")).toBe(`"carbon"`)
        expect(magerie.settings!.get("brushSize")).toBe("12")
        expect(magerie.settings!.has("docTitle")).toBe(false)
        expect(magerie.settings!.reload()).toBe(true)
    }))

    test("replace keeps a key's old value when its new one is refused", () => withScratch(() => {
        magerie.settings!.set("docTitle", JSON.stringify("Board"))
        magerie.settings!.replace({ docTitle: CUT_EMOJI, theme: JSON.stringify("carbon") })
        expect(magerie.settings!.get("docTitle")).toBe(`"Board"`)
        expect(magerie.settings!.get("theme")).toBe(`"carbon"`)
        expect(magerie.settings!.reload()).toBe(true)
    }))
})
