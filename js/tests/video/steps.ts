// Step execution primitives, shared by the recorder and pinned on their own.
//
// `types.ts` declares WHAT a step is. This is the small amount of behaviour
// needed to execute one, kept out of `../video-recorder.test.tsx` because
// `record()` is gated behind MAGERIE_RECORD and drives hundreds of frames: a
// rule that only a take can exercise is a rule nothing checks. The recorder
// calls these, so there is no twin to drift.

import type { StepMods } from "./types"
import { primaryModifier } from "../framework"

/**
 * Modifier bitmask for `injectPointerEvent` / `injectKeyboardEvent`.
 *
 * `cmd` is the app's Cmd, `primaryModifier()`: Meta on the Mac, Ctrl on
 * Windows, so a shot written once with `cmd` presses the key a user there
 * would.
 */
export function modifierMask(mods?: StepMods): number {
    if (!mods) return 0
    const M = magerie.Modifier
    return (mods.cmd ? primaryModifier() : 0)
        | (mods.ctrl ? M.Ctrl : 0)
        | (mods.shift ? M.Shift : 0)
        | (mods.alt ? M.Alt : 0)
}

/**
 * How many characters of a `type` step should be on screen at eased progress
 * `u` (gap B).
 *
 * Characters land at u = (i + 1) / (length + 1), which is evenly spaced and
 * strictly INSIDE the step. Two reasons for the `+ 1` rather than the obvious
 * i/length:
 *
 *  - a step is active for `at <= t < at + dur`, so `u` never reaches 1 and the
 *    last character of an i/length schedule would never be typed;
 *  - the word finishing a beat before the step ends is what it should look
 *    like anyway - the cut holds on the finished word instead of ending on
 *    the keystroke.
 *
 * The recorder tracks how many it has already emitted and types the delta, so
 * a frame that spans several characters still emits all of them in order.
 */
export function typedCount(length: number, u: number): number {
    if (length <= 0) return 0
    const clamped = u < 0 ? 0 : u > 1 ? 1 : u
    const n = Math.floor(clamped * (length + 1))
    return n > length ? length : n
}
