// The keys pressed, drawn in an export's frames (docs/design/record-mode.md
// section 5): a row of key chips at the bottom of the window, from the take's
// own key rows (magerie.record.playKeys) at the player's take time, so they
// are on the take's clock, a gate's hold included, and right after a scrub.
// A dialog's answer is a chip of its own ("Opened Portrait.png", "Saved as
// Board 2.mage"), from playDialogs: no dialog shows while a take plays, so
// the chip is what says one was answered. Pure: KeyChips.tsx draws what
// keyChipsAt and dialogChipsAt return.

import { formatShortcutForDisplay } from "../keybindings"

/** [take ms, key, code, modifiers], as playKeys gives them. */
export type TakeKey = [number, string, string, number]

export interface KeyChip {
    /** The chord as the app's shortcuts show it ("⌘Z", "]", "Space"). */
    label: string
    /** Presses of it in a row, each before the last one's chip went. */
    count: number
    /** The take time of its last press. */
    lastMs: number
    /** 1, then down to 0 over its last FADE_MS. */
    opacity: number
}

/** How long a chip shows after its last press, take ms. */
export const KEY_SHOW_MS = 1500
const FADE_MS = 300
/** Chips at most: the newest. */
const MAX_CHIPS = 5
// A press further back than this cannot reach a chip still showing.
const LOOKBACK_MS = 30_000

const SHIFT = 1, CTRL = 2, ALT = 4, META = 8

const NAMES: Record<string, string> = {
    " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    Escape: "Esc", Backspace: "Backspace", Delete: "Delete", Enter: "Enter", Tab: "Tab",
}
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"])

/** A key press as the app's shortcuts show it; null for a modifier alone. */
export function keyLabel(key: string, modifiers: number): string | null {
    const isMac = magerie.platform === "macos"
    if (!key || MODIFIER_KEYS.has(key)) return null
    const parts: string[] = []
    if (modifiers & CTRL) parts.push("Ctrl")
    if (modifiers & ALT) parts.push("Alt")
    if (modifiers & SHIFT) parts.push("Shift")
    // The Windows key is the OS's: no app shortcut uses it (#1030).
    if (modifiers & META && isMac) parts.push("Cmd")
    const name = NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key)
    // "+" would split the chord: put it after the modifiers.
    if (name === "+") return parts.length ? `${formatShortcutForDisplay(parts.join("+"))}${isMac ? "" : "+"}+` : "+"
    return formatShortcutForDisplay([...parts, name].join("+"))
}

/** The first index whose time is past `ms` (keys are in take order). */
function firstAfter(keys: readonly TakeKey[], ms: number): number {
    let lo = 0, hi = keys.length
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (keys[mid][0] <= ms) lo = mid + 1
        else hi = mid
    }
    return lo
}

/** [take ms, kind, name, more, label], as playDialogs gives them. */
export type TakeDialog = [number, string, string, number, string]

/** How long a dialog's chip shows, take ms: its words take longer to read. */
export const DIALOG_SHOW_MS = 2500

/** A dialog's answer in words; null for one with nothing to say. */
export function dialogLabel(d: TakeDialog): string | null {
    const [, kind, name, more, label] = d
    if (kind === "alert") return label || null
    if (!name) return "Cancelled"
    if (kind === "open") return more > 0 ? `Opened ${name} and ${more} more` : `Opened ${name}`
    if (kind === "save") return `Saved as ${name}`
    if (kind === "eyedropper") return `Picked ${name}`
    return null
}

/** The dialog chips showing at take time `nowMs`, oldest first. */
export function dialogChipsAt(dialogs: readonly TakeDialog[], nowMs: number): KeyChip[] {
    const chips: KeyChip[] = []
    for (const d of dialogs) {
        const t = d[0]
        if (t > nowMs) break
        if (nowMs - t >= DIALOG_SHOW_MS) continue
        const label = dialogLabel(d)
        if (!label) continue
        chips.push({ label, count: 1, lastMs: t, opacity: Math.max(0, Math.min(1, (DIALOG_SHOW_MS - (nowMs - t)) / FADE_MS)) })
    }
    return chips.slice(-MAX_CHIPS)
}

/** The chips showing at take time `nowMs`, oldest first. */
export function keyChipsAt(keys: readonly TakeKey[], nowMs: number): KeyChip[] {
    const chips: KeyChip[] = []
    const end = firstAfter(keys, nowMs)
    for (let i = firstAfter(keys, nowMs - LOOKBACK_MS); i < end; i++) {
        const [t, key, , modifiers] = keys[i]
        const label = keyLabel(key, modifiers)
        if (!label) continue
        const last = chips[chips.length - 1]
        if (last && last.label === label && t - last.lastMs < KEY_SHOW_MS) {
            last.count++
            last.lastMs = t
        } else {
            chips.push({ label, count: 1, lastMs: t, opacity: 1 })
        }
    }
    const showing = chips.filter((c) => nowMs - c.lastMs < KEY_SHOW_MS)
    for (const c of showing) c.opacity = Math.max(0, Math.min(1, (KEY_SHOW_MS - (nowMs - c.lastMs)) / FADE_MS))
    return showing.slice(-MAX_CHIPS)
}
