import type { ParsedShortcut, NativeKeyboardEvent, KeybindingRegistration, UserKeybinding } from "./types"
import { isWindowsPlatform } from "../utils"

/**
 * On Windows, Ctrl is the command modifier: it becomes `cmd: true` with
 * `ctrl: false`, so a shortcut written "Cmd+X" fires on Ctrl+X. One written
 * "Ctrl+X" still resolves, because the matcher aliases cmd and ctrl on
 * Windows. The Windows key (metaKey) is the OS's: it is no modifier here,
 * and no shortcut fires on it (#1030).
 */
export function parseKeyboardEvent(event: NativeKeyboardEvent): ParsedShortcut {
    let key = event.key.toLowerCase()

    // Option changes the character on macOS (Alt+F is "ƒ") and Shift changes
    // punctuation and digits (Shift+, is "<"), so with either held the key
    // comes from event.code: registrations name the BASE key ("Shift+,"),
    // never the shifted character (none does). A dead key (' on
    // US-International) comes unnamed, "Unidentified" from the Windows host
    // or "Dead" from a browser, so it comes from event.code too: Ctrl+' still
    // finds "Cmd+'". The code names the key by its place on a U.S. keyboard,
    // as with Shift and Alt: on a German layout the ^ dead key sits where `
    // does, so Ctrl+^ fires a "Cmd+`" binding.
    const unnamed = key === "unidentified" || key === "dead"
    // On a non-Latin layout (Cyrillic, Greek, Hebrew) a letter key types a
    // letter no binding names, so it is read as the letter its code names:
    // the F key is F. A Latin letter still follows the layout (Dvorak's U
    // is U). The number row is its digit on every layout: AZERTY's unshifted
    // 1 key types &, and Shift and that key is Shift+1, as on a US keyboard.
    const foreignLetter = /^Key[A-Z]$/.test(event.code ?? "") && key.length === 1 && key.charCodeAt(0) > 0x7f
    const numberRow = /^Digit[0-9]$/.test(event.code ?? "")
    // A Chinese input method's layout types full-width punctuation on the
    // punctuation keys (Pinyin's [ and ] are 【 and 】, its backslash 、), which
    // no binding names, so the key is read from its code too (#1112). A
    // letter there still follows the layout (German's [ key is ü).
    const foreignPunctuation = PUNCTUATION_CODES.has(event.code ?? "") && key.length === 1
        && key.charCodeAt(0) > 0x7f && !/\p{L}/u.test(key)
    // A Latin letter is itself under any modifier: AZERTY's Shift+A is
    // Shift+A, though its code names the Q key's place.
    const latinLetter = /^[a-z]$/.test(key)
    if ((event.altKey || event.shiftKey || unnamed || foreignLetter || numberRow || foreignPunctuation) && event.code && !latinLetter) {
        const codeKey = codeToKey(event.code)
        if (codeKey) {
            key = codeKey
        }
    }

    const keyMap: Record<string, string> = {
        " ": "space",
        "arrowup": "up",
        "arrowdown": "down",
        "arrowleft": "left",
        "arrowright": "right",
        "escape": "esc",
        "backspace": "delete",  // macOS ⌫ sends "Backspace": treat as "Delete"
    }

    if (keyMap[key]) {
        key = keyMap[key]
    }

    const isWin = isWindowsPlatform()
    return {
        key,
        modifiers: {
            cmd: isWin ? event.ctrlKey : event.metaKey,
            ctrl: isWin ? false : event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
            // Kept, not dropped: without it Win+B read as a bare B (#1030).
            ...(isWin && event.metaKey ? { win: true } : {}),
        },
    }
}

/**
 * Swaps "cmd" and "ctrl" when exactly one is present (otherwise returns the
 * input), so the Windows matcher fires both "Ctrl+X" and "Cmd+X" registrations
 * on a Ctrl-X press.
 */
export function aliasCmdCtrl(normalized: string): string {
    const parts = normalized.split("+")
    const last = parts[parts.length - 1]
    const mods = parts.slice(0, -1)
    const hasCmd = mods.includes("cmd")
    const hasCtrl = mods.includes("ctrl")
    if (hasCmd === hasCtrl) return normalized
    const swapped = mods.map((m) => (m === "cmd" ? "ctrl" : m === "ctrl" ? "cmd" : m)).sort()
    return [...swapped, last].join("+")
}

