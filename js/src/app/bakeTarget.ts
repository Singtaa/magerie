// Where a node's Render reads the node and writes its bake (#874): the level
// the person is on, or a stored inside below it, named by the chain of
// Subgraph ids a press carries. One undo step either way. A Render whose
// level the person leaves stops out loud and keeps nothing, flat or inside:
// its bake would land on a board the node is not on.

import type { MutableRefObject } from "react"
import type { Graph } from "../graph-model"
import { resolveStoredInterior, withNodeParamsAt } from "../node-graph"
import type { NodeGraphAction } from "../node-graph"

export interface BakeTarget {
    /** The node's own level: the person's board, or the stored inside. */
    graph: Graph
    /** The chain of Subgraph ids from the person's level down to the
     *  node's; null when the node is on the person's level. */
    path: string[] | null
    /** True once the person is on another level than when the Render began. */
    leftLevel: () => boolean
    /** Writes `bake` onto the node: a paramChange each on the person's level,
     *  one setGraph into the stored inside. `quiet`: no history entry (an
     *  encoder callback can land mid Cmd+Z and wipe redo), still dirtying.
     *  False, writing nothing, once the person has left the level (stopped
     *  out loud) or when the node is gone (the progress entry failed). */
    persist: (bake: Record<string, unknown>, opts: { progressId: number; label: string; quiet?: boolean }) => boolean
    /** Clears the progress entry and says why the Render kept nothing. */
    stopForLevel: (progressId: number) => void
}

export function resolveBakeTarget(
    nodeId: string,
    graphRef: MutableRefObject<Graph>,
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>,
    graphPath?: readonly string[],
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>,
): BakeTarget | null {
    const path = graphPath && graphPath.length > 0 ? [...graphPath] : null
    const stored = path ? resolveStoredInterior(graphRef.current, path) : null
    if (path && !stored) return null
    const graph = stored ? stored.graph : graphRef.current
    if (!graph.nodes.some(n => n.id === nodeId)) return null

    const levelOf = () => (subgraphPathRef?.current ?? []).map(f => f.nodeId).join(">")
    const startLevel = levelOf()
    const leftLevel = () => levelOf() !== startLevel

    const stopForLevel = (progressId: number) => {
        // clear() keeps an entry still running: end it first (#896).
        magerie.progress.cancel(progressId)
        magerie.progress.clear(progressId)
        magerie.dialog.showAlert({
            title: "Render Stopped",
            message: "You left the board this Render was on, so it stopped and kept nothing. Press Render again to start over.",
            buttons: ["OK"],
        }, () => {})
    }

    const persist: BakeTarget["persist"] = (bake, { progressId, label, quiet }) => {
        // The encode finishes after the frames: the level may have changed since.
        if (leftLevel()) { stopForLevel(progressId); return false }
        const dispatch = dispatchGraphActionRef.current
        if (!path) {
            for (const [paramKey, value] of Object.entries(bake)) {
                dispatch?.(quiet
                    ? { type: "paramChange", nodeId, paramKey, value, interim: false, transient: true, dirties: true }
                    : { type: "paramChange", nodeId, paramKey, value, interim: false })
            }
            return true
        }
        // Into the stored inside as it is now: the person may have edited it.
        const committed = withNodeParamsAt(graphRef.current, path, nodeId, bake)
        if (!committed) {
            magerie.progress.fail(progressId, "Render failed: the node is gone")
            return false
        }
        dispatch?.({
            type: "setGraph", graph: committed, label,
            ...(quiet ? { transient: true, dirties: true } : {}),
        })
        return true
    }

    return { graph, path, leftLevel, persist, stopForLevel }
}
