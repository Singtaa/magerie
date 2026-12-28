// Caret-key vocabulary for the editors' keymaps (EditorKeyHandler,
// StyledTextEdit). Platform is a parameter so tests pin both keymaps anywhere.
//
// Word key: Option (macOS), Ctrl (Windows). Line key: Cmd (macOS), Home/End
// (Windows). Alt edits nothing on Windows.

import { isWindowsPlatform } from "./platform"
import type { KeyChord, KeymapPlatform } from "./types"

export function keymapPlatform(): KeymapPlatform {
    return isWindowsPlatform() ? "windows" : "macos"
}

/** Ctrl: word. Win key (Meta): line, delivered only by tests (the OS keeps
 *  Win-arrow). Alt: null, unhandled. */
export function windowsCaretModifier(e: KeyChord): "word" | "line" | "none" | null {
    if (e.ctrlKey) return "word"
    if (e.altKey) return null
    return e.metaKey ? "line" : "none"
}
