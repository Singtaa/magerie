// Folds a run of engine strokes into ONE undo entry: an agent's polygon fill
// expands to an outline + scan lines (and long polylines split for the dab
// budget), which made hundreds of History entries.
//
// While a group is open, endStroke hands its Action here; endPaintGroup
// appends one composite whose revert walks the members backwards (native
// stacks are LIFO). canvasHistoryCost sums, so the scrubber still clamps to
// the real restorable window.

import { useCallback, useRef } from "react"
import type { Action, ActionLog } from "../../actions"

export interface UsePaintGroupResult {
    /** Nested calls are no-ops: the outermost wins. */
    beginPaintGroup: () => void
    /** Returns the member count (0 when none or no group open). */
    endPaintGroup: (label: string) => number
    /** True: the group took ownership and the caller must NOT append. */
    captureStrokeAction: (action: Action) => boolean
}

export function usePaintGroup(actionLog: ActionLog): UsePaintGroupResult {
    const pendingRef = useRef<Action[] | null>(null)

    const beginPaintGroup = useCallback(() => {
        if (!pendingRef.current) pendingRef.current = []
    }, [])

    const captureStrokeAction = useCallback((action: Action): boolean => {
        if (!pendingRef.current) return false
        pendingRef.current.push(action)
        return true
    }, [])

    const endPaintGroup = useCallback((label: string): number => {
        const members = pendingRef.current
        pendingRef.current = null
        if (!members || members.length === 0) return 0
        if (members.length === 1) {
            actionLog.append(members[0])
            return 1
        }
        const canvasHistoryCost = members.reduce((sum, a) => sum + (a.canvasHistoryCost ?? 0), 0)
        actionLog.append({
            id: `paint-group-${members[0].id}`,
            scope: members[0].scope,
            kind: "paint-group",
            label,
            timestamp: Date.now(),
            oneShot: members.some(a => a.oneShot),
            canvasHistoryCost,
            // A refusal from the FIRST member means nothing changed: pass it
            // up so the log drops the unreachable step.
            apply: () => {
                for (let i = 0; i < members.length; i++) {
                    if (members[i].apply() === false && i === 0) return false
                }
                return true
            },
            revert: () => {
                for (let i = members.length - 1; i >= 0; i--) {
                    if (members[i].revert() === false && i === members.length - 1) return false
                }
                return true
            },
            // Each member trims the canvas entries it owns.
            onEvict: (reason) => { for (const a of members) a.onEvict?.(reason) },
        })
        return members.length
    }, [actionLog])

    return { beginPaintGroup, endPaintGroup, captureStrokeAction }
}
