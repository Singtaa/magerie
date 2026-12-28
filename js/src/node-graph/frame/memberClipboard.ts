// The member clipboard (#1008): what the last Cmd+C / Cmd+X of Frame members
// took. Module-level like the node clipboard (hooks/useClipboard), so a copy
// survives remounts. One clipboard for the user: a member copy clears the
// node package (useMemberClipboard) and a node copy clears this (through the
// Frame port's clipboard, createFrameBoardPort), so Cmd+V pastes what was
// copied last; a Cmd+C in another app invalidates both.

import { registerSuiteGlobal } from "../../utils"
import type { MemberClip } from "./types"

let sharedClip: MemberClip | null = null
let sharedChangeCount = -1

export function setMemberClip(clip: MemberClip): void {
    sharedClip = clip
    // An empty system clipboard keeps the OS paste out of a text field, as a
    // node copy does; the count then tells an outside copy apart.
    if (typeof magerie.copyToClipboard === "function") magerie.copyToClipboard("")
    sharedChangeCount = typeof magerie.getClipboardChangeCount === "function" ? magerie.getClipboardChangeCount() : -1
}

/** Null when empty or replaced by a copy in another app. */
export function getMemberClip(): MemberClip | null {
    if (!sharedClip) return null
    if (sharedChangeCount >= 0 && typeof magerie.getClipboardChangeCount === "function" && magerie.getClipboardChangeCount() !== sharedChangeCount) return null
    return sharedClip
}

export function clearMemberClip(): void {
    sharedClip = null
    sharedChangeCount = -1
}

registerSuiteGlobal("member clipboard", {
    capture: () => sharedClip,
    restore: () => clearMemberClip(),
    describe: clip => clip !== null,
})
