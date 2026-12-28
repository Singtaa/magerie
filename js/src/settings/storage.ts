/**
 * Settings Storage
 *
 * Thin shim over `magerie.settings.*` (native). The on-disk file
 * (`~/.magerie/settings.json`) is owned by C++ post-#181; this layer
 * marshals the typed `AppSettings` schema in and out of the native
 * key/value store (where each value is an opaque JSON-encoded string).
 *
 * Defaults, schema validation, and the migration-on-load logic
 * (stripping fields that have been retired in past releases, clamping
 * numeric ranges) stay JS-side — the schema is canonically TypeScript,
 * native is just persistence.
 */

import type { AppSettings } from "./types"
import { settingsOverride, writeSettingsOverride } from "./takeSettings"

// Schema version. Bumping this is a breaking change; on-load logic
// needs to inspect the old version and migrate.
const SETTINGS_VERSION = 1

const VERSION_KEY = "version"

/** Cache capacity presets — maps user-facing names to OutputCache config */
export const CACHE_PRESETS = {
    low:    { maxSize: 256 * 1024 * 1024, maxEntries: 50 },
    medium: { maxSize: 512 * 1024 * 1024, maxEntries: 100 },
    high:   { maxSize: 1024 * 1024 * 1024, maxEntries: 200 },
} as const

/**
 * Inclusive [min, max] for each clamped numeric setting. Listing them
 * here (vs. inline `if` blocks) keeps `loadSettings()` short and makes
 * new numeric settings a one-line entry. Out-of-range values fall back
 * to `getDefaultSettings()[key]`.
 */
const NUMERIC_BOUNDS = {
    fontSize:            [8, 20],
    codeFontSize:        [8, 24],
    gridSize:            [5, 100],
    gridMajorEvery:      [2, 20],
    autoSaveIntervalSec: [5, 300],
    defaultCanvasWidth:  [64, 8192],
    defaultCanvasHeight: [64, 8192],
    undoHistoryDepth:    [10, 500],
    scrubConfirmThreshold: [0, 100],
    glideSeconds:        [0.3, 3],
    nudgeSmall:          [0.1, 10],
    nudgeBig:            [1, 100],
} as const satisfies Partial<Record<keyof AppSettings, readonly [number, number]>>

/** The allowed values of each choice setting; anything else falls back to
 *  `getDefaultSettings()[key]`, as NUMERIC_BOUNDS does for numbers. */
const CHOICES = {
    cacheCapacity: ["low", "medium", "high"],
    glideStyle:    ["fly", "slide", "cut"],
    glideFit:      ["margin", "edge"],
    droppedVideos: ["ask", "copy", "link"],
} as const satisfies Partial<Record<keyof AppSettings, readonly string[]>>

/**
 * Returns the default settings object.
 */
export function getDefaultSettings(): AppSettings {
    return {
        theme: "carbon",
        fontSize: 14,
        codeFontSize: 14,
        userKeybindings: [],
        recentDocuments: [],
        agentServerEnabled: true,
        registerWithClaudeCode: false,
        registerWithCodex: false,
        mcpServerPort: 7896,
        animateTransitions: true,
        glideSeconds: 1,
        glideStyle: "fly",
        glideFit: "margin",
        skeletonOverlaySize: "world",
        skeletonOverlayScale: 1,
        gridSnapEnabled: false,
        rulersVisible: false,
        pixelGridVisible: true,
        gridSize: 20,
        gridMajorEvery: 5,
        nudgeSmall: 1,
        nudgeBig: 10,
        autoSaveEnabled: true,
        autoSaveIntervalSec: 30,
        defaultCanvasWidth: 1024,
        defaultCanvasHeight: 1024,
        undoHistoryDepth: 100,
        scrubConfirmThreshold: 5,
        cacheCapacity: "medium",
        hideOtherNodesWhilePainting: false,
        droppedVideos: "ask",
    }
}

/**
 * Resolve the auto-backup interval (ms) the session manager should use from
 * the user's Settings. `autoSaveEnabled === false` disables auto-backup
 * (0 ms, per `SessionManagerOptions`); otherwise the saved interval in
 * seconds is converted to ms, defaulting to 30 s when unset.
 *
 * Read once at session-manager creation: the native session handle fixes its
 * timer at create time (no live set-interval API), so a changed value takes
 * effect on the next launch.
 */
export function resolveAutoSaveIntervalMs(
    settings: Pick<AppSettings, "autoSaveEnabled" | "autoSaveIntervalSec">,
): number {
    if (settings.autoSaveEnabled === false) return 0
    return (settings.autoSaveIntervalSec ?? 30) * 1000
}

/**
 * Load settings from the native store. Returns defaults when native is
 * unavailable (test environments without a binding) or no settings have
 * been written yet.
 */
export function loadSettings(): AppSettings {
    const stored = loadStoredSettings()
    // A replay window runs on its take's settings (takeSettings.ts).
    const take = settingsOverride()
    return take ? { ...stored, ...take } : stored
}

