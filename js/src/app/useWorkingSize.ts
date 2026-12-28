// The board's Working Size (pipeline/workingSize.ts): one switch that makes
// every picture at a share of its size while you work, saved with the
// document as `workspace.workingScale` (absent = Full). The pipeline holds
// the live value; this keeps it, the document and the titlebar in step.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react"
import { parseWorkingScale } from "../pipeline"
import type { NativePipelineEngine, WorkingScale } from "../pipeline"
import type { DocumentHandle } from "../document"

export function useWorkingSize(
    pipelineEngine: Pick<NativePipelineEngine, "setWorkingScale">,
    docHandleRef: MutableRefObject<DocumentHandle | null>,
    documentKey: number,
    markDirty: () => void,
): { workingScale: WorkingScale; getWorkingScale: () => WorkingScale; setWorkingScale: (scale: WorkingScale) => void } {
    const [workingScale, setScaleState] = useState<WorkingScale>(1)
    // The value set last, before it renders: a script sets it and reads it
    // back in one go.
    const latest = useRef<WorkingScale>(1)
    const markDirtyRef = useRef(markDirty)
    markDirtyRef.current = markDirty

    // Each open (and each swap) reads the document's own.
    useEffect(() => {
        latest.current = parseWorkingScale(docHandleRef.current?.document.workspace?.workingScale)
        setScaleState(latest.current)
    }, [documentKey, docHandleRef])

    useEffect(() => {
        pipelineEngine.setWorkingScale(workingScale)
    }, [pipelineEngine, workingScale])

    const setWorkingScale = useCallback((scale: WorkingScale) => {
        latest.current = scale
        setScaleState(scale)
        // Now, not after the render: the next read (a script's stats, an
        // agent's picture) is already at the new size.
        pipelineEngine.setWorkingScale(scale)
        const handle = docHandleRef.current
        if (!handle || handle.readOnly) return
        const { workingScale: _was, ...rest } = handle.document.workspace ?? {}
        handle.updateWorkspace(scale === 1 ? rest : { ...rest, workingScale: scale })
        markDirtyRef.current()
    }, [docHandleRef, pipelineEngine])

    const getWorkingScale = useCallback(() => latest.current, [])

    return { workingScale, getWorkingScale, setWorkingScale }
}
