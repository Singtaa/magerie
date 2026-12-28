// The board's graph swap on a documentKey bump: going into a subgraph, out
// of one, along the breadcrumb, or a document open / new / recovery.
//
// The keyed board reads its graph on mount, so the first render after the
// bump must get the NEW one: the swap frame hands it the incoming graph,
// later frames the history's managed graph. The layout effect pushes the
// incoming graph into the history in the commit, so a hop undo flushSyncs to
// another level has its graph there before the step is walked.
//
// Only a document switch empties the history. Navigation keeps it: each step
// records its level and undo goes there first, and the kept steps' graphs
// keep a deleted node's assets through a save.
//
// Keyed on documentKey, not the graph's identity: App mutates graphRef on
// every action, which would read as a swap and wipe the history.

import { useEffect, useLayoutEffect, useRef } from "react"
import type { Graph } from "../node-graph"
import type { UseBoardGraphSwapOptions } from "./types"

export function useBoardGraphSwap({ documentKey, documentSwitchKey, incomingGraph, managedGraph, setGraph, clearHistory }: UseBoardGraphSwapOptions): Graph {
    const prevDocumentKeyRef = useRef(documentKey)
    const prevDocumentSwitchKeyRef = useRef(documentSwitchKey)
    const documentKeyChanged = documentKey !== prevDocumentKeyRef.current
    useLayoutEffect(() => {
        if (documentKey !== prevDocumentKeyRef.current) {
            prevDocumentKeyRef.current = documentKey
            setGraph(incomingGraph)
        }
    }, [documentKey, incomingGraph, setGraph])
    // The two keys move in one state, so a render sees both. Passive: after
    // the boards' own mount and unmount effects.
    useEffect(() => {
        if (documentSwitchKey !== prevDocumentSwitchKeyRef.current) {
            prevDocumentSwitchKeyRef.current = documentSwitchKey
            clearHistory()
        }
    }, [documentSwitchKey, clearHistory])
    return documentKeyChanged ? incomingGraph : managedGraph
}
