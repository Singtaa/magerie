// The stacking-order keys for Frame members and groups, Figma's per platform
// (help.figma.com, "Adjust alignment, rotation, position, and dimensions"):
// Cmd+] / Cmd+[ (Ctrl on Windows) bring forward / send backward one step;
// to front / to back are Cmd+Option+] / [ on the Mac, Ctrl+Shift+] / [ on
// Windows. The order math is frameMemberOrder's; the write is one
// reorderVectorItems through the board's member-action path.

import { useCallback, useRef } from "react"
import { useMemberKey } from "../nodeKeys"
import { keyTables } from "../keys"
import { isWindowsPlatform } from "../../utils"
import type { VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { VectorMemberAction } from "../types"
import { reorderSelection, type ReorderOp } from "./frameMemberOrder"

export interface UseMemberOrderKeysOptions {
    /** The pointer tool with a member or group selected. */
    enabled: boolean
    vectorPaths: VectorPath[]
    vectorGroups: VectorGroup[]
    frameImages: FrameImageElement[]
    texts: TextObject[]
    /** Every selected member and group id. */
    selectedIds: () => ReadonlySet<string>
    handleVectorMemberAction: (action: VectorMemberAction) => void
}

/** This platform's chord for a member key keys.ts declares. */
function declaredChord(command: string): string {
    const key = keyTables.flatMap(t => t.keys).find(k => k.command === command)!
    return isWindowsPlatform() && key.chordWindows ? key.chordWindows : key.chord
}

/** To front / to back: Cmd stands for Ctrl on Windows (keybindings). */
export const ORDER_TO_FRONT_KEY = declaredChord("members.toFront")
export const ORDER_TO_BACK_KEY = declaredChord("members.toBack")

export function useMemberOrderKeys(options: UseMemberOrderKeysOptions): void {
    const o = useRef(options); o.current = options
    const run = useCallback((op: ReorderOp) => {
        const s = o.current
        const items = reorderSelection({ paths: s.vectorPaths, groups: s.vectorGroups, images: s.frameImages, texts: s.texts }, s.selectedIds(), op)
        if (items.length > 0) s.handleVectorMemberAction({ type: "reorderVectorItems", items })
    }, [])
    const opts = { enabled: options.enabled }
    useMemberKey("members.forward", () => run("forward"), opts)
    useMemberKey("members.backward", () => run("backward"), opts)
    useMemberKey("members.toFront", () => run("front"), opts)
    useMemberKey("members.toBack", () => run("back"), opts)
}
