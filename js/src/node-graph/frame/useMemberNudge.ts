// Arrow nudge for selected Frame members (Frame alignment, Figma's keys): an
// arrow moves the selection Small Nudge Frame units, Shift+arrow Big Nudge
// (settings, 1 and 10 unless changed, read at each press). A held arrow is ONE
// gesture: every press until that arrow's key-up adds to one total, previewed
// live, and the key-up commits it as one undo entry. Only with a member
// selected and the keys on the board itself, on a Frame's open Contents or
// on its inspector (each takes the keys when it opens, and a field there
// gives them back on Escape), so the Frame glide
// (Left / Right with nothing selected, #848), a focused field and any other
// control that holds the keys keep them.

import { useCallback, useRef } from "react"
import type { KeyboardEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import { useSettingsOptional } from "../../settings"
import type { NudgeTarget } from "./types"

/** Who may hand the arrows on: the board, a Frame's open Contents, or its
 *  inspector. */
function nudgeFocus(id: string | undefined): boolean {
    return id === "node-graph" || !!id?.startsWith("vector-frame-popover-") || !!id?.startsWith("frame-inspector-panel-")
}

const ARROWS: Record<string, { x: number; y: number }> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
}

/** Frame units per press when the settings name none. */
export const NUDGE_STEP = 1
export const NUDGE_STEP_SHIFT = 10

export interface UseMemberNudgeOptions {
    /** Any path, image or text member selected. */
    hasMemberSelection: () => boolean
    /** useMemberGroupMove's. */
    moveSelectedBy: NudgeTarget
}

export interface UseMemberNudgeResult {
    /** True when the key was a nudge (the board's own handler then skips it). */
    onKeyDown: (e: KeyboardEvent) => boolean
    onKeyUp: (e: KeyboardEvent) => boolean
}

export function useMemberNudge(options: UseMemberNudgeOptions): UseMemberNudgeResult {
    const optionsRef = useRef(options)
    optionsRef.current = options
    const settings = useSettingsOptional()?.settings
    const stepsRef = useRef({ small: NUDGE_STEP, big: NUDGE_STEP_SHIFT })
    stepsRef.current = { small: settings?.nudgeSmall ?? NUDGE_STEP, big: settings?.nudgeBig ?? NUDGE_STEP_SHIFT }
    // The gesture's total so far, null between gestures.
    const totalRef = useRef<{ dx: number; dy: number } | null>(null)

    const onKeyDown = useCallback((e: KeyboardEvent): boolean => {
        const dir = ARROWS[e.key]
        if (!dir || e.metaKey || e.ctrlKey || e.altKey) return false
        if (!nudgeFocus(magerie.getFocusedTestId?.())) return false
        const { hasMemberSelection, moveSelectedBy } = optionsRef.current
        if (!totalRef.current && !hasMemberSelection()) return false
        const step = e.shiftKey ? stepsRef.current.big : stepsRef.current.small
        const from = totalRef.current ?? { dx: 0, dy: 0 }
        const next = { dx: from.dx + dir.x * step, dy: from.dy + dir.y * step }
        if (!moveSelectedBy(next.dx, next.dy, "live")) return false
        totalRef.current = next
        e.preventDefault()
        return true
    }, [])

    const onKeyUp = useCallback((e: KeyboardEvent): boolean => {
        const total = totalRef.current
        if (!ARROWS[e.key] || !total) return false
        totalRef.current = null
        optionsRef.current.moveSelectedBy(total.dx, total.dy, "commit")
        return true
    }, [])

    return { onKeyDown, onKeyUp }
}
