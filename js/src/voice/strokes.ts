// A hold with laser strokes and no words (docs/design/voice-notes.md section
// 10.2n): the note says what was drawn. When it goes is the session's. Pure.

import { isLaserAct } from "./capture"
import type { VoiceAct, VoiceMark } from "./types"

const DID: Record<string, string> = { circle: "circled", underline: "underlined", trace: "traced over", point: "pointed at" }

/** The strokes begun after `told`, up to when the last note holds what was done. */
export function strokesSince(acts: readonly VoiceAct[], told: number): VoiceAct[] {
    return acts.filter((a) => isLaserAct(a.kind) && a.t > told).sort((a, b) => a.t - b.t)
}

/** A mark for each, with no word, numbered from `first`. */
export function strokeMarks(strokes: readonly VoiceAct[], first = 1): VoiceMark[] {
    return strokes.map((act, i) => ({ t: act.t, n: first + i, word: "", phrase: "", act, dt: 0, names: act.node ?? null, provisional: false }))
}

/** What the person did, each with its mark's token: "Circled[1] and pointed at[2]". */
export function strokesDone(marks: readonly VoiceMark[]): string {
    const did = marks.map((m) => `${DID[m.act?.kind ?? ""] ?? "marked"}[${m.n}]`)
    const all = did.length > 1 ? `${did.slice(0, -1).join(", ")} and ${did[did.length - 1]}` : did[0] ?? ""
    return all.charAt(0).toUpperCase() + all.slice(1)
}

/** The note's text, for the agent. */
export function strokesText(marks: readonly VoiceMark[]): string {
    const did = strokesDone(marks)
    return `With no words, the person ${did.charAt(0).toLowerCase()}${did.slice(1)}.`
}
