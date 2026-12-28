// The speech engine as a test speaks through it, and the talk key round its
// words: no mic, no window, a clock of its own that runs only as it is told.

import { beginHold, endHold, holdMayBegin } from "../../src/voice"
import { saveSettingsKeys } from "../../src/settings"
import { expect, stubNative } from "../framework"

export interface VoiceEngine {
    now(): number
    /** Sound of this loudness for `ms`. */
    level(ms: number, rms: number): void
    quiet(ms: number): void
    /** Words being said, not final yet. */
    live(text: string): void
    error(message: string): void
    /** The engine opened this mic. */
    using(name: string): void
    /** Apple's speech model is on its way to this Mac (false), or here. `offline`: no network to get it by. */
    model(ready: boolean, offline?: boolean): void
    /** Words to the end of their final; for the viewers, unless the key is down. */
    speak(words: string): void
    /** A final of words said from `from` on, ms. */
    final(words: string, from: number): void
    /** The talk key. `up(false)`: the engine still owes the words before it. */
    down(): void
    up(said?: boolean): void
    /** Every word up to the last cut is given out. */
    said(): void
    /** `ms` of quiet from an engine that cut the sound where it was asked to and gives nothing out for it. */
    hang(ms: number): void
    /** A hold of the key with these words, then quiet: a note. */
    say(words: string, quiet: number): void
}

/** `passed`: told of each step of its clock, for a test that moves the wall's
 *  with it. `step`: how often a level comes, ms. */
export function voiceEngine(passed: (ms: number) => void = () => {}, step = 100): VoiceEngine {
    let t = 0
    let seq = 0
    let asked: number[] = []
    let tell: (json: string) => void = () => {}
    // Somebody who has used it: the first time is voice-first-words.test.tsx.
    saveSettingsKeys({ voiceNotesTold: true })
    const send = (r: object) => tell(JSON.stringify(r))
    stubNative(magerie.voice, "availability", () => "")
    stubNative(magerie.voice, "needsModel", () => false)
    // No choice of mics, whatever this computer has: a test that wants some stubs its own.
    stubNative(magerie.voice, "mics", () => [])
    stubNative(magerie.voice, "nowMs", () => t)
    stubNative(magerie.voice, "start", (_o, onResult) => { t = 0; asked = []; tell = onResult; return true })
    stubNative(magerie.voice, "stop", () => send({ kind: "done" }))
    stubNative(magerie.voice, "cancel", () => {})
    stubNative(magerie.voice, "listen", () => {})
    stubNative(magerie.voice, "cut", (at) => { asked.push(at) })
    const mic: VoiceEngine = {
        now: () => t,
        level(ms, rms) {
            for (let k = 0; k < ms; k += step) {
                t += step
                passed(step)
                send({ kind: "level", rms, t })
            }
        },
        quiet: (ms) => mic.level(ms, 0.001),
        live: (text) => send({ kind: "volatile", text, start: t }),
        error: (message) => send({ kind: "error", message }),
        using: (name) => send({ kind: "using", id: name, name }),
        model: (ready, offline = false) => send({ kind: "model", ready, ...(ready ? {} : { offline }) }),
        speak(words) {
            const from = t
            mic.level(words.split(" ").length * 200, 0.1)
            mic.final(words, from)
        },
        final(words, from) {
            const list = words.split(" ")
            send({ kind: "final", seq: seq++, text: ` ${words}`, words: list.map((w, i) => ({ w, t0: from + i * 200, t1: from + i * 200 + 180 })) })
        },
        down() { expect(beginHold(holdMayBegin())).toBe(true) },
        up(said = true) {
            endHold()
            if (said) mic.said()
        },
        said() {
            const list = asked
            asked = []
            for (const at of list) send({ kind: "said", at })
        },
        hang(ms) {
            for (const at of asked) send({ kind: "cut", at, t: at })
            mic.quiet(ms)
        },
        say(words, quiet) {
            mic.down()
            mic.speak(words)
            mic.up()
            mic.quiet(quiet)
        },
    }
    return mic
}