/** True if the current platform treats Ctrl as the command modifier. */
export function platformUsesCtrlAsCmd(): boolean {
    return isWindowsPlatform()
}

/** The punctuation keys, by KeyboardEvent.code. */
const PUNCTUATION_CODES = new Set(["Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash", "Backquote"])

/** KeyA-KeyZ, Digit0-Digit9 and the common non-alpha codes. */
function codeToKey(code: string): string | null {
    if (code.startsWith("Key") && code.length === 4) {
        return code[3].toLowerCase()
    }
    if (code.startsWith("Digit") && code.length === 6) {
        return code[5]
    }
    const codeMap: Record<string, string> = {
        "Space": "space",
        "Enter": "enter",
        "Escape": "esc",
        "Backspace": "delete",
        "Tab": "tab",
        "ArrowUp": "up",
        "ArrowDown": "down",
        "ArrowLeft": "left",
        "ArrowRight": "right",
        "Minus": "-",
        "Equal": "=",
        "BracketLeft": "[",
        "BracketRight": "]",
        "Backslash": "\\",
        "Semicolon": ";",
        "Quote": "'",
        "Comma": ",",
        "Period": ".",
        "Slash": "/",
        "Backquote": "`",
    }
    return codeMap[code] ?? null
}

/**
 * Examples:
 *   "Cmd+Z" -> "cmd+z"
 *   "Meta+z" -> "cmd+z"
 *   "command+Z" -> "cmd+z"
 *   "Ctrl+Shift+S" -> "ctrl+shift+s"
 *   "Alt+Option+X" -> "alt+x" (deduplicated)
 */
export function normalizeShortcut(shortcut: string): string {
    const parts = shortcut.toLowerCase().split("+").map((p) => p.trim())

    const modifiers = new Set<string>()
    let key = ""

    for (const part of parts) {
        if (part === "cmd" || part === "command" || part === "meta") {
            modifiers.add("cmd")
        } else if (part === "ctrl" || part === "control") {
            modifiers.add("ctrl")
        } else if (part === "alt" || part === "option") {
            modifiers.add("alt")
        } else if (part === "shift") {
            modifiers.add("shift")
        } else {
            key = part
        }
    }

    // The macOS ⌫ key reports "backspace".
    if (key === "backspace") key = "delete"
    if (key === "escape") key = "esc"

    const sortedModifiers = Array.from(modifiers).sort()

    return [...sortedModifiers, key].join("+")
}

/** Same output form as normalizeShortcut. */
export function buildShortcutString(parsed: ParsedShortcut): string {
    const parts: string[] = []

    // Alphabetical, as normalizeShortcut sorts them.
    if (parsed.modifiers.alt) parts.push("alt")
    if (parsed.modifiers.cmd) parts.push("cmd")
    if (parsed.modifiers.ctrl) parts.push("ctrl")
    if (parsed.modifiers.shift) parts.push("shift")
    // No registration names it (normalizeShortcut keeps cmd, ctrl, alt and
    // shift only), so a Windows-key chord matches none (#1030).
    if (parsed.modifiers.win) parts.push("win")

    parts.push(parsed.key)

    return parts.join("+")
}

/**
 * On Mac: "Cmd+Shift+Z" -> "⌘⇧Z"
 * On Windows: "Cmd+Shift+Z" -> "Ctrl+Shift+Z"
 */
