// Where Voice Notes runs: a Mac with macOS 26, or Windows while its speech
// addon is installed and on; in a customer's build only with the one switch
// below. The mic button and the talk key are the ways in:
// no menu item, no row on the Shortcuts page. Its switch in Settings >
// Integrations shows only where it can run.

import { useSyncExternalStore } from "react"
import { registerSuiteGlobal } from "../utils"
import { subscribeVoiceGate, voiceUnavailable } from "./gate"
import { getVoiceState, subscribeVoiceState, voiceNotesOn } from "./session"

/** Whether customers get Voice Notes: the one line a version with it and one
 *  without it differ by, beside their release notes. Off: no mic button, no talk
 *  key, no row in Settings, and `magerie voice` says it is not in this version.
 *  The site's two go with it: VOICE_NOTES_LIVE in
 *  website/src/templates/legal.tsx and `hidden` on the Handbook's
 *  talk-to-your-agent page. */
const VOICE_NOTES_FOR_CUSTOMERS = true

/** Whether customers can also talk over other apps' windows (window.ts). Off: no
 *  row in Settings, no key, no port, and a saved `voiceAnyApp` does nothing. */
const ANY_APP_FOR_CUSTOMERS = false

let forCustomers: boolean = VOICE_NOTES_FOR_CUSTOMERS
let anyAppForCustomers: boolean = ANY_APP_FOR_CUSTOMERS

/** This build shows nothing of Voice Notes, wherever it runs. */
export function voiceNotesHidden(): boolean {
    return typeof magerie === "undefined" || !(magerie.isDevBuild || forCustomers)
}

/** This build shows nothing of talking over other apps' windows. */
export function anyAppHidden(): boolean {
    return typeof magerie === "undefined" || !(magerie.isDevBuild || anyAppForCustomers)
}

/** Voice Notes runs here, and is switched on. */
export function voiceNotesRun(): boolean {
    return voiceNotesSwitch() && voiceNotesOn()
}

/** Voice Notes can run here, so Settings has its switch: this build has it and
 *  its speech can run. */
export function voiceNotesSwitch(): boolean {
    return !voiceNotesHidden() && voiceUnavailable() === ""
}

/** It can run, or a talk still ends after the speech addon went. */
function voiceNotesLive(): boolean {
    const { phase } = getVoiceState()
    return phase === "listening" || phase === "stopping" || voiceNotesSwitch()
}

function subscribeLive(watcher: () => void): () => void {
    const gate = subscribeVoiceGate(watcher)
    const state = subscribeVoiceState(watcher)
    return () => { gate(); state() }
}

/** `voiceNotesSwitch`, followed: it comes and goes with the speech addon. */
export function useVoiceNotesSwitch(): boolean {
    return useSyncExternalStore(subscribeVoiceGate, voiceNotesSwitch)
}

/** `voiceNotesSwitch`, followed, or a talk still ends after the addon went. */
export function useVoiceNotesLive(): boolean {
    return useSyncExternalStore(subscribeLive, voiceNotesLive)
}

/** Tests: a customer's build with Voice Notes, or without. */
export function _setVoiceNotesForCustomersForTests(value: boolean): void {
    forCustomers = value
}

/** Tests: a customer's build that has talking over other apps, or not. */
export function _setAnyAppForCustomersForTests(value: boolean): void {
    anyAppForCustomers = value
}

registerSuiteGlobal("customers' Voice Notes", {
    capture: () => ({ forCustomers, anyAppForCustomers }),
    restore: value => { ({ forCustomers, anyAppForCustomers } = value) },
})
