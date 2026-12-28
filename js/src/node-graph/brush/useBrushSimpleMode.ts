// Brush Simple-mode commits (js/src/brush-simple). A category pick or macro
// release goes through the multi-key path: ONE history entry. A macro's
// interim drag drives the auto-preview directly, since interim changes never
// re-render BrushNode (as its stableOnChange).

import { useCallback, type MutableRefObject } from "react"
import type { BrushNodeParams } from "../../document"
import {
    getBrushCategory,
    categoryApplyEntries,
    macroApplyEntries,
    macroPreviewParams,
    type BrushUiMode,
    type BrushParamEntry,
} from "../../brush-simple"
import type { ChangePhase } from "../../utils"

export interface UseBrushSimpleModeArgs {
    nodeId: string
    paramsRef: MutableRefObject<Record<string, unknown> | undefined>
    onParamChangeRef: MutableRefObject<
        ((nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void) | undefined
    >
    onParamsChangeRef: MutableRefObject<
        ((nodeId: string, entries: Array<{ paramKey: string; value: unknown }>) => void) | undefined
    >
    /** Cleared on settings change: the live composite is the old settings. */
    hasLivePaintRef: MutableRefObject<boolean>
    /** The thumbnail capture reschedules past an in-flight drag. */
    lastInterimAtRef: MutableRefObject<number>
    scheduleAutoPreviewRegenRef: MutableRefObject<((params: BrushNodeParams) => void) | null>
}

export interface UseBrushSimpleModeResult {
    handlePickCategory: (categoryId: string) => void
    handleMacroChange: (macroKey: string, value: number, phase?: ChangePhase) => void
    handleSetUiMode: (mode: BrushUiMode) => void
}

export function useBrushSimpleMode(args: UseBrushSimpleModeArgs): UseBrushSimpleModeResult {
    const {
        nodeId, paramsRef, onParamChangeRef, onParamsChangeRef,
        hasLivePaintRef, lastInterimAtRef, scheduleAutoPreviewRegenRef,
    } = args

    const commitEntries = useCallback((entries: BrushParamEntry[]) => {
        if (entries.length === 0) return
        if (onParamsChangeRef.current) {
            onParamsChangeRef.current(nodeId, entries)
        } else {
            // Harnesses with only onParamChange: one entry per key.
            for (const e of entries) {
                onParamChangeRef.current?.(nodeId, e.paramKey, e.value, "commit")
            }
        }
    // Refs are stable; nodeId is the only real dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodeId])

    const handlePickCategory = useCallback((categoryId: string) => {
        const category = getBrushCategory(categoryId)
        if (!category) return
        hasLivePaintRef.current = false
        commitEntries(categoryApplyEntries(category))
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [commitEntries])

    const handleMacroChange = useCallback((macroKey: string, value: number, phase?: ChangePhase) => {
        const p = paramsRef.current as BrushNodeParams | undefined
        const category = getBrushCategory(p?.simpleCategory)
        if (!p || !category) return
        hasLivePaintRef.current = false
        if (phase === "live") {
            lastInterimAtRef.current = Date.now()
            scheduleAutoPreviewRegenRef.current?.(macroPreviewParams(p, category, macroKey, value))
        } else {
            commitEntries(macroApplyEntries(category, macroKey, value, p.simpleMacros))
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [commitEntries])

    const handleSetUiMode = useCallback((mode: BrushUiMode) => {
        // Quiet CONTENT write (as previewThumbnail): persists, no undo step,
        // no regen.
        onParamChangeRef.current?.(nodeId, "uiMode", mode, "commit", true, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodeId])

    return { handlePickCategory, handleMacroChange, handleSetUiMode }
}
