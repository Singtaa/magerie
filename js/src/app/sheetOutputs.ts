// A Spreadsheet's Table output follows its cells. An edit changes the native
// workbook and no param, so nothing re-keys the node on its own: when the
// workbook changes, the node's output is invalidated on every level it sits
// on, and whatever is wired from it (a Chart) runs again. The same shape as
// flipbookFramesLanded.ts.

import { useEffect, useRef } from "react"
import { forEachLevel } from "../graph-model"
import type { Graph } from "../graph-model"
import { onSheetChange } from "../sheet"

interface SheetOutputsEngine {
    invalidateNodeOutput(nodeId: string): void
    invalidateInteriorNode?(path: readonly string[], nodeId: string): void
}

/** Invalidates a Spreadsheet's output each time its workbook changes.
 *  `getGraph`: the graph the engine runs. Returns the unsubscribe. */
export function invalidateSheetOutputs(engine: SheetOutputsEngine, getGraph: () => Graph): () => void {
    return onSheetChange((nodeId) => {
        forEachLevel(getGraph(), (level, path) => {
            for (const node of level.nodes) {
                if (node.type !== "spreadsheet" || node.id !== nodeId) continue
                if (path.length === 0) engine.invalidateNodeOutput(nodeId)
                else engine.invalidateInteriorNode?.(path, nodeId)
            }
        })
    })
}

/** App wiring for `invalidateSheetOutputs`. */
export function useSheetOutputs(deps: {
    pipelineEngine: SheetOutputsEngine | null | undefined
    /** The level on screen: what the engine runs. */
    graphRef: { current: Graph }
}): void {
    const { pipelineEngine, graphRef } = deps
    const graphRefRef = useRef(graphRef)
    graphRefRef.current = graphRef
    useEffect(() => {
        if (!pipelineEngine) return
        return invalidateSheetOutputs(pipelineEngine, () => graphRefRef.current.current)
    }, [pipelineEngine])
}
