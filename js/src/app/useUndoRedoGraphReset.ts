// A graph-snapshot undo restores through useGraphHistory.restore, bypassing
// onAction, so the pipeline needs a full reset and the dirty flag a re-sync
// against the save point (a history position the log moves after the step).
// Both run once the walk has returned: the history's writes are synchronous,
// so getGraph() IS the restored graph by then.
//
// Only a walk that CHANGED the graph resets: a paint undo leaves it alone,
// and a full push would drop the engine-only paintVersion.
//
// A failed run's take-back (runAsOneStepOrNone: a build script, an extension
// command) reverts its graph steps the same way, so it resets the same way,
// once, when the log says it is done.

import { useCallback, useEffect, useRef } from "react"
import type { Graph } from "../node-graph"
import type { UseUndoRedoGraphResetOptions, UseUndoRedoGraphResetResult } from "./types"

export function useUndoRedoGraphReset(options: UseUndoRedoGraphResetOptions): UseUndoRedoGraphResetResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const runUndoRedo = useCallback((walk: () => boolean) => {
        if (!walk()) return
        const { getGraph, isAtSavePoint, onGraphReset, onDirtySync } = optionsRef.current
        onGraphReset(getGraph())
        onDirtySync(!isAtSavePoint())
    }, [])

    const log = options.log
    useEffect(() => log?.subscribe((event) => {
        if (event.type === "takenBack" && event.actions.some(a => a.kind === "graph-snapshot")) runUndoRedo(() => true)
    }), [log, runUndoRedo])

    return { runUndoRedo }
}
