// Which mic a talk hears, and what to say of it before and after a hold. Pure.
// An engine that lets a mic be picked lists them (`magerie.voice.mics`); one
// that does not lists none, and nothing here says a word. A mic the person did
// not pick is never put in another's place: it is only named.

import type { VoiceMic, VoiceMicPick } from "./types"

/** Louder than this, the loudest 10 ms (linear RMS), is a mic that hears
 *  something: about -70 dB, under a quiet room on a real mic. */
export const SILENT = 0.0003

/** The mic a hold opens now; null: none, or the one picked is not connected. */
export function micInUse(mics: readonly VoiceMic[], pick: VoiceMicPick | null): VoiceMic | null {
    return mics.find((m) => (pick ? m.id === pick.id : m.isDefault)) ?? null
}

/** Why it cannot be heard whatever is said: its own settings. */
function shut(mic: VoiceMic): string {
    if (mic.muted) return `${mic.name} is muted in the system's sound settings.`
    return mic.volume <= 0 ? `${mic.name} is at volume 0 in the system's sound settings.` : ""
}

/** What to know before a hold; "" when nothing. A virtual mic the person picked
 *  is meant. `heard`: the mic words last came from, as it was then: what was no
 *  hindrance to them is not said again. */
export function micWarning(mics: readonly VoiceMic[], pick: VoiceMicPick | null, heard: VoiceMic | null = null): string {
    if (mics.length === 0) return ""
    const mic = micInUse(mics, pick)
    if (!mic) return pick ? `${pick.name} is not connected. Pick another mic.` : "No mic is chosen. Pick one."
    const words = heard?.id === mic.id ? heard : null
    const why = shut(mic)
    if (why) return words && shut(words) === why ? "" : why
    if (!mic.isVirtual || pick || words) return ""
    return `${mic.name} is made by a program and may carry no sound. ${mics.length > 1 ? "Pick your mic." : "If so, connect another mic."}`
}

/** After a hold with no words: the mic gave no sound at all, by name; "" when
 *  it did, or the engine names no mic. */
export function micSilence(mics: readonly VoiceMic[], pick: VoiceMicPick | null, loudest: number): string {
    const mic = micInUse(mics, pick)
    return mic && loudest < SILENT ? shut(mic) || `No sound from ${mic.name}.` : ""
}

/** A hold, for the log: how long, on which mic, how loud. Never what was said. */
export function holdLine(ms: number, mic: string, loudest: number, words: number, opened = 0): string {
    const loud = loudest > 0 ? `loudest ${Math.round(20 * Math.log10(loudest))} dB` : "no sound"
    return `[voice] hold ${(ms / 1000).toFixed(1)} s on ${mic || "the system's mic"}: ${loud}, ${words} ${words === 1 ? "word" : "words"}${opened > 0 ? `, the mic opened in ${Math.round(opened)} ms` : ""}`
}
