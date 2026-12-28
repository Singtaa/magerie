// The lasso Transform sub-mode. One boolean expresses three outcomes through
// the exit-intent ref: every dismiss handler sets it BEFORE flipping the flag,
// so NodeGraph's effect reads it on the falling edge.

import { useCallback, useEffect, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import type { ActiveTool } from "../document"
import type { UseLassoTransformModeOptions, UseLassoTransformModeResult } from "./types"

export function useLassoTransformMode(
    options: UseLassoTransformModeOptions,
): UseLassoTransformModeResult {
    const { activeTool, activeToolRef, setActiveTool } = options

    const [lassoTransformActive, setLassoTransformActive] = useState(false)
    const lassoTransformActiveRef = useRef(lassoTransformActive)
    lassoTransformActiveRef.current = lassoTransformActive
    const [lassoSelectionExists, setLassoSelectionExists] = useState(false)
    const lassoSelectionExistsRef = useRef(lassoSelectionExists)
    lassoSelectionExistsRef.current = lassoSelectionExists

    const exitIntentRef = useRef<"cancel" | "commit">("cancel")
    const getLassoTransformExitIntent = useCallback(() => exitIntentRef.current, [])

    // A paste switches to the lasso for its transform without being asked to,
    // so its commit or cancel hands back the tool before it. This runs after
    // NodeGraph's falling edge has read the exit intent (a child's effects run
    // first), so the auto-exit below can't turn the commit into a cancel. A
    // tool picked while the paste floated stays.
    const toolBeforePasteRef = useRef<ActiveTool | null>(null)
    useEffect(() => {
        if (lassoTransformActive) return
        const before = toolBeforePasteRef.current
        toolBeforePasteRef.current = null
        if (before && activeToolRef.current === "lasso") setActiveTool(before)
    }, [lassoTransformActive, activeToolRef, setActiveTool])

    // Leaving the lasso tool or the selection CANCELS.
    useEffect(() => {
        if (activeTool !== "lasso" || !lassoSelectionExists) {
            exitIntentRef.current = "cancel"
            setLassoTransformActive(false)
        }
    }, [activeTool, lassoSelectionExists])

    // Active: COMMIT and exit. Idle: enter, switching to lasso if needed.
    const handleLassoTransformToggle = useCallback(() => {
        if (lassoTransformActiveRef.current) {
            exitIntentRef.current = "commit"
            setLassoTransformActive(false)
            return
        }
        if (!lassoSelectionExistsRef.current) return
        if (activeToolRef.current !== "lasso") setActiveTool("lasso")
        setLassoTransformActive(true)
    }, [activeToolRef, setActiveTool])

    const handleLassoTransformCancel = useCallback(() => {
        exitIntentRef.current = "cancel"
        setLassoTransformActive(false)
    }, [])

    const handleLassoTransformCommit = useCallback(() => {
        exitIntentRef.current = "commit"
        setLassoTransformActive(false)
    }, [])

    // All three updates in ONE batch: the auto-exit effect would cancel the
    // paste at once, since the tool and `lassoSelectionExists` are still stale
    // (NodeGraph confirms the selection a beat later, with the same value).
    const handleRequestFloatingPaste = useCallback(() => {
        if (activeToolRef.current !== "lasso") toolBeforePasteRef.current = activeToolRef.current
        setActiveTool("lasso")
        setLassoSelectionExists(true)
        exitIntentRef.current = "cancel"
        setLassoTransformActive(true)
    }, [activeToolRef, setActiveTool])

    return {
        lassoTransformActive,
        lassoSelectionExists,
        setLassoSelectionExists,
        lassoSelectionExistsRef,
        getLassoTransformExitIntent,
        handleLassoTransformToggle,
        handleLassoTransformCancel,
        handleLassoTransformCommit,
        handleRequestFloatingPaste,
    }
}
