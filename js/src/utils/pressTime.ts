import type { PressTime } from "./types"
// When a press happened, for double-press timing (#733).
//
// A double press is two presses close in TIME, and the time that matters is
// when the person pressed, not when JS got round to the handler. A pointer
// event carries the OS's own stamp (`timestamp`: seconds since boot, the
// NSEvent / QueryPerformanceCounter epoch; 0 where unsupported, #488), which
// is what the OS itself judges a double click by. `Date.now()` in the handler
// is late by however long the main thread was busy, so a stall of a few
// hundred ms between the two presses turned a double press into two singles
// (text-tool-select-move went red under load). The wall clock stays the
// fallback for an event without a stamp.
//
// The two clocks have different epochs, so a stamp is only ever compared with
// a stamp of the same kind.

/** The press time of `e`: its OS timestamp when it has one, else now. */
export function pressTime(e?: { readonly timestamp?: number } | null): PressTime {
    const t = e?.timestamp ?? 0
    return t > 0 ? { ms: t * 1000, fromEvent: true } : { ms: Date.now(), fromEvent: false }
}

/** True when `next` comes within `windowMs` after `prev`, on the same clock. */
export function isDoublePress(prev: PressTime | null, next: PressTime, windowMs: number): boolean {
    if (!prev || prev.fromEvent !== next.fromEvent) return false
    const dt = next.ms - prev.ms
    return dt >= 0 && dt < windowMs
}
