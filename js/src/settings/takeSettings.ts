// Record Mode (docs/design/record-mode.md section 3): a replay window runs
// on the settings its take was recorded with, not the person's. Grid snap,
// nudge steps, transitions, keybindings, QuickShape, pressure calibration,
// the brush overrides and the recents a picker or the Omni menu lists all
// change what the same input does. record/ snapshots them at Record
// (`takeSettingsSnapshot`) and sets them here for the replay window. While
// set, every read through `loadSettings` / `useSettings` sees them, and
// every write stays in this window's memory: a replay never writes the
// person's settings file.

import type { AppSettings } from "./types"

/** Settings that change nothing a take's input does: who the person is,
 *  their files, the agent server, saving, the cache, the theme. */
const NOT_IN_A_TAKE: ReadonlySet<string> = new Set([
    "authToken", "authApi", "authUsername", "authEmail", "lastLoginEmail", "signInNudgeShown", "bleedingEdgeBuilds", "agentLineTipShown", "agentLineTipOn", "voiceTalkKey", "voiceMic", "voiceNotes", "voiceAnyApp", "voiceNotesTold",
    "agentServerEnabled", "registerWithClaudeCode", "registerWithCodex", "mcpServerPort",
    "recentDocuments", "skeletonTemplateFiles", "lastCheckBodyProfile", "autoSaveEnabled", "autoSaveIntervalSec", "cacheCapacity", "theme",
])

let override: Partial<AppSettings> | null = null
const listeners = new Set<(phase: "before" | "after") => void>()

/** The settings a take records: every one that can change what its input
 *  does (a setting added later is in by default). */
export function takeSettingsSnapshot(settings: AppSettings): Partial<AppSettings> {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
        if (!NOT_IN_A_TAKE.has(key) && value !== undefined) out[key] = value
    }
    return out as Partial<AppSettings>
}

/** A replay window's settings (null: the person's again). */
export function setSettingsOverride(next: Partial<AppSettings> | null): void {
    // "before": a window's unwritten changes go where they were made.
    for (const l of [...listeners]) l("before")
    override = next ? { ...next } : null
    for (const l of [...listeners]) l("after")
}

/** The override in force, or null. */
export function settingsOverride(): Partial<AppSettings> | null {
    return override
}

/** While an override is in force, a write lands in it. False: none is. */
export function writeSettingsOverride(partial: Partial<AppSettings>): boolean {
    if (!override) return false
    override = { ...override, ...partial }
    return true
}

/** Called before and after the override is set or cleared. */
export function subscribeSettingsOverride(fn: (phase: "before" | "after") => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}
