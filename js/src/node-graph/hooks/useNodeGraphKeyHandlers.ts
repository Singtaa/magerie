// Space HELD pans the board. A Space TAP (no pan, within SPACE_TAP_MS) runs
// the play key of every selected animation node, as Enter would: each node
// key declared `spaceTap` (a Flipbook, a Frame, a Video Timeline's Monitors).
// The pointer hook (useNodeGraphPointerHandlers) sets `spacePannedRef` as a
// pan starts, so a drag during the hold never reads as a tap. Right / Left glide to the next /
// previous Frame while nothing is selected (#848), and only when the key
// starts at the board itself: a focused slider has its own use for them.
// Tab (Omni), Cmd+D (lasso deselect) and the glide are board
// bindings; Space is the one raw key. A focused text field keeps every key:
// Tab opened Omni over a rename, and a space typed on Windows tapped a
// Frame's play.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { KeyboardEvent } from "../../styles"
import type { Selection } from "../../lasso"
import type { CursorClaim } from "../../utils"
import { isTextInputFocused, useKeybindingsCommandsOptional, useShortcut } from "../../keybindings"
import { spaceTapCommands } from "../nodeKeys"
import { boardNow } from "../../determinism"

/** A press longer than this is a hold, never a tap. */
export const SPACE_TAP_MS = 200

export interface UseNodeGraphKeyHandlersOptions {
    spaceHeldRef: MutableRefObject<boolean>
    isPanningRef: MutableRefObject<boolean>
    /** The held Space's "grab" and the pan's "grabbing" claims on the cursor
     *  (docs/cursor-states.md): a Space release ends both. */
    spaceCursor: CursorClaim
    panCursor: CursorClaim
    /** Cleared here on release. */
    spacePannedRef: MutableRefObject<boolean>
    setPanVersion: (fn: (v: number) => number) => void
    openOmniRef: MutableRefObject<(mode: "nodes" | "library") => void>
    isPixelFloatActiveRef: MutableRefObject<() => boolean>
    lassoSelectionRef: MutableRefObject<Selection | null>
    setLassoSelection: (v: Selection | null) => void
    recordLassoChangeRef: MutableRefObject<(before: Selection | null, after: Selection | null, label: string) => void>
    /** The Frame glide (#848). */
    glideRef: MutableRefObject<{ next: () => void; previous: () => void }>
    /** Anything selected: nodes, wires, strokes, paths, texts, images,
     *  groups, a lasso. The glide stands down for it: a member selection's
     *  arrows are the nudge. */
    hasSelection: () => boolean
}

export function useNodeGraphKeyHandlers(o: UseNodeGraphKeyHandlersOptions) {
    const spaceDownAtRef = useRef(0)
    const oRef = useRef(o); oRef.current = o
    const kb = useKeybindingsCommandsOptional()
    const kbRef = useRef(kb); kbRef.current = kb

    // The board's keys are board bindings, walked with every other key by
    // scope. Space stays a raw key on the board element below: its hold and
    // tap need the key-up, which a binding never sees.
    const board = { scope: "board" as const, repeat: false }
    // Shift+Tab, the Library, is its command's key (graph.openLibrary).
    useShortcut("Tab", useCallback(() => oRef.current.openOmniRef.current("nodes"), []), board)
    // Deselect, only on an active lasso. Blocked while pixels float: it
    // APPENDS, which wipes redo mid-gesture. Undoable: Cmd+Z brings the
    // selection back. Member duplicate's Cmd+D (members) ranks above it.
    const deselectLasso = useCallback(() => {
        const { lassoSelectionRef, setLassoSelection, recordLassoChangeRef } = oRef.current
        const prev = lassoSelectionRef.current
        setLassoSelection(null)
        recordLassoChangeRef.current(prev, null, "Deselect")
    }, [])
    const lassoDeselectLive = useCallback(() =>
        !!oRef.current.lassoSelectionRef.current && !oRef.current.isPixelFloatActiveRef.current(), [])
    // Ctrl+D too on a Mac, the Windows habit: one chord there.
    useShortcut("Cmd+D", deselectLasso, { ...board, when: lassoDeselectLive })
    useShortcut("Ctrl+D", deselectLasso, { ...board, when: lassoDeselectLive })
    // A held arrow would race through every Frame: one glide per press. Only
    // when the key starts at the board itself and nothing is selected.
    const glideLive = useCallback(() =>
        magerie.getFocusedTestId?.() === "node-graph" && !oRef.current.hasSelection(), [])
    useShortcut("Right", useCallback(() => oRef.current.glideRef.current.next(), []), { ...board, when: glideLive })
    useShortcut("Left", useCallback(() => oRef.current.glideRef.current.previous(), []), { ...board, when: glideLive })

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (isTextInputFocused()) return
        const { spaceHeldRef, spacePannedRef, spaceCursor } = oRef.current
        if (e.key === " " && !e.repeat) {
            spaceHeldRef.current = true
            spacePannedRef.current = false
            spaceDownAtRef.current = boardNow()
            spaceCursor.set("grab")
        }
    }, [])

    const handleKeyUp = useCallback((e: KeyboardEvent) => {
        if (e.key !== " ") return
        const { spaceHeldRef, isPanningRef, spacePannedRef, spaceCursor, panCursor, setPanVersion } = oRef.current
        // A field's Space never went down here, so its release is no tap.
        const held = spaceHeldRef.current
        spaceHeldRef.current = false
        spaceCursor.release()
        const panned = spacePannedRef.current || isPanningRef.current
        spacePannedRef.current = false
        if (isPanningRef.current) {
            isPanningRef.current = false
            magerie.findElementByTestId("node-graph")?.releasePointerCapture?.()
            panCursor.release()
            setPanVersion(v => v + 1)
        }
        // Space TAP -> the play keys: each runs where its key would (a
        // selected Flipbook, an animated Frame, a Timeline with Monitors).
        if (!held || panned || boardNow() - spaceDownAtRef.current > SPACE_TAP_MS) return
        const kb = kbRef.current
        if (!kb) return
        for (const command of spaceTapCommands()) kb.runCommand(command)
    }, [])

    return { handleKeyDown, handleKeyUp }
}
