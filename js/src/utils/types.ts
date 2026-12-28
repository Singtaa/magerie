// Cross-module type contracts. Single-file helper types stay beside their
// implementations.

/**
 * A single change callback's place in its gesture:
 * - `"live"`: mid-gesture (drag frame, keystroke). Preview; no undo entry (a
 *   history layer may merge it into the gesture's).
 * - `"commit"`: final value (release, Enter, blur, discrete pick). Record it.
 *
 * Optional parameter: omitted = `"commit"`, so test `phase === "live"`, never
 * `phase !== "commit"`.
 *
 * A string, not a boolean: two opposite-meaning boolean flags type-check when
 * wired into each other.
 *
 * Two-callback components use `onChange` (live) + `onChangeEnd` (commit)
 * instead (Slider, HSVColorPicker, ColorPickerPanel).
 */
export type ChangePhase = "live" | "commit"

/**
 * One piece of process-wide state a test can change (#922 M14), as its owning
 * module registers it with `registerSuiteGlobal`. The test runner captures
 * it before any suite, restores it before each, and fails a suite after which
 * the restored state does not describe the same as the startup one.
 */
export interface SuiteGlobal<T = unknown> {
    /** The state now, in the form `restore` takes back. */
    capture: () => T
    /** Back to `startup`: what `capture` gave before any suite ran. */
    restore: (startup: T) => void
    /** A JSON-comparable view of a captured state, for the after-restore
     *  check and the runner's report; the state itself when omitted. Never a
     *  secret (a token describes as "set"). */
    describe?: (state: T) => unknown
}

export type KeymapPlatform = "macos" | "windows"

export interface KeyChord {
    key: string
    shiftKey: boolean
    ctrlKey: boolean
    altKey: boolean
    metaKey: boolean
}

/** Moves extend the selection when Shift is held. */
export type CaretMove =
    | "left" | "right" | "up" | "down"
    | "wordLeft" | "wordRight"
    | "lineStart" | "lineEnd"
    | "docStart" | "docEnd"

export type CaretDelete =
    | "deleteBackward" | "deleteForward"
    | "deleteWordBackward" | "deleteWordForward"
    | "deleteToLineStart" | "deleteToLineEnd"

export type CaretCommand = CaretMove | CaretDelete

export interface RGB { r: number; g: number; b: number }

export interface RGBA { r: number; g: number; b: number; a: number }

export interface HSL { h: number; s: number; l: number }

export interface HSV { h: number; s: number; v: number }

export type OKLCH = { L: number; C: number; H: number }

export type OKLAB = { L: number; a: number; b: number }

/** "tool": what the active tool shows (the brush cursor). "mode": a mode
 *  laid over the tool (the lasso transform). "gesture": what the hand is
 *  doing now (a pan, a held Space, a scroll). A higher tier wins. */
export type CursorClaimTier = "tool" | "mode" | "gesture"

export interface CursorClaim {
    /** Ask for this cursor style, in place of this claim's earlier ask. ""
     *  releases. */
    set(style: string): void
    /** Withdraw this claim's ask. */
    release(): void
}

export type FieldMath =
    /** An absolute value. `math`: an operator was applied, so the text was
     *  more than a number (a field's own parse keeps plain numbers). */
    | { kind: "value"; value: number; math: boolean }
    /** A step from the current value; null where the result isn't finite. */
    | { kind: "relative"; apply: (current: number) => number | null }

export interface FuzzyMatch {
    score: number
    indices: number[]
}

/** The element surface localPointer needs (every native element has it). */
export interface LocalPointerElement {
    convertPointFromScreen?: (screenX: number, screenY: number) => { x: number; y: number }
}

/** The pointer fields localPointer reads (a PointerEvent satisfies it). */
export interface LocalPointerEvent {
    readonly x: number
    readonly y: number
    readonly containerX: number
    readonly containerY: number
}

/** A press time on one clock. */
export interface PressTime {
    readonly ms: number
    /** True: the event's OS timestamp. False: the wall clock. */
    readonly fromEvent: boolean
}

export interface ReadRetry {
    /** `key` failed again: arms its wait and returns it in ms. `wake` runs when
     *  the wait ends, for the first three failures in a row only; after that the
     *  next ask simply waits out 4 s. */
    failed(key: string, wake: () => void): number
    /** False while `key` waits out a failure: don't ask yet. */
    due(key: string): boolean
    /** True while `key` waits for a wake that will come (the UI's "still trying"). */
    waking(key: string): boolean
    /** An answer: forget `key`'s failures and cancel its wait. */
    succeeded(key: string): void
    /** Its cache let `key` go unanswered: forget it the same way. */
    forget(key: string): void
    /** Cancel every wait (tests, document switch). */
    reset(): void
}

/** The clock the waits run on: the real timers, or a test's manual clock. */
export interface RetryTimers {
    set(fire: () => void, ms: number): unknown
    clear(handle: unknown): void
}

/** Word Right: "end" of the word (macOS), "start" of the next (Windows). */
export type WordStop = "end" | "start"

export interface LinePos { line: number; col: number }
