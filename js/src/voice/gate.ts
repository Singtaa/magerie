// Whether Voice Notes can run on this computer, and who is told when that
// changes. The Mac has the system's own speech. Windows' engine takes its model
// from an addon: for such an engine the addons module is asked one question,
// "is the speech feature ready?" (addons/README.md).

import { getAddonsManager } from "../addons"
import type { AddonFeatureSource } from "../addons"

/** Why not, while the speech addon is missing or switched off. */
export const SPEECH_OFF = "Turn on the speech addon in Settings > Addons to record."

/** How often the engine is asked whether the model's files are closed yet. */
const FILES_ASK_MS = 50

let source: AddonFeatureSource | null = null
let attached: { unsubscribe(): void } | null = null
/** Is it recording, and a wait for that to be over (session.ts sets both). */
let recording: { now(): boolean; over(): Promise<void> } = { now: () => false, over: () => Promise.resolve() }
const watchers = new Set<() => void>()

function tell(): void {
    for (const w of [...watchers]) w()
}

function holdsFiles(): boolean {
    return magerie.voice?.holdsFiles() ?? false
}

/** The recording is over, and the engine has closed the model's files: it does
 *  that on its own thread, a moment after a cancel. */
async function letGo(): Promise<void> {
    await recording.over()
    while (holdsFiles()) await new Promise<void>((resolve) => { setTimeout(resolve, FILES_ASK_MS) })
}

/** Is the engine's model here, where it needs one? The first ask starts reading
 *  what is installed; the watchers hear of it once read. */
function speechReady(): boolean {
    if (!magerie.voice.needsModel()) return true
    source ??= getAddonsManager()
    if (!attached) {
        attached = source.watchFeature("voice-notes", { changed: tell, letGo, inUse: () => recording.now() || holdsFiles() })
        void source.ensureLoaded().catch(() => {})
    }
    return source.isFeatureReady("voice-notes")
}

/** Why Voice Notes cannot run here, "" when it can. */
export function voiceUnavailable(): string {
    if (!magerie.voice) return "Voice Notes is not in this build."
    return magerie.voice.availability() || (speechReady() ? "" : SPEECH_OFF)
}

/** The speech addon's name, once the addons' list was asked for it; "" before that, and with none on it. */
let speechAddon = ""
let asked = false

export function speechAddonName(): string {
    return speechAddon
}

/** Asks the addons' list for the speech addon's name, where the engine needs
 *  one; the watchers hear of it. With no network the next ask tries again. */
export function askSpeechAddonName(): void {
    if (asked || !magerie.voice?.needsModel()) return
    asked = true
    source ??= getAddonsManager()
    const from = source
    void from.featureAddonName("voice-notes").then((name) => {
        if (from !== source || name === speechAddon) return
        speechAddon = name
        tell()
    }, () => { asked = false })
}

/** Told when `voiceUnavailable` may have changed: the speech addon came or went. */
export function subscribeVoiceGate(watcher: () => void): () => void {
    watchers.add(watcher)
    return () => { watchers.delete(watcher) }
}

export function setSpeechUse(use: { now(): boolean; over(): Promise<void> }): void {
    recording = use
}

/** The installed speech model's folder; "" for an engine that needs none. */
export function speechModelDir(): string {
    return attached ? source?.featureDir("voice-notes") ?? "" : ""
}

/** A recording started: the addon is in use, so the clean-up takes others first. */
export function markSpeechUsed(): void {
    if (attached) source?.markFeatureUsed("voice-notes")
}

/** Tests: an addons module of the test's own; null puts the app's back. */
export function _setVoiceGateForTests(next: AddonFeatureSource | null): void {
    attached?.unsubscribe()
    attached = null
    source = next
    speechAddon = ""
    asked = false
    tell()
}
