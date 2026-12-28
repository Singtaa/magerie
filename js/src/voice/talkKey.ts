// The talk key (docs/design/voice-notes.md section 10.2n): held, the words go
// to the agent; Esc while held drops them, and G and V pick the board's laser
// and pointer, though a Terminal or a text field has the keyboard. By its place on the keyboard, and
// before anything else hears it, a Terminal and a text field too
// (magerie.setHoldKey). A tap does what the key does anywhere else, on its way
// up. The session (session.ts) hears only of holds, never of a tap.

import { loadSettings } from "../settings"
import { beginHold, cancelHold, canHold, endHold, holdIsOpen, holdMayBegin, micMayClose, pickBoardTool } from "./session"

/** Let go sooner than this it was a tap, ms: a typed key is down about 80 to 120. */
const TAP = 200

const TALK_KEY = "Backquote"
/** The keys Settings offers, each with its name; a KeyboardEvent.code names the key's place. */
export const TALK_KEYS: readonly { code: string; label: string }[] = [
    { code: "Backquote", label: "`" }, { code: "F5", label: "F5" }, { code: "F6", label: "F6" }, { code: "F8", label: "F8" }, { code: "F9", label: "F9" },
]

let registered = ""
/** The key's press while it may still be a tap: its time on the voice clock (-1: the mic is off) and Date.now(). */
let press: { at: number; since: number; timer: ReturnType<typeof setTimeout> } | null = null
let holding = false

export function talkKey(code = loadSettings().voiceTalkKey): string {
    return TALK_KEYS.some((k) => k.code === code) ? code! : TALK_KEY
}

export function talkKeyLabel(): string {
    const code = talkKey()
    return TALK_KEYS.find((k) => k.code === code)!.label
}

function drop(): void {
    if (press) clearTimeout(press.timer)
    press = null
}

/** It was a tap: the mic, opened for a hold, may close. */
function tapped(): void {
    drop()
    micMayClose()
}

/** The press is a hold: it began when the key went down. */
function hold(): void {
    if (!press) return
    const at = press.at
    drop()
    holding = beginHold(at)
}

function onKey(phase: "down" | "up" | "other" | "key" | "escape" | "lost", heldMs: number, key: string): boolean {
    switch (phase) {
        case "down":
            if (!canHold()) return false
            // Left open when nothing said it ended: this press ends it.
            if (holdIsOpen()) endHold()
            drop()
            press = { at: holdMayBegin(), since: Date.now(), timer: setTimeout(hold, TAP) }
            return true
        case "other":
            // Typed on before it was a hold: a tap.
            if (press && (heldMs >= 0 ? heldMs : Date.now() - press.since) < TAP) {
                tapped()
                return false
            }
            hold()
            return true
        case "key":
            return holdIsOpen() && pickBoardTool(key)
        case "escape":
            hold()
            if (!holding) {
                tapped()
                return false
            }
            cancelHold()
            return true
        case "lost":
        case "up": {
            // The timer may be late: the key's own times say.
            if (press) {
                const held = heldMs >= 0 ? heldMs : Date.now() - press.since
                if (held < TAP) {
                    tapped()
                    return false
                }
                hold()
            }
            // By the hold itself too: whatever became of the press, letting go ends it.
            if (holding || holdIsOpen()) endHold()
            holding = false
            return true
        }
    }
}

/** The key is listened for, or not: Voice Notes on, off, another key picked (`picked`). */
export function listenForTalkKey(on: boolean, picked?: string): void {
    const code = on ? talkKey(picked) : ""
    if (code === registered) return
    if (registered) {
        tapped()
        if (holding) endHold()
        holding = false
    }
    registered = code
    if (code) magerie.setHoldKey?.(code, onKey)
    else magerie.setHoldKey?.(null)
}

/** The panel's line, held with the mouse in place of the key. */
export function holdWithPointer(down: boolean): void {
    if (down) {
        holding = beginHold(holdMayBegin())
        magerie.setHoldTakesEscape?.(holding)
        return
    }
    magerie.setHoldTakesEscape?.(false)
    if (holding || holdIsOpen()) endHold()
    holding = false
}