export function formatShortcutForDisplay(shortcut: string): string {
    const parts = shortcut.split("+").map((p) => p.trim())
    const isMac = typeof magerie !== "undefined"
        ? magerie.platform === "macos"
        : typeof navigator !== "undefined" && navigator.platform?.includes("Mac")

    const formatted = parts.map((part) => {
        const lower = part.toLowerCase()

        if (lower === "cmd" || lower === "command" || lower === "meta") {
            return isMac ? "⌘" : "Ctrl"
        }
        if (lower === "ctrl" || lower === "control") {
            return isMac ? "⌃" : "Ctrl"
        }
        if (lower === "alt" || lower === "option") {
            return isMac ? "⌥" : "Alt"
        }
        if (lower === "shift") {
            return isMac ? "⇧" : "Shift"
        }
        if (lower === "backspace") {
            return isMac ? "⌫" : "Backspace"
        }
        if (lower === "delete") {
            return isMac ? "⌦" : "Delete"
        }
        if (lower === "enter" || lower === "return") {
            return isMac ? "↩" : "Enter"
        }
        if (lower === "tab") {
            return isMac ? "⇥" : "Tab"
        }
        if (lower === "esc" || lower === "escape") {
            return "Esc"
        }
        if (lower === "space") {
            return "Space"
        }
        if (lower === "up") {
            return "↑"
        }
        if (lower === "down") {
            return "↓"
        }
        if (lower === "left") {
            return "←"
        }
        if (lower === "right") {
            return "→"
        }

        return part.charAt(0).toUpperCase() + part.slice(1)
    })

    return isMac ? formatted.join("") : formatted.join("+")
}

/**
 * Mac modifier glyphs (⌘ ⌥ ⇧ ⌃ ⌫ ⌦ ↩ ⇥) inside prose become words on
 * Windows; a no-op on Mac. tooltip/registry.ts writes them as glyphs, which
 * on Windows render wrongly or read as random arrows, so one source string
 * serves both. Pair-aware: "⌘-G" becomes "Ctrl+G", "⇧-click" "Shift+click".
 */
export function formatModifierGlyphs(text: string): string {
    const isMac = typeof magerie !== "undefined"
        ? magerie.platform === "macos"
        : typeof navigator !== "undefined" && navigator.platform?.includes("Mac")
    if (isMac) return text

    const replacements: Array<[RegExp, string]> = [
        // Pairs first, or the standalone pass would eat their glyph.
        [/⌘-/g, "Ctrl+"],
        [/⌥-/g, "Alt+"],
        [/⇧-/g, "Shift+"],
        [/⌃-/g, "Ctrl+"],
        [/⌘/g, "Ctrl"],
        [/⌥/g, "Alt"],
        [/⇧/g, "Shift"],
        [/⌃/g, "Ctrl"],
        [/⌫/g, "Backspace"],
        [/⌦/g, "Delete"],
        [/↩/g, "Enter"],
        [/⇥/g, "Tab"],
    ]
    let out = text
    for (const [from, to] of replacements) out = out.replace(from, to)
    return out
}

/** Equal after normalization. */
export function shortcutsConflict(a: string, b: string): boolean {
    return normalizeShortcut(a) === normalizeShortcut(b)
}

/** A single character or space, with no modifier but Shift. */
export function isPrintableKeyEvent(parsed: ParsedShortcut): boolean {
    if (parsed.modifiers.cmd || parsed.modifiers.ctrl || parsed.modifiers.alt || parsed.modifiers.win) {
        return false
    }

    if (parsed.key.length === 1 || parsed.key === "space") {
        return true
    }

    return false
}

export function parseShortcutString(shortcut: string): ParsedShortcut {
    const normalized = normalizeShortcut(shortcut)
    const parts = normalized.split("+")

    const key = parts[parts.length - 1]
    const modifierParts = parts.slice(0, -1)

    return {
        key,
        modifiers: {
            cmd: modifierParts.includes("cmd"),
            ctrl: modifierParts.includes("ctrl"),
            alt: modifierParts.includes("alt"),
            shift: modifierParts.includes("shift"),
        },
    }
}

/**
 * The chord that fires `commandType` now: an enabled override's, else the
 * registered one. Any override retires the registered chord, so a disabled one
 * resolves to none: every label shows only a key that fires. A bound command
 * is not in `keybindings` (its chord is one per scope), so its caller passes
 * its registered chord as `boundDefault`.
 */
export function resolveCommandShortcut(
    labels: { keybindings: ReadonlyMap<string, KeybindingRegistration>; userOverrides: readonly UserKeybinding[] },
    commandType: string,
    boundDefault?: string,
): string | undefined {
    const override = labels.userOverrides.find(o => o.commandType === commandType)
    if (override) return override.disabled ? undefined : override.shortcut
    if (boundDefault !== undefined) return boundDefault
    for (const [, reg] of labels.keybindings) {
        if (reg.commandType === commandType) return reg.shortcut
    }
    return undefined
}