function loadStoredSettings(): AppSettings {
    const defaults = getDefaultSettings()
    if (typeof magerie === "undefined" || !magerie.settings) return defaults

    const raw = magerie.settings.getAll()

    // Parse each native value (JSON-encoded string) into its typed form.
    // Native treats values as opaque text; we trust the schema here.
    const parsed: Record<string, unknown> = {}
    for (const [key, jsonValue] of Object.entries(raw)) {
        if (key === VERSION_KEY) continue
        try {
            parsed[key] = JSON.parse(jsonValue)
        } catch {
            // Bad entry — fall through to defaults for this key.
        }
    }

    const merged = { ...defaults, ...parsed } as AppSettings & Record<string, unknown>

    // Strip legacy fields removed in past releases so they don't linger
    // in users' settings forever (the on-disk file is rewritten on
    // every save). Add new entries here when removing settings fields.
    //
    // Sunset policy: a strip is safe to remove ~12 months after the
    // field's release-retire — by then any active user has saved at
    // least once and the field is gone from their settings.json. Note
    // the retire commit / date next to each `delete` so the sunset is
    // mechanical to compute later.
    delete (merged as Record<string, unknown>).cachedEntitlements                       // retired pre-#181 storage refactor
    delete (merged as Record<string, unknown>).useNativeCanvasPaint                     // #147 R4 (dd53d4a1, 2026-04)
    delete (merged as Record<string, unknown>).useNativeCanvasPaintDisplay              // #147 R4 (dd53d4a1, 2026-04)
    // Cloud-AI removal (2026-08-31): the three BYOK provider keys. These are
    // SECRETS, so unlike the strips above they are not merely tidy-up - a key
    // left in settings.json outlives the feature that could use it. Removing
    // the AppSettings fields alone would NOT clear them: loadSettings merges
    // whatever the native store holds, so saveSettings' `replace` would write
    // them straight back. These deletes are what makes the next save drop them.
    delete (merged as Record<string, unknown>).openaiApiKey                             // cloud-AI removal (2026-08)
    delete (merged as Record<string, unknown>).geminiApiKey                             // cloud-AI removal (2026-08)
    delete (merged as Record<string, unknown>).elevenLabsApiKey                         // cloud-AI removal (2026-08)
    // `mcpServerEnabled` turned the server on AND registered it with Claude
    // Code. Split in two (M1, 2026-09): the server is its own setting, on by
    // default; registration is opt-in. Someone who had it on keeps both.
    if ("mcpServerEnabled" in parsed) {
        if (!("registerWithClaudeCode" in parsed)) merged.registerWithClaudeCode = parsed.mcpServerEnabled === true
        if (parsed.mcpServerEnabled === true) merged.agentServerEnabled = true
    }
    delete (merged as Record<string, unknown>).mcpServerEnabled                         // M1 split (2026-09)
    // "Canvas Undo Steps" (5-100 paint steps per node): retired when paint
    // undo stopped having a step cap (#766, 2026-10). The stored value is
    // ignored; this drops it on the next save.
    delete (merged as Record<string, unknown>).canvasUndoRetention                      // #766 (2026-10)

    // Clamp numeric ranges to guard against corrupted settings. Keep
    // bounds in NUMERIC_BOUNDS so adding a new numeric setting is a
    // one-line entry, not another structurally-duplicated `if` block.
    for (const k of Object.keys(NUMERIC_BOUNDS) as (keyof typeof NUMERIC_BOUNDS)[]) {
        const [min, max] = NUMERIC_BOUNDS[k]
        const v = (merged as Record<string, unknown>)[k]
        if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
            (merged as Record<string, unknown>)[k] = defaults[k]
        }
    }

    for (const k of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
        const allowed: readonly string[] = CHOICES[k]
        if (!allowed.includes((merged as Record<string, unknown>)[k] as string)) {
            (merged as Record<string, unknown>)[k] = defaults[k]
        }
    }

    return merged as AppSettings
}

/**
 * Persist settings via the native store. Atomic: one `setMany` call,
 * one file write. No-op when native is unavailable.
 */
export function saveSettings(settings: AppSettings): void {
    if (writeSettingsOverride(settings)) return
    if (typeof magerie === "undefined" || !magerie.settings) return

    const entries: Record<string, string> = {
        [VERSION_KEY]: JSON.stringify(SETTINGS_VERSION),
    }
    for (const [key, value] of Object.entries(settings)) {
        if (value === undefined) continue
        entries[key] = JSON.stringify(value)
    }

    // `replace` wipes any stale keys (legacy fields stripped in
    // loadSettings) so they don't linger across sessions.
    magerie.settings.replace(entries)
}

/**
 * Persist only `changed`, leaving every other key as the store has it. The
 * store is shared by every open window, so a window writes the keys it
 * changed, never its whole snapshot (which would revert another window's
 * changes). A key changed to `undefined` is removed.
 */
export function saveSettingsKeys(changed: Partial<AppSettings>): void {
    if (writeSettingsOverride(changed)) return
    if (typeof magerie === "undefined" || !magerie.settings) return

    const entries: Record<string, string> = {
        [VERSION_KEY]: JSON.stringify(SETTINGS_VERSION),
    }
    for (const [key, value] of Object.entries(changed)) {
        if (value === undefined) magerie.settings.remove(key)
        else entries[key] = JSON.stringify(value)
    }
    magerie.settings.setMany(entries)
}
