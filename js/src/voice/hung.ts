// A transcriber that hangs. The engine answers each hold: every word up to the
// key's up is out ("said"), also when nothing was said. When it cut the sound
// there and never answers, that part hangs, and every part after it waits on
// it: only a new talk hears again (session.ts, startAgain). A mic that gives no
// sound, a model still on its way and a hold the engine could not cut are no hang.

import { endOf } from "./holds"
import { SILENT } from "./mics"
import type { VoiceHold } from "./types"

/** The answer comes in about 0.1 s, 0.3 s with three talks at once: this long without it is a hang, ms. */
const HUNG_MS = 8000
/** Before the engine's first answer: its model may still be loading, ms. */
const COLD_MS = 15_000
/** A hold that could not be cut has its words at the next pause, at most this long after it, ms. */
const WORDS_LATE = 4000
/** The app stood still when it looks again only after this long: the answer may lie behind it, ms. */
const STOOD = 1000

/** A hold as the watch sees it. */
interface WatchedHold extends VoiceHold {
    /** The engine has given out every word up to its end. */
    allSaid?: boolean
    /** The loudest sound in it (RMS). */
    loudest: number
    /** How long the app had stood still when it ended (the watch's own). */
    stood?: number
}

export interface AnswerWatch {
    /** A new talk's clock starts; what the engine is known to do stays. */
    restart(): void
    /** The engine gave out words, or that all are out. */
    heard(t: number): void
    /** Looks at the holds that are over, oldest first. */
    look(holds: readonly WatchedHold[], t: number): void
    /** The hold's words: still to come, all here, or never coming. */
    words(h: WatchedHold, t: number): "wait" | "here" | "hung"
}

export function createAnswerWatch(): AnswerWatch {
    let answers = false
    let heardAt = -1
    let seen = 0
    let stood = 0
    return {
        restart() {
            heardAt = -1
            seen = stood = 0
        },
        heard(t) {
            answers = true
            heardAt = t
        },
        look(holds, t) {
            for (const h of holds) if (h.to !== Infinity) h.stood ??= stood
            stood += Math.max(0, t - seen - STOOD)
            seen = t
        },
        words(h, t) {
            if (h.allSaid) return "here"
            const late = t - endOf(h)
            // Not cut: it could not be (its words come at a pause), or no sound comes any more.
            const cut = h.cutTo !== undefined || (answers && h.loudest >= SILENT && heardAt < h.to)
            if (!cut) return late >= WORDS_LATE ? "here" : "wait"
            return late - (stood - (h.stood ?? stood)) >= (answers ? HUNG_MS : COLD_MS) ? "hung" : "wait"
        },
    }
}
